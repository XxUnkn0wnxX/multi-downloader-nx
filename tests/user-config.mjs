import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import output from 'node:console';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(script));
const require = createRequire(import.meta.url);
const work = process.env.ANIDL_CONFIG_FIXTURE;

if (work) {
	const install = path.join(work, 'install');
	os.userInfo = () => ({ homedir: work });
	process.pkg = {};
	process.execPath = path.join(install, 'aniDL');
	process.argv = [process.execPath, path.join(root, 'index.ts'), ...JSON.parse(process.env.ANIDL_CONFIG_FIXTURE_ARGS)];
	await import('../index.ts');
} else {
	require('tsx/cjs');
	const { userConfigDir, parseConfigDirArgs } = require('../modules/module.working-dir.ts');
	assert.equal(userConfigDir('darwin', '/Users/example'), '/Users/example/.AniDL');
	assert.equal(userConfigDir('linux', '/home/example'), '/home/example/.AniDL');
	assert.equal(userConfigDir('win32', 'C:\\Users\\example', 'D:\\profile\\Roaming'), 'D:\\profile\\Roaming\\AniDL');
	assert.equal(userConfigDir('win32', 'C:\\Users\\example', ''), 'C:\\Users\\example\\AppData\\Roaming\\AniDL');
	assert.deepEqual(parseConfigDirArgs(['--service', 'hidive', '--', '--configdir']), { args: ['--service', 'hidive', '--', '--configdir'], directory: undefined });

	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-user-config-'));
	const install = path.join(directory, 'install');
	const defaults = path.join(install, 'config-defaults');
	const legacy = path.join(install, 'config');
	const profile = path.join(directory, process.platform === 'win32' ? 'AniDL' : '.AniDL');
	const custom = path.join(directory, 'different profile');
	const other = path.join(directory, 'environment-override');
	function run(args, status = 0, contentDirectory = '') {
		const child = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, script], {
			cwd: directory,
			env: {
				...process.env,
				DOTENV_CONFIG_PATH: path.join(directory, '.env'),
				isGUI: 'false',
				HOME: directory,
				USERPROFILE: directory,
				APPDATA: directory,
				ANIDL_CONFIG_FIXTURE: directory,
				ANIDL_CONFIG_FIXTURE_ARGS: JSON.stringify(args),
				contentDirectory
			},
			encoding: 'utf8',
			timeout: 15_000
		});
		const output = child.stdout + child.stderr;
		assert.equal(child.status, status, output + String(child.error ?? ''));
		return output;
	}
	try {
		fs.cpSync(path.join(root, 'config-defaults'), defaults, { recursive: true });
		fs.mkdirSync(legacy, { recursive: true });
		fs.writeFileSync(path.join(legacy, 'cli-defaults.yml'), 'global:\n  q: 7\n');
		fs.writeFileSync(path.join(legacy, 'cr_token.yml'), 'refresh_token: synthetic-legacy-token\n');
		const invalid = path.join(directory, 'invalid-profile');
		assert.match(run(['--config', invalid, '--configdir', custom], 1), /once per command/);
		assert.match(run(['--configdir', '--help'], 1), /followed by a folder path/);
		assert.match(run(['--service', 'hidive', '-e', '--configdir', invalid], 1), /Provide a value for -e before --configdir/);
		assert.match(run(['--config=$ANIDL_UNSET_FOR_CONFIG_FIXTURE/path', '--help'], 1), /Environment variable ANIDL_UNSET_FOR_CONFIG_FIXTURE is not set/);
		assert.equal(fs.existsSync(invalid), false);
		assert.equal(fs.existsSync(profile), false);

		assert.match(run(['--config', '$HOME/different profile', '--help'], 0, other), /--configdir/);
		for (const name of fs.readdirSync(defaults)) assert.deepEqual(fs.readFileSync(path.join(custom, name)), fs.readFileSync(path.join(defaults, name)));
		assert.equal(fs.existsSync(profile), false);
		assert.equal(fs.existsSync(other), false, 'CLI config takes precedence over contentDirectory');
		assert.equal(fs.existsSync(path.join(custom, 'cr_token.yml')), false, 'legacy credentials are not copied');

		const local = 'global:\n  q: 4\n  configdir: misleading-config-value\n';
		fs.writeFileSync(path.join(custom, 'cli-defaults.yml'), local);
		fs.unlinkSync(path.join(custom, 'bin-path.yml'));
		run(['--service', 'hidive', '--addArchive', '-s', '1234', '--skipUpdate', '--configdir=%HOME%/different profile']);
		assert.equal(fs.readFileSync(path.join(custom, 'cli-defaults.yml'), 'utf8'), local);
		assert.deepEqual(fs.readFileSync(path.join(custom, 'bin-path.yml')), fs.readFileSync(path.join(defaults, 'bin-path.yml')));
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(custom, 'archive.json'), 'utf8')).hidive.s[0], { id: '1234', already: [] });
		assert.equal(fs.existsSync(path.join(profile, 'cli-defaults.yml')), false);
		assert.equal(fs.existsSync(path.join(legacy, 'archive.json')), false);
		assert.equal(fs.existsSync(path.join(directory, 'misleading-config-value')), false);

		run(['--help']);
		assert.deepEqual(fs.readFileSync(path.join(profile, 'cli-defaults.yml')), fs.readFileSync(path.join(defaults, 'cli-defaults.yml')));
		assert.equal(fs.readFileSync(path.join(legacy, 'cr_token.yml'), 'utf8'), 'refresh_token: synthetic-legacy-token\n');
		assert.equal(fs.existsSync(path.join(profile, 'cr_token.yml')), false);
		const linked = path.join(directory, 'linked-profile');
		fs.symlinkSync(custom, linked, process.platform === 'win32' ? 'junction' : 'dir');
		run(['--config', './linked-profile']);
		assert(fs.lstatSync(linked).isSymbolicLink());
		assert.equal(fs.readFileSync(path.join(linked, 'cli-defaults.yml'), 'utf8'), local);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
	output.log('Per-user config paths, initialization, CLI overrides and legacy isolation passed.');
}
