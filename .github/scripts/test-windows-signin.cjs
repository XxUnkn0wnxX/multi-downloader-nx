'use strict';
/* global __dirname, console, process, require */
/* eslint-disable @typescript-eslint/no-require-imports, no-console */

const { spawnSync, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const assert = (condition, message) => {
	if (!condition) throw new Error(message);
};

function patchDisposableHelper(file, sentinel) {
	const source = fs.readFileSync(file, 'utf8');
	const load = 'await contents.loadURL(signIn.url.href).catch(() => finish(3));';
	assert(source.split(load).length === 2, 'Expected one final helper loadURL line; refusing to patch this build.');
	const replacement = `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, JSON.stringify({ electron: process.versions.electron, executable: process.execPath, windowCreated: !!window && !!window.webContents }));\n\twindow.close();`;
	fs.writeFileSync(file, source.replace(load, replacement), 'utf8');
}

function main() {
	assert(process.platform === 'win32' && process.arch === 'x64', 'Run this test on a native Windows x64 runner.');
	const archive = path.resolve(process.argv[2] || '');
	assert(process.argv[2] && fs.existsSync(archive) && path.extname(archive).toLowerCase() === '.7z', 'Usage: node test-windows-signin.cjs <windows-x64-cli.7z>');
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'AniDL Windows sign-in '));
	process.once('exit', () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
	const extracted = path.join(temp, 'package with spaces');
	fs.mkdirSync(extracted);
	console.log('Progress: extracting the supplied archive into a temporary path with spaces.');
	execFileSync('7z', ['x', archive, `-o${extracted}`, '-y'], { timeout: 120_000, stdio: 'ignore', windowsHide: true });
	const root = path.join(extracted, 'multi-downloader-nx-windows-x64-cli');
	const exe = path.join(root, 'aniDL.exe');
	const helper = path.join(root, 'crunchyroll-phone-signin.cjs');
	const zipName = fs.readdirSync(root).find((name) => /^electron-v[\d.]+-win32-x64\.zip$/i.test(name));
	assert(fs.existsSync(exe) && fs.existsSync(helper) && zipName, 'Packaged CLI, helper or adjacent Electron ZIP is missing.');
	const version = zipName.match(/^electron-v([\d.]+)-/i)[1];
	const expected = JSON.parse(fs.readFileSync(path.join(__dirname, '../../modules/crunchyroll-signin-runtimes.json'), 'utf8')).sha256[`${version}-win32-x64`];
	assert(
		createHash('sha256')
			.update(fs.readFileSync(path.join(root, zipName)))
			.digest('hex') === expected,
		'Bundled Electron ZIP failed its published checksum.'
	);
	assert(!fs.existsSync(path.join(root, 'crunchyroll-signin-runtime')), 'Obsolete extracted runtime folder is present.');
	assert(!fs.existsSync(path.join(root, 'electron-runtime')), 'Fresh package unexpectedly contains an extracted runtime.');
	const sentinel = path.join(temp, 'window created.json');
	const trace = path.join(temp, 'stage trace.txt');
	patchDisposableHelper(helper, sentinel);
	const cwd = path.join(temp, 'different working directory');
	fs.mkdirSync(cwd);
	console.log('Progress: launching packaged aniDL.exe --service crunchy --device android --debug from a different working directory.');
	const keys = ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMSPEC', 'PATHEXT'];
	const env = Object.fromEntries(keys.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
	const child = spawnSync(exe, ['--service', 'crunchy', '--device', 'android', '--debug'], {
		cwd,
		env: { ...env, ANIDL_CRUNCHY_PHONE_TRACE: trace },
		timeout: 90_000,
		encoding: 'utf8',
		windowsHide: true,
		maxBuffer: 1024 * 1024
	});
	console.log(`Progress: CLI exit code ${child.status ?? 'unknown'}${child.signal ? ` (${child.signal})` : ''}; output received: ${!!(child.stdout || child.stderr)}.`);
	for (const line of (child.stdout ?? '').split(/\r?\n/)) {
		if (line.startsWith('[DEBUG] Crunchyroll window: ')) console.log(line);
	}
	const stages = (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '')
		.trim()
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line).event);
	console.log(`Progress: helper trace events: ${stages.length ? stages.join(', ') : 'none recorded'}.`);
	const runtimePath = path.join(root, 'electron-runtime');
	console.log(
		`Progress: runtime after launch: marker=${fs.existsSync(path.join(runtimePath, '.anidl-runtime')) ? 'present' : 'missing'}, executable=${fs.existsSync(path.join(runtimePath, 'electron.exe')) ? 'present' : 'missing'}.`
	);
	assert(!child.error, `Packaged CLI process failed: ${child.error?.code || 'unknown process error'}.`);
	assert(
		fs.existsSync(sentinel),
		`No BrowserWindow was created. Child exit code: ${child.status ?? 'unknown'}; helper trace events: ${stages.length ? stages.join(', ') : 'none'}.`
	);
	const result = JSON.parse(fs.readFileSync(sentinel, 'utf8'));
	const marker = fs.readFileSync(path.join(runtimePath, '.anidl-runtime'), 'utf8');
	const runtimeExe = path.join(runtimePath, 'electron.exe');
	const digest = createHash('sha256')
		.update(fs.readFileSync(path.join(root, zipName)))
		.digest('hex');
	assert(/^[a-f0-9]{64}$/.test(marker) && marker === digest, 'Runtime marker does not match the adjacent Electron ZIP.');
	assert(
		fs.existsSync(runtimeExe) && path.resolve(result.executable).toLowerCase() === path.resolve(runtimeExe).toLowerCase(),
		'Helper did not use the flat packaged electron.exe.'
	);
	assert(result.windowCreated && result.electron, 'Electron did not confirm BrowserWindow creation.');
	assert(!process.env.LOCALAPPDATA || !fs.existsSync(path.join(process.env.LOCALAPPDATA, 'AniDL', 'phone-signin')), 'Legacy per-user runtime extraction was used.');
	console.log(`PASS: Electron ${result.electron} created BrowserWindow; sign-in was cancelled before loading a URL.`);
}

process.on('uncaughtException', (error) => {
	console.error(`FAIL: ${error.message}`);
	process.exitCode = 1;
});
main();
