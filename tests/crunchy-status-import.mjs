import assert from 'node:assert/strict';
import process from 'node:process';
import output from 'node:console';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate } from 'node:timers';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { removeFixture } from './fixture-files.mjs';

const { URL, URLSearchParams, AbortController, Headers, Response, TextEncoder, TextDecoder } = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nativeRequire = createRequire(import.meta.url);
const { version: baseVersion, fork } = nativeRequire('../package.json');
const version = `${baseVersion} (${fork.channel}) [Rev${fork.revision}]`;
const transformed = new Map();
const adnNotice = 'ADN is disabled until maintenance can be completed.';
const quiet = { info() {}, warn() {}, error() {}, debug() {}, log() {} };

async function run(
	args,
	{
		exitCode = 1,
		page,
		exactMessage,
		defaults = '',
		userDefaults,
		expectedService,
		expectedSettings,
		changeService = false,
		archiveData,
		allowArchiveReader = false,
		manualUpdate = false,
		authReport = false,
		statusReport,
		homeOverride = false,
		showHome = false,
		opener,
		openError = false,
		instanceBusy = false,
		earlyUsage = false,
		commanderError = false
	} = {}
) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-status-import-'));
	const originalExitCode = process.exitCode;
	const originalExit = process.exit;
	const originalStdoutWrite = process.stdout.write;
	const originalStderrWrite = process.stderr.write;
	let exitFailure;
	const exitTrap = (error) => {
		exitFailure = error;
	};
	try {
		fs.mkdirSync(path.join(directory, 'config'));
		fs.writeFileSync(path.join(directory, 'config', 'dir-path.yml'), 'content: ${wdir}/must-not-create\n');
		fs.writeFileSync(path.join(directory, 'config', 'cli-defaults.yml'), defaults);
		const personal = path.join(directory, 'config', 'cli-defaults.user.yml');
		if (userDefaults !== undefined) fs.writeFileSync(personal, userDefaults);
		const archivePath = path.join(directory, 'config', 'archive.json');
		if (archiveData !== undefined) fs.writeFileSync(archivePath, JSON.stringify(archiveData, null, 4));
		const originalArchive = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : undefined;
		const tokenPath = path.join(directory, 'config', 'cr_token.yml');
		const oldSession = 'auth_type: web\nrefresh_token: dummy-old-session\n';
		if (page || exactMessage) fs.writeFileSync(tokenPath, oldSession);
		const preserveAccounts = allowArchiveReader || exactMessage === adnNotice;
		const otherAccountFiles = ['hd_token.yml', 'adn_token.yml', 'cr_sess.yml', 'hd_sess.yml', 'adn_sess.yml'];
		if (preserveAccounts) for (const file of otherAccountFiles) fs.writeFileSync(path.join(directory, 'config', file), `fixture-${file}\n`);
		const originalOtherAccounts = preserveAccounts ? otherAccountFiles.map((file) => fs.readFileSync(path.join(directory, 'config', file), 'utf8')) : [];
		const fakeProcess = Object.create(process);
		const opened = [];
		let unreferenced = false;
		if (opener) Object.defineProperty(fakeProcess, 'platform', { value: opener.platform });
		Object.defineProperty(fakeProcess, 'exitCode', { value: undefined, writable: true, enumerable: true, configurable: true });
		fakeProcess.exit = (code) => {
			fakeProcess.exitCode = code;
			throw Error(`fixture exit ${code}`);
		};
		const unselectedHome = path.join(directory, 'unselected-home');
		fakeProcess.env = { ...process.env, ANIDL_HOME: homeOverride ? unselectedHome : directory, isGUI: 'false' };
		if (opener?.platform === 'win32') fakeProcess.env.SystemRoot = 'C:\\Windows';
		fakeProcess.argv = ['node', 'aniDL', ...args, ...(homeOverride ? ['--home', directory] : [])];
		const cache = new Map();
		const messages = [];
		const errors = [];
		const capture = (message) => messages.push(String(message));
		process.stdout.write = (message) => (capture(message), true);
		if (commanderError) {
			process.exit = fakeProcess.exit;
			process.stderr.write = (message) => (capture(message), true);
		}
		const logger = {
			...quiet,
			info: capture,
			error: (message) => {
				errors.push(String(message));
				capture(message);
			},
			log: capture,
			...(manualUpdate ? { warn: capture, debug: capture } : {})
		};
		process.on('unhandledRejection', exitTrap);
		const requests = [];
		const claimed = [];
		const startupImports = [];
		function load(filename) {
			if (cache.has(filename)) return cache.get(filename).exports;
			const module = { exports: {} };
			cache.set(filename, module);
			if (!transformed.has(filename))
				transformed.set(
					filename,
					ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
						compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, resolveJsonModule: true }
					}).outputText
				);
			const localRequire = (id) => {
				if (id === './log' || id === './modules/log' || id === './modules/module.service-instance') startupImports.push(id);
				// Keep real profile initialization, but avoid copying the font bundle for every routing case.
				// The archive and user-config fixtures cover the complete set of starter files.
				if (id === './module.archive-fonts' && filename.endsWith('module.user-config.ts')) return { bundledFontFiles: [] };
				if (id === 'node:child_process')
					return {
						...nativeRequire(id),
						spawn(command, argv, options) {
							opened.push({ command, argv: Array.from(argv), shell: !!options.shell, ready: fs.existsSync(path.join(directory, 'config', 'gui.yml')) });
							const child = new EventEmitter();
							assert.equal(!!options.detached, opener?.platform === 'win32');
							child.unref = () => {
								unreferenced = true;
							};
							Promise.resolve().then(() => {
								if (openError) child.emit('error', new Error('missing file manager'));
								else {
									child.emit('spawn');
									child.emit('exit', opener?.status ?? 0);
								}
							});
							return child;
						}
					};
				if (id === './log' || id === './modules/log') return { console: logger };
				if (id === './modules/module.service-instance' && exactMessage === adnNotice) assert.fail('ADN must stop before the service lock');
				if (id === './modules/module.service-instance')
					return {
						claimServiceInstance: (service) => {
							claimed.push(service);
							if (changeService) fs.writeFileSync(personal, 'global:\n  service: hidive\n');
							if (instanceBusy) throw new Error('Another AniDL instance is using crunchy. Wait for it to finish and try again.');
						}
					};
				if (id === 'undici')
					return {
						Agent: class {},
						ProxyAgent: class {},
						fetch: async (url) => {
							requests.push(url);
							throw Error(manualUpdate ? 'simulated lookup failure' : 'unexpected network request');
						}
					};
				if (id.startsWith('.')) {
					const base = path.resolve(path.dirname(filename), id);
					if (base.endsWith('.json') && fs.existsSync(base)) return JSON.parse(fs.readFileSync(base, 'utf8'));
					if (fs.existsSync(`${base}.ts`)) return load(`${base}.ts`);
					if (fs.existsSync(`${base}.json`)) return JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
				}
				return nativeRequire(id);
			};
			vm.runInNewContext(
				transformed.get(filename),
				{
					module,
					exports: module.exports,
					require: localRequire,
					process: fakeProcess,
					__dirname: path.dirname(filename),
					__filename: filename,
					console: logger,
					Buffer,
					Error,
					URL,
					URLSearchParams,
					AbortController,
					Headers,
					Response,
					setTimeout,
					clearTimeout,
					setInterval,
					clearInterval,
					performance,
					global: { ...globalThis, console: logger },
					TextEncoder,
					TextDecoder
				},
				{ filename }
			);
			return module.exports;
		}
		load(path.join(root, 'index.ts'));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(fakeProcess.exitCode ?? 0, exitCode, [...messages, exitFailure?.stack].filter(Boolean).join('\n'));
		if (exitFailure) assert.equal(exitFailure.message, `fixture exit ${exitCode}`);
		assert.equal(process.exitCode, originalExitCode, 'the fixture must not mutate the real process exit code');
		if (expectedService !== undefined) {
			assert.deepEqual(claimed, expectedService ? [expectedService] : [], 'only the selected service owns the command');
			if (expectedService)
				assert.equal(cache.get(path.join(root, 'modules/module.crunchy-cli-auth.ts')).exports.leadingCliService(fakeProcess.argv.slice(2)), expectedService);
		}
		if (expectedSettings) {
			const parsed = cache.get(path.join(root, 'modules/module.app-args.ts')).exports.appArgv({});
			for (const [key, value] of Object.entries(expectedSettings)) assert.equal(parsed[key], value, key);
		}
		assert.deepEqual(requests, manualUpdate ? ['https://api.github.com/repos/XxUnkn0wnxX/multi-downloader-nx/releases/tags/nightly-fork'] : []);
		assert.equal(fs.existsSync(path.join(directory, 'must-not-create')), false);
		assert.equal(fs.existsSync(unselectedHome), false, '--home takes precedence over ANIDL_HOME');
		assert.equal(unreferenced, opener?.platform === 'win32' && !openError);
		assert.deepEqual(opened, opener ? [{ command: opener.command, argv: [...(opener.args ?? []), directory], shell: false, ready: true }] : []);
		if (showHome || opener || (args.length === 1 && ['--version', '-v'].includes(args[0]))) {
			assert(fs.existsSync(path.join(directory, 'config', 'gui.yml')), 'standalone commands initialize the selected home');
			assert(!cache.has(path.join(root, 'modules/module.cfg-loader.ts')));
			assert(!cache.has(path.join(root, 'modules/module.app-args.ts')));
			assert.deepEqual(claimed, []);
			assert(!cache.has(path.join(root, 'modules/module.cli-config-migration.ts')));
			assert.equal(fs.readFileSync(path.join(directory, 'config', 'cli-defaults.yml'), 'utf8'), defaults);
			if (userDefaults !== undefined) assert.equal(fs.readFileSync(personal, 'utf8'), userDefaults);
			const trace = messages.filter((line) => line.startsWith('[DEBUG]'));
			if (args.includes('--debug') || args.includes('-debug')) {
				assert.deepEqual(
					trace,
					errors.filter((line) => line.startsWith('[DEBUG]')),
					'debug stays on stderr'
				);
				assert.equal(trace.length, opener ? 4 : 2, 'one trace per step');
				assert(trace[0].includes(homeOverride ? '--home' : 'ANIDL_HOME'));
				assert(trace[1].includes(directory));
				if (opener) {
					assert(trace[2].includes(opener.command));
					assert.match(trace[3], exitCode ? /failed/ : /started|exited with code 0/);
				}
			} else assert.deepEqual(trace, []);
			if (showHome)
				assert.deepEqual(
					messages.filter((line) => !line.startsWith('[DEBUG]')),
					[directory]
				);
			if (opener && exitCode) assert(errors.includes(`Could not open the AniDL data folder. Open it manually at ${directory}`));
		}
		assert.equal(fs.existsSync(path.join(directory, 'config', 'updates.json')), false);
		assert.equal(fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : undefined, originalArchive, 'CLI notice leaves archive data untouched');
		if (page || exactMessage) {
			assert.equal(fs.readFileSync(tokenPath, 'utf8'), oldSession);
			if (preserveAccounts)
				assert.deepEqual(
					otherAccountFiles.map((file) => fs.readFileSync(path.join(directory, 'config', file), 'utf8')),
					originalOtherAccounts,
					'CLI notice leaves all other account files untouched'
				);
			if (page) assert.match(messages.join('\n'), page);
			if (exactMessage) assert.equal(messages.join('\n'), exactMessage);
			for (const file of ['crunchy.ts', 'adn.ts', 'hidive.ts', 'modules/module.updater.ts', 'modules/module.downloadArchive.ts']) {
				if (manualUpdate && file === 'modules/module.updater.ts') continue;
				if (allowArchiveReader && file === 'modules/module.downloadArchive.ts') continue;
				assert.equal(cache.has(path.join(root, file)), false, `unexpected import on a notice: ${file}`);
			}
		}
		if (exactMessage === adnNotice || (exactMessage === version && args.length === 1)) {
			for (const file of ['modules/module.cfg-loader.ts', 'modules/module.app-args.ts', 'modules/module.downloadArchive.ts'])
				assert.equal(cache.has(path.join(root, file)), false, `unexpected import before configuration: ${file}`);
			assert.equal(fs.readFileSync(path.join(directory, 'config', 'cli-defaults.yml'), 'utf8'), defaults);
		}
		if (earlyUsage) {
			assert.deepEqual(claimed, []);
			assert.deepEqual(startupImports, [], 'a usage error must precede service locking and logging');
			assert.deepEqual(errors, [exactMessage], 'return only the usage error on stderr');
			for (const file of ['module.cli-config-migration.ts', 'module.cfg-loader.ts', 'module.app-args.ts'])
				assert(!cache.has(path.join(root, 'modules', file)), 'unexpected startup import: ' + file);
			assert.equal(fs.readFileSync(path.join(directory, 'config', 'cli-defaults.yml'), 'utf8'), defaults);
			assert.equal(fs.existsSync(personal) ? fs.readFileSync(personal, 'utf8') : undefined, userDefaults);
			assert.deepEqual(
				fs.readdirSync(path.join(directory, 'config')).filter((name) => name.endsWith('.bak')),
				[]
			);
		} else if (instanceBusy) {
			assert.match(messages.join('\n'), /Another AniDL instance/);
			for (const file of ['modules/log.ts', 'modules/module.app-args.ts', 'modules/module.cfg-loader.ts', 'crunchy.ts'])
				assert.equal(cache.has(path.join(root, file)), false, `unexpected import before busy rejection: ${file}`);
		}
		if (authReport) {
			for (const label of ['Android TV', 'Android phone', 'Browser cookie']) {
				assert(messages.some((message) => message.includes(label + ': Not present')));
			}
			assert.equal(fs.existsSync(tokenPath), false);
		}
		if (statusReport) {
			assert.match(messages.join('\n'), statusReport, 'reach the account status handler rather than reject unrelated saved preferences');
			assert.equal(exitFailure, undefined);
			assert.equal(fs.existsSync(tokenPath), false);
		}
	} finally {
		process.off('unhandledRejection', exitTrap);
		process.exit = originalExit;
		process.stdout.write = originalStdoutWrite;
		process.stderr.write = originalStderrWrite;
		removeFixture(directory);
	}
}

