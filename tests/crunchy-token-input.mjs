import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import output from 'node:console';
import process from 'node:process';
import { fileURLToPath, URLSearchParams, URL } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { EventEmitter, once } from 'node:events';
import { setImmediate } from 'node:timers';
import ts from 'typescript';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

const { AbortController, AbortSignal, Response, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, atob } = globalThis;
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-token-input-'));
try {
	const fakeToken = '123e4567-e89b-12d3-a456-426614174000';
	const generatedDeviceId = '123e4567-e89b-12d3-a456-42661412cdef';
	let passed = 0;
	async function test(name, run) {
		await run();
		passed++;
		output.log(`ok ${passed} - ${name}`);
	}
	function compile(file, requireFn, extra = {}) {
		const source = fs.readFileSync(file, 'utf8');
		const code = ts.transpileModule(source, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
		}).outputText;
		const exports = {};
		const module = { exports };
		vm.runInNewContext(
			code,
			{
				exports,
				module,
				require: (id) => (id === 'node:async_hooks' ? { AsyncLocalStorage } : id === './module.http-rate-limit' ? rateLimits : requireFn(id)),
				process,
				console: output,
				URL,
				URLSearchParams,
				Error,
				AbortController,
				AbortSignal,
				TextDecoder,
				setTimeout,
				clearTimeout,
				setInterval,
				clearInterval,
				atob,
				...extra
			},
			{ filename: file }
		);
		return module.exports;
	}
	const rateLimits = compile(path.join(root, 'modules/module.http-rate-limit.ts'), require);
	const realHelper = compile(path.join(root, 'modules/module.crunchy-token.ts'), (id) => require(id));
	const { parseCrunchyTokenInput } = realHelper;
	const cliAuthRuntime = {
		argv: ['node', path.join(root, 'index.ts'), '--service', 'crunchy'],
		cwd: () => root,
		platform: process.platform,
		env: { ...process.env, isGUI: 'false' }
	};
	const cliAuth = compile(path.join(root, 'modules/module.crunchy-cli-auth.ts'), (id) => require(id), { process: cliAuthRuntime });
	const requireDeviceDeps = (id) => (id === './module.crunchy-cli-auth' ? cliAuth : require(id));
	const deviceHelper = compile(path.join(root, 'modules/module.crunchy-device-auth.ts'), requireDeviceDeps);
	const sessionStore = compile(path.join(root, 'modules/module.crunchy-session-store.ts'), (id) => require(id));
	const phoneAuth = compile(
		path.join(root, 'modules/module.crunchy-phone-auth.ts'),
		(id) => {
			if (id === './module.web-profile') return compile(path.join(root, 'modules/module.web-profile.ts'), require);
			if (id === './module.api-urls')
				return { domain: { cr_www: 'https://www.crunchyroll.com' }, api: { phone_client_id: 'fixture-id', phone_client_secret: 'fixture-secret' } };
			if (id === './module.crunchy-device-auth') return deviceHelper;
			if (id === './module.crunchy-phone-runtime') return {};
			return require(id);
		},
		{ Buffer, AbortSignal }
	);
	const crunchyPhoneAuth = {
		webAuthProfile: phoneAuth.webAuthProfile,
		savedWebAuthProfile: phoneAuth.savedWebAuthProfile,
		loginWithPhone: async () => undefined,
		readCrunchyWebCookies: async () => undefined,
		phoneUserAgent: phoneAuth.phoneUserAgent,
		refreshPhoneToken: phoneAuth.refreshPhoneToken,
		PHONE_RUNTIME_ERROR: phoneAuth.PHONE_RUNTIME_ERROR,
		PHONE_CLIENT_REQUIRED: phoneAuth.PHONE_CLIENT_REQUIRED,
		PHONE_CLIENT_REJECTED: phoneAuth.PHONE_CLIENT_REJECTED,
		PHONE_WEBVIEW_FAILED: phoneAuth.PHONE_WEBVIEW_FAILED,
		WINDOW_RATE_LIMIT: phoneAuth.WINDOW_RATE_LIMIT,
		PHONE_BROWSER_DEVICE_MISSING: phoneAuth.PHONE_BROWSER_DEVICE_MISSING,
		WEB_COOKIES_MISSING: phoneAuth.WEB_COOKIES_MISSING,
		WEB_PROFILE_INVALID: phoneAuth.WEB_PROFILE_INVALID,
		WEB_WINDOW_FAILED: phoneAuth.WEB_WINDOW_FAILED
	};
	const accountDisplay = compile(path.join(root, 'modules/module.account-display.ts'), (id) => require(id));
	const forkDisplay = compile(path.join(root, 'modules/module.fork-display.ts'), (id) => require(id));
	const same = (actual, expected) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
	const sourceError = (input, source, fragment) => {
		try {
			parseCrunchyTokenInput(input);
		} catch (error) {
			assert.equal(error.source, source);
			assert.match(error.message, fragment);
			assert(!error.message.includes(fakeToken));
			return;
		}
		assert.fail('expected token input to fail');
	};
	const rawPath = path.join(work, 'raw token no extension');
	const netscapePath = path.join(work, 'cookies export.anything');
	const unrelatedPath = path.join(work, 'unrelated');
	const malformedPath = path.join(work, 'malformed');
	const conflictPath = path.join(work, 'conflict');
	fs.writeFileSync(rawPath, ` \r\n${fakeToken}\t\r\n`);
	fs.writeFileSync(netscapePath, `# Netscape HTTP Cookie File\r\n#HttpOnly_.crunchyroll.com\tTRUE\t/\tTRUE\t0\tetp_rt\t${fakeToken}\r\n`);
	fs.writeFileSync(unrelatedPath, `.crunchyroll.com\tTRUE\t/\tTRUE\t0\tother\t${fakeToken}\n.evilcrunchyroll.com\tTRUE\t/\tTRUE\t0\tetp_rt\t${fakeToken}\n`);
	fs.writeFileSync(malformedPath, `.crunchyroll.com\tTRUE\t/\tTRUE\t0\tetp_rt\tbad-value\n`);
	fs.writeFileSync(
		conflictPath,
		`.crunchyroll.com\tTRUE\t/\tTRUE\t0\tetp_rt\t${fakeToken}\n.www.crunchyroll.com\tTRUE\t/\tTRUE\t0\tetp_rt\t123e4567-e89b-12d3-a456-426614174001\n`
	);

	await test('accepts direct UUID and optional case-insensitive etp_rt prefix', () => {
		same(parseCrunchyTokenInput(fakeToken), { refreshToken: fakeToken, source: 'direct token' });
		same(parseCrunchyTokenInput(` ETp_RT=${fakeToken} `), { refreshToken: fakeToken, source: 'direct token' });
	});
	await test('accepts raw token in a spaced, extensionless file path', () => {
		same(parseCrunchyTokenInput(rawPath), { refreshToken: fakeToken, source: 'cookies file' });
	});
	await test('accepts Netscape etp_rt row with HttpOnly marker, subdomain, and CRLF', () => {
		same(parseCrunchyTokenInput(netscapePath), { refreshToken: fakeToken, source: 'cookies file' });
	});
	await test('reports malformed direct input without echoing it', () => sourceError('etp_rt=not-a-token', 'direct token', /Invalid etp_rt/));
	await test('reports empty direct input without echoing it', () => sourceError('', 'token input', /Expected a UUID-shaped/));
	await test('reports unresolved input without guessing whether it was a token or file', () => {
		for (const input of [path.join(work, 'missing.txt'), path.join(work, 'cookies'), 'not.a.token']) {
			sourceError(input, 'token input', /Expected a UUID-shaped.*existing readable cookies file/);
		}
	});
	await test('rejects unrelated cookies and unrelated host suffixes', () => sourceError(unrelatedPath, 'cookies file', /no valid/));
	await test('reports malformed matching cookie value', () => sourceError(malformedPath, 'cookies file', /malformed cookie rows/));
	await test('rejects conflicting matching etp_rt rows', () => sourceError(conflictPath, 'cookies file', /conflicting/));

	const logs = [];
	const fakeConsole = Object.fromEntries(['info', 'warn', 'error', 'debug', 'log'].map((method) => [method, (...args) => logs.push([method, args.map(String).join(' ')])]));
	const api = {
		auth: 'auth',
		profile: 'profile',
		cms_auth: 'cms',
		search: 'https://example.invalid/content/v2/discover/search',
		browse_all_series: 'https://example.invalid/content/v2/discover/browse',
		crunchyAuthHeader: {},
		crunchyWebAuthHeader: {},
		crunchyDefHeader: {},
		basic_auth_token: Buffer.from('fixture-client:fixture-secret').toString('base64'),
		web_basic_auth_token: Buffer.from('fixture-web:').toString('base64')
	};
	const saved = [];
	const openedActivationUrls = [];
	let helperPrompts = 0;
	let exclusiveDeviceSignIn = async (run) => run();
	let exclusiveDeviceSignInCalls = 0;
	let deviceSignInPending = false;
	let loadBinCalls = 0;
	let parsedArgv = {};
	const stubs = {
		'./modules/module.fetch': { requestPreview: new AsyncLocalStorage() },
		open: {
			__esModule: true,
			default: async (url) => {
				openedActivationUrls.push(url);
				throw new Error('browser unavailable');
			}
		},
		'./package.json': { version: 'test' },
		'./modules/log': { console: fakeConsole },
		'./modules/module.api-urls': {
			domain: { cr_www: 'https://www.crunchyroll.com', cr_playback: 'https://cr-play-service.prd.crunchyrollsvc.com' },
			api
		},
		'./modules/module.cfg-loader': {
			saveCRToken: (token) => saved.push(token),
			saveCRTokenAtomic: (token) => {
				saved.push(token);
				return true;
			},
			saveRefreshedCRToken: async (token, expectedSession) => stubs['./modules/module.cfg-loader'].saveCRTokenAtomic(token, { activate: false, expectedSession }),
			loadCRSessions: () => ({ sessions: {} }),
			withCRTokenRefreshLock: (_slot, fn) => fn(),
			isCRDeviceSignInPending: () => deviceSignInPending,
			withCRDeviceSignIn: async (run) => {
				exclusiveDeviceSignInCalls++;
				return exclusiveDeviceSignIn(run);
			},
			loadCfg: () => ({ cli: {} }),
			loadBinCfg: async () => {
				loadBinCalls++;
				return {};
			}
		},
		'./modules/module.app-args': { appArgv: () => parsedArgv },
		'./modules/module.helper': { default: { question: async () => (helperPrompts++, 'prompt input') }, __esModule: true },
		'./modules/module.crunchy-token': realHelper,
		'./modules/module.crunchy-cli-auth': cliAuth,
		'./modules/module.crunchy-device-auth': deviceHelper,
		'./modules/module.crunchy-session-store': sessionStore,
		'./modules/module.crunchy-phone-auth': crunchyPhoneAuth,
		'./@types/enums': compile(path.join(root, '@types/enums.ts'), (id) => require(id)),
		'./modules/module.account-display': accountDisplay,
		'./modules/module.fork-display': forkDisplay,
		'./modules/module.working-indicator': {
			WorkingIndicator: class {
				start() {}
				stop() {}
				phase() {}
				waiting() {}
				slot() {}
			}
		},
		'./modules/module.crunchy-discovery-scheduler': {
			rateLimitNotice: rateLimits.rateLimitNotice,
			DiscoveryScheduler: class {
				async dispatch() {}
				remaining() {
					return 90000;
				}
			}
		},
		'./modules/module.crunchy-playback-recovery': { PlaybackRefusal: class extends Error {} },
		'./modules/module.account-rate-limits': compile(path.join(root, 'modules/module.account-rate-limits.ts'), require),
		'./modules/module.crunchy-playback-status': { accountBinding: () => undefined, observePlaybackWait() {}, readPlaybackWait() {} },
		'./modules/module.crunchy-video-selection': { boundedRequest: async (operation) => operation(new AbortController().signal) },
		'node:crypto': { randomUUID: () => generatedDeviceId }
	};
	const ignoredImports = new Set([
		'./modules/module.download-log',
		'./modules/hls-download',
		'./modules/module.helper',
		'm3u8-parser',
		'./modules/module.fontsData',
		'./modules/module.langsData',
		'./modules/module.merger',
		'./modules/cdm',
		'./modules/module.filename',
		'./modules/module.downloadArchive',
		'./modules/module.parseSelect',
		'./modules/module.args',
		'./modules/module.transform-mpd',
		'./modules/module.crunchy-manifests',
		'./modules/module.crunchy-video-catalog',
		'./modules/module.crunchy-video-selection',
		'./modules/module.crunchy-playback-recovery',
		'./modules/module.crunchy-discovery-scheduler',
		'./modules/module.working-indicator',
		'./modules/module.vtt2ass'
	]);
	function requireCrunchy(id) {
		if (id === 'child_process') return { spawnSync: () => assert.fail('sign-in must not inspect a media file') };
		if (id === 'node:crypto') return stubs[id];
		if (id === 'path' || id === 'fs' || id === 'node:async_hooks') return require(id);
		if (Object.hasOwn(stubs, id)) return stubs[id];
		if (ignoredImports.has(id)) return {};
		throw new Error(`Unexpected import ${id}`);
	}
	const { default: Crunchy } = compile(path.join(root, 'crunchy.ts'), requireCrunchy);
	function makeService(responses, existingCms) {
		const service = Object.create(Crunchy.prototype);
		service.token = {};
		service.signedCms = existingCms;
		service.cfg = { cli: {} };
		service.locale = 'en-US';
		const calls = [];
		service.req = {
			getData: async (url, options) => {
				calls.push({ url, options });
				const response = responses[url];
				const result = (Array.isArray(response) ? response.shift() : response) ?? { ok: false, res: undefined };
				if (result.res) options.onResponse?.(result.res);
				return result;
			}
		};
		return { service, calls };
	}
	const jsonResponse = (value) => ({ ok: true, res: { ok: true, json: async () => value } });
	const successfulResponses = {
		auth: jsonResponse({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 }),
		profile: jsonResponse({ username: 'test-user', email: 'test@example.invalid', account_id: 'fixture-account' }),
		cms: jsonResponse({ cms_web: { bucket: '/US/index', policy: 'p', signature: 's', key_pair_id: 'k' } })
	};

	await test('Crunchyroll authentication transport reports only HTTP 429 and never echoes a provider body', async () => {
		for (const endpoint of ['auth', 'profile', 'cms', '/auth/v1/device/code', '/auth/v1/device/token']) {
			const response = new Response('synthetic-private-detail', { status: 429, headers: { 'Retry-After': '12' } });
			const { service, calls } = makeService({ [endpoint]: { ok: false, error: { res: response } } });
			logs.length = 0;
			assert.equal((await service.authRequest(endpoint)).res, response);
			assert.equal(calls.length, 1);
			assert.deepEqual(logs, [['warn', 'Crunchyroll authentication rate limited (HTTP 429). Retry-After: 12s.']]);
		}
		logs.length = 0;
		for (const hint of [undefined, 'later']) {
			const response = new Response('', { status: 429, headers: hint ? { 'Retry-After': hint } : {} });
			const { service } = makeService({ auth: { ok: false, res: response } });
			await service.authRequest('auth');
			assert.deepEqual(logs.pop(), ['warn', 'Crunchyroll authentication returned HTTP 429. Possible rate limit (Retry-After unknown).']);
		}
		for (const status of [401, 403, 503]) {
			const { service } = makeService({ auth: { ok: false, res: new Response('rate limit', { status, headers: { 'Retry-After': '8' } }) } });
			await service.authRequest('auth');
		}
		assert.equal(logs.length, 0);
	});

	await test('newly added lists all 50 discover items with the existing page step', async () => {
		const data = Array.from({ length: 50 }, (_, index) => ({ id: `fixture-${index}` }));
		for (const { page, type, expectedType, start } of [
			{ page: 1, type: '', expectedType: 'series', start: '0' },
			{ page: 2, type: 'episode', expectedType: 'episode', start: '25' }
		]) {
			logs.length = 0;
			const query = new URLSearchParams({ sort_by: 'newly_added', type: expectedType, n: '50', start, preferred_audio_language: 'ja-JP', force_locale: '', locale: 'en-US' });
			const url = `${api.browse_all_series}?${query}`;
			const { service, calls } = makeService({ [url]: jsonResponse({ data, total: 76 }) });
			service.token = { access_token: 'test-access' };
			const displayed = [];
			service.logObject = async (item, pad) => displayed.push([item.id, pad]);
			await service.getNewlyAdded(page, type);
			assert.deepEqual(
				calls.map((call) => call.url),
				[url]
			);
			assert.deepEqual(
				displayed,
				data.map((item) => [item.id, 2])
			);
			assert.deepEqual(logs, [
				['info', 'Newly added:'],
				['info', `  Total results: 76 (Page: ${page}/4)`]
			]);
		}
	});
	await test('show-list without --new keeps its existing alphabetical browse request', async () => {
		logs.length = 0;
		const item = { id: 'fixture-series' };
		const url = `${api.browse_all_series}?preferred_audio_language=ja-JP&locale=en-US&ratings=true&sort_by=alphabetical&n=50&start=0`;
		const { service, calls } = makeService({ [url]: jsonResponse({ data: [item], total: 1 }) }, {});
		service.token = { access_token: 'test-access' };
		service.refreshToken = async () => true;
		parsedArgv = { locale: 'en-US', showListRaw: true };
		try {
			await service.cli();
		} finally {
			parsedArgv = {};
		}
		assert.deepEqual(
			calls.map((call) => call.url),
			[url]
		);
		assert(logs.some(([kind, line]) => kind === 'log' && line === JSON.stringify(item)));
	});
	await test('episode-only search displays episodes and returns an empty series and movie list', async () => {
		const episode = { id: 'fixture-episode', title: 'Fixture episode' };
		const series = { id: 'fixture-series', title: 'Fixture series', description: 'Series description' };
		const movie = { id: 'fixture-movie', title: 'Fixture movie', description: 'Movie description' };
		const category = (type, item) => ({ type, count: 1, items: [item] });
		for (const type of ['episode', '']) {
			const data = [category('episode', episode)];
			if (!type) data.push(category('series', series), category('movie_listing', movie));
			const query = new URLSearchParams({ q: 'Fixture', n: '5', start: '0', type, locale: 'en-US' });
			const url = `${api.search}?${query}`;
			const { service, calls } = makeService({ [url]: jsonResponse({ data, total: data.length }) });
			service.token = { access_token: 'test-access' };
			const displayed = [];
			service.logObject = async (item) => displayed.push(item.id);
			const result = await service.doSearch({ search: 'Fixture', 'search-type': type });
			assert.equal(result.isOk, true);
			same(result.value, type ? [] : [series, movie].map(({ id, title, description }) => ({ id, image: '/notFound.png', name: title, rating: -1, desc: description })));
			assert.deepEqual(displayed, type ? [episode.id] : [episode.id, series.id, movie.id]);
			assert.deepEqual(
				calls.map((call) => call.url),
				[url]
			);
		}
	});

	await test('actual loginWithToken sends normalized direct etp_rt and reports success', async () => {
		logs.length = 0;
		const profile = phoneAuth.webAuthProfile('chrome');
		const { service, calls } = makeService(successfulResponses);
		assert.equal(await service.loginWithToken(`etp_rt=${fakeToken}`), true);
		assert.equal(calls[0].url, 'auth');
		assert.equal(new URLSearchParams(calls[0].options.body).get('device_id'), generatedDeviceId);
		assert.equal(new URLSearchParams(calls[0].options.body).get('device_type'), profile.deviceType);
		assert.equal(calls[0].options.headers['User-Agent'], profile.userAgent);
		same(saved.at(-1).web_auth_profile, { ...profile });
		assert.match(calls[0].options.headers.Cookie, new RegExp(`etp_rt=${fakeToken}`));
		assert.equal(calls[1].url, 'profile');
		assert.equal(calls[2].url, 'cms');
		assert(logs.some(([kind, line]) => kind === 'info' && /signed in with a Crunchyroll browser cookie/i.test(line) && /session saved/i.test(line)));
		assert(!logs.some(([, line]) => line.includes(fakeToken)));
	});
	await test('actual loginWithToken accepts file input and reports source', async () => {
		logs.length = 0;
		const profile = phoneAuth.webAuthProfile('chrome');
		const { service, calls } = makeService(successfulResponses);
		assert.equal(await service.loginWithToken(netscapePath), true);
		assert.equal(new URLSearchParams(calls[0].options.body).get('device_type'), profile.deviceType);
		assert.equal(calls[0].options.headers['User-Agent'], profile.userAgent);
		same(saved.at(-1).web_auth_profile, { ...profile });
		assert.match(calls[0].options.headers.Cookie, new RegExp(`etp_rt=${fakeToken}`));
		assert(
			logs.some(([kind, line]) => kind === 'info' && /signed in with a Crunchyroll browser cookie/i.test(line) && /cookies file/i.test(line) && /session saved/i.test(line))
		);
	});
	await test('web sign-in selects a Firefox User-Agent and label for the desktop platform', () => {
		for (const [platform, arch, name, ua] of [
			['win32', 'x64', 'Windows', 'Windows NT 10.0; Win64; x64'],
			['darwin', 'arm64', 'macOS', 'Macintosh; Intel Mac OS X 10.15'],
			['linux', 'x64', 'Linux', 'X11; Linux x86_64'],
			['linux', 'arm64', 'Linux', 'X11; Linux aarch64']
		]) {
			same(phoneAuth.webAuthProfile('firefox', platform, arch), {
				browser: 'firefox',
				platform,
				deviceType: `Firefox on ${name}`,
				userAgent: `Mozilla/5.0 (${ua}; rv:153.0) Gecko/20100101 Firefox/153.0`
			});
		}
		assert.throws(() => phoneAuth.webAuthProfile('firefox', 'freebsd', 'x64'), /Cannot create/);
		assert.deepEqual(phoneAuth.webAuthProfile(), phoneAuth.webAuthProfile('firefox'));
	});
	await test('web window uses its cookie and device ID once and only saves after verification', async () => {
		const readCookies = crunchyPhoneAuth.readCrunchyWebCookies;
		const previousPhoneClientId = api.phone_client_id;
		const previousPhoneClientSecret = api.phone_client_secret;
		const issuedId = '123e4567-e89b-42d3-a456-42661417c111';
		const profile = phoneAuth.webAuthProfile('firefox');
		api.phone_client_id = '';
		api.phone_client_secret = '';
		try {
			for (const mode of ['success', 'profile rejected', 'CMS rejected', 'window cancelled', 'dry run']) {
				logs.length = 0;
				let windows = 0;
				crunchyPhoneAuth.readCrunchyWebCookies = async () => {
					windows++;
					if (mode !== 'window cancelled') return { refreshToken: fakeToken, deviceId: issuedId };
				};
				const responses = { ...successfulResponses };
				if (mode === 'profile rejected') responses.profile = { ok: false };
				if (mode === 'CMS rejected') responses.cms = { ok: false };
				const { service, calls } = makeService(responses);
				const previous = (service.token = { auth_type: 'web', access_token: 'previous-web-access' });
				const previousCms = service.signedCms;
				const saveCount = saved.length;
				assert.equal(await service.loginWithWebWindow(mode === 'dry run'), mode === 'success' || mode === 'dry run');
				assert.equal(windows, Number(mode !== 'dry run'));
				assert.equal(saved.length, saveCount + Number(mode === 'success'));
				if (mode === 'success') {
					assert.equal(saved.at(-1).auth_type, 'web');
					assert.equal(saved.at(-1).device_id, issuedId);
					same(saved.at(-1).web_auth_profile, { ...profile });
					assert(logs.some(([, line]) => line.includes('test-user')));
					assert(logs.some(([, line]) => line.includes('Session saved.')));
				} else {
					assert.equal(service.token, previous);
					assert.equal(service.signedCms, previousCms);
				}
				if (mode === 'window cancelled' || mode === 'dry run') assert.equal(calls.length, 0);
				else {
					assert.deepEqual(
						calls.map(({ url }) => url),
						mode === 'profile rejected' ? ['auth', 'profile'] : ['auth', 'profile', 'cms']
					);
					assert.equal(calls[0].options.headers.Cookie, `device_id=${issuedId}; etp_rt=${fakeToken}`);
					const form = new URLSearchParams(calls[0].options.body);
					assert.equal(form.get('grant_type'), 'etp_rt_cookie');
					assert.equal(form.get('device_id'), issuedId);
					assert.equal(form.get('device_type'), profile.deviceType);
					assert.equal(calls[0].options.headers['User-Agent'], profile.userAgent);
					assert.equal(calls[0].options.redirect, 'manual');
					assert(calls.every(({ options }) => options.signal && options.quietDebug));
				}
				assert(!logs.some(([, line]) => line.includes(fakeToken) || line.includes(issuedId)));
			}
		} finally {
			crunchyPhoneAuth.readCrunchyWebCookies = readCookies;
			api.phone_client_id = previousPhoneClientId;
			api.phone_client_secret = previousPhoneClientSecret;
		}
	});
	await test('refreshing a Firefox login reuses the saved browser identity without opening Electron', async () => {
		const profile = phoneAuth.webAuthProfile('firefox', 'win32', 'x64');
		const { service, calls } = makeService(successfulResponses);
		service.token = {
			auth_type: 'web',
			web_auth_profile: { deviceType: profile.deviceType, userAgent: profile.userAgent },
			device_id: generatedDeviceId,
			refresh_token: fakeToken,
			expires: 0
		};
		assert.equal(await service.refreshToken(), true);
		assert.equal(calls[0].options.headers['User-Agent'], profile.userAgent);
		assert.equal(new URLSearchParams(calls[0].options.body).get('device_type'), profile.deviceType);
		same(saved.at(-1).web_auth_profile, { ...profile });
	});
	await test('browser identity follows its web session from the window through account checks and both playback roles', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const original = { load: cfg.loadCRSessions, cookies: crunchyPhoneAuth.readCrunchyWebCookies };
		try {
			for (const browser of ['firefox', 'chrome']) {
				// The profile fixtures below also run on Linux and Windows CI.
				const expected = phoneAuth.webAuthProfile(browser, 'darwin');
				const legacyLabel = expected.deviceType.replace(' on macOS', ' on Mac');
				assert.match(expected.deviceType, / on macOS$/);
				same(phoneAuth.savedWebAuthProfile({ web_auth_profile: { userAgent: expected.userAgent, deviceType: legacyLabel } }), { ...expected, deviceType: legacyLabel });
				const { service, calls } = makeService(successfulResponses);
				const stored = { deviceType: expected.deviceType, userAgent: expected.userAgent };
				same(phoneAuth.savedWebAuthProfile({ web_auth_profile: stored }), { ...expected });
				const local = phoneAuth.webAuthProfile(browser);
				crunchyPhoneAuth.readCrunchyWebCookies = async (profile) => {
					same(profile, { ...local });
					return { deviceId: generatedDeviceId, refreshToken: fakeToken };
				};
				assert.equal(await service.loginWithWebWindow(false, browser), true);
				assert.deepEqual(
					calls.map(({ options }) => options.headers['User-Agent']),
					[local.userAgent, local.userAgent, local.userAgent]
				);
				const web = {
					auth_type: 'web',
					account_id: 'fixture-account',
					device_id: generatedDeviceId,
					access_token: 'web-access',
					refresh_token: fakeToken,
					expires: Date.now() + 60000,
					web_auth_profile: stored
				};
				const phone = { ...web, auth_type: 'android', access_token: 'phone-access', device_user_agent: 'SyntheticAndroid/1' };
				delete phone.web_auth_profile;
				service.token = web;
				cfg.loadCRSessions = () => ({ sessions: { web, android: phone } });
				// Match the real saved-auth profile check including status and account.
				service.req.getData = async (url, options) => {
					assert.equal(url, api.profile);
					const native = options.headers.Authorization === 'Bearer phone-access';
					assert.equal(options.headers['User-Agent'], native ? phone.device_user_agent : expected.userAgent);
					return { ok: true, res: new Response(JSON.stringify({ account_id: web.account_id })) };
				};
				for (const webRole of ['video', 'audio']) {
					const webVideo = webRole === 'video';
					const routing = await service.resolvePlaybackRouting({ vstream: webVideo ? 'web' : 'android', astream: webVideo ? 'android' : 'web' });
					const owner = routing[webRole];
					assert.equal(owner.slot, 'web');
					assert.equal(service.playbackURL(owner, 'episode', !webVideo), `https://cr-play-service.prd.crunchyrollsvc.com/v3/episode/web/${browser}/play?queue=0`);
					assert.equal(service.playbackHeaders(owner).headers.Authorization, 'Bearer web-access');
					assert.equal(service.playbackHeaders(owner).headers['User-Agent'], expected.userAgent);
					const cleanup = service.playbackTokenURL(owner, 'episode', 'fixture-lease');
					assert.equal(service.manifestHeaders(cleanup, owner).headers['User-Agent'], expected.userAgent);
					same(service.manifestHeaders('https://cdn.example.invalid/fixture.mpd', owner).headers, { 'User-Agent': expected.userAgent });
					assert.equal(service.playbackHeaders(routing[webVideo ? 'audio' : 'video']).headers['User-Agent'], phone.device_user_agent);
				}
				cfg.loadCRSessions = () => ({ sessions: { android: phone } });
				service.token = phone;
				assert.equal(await service.resolvePlaybackRouting({ cstream: 'web' }), undefined);
			}
		} finally {
			cfg.loadCRSessions = original.load;
			crunchyPhoneAuth.readCrunchyWebCookies = original.cookies;
		}
	});
	await test('Safari web sign-in stops before opening a window or making requests', async () => {
		const { service, calls } = makeService(successfulResponses);
		const originalCookies = crunchyPhoneAuth.readCrunchyWebCookies;
		let windows = 0;
		try {
			crunchyPhoneAuth.readCrunchyWebCookies = async () => {
				windows++;
			};
			for (const dryRun of [false, true]) assert.equal(await service.loginWithWebWindow(dryRun, 'safari'), false);
			assert.equal(windows, 0);
			assert.equal(calls.length, 0);
		} finally {
			crunchyPhoneAuth.readCrunchyWebCookies = originalCookies;
		}
	});
	await test('all playback endpoint pairs and shared cstream routes keep their owner URL, token and User-Agent', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const webProfile = phoneAuth.webAuthProfile('firefox', 'darwin');
		const tv = {
			auth_type: 'device',
			account_id: 'fixture-account',
			device_id: 'fixture-tv-device',
			device_user_agent: 'SyntheticAndroidTV/1',
			access_token: 'fixture-tv-access',
			refresh_token: 'fixture-tv-refresh',
			expires: Date.now() + 60000
		};
		const phone = {
			auth_type: 'android',
			account_id: 'fixture-account',
			device_id: 'fixture-phone-device',
			device_user_agent: 'SyntheticAndroidPhone/1',
			access_token: 'fixture-phone-access',
			refresh_token: 'fixture-phone-refresh',
			expires: Date.now() + 60000
		};
		const web = {
			auth_type: 'web',
			account_id: 'fixture-account',
			device_id: 'fixture-web-device',
			access_token: 'fixture-web-access',
			refresh_token: 'fixture-web-refresh',
			expires: Date.now() + 60000,
			web_auth_profile: { deviceType: webProfile.deviceType, userAgent: webProfile.userAgent }
		};
		const sessions = { androidtv: tv, android: phone, web };
		const expected = {
			androidtv: {
				slot: 'androidtv',
				auth: 'Bearer fixture-tv-access',
				ua: tv.device_user_agent,
				video: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/tv/android_tv/play?queue=0',
				audio: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/tv/android_tv/play?queue=0'
			},
			android: {
				slot: 'android',
				auth: 'Bearer fixture-phone-access',
				ua: phone.device_user_agent,
				video: 'https://www.crunchyroll.com/playback/v3/fixture-content/android/phone/play?queue=false',
				audio: 'https://www.crunchyroll.com/playback/v3/fixture-content/android/phone/play?queue=false'
			},
			androidtab: {
				slot: 'android',
				auth: 'Bearer fixture-phone-access',
				ua: phone.device_user_agent,
				video: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/android/tablet/play?queue=0',
				audio: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/android/tablet/play?queue=0'
			},
			web: {
				slot: 'web',
				auth: 'Bearer fixture-web-access',
				ua: webProfile.userAgent,
				video: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/web/firefox/play?queue=0',
				audio: 'https://cr-play-service.prd.crunchyrollsvc.com/v3/fixture-content/web/firefox/play?queue=0'
			}
		};
		try {
			cfg.loadCRSessions = () => ({ sessions });
			for (const videoEndpoint of Object.keys(expected)) {
				for (const audioEndpoint of Object.keys(expected)) {
					const { service, calls } = makeService({ [api.profile]: jsonResponse({ account_id: 'fixture-account' }) });
					service.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
					const routing = await service.resolvePlaybackRouting({ vstream: videoEndpoint, astream: audioEndpoint });
					assert(routing, `${videoEndpoint}/${audioEndpoint} resolves`);
					for (const [role, endpoint] of [
						['video', videoEndpoint],
						['audio', audioEndpoint]
					]) {
						const owner = routing[role];
						const want = expected[endpoint];
						assert.equal(owner.slot, want.slot, `${role} ${endpoint} owner slot`);
						assert.equal(service.playbackURL(owner, 'fixture-content', role === 'audio'), want[role], `${role} ${endpoint} v3 URL`);
						assert.equal(service.playbackHeaders(owner).headers.Authorization, want.auth, `${role} ${endpoint} access token`);
						assert.equal(service.playbackHeaders(owner).headers['User-Agent'], want.ua, `${role} ${endpoint} User-Agent`);
					}
					assert.equal(
						routing.video === routing.audio,
						videoEndpoint === audioEndpoint,
						'same endpoint shares one owner; separate endpoints retain separate route owners'
					);
					assert(
						calls.every(({ url }) => url === api.profile),
						'routing makes only synthetic profile checks, never playback or media requests'
					);
				}
			}
			for (const alias of Object.keys(expected)) {
				const { service } = makeService({ [api.profile]: jsonResponse({ account_id: 'fixture-account' }) });
				service.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
				const routing = await service.resolvePlaybackRouting({ cstream: alias });
				assert(routing);
				assert.equal(routing.video, routing.audio, `${alias} cstream shares one owner`);
				assert.equal(service.playbackURL(routing.video, 'fixture-content'), expected[alias].video);
				assert.equal(service.playbackURL(routing.audio, 'fixture-content', true), expected[alias].audio);
			}
			for (const alias of ['chrome', 'firefox']) {
				const { service } = makeService({ [api.profile]: jsonResponse({ account_id: 'fixture-account' }) });
				service.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
				const routing = await service.resolvePlaybackRouting({ cstream: alias });
				assert(routing);
				assert.equal(service.playbackURL(routing.video, 'fixture-content'), expected.web.video, `${alias} legacy cstream alias uses the saved Firefox profile`);
				assert.equal(service.playbackHeaders(routing.video).headers['User-Agent'], webProfile.userAgent);
			}
		} finally {
			cfg.loadCRSessions = originalLoad;
		}
	});
	await test('offline routing overrides every endpoint pair to the saved Android phone and fails without it', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const phone = {
			auth_type: 'android',
			account_id: 'fixture-account',
			device_id: 'fixture-phone-device',
			device_user_agent: 'SyntheticAndroidPhone/1',
			access_token: 'fixture-phone-access',
			refresh_token: 'fixture-phone-refresh',
			expires: Date.now() + 60000
		};
		const endpoints = ['androidtv', 'android', 'androidtab', 'web'];
		const web = {
			...phone,
			auth_type: 'web',
			web_auth_profile: {
				browser: 'safari',
				deviceType: 'Safari on macOS',
				userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/99.0 Safari/605.1.15'
			}
		};
		try {
			cfg.loadCRSessions = () => ({ sessions: { android: phone, web } });
			for (const videoEndpoint of endpoints) {
				for (const audioEndpoint of endpoints) {
					const { service, calls } = makeService({ [api.profile]: jsonResponse({ account_id: 'fixture-account' }) });
					service.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
					const routing = await service.resolvePlaybackRouting({ vstream: videoEndpoint, astream: audioEndpoint, offlineLic: true });
					assert(routing, `offline ${videoEndpoint}/${audioEndpoint} resolves to phone`);
					for (const owner of [routing.video, routing.audio]) {
						assert.equal(owner.endpoint, 'android');
						assert.equal(owner.slot, 'android');
						assert.equal(owner.session, phone);
						assert.equal(service.playbackURL(owner, 'fixture-offline'), 'https://www.crunchyroll.com/playback/v3/fixture-offline/android/phone/play?queue=false');
						assert.equal(service.playbackHeaders(owner).headers.Authorization, 'Bearer fixture-phone-access');
						assert.equal(service.playbackHeaders(owner).headers['User-Agent'], phone.device_user_agent);
					}
					assert.equal(routing.video, routing.audio, 'offline video and audio share the phone owner');
					assert(
						calls.every(({ url }) => url === api.profile),
						'offline routing stays at synthetic saved-profile checks'
					);
				}
			}
			const { service: offlineAliasService } = makeService({ [api.profile]: jsonResponse({ account_id: 'fixture-account' }) });
			offlineAliasService.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
			logs.length = 0;
			for (const cstream of ['web', 'androidtv', 'androidtab']) {
				const routing = await offlineAliasService.resolvePlaybackRouting({ vstream: 'web', astream: 'androidtv', cstream, offlineLic: true });
				assert.equal(routing.video.session, phone);
				assert.equal(routing.audio, routing.video);
			}
			assert.equal(
				logs.filter(([, message]) => message === 'Offline route pipeline enabled (--offline-lic). Both vstream & astream tracks use the saved Android phone login.').length,
				1
			);
			logs.length = 0;
			cfg.loadCRSessions = () => ({ sessions: {} });
			const { service, calls } = makeService({});
			service.token = { access_token: 'fixture-active-legacy', account_id: 'fixture-account' };
			assert.equal(await service.resolvePlaybackRouting({ vstream: 'web', astream: 'androidtv', offlineLic: true }), undefined);
			assert.equal(calls.length, 0, 'missing-phone failure stops before any request');
			assert(logs.some(([level, message]) => level === 'error' && message.includes('Video endpoint "android" has no valid Android phone session')));
		} finally {
			cfg.loadCRSessions = originalLoad;
		}
	});
	await test('a copied Windows web session preserves its original UA, device ID and label on first use and refresh', async () => {
		const { service, calls } = makeService(successfulResponses);
		const expected = phoneAuth.webAuthProfile('chrome', 'win32');
		expected.userAgent = expected.userAgent.replace('Chrome/156.', 'Chrome/151.');
		const oldProfile = { userAgent: expected.userAgent, deviceType: expected.deviceType };
		const token = { auth_type: 'web', device_id: generatedDeviceId, refresh_token: fakeToken, expires: 0, web_auth_profile: oldProfile };
		service.token = token;
		assert.equal(service.deviceHeaders()['User-Agent'], expected.userAgent);
		assert.equal(token.web_auth_profile, oldProfile);
		assert.equal(await service.refreshToken(), true);
		assert.equal(saved.at(-1).device_id, generatedDeviceId);
		same(saved.at(-1).web_auth_profile, { ...expected });
		assert(calls.every(({ options }) => options.headers['User-Agent'] === expected.userAgent));
		assert.equal(service.playbackHeaders(service.playbackAuth('web', service.token)).headers['User-Agent'], expected.userAgent);
		same(phoneAuth.savedWebAuthProfile({ web_auth_profile: { userAgent: expected.userAgent } }), { ...expected });
		assert.throws(() => phoneAuth.savedWebAuthProfile({ web_auth_profile: { ...oldProfile, deviceType: 'Firefox on Mac' } }), /Unrecognized saved/);
		const failed = makeService({ auth: { ok: false, res: new Response('', { status: 503 }) } });
		failed.service.token = token;
		const saves = saved.length;
		assert.equal(await failed.service.refreshToken(), false);
		assert.equal(saved.length, saves);
		assert.equal(failed.service.token.web_auth_profile, oldProfile);
	});
	await test('the standalone Electron helper applies each allowed web UA before opening a page', async () => {
		const source = fs.readFileSync(path.join(root, 'crunchyroll-phone-signin.cjs'), 'utf8');
		const readUA = (lines, web = true) =>
			new Promise((resolve) => {
				const app = { setPath() {}, enableSandbox() {}, whenReady: async () => {}, exit: () => resolve(undefined) };
				const session = {
					fromPartition: () => ({
						setUserAgent: (ua) => {
							resolve(ua);
							throw Error('fixture window complete');
						}
					})
				};
				const url = web ? 'https://sso.crunchyroll.com/login' : 'https://sso.crunchyroll.com/en/authorize';
				vm.runInNewContext(source, {
					require: (id) => (id === 'electron' ? { app, session } : require(id)),
					Buffer,
					URL,
					process: { platform: 'win32', argv: ['electron', 'helper', work, ...(web ? ['--web-sign-in'] : [])], env: { ANIDL_WINDOW_REQUEST: [url, ...lines].join('\n') } }
				});
			});
		for (const browser of ['chrome', 'firefox']) {
			const { userAgent } = phoneAuth.webAuthProfile(browser, 'darwin');
			assert.equal(await readUA([userAgent]), userAgent);
			assert.equal(await readUA([userAgent], false), browser === 'firefox' ? userAgent : undefined);
		}
		assert.equal(await readUA([]), undefined);
		assert.equal(await readUA(['unknown-browser']), undefined);
		assert.equal(await readUA(['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/99.0 Safari/605.1.15']), undefined);
	});
	await test('Electron sign-in distinguishes cancellation, navigation failure, verified authorization and throttling', async () => {
		const source = fs.readFileSync(path.join(root, 'crunchyroll-phone-signin.cjs'), 'utf8');
		for (const scenario of ['phone throttled', 'web throttled', 'web authorized', 'web closed during navigation', 'web navigation failed']) {
			const web = scenario !== 'phone throttled';
			const authorized = scenario === 'web authorized';
			const closing = scenario === 'web closed during navigation';
			const loadFailed = scenario === 'web navigation failed';
			const expectedCode = authorized ? 0 : closing ? 2 : loadFailed ? 3 : 5;
			let sent,
				received,
				closeWindow,
				written = '';
			const noop = () => {};
			const loaded = new Promise((resolve, reject) => {
				const app = {
					setPath: noop,
					enableSandbox: noop,
					whenReady: async () => {},
					on: noop,
					exit: (code) => (code === expectedCode ? resolve() : reject(Error('unexpected exit ' + code + ' for ' + scenario)))
				};
				const webRequest = {
					onBeforeRequest: noop,
					onSendHeaders: (handler) => {
						sent = handler;
					},
					onHeadersReceived: (handler) => {
						received = handler;
					}
				};
				const session = {
					fromPartition: () => ({ cookies: { set: noop }, setUserAgent: noop, setPermissionCheckHandler: noop, setPermissionRequestHandler: noop, on: noop, webRequest })
				};
				const BrowserWindow = class {
					once(event, handler) {
						if (event === 'close') closeWindow = handler;
					}

					webContents = {
						id: 7,
						on: noop,
						once: noop,
						setWindowOpenHandler: noop,
						loadURL: async () => {
							if (closing) closeWindow?.();
							if (closing || loadFailed) throw Error('navigation interrupted');
							try {
								const login = {
									url: 'https://sso.crunchyroll.com/api/login',
									webContentsId: 7,
									method: 'POST',
									resourceType: 'xhr',
									statusCode: 429,
									responseHeaders: { 'Retry-After': ['15'] }
								};
								if (authorized) {
									const cookies = [`device_id=${generatedDeviceId}`, `etp_rt=${fakeToken}`];
									received({ ...login, statusCode: 200, responseHeaders: { 'Set-Cookie': cookies } }, (reply) => assert(!reply.cancel));
									assert.equal(written, '');
									const authorization = { id: 11, webContentsId: 7, url: 'https://sso.crunchyroll.com/en/authorize', method: 'GET', resourceType: 'mainFrame' };
									sent({ ...authorization, requestHeaders: { Cookie: cookies.join('; ') } });
									received({ ...authorization, statusCode: 302, responseHeaders: { Location: ['https://www.crunchyroll.com/'] } }, (reply) =>
										assert.equal(reply.cancel, true)
									);
									return;
								}
								for (const change of [
									{ statusCode: 401 },
									{ webContentsId: 8 },
									{ url: 'https://example.test/api/login' },
									{ url: 'https://sso.crunchyroll.com/icon.png' }
								]) {
									received({ ...login, ...change }, (reply) => assert(!reply.cancel));
								}
								const current = web ? login : { ...login, url: 'https://sso.crunchyroll.com/en/authorize', method: 'GET', resourceType: 'mainFrame' };
								received(current, (reply) => assert.equal(reply.cancel, true));
							} catch (error) {
								reject(error);
							}
						}
					};
				};
				const browser = phoneAuth.webAuthProfile('firefox', 'darwin');
				const url = web ? 'https://sso.crunchyroll.com/login' : 'https://sso.crunchyroll.com/en/authorize';
				vm.runInNewContext(source, {
					Buffer,
					URL,
					setImmediate,
					require: (id) => (id === 'electron' ? { app, session, BrowserWindow } : require(id)),
					process: {
						argv: ['electron', 'helper', work, ...(web ? ['--web-sign-in'] : [])],
						env: {},
						platform: 'darwin',
						stdin: require('node:stream').Readable.from([url + '\n' + browser.userAgent + '\n']),
						stdout: {
							write: (value, done) => {
								written += value;
								done();
							}
						}
					}
				});
			});
			await loaded;
			assert.equal(written, authorized ? `${fakeToken}\n${generatedDeviceId}\n` : closing || loadFailed ? '' : '15\n\n');
		}
	});
	await test('actual loginWithToken fails without profile success', async () => {
		logs.length = 0;
		const responses = { ...successfulResponses, profile: { ok: false } };
		const { service, calls } = makeService(responses);
		assert.equal(await service.loginWithToken(fakeToken), false);
		assert(!calls.some(({ url }) => url === 'cms'));
		assert(logs.some(([kind, line]) => kind === 'error' && line.includes('profile lookup failed')));
		assert(!logs.some(([, line]) => line.includes('succeeded')));
	});
	await test('actual loginWithToken fetches fresh CMS despite cached CMS and fails on CMS error', async () => {
		logs.length = 0;
		const responses = { ...successfulResponses, cms: { ok: false } };
		const { service, calls } = makeService(responses, { expires: new Date(Date.now() + 3600000).toISOString(), bucket: '/old' });
		assert.equal(await service.loginWithToken(fakeToken), false);
		assert(calls.some(({ url }) => url === 'cms'));
		assert(logs.some(([kind, line]) => kind === 'error' && line.includes('CMS authentication failed')));
		assert(!logs.some(([, line]) => line.includes('succeeded')));
	});
	await test('actual loginWithToken labels request failure and never logs the input value', async () => {
		logs.length = 0;
		const { service } = makeService({ auth: { ok: false, res: undefined } });
		assert.equal(await service.loginWithToken(fakeToken), false);
		assert(logs.some(([kind, line]) => kind === 'error' && line.includes('direct token')));
		assert(!logs.some(([, line]) => line.includes(fakeToken)));
		assert(!logs.some(([, line]) => line.includes('succeeded')));
	});
	await test('Crunchyroll CLI decision handles deprecated auth, optional help, and malformed/conflicting input', () => {
		const cases = [
			[{ service: 'crunchy', auth: true }, 'error', /now uses --device or --token/],
			[{ service: 'crunchy', device: true }, 'notice', /Android TV[\s\S]*--device androidtv[\s\S]*Android phone or tablet[\s\S]*--device android/],
			[{ service: 'crunchy', device: '' }, 'error', /Missing --device value/],
			[{ service: 'crunchy', token: '' }, 'error', /Missing --token value/],
			[{ service: 'crunchy', device: true, token: true, crunchyAuthExplicit: true }, 'error', /Choose only one/],
			[{ service: 'crunchy', auth: true, device: 'androidtv', crunchyAuthExplicit: true }, 'error', /Choose only one/],
			[{ service: 'hidive', auth: true }, 'continue', undefined],
			[{ service: 'hidive', device: 'api', crunchyAuthExplicit: true }, 'continue', undefined],
			[{ service: 'hidive', device: 'web', crunchyAuthExplicit: true }, 'continue', undefined],
			[{ service: 'crunchy', device: 'api', crunchyAuthExplicit: true }, 'error', /device/],
			[{ service: 'adn', auth: true }, 'continue', undefined],
			[{ service: 'hidive', device: true, crunchyAuthExplicit: true }, 'error', /For HIDIVE window sign-in, use --device api/]
		];
		for (const [argv, kind, message] of cases) {
			const decision = cliAuth.crunchyCliAuthDecision(argv);
			assert.equal(decision.kind, kind, JSON.stringify(argv));
			if (message) assert.match(decision.message, message);
		}
	});
	await test('rejects non-string configured Crunchyroll tokens without treating them as help', () => {
		for (const token of [1234, null, false, true, [fakeToken], { secret: fakeToken }]) {
			const decision = cliAuth.crunchyCliAuthDecision({ service: 'crunchy', token });
			assert.equal(decision.kind, 'error', `token type ${token === null ? 'null' : typeof token}`);
			assert.match(decision.message, /Invalid token in CLI defaults.*cookie value or a cookies file path, or remove the setting/);
			assert(!decision.message.includes(fakeToken));
		}
		assert.equal(cliAuth.crunchyCliAuthDecision({ service: 'crunchy', token: true, crunchyAuthExplicit: true }).kind, 'notice');
		assert.equal(cliAuth.crunchyCliAuthDecision({ service: 'crunchy', token: fakeToken }).kind, 'continue');
		assert.equal(cliAuth.crunchyCliAuthDecision({ service: 'hidive', token: 1234 }).kind, 'continue');
	});
	await test('actual Crunchyroll CLI rejects legacy credential options before prompts or side effects', async () => {
		for (const argv of [{ username: 'legacy-user' }, { password: 'legacy-secret' }, { username: '' }, { password: '' }, { silentAuth: true }]) {
			logs.length = 0;
			parsedArgv = argv;
			process.exitCode = undefined;
			const promptCount = helperPrompts;
			const binLoadCount = loadBinCalls;
			const saveCount = saved.length;
			let authCalls = 0;
			const { service, calls } = makeService({});
			service.doAuth = async () => authCalls++;
			service.loginWithToken = async () => authCalls++;
			service.loginWithDevice = async () => authCalls++;
			assert.equal(await service.cli(), false);
			assert.equal(process.exitCode, 1);
			const error = logs.find(([kind]) => kind === 'error')?.[1];
			assert.match(error, /Crunchyroll CLI sign-in uses --device or --token/);
			assert.match(error, /replace the sign-in options/);
			assert.match(error, /--device[\s\S]*--token/);
			assert.doesNotMatch(error, /--service|anidl|aniDL\.exe|pnpm exec tsx/);
			assert.equal(helperPrompts, promptCount);
			assert.equal(loadBinCalls, binLoadCount);
			assert.equal(saved.length, saveCount);
			assert.equal(authCalls, 0);
			assert.equal(calls.length, 0);
			assert(!logs.some(([, line]) => line.includes('legacy-secret')));
		}
		process.exitCode = undefined;
	});
	await test('actual Crunchyroll CLI keeps valued device and token modes available', async () => {
		for (const [argv, expectedMethod] of [
			[{ device: 'androidtv' }, 'tv'],
			[{ device: 'android' }, 'phone'],
			[{ device: 'web' }, 'web'],
			[{ token: fakeToken }, 'token'],
			[{ token: rawPath }, 'token']
		]) {
			logs.length = 0;
			parsedArgv = argv;
			process.exitCode = undefined;
			let deviceCalls = 0;
			let phoneCalls = 0;
			let webCalls = 0;
			const tokenValues = [];
			const { service } = makeService({});
			service.loginWithDevice = async () => (deviceCalls++, true);
			service.loginWithAndroidPhone = async () => (phoneCalls++, true);
			service.loginWithWebWindow = async () => (webCalls++, true);
			service.loginWithToken = async (value) => (tokenValues.push(value), true);
			await service.cli();
			assert.equal(deviceCalls, Number(expectedMethod === 'tv'));
			assert.equal(phoneCalls, Number(expectedMethod === 'phone'));
			assert.equal(webCalls, Number(expectedMethod === 'web'));
			assert.equal(tokenValues.length, Number(expectedMethod === 'token'));
			if (expectedMethod === 'token') assert.equal(tokenValues[0], argv.token);
			assert.equal(process.exitCode, undefined);
			assert(!logs.some(([kind]) => kind === 'warn' || kind === 'error'));
		}
	});
	await test('actual Crunchyroll CLI rejects malformed configured tokens before side effects', async () => {
		for (const token of [1234, null, false, true, [fakeToken], { secret: fakeToken }]) {
			logs.length = 0;
			parsedArgv = { token };
			process.exitCode = undefined;
			let authCalls = 0;
			const { service, calls } = makeService({});
			service.loginWithToken = async () => authCalls++;
			service.loginWithDevice = async () => authCalls++;
			const savedBefore = saved.length;
			const loadBefore = loadBinCalls;
			assert.equal(await service.cli(), false);
			assert.equal(process.exitCode, 1);
			assert(logs.some(([kind, line]) => kind === 'error' && /Invalid token in CLI defaults/.test(line)));
			assert.equal(authCalls, 0);
			assert.equal(calls.length, 0);
			assert.equal(saved.length, savedBefore);
			assert.equal(loadBinCalls, loadBefore);
		}
		process.exitCode = undefined;
	});

	await test('device helper polls milliseconds and sends Android TV identity', async () => {
		let now = 0;
		const messages = [],
			calls = [],
			sleeps = [],
			activationUrls = [];
		const token = { access_token: 'a', refresh_token: 'r', expires_in: 3600 };
		const result = await deviceHelper.requestDeviceToken({
			authUrl: 'https://example.invalid/auth/v1/token',
			headers: { Authorization: 'Basic test' },
			deviceId: 'uuid',
			signal: new AbortController().signal,
			debug: true,
			log: (line) => messages.push(line),
			openActivation: (url) => activationUrls.push(url),
			now: () => now,
			sleep: async (ms) => {
				sleeps.push(ms);
				now += ms;
			},
			request: async (url, options) => {
				calls.push({ url, options });
				if (calls.length === 1) return { ok: true, res: { status: 200, json: async () => ({ user_code: 'AbCd', device_code: 'code', interval: 500, expires_in: 300 }) } };
				if (calls.length === 2) return { ok: true, res: { status: 204 } };
				return { ok: true, res: { status: 200, json: async () => token } };
			}
		});
		assert.equal(result, token);
		same(sleeps, [500, 500]);
		same(JSON.parse(calls[1].options.body), { device_code: 'code', device_id: 'uuid', device_name: 'SHIELD Android TV (Android 12)', device_type: 'ANDROIDTV' });
		const firstPrompt = 'If your browser doesn’t open, open this link manually.';
		const presentationStart = messages.indexOf(firstPrompt);
		assert(!messages.some((line) => line.startsWith('Opening Crunchyroll activation')));
		assert.deepEqual(
			messages
				.slice(presentationStart, presentationStart + 4)
				.join('\n')
				.split('\n'),
			[firstPrompt, 'https://crunchyroll.com/activate', '', 'Enter Code: ABCD', 'Expires in 300 seconds. (Waiting for approval)']
		);
		assert.deepEqual(activationUrls, ['https://crunchyroll.com/activate']);
		assert(messages.some((s) => s.includes('response: 204')));
	});
	await test('device countdown follows the activation deadline and stops on approval, cancellation, and expiry', async () => {
		const createCountdownHelper = (extra = {}) => {
			let tick,
				active = false;
			const helper = compile(path.join(root, 'modules/module.crunchy-device-auth.ts'), requireDeviceDeps, {
				setInterval: (callback, ms) => {
					assert.equal(ms, 1000);
					tick = callback;
					active = true;
					return 1;
				},
				clearInterval: () => (active = false),
				...extra
			});
			return {
				helper,
				get active() {
					return active;
				},
				tick: () => tick?.()
			};
		};
		const token = { access_token: 'access', refresh_token: 'refresh', expires_in: 3600 };
		{
			let now = 0,
				calls = 0;
			const countdown = createCountdownHelper();
			const values = [];
			const states = [];
			const result = await countdown.helper.requestDeviceToken({
				authUrl: 'https://example.invalid/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: () => {},
				onCountdown: (seconds, state) => {
					values.push(seconds);
					states.push(state);
				},
				now: () => now,
				sleep: async (ms) => {
					now += ms;
					countdown.tick();
				},
				request: async () => (++calls === 1 ? jsonResponse({ user_code: 'X', device_code: 'Y', interval: 1000, expires_in: 5 }) : jsonResponse(token))
			});
			assert.equal(result.access_token, 'access');
			assert.deepEqual(values, [5, 4, 4, undefined]);
			assert.deepEqual(states, ['waiting', 'waiting', 'approved', undefined]);
			assert.equal(countdown.active, false);
		}
		{
			let now = 0,
				calls = 0;
			const controller = new AbortController();
			const countdown = createCountdownHelper();
			const values = [];
			const states = [];
			const messages = [];
			await countdown.helper.requestDeviceToken({
				authUrl: 'https://example.invalid/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: controller.signal,
				debug: false,
				log: (line) => messages.push(line),
				onCountdown: (seconds, state) => {
					values.push(seconds);
					states.push(state);
				},
				now: () => now,
				sleep: async (ms) => {
					now += ms;
					countdown.tick();
					controller.abort();
				},
				request: async () => (++calls === 1 ? jsonResponse({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 5 }) : jsonResponse(token))
			});
			assert.equal(calls, 1);
			assert.equal(messages.at(-1), 'Device login cancelled.');
			assert.deepEqual(values, [5, 5, undefined]);
			assert.deepEqual(states, ['waiting', 'waiting', undefined]);
			assert.equal(countdown.active, false);
		}
		{
			let now = 0,
				calls = 0;
			const countdown = createCountdownHelper();
			const values = [];
			const states = [];
			const messages = [];
			await countdown.helper.requestDeviceToken({
				authUrl: 'https://example.invalid/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: (line) => messages.push(line),
				onCountdown: (seconds, state) => {
					values.push(seconds);
					states.push(state);
				},
				now: () => now,
				sleep: async (ms) => {
					now += ms;
					countdown.tick();
				},
				request: async () =>
					++calls === 1
						? jsonResponse({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 5 })
						: { ok: false, res: new Response('{"error":"invalid_grant","error_description":"approval denied"}', { status: 403 }) }
			});
			assert.equal(calls, 2);
			assert.deepEqual(states, ['waiting', 'waiting', 'error', undefined]);
			assert.match(messages.at(-1), /HTTP 403 invalid_grant approval denied/);
			assert.equal(values[2], 5);
			assert.equal(countdown.active, false);
		}
		{
			let now = 0,
				calls = 0;
			const countdown = createCountdownHelper();
			const values = [];
			const states = [];
			const messages = [];
			await countdown.helper.requestDeviceToken({
				authUrl: 'https://example.invalid/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: (line) => messages.push(line),
				onCountdown: (seconds, state) => {
					values.push(seconds);
					states.push(state);
				},
				now: () => now,
				sleep: async (ms) => {
					now += ms;
					countdown.tick();
				},
				request: async () => (++calls === 1 ? jsonResponse({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 1 }) : { ok: true, res: { status: 204 } })
			});
			assert.equal(calls, 2);
			assert.match(messages.at(-1), /Device code expired\./);
			assert.match(messages.at(-1), /--device androidtv/);
			assert.doesNotMatch(messages.at(-1), /--service|anidl|aniDL\.exe|pnpm exec tsx/);
			assert.deepEqual(values, [1, 1, 0, undefined]);
			assert.deepEqual(states, ['waiting', 'waiting', 'timed-out', undefined]);
			assert.equal(countdown.active, false);
		}
		{
			let now = 0,
				calls = 0,
				expire;
			let expiryTimerCleared = false;
			const countdown = createCountdownHelper({
				setTimeout: (callback, ms) => {
					if (ms === 1000) {
						expire = callback;
						return 'expiry';
					}
					return setTimeout(callback, ms);
				},
				clearTimeout: (timer) => {
					if (timer === 'expiry') expiryTimerCleared = true;
					else clearTimeout(timer);
				}
			});
			const values = [];
			const states = [];
			const messages = [];
			await countdown.helper.requestDeviceToken({
				authUrl: 'https://example.invalid/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: (line) => messages.push(line),
				onCountdown: (seconds, state) => {
					values.push(seconds);
					states.push(state);
				},
				now: () => now,
				sleep: async (ms) => {
					now += ms;
				},
				request: async (_url, options) => {
					if (++calls === 1) return jsonResponse({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 1 });
					return new Promise((resolve) => {
						options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
						now = 500;
						countdown.tick();
						now = 1000;
						expire();
					});
				}
			});
			assert.equal(calls, 2);
			assert.match(messages.at(-1), /Device code expired\./);
			assert.match(messages.at(-1), /--device androidtv/);
			assert.doesNotMatch(messages.at(-1), /--service|anidl|aniDL\.exe|pnpm exec tsx/);
			assert.deepEqual(values, [1, 1, 0, undefined]);
			assert.deepEqual(states, ['waiting', 'waiting', 'timed-out', undefined]);
			assert.equal(countdown.active, false);
			assert.equal(expiryTimerCleared, true);
		}
	});
	await test('device polling bounds transient errors and supports cancellation', async () => {
		let now = 0,
			calls = 0;
		const messages = [],
			controller = new AbortController();
		const common = {
			authUrl: 'https://example.invalid/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: controller.signal,
			debug: false,
			log: (line) => messages.push(line),
			now: () => now,
			sleep: async (ms) => {
				now += ms;
			},
			request: async () => (++calls === 1 ? { ok: true, res: { json: async () => ({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 300 }) } } : { ok: false })
		};
		assert.equal(await deviceHelper.requestDeviceToken(common), undefined);
		assert.equal(calls, 5);
		assert(messages.some((s) => s.includes('repeated temporary')));
		now = 0;
		calls = 0;
		assert.equal(await deviceHelper.requestDeviceToken({ ...common, sleep: async () => controller.abort() }), undefined);
		assert.equal(calls, 1);
	});
	await test('Android TV CLI dry-run previews only initiation and keeps initiation failures fatal', async () => {
		for (const scenario of [
			{
				name: 'accepted initiation',
				response: () => jsonResponse({ user_code: 'aBc123', device_code: 'fixture-device-code', interval: 500, expires_in: 300 }),
				success: true
			},
			{
				name: 'rejected initiation',
				response: () => ({ ok: false, res: Response.json({ error: 'invalid_client' }, { status: 401 }) }),
				success: false
			}
		]) {
			const previousArgv = parsedArgv;
			const previousExitCode = process.exitCode;
			parsedArgv = { service: 'crunchy', device: 'androidtv', dryRun: true };
			process.exitCode = undefined;
			logs.length = 0;
			openedActivationUrls.length = 0;
			const priorToken = { auth_type: 'web', refresh_token: 'existing-tv-preview-session' };
			const priorCMS = { cms: 'existing-tv-preview-cms' };
			const { service, calls } = makeService({});
			service.token = priorToken;
			service.signedCms = priorCMS;
			let profileCalls = 0;
			let cmsCalls = 0;
			service.getProfile = async () => (profileCalls++, true);
			service.getCMStoken = async () => (cmsCalls++, true);
			service.req.getData = async (url, options) => {
				calls.push({ url, options });
				return scenario.response();
			};
			const savedBefore = saved.length;
			try {
				await service.cli();
				assert.deepEqual(
					calls.map(({ url }) => url),
					['https://www.crunchyroll.com/auth/v1/device/code']
				);
				assert.equal(profileCalls, 0);
				assert.equal(cmsCalls, 0);
				assert.equal(saved.length, savedBefore);
				assert.equal(service.token, priorToken);
				assert.equal(service.signedCms, priorCMS);
				assert.equal(process.exitCode, scenario.success ? undefined : 1, scenario.name);
				assert.equal(openedActivationUrls.length, 0);
				assert.equal(logs.filter(([kind, message]) => kind === 'info' && message === 'Dry run: sign-in cancelled.').length, scenario.success ? 1 : 0);
				if (scenario.success) {
					assert(logs.some(([kind, message]) => kind === 'info' && message === 'If your browser doesn’t open, open this link manually.'));
					assert(logs.some(([kind, message]) => kind === 'info' && message.includes('https://crunchyroll.com/activate')));
					assert(logs.some(([kind, message]) => kind === 'info' && message.includes('Enter Code: ABC123')));
					assert(logs.some(([kind, message]) => kind === 'info' && message.includes('Expires in 300 seconds. (Waiting for approval)')));
				} else assert(logs.some(([kind, message]) => kind === 'info' && /Device code request failed/.test(message)));
			} finally {
				parsedArgv = previousArgv;
				process.exitCode = previousExitCode;
			}
		}
	});
	await test('device login stages profile, CMS and disk writes before replacing the previous session', async () => {
		const original = deviceHelper.requestDeviceToken;
		deviceHelper.requestDeviceToken = async (options) => {
			options.onCountdown(300, 'waiting');
			options.onCountdown(200, 'approved');
			options.onCountdown(undefined);
			return { access_token: 'new', refresh_token: 'new-refresh', expires_in: 3600 };
		};
		try {
			for (const failure of ['profile', 'cms', 'disk']) {
				logs.length = 0;
				const { service } = makeService({});
				const old = { access_token: 'old' },
					oldCMS = { bucket: '/old' };
				service.token = old;
				service.signedCms = oldCMS;
				service.getProfile = async () => failure !== 'profile';
				service.getCMStoken = async () => {
					service.signedCms = { bucket: '/new' };
					return failure !== 'cms';
				};
				stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = () => failure !== 'disk';
				assert.equal(await service.loginWithDevice(new AbortController().signal), false);
				assert.equal(service.token, old);
				assert.equal(service.signedCms, oldCMS);
				const reason = failure === 'profile' ? 'profile validation failed' : failure === 'cms' ? 'CMS validation failed' : 'session could not be saved';
				const approvedIndex = logs.findIndex(([, line]) => line === 'Expires in 200 seconds. (Approved)');
				const failureIndex = logs.findIndex(([kind, line]) => kind === 'error' && line === 'Status: Error');
				const detailsIndex = logs.findIndex(([kind, line]) => kind === 'error' && line === `Device authentication failed: ${reason}.`);
				assert(approvedIndex >= 0 && failureIndex > approvedIndex && detailsIndex > failureIndex);
			}
			const { service } = makeService({});
			service.getProfile = async () => true;
			service.getCMStoken = async () => true;
			stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = () => true;
			assert.equal(await service.loginWithDevice(new AbortController().signal), true);
			assert.equal(service.token.auth_type, 'device');
			assert.equal(service.token.device_name, 'SHIELD Android TV (Android 12)');
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});
	await test('device approval status is printed before profile output', async () => {
		const original = deviceHelper.requestDeviceToken;
		logs.length = 0;
		deviceHelper.requestDeviceToken = async (options) => {
			options.onCountdown(300, 'waiting');
			options.onCountdown(287, 'approved');
			options.onCountdown(undefined);
			return { access_token: 'new', refresh_token: 'new-refresh', expires_in: 3600 };
		};
		try {
			const { service } = makeService(successfulResponses);
			assert.equal(await service.loginWithDevice(new AbortController().signal), true);
			const approvedIndex = logs.findIndex(([, line]) => line === 'Expires in 287 seconds. (Approved)');
			const profileIndex = logs.findIndex(([, line]) => line.includes('USER: %s (%s) test-user'));
			assert(approvedIndex >= 0);
			assert(profileIndex > approvedIndex);
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});
	await test('device timeout status precedes the exact retry instruction', async () => {
		const original = deviceHelper.requestDeviceToken;
		logs.length = 0;
		deviceHelper.requestDeviceToken = async (options) => {
			options.onCountdown(300, 'waiting');
			options.onCountdown(0, 'timed-out');
			options.onCountdown(undefined);
			options.log('Device code expired. To get a new code:\nKeep your Crunchyroll command and replace its options with:\n  --device androidtv');
			return undefined;
		};
		try {
			const { service } = makeService({});
			assert.equal(await service.loginWithDevice(new AbortController().signal), false);
			const timeoutIndex = logs.findIndex(([, line]) => line === 'Expires in 0 seconds. (Timed Out)');
			const instructionIndex = logs.findIndex(
				([, line]) => /Device code expired\./.test(line) && /Keep your Crunchyroll command and replace its options with:[\s\S]*--device androidtv/.test(line)
			);
			assert(!logs.some(([, line]) => /Device code expired\./.test(line) && /--service|anidl|aniDL\.exe/.test(line)));
			assert(timeoutIndex >= 0);
			assert(instructionIndex > timeoutIndex);
			assert(!logs.some(([, line]) => line === 'Expires in 300 seconds. (Approved)'));
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});
	await test('device request errors show compact status then provider details', async () => {
		const original = deviceHelper.requestDeviceToken;
		logs.length = 0;
		deviceHelper.requestDeviceToken = async (options) => {
			options.onCountdown(247, 'error');
			options.onCountdown(undefined);
			options.log('Device approval was rejected (HTTP 403 invalid_grant approval denied). Retry the command.');
			return undefined;
		};
		try {
			const { service } = makeService({});
			assert.equal(await service.loginWithDevice(new AbortController().signal), false);
			const statusIndex = logs.findIndex(([, line]) => line === 'Expires in 247 seconds. (Error)');
			const detailsIndex = logs.findIndex(([, line]) => line.includes('HTTP 403 invalid_grant approval denied'));
			assert(statusIndex >= 0);
			assert(detailsIndex > statusIndex);
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});
	await test('device login keeps native auth and continues if opening the printed activation URL fails', async () => {
		const original = deviceHelper.requestDeviceToken;
		const previous = { ...api };
		openedActivationUrls.length = 0;
		logs.length = 0;
		let now = 0;
		const requests = [];
		let savedDeviceToken;
		api.auth = 'https://beta-api.crunchyroll.com/auth/v1/token';
		api.basic_auth_token = Buffer.from('tv-client:tv-secret').toString('base64');
		api.crunchyDefUserAgent = 'Crunchyroll/ANDROIDTV/3.76.0_test';
		api.crunchyAuthHeader = { Host: 'www.crunchyroll.com' };
		deviceHelper.requestDeviceToken = (options) =>
			original({
				...options,
				now: () => now,
				sleep: async (ms) => {
					now += ms;
				}
			});
		try {
			const { service } = makeService({});
			service.req.getData = async (url, options) => {
				requests.push({ url, options });
				return requests.length === 1
					? jsonResponse({ user_code: 'AbC', device_code: 'transaction', interval: 500, expires_in: 300 })
					: jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 300 });
			};
			service.getProfile = async () => true;
			service.getCMStoken = async () => true;
			stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = (token) => {
				savedDeviceToken = { ...token };
				return true;
			};
			assert.equal(await service.loginWithDevice(new AbortController().signal), true);
			assert.deepEqual(openedActivationUrls, ['https://crunchyroll.com/activate']);
			assert(logs.some(([kind, line]) => kind === 'info' && line === `${openedActivationUrls[0]}\n`));
			assert.equal(requests.length, 2);
			assert.equal(requests[0].url, 'https://www.crunchyroll.com/auth/v1/device/code');
			assert.equal(requests[1].url, 'https://www.crunchyroll.com/auth/v1/device/token');
			for (const { options } of requests) {
				assert.equal(options.headers.Authorization, `Basic ${api.basic_auth_token}`);
				assert.equal(options.headers['User-Agent'], deviceHelper.DEVICE_USER_AGENT);
				assert.equal(options.useProxy, true);
				assert.equal(options.headers.Accept, 'application/json');
				assert.equal(
					Object.keys(options.headers).some((key) => key.toLowerCase() === 'host'),
					false
				);
			}
			assert.equal(service.token.device_user_agent, deviceHelper.DEVICE_USER_AGENT);
			const pollBody = JSON.parse(requests[1].options.body);
			assert.equal(pollBody.device_id, generatedDeviceId);
			assert.equal(pollBody.device_name, 'SHIELD Android TV (Android 12)');
			assert.equal(service.token.device_id, generatedDeviceId);
			assert.equal(service.token.device_name, pollBody.device_name);
			assert.equal(savedDeviceToken.device_id, generatedDeviceId);
			assert.equal(savedDeviceToken.device_name, pollBody.device_name);
			assert.equal(requests[0].options.headers['Content-Type'], undefined);
			assert.equal(requests[1].options.headers['Content-Type'], 'application/json');
		} finally {
			deviceHelper.requestDeviceToken = original;
			for (const key of Object.keys(api)) delete api[key];
			Object.assign(api, previous);
		}
	});
	await test('single-flight rotation is persisted before later CMS failure', async () => {
		const { service } = makeService({});
		service.token = { auth_type: 'device', device_id: 'uuid', device_name: 'ANDROIDTV 3.76.0', refresh_token: 'old', expires: 0 };
		api.basic_auth_token = Buffer.from('client:secret').toString('base64');
		api.crunchyAuthHeader = {};
		let calls = 0,
			savedToken;
		service.req.getData = async (url) => {
			if (url === 'profile') return successfulResponses.profile;
			calls++;
			await Promise.resolve();
			return { ok: true, res: { headers: { get: () => null }, json: async () => ({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }) } };
		};
		stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = (token) => {
			savedToken = { ...token };
			return true;
		};
		service.getCMStoken = async () => false;
		const results = await Promise.all([service.refreshToken(), service.refreshToken(true)]);
		same(results, [false, false]);
		assert.equal(calls, 1);
		assert.equal(savedToken.refresh_token, 'rotated');
		assert.equal(service.token.refresh_token, 'rotated');
		assert.equal(service.token.auth_type, 'device');
	});
	await test('CLI blocks credential conflicts and legacy auth without a prompt', async () => {
		for (const argv of [
			{ auth: true, username: 'legacy-user' },
			{ device: true, token: 'token' },
			{ silentAuth: true, device: true }
		]) {
			parsedArgv = argv;
			const { service, calls } = makeService({});
			assert.equal(await service.cli(), false);
			assert.equal(calls.length, 0);
		}
		process.exitCode = undefined;
	});

	await test('real transport forwards abort signals and preserves rejected response bodies', async () => {
		logs.length = 0;
		let seen;
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => ({ debug: true }) };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici')
				return {
					Agent: class {},
					ProxyAgent: class {},
					fetch: async (url, options) => {
						seen = { url, options };
						return new Response('{"error":"invalid_grant"}', { status: 400 });
					}
				};
			throw new Error(`Unexpected transport import ${id}`);
		});
		const controller = new AbortController();
		const result = await new Req().getData('https://example.invalid/auth', { method: 'POST', signal: controller.signal, quietErrors: true });
		assert.equal(seen.options.signal, controller.signal);
		assert.equal((await result.res.json()).error, 'invalid_grant');
		assert(logs.some(([kind, line]) => kind === 'debug' && line.includes('FETCH OPTIONS')));
		assert(logs.some(([kind, line]) => kind === 'error' && line.includes('invalid_grant')));
	});
	await test('manifest opt-in observes 429 before awaiting bounded body disposal', async () => {
		let release;
		let observed;
		let cloneCalled = false;
		const disposed = new Promise((resolve) => {
			release = resolve;
		});
		const response = {
			ok: false,
			status: 429,
			statusText: 'Too Many Requests',
			headers: new globalThis.Headers({ 'retry-after': '3' }),
			body: { cancel: () => disposed },
			clone: () => {
				cloneCalled = true;
				throw Error('unexpected clone');
			}
		};
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => ({ debug: false }) };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici') return { Agent: class {}, ProxyAgent: class {}, fetch: async () => response };
			throw Error(`Unexpected transport import ${id}`);
		});
		const pending = new Req().getData('https://example.invalid/manifest', {
			quietErrors: true,
			skipErrorBody: true,
			onResponse: (res) => {
				observed = res;
			}
		});
		await new Promise((resolve) => globalThis.setImmediate(resolve));
		assert.equal(observed, response);
		assert.equal(observed.headers.get('retry-after'), '3');
		assert.equal(cloneCalled, false);
		release();
		assert.equal((await pending).res.status, 429);
	});
	await test('playback deferred error body applies only to HTTP 429', async () => {
		let cloned = 0,
			status = 403;
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => ({ debug: false }) };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici')
				return {
					Agent: class {},
					ProxyAgent: class {},
					fetch: async () => ({
						ok: false,
						status,
						statusText: 'failure',
						clone: () => {
							cloned++;
							return { text: async () => 'error' };
						}
					})
				};
			throw Error(`Unexpected transport import ${id}`);
		});
		assert.equal((await new Req().getData('https://example.invalid/', { quietErrors: true, deferErrorBody: true })).res.status, 403);
		assert.equal(cloned, 1);
		status = 429;
		assert.equal((await new Req().getData('https://example.invalid/', { quietErrors: true, deferErrorBody: true })).res.status, 429);
		assert.equal(cloned, 1);
	});
	await test('device quiet errors hide response bodies outside debug while preserving the response', async () => {
		logs.length = 0;
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => ({ debug: false }) };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici') return { Agent: class {}, ProxyAgent: class {}, fetch: async () => new Response('{"error":"invalid_grant"}', { status: 400 }) };
			throw new Error(`Unexpected transport import ${id}`);
		});
		const result = await new Req().getData('https://example.invalid/auth', { quietErrors: true });
		assert.equal(result.res.status, 400);
		assert.equal((await result.res.json()).error, 'invalid_grant');
		assert(!logs.some(([, line]) => line.includes('invalid_grant') || line.includes('400:')));
	});
	await test('device profile validation reports concise HTTP details without changing normal caller logging', async () => {
		logs.length = 0;
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => ({ debug: false }) };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici') {
				return {
					Agent: class {},
					ProxyAgent: class {},
					fetch: async () => new Response('{"error":"invalid_grant","error_description":"profile denied"}', { status: 401 })
				};
			}
			throw new Error(`Unexpected transport import ${id}`);
		});
		const { service } = makeService({});
		const req = new Req();
		service.req = { getData: (url, options) => req.getData(new URL(url, 'https://example.invalid/').href, options) };
		service.token = { access_token: 'candidate', auth_type: 'device' };
		let details = '';
		assert.equal(await service.getProfile(true, undefined, true, (value) => (details = value)), false);
		assert.match(details, /HTTP 401 invalid_grant profile denied/);
		assert(!logs.some(([, line]) => line.includes('invalid_grant') || line === 'Get profile failed!'));
		logs.length = 0;
		assert.equal(await service.getProfile(true), false);
		assert(logs.some(([kind, line]) => kind === 'error' && line.includes('invalid_grant')));
		assert(logs.some(([kind, line]) => kind === 'error' && line === 'Get profile failed!'));
	});
	await test('device flow rejects malformed initiation, expires, and cancels an in-flight request', async () => {
		let calls = 0,
			now = 0,
			messages = [];
		const controller = new AbortController();
		const common = {
			authUrl: 'https://example.invalid/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: controller.signal,
			debug: false,
			log: (line) => messages.push(line),
			now: () => now,
			sleep: async (ms) => {
				now += ms;
			}
		};
		assert.equal(
			await deviceHelper.requestDeviceToken({
				...common,
				request: async () => {
					calls++;
					return jsonResponse({ user_code: 'bad' });
				}
			}),
			undefined
		);
		assert.equal(calls, 1);
		assert.equal(messages[0], 'Status: Error');
		assert(messages[1].includes('Invalid device code response.'));
		calls = 0;
		const start = () => jsonResponse({ user_code: 'X', device_code: 'Y', interval: 500, expires_in: 1 });
		assert.equal(await deviceHelper.requestDeviceToken({ ...common, request: async () => (++calls === 1 ? start() : { ok: true, res: { status: 204 } }) }), undefined);
		assert.equal(calls, 2);
		assert(messages.some((s) => s.includes('expired')));
		calls = 0;
		now = 0;
		messages = [];
		assert.equal(
			await deviceHelper.requestDeviceToken({
				...common,
				log: (s) => messages.push(s),
				request: async (url, options) => {
					if (++calls === 1) return start();
					return new Promise((resolve) => {
						options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
						controller.abort();
					});
				}
			}),
			undefined
		);
		assert(messages.some((s) => s.includes('cancelled')));
	});
	await test('failed refresh stops actual CLI and list consumers', async () => {
		const { service, calls } = makeService({});
		service.refreshToken = async () => false;
		service.parseSeriesById = async () => {
			throw new Error('protected request reached');
		};
		parsedArgv = { search: 'query', locale: 'en-US' };
		assert.equal(await service.cli(), false);
		assert.deepEqual(JSON.parse(JSON.stringify(await service.listSeriesID('series'))), { data: {}, list: [] });
		assert.equal(calls.length, 0);
	});

	await test('device refresh distinguishes explicit rejection from transient and malformed responses', async () => {
		for (const [response, expected] of [
			[{ ok: false, res: Response.json({ error: 'invalid_grant' }, { status: 400 }) }, 'Keep your Crunchyroll command and replace its options with:\n  --device androidtv'],
			[{ ok: false, res: Response.json({ error: 'invalid_grant' }, { status: 503 }) }, 'retry later'],
			[{ ok: false, res: new Response('<html>challenge</html>', { status: 400 }) }, 'retry later']
		]) {
			logs.length = 0;
			const { service } = makeService({});
			const old = { auth_type: 'device', device_id: 'uuid', refresh_token: 'old', expires: 0 };
			service.token = old;
			service.req.getData = async () => response;
			assert.equal(await service.refreshToken(), false);
			assert.equal(service.token, old);
			assert(logs.some(([, line]) => line.includes(expected)));
		}
	});
	await test('CLI reports missing endpoint logins per requested stream and preserves season listings', async () => {
		const { service, calls } = makeService({});
		let listings = 0;
		service.refreshToken = async () => true;
		service.getSeasonById = async () => {
			listings++;
			return { isOk: true, value: [] };
		};
		const opts = { s: 'SEASONID1', vstream: 'androidtv', astream: 'android', dubLang: ['eng'] };
		const roleErrors = () => logs.filter(([level, text]) => level === 'error' && text.includes('endpoint "')).map(([, text]) => text);
		const tv =
			/Video endpoint "androidtv" has no valid Android TV session\. Sign in first\.[\s\S]*Keep your Crunchyroll command and replace its options with:[\s\S]*--device androidtv[\s\S]*run your download command again\./i;
		const phone =
			/Audio endpoint "android" has no valid Android phone session\. Sign in first\.[\s\S]*Keep your Crunchyroll command and replace its options with:[\s\S]*--device android[\s\S]*run your download command again\./i;
		logs.length = 0;
		parsedArgv = opts;
		assert.equal(await service.cli(), true);
		assert.deepEqual(roleErrors(), []);
		for (const [flags, expected] of [
			[{}, [tv, phone]],
			[{ noaudio: true }, [tv]],
			[{ novids: true }, [phone]]
		]) {
			logs.length = 0;
			parsedArgv = { ...opts, e: '6', ...flags };
			assert.equal(await service.cli(), false);
			assert.equal(roleErrors().length, expected.length);
			for (const [index, expression] of expected.entries()) assert.match(roleErrors()[index], expression);
		}
		assert.equal(listings, 1);
		assert.equal(calls.length, 0);
	});
	await test('a shared expired login refreshes once and reports the appropriate error for both roles', async () => {
		const opts = { e: 'EPISODE01', vstream: 'androidtv', astream: 'androidtv', dubLang: ['eng'] };
		for (const [status, expected] of [
			[
				400,
				/has no valid Android TV session\. Sign in first\.[\s\S]*Keep your Crunchyroll command and replace its options with:[\s\S]*--device androidtv[\s\S]*run your download command again\./i
			],
			[429, 'could not verify the saved session. Retry later.']
		]) {
			const auth = 'https://www.crunchyroll.com/auth/v1/token';
			const { service, calls } = makeService({ [auth]: { ok: false, res: Response.json({ error: 'invalid_grant' }, { status }) } });
			service.token = { auth_type: 'device', device_id: 'test-device', access_token: 'expired', refresh_token: 'test-refresh', expires: 0 };
			parsedArgv = opts;
			logs.length = 0;
			assert.equal(await service.cli(), false);
			assert.deepEqual(
				calls.map((call) => call.url),
				[auth]
			);
			const errors = logs.filter(([level]) => level === 'error').map(([, message]) => message);
			assert.equal(errors.length, 2);
			for (const [index, role] of ['Video', 'Audio'].entries()) {
				assert.match(errors[index], new RegExp(`${role} endpoint "androidtv"`));
				assert.match(errors[index], expected instanceof RegExp ? expected : new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
				assert.match(errors[index], /Check your saved sign-ins with --check-auth\./);
			}
		}
	});
	await test('CLI playback and refresh consumers stop on client-setting errors without retry or sign-in advice', async () => {
		const config = stubs['./modules/module.cfg-loader'];
		const originalLoad = config.loadCRSessions;
		const tv = { auth_type: 'device', account_id: 'fixture-account', device_id: 'tv-device', access_token: 'expired', refresh_token: 'fixture-refresh', expires: 0 };
		const web = { auth_type: 'web', account_id: 'fixture-account', device_id: 'web-device', access_token: 'expired', refresh_token: 'fixture-refresh', expires: 0 };
		try {
			for (const role of ['video', 'audio', 'owner', 'regular']) {
				const active = role === 'audio' ? { ...tv, expires: new Date(Date.now() + 60000) } : tv;
				config.loadCRSessions = () => ({ sessions: { androidtv: active, web } });
				const { service } = makeService({});
				service.token = active;
				service.req.getData = async (url) =>
					url === 'profile'
						? { ok: true, res: Response.json({ username: 'fixture-user', account_id: 'fixture-account' }) }
						: { ok: false, res: Response.json({ error: 'invalid_client', error_description: 'fixture-secret' }, { status: 401 }) };
				logs.length = 0;
				if (role === 'owner') assert.equal(await service.refreshPlaybackOwner({ session: tv, slot: 'androidtv' }), false);
				else if (role === 'regular') assert.equal(await service.refreshToken(), false);
				else {
					parsedArgv = { e: 'EPISODE01', vstream: 'androidtv', astream: role === 'audio' ? 'web' : 'androidtv', dubLang: ['eng'] };
					assert.equal(await service.cli(), false);
				}
				const errors = logs.filter(([level]) => level === 'error').map(([, message]) => message);
				assert.equal(errors.length, 1, `${role}: ${JSON.stringify(errors)}`);
				assert(errors[0].includes(role === 'audio' ? 'web_basic_auth_token' : 'basic_auth_token'));
				assert(!/retry later|sign in again|sign in first|fixture-secret/i.test(errors[0]));
				assert.equal(errors[0].includes('--check-auth'), role !== 'regular');
				assert.equal(service.token, active);
			}
		} finally {
			config.loadCRSessions = originalLoad;
		}
	});
	await test('GUI failures stop requests and always finish download state', async () => {
		let calls = 0,
			finished = 0;
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
			}
			async refreshToken() {
				return false;
			}
			async downloadFromSeriesID() {
				calls++;
			}
			async doSearch() {
				calls++;
			}
		}
		class FakeBase {
			initState() {}
			setDownloadQueue() {}
			setDownloading(value) {
				this.states.push(value);
			}
			alertError() {}
			sendMessage(message) {
				if (message.name === 'finish') finished++;
			}
			onFinish() {}
		}
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === './base') return { default: FakeBase, __esModule: true };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US' }) };
			if (id === '../../../modules/module.args') return {};
			if (id === '../../../modules/module.langsData') return {};
			if (id === '../../../modules/module.cfg-loader') return { isCRDeviceSignInPending: () => false };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const handler = new Handler({});
		handler.states = [];
		assert.equal((await handler.search({})).isOk, false);
		assert.equal(await handler.resolveItems({ id: 'series' }), false);
		await handler.downloadItem({ id: 'series' });
		same(handler.states, [true, false]);
		assert.equal(finished, 1);
		assert.equal(calls, 0);
	});
	await test('GUI blocks new Crunchy operations during device sign-in and resumes afterward', async () => {
		let pending = true;
		const calls = [];
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
				calls.push('construct');
			}
			async refreshToken(ifNeeded) {
				calls.push(`refresh:${ifNeeded}`);
				return true;
			}
			async getProfile() {
				calls.push('profile');
				return true;
			}
			async listSeriesID() {
				calls.push('list');
				return { list: [] };
			}
			async doSearch() {
				calls.push('search');
				return { isOk: true, value: [] };
			}
			async downloadFromSeriesID() {
				calls.push('resolve');
				return { isOk: true, value: [] };
			}
			async downloadEpisode() {
				calls.push('download');
				return true;
			}
			async doAuth() {
				calls.push('auth');
				return { isOk: true };
			}
		}
		class FakeBase {
			initState() {}
			getDefaults() {}
			setDownloadQueue() {}
			setDownloading() {}
			addToQueue() {
				calls.push('queue');
			}
			alertError() {}
			sendMessage() {}
			onFinish() {}
			makeProgressHandler() {}
		}
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === '../../../modules/module.cfg-loader') return { isCRDeviceSignInPending: () => pending };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US' }) };
			if (id === '../../../modules/module.args') return { getDefault: () => undefined };
			if (id === '../../../modules/module.langsData') return { languages: [], subtitleLanguagesFilter: [] };
			if (id === '../../../modules/log') return { console: fakeConsole };
			if (id === './base') return { default: FakeBase, __esModule: true };
			if (id === '../websocket') return { default: class {}, __esModule: true };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const handler = new Handler({});
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(calls, ['construct'], 'constructor does not refresh while a device sign-in is pending');
		assert.equal((await handler.search({})).isOk, false);
		assert.equal((await handler.listEpisodes('series')).isOk, false);
		assert.equal(await handler.resolveItems({ id: 'series' }), false);
		await handler.downloadItem({ id: 'series' });
		assert.equal((await handler.checkToken()).isOk, false);
		for (const data of [
			{ username: 'fixture-user', password: 'fixture-password' },
			{ username: '123e4567-e89b-12d3-a456-426614174000', password: '' }
		])
			assert.equal((await handler.auth(data)).isOk, false);
		assert.deepEqual(calls, ['construct'], 'blocked GUI actions do not call the Crunchy provider');

		pending = false;
		assert.equal((await handler.search({})).isOk, true);
		assert.equal((await handler.auth({ username: 'fixture-user', password: 'fixture-password' })).isOk, true);
		assert.deepEqual(calls, ['construct', 'refresh:true', 'search', 'auth']);
	});
	await test('pending Crunchy GUI queue keeps items intact and resumes without interrupting admitted work', async () => {
		let pending = true;
		const state = {
			services: {
				crunchy: {
					queue: [
						{ id: 'first', e: '1', dubLang: ['eng'], q: 0, dlsubs: ['none'] },
						{ id: 'second', e: '2', dubLang: ['eng'], q: 0, dlsubs: ['none'] }
					]
				}
			}
		};
		const started = [];
		let completeFirstRefresh;
		let firstRefreshStarted;
		const firstRefresh = new Promise((resolve) => {
			completeFirstRefresh = resolve;
		});
		const refreshStarted = new Promise((resolve) => {
			firstRefreshStarted = resolve;
		});
		let refreshCount = 0;
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
			}
			async refreshToken() {
				refreshCount++;
				if (refreshCount === 1) {
					firstRefreshStarted();
					return firstRefresh;
				}
				return true;
			}
			async downloadFromSeriesID(id) {
				started.push(id);
				return { isOk: true, value: [] };
			}
		}
		const { default: Base } = compile(path.join(root, 'gui/server/services/base.ts'), (id) => {
			if (id === 'open') return { default: () => {}, __esModule: true };
			if (id === '..') return { cfg: { dir: {} } };
			if (id === 'path') return require(id);
			if (id === '../../../modules/log') return { console: fakeConsole };
			if (id === '../../../modules/module.cfg-loader') return { getState: () => state, setState: (next) => Object.assign(state, next) };
			if (id === '../../../package.json') return { version: 'test' };
			throw new Error(`Unexpected Base import ${id}`);
		});
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === './base') return { default: Base, __esModule: true };
			if (id === '../../../modules/module.cfg-loader')
				return { getState: () => state, setState: (next) => Object.assign(state, next), isCRDeviceSignInPending: () => pending };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US' }) };
			if (id === '../../../modules/module.args') return { getDefault: () => undefined };
			if (id === '../../../modules/module.langsData') return { languages: [], subtitleLanguagesFilter: [] };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const handler = new Handler({ sendMessage: () => {} });
		handler.name = 'crunchy';
		handler.initState();
		handler.setDownloadQueue(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(
			(await handler.getQueue()).map(({ id }) => id),
			['first', 'second'],
			'pending sign-in leaves the complete queue available'
		);
		assert.deepEqual(started, []);

		pending = false;
		handler.setDownloadQueue(true);
		await refreshStarted;
		assert.deepEqual(started, []);
		assert.deepEqual(
			(await handler.getQueue()).map(({ id }) => id),
			['second']
		);
		pending = true;
		completeFirstRefresh(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(started, ['first'], 'work admitted before sign-in continues');
		assert.deepEqual(
			(await handler.getQueue()).map(({ id }) => id),
			['second']
		);
		assert.equal(await handler.getDownloadQueue(), false);

		pending = false;
		handler.setDownloadQueue(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(started, ['first', 'second']);
		assert.deepEqual(await handler.getQueue(), []);
	});
	await test('queue restores an admitted item when its initial refresh is blocked by sign-in', async () => {
		let pending = false;
		let refuseNextRefresh = true;
		const state = {
			services: {
				crunchy: {
					queue: [
						{ id: 'first', e: '1', dubLang: ['eng'], q: 0, dlsubs: ['none'] },
						{ id: 'second', e: '2', dubLang: ['eng'], q: 0, dlsubs: ['none'] }
					]
				}
			}
		};
		const selected = [];
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
			}
			async refreshToken(ifNeeded, _silent, onSignInPending) {
				if (ifNeeded && refuseNextRefresh) {
					refuseNextRefresh = false;
					pending = true;
					onSignInPending?.();
					return false;
				}
				return true;
			}
			async downloadFromSeriesID(id) {
				selected.push(id);
				return { isOk: true, value: [] };
			}
		}
		const { default: Base } = compile(path.join(root, 'gui/server/services/base.ts'), (id) => {
			if (id === 'open') return { default: () => {}, __esModule: true };
			if (id === '..') return { cfg: { dir: {} } };
			if (id === 'path') return require(id);
			if (id === '../../../modules/log') return { console: fakeConsole };
			if (id === '../../../modules/module.cfg-loader') return { getState: () => state, setState: (next) => Object.assign(state, next) };
			if (id === '../../../package.json') return { version: 'test' };
			throw new Error(`Unexpected Base import ${id}`);
		});
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === './base') return { default: Base, __esModule: true };
			if (id === '../../../modules/module.cfg-loader')
				return { getState: () => state, setState: (next) => Object.assign(state, next), isCRDeviceSignInPending: () => pending };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US' }) };
			if (id === '../../../modules/module.args') return { getDefault: () => undefined };
			if (id === '../../../modules/module.langsData') return { languages: [], subtitleLanguagesFilter: [] };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const handler = new Handler({ sendMessage: () => {} });
		handler.initState();
		handler.setDownloadQueue(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(await handler.getQueue(), [
			{ id: 'first', e: '1', dubLang: ['eng'], q: 0, dlsubs: ['none'] },
			{ id: 'second', e: '2', dubLang: ['eng'], q: 0, dlsubs: ['none'] }
		]);
		assert.deepEqual(selected, [], 'a sign-in refusal happens before series or episode requests');
		assert.equal(await handler.getDownloadQueue(), false, 'the queue pauses instead of dropping the admitted item');

		pending = false;
		handler.setDownloadQueue(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(selected, ['first', 'second']);
		assert.deepEqual(await handler.getQueue(), []);
	});
	await test('coalesced refresh subscribers both receive the sign-in-pending result', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLock = cfg.withCRTokenRefreshLock;
		let releasePendingLock;
		let notifyLockStarted;
		const lockStarted = new Promise((resolve) => {
			notifyLockStarted = resolve;
		});
		try {
			cfg.withCRTokenRefreshLock = (_slot, _refresh, onSignInPending) => {
				notifyLockStarted();
				return new Promise((resolve) => {
					releasePendingLock = () => {
						onSignInPending?.();
						resolve(undefined);
					};
				});
			};
			const { service } = makeService({});
			service.token = {
				auth_type: 'device',
				account_id: 'fixture-account',
				device_id: 'fixture-device',
				refresh_token: 'fixture-refresh',
				expires: 0
			};
			let firstNotices = 0;
			let secondNotices = 0;
			const first = service.refreshToken(true, false, () => firstNotices++);
			await lockStarted;
			const second = service.refreshToken(true, false, () => secondNotices++);
			releasePendingLock();
			assert.deepEqual(await Promise.all([first, second]), [false, false]);
			assert.equal(firstNotices, 1);
			assert.equal(secondNotices, 1);
		} finally {
			cfg.withCRTokenRefreshLock = originalLock;
		}
	});

	await test('device initiation times out without automatically requesting another code', async () => {
		let timer,
			requests = 0;
		const helper = compile(path.join(root, 'modules/module.crunchy-device-auth.ts'), requireDeviceDeps, {
			setTimeout: (fn, ms) => {
				assert.equal(ms, 30000);
				timer = fn;
				return 1;
			},
			clearTimeout: () => {}
		});
		const messages = [];
		const result = await helper.requestDeviceToken({
			authUrl: 'https://example.invalid/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: new AbortController().signal,
			debug: false,
			log: (s) => messages.push(s),
			request: async (url, options) => {
				requests++;
				return new Promise((resolve) => {
					options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
					timer();
				});
			}
		});
		assert.equal(result, undefined);
		assert.equal(requests, 1);
		assert(messages.some((line) => line.includes('timed out')));
	});

	await test('native refresh retains an omitted refresh token and rejects malformed explicit values', async () => {
		for (const [refresh, expected] of [
			[undefined, true],
			['', false],
			[null, false],
			[42, false]
		]) {
			const { service } = makeService({});
			const old = { auth_type: 'device', device_id: 'uuid', device_name: 'ANDROIDTV 3.76.0', device_type: 'ANDROIDTV', refresh_token: 'old', expires: 0 };
			service.token = old;
			const body = { access_token: 'new', expires_in: 3600 };
			if (refresh !== undefined) body.refresh_token = refresh;
			service.req.getData = async (url) => (url === 'profile' ? successfulResponses.profile : { ok: true, res: { headers: { get: () => null }, json: async () => body } });
			service.getCMStoken = async () => true;
			let saved;
			stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = (token) => {
				saved = { ...token };
				return true;
			};
			assert.equal(await service.refreshToken(), expected);
			if (expected) {
				assert.equal(saved.refresh_token, 'old');
				assert.equal(saved.device_id, 'uuid');
				assert.equal(saved.device_name, 'ANDROIDTV 3.76.0');
			} else assert.equal(service.token, old);
		}
	});
	await test('candidate profile and CMS requests receive cancellation and restore prior state', async () => {
		const original = deviceHelper.requestDeviceToken;
		deviceHelper.requestDeviceToken = async () => ({ access_token: 'new', refresh_token: 'r', expires_in: 3600 });
		try {
			for (const cancelledAt of ['profile', 'cms']) {
				const { service } = makeService({});
				const controller = new AbortController();
				const old = { access_token: 'old' },
					oldCMS = { bucket: '/old' };
				service.token = old;
				service.signedCms = oldCMS;
				service.req.getData = async (url, options) => {
					assert(options.signal);
					if (url === cancelledAt)
						return new Promise((resolve) => {
							options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
							controller.abort();
						});
					return jsonResponse({ username: 'name', email: 'test@example.invalid' });
				};
				assert.equal(await service.loginWithDevice(controller.signal), false);
				assert.equal(service.token, old);
				assert.equal(service.signedCms, oldCMS);
			}
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});
	await test('atomic token replacement preserves existing file after rename failure and owns cleanup', () => {
		const isolated = path.join(work, 'isolated-config');
		fs.mkdirSync(path.join(isolated, 'config'), { recursive: true });
		const target = path.join(isolated, 'config', 'cr_token.yml');
		const original = 'access_token: original\n';
		fs.writeFileSync(target, original);
		let failRename = true,
			collide = false,
			collisionPath;
		const fileApi = {
			...fs,
			openSync: (name, ...args) => {
				if (collide && name.startsWith(`${target}.`) && name.endsWith('.tmp') && args[0] === 'wx') {
					collisionPath = name;
					fs.writeFileSync(name, 'other owner');
				}
				return fs.openSync(name, ...args);
			},
			renameSync: (source, destination) => {
				if (failRename && destination === target) throw new Error('injected rename failure');
				return fs.renameSync(source, destination);
			}
		};
		const integratedStore = compile(path.join(root, 'modules/module.crunchy-session-store.ts'), (id) => (id === 'node:fs' ? fileApi : require(id)));
		const cfg = compile(
			path.join(root, 'modules/module.cfg-loader.ts'),
			(id) => {
				if (id === './module.working-dir') return { applicationDir: isolated, workingDir: isolated, cfgDir: path.join(isolated, 'config'), ensureDataRoot() {} };
				if (id === 'fs') return fileApi;
				if (id === './module.crunchy-session-store') return integratedStore;
				if (id === './log') return { console: fakeConsole };
				if (id === './module.log-mask') return { registerLogCredentials() {} };
				return require(id);
			},
			{ __dirname: root, process: { ...process, pid: process.pid, env: { contentDirectory: isolated } } }
		);
		assert.equal(cfg.saveCRTokenAtomic({ access_token: 'new' }), false);
		assert.equal(fs.readFileSync(target, 'utf8'), original);
		same(fixtureEntries(path.dirname(target)), ['cr_token.yml']);
		collide = true;
		assert.equal(cfg.saveCRTokenAtomic({ access_token: 'new' }), false);
		assert.equal(fs.readFileSync(collisionPath, 'utf8'), 'other owner');
		fs.unlinkSync(collisionPath);
		collide = false;
		failRename = false;
		assert.equal(cfg.saveCRTokenAtomic({ access_token: 'new' }), true);
		assert.equal(cfg.loadCRToken().access_token, 'new');
		same(fixtureEntries(path.dirname(target)), ['cr_token.yml']);
	});
	await test('legacy token migration keeps separate TV, phone and web blocks during refresh', async () => {
		const target = path.join(work, 'multi-session', 'cr_token.yml');
		fs.mkdirSync(path.dirname(target));
		fs.writeFileSync(target, 'auth_type: device\nrefresh_token: old-tv\n', { mode: 0o600 });
		assert.equal(sessionStore.loadCrunchySessions(target).active, 'androidtv');
		assert(sessionStore.saveCrunchySession(target, { auth_type: 'android', refresh_token: 'old-phone' }));
		assert(sessionStore.saveCrunchySession(target, { auth_type: 'web', refresh_token: 'old-web' }));
		let finish;
		const held = sessionStore.withCrunchyRefreshLock(
			target,
			'android',
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		assert.equal(
			await sessionStore.withCrunchyRefreshLock(target, 'android', () => {
				throw new Error('concurrent refresh');
			}),
			undefined
		);
		finish();
		await held;
		assert.equal(sessionStore.saveCrunchySession(target, { auth_type: 'android', refresh_token: 'stale' }, { activate: false, expectedRefresh: 'stale-phone' }), false);
		assert(sessionStore.saveCrunchySession(target, { auth_type: 'android', refresh_token: 'new-phone' }, { activate: false, expectedRefresh: 'old-phone' }));
		const savedText = fs.readFileSync(target, 'utf8');
		assert.match(savedText, /^# This file is automatically generated/);
		for (const slot of ['androidtv', 'android', 'web']) assert(savedText.includes(`### ${slot} ###`));
		const updated = sessionStore.loadCrunchySessions(target);
		assert.equal(updated.active, 'web');
		assert.equal(updated.sessions.androidtv.refresh_token, 'old-tv');
		assert.equal(updated.sessions.android.refresh_token, 'new-phone');
		assert.equal(updated.sessions.web.refresh_token, 'old-web');
		const staleWeb = updated.sessions.web;
		assert(sessionStore.saveCrunchySession(target, { ...staleWeb, device_id: 'new-web-device', access_token: 'new-web-access' }));
		assert.equal(sessionStore.saveCrunchySession(target, { ...staleWeb, access_token: 'stale-refresh-result' }, { expectedSession: staleWeb }), false);
		assert.equal(sessionStore.loadCrunchySessions(target).sessions.web.access_token, 'new-web-access');
		if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o600);
		for (const invalid of ['version: 999\nsessions: {}\n', 'private: [']) {
			fs.writeFileSync(target, invalid);
			assert.equal(sessionStore.saveCrunchySession(target, { auth_type: 'device', refresh_token: 'refused' }), false);
			assert.equal(fs.readFileSync(target, 'utf8'), invalid);
		}
	});
	await test('a dead refresh-lock owner can be recovered and a live one is respected', async () => {
		const target = path.join(work, 'refresh-lock.yml');
		const lock = target + '.androidtv.lock';
		const child = spawn(
			process.execPath,
			[
				'-e',
				"const fs = require('node:fs'); const { randomUUID } = require('node:crypto'); const lock = process.argv[1]; fs.mkdirSync(lock); fs.writeFileSync(lock + '/' + process.pid + '-' + randomUUID(), ''); process.send('locked'); setInterval(() => {}, 1000);",
				lock
			],
			{ stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }
		);
		const exited = once(child, 'exit');
		try {
			const [message] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
			assert.equal(message, 'locked');
			assert.equal(await sessionStore.withCrunchyRefreshLock(target, 'androidtv', () => assert.fail('active lock was taken')), undefined);
			assert.equal(await sessionStore.withCrunchyRefreshLock(target, 'web', async () => 'web available'), 'web available');
		} finally {
			child.kill('SIGKILL');
			await exited;
		}
		assert.equal(await sessionStore.withCrunchyRefreshLock(target, 'androidtv', async () => 'recovered'), 'recovered');
		assert.equal(fs.existsSync(lock), false);
	});
	await test('a rotated credential waits for the shared write lock and preserves other slots', async () => {
		const target = path.join(work, 'contended-session.yml');
		const options = { auth_type: 'web', refresh_token: 'old-web', account_id: 'fixture-web' };
		const rotated = { ...options, refresh_token: 'rotated-web' };
		const phone = { auth_type: 'android', refresh_token: 'updated-phone', account_id: 'fixture-phone' };
		assert.equal(sessionStore.saveCrunchySession(target, options), true);
		fs.writeFileSync(target + '.lock', '');
		const pending = sessionStore.saveRefreshedCrunchySession(target, rotated, options);
		fs.unlinkSync(target + '.lock');
		assert.equal(sessionStore.saveCrunchySession(target, phone), true);
		assert.equal(await pending, true);
		const saved = sessionStore.loadCrunchySessions(target);
		assert.equal(saved.active, 'android');
		same(saved.sessions, { web: rotated, android: phone });
		assert.equal(await sessionStore.saveRefreshedCrunchySession(target, { ...rotated, account_id: 'another-account' }, rotated), false);
		assert.equal(sessionStore.saveCrunchySession(target, { ...rotated, account_id: 'another-account' }), true);
	});
	await test('flat tagged web and phone records migrate by auth_type while unknown or absent markers stay legacy', () => {
		const cases = [
			['web', 'web', 'web'],
			['phone', 'android', 'android'],
			['unknown', 'future-login', 'legacy'],
			['unmarked', undefined, 'legacy']
		];
		for (const [name, marker, expectedSlot] of cases) {
			const target = path.join(work, `flat-${name}`, 'cr_token.yml');
			fs.mkdirSync(path.dirname(target));
			const original = `${marker === undefined ? '' : `auth_type: ${marker}\n`}access_token: fixture-${name}\nrefresh_token: refresh-${name}\n`;
			fs.writeFileSync(target, original);
			const loaded = sessionStore.loadCrunchySessions(target);
			assert.equal(loaded.active, expectedSlot, name);
			assert.equal(loaded.sessions[expectedSlot].access_token, `fixture-${name}`);
			assert.equal(fs.readFileSync(target, 'utf8'), original, 'reading a legacy file must not rewrite it');
		}
	});
	await test('Android callback requires correct HTTPS origin, path, state and a single code', () => {
		const url = new URL('https://sso.crunchyroll.com/android/oauth-callback?code=fake%2Bcode&state=fixture');
		assert.equal(phoneAuth.parsePhoneCallback(url.href, 'fixture'), 'fake+code');
		const reordered = new URL(url.href);
		reordered.search = `extra=ignored&state=${encodeURIComponent('fixture')}&code=fake%2Bcode`;
		assert.equal(phoneAuth.parsePhoneCallback(reordered.href, 'fixture'), 'fake+code');
		for (const invalid of [
			url.href.replace('https:', 'http:'),
			url.href.replace('sso.crunchyroll.com', 'wrong.invalid'),
			url.href.replace('/android/oauth-callback', '/android/other'),
			url.href + '&code=duplicate',
			url.href + '&state=fixture',
			url.href + '&error=access_denied',
			url.href + '#',
			url.href.replace('https://sso.crunchyroll.com', 'https://user@sso.crunchyroll.com')
		])
			assert.equal(phoneAuth.parsePhoneCallback(invalid, 'fixture'), undefined);
		assert.equal(phoneAuth.parsePhoneCallback(url.href, 'different state'), undefined);
	});
	const issuedBrowserId = 'af234567-e89b-42d3-a456-42661417b000';
	function makePhoneFlow(
		callbackHost = 'sso.crunchyroll.com',
		code = 'fixture-hidden-code',
		phoneSettings = { phone_client_id: 'fixture-id', phone_client_secret: 'fixture-secret' }
	) {
		let outputText = '';
		let launched;
		let preparations = 0;
		let result = 'valid';
		const profiles = [];
		const traceFile = path.join(work, 'phone-window-requests.ndjson');
		const fixtureExecutable = path.join(work, 'electron');
		const fixtureHelper = path.join(work, 'crunchyroll-phone-signin.cjs');
		const fixtureProcess = Object.assign(new EventEmitter(), {
			platform: 'darwin',
			arch: 'x64',
			env: { ANIDL_CRUNCHY_PHONE_TRACE: traceFile, ELECTRON_RUN_AS_NODE: '1' },
			stdout: {
				write(line) {
					outputText += line;
				}
			}
		});
		const flow = compile(
			path.join(root, 'modules/module.crunchy-phone-auth.ts'),
			(id) => {
				if (id === './module.web-profile') return compile(path.join(root, 'modules/module.web-profile.ts'), require, { process: fixtureProcess });
				if (id === './module.api-urls') return { domain: { cr_www: 'https://www.crunchyroll.com' }, api: phoneSettings };
				if (id === './module.crunchy-device-auth') return deviceHelper;
				if (id === './module.crunchy-phone-runtime')
					return {
						resolvePhoneRuntime: async () => {
							preparations++;
							return fixtureExecutable;
						},
						phoneWindowEnvironment: () => ({ ...fixtureProcess.env }),
						phoneWindowPath: () => fixtureHelper
					};
				if (id === 'open' || id === 'node:readline') assert.fail('Phone sign-in must use the sign-in window.');
				if (id === 'node:child_process')
					return {
						execFile(executable, args, options, complete) {
							assert.equal(executable, fixtureExecutable);
							const web = args[2] === '--web-sign-in';
							assert.equal(args.length, web ? 3 : 2);
							assert.equal(args[0], fixtureHelper);
							assert(fs.statSync(args[1]).isDirectory());
							profiles.push(args[1]);
							assert.equal(options.timeout, 600_000);
							assert.equal(options.maxBuffer, 8230);
							assert.equal(options.windowsHide, false, 'the Electron sign-in window must be visible on Windows');
							assert.equal(options.env.ELECTRON_NO_ATTACH_CONSOLE, '1');
							assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
							return {
								stdin: {
									on() {},
									end(line) {
										if (result === 'rate-limited') return complete({ code: 5 }, '15\n\n');
										const [url, userAgent] = line.trim().split('\n');
										launched = new URL(url);
										assert.equal(userAgent, phoneAuth.webAuthProfile('firefox', 'darwin', 'x64').userAgent);
										if (web) {
											const exit = { cancelled: 2, 'missing-device': 4 }[result];
											const cookie = result === 'invalid-cookie' ? 'not-a-cookie' : fakeToken;
											return complete(exit ? { code: exit } : null, `${cookie}\n${issuedBrowserId}\n`);
										}
										const callback = new URL(launched.searchParams.get('redirect_uri'));
										callback.hostname = callbackHost;
										callback.searchParams.set('code', code);
										callback.searchParams.set('state', result === 'wrong-state' ? 'unmatched' : launched.searchParams.get('state'));
										const exitStatus = { cancelled: 2, failed: 3, 'missing-device': 4 }[result];
										const deviceId = result === 'invalid-device' ? 'fixture-invalid-device' : issuedBrowserId;
										complete(exitStatus ? { code: exitStatus } : null, callback.href + '\n' + deviceId + '\n');
									}
								}
							};
						}
					};
				return require(id);
			},
			{ process: fixtureProcess, Buffer }
		);
		return {
			flow,
			profiles,
			traceFile,
			fixtureProcess,
			set result(value) {
				result = value;
			},
			get outputText() {
				return outputText;
			},
			get launched() {
				return launched;
			},
			get preparations() {
				return preparations;
			}
		};
	}
	await test('web window passes only a private, validated cookie pair from the official login route', async () => {
		const fixture = makePhoneFlow();
		same(await fixture.flow.readCrunchyWebCookies(phoneAuth.webAuthProfile('firefox', 'darwin')), { refreshToken: fakeToken, deviceId: issuedBrowserId });
		assert.equal(fixture.launched.href, 'https://sso.crunchyroll.com/login');
		fixture.result = 'cancelled';
		assert.equal(await fixture.flow.readCrunchyWebCookies(phoneAuth.webAuthProfile('firefox', 'darwin')), undefined);
		fixture.result = 'rate-limited';
		await assert.rejects(fixture.flow.readCrunchyWebCookies(phoneAuth.webAuthProfile('firefox', 'darwin')), {
			message: 'Crunchyroll sign-in rate limited (HTTP 429). Retry-After: 15s.'
		});
		for (const mode of ['missing-device', 'invalid-cookie']) {
			fixture.result = mode;
			await assert.rejects(fixture.flow.readCrunchyWebCookies(phoneAuth.webAuthProfile('firefox', 'darwin')), { message: fixture.flow.WEB_COOKIES_MISSING });
		}
		assert(fixture.profiles.every((profile) => !fs.existsSync(profile)));
		assert(!fixture.outputText.includes(fakeToken));
	});
	await test('Android phone auth reports invalid client configuration and provider rejection without exposing credentials', async () => {
		const settingsNotice =
			'This build has missing or invalid Android phone sign-in settings (phone_client_id and phone_client_secret). An AniDL maintainer needs to update them.';
		const rejectedNotice =
			'Crunchyroll rejected this build’s Android phone sign-in settings (phone_client_id and phone_client_secret). An AniDL maintainer needs to update them.';
		const malformed = makePhoneFlow('sso.crunchyroll.com', 'fixture-hidden-code', { phone_client_id: 'bad id', phone_client_secret: 'fixture-secret' });
		await assert.rejects(
			malformed.flow.loginWithPhone(async () => assert.fail('malformed settings must not request a token'), true),
			(error) => error.message === settingsNotice
		);
		const session = {
			refresh_token: 'fixture-refresh',
			account_id: 'fixture-account',
			device_id: 'fixture-device',
			device_name: 'Fixture Phone',
			device_type: 'Android Phone'
		};
		for (const status of [400, 401]) {
			const fixture = makePhoneFlow();
			let rejected = false;
			await assert.rejects(
				fixture.flow.refreshPhoneToken(
					async () => ({ ok: false, res: Response.json({ error: 'invalid_client' }, { status }) }),
					session,
					() => (rejected = true)
				),
				(error) => error.message === rejectedNotice
			);
			assert.equal(rejected, false);
		}
		const other = makePhoneFlow();
		let rejected = false;
		assert.equal(
			await other.flow.refreshPhoneToken(
				async () => ({ ok: false, res: new Response('<html>challenge</html>', { status: 401 }) }),
				session,
				() => (rejected = true)
			),
			undefined
		);
		assert.equal(rejected, false);
		const invalidGrant = makePhoneFlow();
		assert.equal(
			await invalidGrant.flow.refreshPhoneToken(
				async () => ({ ok: false, res: Response.json({ error: 'invalid_grant' }, { status: 400 }) }),
				session,
				() => (rejected = true)
			),
			undefined
		);
		assert.equal(rejected, true);
		const success = makePhoneFlow();
		const refreshed = await success.flow.refreshPhoneToken(async (_url, options) => {
			assert.equal(options.body.get('refresh_token'), 'fixture-refresh');
			return { ok: true, res: Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-new-refresh', expires_in: 60, account_id: 'fixture-account' }) };
		}, session);
		assert.equal(refreshed.refresh_token, 'fixture-new-refresh');
		assert.equal(refreshed.auth_type, 'android');
	});
	await test('Android phone sign-in uses the verified device ID and exchanges the callback once', async () => {
		let exchanges = 0;
		const fixture = makePhoneFlow();
		const exchange = async (url, options) => {
			exchanges++;
			assert.equal(url, 'https://www.crunchyroll.com/auth/v1/token');
			assert.equal(fixture.launched.origin, 'https://sso.crunchyroll.com');
			assert.equal(fixture.launched.pathname, '/en/authorize');
			assert.equal(fixture.launched.searchParams.get('client_id'), 'fixture-id');
			assert.equal(fixture.launched.searchParams.has('device_id'), false);
			assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('fixture-id:fixture-secret').toString('base64'));
			assert.equal(options.headers['User-Agent'], 'Crunchyroll/3.130.2 Android/16 okhttp/5.3.2');
			assert.equal(options.redirect, 'manual');
			assert.equal(options.quietDebug, true);
			assert.equal(options.body.get('grant_type'), 'authorization_code');
			assert.equal(options.body.get('code'), 'fixture-hidden-code');
			assert.equal(options.body.get('code_verifier'), fixture.launched.searchParams.get('code_challenge'));
			assert.equal(options.body.get('device_id'), issuedBrowserId);
			assert.equal(options.body.get('device_name'), 'Pixel 7 (Android 16)');
			assert.equal(options.body.get('device_type'), 'Android Phone');
			return { ok: true, res: Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 60, account_id: 'fixture-account' }) };
		};
		const token = await fixture.flow.loginWithPhone(exchange);
		assert.equal(token.auth_type, 'android');
		assert.equal(token.device_id, issuedBrowserId);
		assert.equal(token.device_name, 'Pixel 7 (Android 16)');
		fixture.result = 'cancelled';
		assert.equal(await fixture.flow.loginWithPhone(exchange), undefined);
		for (const [result, notice] of [
			['failed', phoneAuth.PHONE_WEBVIEW_FAILED],
			['wrong-state', phoneAuth.PHONE_WEBVIEW_FAILED],
			['rate-limited', 'Crunchyroll sign-in rate limited (HTTP 429). Retry-After: 15s.'],
			['missing-device', phoneAuth.PHONE_BROWSER_DEVICE_MISSING],
			['invalid-device', phoneAuth.PHONE_BROWSER_DEVICE_MISSING]
		]) {
			fixture.result = result;
			await assert.rejects(() => fixture.flow.loginWithPhone(exchange), { message: notice });
		}
		assert.equal(exchanges, 1);
		assert(fixture.profiles.every((profile) => !fs.existsSync(profile)));
		assert.equal(fixture.fixtureProcess.listenerCount('SIGINT'), 0);
		assert.equal(fixture.fixtureProcess.listenerCount('SIGTERM'), 0);
		const trace = fs.readFileSync(fixture.traceFile, 'utf8');
		assert(trace.includes('cli.browser-device-selected'));
		assert(trace.includes('"event":"cli.token-result","status":200'));
		assert(!trace.includes(issuedBrowserId));
		assert(!/fixture-|code_challenge/.test(trace));
		assert(!/fixture-|code_challenge|https:\/\/|Paste/.test(fixture.outputText));
	});
	await test('Android window falls back from a corrupt bundled archive and extracts only verified bytes', async () => {
		const home = fs.mkdtempSync(path.join(work, 'phone-runtime-'));
		const packagedExecutable = path.join(home, 'portable', 'aniDL');
		const helper = path.join(path.dirname(packagedExecutable), 'crunchyroll-phone-signin.cjs');
		const processFixture = { env: {}, platform: 'darwin', arch: 'x64', pkg: {}, execPath: packagedExecutable, stdout: { write() {} } };
		const releases = require('../modules/crunchyroll-signin-runtimes.json');
		const key = `${releases.macOS.version}-darwin-x64`;
		const verified = 'verified-archive-fixture';
		const digest = createHash('sha256').update(verified).digest('hex');
		let downloadBody = 'corrupt-download-fixture';
		let downloads = 0;
		let extractions = 0;
		const runtime = compile(
			path.join(root, 'modules/module.crunchy-phone-runtime.ts'),
			(id) => {
				if (id === './module.crunchy-session-store') return sessionStore;
				if (id === 'node:os') return { homedir: () => home, release: () => '20.6.0' };
				if (id === './crunchyroll-signin-runtimes.json') return { ...releases, sha256: { ...releases.sha256, [key]: digest } };
				if (id === 'node:child_process')
					return {
						execFile: (_executable, args, _options, callback) => {
							assert.equal(fs.readFileSync(args[2], 'utf8'), verified);
							extractions++;
							const electron = path.join(args[3], 'Electron.app', 'Contents', 'MacOS', 'Electron');
							fs.mkdirSync(path.dirname(electron), { recursive: true });
							fs.writeFileSync(electron, 'fixture executable', { mode: 0o700 });
							callback(null);
						}
					};
				return require(id);
			},
			{
				__dirname: path.join(home, 'source', 'modules'),
				__filename: path.join(home, 'source', 'modules', 'module.crunchy-phone-runtime.ts'),
				process: processFixture,
				fetch: async (url) => {
					downloads++;
					assert.match(url, /\/v37\.10\.3\/electron-v37\.10\.3-darwin-x64\.zip$/);
					return new Response(downloadBody);
				}
			}
		);
		assert.equal(runtime.phoneWindowPath(), helper);
		await assert.rejects(() => runtime.resolvePhoneRuntime(), /sign-in helper is missing/);
		assert.equal(downloads, 0);
		fs.mkdirSync(path.dirname(helper));
		fs.writeFileSync(helper, 'fixture', { mode: 0o700 });
		processFixture.env.ANIDL_CRUNCHY_PHONE_WEBVIEW = helper;
		await assert.rejects(() => runtime.resolvePhoneRuntime(), { name: runtime.PHONE_RUNTIME_ERROR });
		assert.equal(downloads, 1);
		assert.equal(extractions, 0);
		assert(!fs.existsSync(path.join(home, 'Library', 'Caches', 'AniDL', 'phone-signin')));
		assert.deepEqual(fixtureEntries(path.dirname(helper)), ['crunchyroll-phone-signin.cjs']);
		const bundled = path.join(path.dirname(helper), `electron-v${key}.zip`);
		fs.mkdirSync(path.dirname(bundled), { recursive: true });
		fs.writeFileSync(bundled, 'corrupt bundled fixture');
		downloadBody = verified;
		const resolved = await runtime.resolvePhoneRuntime();
		assert.equal(await runtime.resolvePhoneRuntime(), resolved);
		assert.equal(downloads, 2);
		assert.equal(extractions, 1);
		assert.equal(fs.readFileSync(bundled, 'utf8'), verified, 'the verified fallback archive is restored at the package root');
		const installed = path.join(path.dirname(helper), 'electron-runtime');
		const executable = path.join(installed, 'Electron.app', 'Contents', 'MacOS', 'Electron');
		assert.equal(resolved, executable);
		assert.equal(fs.readFileSync(path.join(installed, '.anidl-runtime'), 'utf8'), digest);
		fs.unlinkSync(bundled);
		assert.equal(await runtime.resolvePhoneRuntime(), resolved, 'an installed runtime is reused after its archive is removed');
		assert.equal(downloads, 2);
		assert.equal(extractions, 1);
	});
	await test('bundled runtime installs beside the package or in lib and reuses its marked executable', async () => {
		const releases = require('../modules/crunchyroll-signin-runtimes.json');
		for (const fixture of [
			{ platform: 'win32', arch: 'x64', executable: 'electron.exe', build: 'package' },
			{ platform: 'darwin', arch: 'arm64', executable: 'Electron.app/Contents/MacOS/Electron', build: 'package' },
			{ platform: 'linux', arch: 'x64', executable: 'electron', build: 'package' },
			{ platform: 'linux', arch: 'x64', executable: 'electron', build: 'source-ts' },
			{ platform: 'linux', arch: 'x64', executable: 'electron', build: 'compiled-js' }
		]) {
			const home = fs.mkdtempSync(path.join(work, 'runtime-layout-'));
			const rootDir = path.join(home, 'checkout');
			const packageDir = fixture.build === 'package' ? path.join(rootDir, 'portable') : undefined;
			const moduleDir = fixture.build === 'compiled-js' ? path.join(rootDir, 'lib', 'modules') : path.join(rootDir, 'modules');
			const helperDir = packageDir ?? (fixture.build === 'compiled-js' ? path.join(rootDir, 'lib') : rootDir);
			const runtimeRoot = packageDir ?? path.join(rootDir, 'lib');
			fs.mkdirSync(helperDir, { recursive: true });
			fs.writeFileSync(path.join(helperDir, 'crunchyroll-phone-signin.cjs'), 'fixture helper', { mode: 0o700 });
			const version = fixture.platform === 'darwin' ? releases.macOS.version : releases.defaultVersion;
			const key = `${version}-${fixture.platform}-${fixture.arch}`;
			const archiveBytes = `fixture archive ${fixture.build} ${fixture.platform}`;
			const digest = createHash('sha256').update(archiveBytes).digest('hex');
			const archive = path.join(runtimeRoot, `electron-v${key}.zip`);
			fs.mkdirSync(path.dirname(archive), { recursive: true });
			fs.writeFileSync(archive, archiveBytes);
			let oldHomeRuntime;
			if (fixture.platform === 'win32') {
				oldHomeRuntime = path.join(home, 'old-user-home', 'AppData', 'Local', 'AniDL', 'phone-signin', `electron-v${key}`, 'electron.exe');
				fs.mkdirSync(path.dirname(oldHomeRuntime), { recursive: true });
				fs.writeFileSync(oldHomeRuntime, 'old home executable', { mode: 0o700 });
			}
			let extractions = 0;
			let downloads = 0;
			const processFixture = {
				env: { DISPLAY: ':fixture', SystemRoot: 'C:\\Windows' },
				platform: fixture.platform,
				arch: fixture.arch,
				execPath: path.join(helperDir, fixture.platform === 'win32' ? 'aniDL.exe' : 'aniDL'),
				stdout: { write() {} },
				...(fixture.build === 'package' ? { pkg: {} } : {})
			};
			const runtime = compile(
				path.join(root, 'modules/module.crunchy-phone-runtime.ts'),
				(id) => {
					if (id === './module.crunchy-session-store') return sessionStore;
					if (id === './crunchyroll-signin-runtimes.json') return { ...releases, sha256: { ...releases.sha256, [key]: digest } };
					if (id === 'node:os') return { homedir: () => path.join(home, 'old-user-home'), release: () => '20.6.0' };
					if (id === 'node:child_process')
						return {
							execFile: (command, args, options, callback) => {
								if (args[0] === '-v') return callback(null, '', '');
								extractions++;
								const windows = fixture.platform === 'win32';
								if (windows) {
									assert.equal(path.basename(command), 'powershell.exe');
									assert(args.includes('-NonInteractive') && args.includes('-NoProfile'));
									assert(args.at(-1).startsWith('$env:PSModulePath = "$PSHOME\\Modules"; Expand-Archive '));
									assert(!args.includes('-ExecutionPolicy'));
									assert.match(args.at(-1), /Expand-Archive -LiteralPath .\/runtime\.zip -DestinationPath .\/runtime -ErrorAction Stop/);
									assert(fs.existsSync(path.join(options.cwd, 'runtime.zip')));
									assert(!args.join(' ').includes(options.cwd));
								}
								const destination = windows ? path.join(options.cwd, 'runtime') : args.at(-1);
								const executablePath = path.join(destination, fixture.executable);
								fs.mkdirSync(path.dirname(executablePath), { recursive: true });
								fs.writeFileSync(executablePath, `installed ${fixture.platform}`, { mode: 0o700 });
								callback(null, '', '');
							}
						};
					return require(id);
				},
				{
					__dirname: moduleDir,
					__filename: path.join(moduleDir, `module.crunchy-phone-runtime.${fixture.build === 'compiled-js' ? 'js' : 'ts'}`),
					process: processFixture,
					fetch: async () => {
						downloads++;
						return new Response('unexpected download');
					}
				}
			);
			const installed = path.join(runtimeRoot, 'electron-runtime');
			const expected = path.join(installed, fixture.executable);
			const resolved = await runtime.resolvePhoneRuntime();
			assert.equal(resolved, expected, `${fixture.build} ${fixture.platform} uses its flat runtime root`);
			assert.equal(fs.readFileSync(path.join(installed, '.anidl-runtime'), 'utf8'), digest);
			assert.equal(fs.readFileSync(expected, 'utf8'), `installed ${fixture.platform}`);
			assert.equal(downloads, 0, 'the root ZIP is preferred');
			assert.equal(extractions, 1);
			if (oldHomeRuntime) assert.equal(fs.readFileSync(oldHomeRuntime, 'utf8'), 'old home executable', 'the former per-user runtime location is ignored');
			fs.unlinkSync(archive);
			assert.equal(await runtime.resolvePhoneRuntime(), resolved, 'the managed runtime is reused without its ZIP');
			assert.equal(downloads, 0);
			assert.equal(extractions, 1);
		}
	});
	await test('runtime preserves foreign folders, replaces marked runtimes, and explains read-only failures', async () => {
		const releases = require('../modules/crunchyroll-signin-runtimes.json');
		const key = `${releases.defaultVersion}-win32-x64`;
		const digest = createHash('sha256').update('verified current windows archive').digest('hex');
		const previousKey = '44.3.0-win32-x64';
		const previousDigest = createHash('sha256').update('previous verified windows archive').digest('hex');
		const makeRuntime = async ({ name, existing, readOnly = false }) => {
			const home = fs.mkdtempSync(path.join(work, `runtime-${name}-`));
			const rootDir = path.join(home, 'portable');
			fs.mkdirSync(rootDir, { recursive: true });
			fs.writeFileSync(path.join(rootDir, 'crunchyroll-phone-signin.cjs'), 'fixture helper', { mode: 0o700 });
			const archive = path.join(rootDir, `electron-v${key}.zip`);
			fs.writeFileSync(archive, 'verified current windows archive');
			const installed = path.join(rootDir, 'electron-runtime');
			if (existing === 'foreign') {
				fs.mkdirSync(installed);
				fs.writeFileSync(path.join(installed, 'foreign-file.txt'), 'leave intact');
			} else if (existing === 'managed') {
				fs.mkdirSync(installed);
				fs.writeFileSync(path.join(installed, '.anidl-runtime'), previousDigest);
				fs.writeFileSync(path.join(installed, 'electron.exe'), 'old managed executable', { mode: 0o700 });
			}
			const fsPromises = require('node:fs/promises');
			const filePromises = readOnly
				? {
						...fsPromises,
						mkdir: async (directory, ...args) => {
							if (path.resolve(directory) === path.resolve(rootDir)) {
								const error = new Error('read-only test root');
								error.code = 'EROFS';
								throw error;
							}
							return fsPromises.mkdir(directory, ...args);
						}
					}
				: fsPromises;
			let extractions = 0;
			let downloads = 0;
			const runtime = compile(
				path.join(root, 'modules/module.crunchy-phone-runtime.ts'),
				(id) => {
					if (id === './module.crunchy-session-store') return sessionStore;
					if (id === './crunchyroll-signin-runtimes.json') return { ...releases, sha256: { ...releases.sha256, [key]: digest, [previousKey]: previousDigest } };
					if (id === 'node:os') return { homedir: () => home, release: () => '20.6.0' };
					if (id === 'node:fs/promises') return filePromises;
					if (id === 'node:child_process')
						return {
							execFile: (_command, args, _options, callback) => {
								extractions++;
								const destination = path.join(_options.cwd, 'runtime');
								fs.writeFileSync(path.join(destination, 'electron.exe'), 'new windows executable', { mode: 0o700 });
								callback(null, '', '');
							}
						};
					return require(id);
				},
				{
					__dirname: path.join(home, 'source', 'modules'),
					__filename: path.join(home, 'source', 'modules', 'module.crunchy-phone-runtime.ts'),
					process: { env: {}, platform: 'win32', arch: 'x64', pkg: {}, execPath: path.join(rootDir, 'aniDL.exe'), stdout: { write() {} } },
					fetch: async () => {
						downloads++;
						return new Response('unexpected download');
					}
				}
			);
			return { archive, digest, downloads: () => downloads, extractions: () => extractions, installed, runtime };
		};

		const foreign = await makeRuntime({ name: 'foreign', existing: 'foreign' });
		await assert.rejects(() => foreign.runtime.resolvePhoneRuntime(), /Move it outside the AniDL folder, then retry sign-in/);
		assert.equal(fs.readFileSync(path.join(foreign.installed, 'foreign-file.txt'), 'utf8'), 'leave intact');
		assert.equal(foreign.downloads(), 0);
		assert.equal(foreign.extractions(), 0);

		const managed = await makeRuntime({ name: 'managed', existing: 'managed' });
		assert.equal(await managed.runtime.resolvePhoneRuntime(), path.join(managed.installed, 'electron.exe'));
		assert.equal(fs.readFileSync(path.join(managed.installed, '.anidl-runtime'), 'utf8'), managed.digest);
		assert.equal(fs.readFileSync(path.join(managed.installed, 'electron.exe'), 'utf8'), 'new windows executable');
		assert.equal(managed.downloads(), 0);
		assert.equal(managed.extractions(), 1);

		const readOnly = await makeRuntime({ name: 'readonly', readOnly: true });
		await assert.rejects(
			() => readOnly.runtime.resolvePhoneRuntime(),
			(error) => {
				assert.equal(error.name, readOnly.runtime.PHONE_RUNTIME_ERROR);
				assert.match(error.message, /make sure the AniDL folder is writable/);
				return true;
			}
		);
		assert.equal(fs.readFileSync(readOnly.archive, 'utf8'), 'verified current windows archive');
		assert(!fs.existsSync(readOnly.installed));
	});
	await test('CLI packaging stages target Electron ZIPs and revalidates a restored cache', async () => {
		const releases = require('../modules/crunchyroll-signin-runtimes.json');
		const home = fs.mkdtempSync(path.join(work, 'phone-build-'));
		const cache = path.join(home, 'archive-cache');
		const sha256 = Object.fromEntries(Object.keys(releases.sha256).map((key) => [key, createHash('sha256').update(key).digest('hex')]));
		const requested = [];
		let darwin = '20.6.0';
		const runtime = compile(
			path.join(root, 'modules/module.crunchy-phone-runtime.ts'),
			(id) => {
				if (id === './module.crunchy-session-store') return sessionStore;
				if (id === './crunchyroll-signin-runtimes.json') return { ...releases, sha256 };
				if (id === 'node:os') return { homedir: () => home, release: () => darwin };
				return require(id);
			},
			{
				process: { env: { ANIDL_CRUNCHY_ARCHIVE_CACHE: cache }, platform: 'darwin', arch: 'x64', stdout: { write() {} } },
				fetch: async (url) => {
					const key = new URL(url).pathname.split('/').at(-1).slice('electron-v'.length, -'.zip'.length);
					assert(Object.hasOwn(sha256, key));
					requested.push(key);
					return new Response(key);
				}
			}
		);
		const { defaultVersion, macOS } = releases;
		const macIntel = `${macOS.version}-darwin-x64`;
		const macAppleSilicon = `${macOS.version}-darwin-arm64`;
		const verify = async (name, keys, target) => {
			const directory = path.join(home, name);
			await runtime.stagePhoneRuntimeArchive(directory, target);
			if (keys.length === 0) {
				assert(!fs.existsSync(directory));
				return;
			}
			assert.deepEqual(fixtureEntries(directory).sort(), keys.map((key) => `electron-v${key}.zip`).sort());
			for (const key of keys) assert.equal(fs.readFileSync(path.join(directory, `electron-v${key}.zip`), 'utf8'), key);
		};
		await verify('mac-intel-package', [macIntel], 'macos-x64');
		await verify('mac-apple-silicon-package', [macAppleSilicon], 'macos-arm64');
		await verify('windows-package', [`${defaultVersion}-win32-arm64`], 'windows-arm64');
		await verify('linux-package', [`${defaultVersion}-linux-x64`], 'linuxstatic-x64');
		await verify('alpine-package', [], 'alpine-x64');
		await verify('android-package', [], 'linuxstatic-armv7');
		assert.deepEqual(requested, [macIntel, macAppleSilicon, `${defaultVersion}-win32-arm64`, `${defaultVersion}-linux-x64`]);
		requested.length = 0;
		for (const [release, keys] of [
			['19.6.0', []],
			['20.6.0', [macIntel]],
			['21.6.0', [macIntel]],
			['22.0.0', [macIntel]],
			['25.0.0', [macIntel]]
		]) {
			darwin = release;
			await verify(`host-${darwin}`, keys);
		}
		await verify('mac-intel-package', [macIntel], 'macos-x64');
		assert.deepEqual(requested, []);
		fs.writeFileSync(path.join(cache, `electron-v${macIntel}.zip`), 'corrupt restored ZIP');
		await verify('mac-intel-package', [macIntel], 'macos-x64');
		assert.deepEqual(requested, [macIntel]);

		const checkout = path.join(home, 'checkout');
		const lib = path.join(checkout, 'lib');
		const output = [];
		const defaultRuntime = compile(
			path.join(root, 'modules/module.crunchy-phone-runtime.ts'),
			(id) => {
				if (id === './module.crunchy-session-store') return sessionStore;
				if (id === './crunchyroll-signin-runtimes.json') return { ...releases, sha256 };
				if (id === 'node:os') return { homedir: () => path.join(home, 'unused-user-home'), release: () => '20.6.0' };
				return require(id);
			},
			{
				__dirname: path.join(checkout, 'modules'),
				__filename: path.join(checkout, 'modules', 'module.crunchy-phone-runtime.ts'),
				process: { env: {}, platform: 'darwin', arch: 'x64', stdout: { write() {} } },
				fetch: async (url) => {
					const key = new URL(url).pathname.split('/').at(-1).slice('electron-v'.length, -'.zip'.length);
					output.push(key);
					return new Response(key);
				}
			}
		);
		await defaultRuntime.stagePhoneRuntimeArchive(lib, 'macos-x64');
		assert.deepEqual(output, [macIntel]);
		assert.equal(fs.readFileSync(path.join(lib, `electron-v${macIntel}.zip`), 'utf8'), macIntel);
		assert.equal(fs.readFileSync(path.join(checkout, '.tmp', 'electron-archives', `electron-v${macIntel}.zip`), 'utf8'), macIntel);
		assert(!fs.existsSync(path.join(home, 'unused-user-home', 'Library', 'Caches', 'AniDL')));
	});
	await test('Android phone reports the signed-in profile and country and saves only after validation', async () => {
		const login = crunchyPhoneAuth.loginWithPhone;
		const cfg = stubs['./modules/module.cfg-loader'];
		const save = cfg.saveCRTokenAtomic;
		const candidate = { auth_type: 'android', access_token: 'fixture-phone-access', device_user_agent: 'fixture-phone-agent' };
		crunchyPhoneAuth.loginWithPhone = async () => candidate;
		try {
			for (const failure of [undefined, 'profile', 'cms', 'save']) {
				logs.length = 0;
				const successes = { ...successfulResponses };
				if (failure === 'profile' || failure === 'cms') successes[failure] = { ok: false };
				const previous = { auth_type: 'device', access_token: 'fixture-previous' };
				const previousCMS = { previous: true };
				const { service, calls } = makeService(successes, previousCMS);
				service.token = previous;
				const savedBefore = saved.length;
				let saveAttempts = 0;
				cfg.saveCRTokenAtomic = (token) => {
					saveAttempts++;
					assert.deepEqual(
						calls.map(({ url }) => url),
						['profile', 'cms']
					);
					assert.equal(token, candidate);
					if (failure === 'save') return false;
					saved.push(token);
					return true;
				};
				assert.equal(await service.loginWithAndroidPhone(), !failure);
				assert.equal(saveAttempts, Number(!failure || failure === 'save'));
				assert.equal(saved.length, savedBefore + Number(!failure));
				assert.equal(service.token, failure ? previous : candidate);
				if (failure) assert.equal(service.signedCms, previousCMS);
				assert(calls.every(({ options }) => options.quietDebug && options.headers.Authorization === 'Bearer fixture-phone-access'));
				if (!failure) {
					assert(logs.some(([kind, line]) => kind === 'info' && /USER:.*test-user.*test@example.invalid/.test(line)));
					assert(logs.some(([kind, line]) => kind === 'info' && /Your Country:.*US/s.test(line)));
				}
			}
		} finally {
			crunchyPhoneAuth.loginWithPhone = login;
			cfg.saveCRTokenAtomic = save;
		}
	});
	await test('refresh Retry-After survives independently for web, phone, TV and legacy sign-ins', async () => {
		const dir = fs.mkdtempSync(path.join(work, 'refresh-observations-'));
		const observations = stubs['./modules/module.account-rate-limits'];
		const owner = 'synthetic-retry-owner';
		for (const [index, slot] of ['web', 'android', 'androidtv', 'legacy'].entries()) {
			const { service } = makeService({});
			service.cfg.dir = { config: dir };
			const previous = {
				auth_type: slot === 'androidtv' ? 'device' : slot,
				account_id: owner,
				refresh_token: 'fixture-refresh',
				device_id: generatedDeviceId,
				device_name: 'synthetic-device',
				device_type: 'synthetic-type',
				web_auth_profile: phoneAuth.webAuthProfile('chrome', 'darwin')
			};
			const seconds = 60 + index;
			let count = 0;
			service.req.getData = async (_url, options) => {
				count++;
				const res = new Response('', { status: 429, headers: { 'Retry-After': String(seconds) } });
				options.onResponse?.(res);
				return { ok: false, res };
			};
			assert.equal(await service.requestRefreshedSession(previous, {}), undefined);
			assert.equal(count, 1, slot);
			const scope = { provider: 'cr', scope: 'refresh-' + slot };
			const record = observations.readRateLimit(dir, owner, scope);
			assert.equal(record.retryAt - record.observed, seconds * 1000, slot);
			assert.equal(observations.readRateLimit(dir, 'other-account', scope), undefined);
		}
		assert.equal(fixtureEntries(dir).length, 4);
		const refused = () => ({ ok: false, res: new Response('', { status: 429, headers: { 'Retry-After': '85' } }) });
		const { service } = makeService({ profile: refused(), cms: refused() });
		service.cfg.dir = { config: dir };
		service.token = {
			auth_type: 'web',
			account_id: owner,
			access_token: 'synthetic-access',
			expires: Date.now() + 60_000,
			web_auth_profile: phoneAuth.webAuthProfile('firefox', 'darwin')
		};
		assert.equal(await service.getCMStoken(true), false);
		assert.equal(await service.getProfile(true), false);
		assert.equal((await service.savedAuthStatus(service.token)).rateLimited, true);
		for (const scope of ['cms-web', 'profile-web']) {
			const record = observations.readRateLimit(dir, owner, { provider: 'cr', scope });
			assert.equal(record.retryAt - record.observed, 85_000);
			assert.equal(observations.readRateLimit(dir, owner, { provider: 'cr', scope: scope.replace('web', 'androidtv') }), undefined);
		}
	});
	await test('check-auth refreshes saved slots and distinguishes invalid credentials from temporary failures', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const originalSave = cfg.saveCRTokenAtomic;
		cfg.saveCRTokenAtomic = (token) => (saved.push(token), true);
		const current = new Date(Date.now() + 60_000).toISOString();
		const slots = ['androidtv', 'android', 'web'];
		const browser = phoneAuth.webAuthProfile('chrome', 'darwin');
		const agents = { androidtv: 'FixtureTV/2', android: 'FixturePhone/3', web: browser.userAgent };
		const labels = ['Android TV', 'Android phone', 'Browser cookie'];
		const sessions = Object.fromEntries(
			slots.map((slot, index) => [
				slot,
				{
					auth_type: index === 0 ? 'device' : slot,
					account_id: 'fixture-account',
					device_id: slot,
					device_type: slot,
					...(slot === 'web' ? { web_auth_profile: browser } : { device_user_agent: agents[slot] }),
					device_name: slot,
					access_token: 'old-' + slot,
					refresh_token: 'refresh-' + slot,
					expires: index === 0 ? current : 0
				}
			])
		);
		try {
			for (const scenario of ['valid', 'moved', 'no-country', 'country-limited', 'rejected', 'limited', 'http1', 'missing', 'unreadable']) {
				logs.length = 0;
				const savedBefore = saved.length;
				cfg.loadCRSessions = (strict) => {
					assert.equal(strict, true);
					if (scenario === 'unreadable') throw new Error('fixture-private-file-content');
					return { sessions: scenario === 'missing' ? { android: { ...sessions.android, refresh_token: '' } } : sessions };
				};
				const { service } = makeService({});
				service.token = sessions.web;
				service.sleep = async () => {};
				const calls = [];
				service.req.getData = async (url, options) => {
					assert.equal(options.requireHttp2, true);
					assert.equal(options.quietDebug, true);
					assert.equal(options.signal.aborted, false);
					if (url === 'cms') {
						const slot = options.headers.Authorization.replace('Bearer new-', '');
						assert(slots.includes(slot));
						assert.equal(options.headers['User-Agent'], agents[slot]);
						calls.push('cms:' + slot);
						if (scenario === 'no-country') return { ok: false, error: { name: 'TimeoutError' } };
						if (scenario === 'country-limited') return { ok: false, res: new Response(null, { status: 429 }) };
						const country = (scenario === 'moved' ? ['NZ', 'AU', 'GB'] : ['AU', 'NZ', 'US'])[slots.indexOf(slot)];
						return jsonResponse({ cms_web: { bucket: `/${country}/index`, policy: 'p', signature: 's', key_pair_id: 'k' } });
					}
					if (url === 'profile') {
						const slot = options.headers.Authorization.replace('Bearer new-', '');
						assert(slots.includes(slot));
						assert.equal(options.headers['User-Agent'], agents[slot]);
						calls.push('profile:' + slot);
						assert.equal(options.skipErrorBody, true);
						return { ok: true, res: Response.json({ username: 'fixture-private-profile', account_id: 'fixture-account' }) };
					}
					assert.equal(options.method, 'POST');
					const slot = new URLSearchParams(options.body).get('device_id');
					assert(slots.includes(slot));
					assert.equal(options.headers['User-Agent'], agents[slot]);
					calls.push('refresh:' + slot);
					if (scenario === 'http1') return { ok: false, error: Object.assign(new Error('HTTP/2 is required'), { name: 'AuthHttp2RequiredError' }) };
					let status = 200;
					let body = { access_token: 'new-' + slot, account_id: 'fixture-account', expires_in: 300 };
					if (scenario === 'rejected' && slot === 'android') {
						status = 400;
						body = { error: 'invalid_grant' };
					} else if (scenario === 'rejected' && slot === 'web') {
						status = 503;
						body = {};
					} else if (scenario === 'limited') {
						status = 429;
						body = {};
					}
					const res = Response.json(body, { status });
					options.onResponse?.(res);
					return { ok: res.ok, res };
				};
				const allValid = ['valid', 'moved', 'no-country'].includes(scenario);
				assert.equal(await service.checkAuth(), allValid);
				const verifiedRoutes = (slot) => ['refresh:' + slot, 'profile:' + slot, 'cms:' + slot];
				const expectedCalls = {
					valid: slots.flatMap(verifiedRoutes),
					moved: slots.flatMap(verifiedRoutes),
					'no-country': slots.flatMap(verifiedRoutes),
					'country-limited': verifiedRoutes('androidtv'),
					rejected: [...verifiedRoutes('androidtv'), 'refresh:android', 'refresh:web', 'refresh:web', 'refresh:web'],
					limited: ['refresh:androidtv'],
					http1: slots.map((slot) => 'refresh:' + slot),
					missing: [],
					unreadable: []
				};
				assert.deepEqual(calls, expectedCalls[scenario]);
				const summary = labels.map((label) => logs.find(([, line]) => line.startsWith(label + ':'))?.[1]);
				if (scenario === 'http1') assert(summary.every((line) => line.includes('HTTP/2 is required') && !line.includes('Sign in again')));
				if (allValid) {
					assert.deepEqual(
						summary,
						labels.map((label) => `${label}: Valid (refreshed)`)
					);
					const countries = scenario === 'valid' ? ['AU', 'NZ', 'US'] : scenario === 'moved' ? ['NZ', 'AU', 'GB'] : [];
					assert.deepEqual(
						logs.map(([, line]) => line),
						['Android TV', 'Android phone', 'web'].flatMap((name, index) => [
							...(index ? [''] : []),
							`Refreshing Crunchyroll ${name} session...`,
							summary[index],
							...(countries[index] ? [`Your Country: %s ${countries[index]}`] : [])
						])
					);
				}
				if (scenario === 'country-limited') {
					assert.match(summary[0], /Valid \(refreshed\)/);
					assert(summary.slice(1).every((line) => /skipped after HTTP 429/.test(line)));
				}
				if (scenario === 'rejected') {
					assert.match(summary[1], /refresh rejected.*Sign in again with .*--device android/);
					assert.match(summary[2], /Unverified.*retry later/);
					assert.doesNotMatch(summary[2], /Sign in again/);
				}
				if (scenario === 'limited') assert(summary.every((line) => /Unverified.*HTTP 429/.test(line)));
				if (scenario === 'missing') {
					assert.match(summary[0], /Not present.*--device androidtv/);
					assert.match(summary[1], /missing refresh token.*Sign in again/);
					assert.match(summary[2], /Not present.*--device web/);
				}
				if (scenario === 'unreadable') assert(summary.every((line) => line.endsWith('Unverified (cannot read saved sign-ins)')));
				assert.equal(service.token, sessions.web);
				assert.equal(saved.length - savedBefore, allValid ? 3 : ['rejected', 'country-limited'].includes(scenario) ? 1 : 0);
				for (const refreshed of saved.slice(savedBefore)) {
					assert.equal(refreshed.web_auth_profile?.userAgent ?? refreshed.device_user_agent, agents[refreshed.device_id]);
				}
				assert.equal(logs.filter(([, line]) => line.startsWith('Refreshing Crunchyroll ')).length, calls.filter((call) => call.startsWith('refresh:')).length);
				assert(!logs.some(([, line]) => /fixture-private|old-(?:android|web)|refresh-(?:android|web)/.test(line)));
				if (scenario === 'valid') {
					calls.length = 0;
					for (const slot of slots) {
						const owner = { slot, endpoint: slot, session: { ...sessions[slot], expires: 0 } };
						assert.equal(await service.verifyPlaybackOwner(owner, 'Video'), true);
						assert.equal(owner.session.access_token, 'new-' + slot);
						assert.equal(service.playbackHeaders(owner).headers['User-Agent'], agents[slot]);
					}
					assert.deepEqual(
						calls,
						slots.flatMap((slot) => ['refresh:' + slot, 'profile:' + slot]),
						'automatic track refresh and profile checks use the same three distinct identities'
					);
				}
			}
		} finally {
			cfg.loadCRSessions = originalLoad;
			cfg.saveCRTokenAtomic = originalSave;
		}
	});
	await test('Crunchyroll reports the live CMS country once when it reuses the same policy', async () => {
		logs.length = 0;
		const { service, calls } = makeService({
			cms: jsonResponse({ cms_web: { bucket: '/NZ/index', policy: 'p', signature: 's', key_pair_id: 'k', expires: new Date(Date.now() + 60_000).toISOString() } })
		});
		service.token = { auth_type: 'web', country: 'AU', access_token: 'fixture-access', web_auth_profile: phoneAuth.webAuthProfile('firefox', 'darwin') };
		assert.equal(await service.getCMStoken(true), true);
		assert.equal(await service.getCMStoken(true), true);
		assert.deepEqual(
			calls.map(({ url }) => url),
			['cms']
		);
		assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-access');
		assert.equal(calls[0].options.headers['User-Agent'], service.token.web_auth_profile.userAgent);
		assert.equal(logs.filter(([, line]) => line.startsWith('Your Country:')).length, 1);
		assert(logs.some(([, line]) => /Your Country:.*NZ/s.test(line)));
		const explicit = { ...service.token, web_auth_profile: phoneAuth.webAuthProfile('chrome', 'darwin') };
		service.resolvePlaybackRouting = async () => ({ video: { session: explicit } });
		service.refreshToken = async (ifNeeded) => {
			assert.equal(service.token, explicit, 'an explicit playback owner can have the same access token and a different browser');
			return service.getCMStoken(ifNeeded);
		};
		assert.equal(await service.prepareMediaDownload({}), true);
		assert.deepEqual(
			calls.map(({ url }) => url),
			['cms', 'cms']
		);
		assert.equal(calls[1].options.headers['User-Agent'], explicit.web_auth_profile.userAgent);
	});
	await test('real and preview downloads refresh rejected unexpired access before fetching season metadata', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const originalSave = cfg.saveCRTokenAtomic;
		const previousArgv = parsedArgv;
		cfg.saveCRTokenAtomic = (token) => (saved.push(token), true);
		const session = {
			auth_type: 'device',
			account_id: 'fixture-account',
			device_id: 'test-tv',
			access_token: 'outdated',
			refresh_token: 'test-refresh',
			expires: new Date(Date.now() + 60_000)
		};
		const refreshed = { access_token: 'renewed', account_id: 'fixture-account', expires_in: 300 };
		try {
			cfg.loadCRSessions = () => ({ sessions: { androidtv: session } });
			for (const dryRun of [true, false]) {
				const { service, calls } = makeService({
					profile: [{ ok: false, res: new Response(null, { status: 401 }) }, successfulResponses.profile],
					'https://www.crunchyroll.com/auth/v1/token': { ok: true, res: Response.json(refreshed) },
					cms: successfulResponses.cms
				});
				service.token = session;
				service.getSeasonById = async () => {
					assert.equal(service.token.access_token, 'renewed');
					return { isOk: true, value: [] };
				};
				parsedArgv = { service: 'crunchy', s: 'FIXTURE01', e: '1', vstream: 'androidtv', astream: 'androidtv', dubLang: ['eng'], dryRun };
				logs.length = 0;
				assert.equal(await service.cli(), true);
				assert.deepEqual(
					calls.map(({ url }) => url),
					['profile', 'https://www.crunchyroll.com/auth/v1/token', 'profile', 'cms']
				);
				assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer renewed');
				assert.equal(saved.at(-1).refresh_token, session.refresh_token);
				assert(logs.some(([, line]) => line === 'Refreshing Crunchyroll Android TV session...'));
			}
		} finally {
			cfg.loadCRSessions = originalLoad;
			cfg.saveCRTokenAtomic = originalSave;
			parsedArgv = previousArgv;
		}
	});
	await test('each media refresh allows three attempts total and starts fresh after success', async () => {
		const session = { auth_type: 'web', account_id: 'fixture-account', device_id: 'web-device', access_token: 'expired', refresh_token: 'old-web', expires: 0 };
		const temporary = () => ({ ok: false, res: new Response(null, { status: 503 }) });
		const { service, calls } = makeService({});
		const pauses = [];
		service.sleep = async (ms) => {
			pauses.push(ms);
		};
		for (const statuses of [[503, 503, 200], [503, 503, 200], [503, 503, 503], [429]]) {
			logs.length = 0;
			calls.length = 0;
			pauses.length = 0;
			const responses = statuses.map((status) => {
				if (status === 503) return temporary();
				if (status === 429) return { ok: false, res: new Response(null, { status }) };
				return { ok: true, res: Response.json({ access_token: 'refreshed', account_id: 'fixture-account', expires_in: 300 }) };
			});
			service.req.getData = async (url, options) => {
				calls.push({ url, options });
				if (url === 'profile') return successfulResponses.profile;
				const response = responses.shift();
				options.onResponse(response.res);
				return response;
			};
			const status = await service.verifySavedAuth('web', session);
			assert.equal(!!status.session, statuses.includes(200));
			assert.equal(calls.filter(({ url }) => url === 'auth').length, statuses.length);
			assert.equal(logs.filter(([, line]) => line.includes('Refreshing Crunchyroll')).length, statuses.length);
			assert.deepEqual(
				pauses,
				statuses.slice(1).map(() => 1000)
			);
			if (statuses[0] === 429) assert.equal(status.rateLimited, true);
			if (!statuses.includes(200)) assert.match(status.message, /Unverified/);
		}
		const tv = { ...session, auth_type: 'device', device_id: 'tv-device' };
		calls.length = 0;
		pauses.length = 0;
		service.req.getData = async (url, options) => {
			calls.push({ url, options });
			const result = temporary();
			options.onResponse(result.res);
			return result;
		};
		assert.match((await service.verifySavedAuth('androidtv', tv)).message, /Unverified/);
		assert.deepEqual(
			calls.map(({ url }) => new URL(url).hostname),
			['www.crunchyroll.com', 'www.crunchyroll.com', 'www.crunchyroll.com']
		);
		assert.deepEqual(pauses, [1000, 1000]);
		calls.length = 0;
		pauses.length = 0;
		const tvReplies = [
			{ ok: false, res: new Response('<html>Cloudflare challenge</html>', { status: 403 }) },
			{ ok: false },
			{ ok: true, res: Response.json({ access_token: 'renewed-tv', refresh_token: 'rotated-tv', account_id: tv.account_id, expires_in: 300 }) }
		];
		service.req.getData = async (url, options) => {
			if (url === 'profile') return successfulResponses.profile;
			calls.push({ url, options });
			assert.equal(new URLSearchParams(options.body).get('device_id'), tv.device_id);
			const result = tvReplies.shift();
			if (result.res) options.onResponse(result.res);
			return result;
		};
		const recovered = await service.verifySavedAuth('androidtv', tv);
		assert.equal(recovered.session?.device_auth_origin, 'www');
		assert.equal(recovered.session?.device_id, tv.device_id);
		assert.deepEqual(
			calls.map(({ url }) => new URL(url).hostname),
			['www.crunchyroll.com', 'www.crunchyroll.com', 'www.crunchyroll.com']
		);
		assert.deepEqual(pauses, [1000, 1000]);

		for (const [session, hosts] of [
			[tv, ['www.crunchyroll.com', 'www.crunchyroll.com']],
			[{ ...tv, device_auth_origin: 'api' }, ['www.crunchyroll.com', 'www.crunchyroll.com']]
		]) {
			calls.length = 0;
			pauses.length = 0;
			tvReplies.push(temporary(), { ok: false, res: new Response(null, { status: 429 }) });
			assert.equal((await service.verifySavedAuth('androidtv', session)).rateLimited, true);
			assert.deepEqual(
				calls.map(({ url }) => new URL(url).hostname),
				hosts
			);
			assert.deepEqual(pauses, [1000]);
		}
	});
	await test('TV counts actual refresh requests and keeps all retries on the web origin', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const lock = cfg.withCRTokenRefreshLock;
		const primary = 'https://www.crunchyroll.com/auth/v1/token';
		const session = { auth_type: 'device', account_id: 'fixture-account', device_id: 'tv', refresh_token: 'old-tv', expires: 0 };
		const { service, calls } = makeService({
			[primary]: [408, 408, 408].map((status) => ({ ok: false, res: new Response(null, { status }) }))
		});
		const delays = [];
		service.sleep = async (ms) => {
			delays.push(ms);
		};
		let busy = 2;
		cfg.withCRTokenRefreshLock = (_slot, fn) => (busy-- > 0 ? undefined : fn());
		try {
			assert.match((await service.verifySavedAuth('androidtv', session)).message, /Unverified/);
			assert.deepEqual(
				calls.map(({ url }) => url),
				[primary, primary, primary]
			);
			assert.deepEqual(delays, [1000, 1000, 1000, 1000]);
		} finally {
			cfg.withCRTokenRefreshLock = lock;
		}
	});
	await test('refresh checks the saved owner before replacing any credential', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const save = cfg.saveRefreshedCRToken;
		const session = { auth_type: 'web', account_id: 'original-account', device_id: 'web', refresh_token: 'old-web', access_token: 'old', expires: 0 };
		try {
			for (const [type, issued, profile, expected] of [
				['web', undefined, 'original-account', true],
				['web', undefined, 'another-account', false],
				['web', undefined, undefined, false],
				['web', 'original-account', 'another-account', false],
				['web', 'original-account', undefined, true],
				['web', 'another-account', 'original-account', false],
				['android', undefined, 'original-account', true],
				['android', undefined, 'another-account', false],
				['device', 'another-account', 'original-account', false]
			]) {
				const auth = { ok: true, res: Response.json({ access_token: 'updated', refresh_token: 'rotated', expires_in: 300, account_id: issued }) };
				const { service, calls } = makeService({
					auth,
					'https://www.crunchyroll.com/auth/v1/token': auth,
					profile: jsonResponse({ username: 'fixture-user', account_id: profile }),
					cms: successfulResponses.cms
				});
				const writes = [];
				cfg.saveRefreshedCRToken = async (token) => {
					assert(calls.some(({ url }) => url === 'profile'));
					writes.push(token);
					return true;
				};
				const original = { ...session, auth_type: type, device_name: 'fixture-device', device_type: type };
				service.token = original;
				assert.equal(await service.refreshToken(), expected);
				assert.equal(writes.length, Number(expected));
				if (expected) assert.equal(writes[0].account_id, session.account_id);
				else assert.equal(service.token, original);
			}
		} finally {
			cfg.saveRefreshedCRToken = save;
		}
	});
	await test('Crunchy CLI serializes each sign-in type and skips lock acquisition for dry-run', async () => {
		const oldArgv = parsedArgv;
		const oldLock = exclusiveDeviceSignIn;
		const oldCalls = exclusiveDeviceSignInCalls;
		const oldExitCode = process.exitCode;
		try {
			for (const device of ['android', 'androidtv', 'web']) {
				parsedArgv = { service: 'crunchy', device };
				let loginCalls = 0;
				const { service } = makeService({});
				service.loginWithAndroidPhone = async () => (loginCalls++, true);
				service.loginWithDevice = async () => (loginCalls++, true);
				service.loginWithWebWindow = async () => (loginCalls++, true);
				exclusiveDeviceSignInCalls = 0;
				exclusiveDeviceSignIn = async (run) => run();
				assert.equal(await service.cli(), undefined, device);
				assert.equal(loginCalls, 1, device);
				assert.equal(exclusiveDeviceSignInCalls, 1, device);

				parsedArgv = { service: 'crunchy', device, dryRun: true };
				loginCalls = 0;
				exclusiveDeviceSignInCalls = 0;
				assert.equal(await service.cli(), undefined, `${device} dry-run`);
				assert.equal(loginCalls, 1, `${device} dry-run`);
				assert.equal(exclusiveDeviceSignInCalls, 0, `${device} dry-run`);
			}

			parsedArgv = { service: 'crunchy', device: 'android' };
			let loginCalls = 0;
			const { service } = makeService({});
			service.loginWithAndroidPhone = async () => (loginCalls++, true);
			exclusiveDeviceSignInCalls = 0;
			exclusiveDeviceSignIn = async () => undefined;
			process.exitCode = undefined;
			assert.equal(await service.cli(), false, 'contended sign-in');
			assert.equal(loginCalls, 0, 'contended sign-in does not start login');
			assert.equal(exclusiveDeviceSignInCalls, 1, 'contended sign-in checks the lock');
			assert.equal(process.exitCode, 1, 'contended sign-in returns failure');
		} finally {
			parsedArgv = oldArgv;
			exclusiveDeviceSignIn = oldLock;
			exclusiveDeviceSignInCalls = oldCalls;
			process.exitCode = oldExitCode;
		}
	});
	await test('saved rotation replaces stale access and CMS state for the next GUI refresh', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const originalSave = cfg.saveRefreshedCRToken;
		const session = {
			auth_type: 'web',
			account_id: 'fixture-account',
			device_id: 'web-device',
			access_token: 'old-access',
			refresh_token: 'old-refresh',
			expires: new Date(Date.now() + 60_000)
		};
		const calls = [];
		let stored = session;
		const { service } = makeService({});
		service.token = { ...session };
		service.signedCms = { expires: new Date(Date.now() + 60_000).toISOString() };
		service.req.getData = async (url, options) => {
			calls.push({ url, authorization: options.headers?.Authorization });
			if (url === 'auth') {
				const res = Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', account_id: session.account_id, expires_in: 3600 });
				options.onResponse?.(res);
				return { ok: true, res };
			}
			if (url === 'profile') return { ok: false, res: new Response(null, { status: 503 }) };
			if (url === 'cms') return successfulResponses.cms;
			assert.fail(`unexpected request ${url}`);
		};
		try {
			cfg.loadCRSessions = () => ({ sessions: { web: stored } });
			cfg.saveRefreshedCRToken = async (token) => ((stored = { ...token }), true);
			assert.equal(await service.refreshToken(), false);
			assert.equal(stored.access_token, 'new-access');
			assert.equal(service.token.access_token, 'new-access');
			assert.equal(service.signedCms, undefined);
			assert.equal(await service.refreshToken(true), true);
			assert.deepEqual(
				calls.map(({ url }) => url),
				['auth', 'profile', 'cms']
			);
			assert.equal(calls.at(-1).authorization, 'Bearer new-access');
		} finally {
			cfg.loadCRSessions = originalLoad;
			cfg.saveRefreshedCRToken = originalSave;
		}
	});
	await test('legacy GUI password login confirms an omitted owner before saving', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const { loadCRSessions, saveCRToken } = cfg;
		const owner = { auth_type: 'legacy', account_id: 'fixture-owner', device_id: 'old-device', access_token: 'old-access', refresh_token: 'old-refresh' };
		const activeWeb = { auth_type: 'web', account_id: 'other-owner', device_id: 'web-device', access_token: 'web-access', refresh_token: 'web-refresh' };
		const existing = { sessions: { legacy: owner, web: activeWeb }, active: 'web' };
		const originalSessions = JSON.parse(JSON.stringify(existing));
		try {
			cfg.loadCRSessions = () => existing;
			for (const { label, tokenAccount, profile, expected } of [
				{ label: 'same owner from profile', profile: 'fixture-owner', expected: true },
				{ label: 'different profile owner', profile: 'another-owner', expected: false },
				{ label: 'unavailable profile owner', profile: undefined, expected: false },
				{ label: 'explicit foreign token owner', tokenAccount: 'another-owner', profile: 'fixture-owner', expected: false }
			]) {
				const writes = [];
				cfg.saveCRToken = (token) => {
					if (!tokenAccount)
						assert(
							calls.some(({ url }) => url === 'profile'),
							label
						);
					if (owner.account_id && owner.account_id !== token.account_id) return false;
					writes.push({ ...token });
					return true;
				};
				const { service, calls } = makeService({
					auth: {
						ok: true,
						res: Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, ...(tokenAccount ? { account_id: tokenAccount } : {}) })
					},
					profile: profile === undefined ? { ok: false, res: new Response(null, { status: 503 }) } : jsonResponse({ username: 'fixture-user', account_id: profile })
				});
				service.token = owner;
				const result = await service.doAuth({ username: 'fixture-user', password: 'fixture-password' });
				assert.equal(result.isOk, expected, label);
				assert.equal(writes.length, Number(expected), label);
				assert.deepEqual(existing, originalSessions, label);
				if (expected) {
					assert.equal(writes[0].account_id, owner.account_id);
				} else {
					assert.equal(service.token, owner, label);
				}
			}
			const writes = [];
			cfg.loadCRSessions = () => ({ sessions: {} });
			cfg.saveCRToken = (token) => (writes.push({ ...token }), true);
			const fresh = makeService({
				auth: { ok: true, res: Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }) },
				profile: jsonResponse({ username: 'fixture-user', account_id: 'first-owner' })
			});
			fresh.service.token = {};
			cfg.saveCRToken = (token) => {
				assert(fresh.calls.some(({ url }) => url === 'profile'));
				writes.push({ ...token });
				return true;
			};
			assert.equal((await fresh.service.doAuth({ username: 'fixture-user', password: 'fixture-password' })).isOk, true);
			assert.equal(writes.length, 1, 'first login without a previous owner remains supported');
			assert.equal(writes[0].account_id, 'first-owner');
		} finally {
			cfg.loadCRSessions = loadCRSessions;
			cfg.saveCRToken = saveCRToken;
		}
	});
	await test('Ctrl-C during TV refresh prevents a new fallback request', async () => {
		const session = { auth_type: 'device', account_id: 'fixture-account', device_id: 'tv-device', refresh_token: 'old-tv', expires: 0 };
		const cliProcess = Object.assign(new EventEmitter(), {
			env: { isGUI: 'false' },
			exit(code) {
				assert.equal(code, 130);
				throw new Error('fixture interrupted');
			}
		});
		const { default: CliCrunchy } = compile(path.join(root, 'crunchy.ts'), requireCrunchy, { process: cliProcess });
		const service = Object.create(CliCrunchy.prototype);
		const calls = [];
		let finishPrimary;
		let started;
		const requestStarted = new Promise((resolve) => {
			started = resolve;
		});
		const primaryResponse = new Promise((resolve) => {
			finishPrimary = resolve;
		});
		service.req = {
			getData: async (url, options) => {
				calls.push({ hostname: new URL(url).hostname, method: options.method });
				if (calls.length === 1) {
					started();
					return primaryResponse;
				}
				return { ok: false, res: new Response(null, { status: 503 }) };
			}
		};
		try {
			const pending = service.refreshStoredSession(session, false);
			await requestStarted;
			assert.equal(cliProcess.emit('SIGINT'), true);
			const res = new Response(null, { status: 503 });
			finishPrimary({ ok: false, res });
			await assert.rejects(pending, /fixture interrupted/);
			assert.deepEqual(calls, [{ hostname: 'www.crunchyroll.com', method: 'POST' }]);
		} finally {
			for (const listener of cliProcess.listeners('SIGINT')) cliProcess.removeListener('SIGINT', listener);
		}
	});
	await test('Ctrl-C lets the confirmed rotation save and releases the lock before exiting', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const { loadCRSessions, saveRefreshedCRToken, withCRTokenRefreshLock } = cfg;
		const file = path.join(work, 'interrupted-refresh.yml');
		const session = { auth_type: 'web', account_id: 'fixture-account', device_id: 'web', refresh_token: 'old-web', expires: 0 };
		assert.equal(sessionStore.saveCrunchySession(file, session), true);
		const cliProcess = Object.assign(new EventEmitter(), {
			env: {},
			exit(code) {
				assert.equal(code, 130);
				assert.equal(fs.existsSync(file + '.web.lock'), false);
				assert.equal(sessionStore.loadCrunchySessions(file).sessions.web.refresh_token, 'rotated');
				throw new Error('fixture interrupted');
			}
		});
		let completeRequest, startedRequest;
		const started = new Promise((resolve) => {
			startedRequest = resolve;
		});
		const response = new Promise((resolve) => {
			completeRequest = resolve;
		});
		const { default: CliCrunchy } = compile(path.join(root, 'crunchy.ts'), requireCrunchy, { process: cliProcess });
		const { service } = makeService({});
		Object.setPrototypeOf(service, CliCrunchy.prototype);
		service.req.getData = async (url) => {
			assert.equal(url, 'auth');
			startedRequest();
			return response;
		};
		try {
			cfg.loadCRSessions = () => sessionStore.loadCrunchySessions(file);
			cfg.saveRefreshedCRToken = (token, previous) => sessionStore.saveRefreshedCrunchySession(file, token, previous);
			cfg.withCRTokenRefreshLock = (slot, callback) => sessionStore.withCrunchyRefreshLock(file, slot, callback);
			const pending = service.refreshStoredSession(session, false, { onProfile: () => assert.fail('profile after interrupt') });
			await started;
			assert.equal(cliProcess.emit('SIGINT'), true);
			completeRequest({ ok: true, res: Response.json({ access_token: 'new', refresh_token: 'rotated', expires_in: 300, account_id: session.account_id }) });
			await assert.rejects(pending, /fixture interrupted/);
		} finally {
			Object.assign(cfg, { loadCRSessions, saveRefreshedCRToken, withCRTokenRefreshLock });
		}
	});
	await test('an in-flight web track cannot adopt a different browser from the same account and device', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const originalLoad = cfg.loadCRSessions;
		const { service, calls } = makeService({});
		const web = { auth_type: 'web', account_id: 'fixture-account', device_id: 'fixture-web-device', access_token: 'expired', refresh_token: 'old', expires: 0 };
		const session = { ...web, web_auth_profile: phoneAuth.webAuthProfile('chrome', 'win32') };
		const owner = { slot: 'web', endpoint: 'web', session };
		const rotated = { ...session, access_token: 'fresh', refresh_token: 'rotated', expires: Date.now() + 300000 };
		try {
			cfg.loadCRSessions = () => ({ sessions: { web: { ...rotated, web_auth_profile: phoneAuth.webAuthProfile('firefox', 'win32') } } });
			assert.equal(await service.refreshPlaybackOwner(owner), false);
			assert.equal(owner.session, session);
			cfg.loadCRSessions = () => ({ sessions: { web: rotated } });
			assert.equal(await service.refreshPlaybackOwner(owner), true);
			assert.equal(owner.session.access_token, rotated.access_token);
			assert.equal(owner.session.web_auth_profile.userAgent, session.web_auth_profile.userAgent);
			assert.equal(calls.length, 0);
		} finally {
			cfg.loadCRSessions = originalLoad;
		}
	});
	await test('cancelled discovery retains a rotated credential and skips further requests', async () => {
		const cfg = stubs['./modules/module.cfg-loader'];
		const oldSave = cfg.saveCRTokenAtomic;
		const { service } = makeService({});
		const session = { auth_type: 'web', account_id: 'fixture-account', device_id: 'web-device', access_token: 'expired', refresh_token: 'old-web', expires: 0 };
		const owner = { slot: 'web', endpoint: 'web', session };
		const controller = new AbortController();
		let requests = 0;
		let persisted;
		cfg.saveCRTokenAtomic = (token) => ((persisted = token), true);
		try {
			service.req.getData = async (url) => {
				assert.equal(url, 'auth');
				requests++;
				controller.abort();
				return { ok: true, res: Response.json({ access_token: 'updated', refresh_token: 'rotated', account_id: session.account_id, expires_in: 300 }) };
			};
			assert.equal(await service.verifyPlaybackOwner(owner, 'Video', 1, controller.signal), false);
			assert.equal(persisted?.refresh_token, 'rotated');
			assert.equal(owner.session, session);
			assert.equal(await service.verifyPlaybackOwner(owner, 'Video', 1, controller.signal), false);
			assert.equal(requests, 1);
		} finally {
			cfg.saveCRTokenAtomic = oldSave;
		}
	});
	await test('Android phone CLI dry-run skips preparing and launching the sign-in window', async () => {
		const previousPhoneLogin = crunchyPhoneAuth.loginWithPhone;
		const previousArgv = parsedArgv;
		const previousExitCode = process.exitCode;
		const phoneFixture = makePhoneFlow();
		crunchyPhoneAuth.loginWithPhone = phoneFixture.flow.loginWithPhone;
		parsedArgv = { service: 'crunchy', device: 'android', dryRun: true };
		process.exitCode = undefined;
		logs.length = 0;
		const priorToken = { auth_type: 'device', refresh_token: 'existing-phone-preview-session' };
		const priorCMS = { cms: 'existing-phone-preview-cms' };
		const { service, calls } = makeService({});
		service.token = priorToken;
		service.signedCms = priorCMS;
		let profileCalls = 0;
		let cmsCalls = 0;
		service.getProfile = async () => (profileCalls++, true);
		service.getCMStoken = async () => (cmsCalls++, true);
		service.req.getData = async (...args) => {
			calls.push(args);
			return { ok: false };
		};
		const savedBefore = saved.length;
		try {
			await service.cli();
			await new Promise((resolve) => setTimeout(resolve, 0));
			assert.deepEqual(phoneFixture.outputText.trim().split('\n'), [
				'Dry run: the Crunchyroll sign-in window would open.',
				`Sign-in window User-Agent: ${phoneAuth.webAuthProfile('firefox', 'darwin', 'x64').userAgent}`
			]);
			assert.equal(phoneFixture.preparations, 0);
			assert.equal(phoneFixture.launched, undefined);
			assert.equal(calls.length, 0);
			assert.equal(profileCalls, 0);
			assert.equal(cmsCalls, 0);
			assert.equal(saved.length, savedBefore);
			assert.equal(service.token, priorToken);
			assert.equal(service.signedCms, priorCMS);
			assert.equal(process.exitCode, undefined);
			assert.equal(logs.filter(([kind, message]) => kind === 'info' && message === 'Dry run: sign-in cancelled.').length, 1);
			assert(!phoneFixture.outputText.includes('fixture-secret'));
		} finally {
			crunchyPhoneAuth.loginWithPhone = previousPhoneLogin;
			parsedArgv = previousArgv;
			process.exitCode = previousExitCode;
		}
	});
	await test('a valid phone callback with a rejected token exchange does not save or replace the session', async () => {
		const previousPhoneLogin = crunchyPhoneAuth.loginWithPhone;
		let requests = 0;
		const { flow } = makePhoneFlow('sso.crunchyroll.com', 'fixture-rejected-code');
		crunchyPhoneAuth.loginWithPhone = flow.loginWithPhone;
		const priorToken = { auth_type: 'device', refresh_token: 'existing' };
		const { service } = makeService({});
		service.token = priorToken;
		logs.length = 0;
		try {
			service.req.getData = async (_url, options) => {
				requests++;
				assert.equal(options.body.get('grant_type'), 'authorization_code');
				assert.equal(options.body.get('code'), 'fixture-rejected-code');
				assert.equal(options.body.get('state'), null);
				return { ok: false, res: Response.json({ error: 'invalid_grant' }, { status: 401 }) };
			};
			const savedBefore = saved.length;
			assert.equal(await service.loginWithAndroidPhone(), false);
			assert.equal(requests, 1);
			assert.equal(saved.length, savedBefore);
			assert.equal(service.token, priorToken);
			assert(logs.some(([kind, line]) => kind === 'error' && /failed or was cancelled/i.test(line)));
		} finally {
			crunchyPhoneAuth.loginWithPhone = previousPhoneLogin;
		}
	});
	await test('Android phone CLI surfaces maintainer notices for rejected sign-in and refresh while retaining saved sessions', async () => {
		const previousPhoneLogin = crunchyPhoneAuth.loginWithPhone;
		const previousArgv = parsedArgv;
		const previousExitCode = process.exitCode;
		const phoneFixture = makePhoneFlow('sso.crunchyroll.com', 'fixture-sign-in-code');
		crunchyPhoneAuth.loginWithPhone = phoneFixture.flow.loginWithPhone;
		const { service } = makeService({});
		const prior = {
			auth_type: 'android',
			refresh_token: 'fixture-saved-refresh',
			account_id: 'fixture-account',
			device_id: 'fixture-device',
			device_name: 'Fixture Phone',
			device_type: 'Android Phone'
		};
		service.token = prior;
		parsedArgv = { service: 'crunchy', device: 'android' };
		process.exitCode = undefined;
		logs.length = 0;
		const savedBefore = saved.length;
		try {
			service.req.getData = async () => ({ ok: false, res: Response.json({ error: 'invalid_client' }, { status: 401 }) });
			assert.equal(await service.loginWithAndroidPhone(), false);
			assert(
				logs.some(([kind, line]) => kind === 'error' && line.includes('phone_client_id and phone_client_secret')),
				JSON.stringify(logs)
			);
			assert.equal(saved.length, savedBefore);
			assert.equal(service.token, prior);
			logs.length = 0;
			assert.equal(await service.refreshToken(), false);
			assert(
				logs.some(([kind, line]) => kind === 'error' && line.includes('phone_client_id and phone_client_secret')),
				JSON.stringify(logs)
			);
			assert(!logs.some(([, line]) => /sign in again|cancelled/i.test(line)));
			assert.equal(saved.length, savedBefore);
			assert.equal(service.token, prior);
			assert(!logs.some(([, line]) => line.includes('fixture-secret') || line.includes('fixture-sign-in-code')));
		} finally {
			crunchyPhoneAuth.loginWithPhone = previousPhoneLogin;
			parsedArgv = previousArgv;
			process.exitCode = previousExitCode;
		}
	});
	await test('TV, native and web client notices survive sign-in and quiet playback refresh without exposing inputs', async () => {
		const savedBefore = saved.length;
		for (const status of [400, 401]) {
			for (const route of ['native', 'anonymous', 'web', 'tv-refresh', 'native-refresh', 'web-refresh', 'phone-refresh']) {
				logs.length = 0;
				const { service } = makeService({});
				const requests = [];
				service.req.getData = async (_url, options) => {
					requests.push(options);
					return { ok: false, res: Response.json({ error: 'invalid_client', error_description: 'fixture-provider-echo' }, { status }) };
				};
				const authType = route === 'tv-refresh' ? 'device' : route === 'web-refresh' ? 'web' : route === 'phone-refresh' ? 'android' : '';
				const prior = {
					auth_type: authType,
					refresh_token: 'fixture-refresh',
					account_id: 'fixture-account',
					device_id: 'fixture-device',
					device_name: 'fixture-device-name',
					device_type: 'fixture-type',
					expires: 0
				};
				service.token = prior;
				if (route === 'native') assert.equal((await service.doAuth({ username: 'fixture-user', password: 'fixture-password' })).isOk, false);
				else if (route === 'anonymous') assert.equal(await service.doAnonymousAuth(), false);
				else if (route === 'web') assert.equal(await service.loginWithToken(fakeToken), false);
				else if (route === 'native-refresh') assert.equal(await service.refreshToken(), false);
				else {
					const slot = route === 'tv-refresh' ? 'androidtv' : route === 'web-refresh' ? 'web' : 'android';
					assert((await service.checkPlaybackSession(slot)).clientSettingsNotice);
				}
				const setting = route.startsWith('web') ? 'web_basic_auth_token' : route === 'phone-refresh' ? 'phone_client_id and phone_client_secret' : 'basic_auth_token';
				if (route.endsWith('-refresh') && route !== 'native-refresh') assert(!logs.some(([kind]) => kind === 'error'));
				else
					assert(
						logs.some(([kind, line]) => kind === 'error' && line.includes(setting)),
						`${route} ${status}: ${JSON.stringify(logs)}`
					);
				assert(!logs.some(([, line]) => /fixture-provider-echo|fixture-password|fixture-refresh|sign in again|likely wrong/i.test(line)));
				assert(requests.every((options) => options.quietDebug === true));
				assert.equal(service.token, prior);
				assert.equal(saved.length, savedBefore);
			}
		}
	});
	await test('missing client settings stop before requests and preserve intentional empty web secret', async () => {
		for (const [setting, route] of [
			['basic_auth_token', 'tv'],
			['basic_auth_token', 'native'],
			['web_basic_auth_token', 'web']
		]) {
			const previous = api[setting];
			api[setting] = 'malformed!';
			const { service, calls } = makeService({});
			logs.length = 0;
			try {
				if (route === 'tv') assert.equal(await service.loginWithDevice(), false);
				else if (route === 'native') assert.equal(await service.doAnonymousAuth(), false);
				else assert.equal(await service.loginWithToken(fakeToken), false);
				assert.equal(calls.length, 0);
				assert(logs.some(([, line]) => line.includes(setting)));
				assert(!logs.some(([, line]) => line.includes('malformed!')));
			} finally {
				api[setting] = previous;
			}
		}
	});
	await test('a malformed phone callback is rejected before token exchange without echoing it', async () => {
		const previousPhoneLogin = crunchyPhoneAuth.loginWithPhone;
		let requests = 0;
		const phoneFixture = makePhoneFlow('wrong.invalid', 'fixture-invalid-callback-code');
		const { flow } = phoneFixture;
		crunchyPhoneAuth.loginWithPhone = flow.loginWithPhone;
		const priorToken = { auth_type: 'device', refresh_token: 'existing' };
		const { service } = makeService({});
		service.token = priorToken;
		logs.length = 0;
		try {
			service.req.getData = async () => {
				requests++;
				return { ok: false };
			};
			const savedBefore = saved.length;
			assert.equal(await service.loginWithAndroidPhone(), false);
			assert.equal(requests, 0);
			assert.equal(saved.length, savedBefore);
			assert.equal(service.token, priorToken);
			assert(logs.some(([kind, line]) => kind === 'error' && /could not complete sign-in in the Crunchyroll window/i.test(line)));
			assert(!phoneFixture.outputText.includes('fixture-invalid-callback-code'));
			assert(!logs.some(([, line]) => line.includes('fixture-invalid-callback-code')));
		} finally {
			crunchyPhoneAuth.loginWithPhone = previousPhoneLogin;
		}
	});
	await test('device initiation rejects unrepresentable timers and pre-aborted calls', async () => {
		let requests = 0;
		const controller = new AbortController();
		const common = { authUrl: 'https://example.invalid/auth/v1/token', headers: {}, deviceId: 'uuid', signal: controller.signal, debug: false, log: () => {} };
		controller.abort();
		assert.equal(
			await deviceHelper.requestDeviceToken({
				...common,
				request: async () => {
					requests++;
					return { ok: false };
				}
			}),
			undefined
		);
		assert.equal(requests, 0);
		for (const values of [
			{ expires_in: 2147483.648, interval: 500 },
			{ expires_in: 300, interval: 2147483648 },
			{ expires_in: 300, interval: 0.5 }
		]) {
			const messages = [];
			assert.equal(
				await deviceHelper.requestDeviceToken({
					...common,
					signal: new AbortController().signal,
					log: (s) => messages.push(s),
					request: async () => jsonResponse({ user_code: 'A', device_code: 'B', ...values })
				}),
				undefined
			);
			assert(!messages.some((line) => line.includes('https://crunchyroll.com/activate')));
		}
	});

	await test('candidate validation deadline aborts the in-flight request', async () => {
		let timeout;
		const { default: TimedCrunchy } = compile(path.join(root, 'crunchy.ts'), requireCrunchy, {
			setTimeout: (fn, ms) => {
				assert.equal(ms, 30000);
				timeout = fn;
				return 1;
			},
			clearTimeout: () => {}
		});
		const original = deviceHelper.requestDeviceToken;
		deviceHelper.requestDeviceToken = async () => ({ access_token: 'new', refresh_token: 'r', expires_in: 3600 });
		try {
			const service = Object.create(TimedCrunchy.prototype),
				old = { access_token: 'old' },
				oldCMS = {};
			service.token = old;
			service.signedCms = oldCMS;
			service.req = {
				getData: async (url, options) =>
					new Promise((resolve) => {
						options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
						timeout();
					})
			};
			assert.equal(await service.loginWithDevice(new AbortController().signal), false);
			assert.equal(service.token, old);
			assert.equal(service.signedCms, oldCMS);
		} finally {
			deviceHelper.requestDeviceToken = original;
		}
	});

	await test('real GUI queue pauses after authentication failure and retains remaining items', async () => {
		const state = { services: { crunchy: { queue: [{ id: 'first' }, { id: 'second' }, { id: 'third' }] } } };
		let attempts = 0;
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
			}
			async refreshToken(ifNeeded) {
				if (ifNeeded) attempts++;
				return false;
			}
		}
		const { default: Base } = compile(path.join(root, 'gui/server/services/base.ts'), (id) => {
			if (id === 'open') return { default: () => {}, __esModule: true };
			if (id === '..') return { cfg: { dir: {} } };
			if (id === 'path') return require(id);
			if (id === '../../../modules/log') return { console: fakeConsole };
			if (id === '../../../modules/module.cfg-loader') return { getState: () => state, setState: () => {} };
			if (id === '../../../package.json') return { version: 'test' };
			throw new Error(`Unexpected Base import ${id}`);
		});
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === './base') return { default: Base, __esModule: true };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US' }) };
			if (id === '../../../modules/module.args' || id === '../../../modules/module.langsData') return {};
			if (id === '../../../modules/module.cfg-loader') return { isCRDeviceSignInPending: () => false };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const handler = new Handler({ sendMessage: () => {} });
		handler.setDownloadQueue(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(attempts, 1);
		assert.equal(await handler.getDownloadQueue(), false);
		same(
			(await handler.getQueue()).map((item) => item.id),
			['second', 'third']
		);
		assert.equal(await handler.isDownloading(), false);
	});
	await test('GUI sign-in still exchanges passwords and imported cookies when dry run is set', async () => {
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: Crunchy, __esModule: true };
			if (id === './base') return { default: class {}, __esModule: true };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US', dryRun: true }) };
			if (id === '../../../modules/module.args' || id === '../../../modules/module.langsData') return {};
			if (id === '../../../modules/module.cfg-loader') return { isCRDeviceSignInPending: () => false };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		for (const [username, grant] of [
			['fixture-user', 'password'],
			[fakeToken, 'etp_rt_cookie']
		]) {
			logs.length = 0;
			const { service, calls } = makeService({
				...successfulResponses,
				auth: { ok: true, res: Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, country: 'AU' }) }
			});
			const handler = Object.assign(Object.create(Handler.prototype), { crunchy: service });
			handler.getDefaults();
			assert.equal((await handler.auth({ username, password: 'fixture-password' })).isOk, true);
			assert.deepEqual(
				calls.map(({ url }) => url),
				['auth', 'profile', 'cms']
			);
			assert(logs.some(([, line]) => /Your Country:.*US/s.test(line)));
			assert(!logs.some(([, line]) => /Your Country:.*AU/s.test(line)));
			assert.equal(new URLSearchParams(calls[0].options.body).get('grant_type'), grant);
			assert.equal(service.token.access_token, 'fixture-access');
			assert(!logs.some(([, line]) => /Dry run/i.test(line)));
		}
	});
	await test('real GUI queue stops on failed Crunchy episode and advances after successful preview', async () => {
		let activeState, scenario;
		const { default: Base } = compile(path.join(root, 'gui/server/services/base.ts'), (id) => {
			if (id === 'open') return { default: () => {}, __esModule: true };
			if (id === '..') return { cfg: { dir: {} } };
			if (id === 'path') return require(id);
			if (id === '../../../modules/log') return { console: fakeConsole };
			if (id === '../../../modules/module.cfg-loader') return { getState: () => activeState, setState: () => {} };
			if (id === '../../../package.json') return { version: 'test' };
			throw new Error(`Unexpected Base import ${id}`);
		});
		class FakeCrunchy {
			constructor() {
				this.cfg = { cli: {} };
			}
			async refreshToken() {
				return true;
			}
			async downloadFromSeriesID(id, options) {
				scenario.seriesRequests.push(id);
				scenario.selectionOptions = options;
				if (scenario.selectionFails) return { isOk: false, reason: new Error('No episodes selected.') };
				return { isOk: true, value: scenario.episodes[id].map((episode) => ({ id: episode.id })) };
			}
			async downloadEpisode(episode, options) {
				scenario.episodeRequests.push({ id: episode.id, dryRun: options.dryRun });
				return scenario.results[episode.id] ?? true;
			}
		}
		const { default: Handler } = compile(path.join(root, 'gui/server/services/crunchyroll.ts'), (id) => {
			if (id === '../../../crunchy') return { default: FakeCrunchy, __esModule: true };
			if (id === './base') return { default: Base, __esModule: true };
			if (id === '../../../modules/module.app-args') return { appArgv: () => ({ locale: 'en-US', dryRun: true }) };
			if (id === '../../../modules/module.args') return { getDefault: () => undefined };
			if (id === '../../../modules/module.langsData') return {};
			if (id === '../../../modules/module.cfg-loader') return { isCRDeviceSignInPending: () => false };
			if (id === '../../../modules/log') return { console: fakeConsole };
			throw new Error(`Unexpected GUI import ${id}`);
		});
		const queued = (id) => ({ id, e: '1', dubLang: ['jpn'], q: 0, dlsubs: ['none'], fileName: 'test', dlVideoOnce: false, novids: false, noaudio: false });
		const runQueue = async (items, setup) => {
			activeState = { services: { crunchy: { queue: items } } };
			scenario = { episodes: {}, results: {}, seriesRequests: [], episodeRequests: [], ...setup };
			const messages = [],
				errors = [];
			const handler = new Handler({ sendMessage: (message) => messages.push(message) });
			handler.alertError = (error) => errors.push(error);
			handler.setDownloadQueue(true);
			await new Promise((resolve) => setTimeout(resolve, 0));
			return { handler, messages, errors };
		};

		const failed = await runQueue([queued('first-series'), queued('next-series')], {
			episodes: { 'first-series': [{ id: 'first-episode' }, { id: 'later-episode' }] },
			results: { 'first-episode': false }
		});
		same(scenario.seriesRequests, ['first-series']);
		same(scenario.episodeRequests, [{ id: 'first-episode', dryRun: true }]);
		assert.equal(failed.errors.length, 1);
		assert.equal(failed.errors[0].name, 'Download error');
		assert.equal(await failed.handler.getDownloadQueue(), false);
		same(
			(await failed.handler.getQueue()).map((item) => item.id),
			['next-series']
		);
		assert.equal(await failed.handler.isDownloading(), false);
		assert.equal(failed.messages.filter((message) => message.name === 'finish').length, 1);

		const selectionFailed = await runQueue([queued('first-series'), queued('next-series')], { selectionFails: true });
		same(scenario.seriesRequests, ['first-series']);
		same(scenario.selectionOptions.dubLang, ['jpn']);
		assert.equal(selectionFailed.errors.length, 1);
		assert.equal(await selectionFailed.handler.getDownloadQueue(), false);
		same(
			(await selectionFailed.handler.getQueue()).map((item) => item.id),
			['next-series']
		);

		const successful = await runQueue([queued('first-series'), queued('next-series')], {
			episodes: {
				'first-series': [{ id: 'first-preview' }],
				'next-series': [{ id: 'next-preview' }]
			}
		});
		same(scenario.seriesRequests, ['first-series', 'next-series']);
		same(scenario.episodeRequests, [
			{ id: 'first-preview', dryRun: true },
			{ id: 'next-preview', dryRun: true }
		]);
		assert.equal(successful.errors.length, 0);
		assert.equal(await successful.handler.getDownloadQueue(), true);
		assert.deepEqual(await successful.handler.getQueue(), []);
		assert.equal(await successful.handler.isDownloading(), false);
		assert.equal(successful.messages.filter((message) => message.name === 'finish').length, 2);
	});
	await test('actual entry point propagates Crunchy failures, stops archive, and rejects other-provider device before update', async () => {
		const updateDisabledNotice = 'Updates disabled on this fork. Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork';
		for (const scenario of [
			{ status: 'invalid', argv: {}, result: false, expectedCalls: 0, exit: 1, updates: 0, cfgReads: 0 },
			{ status: 'valid', argv: { service: 'crunchy', checkStatus: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{ status: 'valid', argv: { service: 'crunchy', checkStatus: true }, result: false, expectedCalls: 1, exit: 1, updates: 0 },
			{
				authStatus: 'valid',
				rawArgs: ['--service', 'crunchy', '--check-auth'],
				argv: { service: 'crunchy', checkAuth: true, downloadArchive: true, update: true },
				result: false,
				expectedCalls: 1,
				exit: 1,
				updates: 0,
				readOnly: true
			},
			{
				deviceSignInPending: true,
				authStatus: 'valid',
				rawArgs: ['--service', 'crunchy', '--check-auth'],
				argv: { service: 'crunchy', checkAuth: true },
				result: false,
				expectedCalls: 0,
				exit: 1,
				updates: 0
			},
			{ deviceSignInPending: true, argv: { service: 'crunchy' }, result: false, expectedCalls: 0, exit: 1, updates: 0 },
			{
				deviceSignInPending: true,
				argv: { service: 'crunchy', addArchive: true, s: 'TEST_SEASON' },
				result: false,
				expectedCalls: 0,
				exit: 1,
				updates: 0
			},
			{
				deviceSignInPending: true,
				argv: { service: 'crunchy', downloadArchive: true },
				result: false,
				expectedCalls: 0,
				exit: 1,
				updates: 0
			},
			{ authStatus: 'invalid', argv: { service: 'hidive' }, result: false, expectedCalls: 0, exit: 1, updates: 0, cfgReads: 0 },
			{ argv: { service: 'crunchy' }, result: false, expectedCalls: 1, exit: 1, updates: 1 },
			{ argv: { service: 'crunchy', skipUpdate: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{ argv: { service: 'hidive', skipUpdate: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{ argv: { service: 'adn', skipUpdate: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{ argv: { service: 'crunchy', dryRun: true, debug: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{ argv: { service: 'hidive', dryRun: true, downloadArchive: true }, result: true, expectedCalls: 2, exit: undefined, updates: 0 },
			{ argv: { service: 'adn', dryRun: true }, result: true, expectedCalls: 1, exit: undefined, updates: 0 },
			{
				argv: { service: 'crunchy', dryRun: true, update: true, auth: true, addArchive: true },
				rawArgs: ['--service', 'crunchy', '--update', '--dry-run', '--auth', '--addArchive'],
				updateStatus: 'invalid',
				result: true,
				expectedCalls: 0,
				exit: 1,
				updates: 0,
				error: 'Standalone update required'
			},
			{
				argv: { service: 'crunchy', update: true },
				rawArgs: ['--service', 'crunchy', '--update'],
				updateStatus: 'valid',
				result: true,
				expectedCalls: 0,
				exit: 1,
				updates: 1,
				warning: updateDisabledNotice
			},
			{
				argv: { service: 'crunchy', dryRun: true, addArchive: true },
				result: true,
				expectedCalls: 0,
				exit: 1,
				updates: 0,
				error: '--dry-run cannot be combined with --update or --addArchive.'
			},
			{ argv: { service: 'crunchy', addArchive: true, s: 'TEST_SEASON' }, result: true, expectedCalls: 0, exit: undefined, updates: 1, archives: 1 },
			{ argv: { service: 'crunchy', downloadArchive: true }, result: false, expectedCalls: 1, exit: 1, updates: 1 },
			{ argv: { service: 'crunchy', downloadArchive: true }, result: true, expectedCalls: 2, exit: undefined, updates: 1 },
			{ argv: { service: 'crunchy', auth: true }, result: true, expectedCalls: 0, exit: 1, updates: 0, error: /now uses --device or --token/ },
			{ argv: { service: 'crunchy', username: 'legacy-user' }, result: true, expectedCalls: 0, exit: 1, updates: 0, error: /replace the sign-in options/ },
			{ argv: { service: 'crunchy', password: '' }, result: true, expectedCalls: 0, exit: 1, updates: 0, error: /replace the sign-in options/ },
			{ argv: { service: 'crunchy', password: 'entry-secret' }, result: true, expectedCalls: 0, exit: 1, updates: 0, error: /replace the sign-in options/ },
			{ argv: { service: 'crunchy', silentAuth: true }, result: true, expectedCalls: 0, exit: 1, updates: 0, error: /replace the sign-in options/ },
			{
				argv: { service: 'crunchy', auth: true, device: true },
				result: true,
				expectedCalls: 0,
				exit: 1,
				updates: 0,
				error: 'Choose only one of --device, --token, --auth, or --silentAuth.'
			},
			{ argv: { service: 'hidive', downloadArchive: true }, result: false, expectedCalls: 2, exit: 1, updates: 1 },
			{ argv: { service: 'adn', downloadArchive: true }, result: false, expectedCalls: 2, exit: undefined, updates: 1 },
			{ argv: { service: 'hidive', username: 'user', password: 'pass' }, result: true, expectedCalls: 1, exit: undefined, updates: 1 },
			{
				argv: { service: 'hidive', device: true, crunchyAuthExplicit: true },
				rawArgs: ['--service', 'hidive', '--device'],
				result: true,
				expectedCalls: 0,
				exit: 1,
				updates: 0,
				error: /For HIDIVE window sign-in, use --device api/
			}
		]) {
			logs.length = 0;
			const budgets = [];
			let calls = 0,
				updates = 0,
				archives = 0,
				makeCommands = 0,
				cfgReads = 0,
				cfgReadOnly;
			deviceSignInPending = !!scenario.deviceSignInPending;
			const fakeProcess = {
				env: {},
				argv: ['node', 'index', ...(scenario.rawArgs ?? ['--service', scenario.argv.service])],
				exitCode: undefined,
				exit: () => {
					throw new Error('unexpected exit');
				}
			};
			class Provider {
				constructor(_debug, budget, readOnly) {
					if (scenario.readOnly) assert.equal(readOnly, true);
					if (budget) budgets.push(budget);
				}
				async cli() {
					calls++;
					return scenario.result;
				}
			}
			compile(
				path.join(root, 'index.ts'),
				(id) => {
					if (id === './modules/module.crunchy-phone-runtime') return {};
					if (id === './modules/module.service-instance') return { claimServiceInstance: () => {} };
					if (id === './modules/module.working-dir') return { parseDataDirArgs: (args) => ({ args }), ensureDataRoot() {} };
					if (id === './modules/log') return { console: fakeConsole };
					if (id === './package.json') return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
					if (id === './modules/module.account-display') return accountDisplay;
					if (id === './modules/module.fork-display') return forkDisplay;
					// Keep exercising dormant ADN dispatch with a synthetic registry. The real CLI pause is covered in crunchy-status-import.
					if (id === './modules/module.args') {
						const cliServices = ['crunchy', 'hidive', 'adn'];
						return { cliServices, availableCliServices: cliServices, groupedDefaultConflicts: () => [] };
					}
					if (id === './modules/module.app-args')
						return {
							appArgv: () => scenario.argv,
							overrideArguments: () => {},
							updateUsage: 'Standalone update required',
							statusInvocation: (_raw, flag) =>
								(flag === '--update' ? scenario.updateStatus : flag === '--check-auth' ? scenario.authStatus : scenario.status) ?? 'none'
						};
					if (id === './modules/module.cfg-loader')
						return {
							loadCliCfg: () => ({}),
							isCRDeviceSignInPending: () => deviceSignInPending,
							loadCfg: (readOnly) => {
								cfgReads++;
								cfgReadOnly = readOnly;
								return { cli: {} };
							}
						};
					if (id === './modules/module.downloadArchive')
						return {
							makeCommand: () => (makeCommands++, ['first', 'second']),
							addToArchive: () => archives++
						};
					if (['./crunchy', './hidive', './adn'].includes(id)) return { default: Provider, __esModule: true };
					if (id === './modules/module.updater')
						return {
							default: async (force = false) => {
								assert.equal(force, scenario.updateStatus === 'valid');
								updates++;
							},
							__esModule: true
						};
					if (id === './modules/module.crunchy-device-auth') return deviceHelper;
					if (id === './modules/module.crunchy-cli-auth')
						return {
							cliInvocation: cliAuth.cliInvocation,
							crunchyCliAuthDecision: cliAuth.crunchyCliAuthDecision,
							leadingCliService: cliAuth.leadingCliService
						};
					throw new Error(`Unexpected index import ${id}`);
				},
				{ process: fakeProcess, global: { console: fakeConsole } }
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
			assert.equal(calls, scenario.expectedCalls, JSON.stringify(scenario.argv));
			if (scenario.cfgReads !== undefined) assert.equal(cfgReads, scenario.cfgReads);
			if (scenario.cfgReadOnly !== undefined) assert.equal(cfgReadOnly, scenario.cfgReadOnly);
			if (scenario.argv.service === 'crunchy' && calls === 2) {
				assert.equal(budgets.length, 2);
				assert.equal(budgets[0], budgets[1]);
			}
			assert.equal(fakeProcess.exitCode, scenario.exit);
			assert.equal(updates, scenario.updates);
			assert.equal(archives, scenario.archives ?? 0);
			if (scenario.deviceSignInPending) assert.equal(makeCommands, 0);
			if (scenario.warning)
				assert.deepEqual(
					logs.filter(([kind]) => kind === 'warn'),
					[['warn', scenario.warning]]
				);
			if (scenario.argv.password) assert(!logs.some(([, line]) => line.includes(scenario.argv.password)));
			if (scenario.error) {
				const errors = logs.filter(([kind]) => kind === 'error').map(([, message]) => message);
				assert.equal(errors.length, 1);
				assert.match(errors[0], scenario.error instanceof RegExp ? scenario.error : new RegExp(scenario.error.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
			}
		}
	});
	await test('device polling stops immediately on rate limit', async () => {
		let calls = 0,
			now = 0;
		const messages = [];
		const result = await deviceHelper.requestDeviceToken({
			authUrl: 'https://example.invalid/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: new AbortController().signal,
			debug: false,
			log: (s) => messages.push(s),
			now: () => now,
			sleep: async (ms) => {
				now += ms;
			},
			request: async () => (++calls === 1 ? jsonResponse({ user_code: 'A', device_code: 'B', expires_in: 300, interval: 500 }) : { ok: false, res: { status: 429 } })
		});
		assert.equal(result, undefined);
		assert.equal(calls, 2);
		assert(messages.some((message) => message.includes('Retry later')));
	});

	await test('shared transport prefers HTTP/2 for direct and proxied destinations', async () => {
		const agents = [],
			proxies = [],
			dispatched = [];
		let argv = { debug: true };
		const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
			if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
			if (id === './module.app-args') return { appArgv: () => argv };
			if (id === './log') return { console: fakeConsole };
			if (id === 'undici')
				return {
					Agent: class {
						constructor(options) {
							this.options = options;
							agents.push(this);
						}
					},
					ProxyAgent: class {
						constructor(options) {
							this.options = options;
							proxies.push(this);
						}
					},
					fetch: async (url, options) => {
						dispatched.push(options.dispatcher);
						return new Response('ok');
					}
				};
			throw new Error(`Unexpected transport import ${id}`);
		});
		const direct = new Req();
		await direct.getData('https://example.invalid/first');
		await direct.getData('https://example.invalid/second');
		assert.equal(agents.length, 1);
		assert.equal(dispatched[0], agents[0]);
		assert.equal(dispatched[1], agents[0]);
		same(agents[0].options, { connections: 16, connect: { preferH2: true }, allowH2: true });
		argv = { proxy: 'http://proxy.invalid:8080', debug: true };
		const proxy = new Req();
		await proxy.getData('https://example.invalid/direct');
		await proxy.getData('https://example.invalid/proxied', { useProxy: true });
		argv = { ...argv, proxyAll: true };
		await new Req().getData('https://example.invalid/proxied-by-config');
		assert.equal(dispatched[2], agents[0]);
		assert.equal(dispatched[3], proxies[0]);
		assert.equal(dispatched[4], proxies[1]);
		for (const proxyAgent of proxies) {
			same(proxyAgent.options, { uri: argv.proxy, connections: 16, allowH2: true, requestTls: { allowH2: true, preferH2: true } });
		}
	});
	await test('device refresh uses official auth and retained UA for profile CMS and playback', async () => {
		const { service, calls } = makeService({});
		const deviceUA = 'stored device agent';
		service.token = {
			auth_type: 'device',
			device_id: generatedDeviceId,
			device_name: 'ANDROIDTV (cdef)',
			device_type: 'ANDROIDTV',
			device_user_agent: deviceUA,
			refresh_token: 'old',
			expires: 0
		};
		service.signedCms = {};
		service.cfg.bin = { ffmpeg: 'ffmpeg' };
		api.basic_auth_token = Buffer.from('client:secret').toString('base64');
		api.crunchyDefHeader = { 'User-Agent': 'legacy agent', Cookie: 'legacy=fixture-only' };
		let persisted;
		stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = (token) => {
			persisted = { ...token };
			return true;
		};
		service.req.getData = async (url, options) => {
			calls.push({ url, options });
			if (url.endsWith('/auth/v1/token')) return { ok: true, res: { json: async () => ({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 }) } };
			if (url === 'profile') return successfulResponses.profile;
			if (url === 'cms') return successfulResponses.cms;
			throw new Error('captured playback');
		};
		assert.equal(await service.refreshToken(), true);
		assert.equal(calls[0].url, 'https://www.crunchyroll.com/auth/v1/token');
		assert.equal(calls[0].options.useProxy, true);
		assert.equal(calls[0].options.headers['User-Agent'], deviceUA);
		assert.equal(calls[0].options.headers.Accept, 'application/json');
		assert.equal(calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');
		assert.equal(calls[0].options.headers.Authorization, undefined);
		const form = new URLSearchParams(calls[0].options.body);
		assert.equal(form.get('client_id'), 'client');
		assert.equal(form.get('client_secret'), 'secret');
		assert.equal(form.get('device_id'), generatedDeviceId);
		assert.equal(form.get('device_name'), 'ANDROIDTV (cdef)');
		assert.equal(persisted.device_user_agent, deviceUA);
		assert.equal(service.token.device_user_agent, deviceUA);
		assert.equal(persisted.device_id, generatedDeviceId);
		assert.equal(persisted.device_name, 'ANDROIDTV (cdef)');
		assert.equal(service.token.device_id, generatedDeviceId);
		assert.equal(service.token.device_name, 'ANDROIDTV (cdef)');
		for (const call of calls.slice(1)) {
			assert.equal(call.options.headers['User-Agent'], deviceUA);
		}
		assert.equal(await service.downloadMediaList({ data: [{ mediaId: 'episode', playback: 'available' }] }, { vstream: 'androidtv', astream: 'androidtv' }), undefined);
		const playback = calls.at(-1);
		assert(calls.slice(0, -1).every((call) => call.options.requireHttp2 === true));
		assert.equal(playback.options.requireHttp2, undefined);
		assert(playback.url.includes('/play?queue=0'));
		assert.equal(playback.options.headers['User-Agent'], deviceUA);
		assert(
			calls.every(({ options }) => options.headers.Cookie === undefined),
			'TV refresh, account checks and playback omit legacy cookies'
		);
		assert.equal(api.crunchyDefHeader.Cookie, 'legacy=fixture-only');
	});
	await test('legacy native and web refresh keep their endpoints and user agents', async () => {
		const previous = { ...api };
		try {
			api.auth = 'https://beta-api.crunchyroll.com/auth/v1/token';
			api.basic_auth_token = Buffer.from('client:secret').toString('base64');
			api.crunchyAuthHeader = { Host: 'legacy', 'User-Agent': 'native' };
			api.crunchyWebAuthHeader = { 'User-Agent': 'web' };
			for (const mode of ['native', 'web']) {
				const { service, calls } = makeService({});
				service.token = { auth_type: mode, device_id: 'uuid', refresh_token: 'old', expires: 0 };
				service.req.getData = async (url, options) => {
					calls.push({ url, options });
					if (url === 'profile') return successfulResponses.profile;
					return { ok: true, res: { headers: { get: () => null }, json: async () => ({ access_token: 'a', refresh_token: 'b', expires_in: 3600 }) } };
				};
				service.getCMStoken = async () => true;
				assert.equal(await service.refreshToken(), true);
				assert.equal(calls[0].url, api.auth);
				assert.equal(calls[0].options.headers['User-Agent'], mode === 'web' ? phoneAuth.webAuthProfile('chrome', 'win32').userAgent : 'native');
			}
		} finally {
			for (const key of Object.keys(api)) delete api[key];
			Object.assign(api, previous);
		}
	});

	await test('eligible initiation failures use one warned beta attempt and pin polling to the issuer', async () => {
		for (const failure of [
			{ ok: false },
			{ ok: false, res: new Response('failure', { status: 503 }) },
			{ ok: false, res: new Response('<html>Cloudflare challenge cf-chl-test</html>', { status: 403 }) }
		]) {
			let now = 0;
			const calls = [],
				warnings = [],
				messages = [];
			const result = await deviceHelper.requestDeviceToken({
				authUrl: 'https://www.crunchyroll.com/auth/v1/token',
				fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: (s) => messages.push(s),
				warn: (s) => warnings.push(s),
				now: () => now,
				sleep: async (ms) => {
					now += ms;
				},
				request: async (url, options) => {
					calls.push({ url, options });
					if (calls.length === 1) return failure;
					if (calls.length === 2) return jsonResponse({ user_code: 'AbC', device_code: 'from-beta', expires_in: 300, interval: 500 });
					return jsonResponse({ access_token: 'a', refresh_token: 'r', expires_in: 300 });
				}
			});
			same(warnings, ['Using the alternate device authentication endpoint.']);
			assert.equal(calls.length, 3);
			assert(calls[0].url.includes('www.crunchyroll.com'));
			assert(calls[1].url.includes('beta-api.crunchyroll.com'));
			assert(calls[2].url.includes('beta-api.crunchyroll.com'));
			assert.equal(JSON.parse(calls[2].options.body).device_code, 'from-beta');
			assert.equal(result.device_auth_origin, 'api');
			assert(messages.includes('Enter Code: ABC'));
		}
	});
	await test('initiation denial, rate limit, malformed success and cancellation never fall back', async () => {
		for (const response of [
			new Response('Forbidden', { status: 403 }),
			new Response('{"error":"invalid_client"}', { status: 401 }),
			new Response('rate limit', { status: 429 }),
			new Response('{"bad":true}', { status: 200 })
		]) {
			let calls = 0,
				warnings = 0;
			await deviceHelper.requestDeviceToken({
				authUrl: 'https://www.crunchyroll.com/auth/v1/token',
				fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: () => {},
				warn: () => warnings++,
				request: async () => {
					calls++;
					return { ok: response.ok, res: response };
				}
			});
			assert.equal(calls, 1);
			assert.equal(warnings, 0);
		}
		const controller = new AbortController();
		let calls = 0,
			warnings = 0;
		await deviceHelper.requestDeviceToken({
			authUrl: 'https://www.crunchyroll.com/auth/v1/token',
			fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: controller.signal,
			debug: false,
			log: () => {},
			warn: () => warnings++,
			request: async () => {
				calls++;
				controller.abort();
				return { ok: false };
			}
		});
		assert.equal(calls, 1);
		assert.equal(warnings, 0);
	});
	await test('timed-out initial request uses a fresh fallback abort signal', async () => {
		let timer,
			calls = 0;
		const signals = [],
			warnings = [];
		const helper = compile(path.join(root, 'modules/module.crunchy-device-auth.ts'), requireDeviceDeps, {
			setTimeout: (fn) => {
				timer = fn;
				return 1;
			},
			clearTimeout: () => {}
		});
		await helper.requestDeviceToken({
			authUrl: 'https://www.crunchyroll.com/auth/v1/token',
			fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
			headers: {},
			deviceId: 'uuid',
			signal: new AbortController().signal,
			debug: false,
			log: () => {},
			warn: (s) => warnings.push(s),
			request: async (url, options) => {
				calls++;
				signals.push(options.signal);
				if (calls === 1)
					return new Promise((resolve) => {
						options.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
						timer();
					});
				assert.equal(options.signal.aborted, false);
				return { ok: false, res: new Response('denied', { status: 403 }) };
			}
		});
		assert.equal(calls, 2);
		assert.notEqual(signals[0], signals[1]);
		assert.equal(warnings.length, 1);
	});
	await test('a saved beta TV session refreshes on www and persists the new token before CMS failure', async () => {
		const { service, calls } = makeService({});
		logs.length = 0;
		service.token = { auth_type: 'device', device_id: 'uuid', device_user_agent: 'saved UA', device_auth_origin: 'api', refresh_token: 'old', expires: 0 };
		api.basic_auth_token = Buffer.from('client:secret').toString('base64');
		let saved;
		stubs['./modules/module.cfg-loader'].saveCRTokenAtomic = (token) => {
			saved = { ...token };
			return true;
		};
		service.req.getData = async (url, options) => {
			calls.push({ url, options });
			if (url === 'profile') return successfulResponses.profile;
			return jsonResponse({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600 });
		};
		service.getCMStoken = async () => false;
		assert.equal(await service.refreshToken(), false);
		assert.deepEqual(
			calls.map(({ url }) => url),
			['https://www.crunchyroll.com/auth/v1/token', 'profile']
		);
		assert.equal(new URLSearchParams(calls[0].options.body).get('device_id'), 'uuid');
		assert.equal(new URLSearchParams(calls[0].options.body).get('refresh_token'), 'old');
		assert.equal(saved.refresh_token, 'rotated');
		assert.equal(saved.device_auth_origin, 'www');
		for (const oldOrigin of ['api', 'https://unexpected.invalid']) {
			calls.length = 0;
			service.token.expires = 0;
			service.token.device_auth_origin = oldOrigin;
			service.req.getData = async (url, options) => {
				calls.push({ url, options });
				return { ok: false, res: new Response('denied', { status: 403 }) };
			};
			assert.equal(await service.refreshToken(), false);
			assert.deepEqual(
				calls.map(({ url }) => url),
				['https://www.crunchyroll.com/auth/v1/token']
			);
		}
	});

	await test('a timed-out TV refresh keeps the saved login and sends no fallback request', async () => {
		const original = deviceHelper.deviceAuthAttempt;
		const calls = [];
		deviceHelper.deviceAuthAttempt = async (_request, url) => {
			calls.push(url);
			return { timedOut: true, cancelled: false, result: { ok: false } };
		};
		try {
			const { service } = makeService({});
			const old = { auth_type: 'device', device_id: 'uuid', refresh_token: 'old', expires: 0 };
			service.token = old;
			logs.length = 0;
			assert.equal(await service.refreshToken(), false);
			assert.deepEqual(calls, ['https://www.crunchyroll.com/auth/v1/token']);
			assert.equal(service.token, old);
			assert(logs.some(([, line]) => line.includes('Saved login was retained')));
			assert(!logs.some(([, line]) => /sign in again|revoked/i.test(line)));
		} finally {
			deviceHelper.deviceAuthAttempt = original;
		}
	});

	await test('actual transport body-read errors preserve terminal status and never trigger fallback', async () => {
		for (const status of [429, 401, 200]) {
			let calls = 0;
			const warnings = [];
			const { Req } = compile(path.join(root, 'modules/module.fetch.ts'), (id) => {
				if (id === './module.cfg-loader') return { loadCfg: () => ({ cli: {} }) };
				if (id === './module.app-args') return { appArgv: () => ({}) };
				if (id === './log') return { console: fakeConsole };
				if (id === 'undici')
					return {
						Agent: class {},
						ProxyAgent: class {},
						fetch: async () => {
							calls++;
							return {
								ok: status === 200,
								status,
								statusText: 'test',
								clone: () => ({
									text: async () => {
										throw new Error('body failed');
									},
									arrayBuffer: async () => {
										throw new Error('body failed');
									}
								})
							};
						}
					};
				throw new Error(`Unexpected transport import ${id}`);
			});
			const req = new Req();
			const result = await deviceHelper.requestDeviceToken({
				authUrl: 'https://www.crunchyroll.com/auth/v1/token',
				fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: () => {},
				warn: (s) => warnings.push(s),
				request: req.getData.bind(req)
			});
			assert.equal(result, undefined);
			assert.equal(calls, 1);
			assert.equal(warnings.length, 0);
		}
	});
	await test('timeout after terminal response preserves status for initiation and refresh', async () => {
		for (const status of [429, 401, 200]) {
			let timer,
				calls = 0;
			const warnings = [];
			const helper = compile(path.join(root, 'modules/module.crunchy-device-auth.ts'), requireDeviceDeps, {
				setTimeout: (fn) => {
					timer = fn;
					return 1;
				},
				clearTimeout: () => {}
			});
			await helper.requestDeviceToken({
				authUrl: 'https://www.crunchyroll.com/auth/v1/token',
				fallbackAuthUrl: 'https://beta-api.crunchyroll.com/auth/v1/token',
				headers: {},
				deviceId: 'uuid',
				signal: new AbortController().signal,
				debug: false,
				log: () => {},
				warn: (s) => warnings.push(s),
				request: async () => {
					calls++;
					return {
						ok: status === 200,
						res: {
							status,
							clone: () => ({
								arrayBuffer: async () => {
									timer();
									throw new Error('timeout');
								}
							})
						}
					};
				}
			});
			assert.equal(calls, 1);
			assert.equal(warnings.length, 0);
			const original = deviceHelper.deviceAuthAttempt;
			deviceHelper.deviceAuthAttempt = async () => {
				calls++;
				return { timedOut: true, cancelled: false, result: { ok: false, res: { status, json: async () => ({}) } } };
			};
			try {
				const { service } = makeService({});
				service.token = { auth_type: 'device', refresh_token: 'old', device_id: 'uuid', expires: 0 };
				calls = 0;
				logs.length = 0;
				assert.equal(await service.refreshToken(), false);
				assert.equal(calls, 1);
				assert(!logs.some(([kind, line]) => kind === 'warn' && line.includes('beta API fallback')));
			} finally {
				deviceHelper.deviceAuthAttempt = original;
			}
		}
	});

	output.log(`1..${passed}`);
} finally {
	removeFixture(work);
}
