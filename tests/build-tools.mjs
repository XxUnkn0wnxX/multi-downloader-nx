import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import output from 'node:console';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import vm from 'node:vm';
import ignore from 'ignore';
import ts from 'typescript';
import { removeFixture } from './fixture-files.mjs';

function compile(name) {
	const source = readFileSync(new URL(`../modules/${name}.ts`, import.meta.url), 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	});
	return new vm.Script(outputText, { filename: name });
}

const resolver = compile('module.build-7zip');
const builder = compile('build');
const files = compile('module.build-files');
function buildFiles(rmSync, write) {
	const exports = {};
	files.runInNewContext({ exports, require: (id) => (id === 'node:fs' ? { rmSync, writeFileSync: write } : undefined) });
	return exports;
}

const { writeArchiveExclusions, isDesktopMetadata } = buildFiles(undefined, writeFileSync);
const canonical = ['.DS_Store', '.directory', 'desktop.ini', 'Thumbs.db', 'ehthumbs.db'];
const mixedCase = ['.DS_STORE', '.DirecTory', 'Desktop.INI', 'Thumbs.DB', 'EHThumbs.Db'];
const ordinary = ['.keep', 'guide.md', 'Thumbs.db.txt', 'desktop.ini.old', '._'];
const samples = [...mixedCase, '._guide.md', ...ordinary];
const rules = ignore({ ignorecase: false }).add(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'));
for (const name of [...canonical, ...samples]) {
	const metadata = !ordinary.includes(name);
	assert.equal(isDesktopMetadata(name), metadata, name);
	assert.equal(rules.ignores('docs/nested/' + name), metadata, name);
}
assert(!isDesktopMetadata('.AniDL'));

// Bypass staging to simulate files created by a desktop application just before packaging.
const archivers = ['7z', '7zz'].filter((tool) => spawnSync(tool, ['i'], { stdio: 'ignore', timeout: 5000 }).status === 0);
if (!archivers.length) output.log('# SKIP real archive filter checks require 7z or 7zz on PATH');
for (const tool of archivers) {
	const work = mkdtempSync(join(tmpdir(), 'anidl-archive-filter-'));
	try {
		const archiveExclusions = writeArchiveExclusions(join(work, 'desktop-files.txt'));
		const nested = join(work, 'staged', 'docs', 'nested');
		mkdirSync(nested, { recursive: true });
		for (const name of samples) writeFileSync(join(nested, name), name);
		// A global case-insensitive archive mode rejects these as duplicate filenames.
		const caseSensitive = !existsSync(join(nested, 'Guide.md'));
		if (caseSensitive) writeFileSync(join(nested, 'Guide.md'), 'second guide');
		for (const format of ['zip', '7z']) {
			const archive = join(work, 'package.' + format);
			const cwd = format === 'zip' ? join(work, 'staged') : work;
			execFileSync(tool, ['a', '-t' + format, ...archiveExclusions, archive, format === 'zip' ? '.' : 'staged'], { cwd, timeout: 10000 });
			const list = execFileSync(tool, ['l', '-slt', '-ba', archive], { encoding: 'utf8', timeout: 10000 });
			const names = Array.from(list.matchAll(/^Path = (.+)$/gm), ([, entry]) => win32.basename(entry));
			for (const name of samples) assert.equal(names.includes(name), ordinary.includes(name), `${tool} ${format}: ${name}`);
			assert(!names.includes('desktop-files.txt'));
			if (caseSensitive) assert(names.includes('Guide.md'), `${tool} ${format}: missing case-distinct file`);
		}
	} finally {
		removeFixture(work);
	}
}

// A PowerShell 7 caller can put an incompatible archive module ahead of Windows PowerShell's own copy.
if (process.platform === 'win32' && archivers.length) {
	const work = mkdtempSync(join(tmpdir(), 'AniDL first sign-in '));
	try {
		const shadow = join(work, 'Modules', 'Microsoft.PowerShell.Archive');
		mkdirSync(shadow, { recursive: true });
		writeFileSync(join(shadow, 'Microsoft.PowerShell.Archive.psm1'), "function Expand-Archive { throw 'Unexpected inherited archive module' }");
		const key = 'fixture-win32-x64';
		const archive = join(work, 'electron-v' + key + '.zip');
		writeFileSync(join(work, 'crunchyroll-phone-signin.cjs'), '');
		writeFileSync(join(work, 'electron.exe'), 'fixture only');
		execFileSync(archivers[0], ['a', '-tzip', archive, 'electron.exe'], { cwd: work, timeout: 10000 });
		const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
		const require = createRequire(import.meta.url);
		const runtime = {};
		const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: work, TMP: work, PSModulePath: join(work, 'Modules') };
		compile('module.crunchy-phone-runtime').runInNewContext({
			exports: runtime,
			process: { env, platform: 'win32', arch: 'x64', pkg: {}, execPath: join(work, 'aniDL.exe'), stdout: { write() {} } },
			require(id) {
				if (id === './module.crunchy-session-store') return { withFileLock: (_file, _lock, run) => run() };
				if (id === './crunchyroll-signin-runtimes.json') return { defaultVersion: 'fixture', sha256: { [key]: digest } };
				return require(id);
			}
		});
		const executable = await runtime.resolvePhoneRuntime();
		assert.equal(readFileSync(executable, 'utf8'), 'fixture only');
		assert.equal(readFileSync(join(work, 'electron-runtime', '.anidl-runtime'), 'utf8'), digest);
		assert.equal(runtime.phoneWindowEnvironment().PSModulePath, join(work, 'Modules'));
	} finally {
		removeFixture(work);
	}
}