await run(['--service', 'crunchy', '--check-status'], { instanceBusy: true });
await run(['--service', 'crunchy', '--check-status']);
await run(['--service', 'crunchy', '--check-status'], {
	defaults: 'crunchyroll:\n  qall: [fixture-invalid]\n  offline-lic:\n  dubLang: [fixture-invalid]\n',
	statusReport: /Login required to check Crunchyroll playback status/,
	homeOverride: true
});
await run(['--service', 'hidive', '--check-status'], { defaults: 'dubLang: [fixture-invalid]\nupdate: true\n' });
for (const service of ['crunchy', 'hidive']) {
	for (const mode of [['--dry-run'], ['--checklangs', '--offline-lic']]) {
		await run(['--service', service, '-s', '123456789', '-e.5', ',', '2', ...mode], {
			page: /Invalid episode selection for -e.*whole episode numbers.*-e 1, 4, 6-10/,
			commanderError: true
		});
	}
}
// No arguments and a help flag alone always show general help, regardless of saved defaults.
const savedCrunchy = 'global:\n  service: crunchy\n';
await run([], { exitCode: 0, page: /Usage:[\s\S]*--show-home/, defaults: savedCrunchy, expectedService: null });
await run([], { exitCode: 0, page: /Usage:/, defaults: 'service: crunchy\n' });
for (const args of [['-h'], ['--help'], ['-help']]) await run(args, { exitCode: 0, page: /Usage:/, defaults: 'service: crunchy\n' });
for (const args of [['--debug'], ['-debug']])
	await run(args, {
		exitCode: 0,
		page: /AniDL[\s\S]*Node v?[\d.]+[\s\S]*To debug a service command, put --service first and add --debug.*saved a default/,
		defaults: savedCrunchy,
		expectedService: null
	});
