import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { URL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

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
function buildFiles(rmSync) {
	const exports = {};
	files.runInNewContext({ exports, require: (id) => (id === 'node:fs' ? { rmSync } : undefined) });
	return exports;
}

const { archiveExclusions, isDesktopMetadata } = buildFiles();
for (const name of ['.DS_Store', '.directory', 'desktop.ini', 'Thumbs.db', 'ehthumbs.db']) {
	assert(isDesktopMetadata(name));
	assert(archiveExclusions.includes('-xr!' + name));
}
assert(isDesktopMetadata('._guide.md'));
assert(archiveExclusions.includes('-xr!._?*'));
for (const name of ['.keep', 'guide.md', 'Thumbs.db.txt', '.AniDL']) assert(!isDesktopMetadata(name));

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
async function packageWindows(file, failAt) {
	const calls = [];
	const runtime = { argv: ['node', 'modules/build', 'windows-x64'] };
	const noop = () => {};
	const deps = {
		'node:console': { info: noop, error: noop },
		'../package.json': { short_name: 'aniDL' },
		'./module.build-7zip': { resolve7Zip: () => file },
		'./module.build-files': buildFiles((dir) => calls.push(['removed', dir])),
		'./module.archive-fonts': { copyFontGuides: noop },
		'./module.archive-docs': { copyReleaseDocs: noop },
		'./module.archive-launchers': { copyTerminalLaunchers: noop },
		'./module.crunchy-phone-runtime': { stagePhoneRuntimeArchive: noop },
		'./module.data-archive': { dataArchiveName: 'anidl-data.zip' },
		'./module.user-config': { stageReleaseUserData: noop },
		'@yao-pkg/pkg': { exec: noop },
		removeNPMAbsolutePaths: () => calls.push('cleanup'),
		esbuild: { build: () => ({}) },
		path: win32,
		fs: {
			existsSync: () => false,
			mkdirSync: noop,
			copyFileSync: noop,
			mkdtempSync: () => 'C:\\stage with spaces',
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
const firstArchive = [
	'cleanup',
	[standard, 'a', '-tzip', '-mx=0', ...archiveExclusions, win32.resolve(base, 'anidl-data.zip'), '.', 'C:\\stage with spaces'],
	['removed', 'C:\\stage with spaces']
];
assert.deepEqual((await packageWindows(offPath.file, '-tzip')).calls, firstArchive);
assert.deepEqual((await packageWindows(simulate().file, '-t7z')).calls, [...firstArchive, [standard, 'a', '-t7z', ...archiveExclusions, base + '.7z', base, undefined]]);
