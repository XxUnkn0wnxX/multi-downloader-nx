import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import output from 'node:console';
import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import { setTimeout, clearTimeout } from 'node:timers';
import ts from 'typescript';

const { AbortController, Response } = globalThis;
const selectionCode = ts.transpileModule(fs.readFileSync(new URL('../modules/module.crunchy-video-selection.ts', import.meta.url), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;
const selection = { exports: {} };
vm.runInNewContext(selectionCode, {
	module: selection,
	exports: selection.exports,
	AbortController,
	Buffer,
	setTimeout,
	clearTimeout,
	require: (id) =>
		id === './log' ? { console: output } : id === './module.crunchy-video-catalog' ? { VIDEO_SELECTION_DEFAULTS: { requestTimeoutMs: 15000, maxManifestBytes: 1048576 } } : {}
});
const phone = {
	auth_type: 'android',
	account_id: 'synthetic-account',
	device_id: 'synthetic-device',
	device_user_agent: 'synthetic-agent',
	access_token: 'synthetic-phone-token',
	refresh_token: 'synthetic-refresh'
};
const deps = {
	'./modules/module.api-urls': {
		api: {
			me: 'https://api.example.test/me',
			subscription_benefits: (id) => `https://api.example.test/subscriptions/${encodeURIComponent(id)}/benefits`
		},
		domain: { cr_www: 'https://www.example.test', cr_playback: 'https://play.example.test' }
	},
	'./modules/module.cfg-loader': { loadCRSessions: () => ({ sessions: { android: phone } }) },
	'./@types/enums': { CrunchyVideoPlayStreams: { android: 'phone', androidtv: 'tv', androidtab: 'tablet' } },
	'./modules/module.crunchy-session-store': { crunchySessionSlot: (session) => (session.auth_type === 'android' ? 'android' : 'androidtv') },
	'./modules/module.crunchy-video-selection': selection.exports
};
const code = ts.transpileModule(fs.readFileSync(new URL('../crunchy.ts', import.meta.url), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports, require: (id) => deps[id] ?? {}, AbortController, URL, console: output, process: { env: { isGUI: 'true' } } });
const service = Object.create(module.exports.default.prototype);
service.token = phone;
service.verifyPlaybackOwner = async () => true;
service.checkPlaybackSession = async (_slot, selected) => selected;
const calls = [];
let benefits = { items: [{ benefit: 'offline_viewing' }] };
let profile = { external_id: 'synthetic-external-id' };
let failed = false;
service.req = {
	async getData(url, options) {
		calls.push({ url, authorization: options.headers.Authorization, requireHttp2: options.requireHttp2 });
		if (failed) return { ok: false, res: new Response(null, { status: 429 }) };
		return { ok: true, res: Response.json(url.endsWith('/me') ? profile : benefits) };
	}
};
const routing = await service.resolvePlaybackRouting({ vstream: 'android', astream: 'android', novids: false, noaudio: false });
assert(routing);
assert.equal(calls.length, 0, 'eligibility is evaluated lazily');
assert.equal((await routing.checkOffline('en')).reason, 'hardsub');
assert.equal(calls.length, 0, 'hardsub stays on streaming without entitlement requests');
const eligible = await routing.checkOffline('none');
assert.equal(eligible.kind, 'offline');
assert.equal(eligible.owner, routing.video);
assert.deepEqual(
	calls.map((call) => call.url),
	['https://api.example.test/me', 'https://api.example.test/subscriptions/synthetic-external-id/benefits']
);
assert(calls.every((call) => call.authorization === 'Bearer synthetic-phone-token'));
assert(
	calls.every((call) => call.requireHttp2 === true),
	'account requests require HTTP/2'
);
benefits = { items: [{ benefit: 'concurrent_streams.1' }] };
assert.equal((await routing.checkOffline('none')).reason, 'entitlement');
benefits = { items: [null] };
assert.equal((await routing.checkOffline('none')).kind, 'unavailable');
profile = {};
assert.equal((await routing.checkOffline('none')).kind, 'unavailable');
profile = { external_id: 'synthetic-external-id' };
failed = true;
assert.equal((await routing.checkOffline('none')).kind, 'unavailable', 'rate limits are not treated as ineligibility');
failed = false;
const controller = new AbortController();
controller.abort();
assert.equal((await routing.checkOffline('none', controller.signal)).kind, 'unavailable');
const phoneAuth = routing.video;
const tvAuth = { ...phoneAuth, endpoint: 'androidtv', slot: 'androidtv' };
{
	const handler = Object.create(module.exports.default.prototype);
	let eligibility = { kind: 'offline', owner: phoneAuth, acquire: async () => {} };
	let configured = { video: phoneAuth, audio: phoneAuth, checkOffline: async () => { eligibilityChecks++; return eligibility; } };
	let selectedOptions;
	let eligibilityChecks = 0;
	handler.resolvePlaybackRouting = async (options) => {
		selectedOptions = options;
		return configured;
	};
	const options = { hslang: 'none', vstream: 'android', astream: 'android', novids: false, noaudio: false };
	const offline = await handler.resolveDownloadRouting(options, true);
	assert.equal(selectedOptions, options, 'configured sessions are checked with the original selections');
	assert.equal(offline.offline.kind, 'offline');
	assert.equal(offline.video, phoneAuth);
	assert.equal(eligibilityChecks, 1);
	const hardsub = await handler.resolveDownloadRouting({ ...options, hslang: 'en' }, true);
	assert.equal(hardsub, configured, 'hardsubs retain the configured play route');
	assert.equal(await handler.resolveDownloadRouting(options, false), configured, 'requests outside offline discovery keep their configured route');
	for (const video of [tvAuth, { ...tvAuth, endpoint: 'chrome', slot: 'web' }]) {
		configured = { ...configured, video, audio: video };
		assert.equal(await handler.resolveDownloadRouting(options, true), configured);
	}
	configured = { ...configured, video: tvAuth, audio: phoneAuth };
	assert.equal(await handler.resolveDownloadRouting(options, true), configured, 'mixed sessions remain on the configured endpoints');
	assert.equal(eligibilityChecks, 1, 'ineligible routes never query the phone entitlement');
	configured = { ...configured, video: phoneAuth, audio: phoneAuth };
	eligibility = { kind: 'streaming', reason: 'entitlement' };
	assert.equal(await handler.resolveDownloadRouting(options, true), configured, 'a negative entitlement retains streaming');
	eligibility = { kind: 'unavailable', status: 429 };
	assert.equal(await handler.resolveDownloadRouting(options, true), undefined, 'a rate limit stops instead of changing routes');
}
const before = calls.length;
assert.equal((await service.checkOfflineEligibility(tvAuth, phoneAuth, 'none')).reason, 'device');
assert.equal((await service.checkOfflineEligibility(phoneAuth, { ...phoneAuth, session: { ...phone, account_id: 'synthetic-other' } }, 'none')).reason, 'identity');
assert.equal(calls.length, before, 'unsupported routes do not query entitlement');
{
	const requests = [];
	let response = { token: 'synthetic-lease-token', url: 'https://www.example.test/manifest/download/synthetic.mpd?sig=synthetic', audioLocale: 'en-US' };
	let failure = false;
	let closeFailure = false;
	service.refreshPlaybackOwner = async () => true;
	service.req = {
		async getData(url, options) {
			requests.push({ url, method: options.method, authorization: options.headers.Authorization, requireHttp2: options.requireHttp2 });
			if (options.method === 'DELETE') return { ok: !closeFailure, res: new Response(null, { status: closeFailure ? 503 : 204 }) };
			if (failure) return { ok: false, res: new Response(null, { status: 429 }) };
			return { ok: true, res: Response.json(response) };
		}
	};
	const lease = await eligible.acquire('synthetic-content', 1080);
	assert.equal(lease.contentId, 'synthetic-content');
	assert.equal(lease.token, 'synthetic-lease-token');
	assert.equal(lease.manifestUrl, response.url);
	assert.equal(lease.stream.audioLocale, 'en-US');
	assert.equal(requests[0].url, 'https://www.example.test/playback/v2/synthetic-content/android/phone/download?resolution=1080');
	assert.equal(requests[0].authorization, 'Bearer synthetic-phone-token');
	assert.equal(requests[0].requireHttp2, true);
	assert.equal(await lease.close(), true);
	assert.equal(await lease.close(), true);
	assert.equal(requests.filter((item) => item.method === 'DELETE').length, 1, 'a lease is closed at most once');
	assert.equal(requests[1].url, 'https://www.example.test/playback/v1/token/synthetic-content/synthetic-lease-token');
	assert.equal(requests[1].requireHttp2, true);
	response = { token: 'synthetic-shared-token', url: 'https://www.example.test/manifest/download/synthetic.mpd' };
	const firstLease = await eligible.acquire('synthetic-first-content', 1080);
	const secondLease = await eligible.acquire('synthetic-second-content', 1080);
	assert.equal(await service.closeOwnedOfflineLease(firstLease), true, 'cleanup does not depend on a preview token');
	assert.equal(await service.closeOwnedOfflineLease(secondLease, secondLease.token), true);
	assert(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-first-content/synthetic-shared-token')));
	assert(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-second-content/synthetic-shared-token')));
	const mismatchedLease = await eligible.acquire('synthetic-mismatch-content', 1080);
	assert.equal(await service.closeOwnedOfflineLease(mismatchedLease, 'synthetic-wrong-token'), false);
	assert(
		requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-mismatch-content/synthetic-shared-token')),
		'the owned lease is closed even when the preview token is inconsistent'
	);
	closeFailure = true;
	const failedLease = await eligible.acquire('synthetic-failed-close', 1080);
	assert.equal(await service.closeOwnedOfflineLease(failedLease), false);
	assert.equal(await service.closeOwnedOfflineLease(failedLease), false);
	assert.equal(
		requests.filter((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-failed-close/synthetic-shared-token')).length,
		1,
		'uncertain cleanup is not retried'
	);
	closeFailure = false;
	response = { token: 'synthetic-invalid-manifest-token', url: 'https://other.example.test/synthetic.mpd' };
	await assert.rejects(eligible.acquire('synthetic-content', 1080), /Invalid offline manifest/);
	assert(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-invalid-manifest-token')));
	failure = true;
	const previousRequests = requests.length;
	await assert.rejects(eligible.acquire('synthetic-content', 1080), (error) => error.status === 429 && /rate limited/.test(error.message));
	assert.equal(requests.length, previousRequests + 1, 'failed acquisitions are not retried');
	await assert.rejects(eligible.acquire('synthetic-content', 0), /Invalid offline session request/);
	assert.equal(requests.length, previousRequests + 1);
	failure = false;
	response = { token: 'synthetic-owner-change-token', url: 'https://www.example.test/manifest/download/synthetic.mpd' };
	const ownerLease = await eligible.acquire('synthetic-content', 1080);
	phoneAuth.session = { ...phone, account_id: 'synthetic-other-account' };
	const beforeClose = requests.length;
	assert.equal(await ownerLease.close(), false, 'a changed owner must not close under the wrong account');
	assert.equal(requests.length, beforeClose);
	phoneAuth.session = phone;
	let resolveAcquisition;
	let signalStarted;
	let signalClosed;
	const started = new Promise((resolve) => {
		signalStarted = resolve;
	});
	const closed = new Promise((resolve) => {
		signalClosed = resolve;
	});
	service.req = {
		async getData(url, options) {
			if (options.method === 'DELETE') {
				assert.equal(url, 'https://www.example.test/playback/v1/token/synthetic-content/synthetic-late-token');
				signalClosed();
				return { ok: true, res: new Response(null, { status: 204 }) };
			}
			signalStarted();
			return new Promise((resolve) => {
				resolveAcquisition = resolve;
			});
		}
	};
	const cancel = new AbortController();
	const pending = eligible.acquire('synthetic-content', 1080, cancel.signal);
	await started;
	cancel.abort();
	await assert.rejects(pending, /cancelled/);
	resolveAcquisition({ ok: true, res: Response.json({ token: 'synthetic-late-token', url: 'https://www.example.test/manifest/download/synthetic.mpd' }) });
	await closed;
}
service.verifyPlaybackOwner = async (owner) => {
	owner.session = { ...phone, device_id: 'synthetic-replacement-device' };
	return true;
};
assert.equal((await routing.checkOffline('none')).kind, 'unavailable', 'a changed device identity cannot reuse the decision');
assert.equal(calls.length, before);
output.log('Crunchyroll offline eligibility contracts passed');