for (const args of [
	['--help', '--debug'],
	['--debug', '--help'],
	['-h', '--debug'],
	['--debug', '-h'],
	['-help', '--debug']
])
	await run(args, { exitCode: 0, page: /Usage:[\s\S]*AniDL[\s\S]*Node v?[\d.]+[\s\S]*To debug a service command/ });
const serviceFirstHelpError = /Choose a service first\. Use --service with exactly one name \(crunchy, hidive\)\.[\s\S]*--service crunchy --help/;
await run(['--auth'], { exactMessage: 'Choose a service first. Use --service with exactly one name (crunchy, hidive).' });
for (const args of [
	['--debug', '--auth'],
	['--debug', '--service', 'crunchy'],
	['--help', '--auth']
])
	await run(args, { page: serviceFirstHelpError });
await run(['--device'], { exactMessage: 'Choose a service first. Use --service with exactly one name (crunchy, hidive). For example:\n  anidl --service crunchy --device' });
await run(['--token'], { exactMessage: 'Choose a service first. Use --service with exactly one name (crunchy, hidive). For example:\n  anidl --service crunchy --token' });
for (const args of [
	['--help', '--token'],
	['--token', '--help'],
	['--debug', '--token']
])
	await run(args, { page: serviceFirstHelpError });

// Keep the standalone update and active service prefixes available. Simulate a failed lookup and still require the download notice.
const updateNotice = 'Updates disabled on this fork. Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork';
await run(['--update'], { manualUpdate: true, exactMessage: updateNotice, defaults: savedCrunchy, expectedService: null });
for (const prefix of [[], ['--service', 'crunchy'], ['--service=hidive']]) {
	await run([...prefix, '--debug', '--update', '--skipUpdate'], {
		manualUpdate: true,
		homeOverride: true,
		defaults: 'global:\n  skipUpdate: true\n  dubLang: [fixture-invalid]\n',
		exactMessage: `[DEBUG] Fork update: metadata lookup failed\n${updateNotice}`
	});
}
await run(['--update', '--auth'], { page: /Use --update on its own/ });
await run(['--service', 'crunchy', '--update', '--dry-run', '--auth', '--addArchive'], { page: /Use --update on its own/ });

