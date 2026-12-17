import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import { require as requireTs } from 'tsx/cjs/api';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { format } from 'node:util';
import output from 'node:console';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { Response } from 'undici';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function compile(file) {
	const source = fs.readFileSync(path.join(root, file), 'utf8');
	return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
}
const code = compile('hidive.ts');
const settings = {};
vm.runInNewContext(compile('modules/module.api-urls.ts'), { exports: settings });
const apiBase = settings.api.hd_new_api;
assert.equal(apiBase, 'https://hidive.api.onvesper.com/api');
const key = 'synthetic-api-key';
const secrets = [key, 'synthetic-password', 'synthetic-auth', 'synthetic-refresh'];
const notice = 'An AniDL maintainer needs to update hd_new_apiKey.';

function fixture(apiKey, responses, token = { authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh' }, workingDir) {
	const logs = [];
	const logLevels = [];
	const requests = [];
	const saves = [];
	const waits = [];
	const fakeConsole = Object.fromEntries(
		['log', 'info', 'warn', 'error', 'debug'].map((name) => [
			name,
			(...args) => {
				logLevels.push(name);
				logs.push(
					typeof args[0] === 'string' && args[0].includes('%s') ? format(...args) : args.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')
				);
			}
		])
	);
	const cliOptions = { checkStatus: true };
	const stubs = {
		'./modules/module.account-display': requireTs('../modules/module.account-display.ts', import.meta.url),
		'./modules/module.fork-display': { displayVersion: () => 'fixture' },
		'node:timers/promises': { setTimeout: async (milliseconds) => waits.push([milliseconds, requests.length]) },
		'./modules/log': { console: fakeConsole },
		path,
		'./modules/module.app-args': { appArgv: () => cliOptions },
		'./modules/module.account-rate-limits': requireTs('../modules/module.account-rate-limits.ts', import.meta.url),
		'./modules/module.http-rate-limit': requireTs('../modules/module.http-rate-limit.ts', import.meta.url),
		'./modules/module.working-indicator': {
			WorkingIndicator: class {
				start() {}
				stop() {}
			}
		},
		'./modules/module.cfg-loader': {
			cfgDir: workingDir && path.join(workingDir, 'config'),
			loadCfg: () => ({ cli: {} }),
			loadNewHDToken: () => token,
			loadNewHDSessions: () => ({ active: token.auth_type ?? 'api', sessions: { [token.auth_type ?? 'api']: token } }),
			saveNewHDToken: (value) => saves.push(value)
		},
		'./modules/module.api-urls': { api: { hd_new_api: apiBase, hd_new_apiKey: apiKey, hd_new_version: 'test' } },
		'./modules/module.fetch': {
			requestPreview: new AsyncLocalStorage(),
			Req: class {
				async getData(url, options) {
					requests.push({ url, ...options, headers: { ...options.headers } });
					// Model the shared transport's debug/error output if suppression is absent.
					if (!options.quietDebug) fakeConsole.debug(options, 'synthetic-password', key);
					assert(responses.length, 'Unexpected extra HIDIVE request');
					return responses.shift();
				}
			}
		}
	};
	const exports = {};
	const module = { exports };
	vm.runInNewContext(
		code,
		{
			exports,
			module,
			require: (id) => stubs[id] ?? {},
			process,
			Buffer,
			URL,
			URLSearchParams,
			AbortController: globalThis.AbortController,
			AbortSignal: globalThis.AbortSignal
		},
		{ filename: 'hidive.ts' }
	);
	return { service: new module.exports.default(true), logs, logLevels, requests, saves, waits, cliOptions, stubs };
}
const failure = (status, body = '') => ({ ok: false, res: new Response(body, { status }) });
const success = (body = {}, status = 200) => ({ ok: true, res: new Response(JSON.stringify(body), { status }) });
const expired = () => failure(401, '{"error":"invalid_token"}');
const renewed = (status = 200) => success({ authorisationToken: 'synthetic-renewed', refreshToken: 'synthetic-renewed-refresh' }, status);
const paths = (f) =>
	f.requests.map(({ url }) => {
		assert(url.startsWith(apiBase + '/'));
		return url.slice(apiBase.length);
	});
const refresh = '/v2/token/refresh';
const guest = '/v2/login/guest/checkin';
const init = '/v1/init/';
const season = '/v4/example';
const location = '/v3/i18n/country-codes';
const country = (callerCountryCode) => success({ callerCountryCode, countryCodes: ['AU', 'NZ'] });

{
	const hit = (id, name, seasonsCount, type = 'VOD_SERIES') => ({ id, name, type, seasonsCount });
	const hitPage = () =>
		success({
			results: [
				{ hits: [hit(501, 'Fixture episode', 0, 'VOD_VIDEO')] },
				{ hits: [hit(101, 'Two seasons', 2), hit(102, 'Missing', 1), hit(103, 'Partial', 2), hit(101, 'Repeat hit', 2), hit(104, 'Different series response', 1)] }
			]
		});
	const page = (id, seasons, moreDataAvailable = false, lastSeen = 0) => success({ id, seasons, paging: { moreDataAvailable, lastSeen } });
	const first = { id: 201, title: 'First season' };
	const second = { id: 202, seasonNumber: 2 };
	const allHits = ['101', '102', '103', '101', '104'];
	const guestToken = { authorisationToken: 'synthetic-catalogue-guest' };
	const f = fixture(
		key,
		[
			hitPage(),
			success(guestToken, 201),
			page(101, [first], true, 201),
			page(101, [first, second]),
			failure(404),
			page(103, [{ id: 204, title: 'Verified partial season' }], true, 204),
			page(103, [], true, 204),
			page(999, [{ id: 205, title: 'Wrong parent' }])
		],
		{}
	);
	Object.assign(f.cliOptions, { checkStatus: false, dryRun: true, search: 'Fixture search', page: 2 });
	await f.service.cli();
	const [algolia, ...metadata] = f.requests;
	assert.match(algolia.url, /\.algolia\.net\//);
	assert.equal(algolia.headers.Authorization, undefined);
	assert(JSON.parse(algolia.body).requests.every(({ params }) => new URLSearchParams(params).get('page') === '1'));
	const facets = ({ body }) => JSON.parse(body).requests.map(({ params }) => JSON.parse(new URLSearchParams(params).get('facetFilters'))[0]);
	assert.deepEqual(facets(algolia), ['type:LIVE_EVENT', 'type:VOD_VIDEO', 'type:VOD_PLAYLIST', 'type:VOD_SERIES']);
	assert.deepEqual(
		metadata.map(({ url }) => url.slice(apiBase.length)),
		[
			guest,
			'/v4/series/101?rpp=20',
			'/v4/series/101?rpp=20&lastSeen=201',
			'/v4/series/102?rpp=20',
			'/v4/series/103?rpp=20',
			'/v4/series/103?rpp=20&lastSeen=204',
			'/v4/series/104?rpp=20'
		]
	);
	assert.equal(metadata[0].method, 'POST');
	assert.equal(metadata[0].headers.Authorization, undefined);
	assert(
		metadata.every(({ useProxy }) => !useProxy),
		'all catalogue requests follow the search proxy policy'
	);
	assert(metadata.slice(1).every(({ method, headers }) => method === 'GET' && headers.Authorization === 'Bearer synthetic-catalogue-guest'));
	assert(f.logs.some((line) => line.startsWith('[E.501]')));
	assert(f.logs.some((line) => line.startsWith('[Z.101]')));
	assert.equal(f.logs.filter((line) => line === '  [S.201] First season').length, 2);
	assert(f.logs.includes('  [S.202] Season 2'));
	assert(f.logs.includes('  [S.204] Verified partial season'));
	assert(f.logs.includes('  Season list incomplete.'));
	assert.equal(f.logs.filter((line) => line === '  Season IDs unavailable.').length, 2);
	assert(!f.logs.some((line) => line.includes('[S.205]')));
	assert.equal(f.saves.length, 0);

	const gui = fixture(key, [hitPage()], {});
	const compact = await gui.service.doSearch({ search: 'Fixture search' });
	assert.deepEqual(
		Array.from(compact.value, (item) => item.id),
		allHits
	);
	assert.equal(gui.requests.length, 1, 'GUI search keeps series-only results without metadata lookups');
	assert.deepEqual(facets(gui.requests[0]), facets(algolia));
	assert(!gui.logs.some((line) => line.startsWith('  [S.')));
	for (const [type, facet] of [
		['video', 'VOD_VIDEO'],
		['playlist', 'VOD_PLAYLIST'],
		['live_event', 'LIVE_EVENT'],
		['series', 'VOD_SERIES']
	]) {
		const responses = [success({ results: [{ hits: [hit(501, 'Fixture hit', 0, facet)] }] })];
		if (type === 'series') responses.push(success(guestToken, 201), page(501, [first]));
		const filtered = fixture(key, responses, {});
		assert.equal((await filtered.service.doSearch({ search: 'Title & test', 'search-type': type }, true)).isOk, true);
		assert.equal(filtered.requests.length, type === 'series' ? 3 : 1);
		assert.deepEqual(facets(filtered.requests[0]), ['type:' + facet]);
		assert.equal(new URLSearchParams(JSON.parse(filtered.requests[0].body).requests[0].params).get('query'), 'Title & test');
	}
	const invalid = fixture(key, [], {});
	assert.equal((await invalid.service.doSearch({ search: 'Invalid', 'search-type': 'movie_listing' }, true)).isOk, false);
	assert.equal(invalid.requests.length, 0);

	for (const debug of [false, true]) {
		const hits = [hit(105, 'Split season', 2), hit(106, 'Empty catalogue', 1), hit(107, 'No seasons', 0)];
		const complete = fixture(key, [success({ results: [{ hits }] }), success(guestToken, 201), page(105, [first], false, first.id), page(106, []), page(107, [])], {});
		complete.service.debug = debug;
		await complete.service.doSearch({ search: 'Fixture search' }, true);
		assert(complete.logs.includes('[Z.105] Split season (2 Seasons)'));
		assert(complete.logs.includes('[Z.106] Empty catalogue (1 Season)'));
		assert.deepEqual(
			complete.logs.filter((line) => line.startsWith('  ')),
			['  [S.201] First season', '  HIDIVE returned 1 of 2 advertised seasons.', '  HIDIVE returned 0 of 1 advertised season.', '  No seasons found.']
		);
		assert.deepEqual(
			complete.requests.slice(1).map(({ url }) => url.slice(apiBase.length)),
			[guest, '/v4/series/105?rpp=20', '/v4/series/106?rpp=20', '/v4/series/107?rpp=20']
		);

		const limited = fixture(key, [hitPage(), success(guestToken, 201), page(101, [first], true, 201), failure(429)], {});
		limited.service.debug = debug;
		const partial = await limited.service.doSearch({ search: 'Fixture search' }, true);
		assert.deepEqual(
			Array.from(partial.value, (item) => item.id),
			allHits
		);
		assert.deepEqual(
			limited.requests.slice(1).map(({ url }) => url.slice(apiBase.length)),
			[guest, '/v4/series/101?rpp=20', '/v4/series/101?rpp=20&lastSeen=201']
		);
		assert(limited.logs.includes('  [S.201] First season'));
		assert(limited.logs.includes('  Season list incomplete.'));
		assert(!limited.logs.some((line) => line.includes('advertised seasons')));
		assert.equal(limited.saves.length, 0);
	}
}

{
	const api = { auth_type: 'api', authorisationToken: 'fixture-api-start', refreshToken: 'fixture-api-refresh' };
	const web = {
		auth_type: 'web',
		authorisationToken: 'fixture-web-start',
		refreshToken: 'fixture-web-refresh',
		web_auth_profile: { deviceType: 'Firefox on Linux', userAgent: 'fixture-firefox' }
	};
	const f = fixture(
		key,
		[
			success({ authorisationToken: 'fixture-new-api' }),
			success({ name: { fullName: 'Fixture One' }, contactEmail: 'one@example.invalid' }),
			country('AU'),
			success({ authentication: { authorisationToken: 'fixture-new-web' } }),
			success({ contactEmail: 'two@example.invalid' }),
			country('NZ')
		],
		api
	);
	Object.assign(f.cliOptions, { checkStatus: false, checkAuth: true });
	f.stubs['./modules/module.cfg-loader'].loadNewHDSessions = () => ({ active: 'api', sessions: { api, web } });
	assert.equal(await f.service.cli(), false);
	assert.deepEqual(paths(f), [refresh, '/v2/user/profile', '/v3/i18n/country-codes', init, '/v2/user/profile', '/v3/i18n/country-codes']);
	assert.deepEqual(
		f.requests.map(({ headers }) => headers['User-Agent']),
		['undici', 'undici', 'undici', 'fixture-firefox', 'fixture-firefox', 'fixture-firefox']
	);
	assert.equal(f.requests[1].headers.Authorization, 'Bearer fixture-new-api');
	assert.equal(f.requests[4].headers.Authorization, 'Bearer fixture-new-web');
	assert.deepEqual(
		f.requests.filter(({ url }) => url.endsWith(location)).map(({ useProxy, headers }) => [useProxy, headers.Authorization]),
		[
			[true, 'Bearer fixture-new-api'],
			[true, 'Bearer fixture-new-web']
		]
	);
	assert(f.logs.includes('Refreshing HIDIVE API session...'));
	assert(f.logs.includes('API: Valid (refreshed)'));
	assert(f.logs.includes('USER: one@example.invalid'));
	assert(!f.logs.join(' ').includes('Fixture One') && !JSON.stringify(f.saves).includes('Fixture One'));
	assert.deepEqual(f.logs.slice(f.logs.indexOf('API: Valid (refreshed)') + 1, f.logs.indexOf('Refreshing HIDIVE Web session...') + 1), ['', 'Refreshing HIDIVE Web session...']);
	assert(f.logs.includes('Web: Valid (refreshed)'));
	assert(f.logs.includes('Android: Not present. Sign in with `anidl --service hidive --device android`.'));
	assert(f.logs.includes('Android TV: Not present. Sign in with `anidl --service hidive --device androidtv`.'));
	assert(!f.logs.some((line) => line.startsWith('HIDIVE session:')));
	assert(f.logs.includes('USER: two@example.invalid'));
	assert.deepEqual(
		f.logs.filter((line) => line.includes('Your Country:')),
		['Your Country: AU', 'Your Country: NZ']
	);
	assert(!JSON.stringify(f.saves).includes('fixture-private'));
	assert(!f.logs.some((line) => line.includes('****')));
}
{
	const token = { auth_type: 'api', authorisationToken: 'fixture-mask-1234', refreshToken: 'fixture-ref' };
	const f = fixture(key, [success({}), country(undefined)], token);
	assert.deepEqual(await Promise.all([f.service.showAccount(f.service.accountClient), f.service.showAccount(f.service.accountClient)]), [true, true]);
	assert.deepEqual(paths(f), ['/v2/user/profile', '/v3/i18n/country-codes']);
	assert(!f.logs.some((line) => line.includes('USER:') || line.includes('1234')));
	assert(!f.logs.join(' ').includes(token.authorisationToken));
}
{
	const api = { auth_type: 'api', authorisationToken: 'fixture-api-abv4', refreshToken: 'fixture-ref' };
	const web = { ...api, auth_type: 'web', web_auth_profile: { userAgent: 'fixture-firefox', deviceType: 'Firefox on macOS' } };
	const f = fixture(key, [failure(429)], api);
	Object.assign(f.cliOptions, { checkStatus: false, checkAuth: true });
	f.stubs['./modules/module.cfg-loader'].loadNewHDSessions = () => ({ active: 'web', sessions: { api, web } });
	assert.equal(await f.service.cli(), false);
	assert.deepEqual(paths(f), [refresh]);
	assert(f.logs.includes('API: Unverified (refresh returned HTTP 429)'));
	assert(f.logs.includes('Web: Unverified (skipped after HTTP 429)'));
	assert(!f.logs.some((line) => line.includes('abv4') || line.includes('USER:')));
}
{
	const account_info = { email: 'cached@example.invalid', country: 'AU' };
	const saved = { authorisationToken: 'fixture-user', refreshToken: 'fixture-refresh', account_info };
	for (const code of ['AU', 'NZ', undefined]) {
		const f = fixture(key, [code ? country(code) : failure(503)], saved);
		assert(await f.service.showAccount(f.service.accountClient));
		assert.deepEqual(paths(f), [location]);
		assert(f.logs.includes('USER: cached@example.invalid'));
		assert.deepEqual(
			f.logs.filter((line) => line.startsWith('Your Country:')),
			code ? [`Your Country: ${code}`] : []
		);
		assert.equal(f.saves.length, 0);
		assert.equal(saved.account_info.country, 'AU');
	}
}
for (const type of ['api', 'web']) {
	const token = {
		auth_type: type,
		authorisationToken: 'fixture-active-token',
		refreshToken: 'fixture-active-refresh',
		...(type === 'web' && { web_auth_profile: { deviceType: 'Chrome on Windows', userAgent: 'fixture-browser' } })
	};
	const body = { authorisationToken: 'fixture-refreshed-token' };
	const f = fixture(key, [success(type === 'web' ? { authentication: body } : body), success({ name: { fullName: 'Fixture Viewer' } }), failure(503)], token);
	Object.assign(f.cliOptions, { checkAuth: true, checkStatus: false });
	f.service.debug = false;
	assert.equal(await f.service.cli(), false);
	assert.deepEqual(paths(f), [type === 'web' ? init : refresh, '/v2/user/profile', '/v3/i18n/country-codes']);
	assert(f.logs.includes((type === 'web' ? 'Web' : 'API') + ': Valid (refreshed)'));
	assert(f.logs.some((line) => line.startsWith((type === 'web' ? 'API' : 'Web') + ': Not present')));
	assert(!f.logs.some((line) => /USER:|Your Country:|Fixture Viewer/.test(line)));
	assert(!f.logs.some((line) => line.includes('HIDIVE session:')));
}
{
	const f = fixture(key, []);
	f.stubs['./modules/module.cfg-loader'].loadNewHDSessions = (strict) => {
		assert.equal(strict, true);
		throw Error('fixture-invalid');
	};
	Object.assign(f.cliOptions, { checkAuth: true, checkStatus: false });
	assert.equal(await f.service.cli(), false);
	for (const label of ['API', 'Web', 'Android', 'Android TV']) assert(f.logs.includes(label + ': Unverified (cannot read saved sign-ins)'));
	assert.equal(f.requests.length, 0);
}
for (const stage of ['profile', 'location']) {
	const api = { authorisationToken: 'fixture-current', refreshToken: 'fixture-refresh' };
	const web = { ...api, auth_type: 'web', web_auth_profile: { userAgent: 'fixture-web' } };
	const f = fixture(key, [renewed(), ...(stage === 'location' ? [success({ contactEmail: 'viewer@example.invalid' })] : []), failure(429)], api);
	f.stubs['./modules/module.cfg-loader'].loadNewHDSessions = () => ({ active: 'web', sessions: { web, api } });
	Object.assign(f.cliOptions, { checkAuth: true, checkStatus: false });
	assert.equal(await f.service.cli(), false);
	assert(f.logs.includes(stage === 'profile' ? 'API: Unverified (profile returned HTTP 429)' : 'API: Valid (refreshed)'));
	assert(f.logs.includes('Web: Unverified (skipped after HTTP 429)'));
	assert(!paths(f).includes(init));
}
for (const profileFailure of [
	() => failure(503),
	() => ({ ok: false, error: { name: 'TimeoutError' } }),
	() => ({ ok: true, res: new Response('invalid JSON') }),
	() => success({}),
	() => success({ error: 'service unavailable' })
]) {
	for (const unverified of ['api', 'web', 'both']) {
		const slot = (auth_type) => ({
			auth_type,
			authorisationToken: `${auth_type}-before`,
			refreshToken: `${auth_type}-refresh`,
			...(auth_type === 'web' && { web_auth_profile: { userAgent: 'fixture-firefox' } })
		});
		const active = unverified === 'api' ? 'api' : 'web';
		const store = { active, sessions: { api: slot('api'), web: slot('web') } };
		const isInvalid = (type) => unverified === 'both' || unverified === type;
		const responses = ['api', 'web'].flatMap((type) => {
			const renewed = { authorisationToken: `${type}-after` };
			return [
				success(type === 'api' ? renewed : { authentication: renewed }),
				...(isInvalid(type) ? [profileFailure()] : [success({ name: { fullName: 'Fixture Viewer' } }), country('NZ')])
			];
		});
		const f = fixture(key, responses, store.sessions[active]);
		Object.assign(f.cliOptions, { checkStatus: false, checkAuth: true });
		const cfg = f.stubs['./modules/module.cfg-loader'];
		cfg.loadNewHDSessions = () => store;
		cfg.saveNewHDToken = (value, expected) => {
			assert.equal(store.sessions[value.auth_type], expected, 'Renewal writes only the credential generation that was checked');
			store.sessions[value.auth_type] = value;
			return true;
		};
		assert.equal(await f.service.cli(), false);
		assert.equal(responses.length, 0);
		assert.equal(store.active, active);
		assert.deepEqual(
			paths(f),
			['api', 'web'].flatMap((type) => [type === 'api' ? refresh : init, '/v2/user/profile', ...(isInvalid(type) ? [] : [location])])
		);
		for (const [type, label] of [
			['api', 'API'],
			['web', 'Web']
		]) {
			const outcome = f.logs.find((line) => line.startsWith(`${label}:`));
			assert.match(outcome, isInvalid(type) ? /Unverified \(.*profile/ : /Valid \(refreshed\)/);
			assert.equal(store.sessions[type].refreshToken, `${type}-refresh`);
		}
	}
}
for (const missing of [undefined, '', '  ']) {
	const f = fixture(missing, []);
	assert.equal((await f.service.apiReq('/v2/login', { password: 'synthetic-password' })).ok, false);
	assert.deepEqual(f.logs, [notice]);
	assert.equal(f.requests.length, 0);
}
for (const [apiKey, responses, count] of [
	[undefined, [], 0],
	[key, [failure(401, '{"code":"invalid_api_key"}')], 1]
]) {
	const token = { authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh' };
	const f = fixture(apiKey, responses, token);
	assert.equal(await f.service.refreshToken(), 'invalid-api-key');
	assert.equal(f.requests.length, count);
	assert.equal(f.saves.length, 0);
	assert.deepEqual(token, { authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh' });
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
	assert(!f.logs.some((line) => line.includes('reinitializing session')));
	assert(secrets.every((secret) => !f.logs.join('\n').includes(secret)));
}
{
	const f = fixture(key, [failure(401, '{"code":"invalid_session"}'), failure(403, '{"code":"invalid_api_key"}')]);
	assert.equal((await f.service.apiReq('/v4/example', '', 'auth', 'GET')).appKeyInvalid, true);
	assert.equal(f.requests.length, 2);
	assert.equal(f.saves.length, 0);
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
	assert(!f.logs.some((line) => line.includes('reinitializing session') || line.includes('Failed to refresh token')));
}
{
	const f = fixture(undefined, [], {});
	assert.equal((await f.service.doAuth({ username: 'synthetic-user', password: 'synthetic-password' })).isOk, false);
	assert.equal(f.requests.length, 0);
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
}
for (const [status, body] of [
	[403, '<html>challenge</html>'],
	[429, '{"error":"rate_limit"}'],
	[500, 'synthetic-api-key synthetic-password']
]) {
	const f = fixture(key, [failure(status, body)]);
	assert.equal((await f.service.apiReq('/v2/login', { password: 'synthetic-password' })).ok, false);
	assert(!f.logs.includes(notice), `HTTP ${status} must not be classified as a bad key`);
	assert.equal(f.requests[0].quietDebug, true);
	assert.equal(f.requests[0].traceHttp, true);
	assert(secrets.every((secret) => !f.logs.join('\n').includes(secret)));
}
for (const body of ['{"code":"invalid_api_key"}', '{"error":"invalid_api_key"}', '{"error":{"code":"invalid_api_key"}}']) {
	const f = fixture(key, [failure(403, body)]);
	assert.equal((await f.service.apiReq('/v2/login')).ok, false);
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
}
{
	const f = fixture(key, [failure(401, '{"code":"invalid_api_key"}')]);
	assert.equal((await f.service.apiReq('/v4/example', '', 'auth', 'GET')).ok, false);
	assert.equal(f.requests.length, 1);
	assert.deepEqual(f.waits, []);
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
}
for (const status of [429, 500, 503]) {
	const f = fixture(key, [failure(status, '{"code":"invalid_api_key"}')]);
	await f.service.apiReq('/v2/login');
	assert(!f.logs.includes(notice));
}
for (const body of ['{"message":"invalid_api_key"}', '{"code":"invalid_session","message":"invalid_api_key"}', '{"code":"invalid_api_key_extra"}']) {
	const f = fixture(key, [failure(403, body)]);
	await f.service.apiReq('/v2/login');
	assert(!f.logs.includes(notice));
}
{
	const f = fixture(key, [expired(), renewed(), failure(403, 'synthetic-api-key synthetic-password')]);
	assert.equal((await f.service.apiReq('/v4/example', '', 'auth', 'GET')).ok, false);
	assert.deepEqual(paths(f), [season, refresh, season]);
	assert(f.requests.every((request) => request.quietDebug && request.traceHttp));
	assert(!f.logs.includes(notice));
	assert(secrets.every((secret) => !f.logs.join('\n').includes(secret)));
}
{
	const f = fixture(key, [expired(), renewed(), failure(401, '{"code":"invalid_api_key"}')]);
	assert.equal((await f.service.apiReq('/v4/example', '', 'auth', 'GET')).ok, false);
	assert.deepEqual(paths(f), [season, refresh, season]);
	assert.deepEqual(f.waits, []);
	assert.equal(f.logs.filter((line) => line === notice).length, 1);
}
{
	const f = fixture(key, [expired(), renewed(), success()]);
	assert.equal((await f.service.apiReq('/v4/example', '', 'auth', 'GET')).ok, true);
	assert.deepEqual(paths(f), [season, refresh, season]);
	assert.deepEqual(f.waits, []);
	assert.equal(f.requests[2].headers.Authorization, 'Bearer synthetic-renewed');
	const refreshNotice = f.logs.indexOf('Refreshing HIDIVE API session...');
	assert(refreshNotice >= 0);
	assert.equal(f.logLevels[refreshNotice], 'info');
	assert(!f.logLevels.includes('warn'));
}
{
	const claim = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
	const f = fixture(key, [renewed(), success()], { authorisationToken: `fixture.${claim}.signature`, refreshToken: 'synthetic-refresh' });
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, true);
	assert.deepEqual(paths(f), [refresh, season]);
	assert.equal(f.logLevels[f.logs.indexOf('Refreshing HIDIVE API session...')], 'info');
	assert.equal(f.requests[1].headers.Authorization, 'Bearer synthetic-renewed');
	assert.deepEqual(f.waits, []);
}
{
	const f = fixture(key, [{ ok: false, error: { message: 'synthetic-password synthetic-api-key' } }]);
	assert.equal((await f.service.apiReq('/v2/login')).ok, false);
	assert(!f.logs.includes(notice));
	assert(secrets.every((secret) => !f.logs.join('\n').includes(secret)));
}
// A second 401 can come from the refresh itself or from replaying the original request.
{
	const f = fixture(key, [expired(), expired(), expired(), expired(), expired(), renewed(), success()]);
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, false);
	assert.deepEqual(paths(f), [season, refresh, refresh]);
	assert.deepEqual(f.waits, [[1000, 2]]);
	assert.equal(f.saves.length, 0);
	assert.equal(f.logs.filter((line) => line.includes('after two recovery attempts')).length, 1);
	assert.equal(f.logLevels[f.logs.indexOf('Retrying HIDIVE session recovery in 1 second.')], 'warn');
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, true);
	assert.deepEqual(paths(f).slice(3), [season, refresh, refresh, season]);
	assert.deepEqual(f.waits, [
		[1000, 2],
		[1000, 5]
	]);
	assert.equal(f.requests[6].headers.Authorization, 'Bearer synthetic-renewed');
}
{
	const f = fixture(key, [expired(), renewed(), expired(), renewed(), expired()]);
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, false);
	assert.deepEqual(paths(f), [season, refresh, season, refresh, season]);
	assert.deepEqual(f.waits, [[1000, 3]]);
}
for (const [method, endpoint, token] of [
	['refreshToken', refresh, undefined],
	['initSession', init, undefined]
]) {
	const f = fixture(key, [expired(), expired()], token);
	assert.equal(await f.service[method](), false);
	assert.deepEqual(paths(f), [endpoint, endpoint]);
	assert.deepEqual(f.waits, [[1000, 1]]);
	assert.equal(f.saves.length, 0);
	assert(f.logs.some((line) => line.includes('--service hidive --auth')));
}
{
	const f = fixture(key, [{ ok: false, error: { res: new Response('', { status: 401 }) } }, renewed(), success()]);
	assert.equal((await f.service.apiReq(season, '', 'both', 'GET')).ok, true);
	assert.deepEqual(paths(f), [season, refresh, season]);
	assert.equal(f.requests[2].headers.Authorization, 'Mixed synthetic-renewed synthetic-renewed-refresh');
	assert.deepEqual(f.waits, []);
}
{
	const f = fixture(key, [expired(), failure(500), success({ authentication: { authorisationToken: 'synthetic-reinitialized' } }), success()]);
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, true);
	assert.deepEqual(paths(f), [season, refresh, init, season]);
	assert.deepEqual(f.waits, []);
	assert.deepEqual(
		f.requests.map((request) => request.requireHttp2 === true),
		[false, true, true, false]
	);
	assert.equal(f.requests[3].headers.Authorization, 'Bearer synthetic-reinitialized');
}
for (const token of [
	{},
	{ authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh', guest: true },
	{ authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh', auth_type: 'web' },
	{ authorisationToken: 'synthetic-auth', refreshToken: 'synthetic-refresh', auth_type: 'unsupported' }
]) {
	const f = fixture(key, [], token);
	assert.equal(await f.service.checkAuth(), false);
	assert.equal(await f.service.refreshToken(), false);
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, false);
	assert.equal(f.requests.length, 0);
	assert.equal(f.saves.length, 0);
	assert(f.logs.every((line) => line.includes(token.auth_type === 'web' ? '--service hidive --device web' : '--service hidive --auth')));
}
{
	const claim = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
	const currentToken = { authorisationToken: `synthetic.${claim}.signature`, refreshToken: 'synthetic-refresh' };
	const f = fixture(key, [renewed(201)], currentToken);
	assert.equal(await f.service.checkAuth(), true);
	assert.deepEqual(paths(f), [refresh]);
	assert.equal(f.requests[0].requireHttp2, true);
	assert.equal(f.requests[0].method, 'POST');
	assert.equal(f.requests[0].headers.Authorization, `Bearer ${currentToken.authorisationToken}`);
	assert.deepEqual(JSON.parse(f.requests[0].body), { refreshToken: currentToken.refreshToken });
	assert.equal(f.saves.length, 1);
	assert.equal(f.saves[0].authorisationToken, 'synthetic-renewed');
	assert.equal(f.saves[0].guest, false);
	assert.equal(f.saves[0].auth_type, 'api');
}
for (const [result, newSignIn] of [
	[expired(), true],
	[failure(401, '{"error":"invalid_api_key"}'), false],
	[failure(429), false],
	[success({ refreshToken: 'synthetic-incomplete' }), false],
	[{ ok: false, error: { name: 'AuthHttp2RequiredError' } }, false]
]) {
	const f = fixture(key, [result]);
	assert.equal(await f.service.checkAuth(), false);
	assert.deepEqual(paths(f), [refresh]);
	assert.equal(f.saves.length, 0);
	assert.equal(
		f.logs.some((line) => line.includes('--service hidive --auth')),
		newSignIn
	);
}
{
	const f = fixture(key, [expired(), { ok: false, error: { name: 'AuthHttp2RequiredError' } }]);
	assert.equal((await f.service.apiReq(season, '', 'auth', 'GET')).ok, false);
	assert.deepEqual(paths(f), [season, refresh]);
	assert(!f.logs.some((line) => line.includes('--service hidive --auth')));
}
for (const stage of ['guest', 'password']) {
	for (const [status, headers, expected] of [
		[429, { 'Retry-After': '7' }, 'rate limited (HTTP 429). Retry-After: 7s.'],
		[429, { 'Retry-After': 'Thu, 03 Dec 2026 00:01:00 GMT', Date: 'Thu, 03 Dec 2026 00:00:00 GMT' }, 'rate limited (HTTP 429). Retry-After: 60s.'],
		[429, {}, 'returned HTTP 429. Possible rate limit (Retry-After unknown).'],
		[429, { 'Retry-After': 'later' }, 'returned HTTP 429. Possible rate limit (Retry-After unknown).'],
		[401, { 'Retry-After': '7' }],
		[403, {}],
		[503, { 'Retry-After': '7' }]
	]) {
		const refusal = { ok: false, res: new Response('rate limit synthetic-private-detail', { status, headers }) };
		const guestRefusals = status === 401 ? [refusal, refusal] : [refusal];
		const f = fixture(key, stage === 'guest' ? [...guestRefusals] : [success({ authorisationToken: 'synthetic-bootstrap' }), refusal]);
		assert.equal((await f.service.doAuth({ username: 'synthetic-user', password: 'synthetic-password' })).isOk, false);
		assert.deepEqual(paths(f), stage === 'guest' ? guestRefusals.map(() => guest) : [guest, '/v2/login']);
		assert.equal(f.saves.length, 0);
		if (expected) assert(f.logs.includes(`HIDIVE ${stage} sign-in ${expected}`));
		else assert(!f.logs.some((line) => /rate limit/i.test(line)));
		assert(!f.logs.join(' ').includes('synthetic-private-detail'));
	}
}
{
	const f = fixture(key, []);
	Object.assign(f.cliOptions, { checkStatus: false, crunchyAuthExplicit: true, device: 'api', dryRun: true });
	assert.equal(await f.service.cli(), true);
	assert.deepEqual(f.requests, []);
	assert.deepEqual(f.saves, []);
	assert(f.logs.some((message) => message.includes('sign-in window skipped')));
}
{
	const f = fixture(key, [success({ authorisationToken: 'synthetic-guest' }), renewed(201), success({ contactEmail: 'fixture@example.invalid' }), success([]), renewed()]);
	Object.assign(f.cliOptions, { checkStatus: false, crunchyAuthExplicit: true, device: 'api' });
	const controller = new globalThis.AbortController();
	f.stubs['./modules/module.hidive-api-signin'] = { openHidiveApiSignIn: (submit) => submit({ username: 'fixture-user', password: 'synthetic-password' }, controller.signal) };
	assert.equal(await f.service.cli(), true);
	assert.equal(f.saves[0].auth_type, 'api');
	assert.equal(await f.service.refreshToken(), true);
	assert.deepEqual(paths(f), [guest, '/v2/login', '/v2/user/profile', '/v3/i18n/country-codes', refresh]);
	assert(f.requests.every(({ headers }) => headers['User-Agent'] === 'undici'));
	assert(f.requests.slice(0, 2).every(({ signal }) => signal === controller.signal));
	assert(!f.logs.join(' ').includes('synthetic-password'));
}
{
	const controller = new globalThis.AbortController();
	const f = fixture(key, [
		success({ authorisationToken: 'synthetic-guest' }),
		{
			ok: true,
			res: {
				json: async () => {
					controller.abort();
					return { authorisationToken: 'synthetic-new', refreshToken: 'synthetic-new-refresh' };
				}
			}
		}
	]);
	assert.equal((await f.service.doAuth({ username: 'fixture-user', password: 'synthetic-password' }, controller.signal)).isOk, false);
	assert.equal(f.saves.length, 0, 'closing the window during password sign-in preserves the old account');
}
for (const authenticated of [false, true]) {
	const login = authenticated ? renewed(201) : expired();
	const f = fixture(key, [success({ authorisationToken: 'synthetic-bootstrap' }, 201), login]);
	assert.equal((await f.service.doAuth({ username: 'synthetic-user', password: 'synthetic-password' })).isOk, authenticated);
	assert.deepEqual(paths(f), [guest, '/v2/login']);
	assert.deepEqual(
		f.requests.map((request) => request.method),
		['POST', 'POST']
	);
	assert.equal(f.requests[0].headers.Authorization, undefined);
	assert.equal(f.requests[1].headers.Authorization, 'Bearer synthetic-bootstrap');
	assert.deepEqual(JSON.parse(f.requests[1].body), { id: 'synthetic-user', secret: 'synthetic-password' });
	assert.equal(f.saves.length, Number(authenticated));
	if (authenticated) {
		assert.equal(f.saves[0].guest, false);
		assert.equal(f.saves[0].auth_type, 'api');
	}
}
{
	const playerUrlCallback = 'https://player.example.test/episode/34?ticket=synthetic';
	const f = fixture(key, [
		success({ id: 12, seasons: [{ id: 23 }] }),
		success({ id: 23, paging: { moreDataAvailable: true, lastSeen: 33 } }),
		success({ id: 23, episodes: [{ id: 34 }], paging: { moreDataAvailable: false } }),
		success({ id: 34, playerUrlCallback }),
		success({ dash: [{ url: 'https://cdn.example.test/stream.mpd' }] })
	]);
	const series = (await f.service.getSeries(12)).value;
	const season = (await f.service.getSeason(series.seasons[0].id)).value;
	const nextPage = (await f.service.getSeason(season.id, season.paging.lastSeen)).value;
	const episode = await f.service.getEpisodeData(nextPage.episodes[0].id);
	assert.deepEqual(paths(f), ['/v4/series/12?rpp=20', '/v4/season/23?rpp=20', '/v4/season/23?rpp=20&lastSeen=33', '/v4/vod/34?includePlaybackDetails=URL']);
	assert(f.requests.every((r) => r.method === 'GET' && r.headers.Authorization === 'Bearer synthetic-auth' && r.headers['X-Api-Key'] === key));
	const playback = await f.service.getEpisodePlayback(episode);
	assert.equal(playback.dash[0].url, 'https://cdn.example.test/stream.mpd');
	assert.equal(f.requests.length, 5);
	assert.equal(f.requests[4].url, playerUrlCallback);
	assert.deepEqual(f.requests[4].headers, { 'User-Agent': 'undici' });
}
{
	const f = fixture(key, [failure(429)]);
	assert.equal((await f.service.getSeries(12)).isOk, false);
	assert.deepEqual(paths(f), ['/v4/series/12?rpp=20']);
	assert.equal(f.saves.length, 0);
}
{
	const workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-hidive-status-'));
	const config = path.join(workingDir, 'config');
	fs.mkdirSync(config);
	const jwt = (sub, exp) => 'fixture.' + Buffer.from(JSON.stringify({ sub, exp })).toString('base64url') + '.signature';
	const now = Math.floor(Date.now() / 1000);
	const account = { authorisationToken: jwt('fixture-account', now + 600), refreshToken: 'fixture-refresh', account_info: { email: 'api@example.invalid', country: 'AU' } };
	const expiredAccount = { ...account, authorisationToken: jwt('fixture-account', now - 10) };
	const catalog = '/v4/series/3926?rpp=20';
	const series = () => success({ id: 3926, seasons: [] });
	const throttled = (after) => ({ ok: false, res: new Response('', { status: 429, headers: after === undefined ? {} : { 'retry-after': after } }) });
	try {
		for (const browser of ['firefox', 'chrome']) {
			const profile = { deviceType: browser, userAgent: 'fixture-agent-' + browser };
			const web = { ...expiredAccount, auth_type: 'web', web_auth_profile: profile };
			const initialized = (access = account.authorisationToken) => success({ authentication: { authorisationToken: access } });
			const check = fixture(key, [initialized()], web, workingDir);
			assert.equal(await check.service.checkAuth(), true);
			assert.deepEqual(paths(check), [init]);
			assert.equal(check.requests[0].method, 'GET');
			assert.equal(check.requests[0].headers.Authorization, `Mixed ${web.authorisationToken} ${web.refreshToken}`);
			assert.equal(check.requests[0].requireHttp2, true);
			assert.equal(check.requests[0].headers['User-Agent'], profile.userAgent);
			assert.deepEqual({ ...check.saves[0] }, { ...web, authorisationToken: account.authorisationToken, guest: false });

			const activeWeb = fixture(key, [series(), country('NZ')], check.saves[0], workingDir);
			assert.equal(await activeWeb.service.cli(), true);
			assert.deepEqual(paths(activeWeb), [catalog, location]);
			const verifiedWeb = fixture(key, [initialized()], check.saves[0], workingDir);
			assert.equal(await verifiedWeb.service.checkAuth(), true);
			assert(verifiedWeb.logs.includes('HIDIVE account session is valid.'));
			const episode = { id: 34, playerUrlCallback: 'https://player.example.test/first' };
			const newCallback = 'https://player.example.test/renewed';
			const callback = fixture(key, [failure(401), success({ ...episode, playerUrlCallback: newCallback }), success({ dash: [] })], check.saves[0], workingDir);
			assert((await callback.service.getEpisodePlayback(episode)).dash);
			assert.deepEqual(
				callback.requests.map((r) => r.url),
				[episode.playerUrlCallback, apiBase + '/v4/vod/34?includePlaybackDetails=URL', newCallback]
			);
			assert.deepEqual(callback.requests[0].headers, { 'User-Agent': profile.userAgent });
			assert.deepEqual(callback.requests[2].headers, callback.requests[0].headers);
			assert.equal(callback.requests[1].headers.Authorization, 'Bearer ' + account.authorisationToken);
			const replaced = fixture(key, [failure(401), success({ authorisationToken: 'fixture-bootstrap' }), renewed()], check.saves[0], workingDir);
			const getData = replaced.service.req.getData.bind(replaced.service.req);
			replaced.service.req.getData = async (url, options) => {
				const response = await getData(url, options);
				if (url === episode.playerUrlCallback) assert((await replaced.service.doAuth({ username: 'fixture-user', password: 'synthetic-password' })).isOk);
				return response;
			};
			assert.equal(await replaced.service.getEpisodePlayback(episode), undefined);
			assert.deepEqual(
				replaced.requests.map((r) => r.url),
				[episode.playerUrlCallback, apiBase + guest, apiBase + '/v2/login']
			);
			assert(replaced.requests.slice(1).every((r) => r.headers['User-Agent'] === 'undici'));
			const expiredWeb = fixture(key, [initialized(), series(), country('NZ')], web, workingDir);
			assert.equal(await expiredWeb.service.cli(), true);
			assert.deepEqual(paths(expiredWeb), [init, catalog, location]);
			assert.equal(expiredWeb.requests[1].headers.Authorization, 'Bearer ' + account.authorisationToken);

			const lookup = '/v4/vod/34?includePlaybackDetails=URL';
			const nextAccess = jwt('fixture-account', now + 900);
			for (const rejected of [false, true]) {
				const current = rejected ? check.saves[0] : web;
				const healed = fixture(key, [...(rejected ? [failure(401)] : []), initialized(nextAccess), success({ id: 34 })], current, workingDir);
				assert.equal((await healed.service.getEpisodeData(34)).id, 34);
				assert.deepEqual(paths(healed), rejected ? [lookup, init, lookup] : [init, lookup]);
				assert(healed.requests.every((req) => req.headers['User-Agent'] === profile.userAgent));
				assert.equal(healed.requests.at(-1).headers.Authorization, 'Bearer ' + nextAccess);
			}
			const v5 = '/v5/manifest/video/34?includePlaybackDetails=URL&displayGeoblocked=HIDE';
			const inline = { id: 34, title: 'Fixture', streams: [{ protocol: 'DASH', url: 'https://player.example.test/manifest.mpd' }] };
			const replayed = fixture(key, [failure(401), initialized(nextAccess), success(inline)], check.saves[0], workingDir);
			assert.equal((await replayed.service.getPlaybackEpisode(34, replayed.service.accountClient))?.inline?.dash[0]?.url, inline.streams[0].url);
			assert.deepEqual(paths(replayed), [v5, init, v5]);
			assert.equal(replayed.requests[0].method, 'POST');
			assert.equal(replayed.requests[2].body, replayed.requests[0].body);
			assert.equal(replayed.requests[2].headers.Authorization, 'Bearer ' + nextAccess);
			const blocked = fixture(key, [failure(429)], check.saves[0], workingDir);
			assert.equal(await blocked.service.getPlaybackEpisode(34, blocked.service.accountClient), undefined);
			assert.deepEqual(paths(blocked), [v5]);
			assert(blocked.logs.some((entry) => entry.includes('HIDIVE episode returned HTTP 429')));
			for (const response of [
				failure(500),
				initialized(jwt('different-account', now + 600)),
				initialized(web.authorisationToken),
				success({ authentication: { authorisationToken: 'fixture-guest', guest: true } })
			]) {
				const failed = fixture(key, [response], web, workingDir);
				assert.equal(await failed.service.refreshToken(), false);
				assert.deepEqual(paths(failed), [init]);
				assert.equal(failed.saves.length, 0);
			}
		}
		const active = fixture(key, [series(), country('NZ')], account, workingDir);
		assert.equal(await active.service.cli(), true);
		assert.deepEqual(paths(active), [catalog, location]);
		assert(active.requests[0].signal);
		assert.equal(active.saves.length, 0);
		assert(active.logs.some((s) => s.includes('catalog access confirmed')));

		const expired = fixture(key, [success(account, 201), series(), country('NZ')], expiredAccount, workingDir);
		assert.equal(await expired.service.cli(), true);
		assert.deepEqual(paths(expired), [refresh, catalog, location]);
		assert.equal(expired.saves.length, 1);
		assert.equal(expired.requests[1].headers.Authorization, 'Bearer ' + account.authorisationToken);

		for (const reply of [failure(401), failure(503), success({ id: 1, seasons: [] }), { ok: false, error: { name: 'TimeoutError' } }]) {
			const rejected = fixture(key, [reply], account, workingDir);
			assert.equal(await rejected.service.cli(), false);
			assert.deepEqual(paths(rejected), [catalog]);
			assert.deepEqual(
				rejected.logs.filter((line) => line.startsWith('USER:')),
				['USER: api@example.invalid']
			);
			assert(!rejected.logs.some((line) => line.startsWith('Your Country:')));
		}
		const opaque = fixture(key, [series(), success({ contactEmail: 'first@example.invalid' }), country('NZ')], undefined, workingDir);
		assert.equal(await opaque.service.cli(), true);
		assert.deepEqual(paths(opaque), [catalog, '/v2/user/profile', '/v3/i18n/country-codes']);
		assert(
			opaque.logs.indexOf('USER: first@example.invalid') >= 0 &&
				opaque.logs.includes('Your Country: NZ') &&
				opaque.logs.indexOf('Your Country: NZ') < opaque.logs.indexOf('HIDIVE catalog access confirmed (HTTP 200).')
		);
		assert(opaque.logs.includes('Saved access token expiry: unknown.'));
		const missing = fixture(key, [], {}, workingDir);
		assert.equal(await missing.service.cli(), false);
		assert.equal(missing.requests.length, 0);

		const limited = fixture(key, [throttled('60')], expiredAccount, workingDir);
		assert.equal(await limited.service.cli(), false);
		assert.deepEqual(paths(limited), [refresh]);
		assert.equal(limited.saves.length, 0);
		const deferred = fixture(key, [], expiredAccount, workingDir);
		assert.equal(await deferred.service.cli(), false);
		assert.equal(deferred.requests.length, 0);
		assert(deferred.logs.some((s) => s.includes('Last refresh HTTP 429')));

		const allowed = fixture(key, [series(), country('NZ')], account, workingDir);
		assert.equal(await allowed.service.cli(), true);
		assert.deepEqual(paths(allowed), [catalog, location]);
		const noHint = fixture(key, [throttled()], account, workingDir);
		assert.equal(await noHint.service.cli(), false);
		const retry = fixture(key, [throttled('60')], account, workingDir);
		assert.equal(await retry.service.cli(), false);
		assert(retry.logs.some((s) => s.includes('HIDIVE series rate limited') && s.includes('Retry-After: 60s')));
		assert(!retry.logs.some((s) => s.includes('Last series HTTP 429') && s.includes('Retry-After unknown')));
		for (const hint of [undefined, '1']) {
			const shorter = fixture(key, [throttled(hint)], account, workingDir);
			assert.equal((await shorter.service.getSeries(3926)).isOk, false);
		}
		const record = JSON.parse(fs.readFileSync(path.join(config, 'hd_rate_limit-api-series.json'), 'utf8'));
		assert.equal(record.retryAt - record.observed, 1000);
		assert(record.blockedUntil > Date.now() + 55_000);
		const webAccount = {
			...account,
			auth_type: 'web',
			web_auth_profile: { deviceType: 'Chrome on Windows', userAgent: 'fixture-chrome' },
			account_info: { email: 'web@example.invalid', country: 'AU' }
		};
		const webStatus = fixture(key, [series(), country('NZ')], webAccount, workingDir);
		assert.equal(await webStatus.service.cli(), true);
		assert(webStatus.logs.includes('USER: web@example.invalid'));
		assert(webStatus.logs.includes('Your Country: NZ'));
		assert.deepEqual(paths(webStatus), [catalog, location]);
		const legacyFile = path.join(config, 'hd_rate_limit-series.json');
		fs.copyFileSync(path.join(config, 'hd_rate_limit-api-series.json'), legacyFile);
		const legacyStatus = fixture(key, [], webAccount, workingDir);
		assert.equal(await legacyStatus.service.cli(), false);
		assert.equal(legacyStatus.requests.length, 0);
		fs.unlinkSync(legacyFile);
		const blocked = fixture(key, [], account, workingDir);
		assert.equal(await blocked.service.cli(), false);
		assert.equal(blocked.requests.length, 0);
		const previous = { ...record, observed: Date.now() - 120_000, retryAt: Date.now() - 60_000 };
		delete previous.retryObserved;
		delete previous.blockedUntil;
		fs.writeFileSync(path.join(config, 'hd_rate_limit-api-series.json'), JSON.stringify(previous));
		const withoutHint = fixture(key, [throttled()], account, workingDir);
		assert.equal(await withoutHint.service.cli(), false);
		assert(withoutHint.logs.some((s) => s.includes('Possible rate limit (saved retry time elapsed)')));
		assert(!withoutHint.logs.some((s) => s.includes('Retry-After unknown')));
		const retained = JSON.parse(fs.readFileSync(path.join(config, 'hd_rate_limit-api-series.json')));
		assert.equal(retained.retryAt, previous.retryAt);
		assert.equal(retained.retryObserved, previous.observed);
		assert(retained.observed > previous.observed);
		const other = fixture(key, [series(), country('NZ')], { ...account, authorisationToken: jwt('other-account', now + 600) }, workingDir);
		assert.equal(await other.service.cli(), true);
		assert(other.logs.includes('No recorded HIDIVE account API HTTP 429 responses.'));
		for (const [name, run, firstRoutes] of [
			['manual', (s) => s.checkAuth(), []],
			['status', (s) => s.cli(), []],
			['series', async (s) => (await s.getSeries(12)).isOk, []],
			['season-401', async (s) => (await s.getSeason(23)).isOk, ['/v4/season/23?rpp=20']],
			['download', async (s, type) => (await s.downloadEpisode({ id: 34 }, { vstream: type, astream: type })).isOk, []]
		]) {
			for (const [type, route, scope] of [
				['api', refresh, 'refresh'],
				['web', init, 'recovery']
			]) {
				const identity = 'synthetic-' + name + '-' + type;
				const token = {
					...account,
					auth_type: type,
					web_auth_profile: { userAgent: 'fixture-ua' },
					authorisationToken: jwt(identity, firstRoutes.length ? now + 600 : now - 10)
				};
				const runFixture = fixture(key, [...firstRoutes.map(() => failure(401)), throttled('75')], token, workingDir);
				assert.equal(await run(runFixture.service, type), false, name);
				assert.deepEqual(paths(runFixture), [...firstRoutes, route], name);
				assert.equal(runFixture.saves.length, 0);
				const observation = JSON.parse(fs.readFileSync(path.join(config, `hd_rate_limit-${type}-${scope}.json`), 'utf8'));
				assert.equal(observation.retryAt - observation.observed, 75000, name);
				const deferred = fixture(key, [], { ...token, authorisationToken: jwt(identity, now - 10) }, workingDir);
				assert.equal(await deferred.service.cli(), false);
				assert.deepEqual(paths(deferred), []);
				if (name === 'status') {
					const viaWeb = type === 'api';
					const access = jwt(identity, now + 600);
					const reply = viaWeb ? { authentication: { authorisationToken: access } } : { authorisationToken: access };
					const other = fixture(key, [success(reply), series(), country('NZ')], { ...token, auth_type: viaWeb ? 'web' : 'api' }, workingDir);
					assert.equal(await other.service.cli(), true);
					assert.deepEqual(paths(other), [viaWeb ? init : refresh, catalog, location]);
				}
				const status = fixture(key, [series(), country('NZ')], { ...token, authorisationToken: jwt(identity, now + 600) }, workingDir);
				assert.equal(await status.service.cli(), true);
				assert(
					status.logs.some((s) => s.includes(`Last ${scope} HTTP 429`) && /retry in \d+s/.test(s)),
					name
				);
				assert.deepEqual(paths(status), [catalog, location]);
			}
		}
		for (const name of fixtureEntries(config)) {
			const contents = fs.readFileSync(path.join(config, name), 'utf8');
			assert(![account.authorisationToken, account.refreshToken, 'fixture-account'].some((secret) => contents.includes(secret)));
		}
	} finally {
		removeFixture(workingDir);
	}
}
output.log('HIDIVE status, API routes, key diagnostics and session recovery passed');
