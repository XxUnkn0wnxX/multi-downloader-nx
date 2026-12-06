'use strict';
/* global __dirname, console, process, require */
/* eslint-disable @typescript-eslint/no-require-imports, no-console */

const { spawnSync, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const extractionNotice = 'Extracting the AniDL sign-in runtime.';

const assert = (condition, message) => {
	if (!condition) throw new Error(message);
};

function patchDisposableHelper(file, phoneSentinel, webSentinel) {
	const source = fs.readFileSync(file, 'utf8');
	const load = 'await contents.loadURL(signIn.url.href).catch(() => finish(3));';
	assert(source.split(load).length === 2, 'Expected one final helper loadURL line; refusing to patch this build.');
	const deviceId = '00000000-0000-4000-8000-000000000001';
	const result = (mode, sentinel) =>
		`require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, JSON.stringify({ mode: '${mode}', electron: process.versions.electron, executable: process.execPath, windowCreated: !!window && !!window.webContents }));`;
	const replacement = [
		"if (process.argv.includes('--web-sign-in')) {",
		`\t${result('web', webSentinel)}`,
		'\tsetTimeout(() => window.close(), 500);',
		'} else {',
		'\tconst callback = new URL(signIn.url.href);',
		"\tcallback.pathname = '/android/oauth-callback';",
		"\tcallback.searchParams.set('code', 'TEST_CODE');",
		"\tcallback.searchParams.set('state', 'TEST_STATE_MISMATCH');",
		`\t${result('android', phoneSentinel)}`,
		`\tfinish(0, callback.href + '\\n${deviceId}\\n');`,
		'}'
	].join('\n');
	fs.writeFileSync(file, source.replace(load, replacement), 'utf8');
}

function packagedEnvironment(appData) {
	const keys = ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMSPEC', 'PATHEXT'];
	return { ...Object.fromEntries(keys.filter((key) => process.env[key]).map((key) => [key, process.env[key]])), APPDATA: appData };
}

function checkDataLayout(exe, cwd, appData) {
	const seedZip = path.join(path.dirname(exe), 'anidl-data.zip');
	const run = (args, anidlHome = '') => {
		const child = spawnSync(exe, args, {
			cwd,
			env: { ...packagedEnvironment(appData), ANIDL_HOME: anidlHome },
			timeout: 30_000,
			encoding: 'utf8',
			windowsHide: true
		});
		assert(!child.error && child.status === 0, `Packaged data initialization failed. ${child.error || child.stderr || child.stdout}`);
	};
	const profile = path.join(appData, 'AniDL');
	fs.mkdirSync(profile, { recursive: true });
	run(['--service', 'crunchy', '--help']);
	for (const name of ['bin', 'config', 'fonts', 'instances', 'logs', 'playready', 'videos', 'widevine']) {
		assert(fs.statSync(path.join(profile, name)).isDirectory(), `Missing data directory ${name}.`);
	}
	const binaryPath = path.join(profile, 'config', 'bin-path.yml');
	const binaryConfig = fs.readFileSync(binaryPath, 'utf8');
	assert(/^# ffmpeg:/m.test(binaryConfig) && !/^[^#\s]/m.test(binaryConfig), 'Packaged binary discovery must be automatic.');
	const fontPath = path.join(profile, 'fonts', 'Rubik-Regular.ttf');
	assert(fs.existsSync(fontPath), 'Missing bundled font in the data folder.');
	assert(!fs.readdirSync(path.join(profile, 'widevine')).length, 'Fresh profiles must leave device setup to the user.');
	const font = fs.readFileSync(fontPath);
	const localDefaultsPath = path.join(profile, 'config', 'cli-defaults.yml');
	const localDefaults = 'global:\n  q: 4\n';
	fs.writeFileSync(localDefaultsPath, localDefaults);
	fs.unlinkSync(binaryPath);
	fs.unlinkSync(fontPath);
	const ignored = path.join(cwd, 'ignored environment profile');
	run(['--home', profile, '--help'], ignored);
	assert(!fs.existsSync(ignored), '--home did not override ANIDL_HOME.');
	assert(fs.readFileSync(binaryPath, 'utf8') === binaryConfig, 'Packaged recovery did not restore the missing YAML.');
	assert(fs.readFileSync(fontPath).equals(font), 'Packaged recovery did not restore the missing font.');
	assert(fs.readFileSync(localDefaultsPath, 'utf8') === localDefaults, 'Packaged recovery replaced existing settings.');
	const existing = path.join(cwd, 'existing profile');
	fs.mkdirSync(path.join(existing, 'widevine'), { recursive: true });
	const backup = seedZip + '.orig';
	fs.renameSync(seedZip, backup);
	try {
		fs.writeFileSync(seedZip, 'invalid archive');
		run(['--help'], existing);
		assert(!fs.readdirSync(path.join(existing, 'config')).length, 'An existing profile restored settings from a damaged ZIP.');
	} finally {
		fs.rmSync(seedZip, { force: true });
		fs.renameSync(backup, seedZip);
	}
	console.log('PASS: Windows package initialized an empty data root, restored missing starter files, and started with a damaged ZIP.');
}

function runCli(exe, cwd, device, trace, appData) {
	console.log(`Progress: running aniDL.exe --service crunchy --device ${device} --debug from a separate working directory.`);
	const child = spawnSync(exe, ['--service', 'crunchy', '--device', device, '--debug'], {
		cwd,
		env: { ...packagedEnvironment(appData), ANIDL_CRUNCHY_PHONE_TRACE: trace },
		timeout: 90_000,
		encoding: 'utf8',
		windowsHide: true,
		maxBuffer: 1024 * 1024
	});
	console.log(`Progress: CLI exit code ${child.status ?? 'unknown'}${child.signal ? ` (${child.signal})` : ''}; output received: ${!!(child.stdout || child.stderr)}.`);
	for (const line of (child.stdout ?? '').split(/\r?\n/)) if (line.startsWith('[DEBUG] Crunchyroll window: ')) console.log(line);
	return child;
}

function readEvents(trace) {
	return (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '')
		.trim()
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line).event);
}

