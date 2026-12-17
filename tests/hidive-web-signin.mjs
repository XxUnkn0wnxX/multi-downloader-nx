/* global Response */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { clearInterval, setInterval, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import vm from 'node:vm';
import YAML from 'yaml';
import { removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const data = process.env.ANIDL_HIDIVE_FIXTURE;
const compiled = process.env.ANIDL_HIDIVE_TEST_COMPILED === '1';
const source = compiled ? path.join(root, 'lib') : root;
const ext = compiled ? 'js' : 'ts';
const require = createRequire(import.meta.url);
const load = (name) => require(path.join(source, `${name}.${ext}`));
const site = 'https://www.hidive.com';
const provider = 'https://web.api.onvesper.com';
const apiSession = {
	auth_type: 'api',
	authorisationToken: 'synthetic-api-access',
	refreshToken: 'synthetic-api-refresh',
	guest: false,
	account_info: { email: 'fixture@example.invalid' }
};

function jwt(subject, profile, { guest = false, renewed = false } = {}) {
	const claims = { sub: subject, exp: 4_102_444_800, gue: guest, ...(profile && { pro: { id: profile } }), renewed };
	return 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic';
}

function readStore(dir) {
	return YAML.parse(fs.readFileSync(path.join(dir, 'config', 'hd_new_token.yml'), 'utf8'));
}

if (data) {
	if (!compiled) require('tsx/cjs');
	const [mode, browser, viewingProfile, ...cli] = JSON.parse(process.env.ANIDL_HIDIVE_CASE);
	const trace = path.join(data, 'trace');
	const note = (event) => fs.appendFileSync(trace, event + '\n');
	const connect = net.Socket.prototype.connect;
	net.Socket.prototype.connect = function (...args) {
		assert.equal(args[0]?.[0]?.host, '127.0.0.1', 'Only the fixture loopback bridge may open a socket');
		return connect.apply(this, args);
	};
	const subject = 'synthetic-web-account';
	const refresh = 'synthetic-web-refresh';
	const captured = jwt(subject, viewingProfile, { guest: mode === 'guest' });
	const { webAuthProfile } = load('modules/module.web-profile');
	const browserProfile = webAuthProfile(browser);
	const bridge = process.env.ANIDL_HIDIVE_WEB_BRIDGE;
	if (bridge) {
		let allow,
			completed,
			contents,
			url,
			samples = 0;
		let clock = 0;
		const session = new EventEmitter();
		session.setUserAgent = (ua) => assert.equal(ua, browserProfile.userAgent);
		session.setPermissionCheckHandler = (check) => assert(!check());
		session.setPermissionRequestHandler = (check) => check(null, null, (allowed) => assert(!allowed));
		session.webRequest = {
			onBeforeRequest: (handler) => {
				allow = handler;
			},
			onCompleted: (handler) => {
				completed = handler;
			}
		};
		const electron = {
			app: {
				setPath() {},
				enableSandbox() {},
				commandLine: { appendSwitch() {} },
				whenReady: async () => {},
				exit(code) {
					if (code === 0) {
						assert.equal(readStore(data).active, 'web');
						assert.equal(readStore(data).sessions.web.viewing_profile_id, viewingProfile);
						note('saved before close');
					}
					process.exit(code);
				}
			},
			session: {
				fromPartition: (name, { cache }) => {
					assert(!name.startsWith('persist:') && !cache);
					return session;
				}
			},
			BrowserWindow: class extends EventEmitter {
				constructor({ webPreferences }) {
					super();
					assert(webPreferences.sandbox && webPreferences.contextIsolation && webPreferences.webSecurity && !webPreferences.nodeIntegration);
					contents = new EventEmitter();
					contents.id = 7;
					contents.getURL = () => url;
					contents.insertCSS = async (css) => assert.match(css, /#onetrust-banner-sdk/);
					contents.setWindowOpenHandler = (handler) => assert.equal(handler().action, 'deny');
					contents.executeJavaScript = async (script) => {
						samples++;
						const picker = mode === 'picker' && samples <= 6;
						if (picker) assert(!fs.readFileSync(trace, 'utf8').includes('validate'), 'no validation while the profile picker is visible');
						if (mode === 'cancel' && samples === 3) setTimeout(() => this.emit('closed'), 0);
						const localStorage = new Map([
							['dice:authToken', picker ? jwt(subject, null) : captured],
							['dice:refreshToken', refresh]
						]);
						return vm.runInNewContext(script, {
							location: new URL(url),
							navigator: { userAgent: browserProfile.userAgent },
							localStorage: { getItem: (name) => localStorage.get(name) },
							getComputedStyle: () => ({ visibility: 'visible' }),
							document: {
								querySelectorAll: (selector) =>
									picker && selector.startsWith('h1') ? [{ getClientRects: () => [1], getAttribute: () => null, textContent: 'Who’s watching?' }] : []
							}
						});
					};
					this.webContents = contents;
				}
				async loadURL(address) {
					assert.equal(address, site + '/login');
					url = address;
					contents.emit('dom-ready');
					for (const [url, resourceType, blocked] of [
						[site + '/home', 'mainFrame', false],
						['https://www.hidive.com.example.invalid', 'mainFrame', true],
						['https://sso.crunchyroll.com/login', 'mainFrame', true],
						[`${bridge}/save`, 'xhr', true]
					])
						allow({ url, resourceType }, ({ cancel }) => assert.equal(cancel, blocked));
					note('window');
					const origin = mode === 'foreign' ? 'https://www.crunchyroll.com' : provider;
					completed({ url: origin + '/api/v2/login/guest/checkin', statusCode: 201, method: 'POST', resourceType: 'xhr', webContentsId: 7 });
					if (mode !== 'bootstrap' && mode !== 'timeout') completed({ url: origin + '/api/v2/login', statusCode: 201, method: 'POST', resourceType: 'xhr' });
					completed({ url: origin + '/api/v2/user/profiles', statusCode: 200, method: 'GET', resourceType: 'xhr', webContentsId: 7 });
					url = site + '/home';
					contents.emit('did-navigate-in-page', {}, url, true);
					if (['bootstrap', 'foreign'].includes(mode)) setTimeout(() => this.emit('closed'), 100);
					if (mode === 'cancel-validation') {
						const timer = setInterval(() => {
							if (!fs.readFileSync(trace, 'utf8').includes('validate')) return;
							clearInterval(timer);
							this.emit('closed');
						}, 10);
					}
				}
			}
		};
		vm.runInNewContext(fs.readFileSync(path.join(source, 'hidive-web-signin.cjs'), 'utf8'), {
			require: (id) => (id === 'electron' ? electron : require(id)),
			process,
			clearInterval,
			Date: { now: () => clock },
			setInterval: (callback) =>
				setInterval(() => {
					clock += 500;
					void callback();
				}, 10)
		});
	} else {
		os.userInfo = () => ({ homedir: data });
		if (mode === 'timeout') globalThis.setTimeout = (callback, ms, ...args) => setTimeout(callback, ms === 600_000 ? 2500 : ms, ...args);
		if (mode === 'save-failure') {
			const rename = fs.renameSync;
			fs.renameSync = (from, to) => {
				if (to === path.join(data, 'config', 'hd_new_token.yml')) throw new Error('Synthetic session save failure');
				return rename(from, to);
			};
		}
		const originalLoad = Module._load;
		Module._load = function (id, parent, isMain) {
			const loaded = originalLoad.call(this, id, parent, isMain);
			if (id !== './module.crunchy-phone-runtime' || !parent?.filename.endsWith(`module.hidive-web-signin.${ext}`)) return loaded;
			return {
				...loaded,
				resolvePhoneRuntime: async (name) => {
					assert.equal(name, 'hidive-web');
					return process.execPath;
				},
				phoneWindowPath: (name) => {
					assert.equal(loaded.phoneWindowPath(name), path.join(source, 'hidive-web-signin.cjs'));
					return script;
				}
			};
		};
		const { api } = load('modules/module.api-urls');
		api.hd_new_api = 'https://hidive-fixture.invalid/api';
		api.hd_new_apiKey = 'synthetic-client-key';
		api.hd_new_version = 'synthetic-client-version';
		const { Req } = load('modules/module.fetch');
		globalThis.fetch = () => {
			throw new Error('Unexpected fetch in offline fixture');
		};
		Req.prototype.getData = async (address, options) => {
			const url = new URL(address);
			assert.equal(url.origin, 'https://hidive-fixture.invalid');
			const response = (payload) => ({ ok: true, res: Response.json(payload) });
			const { Authorization, 'User-Agent': ua } = options.headers;
			if (url.pathname === '/api/v1/init/') {
				assert.equal(options.method, 'GET');
				assert.equal(options.requireHttp2, true);
				assert.equal(ua, browserProfile.userAgent);
				if (mode === 'restart' || mode === 'renew-mismatch' || mode.startsWith('profile-failure')) {
					const saved = readStore(data).sessions.web;
					assert.equal(Authorization, `Mixed ${saved.authorisationToken} ${saved.refreshToken}`);
					note('renew');
					return response({ authentication: { authorisationToken: jwt(subject, mode === 'renew-mismatch' ? 'other-profile' : viewingProfile, { renewed: true }) } });
				}
				assert.equal(Authorization, `Mixed ${captured} ${refresh}`);
				note('validate');
				if (mode === 'cancel-validation') await delay(500, undefined, { signal: options.signal });
				return response({ authentication: { authorisationToken: jwt(subject, mode === 'mismatch' ? 'other-profile' : viewingProfile) } });
			}
			if (url.pathname === '/api/v2/token/refresh') {
				assert.equal(ua, 'undici');
				assert.equal(Authorization, `Bearer ${apiSession.authorisationToken}`);
				note('renew API');
				return response(apiSession);
			}
			if (url.pathname === '/api/v2/user/profile' || url.pathname === '/api/v3/i18n/country-codes' || url.pathname === '/api/v4/series/3926') {
				if (mode === 'catalog-failure-503') note(url.pathname);
				const saved = readStore(data);
				const owner = url.pathname.endsWith('/3926') ? saved.active : Authorization === `Bearer ${saved.sessions.api.authorisationToken}` ? 'api' : 'web';
				assert.equal(Authorization, `Bearer ${saved.sessions[owner].authorisationToken}`);
				assert.equal(ua, owner === 'api' ? 'undici' : browserProfile.userAgent);
				if (url.pathname.endsWith('profile')) {
					if (mode === 'profile-failure-503') return { ok: false, res: new Response(null, { status: 503 }) };
					if (mode === 'profile-failure-transport') return { ok: false, error: { name: 'TimeoutError' } };
					if (mode === 'profile-failure-empty') return response({});
					if (mode === 'profile-failure-error') return response({ error: 'service unavailable' });
					return response({ contactEmail: 'fixture@example.invalid' });
				}
				if (url.pathname.endsWith('country-codes')) {
					assert.equal(options.useProxy, true);
					if (mode === 'location-failure') return { ok: false, res: new Response(null, { status: 503 }) };
					if (mode.startsWith('location-')) return response({ callerCountryCode: mode.split('-')[1] });
					return response({ callerCountryCode: owner === 'api' ? 'AU' : 'NZ' });
				}
				if (mode === 'catalog-failure-503') return { ok: false, res: new Response(null, { status: 503 }) };
				return response({ id: 3926, seasons: [] });
			}
			throw new Error('Unexpected HIDIVE fixture route ' + url.pathname);
		};
		process.argv = [process.execPath, path.join(source, `index.${ext}`), ...cli];
		await import(pathToFileURL(process.argv[1]).href);
	}
} else {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-hidive-web-test-'));
	const storePath = path.join(dir, 'config', 'hd_new_token.yml');
	function run(mode, browser, profile, args, status = 0, service = 'hidive') {
		const cli = ['--service', service, ...args];
		const tracePath = path.join(dir, 'trace');
		fs.writeFileSync(tracePath, '');
		const result = spawnSync(process.execPath, ['--import', 'tsx', script], {
			encoding: 'utf8',
			timeout: 15_000,
			env: {
				...process.env,
				DOTENV_CONFIG_PATH: path.join(dir, '.env'),
				ANIDL_HOME: dir,
				isGUI: 'false',
				ANIDL_HIDIVE_FIXTURE: dir,
				ANIDL_HIDIVE_CASE: JSON.stringify([mode, browser, profile, ...cli])
			}
		});
		const output = result.stdout + result.stderr;
		assert.equal(result.status, status, `${cli.join(' ')} ${mode}: ${output} ${result.error ?? ''}\n${fs.readFileSync(tracePath, 'utf8')}`);
		assert.doesNotMatch(output, /synthetic-(?:api|web)-(?:access|refresh)|eyJhbGciOi/);
		return { output, trace: fs.readFileSync(tracePath, 'utf8') };
	}
	try {
		fs.mkdirSync(path.dirname(storePath));
		fs.writeFileSync(storePath, YAML.stringify({ version: 1, active: 'api', sessions: { api: apiSession } }));
		for (const [spellings, browser, profile, mode] of [
			[[['web'], ['web', 'firefox']], 'firefox', null, 'home'],
			[[['web', 'chrome']], 'chrome', 'fixture-viewer', 'picker']
		]) {
			for (const spelling of spellings) {
				const { trace } = run(mode, browser, profile, ['--device', ...spelling]);
				assert.equal(trace, 'window\nvalidate\nsaved before close\n');
			}
			const saved = readStore(dir);
			assert.deepEqual(Object.keys(saved.sessions).sort(), ['api', 'web']);
			assert.deepEqual(saved.sessions.api, apiSession);
			assert.equal(saved.active, 'web');
			assert.equal(saved.sessions.web.web_auth_profile.browser, browser);
			assert.equal(saved.sessions.web.viewing_profile_id, profile);
			const restart = run('restart', browser, profile, ['--check-status', '--debug']);
			assert.match(restart.output, new RegExp(browser, 'i'));
			assert(restart.output.includes(`HIDIVE viewing profile: ${profile ?? 'account default'}`));
			const auth = run('restart', browser, profile, ['--check-auth'], 1);
			assert.equal(auth.trace, 'renew API\nrenew\n');
			assert.match(auth.output, /API: Valid[\s\S]*Web: Valid \(refreshed\)[\s\S]*Android: Not present[\s\S]*Android TV: Not present/);
			const renewed = readStore(dir);
			assert.equal(renewed.active, 'web');
			assert.deepEqual(renewed.sessions.web.web_auth_profile, saved.sessions.web.web_auth_profile);
			assert.equal(renewed.sessions.web.viewing_profile_id, profile);
			assert.equal(renewed.sessions.web.refreshToken, saved.sessions.web.refreshToken);
			assert.notEqual(renewed.sessions.web.authorisationToken, saved.sessions.web.authorisationToken);
		}
		const saved = readStore(dir);
		fs.writeFileSync(storePath, YAML.stringify({ ...saved, active: 'api' }));
		const before = fs.readFileSync(storePath, 'utf8');
		for (const mode of ['cancel', 'cancel-validation', 'guest', 'bootstrap', 'foreign', 'timeout', 'mismatch', 'save-failure']) {
			const { trace } = run(mode, 'firefox', 'fixture-viewer', ['--device', 'web'], 1);
			assert.equal(trace, ['cancel-validation', 'mismatch', 'save-failure'].includes(mode) ? 'window\nvalidate\n' : 'window\n');
			assert.equal(fs.readFileSync(storePath, 'utf8'), before);
		}
		assert.match(run('renew-mismatch', 'chrome', 'fixture-viewer', ['--check-auth'], 1).output, /Web: Unverified/);
		assert.deepEqual(readStore(dir).sessions.web, saved.sessions.web);
		assert.equal(readStore(dir).active, 'api');
		for (const [mode, reason] of [
			['profile-failure-503', 'profile returned HTTP 503'],
			['profile-failure-transport', 'profile request unavailable'],
			['profile-failure-empty', 'unexpected profile response'],
			['profile-failure-error', 'unexpected profile response']
		]) {
			const checked = run(mode, 'chrome', 'fixture-viewer', ['--check-auth'], 1);
			for (const label of ['API', 'Web']) assert(checked.output.includes(`${label}: Unverified (${reason})`));
			assert(!checked.output.includes('Your Country:'));
			assert.equal(readStore(dir).active, 'api');
		}
		const cached = readStore(dir);
		cached.sessions.api.account_info.country = 'AU';
		const cachedStore = YAML.stringify(cached);
		fs.writeFileSync(storePath, cachedStore);
		const failedStatus = run('catalog-failure-503', 'firefox', null, ['--check-status'], 1);
		assert.equal(failedStatus.trace, '/api/v4/series/3926\n');
		assert.deepEqual(failedStatus.output.match(/^USER:.*$/gm), ['USER: fixture@example.invalid']);
		assert(!failedStatus.output.includes('Your Country:'));
		assert.equal(fs.readFileSync(storePath, 'utf8'), cachedStore);
		for (const code of ['AU', 'NZ', 'failure']) {
			const status = run(`location-${code}`, 'firefox', null, ['--check-status']);
			const locationLines = status.output.match(/^Your Country:.*$/gm) ?? [];
			assert.deepEqual(locationLines, code === 'failure' ? [] : [`Your Country: ${code}`]);
		}
		const preview = run('dry-run', 'chrome', null, ['--device', 'web', 'chrome', '--dry-run']);
		assert.equal(preview.trace, '');
		assert.match(preview.output, /Chrome/i);
		const invalid = run('invalid', 'chrome', null, ['--device', 'chrome'], 1);
		assert.equal(invalid.trace, '');
		assert.match(invalid.output, /--device web \[firefox\|chrome\]/);
		assert.equal(run('invalid', 'chrome', null, ['--device', 'chrome'], 1, 'crunchy').trace, '');
		assert.equal(run('invalid', 'firefox', null, ['--device', 'web', 'safari'], 1).trace, '');
		assert.equal(run('invalid', 'firefox', null, ['--device', 'web', '--auth'], 1).trace, '');
		process.stdout.write('ok - HIDIVE Web CLI spellings, home and picker, renewal, cancellation, isolation and atomic slots\n');
	} finally {
		removeFixture(dir);
	}
}