// Simulate desktop metadata arriving between directory enumeration and rmdir.
for (const code of ['ENOTEMPTY', 'EACCES', 'persistent']) {
	let attempts = 0;
	const { removeBuildOutput } = buildFiles((target, options) => {
		assert.equal(target, 'lib/node_modules');
		assert.equal(options.recursive, true);
		attempts++;
		if (attempts === 1 || code === 'persistent') throw Object.assign(new Error('cleanup failed'), { code: code === 'persistent' ? 'ENOTEMPTY' : code });
	});
	const clean = () => removeBuildOutput('lib/node_modules');
	if (code === 'ENOTEMPTY') clean();
	else assert.throws(clean, /cleanup failed/);
	assert.equal(attempts, code === 'EACCES' ? 1 : 2);
}

const standard = 'C:\\Program Files\\7-Zip\\7z.exe';
const custom = 'D:\\Tools & Utilities\\7z.exe';
const cmd = 'C:\\Windows\\System32\\cmd.exe';

function simulate({ files = [], install = 0, installed = standard, ci = '', tty = true, platform = 'win32', launcher = true } = {}) {
	const env = { PATH: 'relative;"D:\\Tools & Utilities";C:\\broken', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\User\\Local', SystemRoot: 'C:\\Windows', CI: ci };
	const original = { ...env };
	const messages = [];
	const probes = [];
	const installs = [];
	const tools = new Set(files);
	const windows = platform === 'win32';
	const script = windows ? '/source/dev-build-windows.cmd' : '/source/tools/install-build-tool.sh';
	const deps = {
		'node:path': { win32, join: posix.join },
		'node:console': { error: (line) => messages.push(line) },
		'node:fs': { existsSync: (file) => tools.has(file) || (launcher && file === script) },
		'node:child_process': {
			spawnSync(file, args, options) {
				if (file === (windows ? cmd : 'sh')) {
					assert.deepEqual(Array.from(args), windows ? ['/d', '/c', '.\\dev-build-windows.cmd', '--install-7zip'] : [script, '7zip']);
					assert.equal(options.stdio, 'inherit');
					assert.equal(options.cwd, '/source');
					installs.push(file);
					if (install === 0 && installed) tools.add(installed);
					return { status: install };
				}
				assert.deepEqual(Array.from(args), ['i']);
				probes.push(file);
				return { status: tools.has(file) && !file.includes('broken') ? 0 : 1 };
			}
		}
	};
	const exports = {};
	resolver.runInNewContext({ exports, require: (id) => deps[id], __dirname: '/source/modules', process: { env, platform, stdin: { isTTY: tty }, stdout: { isTTY: tty } } });
	const file = exports.resolve7Zip();
	assert.deepEqual(env, original, 'the build must leave PATH and the environment alone');
	return { file, probes, installs, error: messages.join('\n') };
}

assert.equal(simulate({ files: [custom, standard] }).file, custom);
const offPath = simulate({ files: ['C:\\broken\\7z.exe', standard] });
assert.equal(offPath.file, standard);
assert.deepEqual(offPath.probes, ['C:\\broken\\7z.exe', standard]);
assert.deepEqual(offPath.installs, []);
for (const platform of ['linux', 'darwin', 'win32']) {
	const windows = platform === 'win32';
	if (!windows) {
		assert.equal(simulate({ platform, files: ['7z', '7zz'] }).file, '7z');
		assert.equal(simulate({ platform, files: ['7zz'] }).file, '7zz');
	}
	const installed = windows ? standard : '7zz';
	const recovered = simulate({ platform, installed, ci: 'false' });
	assert.equal(recovered.file, installed);
	assert.deepEqual(recovered.installs, [windows ? cmd : 'sh']);
	assert.deepEqual(recovered.probes, windows ? [standard] : ['7z', '7zz', '7z', '7zz']);
	for (const options of [{ tty: false }, { ci: 'true' }, { launcher: false }, { install: 1 }, { installed: null }]) {
		const result = simulate({ platform, ...options });
		assert.equal(result.file, undefined);
		assert.equal(result.installs.length, options.tty === false || options.ci || options.launcher === false ? 0 : 1);
		assert.match(result.error, windows ? /winget install --id 7zip\.7zip.*\n.*PATH/ : /7z or 7zz on PATH/);
		if (options.installed === null) assert.match(result.error, /still unavailable/);
	}
}

// Run the packaging entry point with inert inputs. No network, system tools or real files are used.
const scratch = 'C:\\stage with spaces';
const listFile = win32.join(scratch, 'desktop-files.txt');
async function packageWindows(file, failAt) {
	const calls = [];
	const runtime = { argv: ['node', 'modules/build', 'windows-x64'] };
	const noop = () => {};
	const deps = {
		'node:console': { info: noop, error: noop },
		'../package.json': { short_name: 'aniDL' },
		'./module.build-7zip': { resolve7Zip: () => file },
		'./module.build-files': buildFiles(
			(dir) => calls.push(['removed', dir]),
			(path, contents) => {
				const patterns = new Set(contents.split('\n'));
				for (const name of [...canonical, ...mixedCase, '._?*']) assert(patterns.has(name), name);
				for (const name of ordinary) assert(!patterns.has(name), name);
				calls.push(['exclusions', path]);
			}
		),
		'./module.archive-fonts': { copyFontGuides: noop },
		'./module.archive-docs': { copyReleaseDocs: noop },
		'./module.archive-launchers': { copyTerminalLaunchers: noop },
		'./module.crunchy-phone-runtime': { stagePhoneRuntimeArchive: noop },
		'./module.data-archive': { dataArchiveName: 'anidl-data.zip' },
		'./module.user-config': { stageReleaseUserData: (dir) => calls.push(['staged', dir]) },
		'@yao-pkg/pkg': { exec: noop },
		removeNPMAbsolutePaths: () => calls.push('cleanup'),
		esbuild: { build: () => ({}) },
		path: win32,
		fs: {
			existsSync: () => false,
			mkdirSync: noop,
			copyFileSync: noop,
			mkdtempSync: () => scratch,
			createReadStream: () => calls.push('checksum')
		},
		child_process: {
			execFileSync(exe, args, options) {
				calls.push([exe, ...args, options.cwd]);
				if (args[1] === failAt) throw new Error('archive failed');
			}
		}
	};
	const done = builder.runInNewContext({ process: runtime, exports: {}, require: (id) => deps[id] });
	if (failAt) await assert.rejects(done, /archive failed/);
	else await done;
	return { calls, status: runtime.exitCode };
}

assert.deepEqual(await packageWindows(undefined), { calls: [], status: 1 });
const base = './_builds/multi-downloader-nx-windows-x64-cli';
const filters = ['-ssc', '-xr@' + listFile];
const data = win32.join(scratch, 'data');
const firstArchive = ['cleanup', ['exclusions', listFile], ['staged', data], [standard, 'a', '-tzip', '-mx=0', ...filters, win32.resolve(base, 'anidl-data.zip'), '.', data]];
assert.deepEqual((await packageWindows(offPath.file, '-tzip')).calls, [...firstArchive, ['removed', scratch]]);
assert.deepEqual((await packageWindows(simulate().file, '-t7z')).calls, [
	...firstArchive,
	[standard, 'a', '-t7z', ...filters, base + '.7z', base, undefined],
	['removed', scratch]
]);
