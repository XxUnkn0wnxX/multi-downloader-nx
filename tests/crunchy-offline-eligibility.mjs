import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
import output from 'node:console';
import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import path from 'node:path';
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
const tv = { ...phone, auth_type: 'device', device_id: 'synthetic-tv', access_token: 'synthetic-tv-token' };
const web = { ...phone, auth_type: 'web', device_id: 'synthetic-web', access_token: 'synthetic-web-token' };
let savedSessions = { android: phone, androidtv: tv, web };
const messages = [];
const debugMessages = [];
const recordedWaits = [];
const languages = [
	{ code: 'eng', cr_locale: 'en-US' },
	{ code: 'jpn', cr_locale: 'ja-JP' },
	{ code: 'spa', cr_locale: 'es-ES' }
];
const deps = {
	'./modules/module.fetch': { requestPreview: new AsyncLocalStorage() },
	path,
	'node:async_hooks': { AsyncLocalStorage },
	'./modules/log': {
		console: { ...output, info: (message) => messages.push(message), error: (message) => messages.push(message), debug: (message) => debugMessages.push(message) }
	},
	'./modules/cdm': { cdm: 'widevine' },
	'./modules/module.langsData': { languages },
	'./modules/module.crunchy-video-catalog': {
		VIDEO_SELECTION_DEFAULTS: { maxVersions: 32, discoveryBatchSize: 8, discoveryTimeoutMs: 90000, qallDiscoveryTimeoutMs: 180000, qallDiscoveryGapMaxExclusiveMs: 1101 },
		formatGroupedVideoQualities: () => '',
		formatVideoCandidate: () => ''
	},
	'./modules/module.crunchy-discovery-scheduler': {
		DiscoveryScheduler: class {
			constructor(_calls, _clock, signal) {
				this.signal = signal;
			}
		}
	},
	'./modules/module.working-indicator': {
		WorkingIndicator: class {
			start() {}
			stop() {}
		}
	},
	'./modules/module.crunchy-playback-status': {
		accountBinding: (id) => 'bound-' + id,
		observePlaybackWait: (directory, binding, response) => {
			if (response.status === 429) recordedWaits.push({ directory, binding, wait: response.headers.get('retry-after') });
		}
	},
	'./modules/module.api-urls': {
		api: {
			me: 'https://api.example.test/me',
			subscription_benefits: (id) => `https://api.example.test/subscriptions/${encodeURIComponent(id)}/benefits`
		},
		domain: { cr_www: 'https://www.example.test', cr_playback: 'https://play.example.test' }
	},
	'./modules/module.cfg-loader': { cfgDir: path.join('/synthetic', 'config'), loadCRSessions: () => ({ sessions: savedSessions }) },
	'./@types/enums': { CrunchyVideoPlayStreams: { android: 'phone', androidtv: 'tv', androidtab: 'tablet', web: 'web' } },
	'./modules/module.crunchy-cli-auth': { crunchyLoginInstruction: (command) => command },
	'./modules/module.crunchy-phone-auth': { phoneUserAgent: (session) => session.device_user_agent, savedWebAuthProfile: () => ({ browser: 'chrome' }) },
	'./modules/module.crunchy-session-store': {
		crunchySessionSlot: (session) => ({ android: 'android', device: 'androidtv', web: 'web' })[session.auth_type] ?? 'legacy'
	},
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
	const first = calls.length;
	for (const [vstream, astream] of [
		['android', 'android'],
		['androidtv', 'androidtv'],
		['web', 'web'],
		['androidtv', 'android']
	]) {
		const configured = await service.resolveDownloadRouting({ vstream, astream, hslang: 'none' });
		assert.equal(configured.video.endpoint, vstream);
		assert.equal(configured.audio.endpoint, astream);
		assert.equal(configured.offline, undefined);
	}
	assert.equal(calls.length, first, 'streaming does not query the offline entitlement');
	const options = Object.freeze({ offlineLic: true, cstream: 'chrome', vstream: 'androidtv', astream: 'chrome', hslang: 'none' });
	benefits = { items: [{ benefit: 'offline_viewing' }] };
	const offline = await service.resolveDownloadRouting(options);
	assert.equal(offline.offline.owner.session, phone);
	assert.equal(offline.video.endpoint, 'android');
	assert.equal(offline.audio, offline.video);
	assert.equal(options.cstream, 'chrome', 'the override does not mutate saved or caller selection');
	for (const cstream of ['web', 'android', 'androidtab', 'androidtv']) {
		const shared = await service.resolveDownloadRouting({ ...options, cstream });
		assert.equal(shared.offline.owner.session, phone, `offline --cstream ${cstream} uses the phone session`);
		assert.equal(shared.video.endpoint, 'android');
		assert.equal(shared.audio, shared.video);
	}
	assert.equal((await service.resolveDownloadRouting(options)).offline.kind, 'offline');
	assert.equal(messages.filter((line) => line === 'Offline route pipeline enabled (--offline-lic). Both vstream & astream tracks use the saved Android phone login.').length, 1);

	benefits = { items: [] };
	assert.equal(await service.resolveDownloadRouting(options), undefined, 'missing entitlement stops the opted-in request');
	assert(messages.some((line) => line.includes('does not have the offline viewing benefit')));
	failed = true;
	assert.equal(await service.resolveDownloadRouting(options), undefined, 'a rate limit stops instead of changing routes');
	failed = false;
	assert.equal(await service.resolveDownloadRouting(options, 'hardsubs are unavailable'), undefined);
	const saved = savedSessions;
	savedSessions = { androidtv: tv, web };
	assert.equal(await service.resolveDownloadRouting(options), undefined, 'experimental mode requires a saved Android phone login');
	assert(messages.some((line) => line.includes('--device android')));
	savedSessions = saved;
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
		argv: { dryRun: true },
		async getData(url, options) {
			requests.push({ url, method: options.method, authorization: options.headers.Authorization, requireHttp2: options.requireHttp2 });
			if (options.method === 'DELETE') return { ok: !closeFailure, res: new Response(null, { status: closeFailure ? 503 : 204 }) };
			if (failure) {
				const res = new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
				options.onResponse?.(res);
				return { ok: false, res };
			}
			return { ok: true, res: Response.json(response) };
		}
	};
	service.debug = true;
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
	assert(debugMessages.some((message) => message === `[Dry-Run] Offline acquisition GET ${requests[0].url}`));
	assert.equal(debugMessages.filter((message) => message === '[Dry-Run] synthetic-content 1080p offline session cleanup: DELETE').length, 1);
	assert(debugMessages.some((message) => message.startsWith('[Dry-Run] synthetic-content 1080p offline session cleanup: HTTP 204')));
	assert(debugMessages.every((message) => !message.includes('synthetic-lease-token') && !message.includes('synthetic-phone-token')));
	service.debug = false;
	service.req.argv.dryRun = false;
	response = { token: 'synthetic-hls-token', url: 'https://www.example.test/manifest/download/synthetic.m3u8?sig=synthetic' };
	const hlsLease = await eligible.acquire('synthetic-content', 720);
	assert.equal(hlsLease.manifestUrl, response.url);
	assert.equal(await hlsLease.close(), true, 'the returned HLS manifest retains the same owned offline lease');
	response = { token: 'synthetic-hls-untrusted', url: 'https://other.example.test/manifest/download/synthetic.m3u8' };
	await assert.rejects(eligible.acquire('synthetic-content', 720), /Invalid offline manifest/);
	assert(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/synthetic-hls-untrusted')));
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
	assert.deepEqual(recordedWaits, [{ directory: path.join('/synthetic', 'config'), binding: 'bound-synthetic-account', wait: '30' }]);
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

{
	const handler = Object.create(module.exports.default.prototype);
	handler.req = {};
	const episode = ['EN', 'JA', 'ES'].map((guid, i) => ({ guid, media_guid: 'MEDIA-' + guid, audio_locale: languages[i].cr_locale }));
	const options = { dryRun: true, hslang: 'none', q: 1, x: 1, discoveryTimmer: 0 };
	const offlineBudget = { used: false };
	const notices = () => messages.filter((message) => message.startsWith('--qall is disabled with --offline-lic')).length;
	const modes = [
		{ result: 'ok', offlineLic: false, qall: true, requested: ['EN'], scanned: ['EN', 'JA', 'ES'], notice: 0 },
		{ result: 'ok', offlineLic: true, qall: true, requested: ['EN'], scanned: ['EN'], notice: 1 },
		{ result: 'ok', offlineLic: true, qall: true, requested: ['JA', 'EN'], scanned: ['EN', 'JA'], notice: 0 },
		{ result: 'fallback', offlineLic: true, qall: false, requested: ['EN'], scanned: ['EN'], notice: 0 },
		{ result: 'hls', offlineLic: true, qall: false, requested: ['EN'], scanned: ['EN'], notice: 0 },
		{ result: 'unsafe', offlineLic: true, qall: false, requested: ['EN'], scanned: ['EN'], notice: 0 }
	];
	for (const { result, offlineLic, qall, requested, scanned, notice } of modes) {
		const items = requested.map((guid) => ({ mediaId: guid, versions: episode, lang: languages[episode.findIndex((version) => version.guid === guid)] }));
		const dubLang = items.map((item) => item.lang.code);
		const data = { data: items, requiredDubLang: dubLang };
		const discoveries = [];
		const passes = [];
		const selectedAudio = [];
		handler.resolvePlaybackRouting = async (opts) => {
			assert.equal(opts.offlineLic, offlineLic);
			return { video: phoneAuth, audio: phoneAuth, checkOffline: async () => ({ kind: 'offline', owner: phoneAuth }) };
		};
		handler.refreshToken = async () => true;
		handler.downloadMediaList = async (passData, passOptions, pass, _reason, route) => {
			assert.equal(passOptions.dryRun, true);
			assert.equal(passOptions.qall, !offlineLic && qall);
			if (pass?.kind === 'audio') selectedAudio.push(...passData.data.map((item) => item.lang.code));
			passes.push({ kind: pass?.kind, offline: !!route.offline });
			return { data: [], error: false };
		};
		selection.exports.discoverVideoCandidates = async (input) => {
			discoveries.push(input);
			if (result === 'hls') {
				assert.equal(input.acceptCurrentManifest(input.sources[0], '#EXTM3U\n'), false);
				assert(messages.at(-1).includes('expected DASH, using HLS'));
				return { status: 'fallback', reason: 'unsupported manifest' };
			}
			if (discoveries.length === 1 && result !== 'ok') return { status: result, reason: 'synthetic result' };
			return {
				status: 'ok',
				entries: [{ source: input.sources[0], family: 'Current', height: 1080 }],
				references: []
			};
		};
		const beforeNotices = notices();
		const queueRecovery = offlineLic && qall ? offlineBudget : { used: false };
		assert.equal(await handler.downloadEpisode(data, { ...options, dubLang, offlineLic, qall, queueRecovery }), result === 'ok');
		assert.equal(notices() - beforeNotices, notice, 'the fallback notice prints once per command');
		assert.deepEqual(
			discoveries.map((input) => !!input.resolutions),
			[offlineLic],
			'a preview only uses the selected backend'
		);
		for (const input of discoveries) {
			assert.deepEqual(
				Array.from(input.sources, (source) => source.guid),
				scanned
			);
			assert.deepEqual(Array.from(input.requested), requested);
			assert.equal(input.qall, (!offlineLic && qall) || requested.length > 1, 'multi-dub pacing applies to both backends');
			assert.equal(input.fixedPauseMs, 0, 'explicit zero pacing is preserved');
		}
		assert.deepEqual(
			passes,
			result === 'ok'
				? [
						{ kind: 'video', offline: offlineLic },
						{ kind: 'audio', offline: offlineLic }
					]
				: []
		);
		assert.deepEqual(selectedAudio, result === 'ok' ? dubLang : [], 'the audio pass retains the selected dub order');
	}
	output.log('Preview backend selection and terminal experimental discovery fixture checks passed.');
}