// Standalone queries prepare the home without parsing defaults or dispatching a service.
await run(['--show-home'], { exitCode: 0, showHome: true, defaults: 'global: [broken', homeOverride: true });
for (const opener of [
	{ platform: 'win32', command: 'C:\\Windows\\explorer.exe', status: 1 },
	{ platform: 'darwin', command: '/usr/bin/open', args: ['-a', 'Finder'] },
	{ platform: 'linux', command: 'xdg-open' }
])
	await run(['--open-home'], { exitCode: 0, opener, defaults: 'global: [broken', homeOverride: true });
await run(['--open-home'], { opener: { platform: 'linux', command: 'xdg-open' }, openError: true, page: /Could not open/ });
await run(['--open-home', '--debug'], { opener: { platform: 'linux', command: 'xdg-open', status: 3 }, page: /failed: xdg-open exited with code 3/ });
await run(['--open-home', '--show-home'], { page: /Use --open-home on its own/ });
await run(['--show-home', '--auth'], { page: /Use --show-home on its own/ });
// Shell shortcuts add a service prefix. The data folder is independent of the provider and its defaults.
const finder = { platform: 'darwin', command: '/usr/bin/open', args: ['-a', 'Finder'] };
for (const service of ['crunchy', 'hidive']) {
	const defaults = service === 'crunchy' ? 'global: {service: hidive}\n' : savedCrunchy;
	await run(['--service', service, '--show-home'], { exitCode: 0, showHome: true, defaults });
	await run(['--service', service, '--open-home'], { exitCode: 0, defaults, opener: finder });
}
await run(['--show-home', '--debug'], { exitCode: 0, showHome: true, defaults: savedCrunchy });
await run(['--debug', '--open-home'], { exitCode: 0, defaults: savedCrunchy, opener: finder });
await run(['--service', '--show-home', '-debug'], { exitCode: 0, showHome: true, defaults: savedCrunchy, homeOverride: true });
await run(['--service=hidive', '--debug', '--open-home'], {
	exitCode: 0,
	userDefaults: 'global: [broken',
	opener: { platform: 'win32', command: 'C:\\Windows\\explorer.exe', status: 1 },
	homeOverride: true
});
await run(['-service', 'crunchy', '--open-home', '--debug'], { opener: finder, openError: true, page: /Could not open/ });
await run(['--service', 'adn', '--show-home'], { exitCode: 0, showHome: true, defaults: 'global: {service: adn}\n' });
await run(['--service', 'adn', '--open-home', '--debug'], { exitCode: 0, opener: { platform: 'linux', command: 'xdg-open' } });
for (const prefix of [['--service', 'typo'], ['--service=crunchy,hidive'], ['--service=']])
	await run([...prefix, '--open-home'], { defaults: savedCrunchy, expectedService: null, page: serviceFirstHelpError });