function runtimeIdentity(root) {
	const runtime = path.join(root, 'electron-runtime');
	const marker = path.join(runtime, '.anidl-runtime');
	const executable = path.join(runtime, 'electron.exe');
	return {
		marker: fs.readFileSync(marker, 'utf8'),
		markerStat: fs.statSync(marker),
		executable: fs.statSync(executable)
	};
}

function sameFile(before, after) {
	return before.size === after.size && before.mtimeMs === after.mtimeMs && before.birthtimeMs === after.birthtimeMs && before.ino === after.ino;
}

function checkPowerShellLauncher(root, cwd) {
	const result = path.join(cwd, 'launcher-location.txt');
	const shell = spawnSync(process.env.ComSpec, ['/d', '/c', 'call "%ANIDL_TEST_LAUNCHER%"'], {
		cwd,
		env: { ...process.env, ANIDL_TEST_LAUNCHER: path.join(root, 'open-powershell-here.bat'), ANIDL_TEST_RESULT: result },
		input: '[IO.File]::WriteAllText($env:ANIDL_TEST_RESULT, (Get-Location).Path)\r\nexit\r\n',
		encoding: 'utf8',
		windowsHide: true,
		windowsVerbatimArguments: true,
		timeout: 20_000
	});
	assert(shell.status === 0 && fs.existsSync(result), 'Packaged launcher did not accept a PowerShell command.');
	assert(fs.readFileSync(result, 'utf8').toLowerCase() === root.toLowerCase(), 'PowerShell opened outside the AniDL folder.');
	console.log('PASS: open-powershell-here.bat opened PowerShell in the extracted package folder.');
}

