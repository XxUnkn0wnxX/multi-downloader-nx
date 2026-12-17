/* global Response */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import YAML from 'yaml';
import { removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const compiled = process.env.ANIDL_HIDIVE_TEST_COMPILED === '1';
const source = compiled ? path.join(root, 'lib') : root;
const ext = compiled ? 'js' : 'ts';
const require = createRequire(import.meta.url);
if (!compiled) require('tsx/cjs');
const load = (name) => require(path.join(source, `${name}.${ext}`));
const pin = 'PIN123';
const anchor = 'fixture-anchor';
const subKey = 'sub-c-11111111-1111-1111-1111-111111111111';
const channel = 'dce.hidive_prod_pinLogin-' + anchor;
const profile = 'fixture|tv.viewer';
const device = 'fixture-tv-device';
const refresh = 'fixture-tv-refresh';
const issuePath = '/v3/token/alt/pin';
const redeemPath = '/v2/token/alt/pin';
const cursor = '12345678901234567';
const activation = 'https://www.hidive.com/tv-login';
const ok = (payload) => ({ ok: true, res: Response.json(payload) });
const fail = (status) => ({ ok: false, res: new Response(null, { status }) });
const event = (message, name = channel) => ({ c: name, d: message });
const packet = (...events) => ok({ t: { t: cursor, r: 7 }, m: events });
const jwt = (tag, viewingProfile = profile, expired = false, account = 'fixture-account') =>
	'fixture.' + Buffer.from(JSON.stringify({ sub: account, exp: expired ? 1 : 4_102_444_800, gue: false, pro: { id: viewingProfile } })).toString('base64url') + '.' + tag;
const legacy = Object.fromEntries(
	['api', 'web', 'android'].map((slot) => [
		slot,
		{
			auth_type: slot,
			authorisationToken: jwt(slot),
			refreshToken: 'fixture-' + slot + '-refresh',
			guest: false,
			account_info: { email: 'fixture@example.invalid' },
			...(slot === 'web' && { web_auth_profile: { userAgent: 'fixture-web-agent' }, viewing_profile_id: profile }),
			...(slot === 'android' && { android_sign_in_id: 'fixture-phone-generation', viewing_profile_id: profile })
		}
	])
);
const home = process.env.ANIDL_TV_FIXTURE;
const tokenFile = (dir) => path.join(dir, 'config', 'hd_new_token.yml');
const readStore = (dir) => YAML.parse(fs.readFileSync(tokenFile(dir), 'utf8'));
const store = (dir, data) => fs.writeFileSync(tokenFile(dir), YAML.stringify(data));

function checkSubscription(address, options, previous) {
	const url = new URL(address);
	assert.equal(url.origin, 'https://endeavor.pubnubapi.com');
	assert.equal(url.pathname, `/v2/subscribe/${subKey}/${channel}/0`);
	assert.match(url.searchParams.get('uuid'), /^[0-9a-f-]{36}$/);
	assert.equal(url.searchParams.get('tt'), previous ? cursor : '0');
	assert.equal(url.searchParams.get('tr'), previous ? '7' : null);
	assert.equal(options.useProxy, true);
	assert.equal(options.redirect, 'error');
	assert.equal(options.quietDebug, true);
	assert.equal(options.headers, undefined);
}

if (home) {
	os.userInfo = () => ({ homedir: home });
	net.Socket.prototype.connect = () => assert.fail('Unexpected network in TV fixture');
	const [mode, ...args] = JSON.parse(process.env.ANIDL_TV_CASE);
	if (mode === 'tty-debug') {
		Object.defineProperty(process.stdout, 'isTTY', { value: true });
		process.env.TERM = 'xterm-256color';
	}
	process.argv = [process.execPath, path.join(source, `index.${ext}`), '--service', 'hidive', ...args];
	const trace = (line) => fs.appendFileSync(path.join(home, 'trace'), line + '\n');
	const Helper = load('modules/module.helper').default;
	Helper.openBrowser = (url) => trace('browser ' + url);
	const { api } = load('modules/module.api-urls');
	Object.assign(api, {
		hd_new_api: 'https://fixture-desktop.invalid/api',
		hd_android_api: 'https://fixture-phone.invalid/api',
		hd_android_userAgent: 'fixture-phone-agent',
		hd_android_apiKey: 'fixture-phone-key',
		hd_androidtv_api: 'https://fixture-tv.invalid/api',
		hd_androidtv_userAgent: 'fixture-tv-agent',
		hd_androidtv_version: 'fixture-tv-version',
		hd_androidtv_apiKey: 'fixture-tv-key',
		hd_androidtv_subscribeKey: subKey
	});
	const { Req } = load('modules/module.fetch');
	let subscribed = false;
	Req.prototype.getData = async (address, options) => {
		const url = new URL(address);
		if (url.hostname === 'endeavor.pubnubapi.com') {
			checkSubscription(address, options, subscribed);
			trace('subscribe');
			if (!subscribed) {
				subscribed = true;
				return packet();
			}
			if (mode === 'approved' || mode === 'tty-debug') await delay(1100);
			return packet(event({ redeemInMillis: 1 }, 'unrelated'), event('{"status":"connected"}'), event('{"redeemInMillis":"1"}'), event({ redeemInMillis: 1 }));
		}
		const endpoint = url.pathname.slice(4);
		const phone = url.hostname === 'fixture-phone.invalid';
		const tv = url.hostname === 'fixture-tv.invalid';
		const slot = tv ? 'androidtv' : phone ? 'android' : options.headers['User-Agent'] === 'fixture-web-agent' ? 'web' : 'api';
		trace(slot + ' ' + endpoint);
		const saved = readStore(home).sessions[slot];
		if (tv) {
			assert.equal(options.headers['User-Agent'], 'fixture-tv-agent');
			assert.equal(options.headers['X-Api-Key'], 'fixture-tv-key');
			assert.equal(options.headers['X-App-Var'], 'fixture-tv-version');
			assert.equal(options.headers.app, 'dice');
			assert.equal(options.useProxy, true);
			assert.equal(options.redirect, 'manual');
			if (endpoint === issuePath || endpoint === redeemPath) {
				assert.equal(options.method, 'POST');
				assert.equal(options.requireHttp2, true);
				assert.equal(options.headers.Authorization, undefined);
				assert.equal(options.headers['x-device-id'], undefined);
				if (endpoint === issuePath) {
					assert.deepEqual(JSON.parse(options.body), { meta: { referrer: 'android_tv', onDeviceRegistration: 'false', onDeviceSubscription: 'false' } });
					return ok({ pin, anchor });
				}
				assert.deepEqual(JSON.parse(options.body), { pin, anchor });
				if (mode === 'tty-debug') load('modules/log').console.debug('Fixture redemption request');
				if (mode === 'bad-redeem') return ok({});
				return ok({ authorisationToken: jwt('redeemed'), refreshToken: refresh, deviceId: device });
			}
			assert.equal(options.headers['x-device-id'], device);
			if (endpoint === '/v1/init/') {
				assert.equal(url.search, '?menuTargetPlatform=TV');
				assert.equal(options.headers.Authorization, `Mixed ${jwt('redeemed')} ${refresh}`);
				assert.equal(options.requireHttp2, true);
				return ok({ authentication: { authorisationToken: jwt('initialized') }, userProfiles: { items: [{ profileId: profile, name: 'Fixture profile' }] } });
			}
			if (endpoint === '/v2/token/refresh') {
				assert.equal(options.headers.Authorization, 'Bearer ' + saved.authorisationToken);
				assert.deepEqual(JSON.parse(options.body), { refreshToken: refresh });
				if (mode === 'revoked') return fail(401);
				return ok({ authorisationToken: jwt('renewed', mode === 'drift' ? 'other-profile' : profile) });
			}
			if (endpoint === '/v2/user/profile' && !['restart', 'drift', 'phone-and-tv'].includes(mode)) {
				assert.equal(options.headers.Authorization, 'Bearer ' + jwt('initialized'));
				return mode === 'bad-profile' ? ok({}) : ok({ contactEmail: 'fixture@example.invalid' });
			}
		} else {
			assert.equal(options.headers['x-device-id'], undefined);
			if (endpoint === '/v2/token/refresh') return ok({ authorisationToken: saved.authorisationToken });
			if (endpoint === '/v1/init/') return ok({ authentication: { authorisationToken: saved.authorisationToken } });
		}
		assert.equal(options.headers.Authorization, 'Bearer ' + saved.authorisationToken);
		if (endpoint === '/v2/user/profile') return ok({ contactEmail: 'fixture@example.invalid' });
		if (endpoint === '/v3/i18n/country-codes') return mode === 'phone-and-tv' && tv ? fail(503) : ok({ callerCountryCode: 'NZ' });
		if (endpoint === '/v4/series/3926') return ok({ id: 3926, seasons: [] });
		assert.fail('Unexpected TV fixture route ' + endpoint);
	};
	await import(pathToFileURL(process.argv[1]).href);
} else {
	const { requestHidiveTvPin } = load('modules/module.hidive-tv-auth');
	for (const mode of ['expiry', 'cancel', 'rate-limit', 'wrong-channel']) {
		const controller = new globalThis.AbortController();
		const events = [];
		let calls = 0;
		const hold = setInterval(() => {}, 1000);
		try {
			const result = await requestHidiveTvPin({
				issue: async () => ok({ pin, anchor }),
				receive: async (url, options) => {
					checkSubscription(url, options, calls > 0);
					if (++calls === 1) {
						if (mode === 'rate-limit') return fail(429);
						return mode === 'wrong-channel' ? packet(event({ redeemInMillis: '1' }, 'other'), event({ status: 'connected' })) : packet();
					}
					await delay(1000, undefined, { signal: options.signal });
					assert.fail('The subscription must be cancelled');
				},
				redeem: () => assert.fail('An unapproved PIN must never redeem'),
				subscribeKey: subKey,
				signal: controller.signal,
				log: (line) => events.push(line),
				write: () => {},
				open: () => {
					if (mode === 'cancel') controller.abort();
				},
				inPlace: false,
				lifetime: 40
			});
			assert.equal(result, undefined);
			assert.match(events.join('\n'), mode === 'rate-limit' ? /HTTP 429/ : mode === 'cancel' ? /sign-in cancelled/ : /PIN expired/);
		} finally {
			clearInterval(hold);
		}
	}

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-hidive-tv-test-'));
	const run = (mode, args, status = 0) => {
		const trace = path.join(dir, 'trace');
		fs.writeFileSync(trace, '');
		const result = spawnSync(process.execPath, ['--import', 'tsx', script], {
			encoding: 'utf8',
			timeout: 12_000,
			env: {
				...process.env,
				ANIDL_TV_FIXTURE: dir,
				ANIDL_HOME: dir,
				isGUI: 'false',
				DOTENV_CONFIG_PATH: path.join(dir, '.env'),
				ANIDL_TV_CASE: JSON.stringify([mode, ...args])
			}
		});
		const output = result.stdout + result.stderr;
		const events = fs.readFileSync(trace, 'utf8');
		assert.equal(result.status, status, `${mode}: ${output} ${result.error ?? ''}\n${events}`);
		assert(![anchor, subKey, refresh, device].some((secret) => output.includes(secret)));
		return { output, events };
	};
	try {
		fs.mkdirSync(path.dirname(tokenFile(dir)));
		store(dir, { version: 1, active: 'web', sessions: legacy });
		const before = fs.readFileSync(tokenFile(dir), 'utf8');
		const tv = ['--device', 'androidtv'];
		const preview = run('preview', [...tv, '--dry-run']);
		assert.equal(preview.events, 'androidtv /v3/token/alt/pin\n');
		assert(
			preview.output.includes(`If your browser doesn’t open, open this link manually.\n${activation}\n\nEnter Code: ${pin}\nExpires in 270 seconds. (Waiting for approval)`)
		);
		assert.equal(fs.readFileSync(tokenFile(dir), 'utf8'), before);
		assert(!fs.readFileSync(path.join(dir, 'logs', 'hidive', 'latest.log'), 'utf8').includes(pin));

		const signed = run('approved', tv);
		assert.equal(
			signed.events,
			[
				'androidtv ' + issuePath,
				'subscribe',
				'browser ' + activation,
				'subscribe',
				'androidtv ' + redeemPath,
				'androidtv /v1/init/',
				'androidtv /v2/user/profile',
				'androidtv /v3/i18n/country-codes',
				''
			].join('\n')
		);
		assert.match(signed.output, /Approved\)[\s\S]*Auth complete!/);
		assert.equal(signed.output.match(/\(Waiting for approval\)/g)?.length, 1);
		assert(!signed.output.includes('\r\x1b[2K'));
		const interactive = run('tty-debug', [...tv, '--debug']);
		const frames = interactive.output.split('\r\x1b[2K').slice(1);
		const waiting = frames.map((frame) => /^Expires in (\d+) seconds\. \(Waiting for approval\)$/.exec(frame)).filter(Boolean);
		assert(waiting.length >= 2);
		assert(Number(waiting[0][1]) > Number(waiting.at(-1)[1]));
		assert(frames.some((frame) => frame.startsWith('[DEBUG] ') && /\n\[DEBUG\] Fixture redemption request\nExpires in \d+ seconds\. \(Approved\)/.test(frame)));
		const saved = readStore(dir);
		assert.equal(saved.active, 'androidtv');
		assert.deepEqual({ ...saved.sessions, androidtv: undefined }, { ...legacy, androidtv: undefined });
		assert.equal(saved.sessions.androidtv.viewing_profile_id, profile);
		assert.equal(saved.sessions.androidtv.android_device_id, device);
		assert.equal(saved.sessions.androidtv.refreshToken, refresh);

		store(dir, { ...saved, active: 'android' });
		const previous = fs.readFileSync(tokenFile(dir), 'utf8');
		assert.doesNotMatch(run('bad-redeem', tv, 1).output, /\(Approved\)/);
		assert.equal(fs.readFileSync(tokenFile(dir), 'utf8'), previous);
		run('bad-profile', tv, 1);
		assert.equal(fs.readFileSync(tokenFile(dir), 'utf8'), previous);
		assert.match(run('drift', ['--check-auth'], 1).output, /Android TV: Unverified/);
		assert.equal(fs.readFileSync(tokenFile(dir), 'utf8'), previous);

		const expired = { ...saved, sessions: { ...saved.sessions, androidtv: { ...saved.sessions.androidtv, authorisationToken: jwt('expired', profile, true) } } };
		store(dir, expired);
		const restart = run('restart', ['--check-status', '--debug']);
		assert.match(restart.events, /^androidtv \/v2\/token\/refresh\nandroidtv \/v4\/series\/3926/);
		assert(restart.output.includes('HIDIVE viewing profile: ' + profile));
		const refreshed = { ...saved.sessions.androidtv, authorisationToken: jwt('renewed') };
		assert.deepEqual(readStore(dir), { ...saved, sessions: { ...legacy, androidtv: refreshed } });
		store(dir, { ...saved, active: 'android' });
		const check = run('phone-and-tv', ['--check-auth']);
		assert.match(check.output, /API: Valid[\s\S]*Web: Valid[\s\S]*Android: Valid[\s\S]*Android TV: Valid/);
		assert.equal(check.output.match(/Your Country: NZ/g)?.length, 3);
		assert.deepEqual(readStore(dir), { ...saved, active: 'android', sessions: { ...legacy, androidtv: refreshed } });

		const missingAndInvalid = {
			...saved,
			active: 'web',
			sessions: { api: legacy.api, web: legacy.web, androidtv: { ...refreshed, refreshToken: '' } }
		};
		store(dir, missingAndInvalid);
		const missingCheck = run('not-ready', ['--check-auth'], 1);
		assert.match(missingCheck.output, /Android: Not present\. Sign in with .*--device android`/);
		assert.match(missingCheck.output, /Android TV: Invalid saved sign-in\. Sign in again with .*--device androidtv`/);
		assert.doesNotMatch(missingCheck.events, /^android/m);
		assert.deepEqual(readStore(dir), missingAndInvalid);
		const download = ['-e', '13', '--vstream', 'androidtv', '--astream', 'android'];
		for (const flags of [[], ['--dry-run']]) {
			const blocked = run('not-ready', [...download, ...flags], 1);
			assert.match(blocked.output, /Video endpoint "androidtv" has an invalid saved sign-in\. Sign in again\.\nRun .*--device androidtv/);
			assert.match(blocked.output, /Audio endpoint "android" has no saved sign-in\. Sign in first\.\nRun .*--device android\b/);
			assert.match(blocked.output, /Check your saved sign-ins with --check-auth/);
			assert.equal(blocked.events, '');
			assert.deepEqual(readStore(dir), missingAndInvalid);
		}

		const revoked = { ...expired, active: 'web' };
		store(dir, revoked);
		const rejectedCheck = run('revoked', ['--check-auth'], 1);
		assert.match(rejectedCheck.output, /Android TV: Invalid saved sign-in \(refresh rejected\)\. Sign in again with .*--device androidtv`/);
		assert.deepEqual(
			rejectedCheck.events.split('\n').filter((event) => event.startsWith('androidtv ')),
			['androidtv /v2/token/refresh']
		);
		const rejectedDownload = run('revoked', ['-e', '13', '--vstream', 'androidtv', '--astream', 'androidtv'], 1);
		assert.match(rejectedDownload.output, /HIDIVE still returned 401 after two recovery attempts\. Stopping\./);
		assert.match(rejectedDownload.output, /HIDIVE Android TV sign-in required\. Run .*--device androidtv/);
		assert.equal(rejectedDownload.events, 'androidtv /v2/token/refresh\nandroidtv /v2/token/refresh\n');
		assert.deepEqual(readStore(dir), revoked);
	} finally {
		removeFixture(dir);
	}
	process.stdout.write('ok - HIDIVE TV PIN UI, approval, expiry, cancellation, atomic slots and renewal\n');
}