await run(['--service', 'crunchy', '--debug', '--open-home', '--auth'], { expectedService: null, page: /Use --open-home on its own/ });
await run(['--service', 'hidive', '--show-home', '--open-home'], { expectedService: null, page: /Use --show-home on its own/ });
// Reject mixed actions before defaults migration or a busy service can affect the result.
function rejectMixed(args, action, options = {}) {
	const modifiers = action.endsWith('-home') ? '--service, --home <path> or --debug' : '--service or --home <path>';
	return run(args, {
		earlyUsage: true,
		commanderError: true,
		exactMessage: `Use ${action} on its own, with optional ${modifiers}.`,
		defaults: 'q: 7\n',
		userDefaults: 'q: 8\n',
		...options
	});
}
for (const [service, action, other] of [
	['hidive', '--open-home', '--auth'],
	['crunchy', '--show-home', '--help']
]) {
	await rejectMixed(['--service', service, action, other], action);
	await rejectMixed(['--service', service, other, action], action);
	await rejectMixed(['--service=' + service, other, action], action, { instanceBusy: true, homeOverride: true });
	await rejectMixed(['--help', action], action, { userDefaults: undefined });
	await rejectMixed([other, action], action, { userDefaults: savedCrunchy });
	await rejectMixed(['--service', '--debug', other, action], action, { defaults: savedCrunchy, userDefaults: undefined });
	await rejectMixed(['--debug', '--debug', action], action);
	await rejectMixed(['--service', service, '--service', 'hidive', action], action);
	await run(['--service', service, '--fileName', action, '--help'], { exitCode: 0, page: /Usage:/ });
	await run(['--service', service, '--help', '--', action], { exitCode: 0, page: /Usage:/ });
}
await rejectMixed(['--service', 'crunchy', '--fileName', '--', '--open-home'], '--open-home');
await rejectMixed(['--service', 'crunchy', '--dubLang', '--open-home'], '--open-home');
await run(['--service', 'crunchy', '--help', '--dubLang', '--', '--open-home'], { exitCode: 0, page: /Usage:/ });
await rejectMixed(['--service', 'hidive', '--update', '--show-home'], '--show-home');
await rejectMixed(['--show-home', '--'], '--show-home');
await rejectMixed(['--open-home=false'], '--open-home');
await rejectMixed(['--service', 'crunchy', '--version=true'], '--version');
await rejectMixed(['--open-home', '--open-home'], '--open-home');
await rejectMixed(['--show-home', '--service', 'hidive'], '--show-home');
await rejectMixed(['--service', 'crunchy', '--check-auth', '--open-home'], '--open-home');
await rejectMixed(['--service', 'hidive', '--version', '--open-home'], '--open-home');
for (const group of ['-vh', '-hv', '-vv', '-vq1', '-vq=1']) await rejectMixed([group], '-v', { userDefaults: savedCrunchy });
await run(['--service', 'crunchy', '-vstream', 'web', '--help'], { exitCode: 0, page: /Usage:/ });
for (const flag of ['--version', '-v']) {
	await run([flag], { exitCode: 0, exactMessage: version, defaults: 'global: [broken' });
	await run(['--service', flag], { exitCode: 0, exactMessage: version, defaults: savedCrunchy });
	for (const prefix of [[], ['--service'], ['--service', 'hidive']]) {
		await rejectMixed([...prefix, flag, '--auth'], flag, { userDefaults: savedCrunchy });
		await rejectMixed([...prefix, '--dry-run', flag], flag, { userDefaults: savedCrunchy });
	}
	await run(['--service', 'hidive', '--fileName', flag, '--help'], { exitCode: 0, page: /Usage:/ });
	await run(['--service', 'crunchy', '--help', '--', flag], { exitCode: 0, page: /Usage:/ });
	for (const service of ['crunchy', 'hidive']) {
		await run(['--service', service, flag], { exitCode: 0, exactMessage: version });
	}
}
for (const service of ['crunchy', "'crunchy'", "['crunchy']", '\n    - crunchy']) {
	await run(['--check-status'], {
		defaults: 'global:\n  service: ' + service + '\n',
		expectedService: 'crunchy',
		statusReport: /Login required to check Crunchyroll playback status/
	});
}

