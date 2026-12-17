/* global Response */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL, URL, URLSearchParams } from 'node:url';
import YAML from 'yaml';
import { removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const compiled = process.env.ANIDL_HIDIVE_TEST_COMPILED === '1';
const source = compiled ? path.join(root, 'lib') : root;
const ext = compiled ? 'js' : 'ts';
const require = createRequire(import.meta.url);
const load = (name) => require(path.join(source, `${name}.${ext}`));
const dir = process.env.ANIDL_HIDIVE_ANDROID_FIXTURE;
const tracePath = dir && path.join(dir, 'trace');
const filename = (dir) => path.join(dir, 'config', 'hd_new_token.yml');
const readStore = (dir) => YAML.parse(fs.readFileSync(filename(dir), 'utf8'));
const writeStore = (dir, data) => fs.writeFileSync(filename(dir), YAML.stringify(data));
const note = (msg) => fs.appendFileSync(tracePath, msg + '\n');
const subject = 'fixture-account';
const device = 'fixture-phone-device';
const viewingProfile = 'fixture|01.viewer';
const viewer = { profileId: viewingProfile, name: 'Kids & <family>' };
const switchPath = '/v1/profile/fixture%7C01.viewer';
const guest = 'fixture-guest-token';
const refresh = 'fixture-android-refresh';
const credentials = { username: 'fixture@example.invalid', password: 'fixture password' };
const mediaOrigin = 'https://fixture-media.invalid';
const series = { id: 3926, title: 'Fixture Series', seasons: [{ id: 12, title: 'Fixture Season' }] };
const episode = {
	id: 55,
	title: 'Fixture Episode',
	duration: 1440,
	episodeInformation: { episodeNumber: 13, seasonNumber: 1, season: 12 },
	offlinePlaybackLanguages: ['eng'],
	playerUrlCallback: mediaOrigin + '/callback'
};
const mpdTrack = (type, attrs) =>
	`<Representation ${attrs}><SegmentTemplate timescale="1" duration="2" initialization="${type}-init.mp4" media="${type}-seg-$Number$.m4s"/></Representation>`;
const mpd = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><BaseURL>${mediaOrigin}/</BaseURL><Period><AdaptationSet mimeType="video/mp4">${mpdTrack('video', 'id="v" bandwidth="3200000" width="1280" height="720"')}</AdaptationSet><AdaptationSet mimeType="audio/mp4" lang="en-US">${mpdTrack('audio', 'id="a" bandwidth="192000"')}</AdaptationSet></Period></MPD>`;

function jwt(profile = null, generation = 'login', expired = false, sub = subject) {
	const claims = { sub, exp: expired ? 1 : 4_102_444_800, gue: false, ...(profile && { pro: { id: profile } }), generation };
	return 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + generation;
}

const apiSession = { auth_type: 'api', guest: false, authorisationToken: jwt(null, 'api'), refreshToken: 'fixture-api-refresh', account_info: { email: credentials.username } };
const webSession = {
	auth_type: 'web',
	guest: false,
	authorisationToken: jwt('fixture-web-profile', 'web'),
	refreshToken: 'fixture-web-refresh',
	viewing_profile_id: 'fixture-web-profile',
	web_auth_profile: { userAgent: 'fixture-browser', deviceType: 'Fixture Browser' },
	account_info: { email: credentials.username }
};

if (dir) {
	const [mode, ...cli] = JSON.parse(process.env.ANIDL_HIDIVE_ANDROID_CASE);
	const address = process.env.ANIDL_HIDIVE_SIGNIN;
	const connect = net.Socket.prototype.connect;
	net.Socket.prototype.connect = function (...args) {
		assert.equal(args[0]?.[0]?.host, '127.0.0.1', 'Only the synthetic window may contact the loopback bridge');
		return connect.apply(this, args);
	};
	if (address) {
		const bridge = new URL(address);
		assert.equal(bridge.hostname, '127.0.0.1');
		const post = (fields) => globalThis.fetch(bridge, { method: 'POST', headers: { Origin: bridge.origin }, body: new URLSearchParams(fields), redirect: 'manual' });
		const form = await globalThis.fetch(bridge);
		const html = await form.text();
		assert.match(html, /Hidive \(AniDL\) Android Login/);
		assert.match(html, /<label for="username">Email<\/label>/);
		if (mode === 'cancel-validation') {
			void post(credentials);
			while (!fs.readFileSync(tracePath, 'utf8').includes('android /v2/user/profile')) await delay(10);
			process.exit(0);
		}
		const login = await post(credentials);
		assert.equal(login.status, 303);
		const complete = '/complete';
		if (mode === 'default' || mode === 'init-account-data') {
			assert(login.headers.get('location').endsWith(complete));
		} else {
			assert.equal(login.headers.get('location'), bridge.pathname);
			const page = await (await globalThis.fetch(bridge)).text();
			if (['init-failed', 'init-unrecognized', 'init-other-account', 'init-dot-profile', 'invalid-account'].includes(mode)) {
				assert.match(page, /Sign-in failed/);
				process.exit(0);
			}
			assert.match(page, /Choose a HIDIVE viewing profile/);
			assert.match(page, /Kids &amp; &lt;family&gt;/);
			assert(!page.includes('<family>'));
			assert(!page.includes(refresh) && !page.includes(device));
			if (mode === 'cancel-profile') process.exit(0);
			assert.equal((await post({ profile: 'unlisted' })).status, 400);
			const rejected = await post({ profile: viewingProfile, pin: 'wrong' });
			assert.equal(rejected.headers.get('location'), bridge.pathname);
			assert.match(await (await globalThis.fetch(bridge)).text(), /Unable to verify this profile/);
			const selected = await post({ profile: viewingProfile, pin: 'fixture-pin' });
			assert(selected.headers.get('location').endsWith(complete));
		}
		const saved = readStore(dir);
		assert.equal(saved.active, 'android');
		assert.equal(saved.sessions.android.viewing_profile_id, ['default', 'init-account-data'].includes(mode) ? null : viewingProfile);
		assert.equal(saved.sessions.android.android_device_id, mode === 'init-account-data' ? undefined : device);
		assert.deepEqual(saved.sessions.api, apiSession);
		assert.deepEqual(saved.sessions.web, webSession);
		note('saved before close');
	} else {
		if (!compiled) require('tsx/cjs');
		os.userInfo = () => ({ homedir: dir });
		const originalLoad = Module._load;
		Module._load = function (id, parent, isMain) {
			const loaded = originalLoad.call(this, id, parent, isMain);
			if (id !== './module.crunchy-phone-runtime' || !parent?.filename.endsWith(`module.hidive-api-signin.${ext}`)) return loaded;
			return {
				...loaded,
				resolvePhoneRuntime: async (name) => {
					assert.equal(name, 'hidive');
					return process.execPath;
				},
				phoneWindowPath: (name) => {
					assert.equal(loaded.phoneWindowPath(name), path.join(source, 'hidive-api-signin.cjs'));
					return script;
				}
			};
		};
		const { api } = load('modules/module.api-urls');
		Object.assign(api, {
			hd_new_api: 'https://fixture-api.invalid/api',
			hd_new_apiKey: 'fixture-api-key',
			hd_new_version: 'fixture-api-version',
			hd_android_api: 'https://fixture-phone.invalid/api',
			hd_android_apiKey: 'fixture-phone-key',
			hd_android_version: 'fixture-phone-version',
			hd_android_userAgent: 'fixture-phone-agent'
		});
		const { Req } = load('modules/module.fetch');
		globalThis.fetch = () => {
			throw new Error('Unexpected remote fetch');
		};
		Req.prototype.getData = async (address, options) => {
			const url = new URL(address);
			const { headers } = options;
			const body = options.body ? JSON.parse(options.body) : undefined;
			const ok = (value) => ({ ok: true, res: Response.json(value) });
			const fail = (status) => ({ ok: false, res: new Response(null, { status }) });
			if (url.origin === mediaOrigin) {
				note('media ' + url.pathname);
				assert.deepEqual(headers, { 'User-Agent': 'fixture-phone-agent' });
				if (url.pathname === '/callback') {
					if (mode === 'no-dash') return ok({ hls: [{ url: mediaOrigin + '/master.m3u8' }] });
					return ok({ dash: [{ url: mediaOrigin + '/master.mpd', subtitles: [{ format: 'vtt', language: 'en-US', url: mediaOrigin + '/sub.vtt' }] }] });
				}
				assert.equal(url.pathname, '/master.mpd', 'the preview must stop before transfer or subtitle fetch');
				return { ok: true, res: new Response(mpd) };
			}
			const saved = readStore(dir);
			const endpoint = url.pathname.slice(4);
			const phone = url.hostname === 'fixture-phone.invalid';
			const slot = phone ? 'android' : headers['User-Agent'] === 'fixture-browser' ? 'web' : 'api';
			note(slot + ' ' + endpoint);
			if (phone) {
				assert.equal(headers['User-Agent'], 'fixture-phone-agent');
				assert.equal(headers['X-Api-Key'], 'fixture-phone-key');
				assert.equal(headers['X-App-Var'], 'fixture-phone-version');
				assert.equal(headers.app, 'dice');
				assert.equal(headers.realm, 'dce.hidive');
				assert.equal(headers.Origin, undefined);
				assert.equal(headers.Referer, undefined);
				if (endpoint === '/v2/login/guest/checkin' || endpoint === '/v2/login') {
					assert.equal(options.method, 'POST');
					assert.equal(headers['x-device-id'], undefined);
					if (endpoint.endsWith('checkin')) {
						assert.equal(headers.Authorization, undefined);
						return ok({ authorisationToken: guest });
					}
					assert.equal(headers.Authorization, 'Bearer ' + guest);
					assert.deepEqual(body, { id: credentials.username, secret: credentials.password });
					return ok({ authorisationToken: jwt(), refreshToken: refresh, ...(!['default', 'init-account-data'].includes(mode) && { deviceId: device }) });
				}
				if (endpoint === '/v1/init') {
					assert.equal(options.method, 'GET');
					assert.equal(options.requireHttp2, true);
					assert.equal(options.useProxy, true);
					assert.equal(url.search, '?menuTargetPlatform=MOBILE');
					assert.equal(headers.Authorization, `Mixed ${jwt()} ${refresh}`);
					assert.equal(headers['x-device-id'], ['default', 'init-account-data'].includes(mode) ? undefined : device);
					if (mode === 'init-failed') return fail(503);
					if (mode === 'init-unrecognized') return ok({});
					if (mode === 'init-account-data') return ok({ userProfiles: { items: [] }, preferences: {} });
					if (mode === 'init-other-account') return ok({ authentication: { authorisationToken: jwt(null, 'login', false, 'other-account') } });
					return ok({
						authentication: { authorisationToken: jwt(), ...(mode === 'default' && { deviceId: device }) },
						...(mode === 'picker' && { userProfiles: { items: [viewer] } }),
						...(mode === 'init-dot-profile' && { userProfiles: { items: [{ ...viewer, profileId: '..' }] } })
					});
				}
				assert.equal(headers['x-device-id'], mode === 'init-account-data' ? undefined : mode === 'issued-on-renewal' ? saved.sessions.android.android_device_id : device);
				if (endpoint === '/v1/profile') {
					assert.equal(options.method, 'GET');
					assert.equal(headers.Authorization, 'Bearer ' + jwt());
					return ok({ items: ['default', 'invalid-account', 'cancel-validation'].includes(mode) ? [] : [viewer] });
				}
				if (endpoint === switchPath) {
					assert.equal(options.method, 'POST');
					assert.equal(headers.Authorization, 'Bearer ' + jwt());
					assert.equal(body['profile-id'], viewingProfile);
					if (body.pin === 'wrong') return fail(401);
					assert.equal(body.pin, 'fixture-pin');
					return ok({ authToken: jwt(viewingProfile, 'picked') });
				}
				if (endpoint === '/v2/token/refresh') {
					assert.equal(options.method, 'POST');
					assert.equal(options.requireHttp2, true);
					assert.equal(options.useProxy, true);
					assert.equal(headers.Authorization, 'Bearer ' + saved.sessions.android.authorisationToken);
					assert.deepEqual(body, { refreshToken: refresh });
					return ok({
						authorisationToken: jwt(
							mode === 'wrong-profile' ? 'other-profile' : mode === 'issued-on-renewal' ? null : viewingProfile,
							'renewed',
							false,
							mode === 'wrong-account' ? 'other-account' : subject
						),
						...(mode === 'wrong-device' && { deviceId: 'other-device' }),
						...(mode === 'issued-on-renewal' && { deviceId: device })
					});
				}
			} else {
				assert.equal(url.hostname, 'fixture-api.invalid');
				assert.equal(headers['x-device-id'], undefined);
				if (endpoint === '/v2/login/guest/checkin') return ok({ authorisationToken: guest });
				if (endpoint === '/v2/login') {
					assert.equal(headers.Authorization, 'Bearer ' + guest);
					return ok({ ...apiSession, authorisationToken: jwt(null, 'new-api') });
				}
				if (endpoint === '/v1/init/') {
					assert.equal(headers.Authorization, `Mixed ${webSession.authorisationToken} ${webSession.refreshToken}`);
					return ok({ authentication: webSession });
				}
				if (endpoint === '/v2/token/refresh') {
					assert.equal(headers.Authorization, 'Bearer ' + apiSession.authorisationToken);
					return ok(apiSession);
				}
			}
			if (endpoint === '/v2/user/profile') {
				assert.equal(options.useProxy, true);
				assert.equal(options.method, 'GET');
				if (mode === 'cancel-validation') await delay(500, undefined, { signal: options.signal });
				return mode === 'invalid-account' ? ok({}) : ok({ contactEmail: credentials.username });
			}
			assert.equal(headers.Authorization, 'Bearer ' + saved.sessions[slot].authorisationToken);
			assert.equal(options.useProxy, true);
			if (endpoint === '/v3/i18n/country-codes') return mode === 'no-country' ? fail(503) : ok({ callerCountryCode: 'NZ' });
			if (endpoint === '/v4/series/3926') return ok(['playback', 'no-dash'].includes(mode) ? series : { id: 3926, seasons: [] });
			if (endpoint === '/v4/season/12') return ok({ ...series.seasons[0], series, episodeCount: 1, paging: {}, episodes: [episode] });
			if (endpoint === '/v5/manifest/video/55') {
				assert.equal(url.searchParams.get('displayGeoblocked'), 'HIDE');
				assert.equal(options.method, 'POST');
				if (mode === 'playback') {
					return ok({
						...episode,
						playerUrlCallback: undefined,
						streams: [{ protocol: 'DASH', url: mediaOrigin + '/master.mpd', subtitles: [{ format: 'vtt', language: 'en-US', url: mediaOrigin + '/sub.vtt' }] }]
					});
				}
				return fail(405);
			}
			if (endpoint === '/v4/vod/55') {
				assert.equal(url.searchParams.get('includePlaybackDetails'), 'URL');
				return ok(episode);
			}
			throw new Error('Unexpected fixture route ' + endpoint);
		};
		process.argv = [process.execPath, path.join(source, `index.${ext}`), ...cli];
		await import(pathToFileURL(process.argv[1]).href);
	}
} else {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-hidive-android-test-'));
	function run(mode, args, status = 0) {
		const trace = path.join(dir, 'trace');
		fs.writeFileSync(trace, '');
		const result = spawnSync(process.execPath, ['--import', 'tsx', script], {
			encoding: 'utf8',
			timeout: 12_000,
			env: {
				...process.env,
				DOTENV_CONFIG_PATH: path.join(dir, '.env'),
				ANIDL_HOME: dir,
				isGUI: 'false',
				ANIDL_HIDIVE_ANDROID_FIXTURE: dir,
				ANIDL_HIDIVE_ANDROID_CASE: JSON.stringify([mode, '--service', 'hidive', ...args])
			}
		});
		const output = result.stdout + result.stderr;
		const events = fs.readFileSync(trace, 'utf8');
		assert.equal(result.status, status, `${mode} ${args.join(' ')}: ${output} ${result.error ?? ''}\n${events}`);
		assert(![credentials.password, device, refresh, 'fixture-phone-key', guest].some((value) => output.includes(value)));
		return { output, events };
	}
	try {
		fs.mkdirSync(path.dirname(filename(dir)));
		writeStore(dir, { version: 1, active: 'web', sessions: { api: apiSession, web: webSession } });
		const original = fs.readFileSync(filename(dir), 'utf8');
		const signIn = ['--device', 'android'];
		assert.equal(run('preview', [...signIn, '--dry-run']).events, '');
		assert.equal(fs.readFileSync(filename(dir), 'utf8'), original);
		assert.match(run('init-account-data', signIn).events, /android \/v1\/init\nandroid \/v2\/user\/profile\nsaved before close/);
		const initial = readStore(dir).sessions.android;
		assert.equal(initial.android_device_id, undefined);
		assert.equal(initial.authorisationToken, jwt());
		assert.match(run('issued-on-renewal', ['--check-auth'], 1).output, /Android: Valid \(refreshed\)/);
		assert.deepEqual(readStore(dir).sessions.android, { ...initial, authorisationToken: jwt(null, 'renewed'), android_device_id: device });
		assert.match(run('default', signIn).events, /android \/v2\/user\/profile\nsaved before close/);
		assert.equal(readStore(dir).sessions.android.viewing_profile_id, null);
		const picked = run('picker', signIn).events;
		assert.equal(picked.split('\n').filter((event) => event === 'android ' + switchPath).length, 2);
		assert(!picked.split('\n').includes('android /v1/profile'));
		assert.match(picked, /android \/v2\/user\/profile\nsaved before close/);
		const withAndroid = readStore(dir);
		assert.equal(withAndroid.sessions.android.viewing_profile_id, viewingProfile);

		writeStore(dir, { ...withAndroid, active: 'web' });
		const beforeFailure = fs.readFileSync(filename(dir), 'utf8');
		for (const mode of ['init-failed', 'init-unrecognized', 'init-other-account', 'init-dot-profile', 'cancel-profile', 'cancel-validation', 'invalid-account']) {
			run(mode, signIn, 1);
			assert.equal(fs.readFileSync(filename(dir), 'utf8'), beforeFailure);
		}
		for (const mode of ['wrong-account', 'wrong-device', 'wrong-profile']) {
			const { output } = run(mode, ['--check-auth'], 1);
			assert.match(output, /Android: Unverified/);
			assert.match(output, /API: Valid/);
			assert.match(output, /Web: Valid/);
			assert.equal(fs.readFileSync(filename(dir), 'utf8'), beforeFailure);
		}

		const expired = readStore(dir);
		expired.active = 'android';
		expired.sessions.android.authorisationToken = jwt(viewingProfile, 'picked', true);
		writeStore(dir, expired);
		const now = Date.now();
		fs.writeFileSync(
			path.join(dir, 'config', 'hd_rate_limit-api-series.json'),
			JSON.stringify({ binding: createHash('sha256').update(subject).digest('hex'), observed: now, retryAt: now + 3_600_000 })
		);
		const status = run('restart', ['--check-status', '--debug']);
		assert.match(status.events, /^android \/v2\/token\/refresh\nandroid \/v4\/series\/3926/);
		assert.match(status.output, /HIDIVE session: android/);
		assert(status.output.includes('HIDIVE viewing profile: ' + viewingProfile));
		assert.match(status.output, /Your Country: NZ/);
		const renewed = readStore(dir);
		assert.equal(renewed.active, 'android');
		assert.deepEqual(renewed.sessions.android, { ...expired.sessions.android, authorisationToken: jwt(viewingProfile, 'renewed') });
		assert.deepEqual(renewed.sessions.api, apiSession);
		assert.deepEqual(renewed.sessions.web, webSession);
		const checked = run('no-country', ['--check-auth'], 1);
		for (const slot of ['API', 'Web', 'Android']) assert.match(checked.output, new RegExp(slot + ': Valid'));
		assert(!checked.output.includes('Your Country:'));
		assert.match(checked.events, /api \/v2\/token\/refresh[\s\S]*web \/v1\/init\/[\s\S]*android \/v2\/token\/refresh/);

		run('api-from-android', ['--auth', '--username', credentials.username, '--password', credentials.password, '--dry-run']);
		assert.equal(readStore(dir).active, 'api');
		assert.deepEqual(readStore(dir).sessions.android, renewed.sessions.android);
		writeStore(dir, { version: 1, active: 'android', sessions: { android: renewed.sessions.android } });
		const phoneOnly = run('phone-only', ['--check-auth'], 1);
		assert.match(phoneOnly.output, /API: Not present[\s\S]*Web: Not present[\s\S]*Android: Valid[\s\S]*Android TV: Not present/);
		writeStore(dir, { ...expired, active: 'web' });
		const trackArgs = ['--srz', '3926', '-e', '13', '--dubLang', 'eng', '--vstream', 'android', '--astream', 'android', '--dry-run'];
		const preview = run('playback', trackArgs);
		assert.match(preview.events, /^android \/v2\/token\/refresh\nandroid \/v4\/series\/3926/);
		assert.equal(preview.events.match(/^android \/v5\/manifest\/video\/55$/gm)?.length, 1);
		assert.equal(preview.events.match(/^media \/callback$/gm)?.length, 1, 'Only catalog subtitle sampling uses the V4 callback');
		assert.match(preview.output, /Video first media segment URL: https:\/\/fixture-media.invalid\/video-seg-/);
		assert.match(preview.output, /Audio first media segment URL \(English\): https:\/\/fixture-media.invalid\/audio-seg-/);
		assert.equal(preview.events.match(/^android \/v3\/i18n\/country-codes$/gm)?.length, 1);
		assert.equal(preview.events.match(/^media \/master.mpd$/gm)?.length, 1);
		assert.deepEqual(readStore(dir), { ...renewed, active: 'web' });
		const unsupported = run('no-dash', trackArgs, 1);
		assert.match(unsupported.output, /HIDIVE Android V4 playback did not return a DASH manifest/);
		assert(!unsupported.events.includes('/master'));
	} finally {
		removeFixture(dir);
	}
	process.stdout.write('ok - HIDIVE Android sign-in, profile selection, independent sessions, restart and renewal\n');
}
