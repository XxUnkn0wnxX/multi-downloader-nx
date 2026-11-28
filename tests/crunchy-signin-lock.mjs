import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import output from 'node:console';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const { AbortSignal } = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-signin-lock-'));
const moduleFile = path.join(work, 'session-store.cjs');
const tokenFile = path.join(work, 'existing', 'config', 'cr_token.yml');
fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
fs.writeFileSync(tokenFile, 'existing data');
const { outputText } = ts.transpileModule(fs.readFileSync(path.join(root, 'modules/module.crunchy-session-store.ts'), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
});
fs.writeFileSync(moduleFile, outputText);

const workerFile = path.join(work, 'worker.cjs');
fs.writeFileSync(
	workerFile,
	`const store = require(process.env.TEST_MODULE);
const file = process.env.TEST_TOKEN_FILE;
if (process.env.TEST_MODE === 'write') {
  const fs = require('node:fs');
  const sync = fs.fsyncSync;
  fs.fsyncSync = fd => {
    fs.writeFileSync(process.env.TEST_READY, 'writing');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
    sync(fd);
  };
  store.saveCrunchySession(file, { auth_type: 'web', account_id: 'owner', refresh_token: 'replacement' });
  process.exit(1);
}
const held = () => new Promise(resolve => {
  process.send('held');
  process.once('message', message => {
    if (message === 'exit') process.exit(7);
    resolve(message);
  });
});
if (process.env.TEST_HANDLE_INTERRUPT === 'yes') process.once('SIGINT', () => process.send('cancelled'));
const run = process.env.TEST_MODE === 'signin'
  ? () => store.withCrunchyDeviceSignIn(file, held)
  : () => store.withCrunchyRefreshLock(file, process.env.TEST_SLOT, held);
run().then(result => {
  process.send(result === undefined ? 'busy' : 'finished');
  process.disconnect();
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
`
);

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const Module = require('node:module');
const compiled = new Module(moduleFile);
compiled.filename = moduleFile;
compiled.paths = Module._nodeModulePaths(path.join(root, 'modules'));
compiled._compile(outputText, moduleFile);
const store = compiled.exports;
const children = new Set();

async function start(mode, slot = 'web', handleInterrupt = false) {
	const child = fork(workerFile, [], {
		silent: true,
		env: {
			...process.env,
			NODE_PATH: path.join(root, 'node_modules'),
			TEST_MODULE: moduleFile,
			TEST_TOKEN_FILE: tokenFile,
			TEST_MODE: mode,
			TEST_SLOT: slot,
			TEST_HANDLE_INTERRUPT: handleInterrupt ? 'yes' : 'no'
		}
	});
	children.add(child);
	child.once('exit', () => children.delete(child));
	const [message] = await once(child, 'message', { signal: AbortSignal.timeout(5000) });
	return { child, message };
}

async function finish(child) {
	const result = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
	child.send('finish');
	const [code] = await result;
	assert.equal(code, 0);
}

async function kill(child, signal) {
	const result = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
	child.kill(signal);
	await result;
}