for (const args of [['--auth'], ['--service', '--auth']]) {
	await run(args, { defaults: savedCrunchy, expectedService: 'crunchy', page: /HIDIVE still uses --auth/ });
}
await run(['--service'], { defaults: savedCrunchy, expectedService: 'crunchy', instanceBusy: true });
await run(['--check-status'], { defaults: savedCrunchy, expectedService: 'crunchy', instanceBusy: true });
await run(['--service', '--check-auth', '--debug'], { defaults: savedCrunchy, expectedService: 'crunchy', authReport: true, homeOverride: true });
await run(['--service', '--help'], { defaults: savedCrunchy, expectedService: 'crunchy', exitCode: 0, page: /Usage:[\s\S]*--qall/ });
await run(['--help'], { defaults: savedCrunchy, expectedService: null, exitCode: 0, page: /Usage:[\s\S]*--show-home/ });
await run(['--check-status'], { defaults: savedCrunchy, userDefaults: 'global: {q: 2}\n', expectedService: null, page: serviceFirstHelpError });
await run(['--auth'], { defaults: savedCrunchy, changeService: true, expectedService: 'crunchy', page: /global\.service changed/ });
await run(['--auth'], { defaults: 'global: {service: adn}\n', expectedService: null, exactMessage: adnNotice });
await run(['--auth'], { defaults: 'crunchyroll: {service: crunchy}\nhidive: {service: hidive}\n', expectedService: null, page: /Choose a service first/ });
await run(['--auth'], { defaults: 'global: {service: [crunchy, hidive]}\n', expectedService: null, page: /global\.service.*one service/ });
await run(['--auth'], {
	defaults: savedCrunchy,
	userDefaults: 'global: [fixture-private\n',
	expectedService: null,
	exactMessage: 'Could not read cli-defaults.user.yml. Check the YAML and file permissions.'
});
await run(['--service=hidive', '--qall'], { defaults: 'global: {service: [crunchy, hidive]}\n', expectedService: 'hidive', page: /--qall is unavailable with --service hidive/ });