function main() {
	assert(process.platform === 'win32' && process.arch === 'x64', 'Run this test on a native Windows x64 runner.');
	const archive = path.resolve(process.argv[2] || '');
	assert(process.argv[2] && fs.existsSync(archive) && path.extname(archive).toLowerCase() === '.7z', 'Usage: node test-windows-signin.cjs <windows-x64-cli.7z>');
	const externalRoot = process.argv[3] ? path.resolve(process.argv[3]) : os.tmpdir();
	assert(!process.argv[3] || externalRoot.toLowerCase() === path.parse(externalRoot).root.toLowerCase(), 'The optional volume path must be a filesystem root.');
	const temp = fs.mkdtempSync(path.join(externalRoot, "AniDL sign-in's smoke with spaces-"));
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
	const phoneSentinel = path.join(temp, 'phone window.json');
	const webSentinel = path.join(temp, 'web window.json');
	const trace = path.join(temp, 'stage trace.txt');
	patchDisposableHelper(helper, phoneSentinel, webSentinel);
	const cwd = path.join(temp, 'different working directory');
	fs.mkdirSync(cwd);
	const appData = path.join(temp, 'AppData');
	checkDataLayout(exe, cwd, appData);
	checkPowerShellLauncher(root, cwd);
	fs.writeFileSync(trace, '');
	const phoneChild = runCli(exe, cwd, 'android', trace, appData);
	const phoneEvents = readEvents(trace);
	assert(!phoneChild.error, `Android CLI process failed (${phoneChild.error?.code || 'unknown'}); helper trace: ${phoneEvents.join(', ') || 'none'}.`);
	assert(
		phoneChild.status === 1,
		`Expected the mismatched Android callback to fail with exit 1; got ${phoneChild.status ?? 'unknown'}; helper trace: ${phoneEvents.join(', ') || 'none'}.`
	);
	assert(fs.existsSync(phoneSentinel), `Android BrowserWindow was not created. Trace: ${phoneEvents.join(', ') || 'none'}.`);
	const phoneResult = JSON.parse(fs.readFileSync(phoneSentinel, 'utf8'));
	const phoneOutput = `${phoneChild.stdout}\n${phoneChild.stderr}`;
	assert(phoneResult.mode === 'android' && phoneResult.windowCreated, 'Android fixture did not reach BrowserWindow creation.');
	assert(phoneOutput.includes('could not complete sign-in in the Crunchyroll window'), 'The CLI did not report the rejected Android callback.');
	assert(phoneOutput.includes(extractionNotice), 'First sign-in did not report runtime extraction.');
	assert(phoneEvents.includes('cli.callback-rejected'), 'CLI trace did not confirm callback-state rejection.');
	assert(!phoneEvents.some((event) => event.startsWith('cli.token-')), 'Rejected callback unexpectedly reached token exchange.');
	const runtimePath = path.join(root, 'electron-runtime');
	console.log(
		`Progress: runtime after launch: marker=${fs.existsSync(path.join(runtimePath, '.anidl-runtime')) ? 'present' : 'missing'}, executable=${fs.existsSync(path.join(runtimePath, 'electron.exe')) ? 'present' : 'missing'}.`
	);
	const installed = runtimeIdentity(root);
	const digest = createHash('sha256')
		.update(fs.readFileSync(path.join(root, zipName)))
		.digest('hex');
	assert(/^[a-f0-9]{64}$/.test(installed.marker) && installed.marker === digest, 'Runtime marker does not match the adjacent Electron ZIP.');
	assert(
		path.resolve(phoneResult.executable).toLowerCase() === path.join(runtimePath, 'electron.exe').toLowerCase(),
		'Android helper did not use the flat packaged electron.exe.'
	);
	assert(!process.env.LOCALAPPDATA || !fs.existsSync(path.join(process.env.LOCALAPPDATA, 'AniDL', 'phone-signin')), 'Legacy per-user runtime extraction was used.');
	console.log(`Progress: Android callback was rejected before token exchange; child output reached CLI (exit ${phoneChild.status}).`);
	fs.writeFileSync(trace, '');
	const webChild = runCli(exe, cwd, 'web', trace, appData);
	const webEvents = readEvents(trace);
	assert(!webChild.error, `Web CLI process failed (${webChild.error?.code || 'unknown'}); helper trace: ${webEvents.join(', ') || 'none'}.`);
	assert(webChild.status === 1, `Expected web cancellation to fail with exit 1; got ${webChild.status ?? 'unknown'}; helper trace: ${webEvents.join(', ') || 'none'}.`);
	assert(fs.existsSync(webSentinel), `Web BrowserWindow was not created. Trace: ${webEvents.join(', ') || 'none'}.`);
	const webResult = JSON.parse(fs.readFileSync(webSentinel, 'utf8'));
	const webOutput = `${webChild.stdout}\n${webChild.stderr}`;
	assert(webResult.mode === 'web' && webResult.windowCreated, 'Web fixture did not reach BrowserWindow creation.');
	assert(webOutput.includes('Crunchyroll web sign-in was cancelled.'), 'Web cancellation did not reach the CLI.');
	assert(!webOutput.includes(extractionNotice), 'Second sign-in unnecessarily extracted Electron again.');
	assert(webEvents.includes('web.finish') && !webEvents.some((event) => event.startsWith('cli.token-')), 'Web cancellation did not stop before token exchange.');
	assert(!webEvents.some((event) => ['web.request', 'web.sent', 'web.response'].includes(event)), 'Web fixture unexpectedly made a provider request.');
	const reused = runtimeIdentity(root);
	assert(installed.marker === reused.marker && sameFile(installed.markerStat, reused.markerStat), 'Runtime marker changed during the second sign-in.');
	assert(sameFile(installed.executable, reused.executable), 'Electron executable changed during the second sign-in.');
	assert(path.resolve(webResult.executable).toLowerCase() === path.join(runtimePath, 'electron.exe').toLowerCase(), 'Web helper did not reuse the flat packaged electron.exe.');
	assert(!process.env.LOCALAPPDATA || !fs.existsSync(path.join(process.env.LOCALAPPDATA, 'AniDL', 'phone-signin')), 'Second sign-in created a legacy per-user runtime.');
	console.log(`PASS: Electron ${phoneResult.electron} handled both windows; web cancellation reused the installed runtime without extraction.`);
}

process.on('uncaughtException', (error) => {
	console.error(`FAIL: ${error.message}`);
	process.exitCode = 1;
});
main();
