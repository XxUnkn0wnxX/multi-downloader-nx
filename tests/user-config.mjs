import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import output from 'node:console';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(script));
const require = createRequire(import.meta.url);
const work = process.env.ANIDL_CONFIG_FIXTURE;

function dataZip(files, { compressed = false, badChecksumFor } = {}) {
	const entries = [];
	const index = [];
	const method = compressed ? 8 : 0;
	let offset = 0;
	for (const [name, data] of files) {
		const filename = Buffer.from(name);
		const contents = compressed ? deflateRawSync(data) : data;
		const checksum = crc32(data);
		const crc = name === badChecksumFor ? (checksum ^ 1) >>> 0 : checksum;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(contents.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(filename.length, 26);
		entries.push(local, filename, contents);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(contents.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(filename.length, 28);
		central.writeUInt32LE(offset, 42);
		index.push(central, filename);
		offset += local.length + filename.length + contents.length;
	}
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50);
	end.writeUInt16LE(files.size, 8);
	end.writeUInt16LE(files.size, 10);
	end.writeUInt32LE(Buffer.concat(index).length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...entries, ...index, end]);
}

if (work) {
	const install = path.join(work, 'install with spaces');
	os.userInfo = () => ({ homedir: work });
	process.pkg = {};
	process.execPath = path.join(install, 'aniDL');
	process.argv = [process.execPath, path.join(root, 'index.ts'), ...JSON.parse(process.env.ANIDL_CONFIG_FIXTURE_ARGS)];
	const { phoneWindowPath } = await import('../modules/module.crunchy-phone-runtime.ts');
	assert.equal(phoneWindowPath(), path.join(install, 'crunchyroll-phone-signin.cjs'));
	assert.equal(phoneWindowPath('hidive-web'), path.join(install, 'hidive-web-signin.cjs'));
	await import('../index.ts');
} else {
	require('tsx/cjs');
	const { userDataDir, parseDataDirArgs } = require('../modules/module.working-dir.ts');
	assert.equal(userDataDir('darwin', '/Users/example'), '/Users/example/.AniDL');
	assert.equal(userDataDir('linux', '/home/example'), '/home/example/.AniDL');
	assert.equal(userDataDir('win32', 'C:\\Users\\example', 'D:\\profile\\Roaming'), 'D:\\profile\\Roaming\\AniDL');
	assert.equal(userDataDir('win32', 'C:\\Users\\example', ''), 'C:\\Users\\example\\AppData\\Roaming\\AniDL');
	assert.match(parseDataDirArgs(['-he', '--home', 'profile']).error, /Provide a value for -he/);
	assert.match(parseDataDirArgs(['--dubLang', '--home', 'profile']).error, /Provide a value for --dubLang/);
	assert.equal(parseDataDirArgs(['--dubLang', '--', '--home', 'profile']).directory, 'profile');
	assert.equal(parseDataDirArgs(['-qv', '--help']).action, undefined, 'v is the attached quality value');
	for (const option of ['-episode', '-server', '-search-type', '-movie-listing', '-season-raw', '-show-raw', '-discovery-timmer', '-h-fileName']) {
		for (const home of ['--home', '-home']) {
			const message = `Provide a value for ${option} before ${home}.`;
			assert.equal(parseDataDirArgs([option, home, 'profile']).error, message);
			assert.equal(parseDataDirArgs([option, home + '=profile']).error, message);
		}
	}
	assert.equal(parseDataDirArgs(['--fileName', '-episode', '--home', 'profile']).directory, 'profile', 'the filename is already a value');
	assert.equal(parseDataDirArgs(['-search-type', '--', '--home', 'profile']).delimiterIndex, 1, 'a misspelled name cannot consume the delimiter');
	const groupedDelimiter = ['-h-', '--home', 'profile', '-hv'];
	assert.deepEqual(parseDataDirArgs(groupedDelimiter), { args: groupedDelimiter, delimiterIndex: 0, directory: undefined });
	// Exercise the entire registry of dashed long names, including future additions.
	const { args: options } = require('../modules/module.args.ts');
	const dashed = options.flatMap(({ name, alias }) => [name, alias]).filter((name) => name?.includes('-'));
	for (const [query, action] of [
		['-hv', '-v'],
		['-vh', '-v'],
		['-vv', '-v'],
		['-vq1', '-v'],
		['-h-version', '--version'],
		['--version=true', '--version'],
		['--open-home=false', '--open-home'],
		['--show-home=path', '--show-home']
	]) {
		for (const prefix of [...dashed.map((name) => '-' + name), '-server', '-episode', '-qv', '-hsv', '--dubLang', '--episode', '--fileName=title']) {
			for (const args of [
				[prefix, query],
				[query, prefix]
			])
				assert.deepEqual(parseDataDirArgs(args), { args, action }, args.join(' '));
		}
		for (const prefix of ['--fileName', '-fileName', '--search-type', '--season-raw', '--show-raw', '-vs', '-videoTitle', '-hq', '-h-fileName', '--']) {
			assert.equal(parseDataDirArgs([prefix, query]).action, undefined, `${prefix} keeps ${query} literal`);
		}
		assert.equal(parseDataDirArgs(['--fileName', '--', query]).action, action, 'a required value can itself be --');
	}
	for (const action of ['--show-home', '--open-home', '--version', '-v']) {
		for (const option of ['-e', '--episode', '-episode', '-q', '-he', '-search-type', '--fileName', '--']) {
			for (const args of [
				[option, action],
				[action, option]
			]) {
				assert.deepEqual(parseDataDirArgs(args), { args, action }, `reserve the separate query in ${args.join(' ')}`);
			}
		}
		const literal = [`--fileName=${action}`, '--', `title-${action}`];
		assert.deepEqual(parseDataDirArgs(literal), { args: literal, delimiterIndex: 1, directory: undefined });
	}
	assert.deepEqual(parseDataDirArgs(['--service', '--home', 'profile', '--auth']), { args: ['--service', '--auth'], directory: 'profile' });
	assert.deepEqual(parseDataDirArgs(['--service', 'hidive', '--', '--home']), { args: ['--service', 'hidive', '--', '--home'], delimiterIndex: 2, directory: undefined });

	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-user-config-'));
	const userInfo = os.userInfo;
	os.userInfo = () => ({ ...userInfo(), homedir: directory });
	const install = path.join(directory, 'install with spaces');
	const defaults = path.join(root, 'config-defaults', 'config');
	const legacy = path.join(install, 'config');
	const profile = path.join(directory, process.platform === 'win32' ? 'AniDL' : '.AniDL');
	const custom = path.join(directory, 'different profile');
	const customConfig = path.join(custom, 'config');
	const fontFile = 'Rubik-Regular.ttf';
	const archive = path.join(install, 'anidl-data.zip');
	const other = path.join(directory, 'environment-override');
	const shellProfile = path.join(directory, 'shell profile');
	function runCli(args, status = 0, contentDirectory = '', anidlHome = '') {
		const child = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, script], {
			cwd: directory,
			env: {
				...process.env,
				DOTENV_CONFIG_PATH: path.join(directory, '.env'),
				isGUI: 'true', // The CLI entry point must override an inherited GUI setting.
				HOME: directory,
				USERPROFILE: directory,
				APPDATA: directory,
				ANIDL_HOME: anidlHome,
				ANIDL_CONFIG_FIXTURE: directory,
				ANIDL_CONFIG_FIXTURE_ARGS: JSON.stringify(args),
				contentDirectory
			},
			encoding: 'utf8',
			timeout: 15_000
		});
		const output = child.stdout + child.stderr;
		assert.equal(child.status, status, output + String(child.error ?? ''));
		return child;
	}
	function run(...params) {
		const { stdout, stderr } = runCli(...params);
		return stdout + stderr;
	}
	try {
		const { bundledFontFiles } = require('../modules/module.archive-fonts.ts');
		const fontNames = bundledFontFiles.filter((name) => name !== 'README.md');
		const starterFiles = new Map([
			...fixtureEntries(defaults)
				.filter((name) => name.endsWith('.yml'))
				.map((name) => [`config/${name}`, fs.readFileSync(path.join(defaults, name))]),
			...fontNames.map((name) => [`fonts/${name}`, Buffer.from(name)]),
			['widevine/never-copy.wvd', Buffer.from('unlisted')],
			['../outside.txt', Buffer.from('unlisted')]
		]);
		const starterZip = dataZip(starterFiles);
		fs.mkdirSync(legacy, { recursive: true });
		fs.writeFileSync(archive, starterZip);
		fs.writeFileSync(path.join(legacy, 'cli-defaults.yml'), 'global:\n  q: 7\n');
		fs.writeFileSync(path.join(legacy, 'cr_token.yml'), 'refresh_token: synthetic-legacy-token\n');
		fs.mkdirSync(path.join(install, 'widevine'));
		fs.writeFileSync(path.join(install, 'widevine', 'legacy-device.wvd'), 'synthetic device');
		const invalid = path.join(directory, 'invalid-profile');
		assert.match(run(['--home', invalid, '--home', custom], 1), /once per command/);
		assert.match(run(['--home', '--help'], 1), /followed by a folder path/);
		assert.match(run(['--service', 'hidive', '-e', '--home', invalid], 1), /Provide a value for -e before --home/);
		assert.match(run(['--home=$ANIDL_UNSET_FOR_CONFIG_FIXTURE/path', '--help'], 1), /Environment variable ANIDL_UNSET_FOR_CONFIG_FIXTURE is not set/);
		assert.match(run(['--help'], 1, other, '$ANIDL_UNSET_FOR_CONFIG_FIXTURE/path'), /not set for ANIDL_HOME/);
		const invalidQuery = runCli(['--home', invalid, '--show-home'], 1, other, shellProfile);
		assert.equal(invalidQuery.stdout, '');
		assert.match(invalidQuery.stderr, /Use --show-home on its own/);
		assert.equal(fs.existsSync(invalid), false);
		assert.equal(fs.existsSync(shellProfile), false);
		assert.equal(fs.existsSync(profile), false);

		// First-run and recovery messages must stay out of single-value stdout.
		const versionRoot = path.join(directory, 'version profile');
		const version = runCli(['--version'], 0, versionRoot);
		assert.match(version.stdout.trimEnd(), /^\d+\.\d+\.\d+ \([^)]+\) \[Rev\d+\]$/);
		assert.match(version.stderr, /Initializing the AniDL data folder/);
		assert(fs.existsSync(path.join(versionRoot, 'config', 'cli-defaults.yml')));
		fs.unlinkSync(path.join(versionRoot, 'config', 'gui.yml'));
		const repair = runCli(['--service', 'crunchy', '--show-home', '--debug'], 0, versionRoot);
		assert.match(repair.stderr, /\[DEBUG\].*contentDirectory/);
		assert.equal(repair.stdout.trimEnd(), versionRoot);
		assert.match(repair.stderr, /Restored AniDL profile entries[\s\S]*config\/gui.yml/);
		const selected = runCli(['--service=hidive', '--debug', '--show-home'], 0, other, './a & b');
		assert.match(selected.stderr, /\[DEBUG\].*ANIDL_HOME/);
		assert(selected.stderr.includes(`[DEBUG] --show-home: Resolved data folder: ${selected.stdout.trimEnd()}`));
		assert(path.isAbsolute(selected.stdout.trimEnd()));
		assert.equal(fs.realpathSync(selected.stdout.trimEnd()), fs.realpathSync(path.join(directory, 'a & b')));
		assert.match(selected.stderr, /Initializing the AniDL data folder/);
		assert.equal(fs.existsSync(path.join(directory, 'a & b', 'config', 'cli-defaults.yml')), true);
		const debugVersion = runCli(['--service', 'hidive', '-v', '--debug'], 0, other, './a & b');
		assert.equal(debugVersion.stdout, version.stdout);
		assert.equal(debugVersion.stderr.trimEnd(), `[DEBUG] -v: Node ${process.version} | ${process.platform} ${process.arch}`);
		const invalidHome = runCli(['--show-home', '--debug'], 1, other, '$ANIDL_UNSET_FOR_CONFIG_FIXTURE/path');
		assert.equal(invalidHome.stdout, '');
		assert.match(invalidHome.stderr, /\[DEBUG\].*ANIDL_HOME[\s\S]*not set for ANIDL_HOME/);
		assert(!invalidHome.stderr.includes(other), 'a bad shell override must not report an unused fallback');
		assert(!invalidHome.stderr.includes('Resolved data folder'));

		const firstRun = run(['--home', '$HOME/different profile', '--help'], 0, other, '$HOME/shell profile');
		assert.match(firstRun, /Initializing the AniDL data folder from anidl-data.zip/);
		assert.match(firstRun, /--home.*AniDL data root/);
		assert.doesNotMatch(firstRun, /using the system ZIP extractor/);
		assert.deepEqual(fixtureEntries(custom).sort(), ['bin', 'config', 'fonts', 'instances', 'logs', 'playready', 'videos', 'widevine']);
		for (const name of fixtureEntries(customConfig)) assert.deepEqual(fs.readFileSync(path.join(customConfig, name)), starterFiles.get(`config/${name}`));
		assert.equal(fs.existsSync(profile), false);
		assert.equal(fs.existsSync(shellProfile), false, 'the CLI option takes precedence over ANIDL_HOME');
		assert.equal(fs.existsSync(other), false);
		const fromShell = runCli(['--show-home', '--debug'], 0, other, '%APPDATA%/shell profile');
		assert.equal(fromShell.stdout.trimEnd(), shellProfile);
		assert.match(fromShell.stderr, /\[DEBUG\].*ANIDL_HOME/);
		assert(fs.existsSync(path.join(shellProfile, 'config', 'cli-defaults.yml')));
		assert.equal(fs.existsSync(other), false, 'ANIDL_HOME takes precedence over contentDirectory');
		assert.equal(fs.existsSync(path.join(customConfig, 'cr_token.yml')), false, 'legacy credentials are not copied');
		assert.deepEqual(fixtureEntries(path.join(custom, 'widevine')), []);
		assert.deepEqual(fixtureEntries(path.join(custom, 'playready')), []);
		assert.deepEqual(fixtureEntries(path.join(custom, 'fonts')).sort(), fontNames.sort());
		assert.deepEqual(fs.readFileSync(path.join(custom, 'fonts', fontFile)), starterFiles.get(`fonts/${fontFile}`));
		assert.equal(fs.existsSync(path.join(directory, 'outside.txt')), false);

		const local = 'global:\n  q: 4\n  dir: misleading-config-value\n';
		const missingFont = 'Rubik-Italic.ttf';
		fs.writeFileSync(path.join(customConfig, 'cli-defaults.yml'), local);
		fs.writeFileSync(path.join(custom, 'fonts', fontFile), 'custom test font');
		fs.unlinkSync(path.join(customConfig, 'bin-path.yml'));
		fs.unlinkSync(path.join(custom, 'fonts', missingFont));
		fs.renameSync(path.join(custom, 'logs'), path.join(directory, 'previous-logs'));
		const repairZip = dataZip(new Map(['config/bin-path.yml', `fonts/${missingFont}`].map((name) => [name, starterFiles.get(name)])), { compressed: true });
		fs.writeFileSync(archive, repairZip);
		const partialRun = run(['--service', 'hidive', '--addArchive', '-s', '1234', '--skipUpdate', '-home', '%HOME%/different profile'], 0, other, shellProfile);
		assert.equal(partialRun.match(/\[WARN\] AniDL is using the system ZIP extractor/g)?.length, 1);
		assert.match(partialRun, new RegExp(`Restored AniDL profile entries in .+:\\r?\\n  logs/\\r?\\n  config/bin-path.yml\\r?\\n  fonts/${missingFont}\\r?\\n`));
		assert.match(fs.readFileSync(path.join(custom, 'logs', 'hidive', 'latest.log'), 'utf8'), /Added 1234/);
		assert.equal(fs.readFileSync(path.join(customConfig, 'cli-defaults.yml'), 'utf8'), local);
		assert.equal(fs.readFileSync(path.join(custom, 'fonts', fontFile), 'utf8'), 'custom test font');
		assert.deepEqual(fs.readFileSync(path.join(customConfig, 'bin-path.yml')), starterFiles.get('config/bin-path.yml'));
		assert.deepEqual(fs.readFileSync(path.join(custom, 'fonts', missingFont)), starterFiles.get(`fonts/${missingFont}`));
		assert.deepEqual(fs.readFileSync(archive), repairZip);
		assert.deepEqual(fixtureEntries(path.join(custom, 'fonts')).sort(), fontNames);
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(customConfig, 'archive.json'), 'utf8')).hidive.s[0], { id: '1234', already: [] });
		assert.equal(fs.existsSync(profile), false, 'a custom root never creates or pre-populates the default root');
		assert.equal(fs.existsSync(path.join(shellProfile, 'config', 'archive.json')), false);
		assert.equal(fs.existsSync(path.join(legacy, 'archive.json')), false);
		assert.equal(fs.existsSync(path.join(directory, 'misleading-config-value')), false);
		output.log('Packaged partial recovery uses the system ZIP fallback for compressed entries, reports restored paths, and preserves the existing profile.');

		fs.writeFileSync(archive, starterZip);
		fs.mkdirSync(profile);
		assert.deepEqual(fixtureEntries(profile), []);
		run(['--service', 'hidive', '--addArchive', '-s', '8080', '--skipUpdate']);
		const packagedHome = runCli(['--show-home', '--debug']);
		assert.equal(packagedHome.stdout.trimEnd(), profile);
		assert.match(packagedHome.stderr, /\[DEBUG\].*packaged default/);
		assert.deepEqual(fs.readFileSync(path.join(profile, 'config', 'cli-defaults.yml')), fs.readFileSync(path.join(defaults, 'cli-defaults.yml')));
		assert.deepEqual(fs.readFileSync(path.join(profile, 'fonts', fontFile)), starterFiles.get(`fonts/${fontFile}`));
		assert.deepEqual(fixtureEntries(path.join(profile, 'widevine')), []);
		assert.deepEqual(fixtureEntries(path.join(profile, 'playready')), []);
		assert.equal(fs.readFileSync(path.join(legacy, 'cr_token.yml'), 'utf8'), 'refresh_token: synthetic-legacy-token\n');
		assert.equal(fs.existsSync(path.join(profile, 'config', 'cr_token.yml')), false);
		const linked = path.join(directory, 'linked-profile');
		fs.symlinkSync(custom, linked, process.platform === 'win32' ? 'junction' : 'dir');
		run(['--home', './linked-profile']);
		assert(fs.lstatSync(linked).isSymbolicLink());
		assert.equal(fs.readFileSync(path.join(linked, 'config', 'cli-defaults.yml'), 'utf8'), local);

		// A complete profile needs no starter files. A partial profile can still start if repair is unavailable.
		fs.writeFileSync(archive, dataZip(starterFiles, { compressed: true, badChecksumFor: `fonts/${fontFile}` }));
		assert.doesNotMatch(run(['--help']), /Could not restore|Restored AniDL profile entries|Initializing the AniDL data folder|using the system ZIP extractor/);
		fs.renameSync(profile, path.join(directory, 'initialized-profile'));
		fs.mkdirSync(path.join(profile, 'widevine'), { recursive: true });
		const damagedRun = run(['--help']);
		assert.match(damagedRun, /using the system ZIP extractor/);
		assert.match(damagedRun, /Could not restore missing AniDL starter files/);
		assert.deepEqual(fixtureEntries(path.join(profile, 'widevine')), [], 'an empty device folder is user-managed');
		assert.deepEqual(fixtureEntries(path.join(profile, 'config')), []);
		assert.deepEqual(fixtureEntries(path.join(profile, 'fonts')), []);
		fs.renameSync(profile, path.join(directory, 'device-only-profile'));
		fs.mkdirSync(profile);
		fs.writeFileSync(path.join(profile, '.keep'), 'keep my existing data');
		fs.unlinkSync(archive);
		assert.match(run(['--home', profile, '--help']), /Could not restore missing AniDL starter files/);
		assert.equal(fs.readFileSync(path.join(profile, '.keep'), 'utf8'), 'keep my existing data');
		assert.deepEqual(fixtureEntries(path.join(profile, 'config')), []);
		const uninitialized = path.join(directory, 'needs-from-zip');
		fs.writeFileSync(archive, 'damaged archive');
		assert.match(run(['--home', uninitialized, '--help'], 1), /Could not prepare the AniDL data folder/);
		assert.equal(fs.existsSync(uninitialized), false);
		fs.writeFileSync(archive, dataZip(starterFiles, { compressed: true }));
		const recoveredRun = run(['--home', uninitialized, '--help']);
		assert.equal(recoveredRun.match(/\[WARN\] AniDL is using the system ZIP extractor/g)?.length, 1);
		assert.match(recoveredRun, /Initializing the AniDL data folder from anidl-data.zip/);
		assert.deepEqual(fs.readFileSync(path.join(uninitialized, 'config', 'cli-defaults.yml')), starterFiles.get('config/cli-defaults.yml'));
		assert.deepEqual(fixtureEntries(path.join(uninitialized, 'fonts')).sort(), fontNames);
		assert.equal(fs.existsSync(path.join(directory, 'outside.txt')), false);
		output.log('Packaged first-run recovery initializes empty profiles and missing homes, including the system ZIP fallback.');

		const { seedReleaseUserData, seedUserData } = require('../modules/module.user-config.ts');
		const interrupted = path.join(directory, 'interrupted');
		const alias = path.join(directory, 'interrupted alias');
		fs.mkdirSync(interrupted);
		fs.symlinkSync(interrupted, alias, process.platform === 'win32' ? 'junction' : 'dir');
		const renameSync = fs.renameSync;
		const tmpdir = os.tmpdir;
		try {
			fs.renameSync = (from, to) => {
				if (to === path.join(interrupted, 'fonts')) {
					os.tmpdir = () => path.join(directory, 'other launcher temp');
					assert.throws(() => seedUserData(alias, path.dirname(defaults)), /setup is in progress/);
					assert.throws(() => seedReleaseUserData(alias, archive), /setup is in progress/);
					throw new Error('synthetic interrupted publication');
				}
				return renameSync(from, to);
			};
			assert.throws(() => seedReleaseUserData(interrupted, archive), /synthetic interrupted publication/);
		} finally {
			fs.renameSync = renameSync;
			os.tmpdir = tmpdir;
		}
		fs.writeFileSync(archive, 'damaged after interruption');
		fs.writeFileSync(path.join(interrupted, 'config', 'cli-defaults.yml'), local);
		fs.mkdirSync(path.join(interrupted, 'fonts'));
		fs.writeFileSync(path.join(interrupted, 'fonts', 'custom.ttf'), 'keep');
		assert.throws(() => seedReleaseUserData(alias, archive), /already exists/);
		assert.equal(fs.readFileSync(path.join(interrupted, 'fonts', 'custom.ttf'), 'utf8'), 'keep');
		fs.renameSync(path.join(interrupted, 'fonts'), path.join(directory, 'saved fonts'));
		run(['--home', alias, '--help']);
		assert.equal(fs.readFileSync(path.join(interrupted, 'config', 'cli-defaults.yml'), 'utf8'), local);
		assert.deepEqual(fixtureEntries(path.join(interrupted, 'fonts')).sort(), fontNames);
		assert.deepEqual(fixtureEntries(interrupted).sort(), fixtureEntries(custom).sort());
		const privateRoot = path.join(directory, 'private-root');
		const lookalike = '.anidl-initializing-00000000-0000-4000-8000-000000000000';
		fs.mkdirSync(path.join(privateRoot, lookalike), { recursive: true });
		seedReleaseUserData(privateRoot, archive);
		assert(fs.statSync(path.join(privateRoot, lookalike)).isDirectory());
		assert.deepEqual(fixtureEntries(path.join(privateRoot, 'config')), []);
		fs.writeFileSync(archive, starterZip);
		const noHardLinks = path.join(directory, 'filesystem without hard links');
		fs.mkdirSync(path.join(noHardLinks, 'widevine'), { recursive: true });
		const linkSync = fs.linkSync;
		const lstatSync = fs.lstatSync;
		const copyFileSync = fs.copyFileSync;
		const info = globalThis.console.info;
		const warn = globalThis.console.warn;
		const restored = [];
		const warnings = [];
		const racedFile = path.join(noHardLinks, 'config', 'gui.yml');
		const unreadable = path.join(noHardLinks, 'fonts', fontFile);
		const unwritable = path.join(noHardLinks, 'fonts', missingFont);
		try {
			globalThis.console.info = (...args) => restored.push(args.join(' '));
			globalThis.console.warn = (...args) => warnings.push(args.join(' '));
			fs.lstatSync = (file, ...args) => {
				if (file === unreadable) throw Object.assign(new Error('synthetic inaccessible starter'), { code: 'EACCES' });
				return lstatSync(file, ...args);
			};
			fs.linkSync = (_source, target) => {
				if (target === racedFile) fs.writeFileSync(racedFile, 'port: 4444\n', { flag: 'wx' });
				throw Object.assign(new Error('synthetic unsupported hard link'), { code: 'ENOTSUP' });
			};
			fs.copyFileSync = (source, target, flags) => {
				if (target === unwritable) throw Object.assign(new Error('synthetic read-only starter'), { code: 'EACCES' });
				return copyFileSync(source, target, flags);
			};
			seedReleaseUserData(noHardLinks, archive);
		} finally {
			globalThis.console.info = info;
			globalThis.console.warn = warn;
			fs.linkSync = linkSync;
			fs.lstatSync = lstatSync;
			fs.copyFileSync = copyFileSync;
		}
		assert.deepEqual(fs.readFileSync(path.join(noHardLinks, 'config', 'cli-defaults.yml')), starterFiles.get('config/cli-defaults.yml'));
		assert.equal(fs.readFileSync(racedFile, 'utf8'), 'port: 4444\n');
		assert.deepEqual(
			fixtureEntries(path.join(noHardLinks, 'config')).sort(),
			fixtureEntries(defaults)
				.filter((name) => name.endsWith('.yml'))
				.sort()
		);
		assert.deepEqual(
			fixtureEntries(path.join(noHardLinks, 'fonts')).sort(),
			fontNames.filter((name) => name !== fontFile && name !== missingFont)
		);
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /Check access to the data folder/);
		assert.equal(restored.length, 1);
		assert.match(restored[0], /config\/cli-defaults.yml/);
		assert.doesNotMatch(restored[0], /config\/gui.yml|fonts\/Rubik-(Regular|Italic).ttf/);
		seedReleaseUserData(noHardLinks, archive);
		assert.deepEqual(fixtureEntries(path.join(noHardLinks, 'fonts')).sort(), fontNames);
	} finally {
		os.userInfo = userInfo;
		removeFixture(directory);
	}
	output.log('Per-user config paths, initialization, CLI overrides and legacy isolation passed.');
}