// A saved selector must behave like an explicit one before options, warnings and archive scoping are resolved.
const scoped = 'global: {service: crunchy, q: 2, server: 3, vstream: api}\ncrunchyroll: {service: hidive, q: 4}\nhidive: {service: crunchy, q: 0, server: 5}\n';
for (const [prefix, service, q, x, vstream] of [
	[[], 'crunchy', 4, 3, 'androidtv'],
	[['--service', 'crunchy'], 'crunchy', 4, 3, 'androidtv'],
	[['--service', 'hidive'], 'hidive', 0, 5, 'api'],
	[['-service', 'hidive', '-q', '6'], 'hidive', 6, 5, 'api'],
	[['--service', '-q', '7'], 'crunchy', 7, 3, 'androidtv']
]) {
	await run([...prefix, '--downloadArchive'], {
		defaults: 'global: {service: hidive, q: 9}\n',
		userDefaults: scoped,
		expectedService: service,
		expectedSettings: { service, q, x, vstream },
		exitCode: 0,
		page: service === 'crunchy' ? /No archived entries for Crunchyroll/ : /No archived entries for HIDIVE/,
		allowArchiveReader: true
	});
}
for (const prefix of [[], ['--service', 'crunchy']]) {
	await run([...prefix, '--downloadArchive', '--', '--service', 'hidive'], {
		defaults: savedCrunchy,
		expectedService: 'crunchy',
		exitCode: 0,
		page: /No archived entries for Crunchyroll/,
		allowArchiveReader: true
	});
}
await run(['--downloadArchive'], {
	defaults: savedCrunchy,
	userDefaults: 'global: {service: [hidive]}\n',
	expectedService: 'hidive',
	exitCode: 0,
	page: /No archived entries for HIDIVE/,
	allowArchiveReader: true
});
for (const args of [
	['hidive'],
	['--service=', '--help'],
	['--service', 'unknown', '--help'],
	['--debug', '--service', 'hidive'],
	['--service', '--service', 'hidive'],
	['--fileName', '--', '--service', 'hidive'],
	['--', '--service', 'hidive']
])
	await run(args, { defaults: savedCrunchy, expectedService: null, page: serviceFirstHelpError });

await rejectMixed(['--version', '--auth'], '--version', { userDefaults: undefined });
await rejectMixed(['--dry-run', '--version'], '--version', { userDefaults: undefined });
await rejectMixed(['-v', '--service', 'hidive'], '-v', { userDefaults: undefined });

// Without a saved preference, provider actions still require a leading supported service.
for (const args of [
	['--dry-run'],
	['--device'],
	['--token', '--service', 'crunchy'],
	['--token=--service=crunchy'],
	['--', '--service', 'crunchy'],
	['--help', '--service', 'crunchy'],
	['--dry-run', '--service', 'crunchy'],
	['--service', 'unknown', '--help'],
	['--service'],
	['--service=unknown', '--dry-run']
])
	await run(args, { page: /Choose a service first[\s\S]*--service crunchy/ });

// The pause takes precedence over actions, provider validation and archive lookup.
for (const args of [
	['--service', 'adn'],
	['--service=adn', '--auth'],
	['-service', 'adn', '--search', 'fixture'],
	['--service', 'adn', '--help'],
	['--service', 'adn', '--update', '--debug', '--skipUpdate'],
	['--service', 'adn', '--tsd'],
	['--service', 'adn', '--series', '12345'],
	['--service', 'adn', '-s', '1234', '-e', '1'],
	['--service=adn', '-s', '1234', '-e', '1', '--dry-run', '--mp4', '--forceMuxer', 'mkvmerge'],
	['--service', 'adn', '--addArchive', '-s', '1234'],
	['--service', 'adn', '--downloadArchive']
]) {
	await run(args, {
		exactMessage: adnNotice,
		homeOverride: true,
		defaults: 'q: 2\n',
		archiveData: { adn: { s: [{ id: '1234', already: ['2'] }] } }
	});
}

for (const archiveData of [undefined, { hidive: { s: [{ id: 'foreign', already: [] }] } }]) {
	await run(['--service', 'adn', '--downloadArchive'], { exactMessage: adnNotice, archiveData });
}

// Explicit provider-only arguments fail at the real CLI boundary before provider imports, requests or writes.
for (const [args, error] of [
	[['--service', 'hidive', '--qall'], /--qall is unavailable with --service hidive[\s\S]*Use --service crunchy/],
	[['--service', 'crunchy', '--combineLines'], /--combineLines is unavailable with --service crunchy[\s\S]*Use --service hidive/]
]) {
	await run(args, { page: error });
}

