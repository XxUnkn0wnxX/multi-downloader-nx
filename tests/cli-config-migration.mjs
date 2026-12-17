import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import output from 'node:console';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import YAML from 'yaml';
import { removeEmptyFixtureDirectory, removeFixture } from './fixture-files.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function compile(file, deps) {
	const source = fs.readFileSync(path.join(root, file), 'utf8');
	const output = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(output, { module, exports: module.exports, require: (id) => deps[id] ?? require(id), process, Buffer, Atomics, SharedArrayBuffer }, { filename: file });
	return module.exports;
}

const destination = (key) => {
	const entries = {
		q: { group: 'crunchyroll', key: 'q' },
		quality: { group: 'crunchyroll', key: 'q' },
		vstream: { group: 'crunchyroll', key: 'vstream' },
		'cr-vstream': { group: 'crunchyroll', key: 'vstream', providerPrefixed: true },
		'hd-vstream': { group: 'hidive', key: 'vstream', providerPrefixed: true },
		'discovery-timmer': { group: 'crunchyroll', key: 'discovery-timmer' },
		disctmr: { group: 'crunchyroll', key: 'discovery-timmer' },
		server: { group: 'crunchyroll', key: 'server' },
		x: { group: 'crunchyroll', key: 'server' },
		'search-type': { group: 'crunchyroll', key: 'search-type' }
	};
	return entries[key];
};
const acquireLock = (_file, lock) => {
	try {
		fs.mkdirSync(lock);
		return { owner: 'fixture' };
	} catch (error) {
		if (error.code === 'EEXIST') return 'busy';
		throw error;
	}
};
const releaseLock = (lock) => removeEmptyFixtureDirectory(lock);
const migration = compile('modules/module.cli-config-migration.ts', {});
const options = { destination, acquireLock, releaseLock };
if (process.argv[2] === '--child') {
	migration.migrateCliDefaults(process.argv[3], options);
	process.exit(0);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-defaults-migration-'));
const configDir = path.join(work, 'config');
fs.mkdirSync(configDir);
const base = path.join(configDir, 'cli-defaults.yml');
const user = path.join(configDir, 'cli-defaults.user.yml');

try {
	const baseOriginal = Buffer.from('# retain this comment\nquality: 7\nvstream: web\ncr-vstream: android\nhd-vstream: api\nunknown-option: keep-me\n');
	const userOriginal = Buffer.from('q: 2\nvstream: web\ncr-vstream: android\nhd-vstream: web\nsearch-type: episode\n');
	fs.writeFileSync(base, baseOriginal, { mode: 0o640 });
	fs.writeFileSync(user, userOriginal, { mode: 0o600 });
	const args = { legacyConfigDestination: destination };
	const loader = compile('modules/module.cfg-loader.ts', {
		'./module.working-dir': { applicationDir: work, workingDir: work, cfgDir: path.join(work, 'config'), ensureDataRoot() {} },
		'./module.log-mask': { registerLogCredentials() {} },
		'./log': { console: output },
		'./module.crunchy-session-store': { acquireOwnerLock: acquireLock, releaseOwnerLock: releaseLock },
		'./module.cli-config-migration': migration,
		'./module.args': args,
		lookpath: { lookpath: async () => undefined }
	});
	const loaded = loader.loadCliCfg();
	assert.deepEqual(JSON.parse(JSON.stringify(loaded)), {
		crunchyroll: { q: 2, 'search-type': 'episode', vstream: 'android' },
		hidive: { vstream: 'web' }
	});
	assert.deepEqual(YAML.parse(fs.readFileSync(base, 'utf8')), {
		global: { 'unknown-option': 'keep-me' },
		crunchyroll: { q: 7, vstream: 'android' },
		hidive: { vstream: 'api' }
	});
	assert(fs.readFileSync(base, 'utf8').includes('# retain this comment'));
	assert.deepEqual(fs.readFileSync(`${base}.legacy.bak`), baseOriginal);
	assert.deepEqual(fs.readFileSync(`${user}.legacy.bak`), userOriginal);
	assert.equal(fs.statSync(base).mode & 0o777, 0o640);
	assert.equal(fs.statSync(`${base}.legacy.bak`).mode & 0o777, 0o640);
	loader.loadCliCfg();
	assert(!fs.existsSync(`${base}.legacy.1.bak`), 'grouped defaults are not rewritten');
	assert(!fs.existsSync(`${user}.legacy.1.bak`), 'grouped user defaults are not rewritten');
	const mixed = Buffer.from('global:\n  q: 2\ncrunchyroll: {}\nvstream: web\nhd-vstream: api\n');
	fs.writeFileSync(user, mixed);
	loader.loadCliCfg();
	assert.deepEqual(fs.readFileSync(user), mixed, 'grouped files with stray flat keys are left byte-identical');
	assert(!fs.existsSync(`${user}.legacy.1.bak`));
	const noLock = {
		...options,
		acquireLock: () => {
			throw new Error('Grouped and missing files must not acquire a lock');
		}
	};
	fs.chmodSync(user, 0o440);
	migration.migrateCliDefaults(user, noLock);
	migration.migrateCliDefaults(path.join(work, 'missing.yml'), noLock);
	const empty = path.join(work, 'empty.yml');
	fs.writeFileSync(empty, '# Empty defaults\n');
	migration.migrateCliDefaults(empty, noLock);
	assert.equal(fs.readFileSync(empty, 'utf8'), '# Empty defaults\n');
	assert.deepEqual(fs.readFileSync(user), mixed);
	fs.chmodSync(user, 0o600);
	fs.writeFileSync(user, userOriginal);
	loader.loadCliCfg();
	assert.deepEqual(fs.readFileSync(`${user}.legacy.1.bak`), userOriginal, 'a later flat replacement receives a fresh backup');

	const aliasPath = path.join(work, 'linked.yml');
	const aliasTarget = path.join(work, 'target.yml');
	const aliasOriginal = Buffer.from('q: 4\n');
	fs.writeFileSync(aliasTarget, aliasOriginal, { mode: 0o600 });
	fs.symlinkSync(aliasTarget, aliasPath);
	migration.migrateCliDefaults(aliasPath, options);
	assert(fs.lstatSync(aliasPath).isSymbolicLink());
	assert.deepEqual(YAML.parse(fs.readFileSync(aliasTarget, 'utf8')), { crunchyroll: { q: 4 } });
	assert.deepEqual(fs.readFileSync(`${aliasTarget}.legacy.bak`), aliasOriginal);
	assert.equal(fs.statSync(aliasTarget).mode & 0o777, 0o600);

	const anchored = path.join(work, 'anchored.yml');
	const anchoredOriginal = 'global: &shared\n  q: 2\nhidive: *shared\nhd-vstream: web\n';
	fs.writeFileSync(anchored, anchoredOriginal);
	migration.migrateCliDefaults(anchored, options);
	assert.equal(fs.readFileSync(anchored, 'utf8'), anchoredOriginal);

	for (const [name, input] of [
		['alias-first', 'disctmr: 9\ndiscovery-timmer: 0\nx: 3\nserver: 2\n'],
		['canonical-first', 'discovery-timmer: 0\ndisctmr: 9\nserver: 2\nx: 3\n']
	]) {
		const file = path.join(work, `${name}.yml`);
		fs.writeFileSync(file, input);
		migration.migrateCliDefaults(file, options);
		assert.deepEqual(YAML.parse(fs.readFileSync(file, 'utf8')), { crunchyroll: { 'discovery-timmer': 0, server: 2 } });
	}

	const retry = path.join(work, 'retry.yml');
	const retryOriginal = Buffer.from('q: 5\n');
	fs.writeFileSync(retry, retryOriginal, { mode: 0o640 });
	const rename = fs.renameSync;
	try {
		fs.renameSync = () => {
			throw Object.assign(new Error('synthetic failure'), { code: 'EIO' });
		};
		assert.throws(() => migration.migrateCliDefaults(retry, options), /synthetic failure/);
	} finally {
		fs.renameSync = rename;
	}
	assert.deepEqual(fs.readFileSync(retry), retryOriginal);
	assert(!fs.existsSync(`${retry}.legacy.bak`), 'failed migrations remove their incomplete backup');
	migration.migrateCliDefaults(retry, options);
	assert.deepEqual(fs.readFileSync(`${retry}.legacy.bak`), retryOriginal);
	assert.deepEqual(YAML.parse(fs.readFileSync(retry, 'utf8')), { crunchyroll: { q: 5 } });

	for (const [name, content] of [
		['invalid', 'global: [\n'],
		['badgroup', 'hidive: []\nq: 2\n'],
		['duplicated', 'q: 1\nq: 2\n']
	]) {
		const file = path.join(work, `${name}.yml`);
		fs.writeFileSync(file, content);
		assert.throws(() => migration.migrateCliDefaults(file, options));
		assert.equal(fs.readFileSync(file, 'utf8'), content);
		assert(!fs.existsSync(`${file}.legacy.bak`));
	}
	const invalidEncoding = path.join(work, 'invalid-encoding.yml');
	const invalidBytes = Buffer.from([0x71, 0x3a, 0x20, 0xff, 0x0a]);
	fs.writeFileSync(invalidEncoding, invalidBytes);
	assert.throws(() => migration.migrateCliDefaults(invalidEncoding, options));
	assert.deepEqual(fs.readFileSync(invalidEncoding), invalidBytes);
	assert(!fs.existsSync(`${invalidEncoding}.legacy.bak`));
	fs.writeFileSync(user, 'global: [broken');
	assert.throws(() => loader.loadCliCfg(), /CLI defaults require review/);
	assert.equal(fs.readFileSync(user, 'utf8'), 'global: [broken');
	assert(!fs.existsSync(`${user}.legacy.2.bak`));
	const baseCorrupt = Buffer.from('global: [broken');
	const userFlat = Buffer.from('q: 6\n');
	fs.writeFileSync(base, baseCorrupt);
	fs.writeFileSync(user, userFlat);
	assert.throws(() => loader.loadCliCfg(), /CLI defaults require review/);
	assert.deepEqual(fs.readFileSync(base), baseCorrupt);
	assert.deepEqual(fs.readFileSync(`${user}.legacy.2.bak`), userFlat, 'valid override migrates even when base is corrupt');
	assert.deepEqual(YAML.parse(fs.readFileSync(user, 'utf8')), { crunchyroll: { q: 6 } });
	const concurrent = path.join(work, 'concurrent.yml');
	const concurrentOriginal = Buffer.from('q: 8\n');
	fs.writeFileSync(concurrent, concurrentOriginal);
	const runChild = () =>
		new Promise((resolve, reject) => {
			const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', concurrent], { stdio: 'ignore' });
			child.on('error', reject);
			child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child failed: ${code}`))));
		});
	await Promise.all([runChild(), runChild()]);
	assert.deepEqual(YAML.parse(fs.readFileSync(concurrent, 'utf8')), { crunchyroll: { q: 8 } });
	assert.deepEqual(fs.readFileSync(`${concurrent}.legacy.bak`), concurrentOriginal);
	assert(!fs.existsSync(`${concurrent}.legacy.1.bak`));
	const cliDir = fs.mkdtempSync(path.join(work, 'cli-'));
	const help = (...flags) => {
		const run = spawnSync(process.execPath, ['--import', 'tsx', 'index.ts', ...flags], {
			cwd: root,
			env: { ...process.env, ANIDL_HOME: cliDir, isGUI: 'false' },
			encoding: 'utf8'
		});
		if (run.error) throw run.error;
		return { status: run.status, output: run.stdout + run.stderr };
	};
	const cliConfig = path.join(cliDir, 'config');
	const personal = path.join(cliConfig, 'cli-defaults.user.yml');
	const fresh = help('--help');
	assert.equal(fresh.status, 0, fresh.output);
	assert(!fs.existsSync(personal));
	assert.deepEqual(fs.readFileSync(path.join(cliConfig, 'cli-defaults.yml')), fs.readFileSync(path.join(root, 'config-defaults', 'config', 'cli-defaults.yml')));
	const old = 'q: 7\ndubLang: [eng]\nhd-vstream: web\n';
	fs.writeFileSync(personal, old);
	const firstHelp = help('--help');
	assert.equal(firstHelp.status, 0, firstHelp.output);
	assert.match(firstHelp.output, /migrated.*cli-defaults.user.yml/i);
	assert.deepEqual(YAML.parse(fs.readFileSync(personal, 'utf8')), { crunchyroll: { q: 7, dubLang: ['eng'] }, hidive: { vstream: 'web' } });
	assert.equal(fs.readFileSync(personal + '.legacy.bak', 'utf8'), old);
	const again = help('--service', 'hidive', '--help');
	assert.equal(again.status, 0, again.output);
	assert.doesNotMatch(again.output, /CLI defaults migrated/i);
	const broken = 'hidive: [fixture-private-value\n';
	fs.writeFileSync(personal, broken);
	for (const flags of [['--help'], ['--service', 'hidive', '--help']]) {
		const result = help(...flags);
		assert.equal(result.status, 1);
		assert.match(result.output, /could not auto-migrate cli-defaults.user.yml.*review/i);
		assert.match(result.output, /--help/);
		assert.doesNotMatch(result.output, /fixture-private-value|Error: |\n {4}at /);
	}
	assert.equal(fs.readFileSync(personal, 'utf8'), broken);
	assert(!fs.existsSync(personal + '.legacy.1.bak'));
	output.log('CLI defaults migration preserves values, backups, modes, symlinks and concurrent starts');
} finally {
	removeFixture(work);
}
