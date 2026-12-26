import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync, fork } from 'node:child_process';
import output from 'node:console';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const [directory, service, sharedData, ...cliArgs] = process.argv.slice(2);
if (directory) {
	// Keep the real account's AniDL state out of the fixture.
	os.homedir = () => directory;
	if (process.platform === 'win32') process.env.APPDATA = directory;
	process.env.ANIDL_HOME = sharedData ?? path.join(directory, '.AniDL');
	if (sharedData) {
		process.env.isGUI = 'false';
		const selector = service === 'saved' ? [] : ['--service', service];
		process.argv = [process.execPath, 'index.ts', ...selector, '--skipUpdate', ...(cliArgs.length ? cliArgs : ['--addArchive', '-s', '1234'])];
		await import('../index.ts');
	} else {
		delete process.env.contentDirectory;
		const require = createRequire(import.meta.url);
		require('tsx/cjs');
		const { claimServiceInstance } = require('../modules/module.service-instance.ts');
		process.on('message', (command) => {
			if (command === 'exit') process.exit(0);
			try {
				claimServiceInstance(service);
				process.send('claimed');
			} catch (error) {
				process.send(error.message);
			}
		});
		process.send('ready');
	}
} else {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-instance-test-'));
	const lock = path.join(home, '.AniDL', 'instances', 'crunchy.lock');
	const children = [];
	async function start(provider, profile = home) {
		const child = fork(script, [profile, provider], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
		children.push(child);
		assert.equal((await once(child, 'message'))[0], 'ready');
		return child;
	}
	async function claim(child) {
		const reply = once(child, 'message');
		child.send('claim');
		return (await reply)[0];
	}
	async function stop(child, signal) {
		const exited = once(child, 'exit');
		if (signal) child.kill(signal);
		else child.send('exit');
		await exited;
	}
	try {
		const root = path.dirname(path.dirname(script));
		for (const entry of ['module.cfg-loader.ts', 'log.ts']) {
			const dataRoot = path.join(home, path.basename(entry, '.ts'));
			execFileSync(process.execPath, ['--import', 'tsx', path.join(root, 'modules', entry)], {
				cwd: root,
				env: { ...process.env, ANIDL_HOME: dataRoot, DOTENV_CONFIG_PATH: path.join(home, '.env') },
				stdio: 'inherit',
				timeout: 10_000
			});
			assert(fs.existsSync(path.join(dataRoot, 'logs')), `${entry} initializes logging in the configured directory`);
		}

		const first = await start('crunchy');
		const second = await start('crunchy');
		const claims = await Promise.all([claim(first), claim(second)]);
		assert.equal(claims.filter((value) => value === 'claimed').length, 1);
		const winner = claims[0] === 'claimed' ? first : second;
		const other = winner === first ? second : first;
		assert.match(
			claims.find((value) => value !== 'claimed'),
			/Another AniDL instance/
		);
		assert.match(fixtureEntries(lock)[0], new RegExp('^' + winner.pid + '-'));
		assert.equal(await claim(await start('hidive')), 'claimed');
		assert.equal(await claim(await start('crunchy', path.join(home, 'other-root'))), 'claimed');

		await stop(winner, 'SIGKILL');
		assert.equal(fs.existsSync(lock), true, 'forced exit leaves the owner marker');
		assert.equal(await claim(other), 'claimed', 'the next command recovers from a dead owner');
		assert.match(fixtureEntries(lock)[0], new RegExp('^' + other.pid + '-'));
		await stop(other);
		assert.equal(fs.existsSync(lock), false, 'normal exit releases the lock');

		const badHome = path.join(home, 'not-a-directory');
		fs.writeFileSync(badHome, '');
		assert.match(await claim(await start('adn', badHome)), /Cannot create.*lock/);

		const data = path.join(home, 'shared-data');
		const logs = path.join(data, 'logs');
		const profile = path.join(home, 'cli-profile');
		for (const provider of ['crunchy', 'hidive']) {
			fs.mkdirSync(path.join(logs, provider), { recursive: true });
			fs.writeFileSync(path.join(logs, provider, 'latest.log'), `previous ${provider}\n`);
		}
		fs.writeFileSync(path.join(logs, 'latest.log'), 'previous shared log\n');
		fs.mkdirSync(path.join(data, 'config'));
		fs.writeFileSync(path.join(data, 'config', 'cli-defaults.user.yml'), 'global:\n  service: crunchy\n');
		const exits = ['saved', 'hidive'].map((provider) => {
			const child = fork(script, [profile, provider, data], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
			children.push(child);
			return once(child, 'exit');
		});
		assert.deepEqual(await Promise.all(exits), [
			[0, null],
			[0, null]
		]);
		assert.equal(fs.readFileSync(path.join(logs, 'latest.log'), 'utf8'), 'previous shared log\n');
		for (const provider of ['crunchy', 'hidive']) {
			const files = fixtureEntries(path.join(logs, provider)).filter((name) => name !== 'latest.log');
			assert.equal(files.length, 1);
			assert.equal(fs.readFileSync(path.join(logs, provider, files[0]), 'utf8'), `previous ${provider}\n`);
			assert.match(fs.readFileSync(path.join(logs, provider, 'latest.log'), 'utf8'), /Added 1234/);
		}
		const archive = JSON.parse(fs.readFileSync(path.join(data, 'config', 'archive.json'), 'utf8'));
		assert.deepEqual(archive.crunchy.s, [{ id: '1234', already: [] }]);
		assert.deepEqual(archive.hidive.s, [{ id: '1234', already: [] }]);
		for (const selection of [['-e', '55'], ['--downloadArchive']]) {
			const child = fork(script, [profile, 'hidive', data, '--dry-run', '--astream', 'web', ...selection], {
				execArgv: ['--import', 'tsx'],
				stdio: ['ignore', 'pipe', 'pipe', 'ipc']
			});
			children.push(child);
			const output = [];
			child.stdout.on('data', (chunk) => output.push(chunk));
			child.stderr.on('data', (chunk) => output.push(chunk));
			assert.deepEqual(await once(child, 'exit'), [1, null]);
			const message = Buffer.concat(output).toString();
			assert.match(message, /Audio endpoint "web" has no saved sign-in\.[\s\S]*Run anidl --service hidive --device web and retry your download\./);
			assert.match(message, /Check your saved sign-ins with --check-auth\./);
			assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'config', 'archive.json'), 'utf8')), archive);
		}
		output.log('Service instance cross-process checks passed');
	} finally {
		await Promise.all(children.filter((child) => child.exitCode === null && child.signalCode === null).map((child) => stop(child, 'SIGKILL')));
		removeFixture(home);
	}
}