for (const [service, label, foreignArchive] of [
	['crunchy', 'Crunchyroll', { hidive: { s: [{ id: 'foreign', already: [] }] } }],
	['hidive', 'HIDIVE', { crunchy: { s: [{ id: 'foreign', already: [] }], srz: [] } }]
]) {
	const notice = new RegExp(`No archived entries for ${label}\\.`);
	await run(['--service', service, '--downloadArchive'], { exitCode: 0, page: notice, allowArchiveReader: true });
	await run(['--service', service, '--downloadArchive'], { exitCode: 0, page: notice, archiveData: foreignArchive, allowArchiveReader: true });
}

await run(['--service', 'crunchy', '--check-status', '--help']);
for (const service of ['crunchy', 'hidive']) {
	await run(['--service', service, '--check-auth', '--offline-lic=false'], {
		exactMessage:
			'Use --service crunchy --check-auth or --service hidive --check-auth with optional --debug, --nosess, --skipUpdate, --home <path>, --proxy <url> or --proxyAll.'
	});
}
await run(['--service', 'crunchy', '--check-auth', '--debug', '--nosess', '--skipUpdate'], {
	defaults: 'crunchyroll:\n  qall: [fixture-invalid]\n  offline-lic:\n  dubLang: [fixture-invalid]\n  threads: 20\n',
	authReport: true,
	homeOverride: true
});
await run(['--service', 'hidive', '--check-auth', '--debug', '--nosess', '--skipUpdate'], { homeOverride: true });
await run(['--service', 'crunchy', '-e', 'FIXTURE01'], {
	defaults: 'global:\n  offline-lic:\n',
	page: /Invalid value for offline-lic in CLI defaults: expected true or false/
});
for (const [args, defaults, page] of [
	[['--service', 'crunchy', '-e', 'FIXTURE01', '--help'], 'crunchyroll:\n  qall: [fixture-invalid]\n  offline-lic:\n', /Usage:[\s\S]*--qall/],
	[['--service', 'hidive', '--checklangs', '-e', '123456789', '--help'], 'global:\n  offline-lic:\n', /Usage:[\s\S]*--checklangs/],
	[['--service', 'crunchy', '--help', '-s', 'FIXTURE01', '--all'], 'global:\n  threads: 20\n  q: 7\n', /Usage:[\s\S]*-q <value>[^\n]*(?:\n {4,}[^\n]*)*\(Config: 7\)/],
	[['--service', 'crunchy', '--downloadArchive', '-h'], 'global:\n  qall: [fixture-invalid]\n  offline-lic: "bad"\n', /Usage:[\s\S]*--downloadArchive/]
]) {
	await run(args, { exitCode: 0, page, defaults });
}
for (const args of [
	['--service', 'crunchy', '--device'],
	['--service=crunchy', '--device']
]) {
	await run(args, { exitCode: 0, page: /--device androidtv/, defaults: 'global:\n  offline-lic:\n' });
}
for (const args of [
	['--service', 'crunchy', '--token'],
	['--service=crunchy', '--token', '--debug']
]) {
	await run(args, { exitCode: 0, page: /cookies\.txt/ });
}
await run(['--service', 'crunchy', '--auth'], {
	page: /HIDIVE still uses --auth with a username or email and password\.[\s\S]*Run the same command again[\s\S]*--device android/
});
await run(['--auth'], { defaults: 'service: crunchy\n', page: /Choose a service first/ });
await run(['--service', 'crunchy', '--device'], { defaults: 'token: fixture-cookie\n', exitCode: 0, page: /--device androidtv/ });
const invalidTokenDefaults = 'token: 1234\n';
await run(['--service', 'crunchy', '-e', 'FIXTURE01'], { defaults: invalidTokenDefaults, page: /Invalid token in CLI defaults/ });
await run(['--service', 'crunchy', '--token'], { defaults: invalidTokenDefaults, exitCode: 0, page: /Cookies file/ });
await run(['--service', 'crunchy', '--device'], { defaults: invalidTokenDefaults, exitCode: 0, page: /--device androidtv/ });
await run(['--service', 'crunchy', '--auth'], {
	defaults: 'username: fixture-name\npassword: fixture-password\n',
	page: /--device androidtv\n[\s\S]*--device android\n[\s\S]*--device web/
});
await run(['--service', 'crunchy', '--device', 'bad-selector'], { page: /androidtv/ });
await run(['--service', 'crunchy', '--device', 'android', '--token'], { page: /only one/ });
for (const authFlag of ['--device', '--token']) {
	await run(['--service', 'crunchy', authFlag, '--dry-run', '--addArchive', '-s', 'FIXTURE01'], {
		exactMessage: '--dry-run cannot be combined with --update or --addArchive.'
	});
}
output.log('Crunchy status checks and sign-in notices preserve saved sessions and avoid setup and requests');