try {
	assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);
	const signin = await start('signin');
	assert.equal(signin.message, 'held');
	assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), true);
	let blockedBySignIn = 0;
	assert.equal(
		await store.withCrunchyRefreshLock(
			tokenFile,
			'web',
			async () => true,
			() => blockedBySignIn++
		),
		undefined
	);
	assert.equal(blockedBySignIn, 1);
	assert.equal(await store.withCrunchyDeviceSignIn(tokenFile, async () => true), undefined);
	await finish(signin.child);
	assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);

	const tv = await start('refresh', 'androidtv');
	const web = await start('refresh', 'web');
	assert.equal(tv.message, 'held');
	assert.equal(web.message, 'held');
	assert.equal(
		await store.withCrunchyRefreshLock(
			tokenFile,
			'web',
			async () => true,
			() => blockedBySignIn++
		),
		undefined
	);
	assert.equal(blockedBySignIn, 1);
	assert.equal(await store.withCrunchyDeviceSignIn(tokenFile, async () => true), undefined);
	await finish(tv.child);
	await finish(web.child);
	assert.equal(await store.withCrunchyDeviceSignIn(tokenFile, async () => true), true);

	for (let attempt = 0; attempt < 3; attempt++) {
		const [racingSignIn, racingRefresh] = await Promise.all([start('signin'), start('refresh')]);
		assert(!(racingSignIn.message === 'held' && racingRefresh.message === 'held'));
		if (racingSignIn.message === 'held') await finish(racingSignIn.child);
		if (racingRefresh.message === 'held') await finish(racingRefresh.child);
	}

	if (process.platform === 'win32') {
		output.log('SIGINT delivery checks require a POSIX host.');
	} else {
		const handled = await start('signin', 'web', true);
		assert.equal(handled.message, 'held');
		const cancelled = once(handled.child, 'message', { signal: AbortSignal.timeout(5000) });
		handled.child.kill('SIGINT');
		assert.equal((await cancelled)[0], 'cancelled');
		assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), true);
		assert.equal(await store.withCrunchyRefreshLock(tokenFile, 'web', async () => true), undefined);
		await finish(handled.child);
		assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);
	}

	const exiting = await start('signin');
	assert.equal(exiting.message, 'held');
	const exit = once(exiting.child, 'exit', { signal: AbortSignal.timeout(5000) });
	exiting.child.send('exit');
	assert.equal((await exit)[0], 7);
	assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), false);

	if (process.platform !== 'win32') {
		const interrupted = await start('signin');
		assert.equal(interrupted.message, 'held');
		await kill(interrupted.child, 'SIGINT');
		assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), false);
		assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);

		const terminated = await start('signin');
		assert.equal(terminated.message, 'held');
		await kill(terminated.child, 'SIGTERM');
		assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), false);
	}

	const killed = await start('signin');
	assert.equal(killed.message, 'held');
	await kill(killed.child, 'SIGKILL');
	assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), true);
	assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);
	assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), false);
	assert.equal(await store.withCrunchyRefreshLock(tokenFile, 'web', async () => true), true);

	const abandonedRefresh = await start('refresh');
	assert.equal(abandonedRefresh.message, 'held');
	await kill(abandonedRefresh.child, 'SIGKILL');
	assert.equal(await store.withCrunchyDeviceSignIn(tokenFile, async () => true), true);
	assert.equal(await store.withCrunchyRefreshLock(tokenFile, 'web', async () => true), true);

	const writeTarget = path.join(work, 'writer', 'cr_token.yml');
	const original = { auth_type: 'web', account_id: 'owner', refresh_token: 'original' };
	assert.equal(store.saveCrunchySession(writeTarget, original), true);
	const before = fs.readFileSync(writeTarget);
	const ready = path.join(work, 'writer-ready');
	const writer = fork(workerFile, [], {
		silent: true,
		env: { ...process.env, NODE_PATH: path.join(root, 'node_modules'), TEST_MODULE: moduleFile, TEST_TOKEN_FILE: writeTarget, TEST_MODE: 'write', TEST_READY: ready }
	});
	children.add(writer);
	writer.once('exit', () => children.delete(writer));
	const deadline = Date.now() + 5000;
	while (!fs.existsSync(ready) && writer.exitCode === null && Date.now() < deadline) await sleep(10);
	assert(fs.existsSync(ready), 'writer did not reach the file sync');
	assert.equal(store.saveCrunchySession(writeTarget, { ...original, refresh_token: 'another' }), false);
	assert.deepEqual(fs.readFileSync(writeTarget), before);
	await kill(writer, 'SIGKILL');
	assert.deepEqual(fs.readFileSync(writeTarget), before);
	assert.equal(store.saveCrunchySession(writeTarget, { ...original, refresh_token: 'recovered' }), true);
	assert.equal(store.loadCrunchySessions(writeTarget).sessions.web.refresh_token, 'recovered');
	assert.equal(fs.existsSync(`${writeTarget}.lock`), false);

	fs.writeFileSync(`${writeTarget}.lock`, 'legacy lock');
	assert.equal(store.saveCrunchySession(writeTarget, { ...original, refresh_token: 'blocked' }), false);
	assert.equal(fs.readFileSync(`${writeTarget}.lock`, 'utf8'), 'legacy lock');
	assert.equal(store.loadCrunchySessions(writeTarget).sessions.web.refresh_token, 'recovered');
	fs.unlinkSync(`${writeTarget}.lock`);

	const collisionLock = `${writeTarget}.lock`;
	const collisionOwner = path.join(collisionLock, `${process.pid}-${randomUUID()}`);
	fs.mkdirSync(collisionLock);
	fs.writeFileSync(collisionOwner, '');
	const rename = fs.renameSync;
	let renameAttempts = 0;
	let exchanges = 0;
	try {
		fs.renameSync = (source, destination) => {
			if (destination !== collisionLock) return rename(source, destination);
			renameAttempts++;
			try {
				return rename(source, destination);
			} catch (error) {
				if (renameAttempts === 2) {
					fs.unlinkSync(collisionOwner);
					fs.rmdirSync(collisionLock);
				}
				throw error;
			}
		};
		const previous = store.loadCrunchySessions(writeTarget).sessions.web;
		const result = await store.withCrunchyRefreshLock(writeTarget, 'web', async () => {
			exchanges++;
			return store.saveRefreshedCrunchySession(writeTarget, { ...previous, refresh_token: 'rotated' }, previous);
		});
		assert.equal(result, true);
		assert.equal(exchanges, 1);
		assert.equal(renameAttempts, 3);
		assert.equal(store.loadCrunchySessions(writeTarget).sessions.web.refresh_token, 'rotated');
	} finally {
		fs.renameSync = rename;
	}

	try {
		renameAttempts = 0;
		fs.renameSync = (source, destination) => {
			if (destination !== collisionLock) return rename(source, destination);
			renameAttempts++;
			throw Object.assign(new Error('fixture permission failure'), { code: 'EACCES' });
		};
		const previous = store.loadCrunchySessions(writeTarget).sessions.web;
		assert.equal(await store.saveRefreshedCrunchySession(writeTarget, { ...previous, refresh_token: 'denied' }, previous), false);
		assert.equal(renameAttempts, process.platform === 'win32' ? 6 : 1);
		assert.equal(store.loadCrunchySessions(writeTarget).sessions.web.refresh_token, 'rotated');
	} finally {
		fs.renameSync = rename;
	}

	const platform = Object.getOwnPropertyDescriptor(process, 'platform');
	assert(platform);
	try {
		Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
		for (const code of ['EPERM', 'EACCES']) {
			const fixtureFile = path.join(work, `windows-${code}`, 'cr_token.yml');
			const fixtureLock = `${fixtureFile}.lock`;
			fs.mkdirSync(fixtureLock, { recursive: true });
			fs.writeFileSync(path.join(fixtureLock, `2147483647-${randomUUID()}`), '');
			let attempts = 0;
			fs.renameSync = (source, destination) => {
				if (destination === fixtureLock && ++attempts === 1) throw Object.assign(new Error('fixture Windows rename denial'), { code });
				return rename(source, destination);
			};
			assert.equal(store.saveCrunchySession(fixtureFile, original), true);
			assert.equal(attempts, 2);
			assert.equal(store.loadCrunchySessions(fixtureFile).sessions.web.refresh_token, 'original');

			fs.mkdirSync(fixtureLock);
			const liveOwner = path.join(fixtureLock, `${process.pid}-${randomUUID()}`);
			fs.writeFileSync(liveOwner, '');
			attempts = 0;
			fs.renameSync = (source, destination) => {
				if (destination === fixtureLock) {
					attempts++;
					throw Object.assign(new Error('fixture Windows rename denial'), { code });
				}
				return rename(source, destination);
			};
			assert.equal(store.saveCrunchySession(fixtureFile, { ...original, refresh_token: 'blocked' }), false);
			assert.equal(attempts, 2);
			assert.equal(fs.existsSync(liveOwner), true);
			assert.equal(store.loadCrunchySessions(fixtureFile).sessions.web.refresh_token, 'original');
			fs.unlinkSync(liveOwner);
			fs.rmdirSync(fixtureLock);
		}
	} finally {
		fs.renameSync = rename;
		Object.defineProperty(process, 'platform', platform);
	}

	const rmdir = fs.rmdirSync;
	try {
		fs.rmdirSync = (directory, ...args) => {
			if (directory === `${tokenFile}.staging.lock`) throw Object.assign(new Error('staging cleanup is busy'), { code: 'EBUSY' });
			return rmdir(directory, ...args);
		};
		assert.equal(
			await store.withCrunchyDeviceSignIn(tokenFile, async () => {
				assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), true);
				return true;
			}),
			true
		);
	} finally {
		fs.rmdirSync = rmdir;
	}
	assert.equal(fs.existsSync(`${tokenFile}.signin.lock`), false);

	await assert.rejects(
		store.withCrunchyDeviceSignIn(tokenFile, async () => {
			throw new Error('fixture');
		}),
		/fixture/
	);
	assert.equal(store.isCrunchyDeviceSignInPending(tokenFile), false);
	assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'existing data');
	output.log('Crunchyroll sign-in and refresh exclusion passed.');
} finally {
	for (const child of children) child.kill('SIGKILL');
	fs.rmSync(work, { recursive: true, force: true });
}
