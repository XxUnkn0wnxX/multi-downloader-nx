import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import { createCipheriv } from 'node:crypto';
import output from 'node:console';
import { setTimeout, clearTimeout, setImmediate } from 'node:timers';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import ts from 'typescript';
import { findMuxTools } from '../.github/scripts/fixture-media-tools.mjs';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

const { AbortController, AbortSignal, Response, Headers, queueMicrotask, structuredClone } = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageMetadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
let statusNow;
class StatusDate extends Date {
	static now() {
		return statusNow ?? Date.now();
	}
}
function statusFixtureDir(prefix) {
	const parent = path.join(root, '.tmp');
	fs.mkdirSync(parent, { recursive: true });
	return fs.mkdtempSync(path.join(parent, prefix));
}
async function within(promise) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(Error('late cleanup did not complete')), 1000);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

const require = createRequire(import.meta.url);
function compile(file, deps = {}, overrides = {}) {
	const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		code,
		{
			module,
			exports: module.exports,
			require: (id) => deps[id] ?? (id === './module.http-rate-limit' ? rateLimits : require(id)),
			URL,
			URLSearchParams,
			AbortController,
			AbortSignal,
			setTimeout,
			clearTimeout,
			Buffer,
			process,
			console: output,
			...overrides
		},
		{ filename: file }
	);
	return module.exports;
}
const rateLimits = compile('modules/module.http-rate-limit.ts', {});
const messages = [];
const log = { debug: (...args) => messages.push(args) };
const catalog = compile('modules/module.crunchy-video-catalog.ts');
const scheduler = compile('modules/module.crunchy-discovery-scheduler.ts', { './module.crunchy-video-catalog': catalog }, { performance: { now: () => fakeNow } });
let fakeNow = 0;
scheduler.defaultDiscoveryClock.now = () => fakeNow;
scheduler.defaultDiscoveryClock.sleep = async (ms, signal) => {
	if (signal?.aborted) throw Error('discovery cancelled');
	fakeNow += ms;
};
scheduler.defaultDiscoveryClock.random = () => 0;
const statusModule = compile('modules/module.crunchy-playback-status.ts', { './module.crunchy-discovery-scheduler': scheduler });
for (const [milliseconds, expected] of [
	[0, '0s'],
	[1, '1s'],
	[59000, '59s'],
	[60000, '01:00'],
	[476000, '07:56'],
	[3600000, '01:00:00'],
	[36476000, '10:07:56'],
	[90061000, '25:01:01']
])
	assert.equal(statusModule.formatPlaybackDuration(milliseconds), expected);
const localRetryBoundary = new Date(2026, 10, 16, 23, 59, 59, 1);
const roundedLocalRetry = localRetryBoundary.getTime();
const localRetryText = statusModule.formatLocalRetryTime(roundedLocalRetry);
assert.equal(localRetryText, '17:11:2026 - 00:00:00');
assert.match(localRetryText, /^\d{2}:\d{2}:\d{4} - \d{2}:\d{2}:\d{2}$/);
assert(!localRetryText.includes('T') && !localRetryText.includes('Z'));
const recoveryModule = compile('modules/module.crunchy-playback-recovery.ts');
const manifests = compile('modules/module.crunchy-manifests.ts', { './log': { console: log }, './module.transform-mpd': {}, './module.crunchy-video-catalog': catalog });
const { discoverVideoCandidates, chooseCatalogueVideo, chooseVideoReplacement, chooseRequestedVideo, chooseHlsDubAudio, embeddedAudioNotice, strictTimingFailure, timingNotices } =
	compile('modules/module.crunchy-video-selection.ts', {
		'./log': { console: log },
		'./module.crunchy-video-catalog': catalog,
		'./module.crunchy-discovery-scheduler': scheduler,
		'./module.crunchy-playback-recovery': recoveryModule,
		'./module.crunchy-manifests': manifests
	});
const sources = [
	{ guid: 'EN', locale: 'en-US', languageCode: 'eng' },
	{ guid: 'JA', locale: 'ja-JP', languageCode: 'jpn' }
];
const xml = (id, seconds = 4) =>
	`<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${seconds}S"><BaseURL>https://cdn.example.test/${id}/</BaseURL><Period><AdaptationSet mimeType="video/mp4" frameRate="24"><Representation id="${id}" bandwidth="${id === 'JA' ? 9000000 : 5000000}" width="1920" height="1080"><SegmentTemplate timescale="1" duration="2" initialization="init.mp4" media="seg-$Number$.m4s"/></Representation></AdaptationSet></Period></MPD>`;
async function run({
	mismatch = false,
	ignoreTiming = false,
	failClose = false,
	rateLimited = false,
	oversized = false,
	debug = false,
	duplicateSource = false,
	duplicateTrack = false,
	probeSources = sources,
	acceptCurrentManifest,
	requested = ['EN'],
	noAudio = false,
	resolutions,
	unknownTiming = false,
	includeLegacy = false
} = {}) {
	let active = 0,
		peak = 0;
	const opened = [],
		closed = [],
		requests = [];
	messages.length = 0;
	const input = {
		sources: duplicateSource ? [...probeSources, probeSources[0]] : probeSources,
		acceptCurrentManifest,
		requested,
		noAudio,
		resolutions,
		ordinal: 1,
		ignoreTiming,
		debug,
		headers: {},
		async acquire(source) {
			opened.push(source.guid);
			active++;
			peak = Math.max(active, peak);
			return { token: `token-${source.guid}`, url: `https://example.test/static/${source.guid}/clean/dash/manifest.mpd?sig=one` };
		},
		async close(source, token) {
			closed.push([source.guid, token]);
			active--;
			return !failClose;
		},
		req: {
			async getData(target, options) {
				requests.push([target, options]);
				if (rateLimited) return { ok: false, res: new Response('', { status: 429 }) };
				if (!includeLegacy && (target.includes('/0/clean/') || target.includes('/1/clean/'))) return { ok: false, res: new Response('', { status: 404 }) };
				const id = target.split('/static/')[1].split('/')[0];
				let body = xml(id, mismatch && id === 'JA' ? 6 : 4);
				if (unknownTiming && id === 'EN') body = body.replace(' frameRate="24"', '');
				if (duplicateTrack) body = body.replace('</AdaptationSet>', `${body.match(/<Representation[\s\S]*?<\/Representation>/)[0]}</AdaptationSet>`);
				return { ok: true, res: new Response(oversized ? 'x'.repeat(catalog.VIDEO_SELECTION_DEFAULTS.maxManifestBytes + 1) : body) };
			}
		}
	};
	const result = await discoverVideoCandidates(input);
	return { result, opened, closed, requests, peak, active, messages: [...messages] };
}
const ok = await run();
assert.equal(ok.result.status, 'ok');
assert.equal(ok.result.entries.length, 2);
assert.equal(ok.result.entries[1].source.guid, 'JA');
assert.equal(ok.peak, 1);
assert.equal(ok.active, 0);
assert.deepEqual(ok.closed, [
	['EN', 'token-EN'],
	['JA', 'token-JA']
]);
assert(ok.requests.every(([, options]) => options.quietErrors && options.signal));
assert(!JSON.stringify(ok.result).includes('sig=one'));
const dedup = await run({ duplicateSource: true, duplicateTrack: true });
assert.equal(dedup.result.status, 'ok');
assert.equal(dedup.result.entries.length, 2);
assert.deepEqual(dedup.opened, ['EN', 'JA']);
const mismatched = await run({ mismatch: true });
assert.equal(mismatched.result.status, 'ok');
assert.deepEqual(
	Array.from(mismatched.result.entries, (entry) => entry.source.guid),
	['EN']
);
assert.equal(mismatched.result.timingFallbackReason, 'timing drift 2.00s');
const forced = await run({ mismatch: true, ignoreTiming: true });
assert.equal(forced.result.entries.length, 2);
assert.equal(forced.result.timingFallbackReason, undefined);
assert.equal(forced.result.scores, undefined, 'one requested version never activates coverage scoring');
{
	const regional = { guid: 'IN', locale: 'en-IN', languageCode: 'eng' };
	const scope = {
		probeSources: [...sources, regional, { guid: 'FR', locale: 'fr-FR', languageCode: 'fra' }],
		requested: ['EN', 'JA', 'EN', 'IN'],
		duplicateSource: true,
		duplicateTrack: true,
		includeLegacy: true
	};
	const full = await run(scope);
	const partial = await run({ ...scope, mismatch: true });
	for (const probe of [full, partial]) {
		assert.equal(probe.result.status, 'ok');
		assert.deepEqual(probe.opened, ['EN', 'JA', 'IN', 'FR']);
		assert.deepEqual(
			probe.closed,
			probe.opened.map((guid) => [guid, `token-${guid}`])
		);
		assert.equal(probe.active, 0);
		assert.equal(probe.peak, 1);
		assert.equal(probe.requests.length, 12, 'one Current and two Legacy probes per distinct GUID');
		assert.equal(probe.result.ranked.length, 12);
		assert.equal(probe.result.scores.length, 12);
		for (const [index, score] of probe.result.scores.entries()) {
			assert.equal(score.video, probe.result.ranked[index]);
			assert.deepEqual(
				Array.from(score.results, ({ source }) => [source.guid, source.locale]),
				[
					['EN', 'en-US'],
					['JA', 'ja-JP'],
					['IN', 'en-IN']
				],
				'duplicate GUIDs, Legacy encodes and extra video languages are never extra dubs'
			);
		}
	}
	assert.deepEqual(full.result.entries, full.result.ranked);
	assert.equal(partial.result.entries.length, 0);
	assert.deepEqual(
		Array.from(partial.result.ranked, (entry) => entry.representationKey),
		Array.from(full.result.ranked, (entry) => entry.representationKey)
	);
	const winner = catalog.bestTimingMatch(partial.result.scores);
	assert.equal(winner.matches, 2);
	assert.equal(winner.video.source.guid, 'EN');
	assert.equal(winner.video.family, 'Current');
	assert.equal(winner.results[1].timing.driftSeconds, 2);
	assert.equal(partial.result.scores.at(-1).matches, 1, 'highest bitrate matches only Japanese');
	const unknown = await run({ requested: ['EN', 'JA'], unknownTiming: true });
	assert.deepEqual(
		Array.from(unknown.result.scores, (entry) => entry.matches),
		[0, 1]
	);
	assert.equal(catalog.describeTimingMismatch(unknown.result.scores[1].results[0].timing), 'timing unknown');
	assert.equal(unknown.result.scores[1].results[0].timing.driftSeconds, undefined);
	for (const problem of [{ requested: ['EN', 'missing'] }, { failClose: true }, { oversized: true }, { rateLimited: true }]) {
		const failed = await run({ requested: ['EN', 'JA'], ...problem });
		assert.notEqual(failed.result.status, 'ok');
		assert.equal(failed.result.scores, undefined);
	}
	for (const mode of [{ noAudio: true, ignoreTiming: true }, { resolutions: [1080] }]) {
		const excluded = await run({ requested: ['EN', 'JA'], ...mode });
		assert.equal(excluded.result.status, 'ok');
		assert.equal(excluded.result.scores, undefined);
	}
}
// Use the same captured Current references for every row, including video-only sources.
{
	const english = sources[0],
		japanese = sources[1];
	const french = { guid: 'FR', locale: 'fr-FR', languageCode: 'fra' };
	const german = { guid: 'DE', locale: 'de-DE', languageCode: 'deu' };
	const name = ({ guid }) => ({ EN: 'English', JA: 'Japanese', FR: 'French', DE: 'German' })[guid];
	const video = (source, seconds, mbps, height = 1080) => {
		const [entry] = catalog.inspectVideoManifest(xml(source.guid, seconds), source, 'Current', 'https://cdn.example.test/play.mpd');
		return { ...entry, height, bandwidth: mbps * 1000000, representationKey: [source.guid, seconds, mbps, height].join('/') };
	};
	const catalogue = (ranked, references) => {
		const scores = ranked.map((entry) => catalog.scoreVideoTiming(entry, references));
		return { ranked, references, scores, entries: ranked.filter((_, i) => scores[i].matches === references.length) };
	};
	const en = video(english, 4, 5);
	const ja = video(japanese, 6, 9);
	const fr = video(french, 4, 12);
	const de = video(german, 8, 14);
	const variants = [video(english, 4, 2), video(japanese, 6, 3), en, ja];
	const pair = catalogue(variants, [en, ja]);
	const selection = (data, q = 0) => chooseCatalogueVideo(data, q, true, false);
	const automatic = selection(pair);
	assert.equal(automatic.selected, ja);
	assert.equal(automatic.byQuality, true);
	assert.equal(automatic.entries, variants);
	const numbered = selection(pair, 2);
	assert.equal(numbered.selected, variants[1]);
	assert.equal(numbered.byQuality, false);
	const report = timingNotices(automatic.score, automatic.byQuality, name);
	assert.equal(report.noPair, 'No video in the eligible group matches two dubs. Ignoring timing for this DASH selection only.');
	assert.equal(timingNotices(numbered.score, numbered.byQuality, name).noPair, undefined);
	assert.equal(report.notice, '[Notice] Selected jpn video by quality. 1/2 dubs within tolerance.');
	assert.deepEqual(Array.from(report.warnings), ['English (eng) differs from this video by 2.00 s. Keeping the audio. It may be out of sync.']);
	for (const q of [-1, 1.5, 5, 999]) assert.equal(selection(pair, q).status, 'unavailable');
	const four = catalogue([...variants, fr, de], [en, ja, fr, de]);
	assert.equal(selection(four).selected, fr, 'two exceptions do not discard the agreeing pair');
	assert.equal(selection(four, 6).selected, de, 'one matching dub on a valid numbered choice outranks a higher score elsewhere');
	assert.equal(selection(four, 6).byQuality, false);
	assert.equal(selection(four, 6).score.matches, 1);
	assert.equal(timingNotices(selection(four).score, false, name).warnings.length, 2);
	const strict = chooseCatalogueVideo(four, 0, false, false);
	assert.equal(strict.status, 'strict');
	assert.match(strictTimingFailure(strict.best, name), /fra, 2\/4.*\nJapanese \(jpn\).*\nGerman \(deu\).*\nRemove jpn, deu from --dubLang/);
	const regional = catalogue([en], [en, { ...ja, source: { guid: 'IN', locale: 'en-IN', languageCode: 'eng' } }]);
	assert.doesNotMatch(
		strictTimingFailure(regional.scores[0], ({ locale }) => locale),
		/Remove eng/
	);
	const forced = chooseCatalogueVideo({ ...four, entries: four.ranked }, 0, true, true);
	assert.equal(forced.selected, de);
	assert.equal(forced.allowTimingExceptions, false);
	assert.equal(forced.byQuality, false);
	const all = catalogue([...variants, fr, de], [en, fr]);
	assert.equal(selection(all).selected, fr);
	assert.deepEqual(selection(all, 2).entries, [variants[0], en, fr]);
	assert.equal(selection(all, 2).selected, en);
	assert.equal(selection(all, 4).status, 'unavailable');
	const untimed = { ...ja, timing: undefined };
	const unknown = catalogue([en, untimed], [en, untimed]);
	assert.equal(selection(unknown).score.matches, 0, 'no pair selects the highest quality even with zero matches');
	assert.equal(timingNotices(selection(unknown).score, true, name).warnings.length, 2);
	const fps = { ...en, timing: { ...ja.timing, fps: 30 } };
	assert.match(strictTimingFailure(catalog.scoreVideoTiming(ja, [ja, fps]), name), /English \(eng\) frame rate differs/);

	const rows = [video(german, 4, 1, 360), video(english, 4, 6, 720), video(french, 4, 7, 720), video(japanese, 6, 8, 720), video(english, 4, 9, 720), de];
	const group = catalogue(rows, [en, ja, fr]);
	const replacement = chooseVideoReplacement(selection(group, 5), group, ['EN']);
	assert.equal(replacement.selected, rows[2], 'keep 720p and prefer two matches over the higher bitrate');
	assert.equal(replacement.entries.indexOf(replacement.selected), 2);
	assert.equal(replacement.quality, 5);
	assert.equal(chooseVideoReplacement(selection(group, 6), group, ['EN']), undefined, 'no same-height 1080p alternative');
	assert.equal(chooseVideoReplacement(selection(group, 1), group, ['EN']), undefined, 'no same-height 360p alternative');
	assert.equal(chooseVideoReplacement(selection(group), group, ['EN']).selected, rows[4], 'automatic stays within the preferred Current pool');
	const single = { ...group, entries: rows, scores: undefined, references: [en] };
	const lower = chooseCatalogueVideo(single, 2, false, false);
	assert.equal(lower.selected, rows[1]);
	assert.equal(lower.score, undefined);
	assert.equal(chooseVideoReplacement(lower, single, ['EN']).selected, rows[4]);
	assert.equal(chooseVideoReplacement({ ...lower, selected: { ...lower.selected, height: 0 } }, single, ['EN']), undefined);
	const hiddenRows = Array.from({ length: 8 }, (_, index) => video(english, 4, index + 1, 720));
	const hidden = catalogue(hiddenRows, [en, fr]);
	const chosen = selection(hidden, 2);
	const display = catalog.formatGroupedVideoQualities(
		hiddenRows.map((row) => ({ ...row, text: catalog.formatVideoCandidate(row) })),
		chosen.entries.indexOf(chosen.selected),
		{ compact: true }
	);
	assert.match(display, /\[2\].*2000 kb\/s.*<-- Selected/);
	assert.doesNotMatch(display, /\[1\]/);
	assert.equal(chooseVideoReplacement(chosen, hidden, ['EN']).selected, hiddenRows[7]);
}
{
	const japanese = { name: 'Japanese', code: 'jpn', cr_locale: 'ja-JP' };
	const input = (group, shared = false) =>
		chooseHlsDubAudio(manifests.selectHlsAudio({ mediaGroups: { AUDIO: { dub: group } } }, { attributes: { AUDIO: 'dub' } }, japanese), true, shared);
	const embedded = { language: 'ja-JP', default: true };
	const separate = { language: 'ja-JP', uri: 'japanese.m3u8' };
	assert.equal(input({ embedded, separate }).kind, 'separate');
	assert.equal(input({ embedded, separate }).selected[1], separate);
	assert.equal(input({ embedded, separate }, true).kind, 'main');
	assert.equal(input({ embedded }).kind, 'extra');
	assert.equal(input({ main: { default: true }, local: { uri: 'dub.m3u8' } }).kind, 'separate');
	assert.equal(input({ main: {}, local: { default: true, uri: 'dub.m3u8' } }, true).kind, 'main');
	assert.equal(input({ embedded, other: { language: 'fr-FR', uri: 'other.m3u8' } }).kind, 'extra');
	assert.equal(input({ separate }).kind, 'separate');
	assert.equal(input({ english: { language: 'en-US' } }).kind, 'missing');
	assert.equal(input({}).kind, 'missing');
	const none = manifests.selectHlsAudio({}, { attributes: {} }, japanese);
	assert.equal(chooseHlsDubAudio(none, false, false).kind, 'missing');
	assert.equal(chooseHlsDubAudio(none, true, false).kind, 'extra');
	const notice = '[Notice] [HLS] Japanese (jpn) audio is embedded. Downloading an additional video for its audio only.';
	assert.equal(embeddedAudioNotice(japanese, false), notice);
	assert.equal(embeddedAudioNotice(japanese, true), '[Dry-Run] ' + notice);
}
{
	const requested = ['EN', 'JA'];
	const mixed = await run({ requested, acceptCurrentManifest: (source) => (source.guid === 'JA' ? 'skip-source' : true) });
	assert.equal(mixed.result.status, 'fallback');
	assert.equal(mixed.active, 0);
	assert.deepEqual(mixed.opened, requested);
	assert.equal(mixed.requests.length, 4, 'no legacy probes after a returned HLS master');
	const rows = mixed.result.requestedVideos;
	assert.deepEqual(
		Array.from(rows, (item) => item.source.guid),
		['EN']
	);
	const hls = new Map([['JA', { height: 720, width: 1280, bandwidth: 12000000 }]]);
	const mixedChoice = chooseRequestedVideo(requested, hls, rows, 0);
	assert.equal(mixedChoice.guid, 'EN', 'higher resolution wins across available formats');
	assert.equal(mixedChoice.format, 'DASH');
	assert.equal(mixedChoice.quality, rows[0], 'keep the selected rendition for fresh confirmation');
	assert.equal(mixedChoice.rows[0], rows[0]);
	const low = { ...rows[0], height: 480, width: 720 };
	assert.equal(chooseRequestedVideo(requested, hls, [low, ...rows], 1)?.guid, 'JA', 'compare the chosen row from each source');
	hls.set('EN', { ...hls.get('JA') });
	assert.equal(chooseRequestedVideo(requested, hls, [], 0)?.guid, 'EN', 'ties follow requested order');
	hls.set('JA', { ...hls.get('JA'), bandwidth: 15000000 });
	assert.equal(chooseRequestedVideo(requested, hls, [], 0)?.guid, 'JA', 'a later higher bitrate wins at the same resolution');
	assert.equal(chooseRequestedVideo(requested, new Map(), [], 0), undefined);
}
const badClose = await run({ failClose: true });
assert.equal(badClose.result.status, 'unsafe');
assert.deepEqual(badClose.opened, ['EN']);
const limited = await run({ rateLimited: true });
assert.equal(limited.result.status, 'rate-limited');
assert.deepEqual(limited.opened, ['EN']);
assert.deepEqual(limited.closed, [['EN', 'token-EN']]);
const tooLarge = await run({ oversized: true });
assert.equal(tooLarge.result.status, 'fallback');
assert.deepEqual(tooLarge.closed, [['EN', 'token-EN']]);
const debug = await run({ debug: true });
assert(debug.messages.some((entry) => String(entry[0]).includes('manifest request: https://example.test/')));
assert(debug.messages.some((entry) => String(entry[0]).includes('manifest status: 404')));
let declaredCancel = 0,
	oversizedRequests = 0;
const declaredTooLarge = await discoverVideoCandidates({
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	acquire: async () => ({ token: 'P', url: 'https://example.test/static/EN/clean/dash/manifest.mpd' }),
	close: async () => true,
	req: {
		getData: async () => {
			oversizedRequests++;
			return {
				ok: true,
				res: {
					status: 200,
					headers: { get: () => String(catalog.VIDEO_SELECTION_DEFAULTS.maxManifestBytes + 1) },
					body: {
						cancel: async () => {
							declaredCancel++;
							throw Error('cancel failed');
						}
					}
				}
			};
		}
	}
});
assert.equal(declaredTooLarge.status, 'fallback');
assert.equal(declaredCancel, 1);
assert.equal(oversizedRequests, 1);
const timed = compile(
	'modules/module.crunchy-video-selection.ts',
	{
		'./log': { console: log },
		'./module.crunchy-video-catalog': catalog,
		'./module.crunchy-discovery-scheduler': scheduler,
		'./module.crunchy-playback-recovery': recoveryModule,
		'./module.crunchy-manifests': manifests
	},
	{ setTimeout: (fn) => setTimeout(fn, 0) }
);
let abortSignal;
let timedClosed = 0;
const expired = await timed.discoverVideoCandidates({
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	acquire: async () => ({ token: 'token-EN', url: 'https://example.test/static/EN/clean/dash/manifest.mpd' }),
	close: async () => {
		timedClosed++;
		return true;
	},
	req: {
		getData: async (_url, opts) => {
			abortSignal = opts.signal;
			return { ok: true, res: { status: 200, headers: { get: () => null }, text: () => new Promise(() => {}) } };
		}
	}
});
assert.equal(expired.status, 'rate-limited');
assert.equal(abortSignal.aborted, true);
assert.equal(timedClosed, 1);
let clockReads = 0;
class ExpiredClock extends Date {
	static now() {
		return clockReads++ === 0 ? 0 : 90001;
	}
}
const expiredBefore = compile(
	'modules/module.crunchy-video-selection.ts',
	{
		'./log': { console: log },
		'./module.crunchy-video-catalog': catalog,
		'./module.crunchy-discovery-scheduler': scheduler,
		'./module.crunchy-playback-recovery': recoveryModule,
		'./module.crunchy-manifests': manifests
	},
	{ Date: ExpiredClock }
);
let began = false;
const noLease = await expiredBefore.discoverVideoCandidates({
	clock: { ...scheduler.defaultDiscoveryClock, now: () => (clockReads++ === 0 ? 0 : 90001) },
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	req: {},
	acquire: async () => {
		began = true;
		throw Error('must not run');
	},
	close: async () => true
});
assert.equal(noLease.status, 'rate-limited');
assert.equal(began, false);
const unknown = await discoverVideoCandidates({
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	req: {},
	acquire: async () => {
		throw Error('unknown outcome');
	},
	close: async () => true
});
assert.equal(unknown.status, 'unsafe');

async function androidProbe({ unavailable = false, malformed = false, failClose = false } = {}) {
	const events = [];
	let active = 0;
	let peak = 0;
	const input = {
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		prepareDownload: async () => {
			events.push('download');
			if (unavailable) return { status: 'unavailable' };
			active++;
			peak = Math.max(peak, active);
			return { status: 'ok', token: 'D', url: malformed ? 'not-a-url' : 'https://example.test/download.mpd' };
		},
		acquire: async () => {
			events.push('play');
			active++;
			peak = Math.max(peak, active);
			return { token: 'P', url: 'https://example.test/static/EN/clean/dash/manifest.mpd' };
		},
		resolve: (_source, lease) => {
			events.push('convert');
			return lease.url;
		},
		close: async (_source, token) => {
			events.push(`close-${token}`);
			active--;
			return !failClose;
		},
		req: {
			getData: async (target) => {
				events.push('manifest');
				return target.includes('/0/clean/') || target.includes('/1/clean/')
					? { ok: false, res: new Response('', { status: 404 }) }
					: { ok: true, res: new Response(xml('EN')) };
			}
		}
	};
	return { result: await discoverVideoCandidates(input), events, peak, active };
}
const sequentialAndroid = await androidProbe();
assert.equal(sequentialAndroid.result.status, 'ok');
assert.deepEqual(sequentialAndroid.events.slice(0, 4), ['download', 'close-D', 'play', 'convert']);
assert.equal(sequentialAndroid.events.at(-1), 'close-P');
assert.equal(sequentialAndroid.peak, 1);
assert.equal(sequentialAndroid.active, 0);
const noDownload = await androidProbe({ unavailable: true });
assert.equal(noDownload.result.status, 'ok');
assert.deepEqual(noDownload.events.slice(0, 2), ['download', 'play']);
const malformedDownload = await androidProbe({ malformed: true });
assert.equal(malformedDownload.result.status, 'unsafe');
assert.deepEqual(malformedDownload.events, ['download', 'close-D']);
const failedDownloadClose = await androidProbe({ failClose: true });
assert.equal(failedDownloadClose.result.status, 'unsafe');
assert.deepEqual(failedDownloadClose.events, ['download', 'close-D']);
let revealLate;
let lateClosed;
let openedLate = false;
const lateClosedPromise = new Promise((resolve) => {
	lateClosed = resolve;
});
const lateRun = timed.discoverVideoCandidates({
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	req: {},
	prepareDownload: () =>
		new Promise((resolve) => {
			revealLate = resolve;
		}),
	acquire: async () => {
		openedLate = true;
		throw Error('must not play');
	},
	close: async (_source, token) => {
		lateClosed(token);
		return true;
	}
});
assert.equal((await lateRun).status, 'unsafe');
revealLate({ status: 'ok', token: 'late-D', url: 'https://example.test/download.mpd' });
assert.equal(await within(lateClosedPromise), 'late-D');
assert.equal(openedLate, false);
let revealLatePlay;
let latePlayClosed;
let manifestAfterLate = false;
const latePlayClosedPromise = new Promise((resolve) => {
	latePlayClosed = resolve;
});
const latePlayRun = timed.discoverVideoCandidates({
	sources: [sources[0]],
	requested: ['EN'],
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	req: {
		getData: async () => {
			manifestAfterLate = true;
			throw Error('must not fetch');
		}
	},
	acquire: () =>
		new Promise((resolve) => {
			revealLatePlay = resolve;
		}),
	close: async (_source, token) => {
		latePlayClosed(token);
		return true;
	}
});
assert.equal((await latePlayRun).status, 'unsafe');
revealLatePlay({ token: 'late-P', url: 'https://example.test/late.mpd' });
assert.equal(await within(latePlayClosedPromise), 'late-P');
assert.equal(manifestAfterLate, false);

// Scheduler contracts use one monotonic fake clock: no real pacing sleeps.
function testClock(random = 0) {
	let now = 0;
	const waits = [];
	return {
		clock: {
			now: () => now,
			wallNow: () => Date.parse('Sun, 06 Nov 1994 08:49:00 GMT'),
			random: () => random,
			sleep: async (ms, signal) => {
				if (signal?.aborted) throw Error('discovery cancelled');
				waits.push(ms);
				now += ms;
			}
		},
		advance: (ms) => {
			now += ms;
		},
		waits
	};
}
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(50, f.clock);
	for (let i = 0; i < 8; i++) await pace.dispatch();
	assert.deepEqual(f.waits, []);
	f.advance(200);
	await pace.dispatch();
	assert.deepEqual(f.waits, [50]);
	for (let i = 0; i < 7; i++) await pace.dispatch();
	await pace.dispatch(true); // mandatory closure can overrun the batch
	await pace.dispatch();
	assert.deepEqual(f.waits, [50, 250]);
}
for (const maxCalls of [50, 160, 224]) {
	const f = testClock(1);
	const pace = new scheduler.DiscoveryScheduler(maxCalls, f.clock);
	for (let i = 0; i < maxCalls; i++) await pace.dispatch();
	assert(f.waits.reduce((a, b) => a + b, 0) <= 6000.000001);
	assert(f.waits.every((delay) => delay > 0));
}
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(40, f.clock);
	for (let i = 0; i < 8; i++) await pace.dispatch();
	pace.retry(new Headers({ 'Retry-After': '2' }));
	await pace.dispatch();
	assert.deepEqual(f.waits, [2000]); // max(boundary gap, cooldown)
	pace.retry(new Headers());
	await pace.dispatch();
	pace.retry(new Headers());
	await pace.dispatch();
	assert.deepEqual(f.waits, [2000, 5000, 20000]);
	assert.throws(() => pace.retry(new Headers()), /retries exhausted/);
}
for (const [random, expected] of [
	[0, 250],
	[1, 400]
]) {
	const f = testClock(random);
	const pace = new scheduler.DiscoveryScheduler(20, f.clock);
	for (let i = 0; i < 9; i++) await pace.dispatch();
	assert.deepEqual(f.waits, [expected]);
}
for (const random of [0, 1]) {
	const f = testClock(random);
	const pace = new scheduler.DiscoveryScheduler(80, f.clock, undefined, undefined, 1000);
	for (let i = 0; i < 80; i++) {
		await pace.dispatch();
		f.advance(600);
	}
	assert.equal(f.waits.length, 9);
	assert(
		f.waits.every((wait) => wait === 1000),
		'fixed wait remains exact without response credit or scaling'
	);
	assert.equal(
		f.waits.reduce((a, b) => a + b, 0),
		9000
	);
}
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(80, f.clock, undefined, undefined, 0);
	for (let i = 0; i < 80; i++) await pace.dispatch();
	assert.deepEqual(f.waits, []);
	pace.retry(new Headers({ 'Retry-After': '2' }));
	await pace.dispatch();
	pace.retry(new Headers());
	await pace.dispatch();
	pace.retry(new Headers());
	await pace.dispatch();
	assert.deepEqual(f.waits, [2000, 5000, 20000]);
	assert.throws(() => pace.retry(new Headers()), /retries exhausted/);
}
for (const value of [null, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '0', false]) {
	assert.throws(() => new scheduler.DiscoveryScheduler(9, testClock().clock, undefined, undefined, value), /nonnegative safe integer/);
}
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(9, f.clock, undefined, undefined, 90000);
	for (let i = 0; i < 8; i++) await pace.dispatch();
	await assert.rejects(pace.dispatch(), /deadline/);
	assert.deepEqual(f.waits, []);
}
{
	const f = testClock();
	const abort = new AbortController();
	f.clock.sleep = async (_ms, signal) => {
		abort.abort();
		assert(signal.aborted);
		throw Error('discovery cancelled');
	};
	const pace = new scheduler.DiscoveryScheduler(9, f.clock, abort.signal, undefined, 1000);
	for (let i = 0; i < 8; i++) await pace.dispatch();
	await assert.rejects(pace.dispatch(), /cancelled/);
}

{
	const f = testClock();
	const samples = [0, 0.999, 0.5];
	f.clock.random = () => samples.shift() ?? 0;
	let slow = 0;
	const pace = new scheduler.DiscoveryScheduler(10, f.clock, undefined, undefined, undefined, undefined, true, () => slow++);
	await pace.dispatch();
	f.advance(2500); // ordinary response time does not credit the next delay
	await pace.dispatch();
	await pace.dispatch(true);
	await pace.dispatch();
	assert.deepEqual(f.waits, [700, 1100, 900]);
	await pace.playbackSleep(10000);
	await pace.dispatch();
	assert.deepEqual(f.waits, [700, 1100, 900, 10000]);
	f.advance(90000);
	pace.check();
	pace.check();
	assert.equal(slow, 1);
	assert(pace.remaining() > 0);
	f.advance(90000);
	assert.throws(() => pace.check(), /deadline/);
}
for (const fixed of [0, 1200]) {
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(10, f.clock, undefined, undefined, fixed, undefined, true);
	await pace.dispatch();
	await pace.dispatch();
	assert.deepEqual(f.waits, fixed ? [fixed, fixed] : []);
}

{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(20, f.clock, undefined, undefined, 0, undefined, true);
	pace.reservePlaybackRetry();
	for (let i = 0; i < 4; i++) await pace.dispatch();
	await pace.dispatch();
	assert.deepEqual(f.waits, [750], 'qall override zero retains the retry batch gap');
}

{
	// Maximum admitted version scan uses the real discovery consumer and one shared fake clock.
	const f = testClock(0.999);
	const many = Array.from({ length: 32 }, (_, i) => ({ guid: `V${i}`, locale: 'en-US', languageCode: 'eng' }));
	let requests = 0,
		closes = 0,
		notices = 0;
	const result = await discoverVideoCandidates({
		sources: many,
		requested: ['V0'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		qall: true,
		onSlow: () => notices++,
		acquire: async (source) => {
			requests++;
			return { token: source.guid, url: `https://example.test/static/${source.guid}/clean/dash/manifest.mpd` };
		},
		close: async () => {
			closes++;
			return true;
		},
		req: {
			getData: async (url) => {
				requests++;
				return url.includes('/0/clean/') || url.includes('/1/clean/') ? { ok: false, res: new Response('', { status: 404 }) } : { ok: true, res: new Response(xml('EN')) };
			}
		}
	});
	assert.equal(result.status, 'ok');
	assert.equal(requests, 128);
	assert.equal(closes, 32);
	assert.equal(f.waits.length, 128);
	assert(f.waits.every((ms) => ms === 1100));
	assert.equal(notices, 1);
}

{
	const f = testClock();
	f.advance(179500);
	let acquired = 0;
	const pace = new scheduler.DiscoveryScheduler(5, f.clock, undefined, undefined, undefined, { started: 0, creditedSleep: 0, admittedSleep: 0 }, true);
	const result = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		scheduler: pace,
		acquire: async () => {
			acquired++;
			throw Error('must not acquire');
		},
		close: async () => true,
		req: {}
	});
	assert.equal(result.status, 'rate-limited');
	assert.equal(acquired, 0);
	assert.equal(pace.remaining(), 500);
}

const httpBase = Date.parse('Sun, 06 Nov 1994 08:49:00 GMT');
for (const value of ['Sun, 06 Nov 1994 08:49:37 GMT', 'Sunday, 06-Nov-94 08:49:37 GMT', 'Sun Nov  6 08:49:37 1994']) {
	assert.equal(scheduler.retryAfterMs(value, 'Sun, 06 Nov 1994 08:49:00 GMT', 0), 37000);
	assert.equal(scheduler.retryAfterMs(value, '1.5', httpBase), 37000);
}
assert.equal(scheduler.retryAfterMs('12', null, 0), 12000);
const modernDate = Date.UTC(2026, 10, 15);
assert.equal(scheduler.retryAfterMs('Tuesday, 06-Nov-68 08:49:37 GMT', null, modernDate), Date.UTC(2068, 10, 6, 8, 49, 37) - modernDate);
assert.equal(scheduler.retryAfterMs('Sunday, 06-Nov-77 08:49:37 GMT', null, modernDate), 0, 'dates more than fifty years ahead use the previous century');
assert.equal(scheduler.retryAfterMs('9'.repeat(500), null, 0), Infinity);
for (const value of ['1.5', '-1', '+1', '1e3', '1 second', 'garbage']) assert.equal(scheduler.retryAfterMs(value, null, 0), undefined);
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(5, f.clock);
	assert.throws(() => pace.retry(new Headers({ 'Retry-After': '999999999999999999999999' })), /budget/);
}
async function retryProbe({ failClose = false, stallObserved = false, unsupportedNext = false } = {}) {
	const f = testClock();
	let requests = 0,
		closes = 0;
	const selection = stallObserved ? timed : { discoverVideoCandidates };
	const result = await selection.discoverVideoCandidates({
		sources: unsupportedNext ? sources.slice(0, 2) : [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		acquire: async (source) => ({
			token: 'retry-' + source.guid,
			url: source.guid === sources[0].guid ? 'https://example.test/static/EN/clean/dash/manifest.mpd' : 'https://example.test/master.m3u8'
		}),
		close: async () => {
			closes++;
			return !failClose;
		},
		req: {
			getData: async (url, opts) => {
				requests++;
				if (stallObserved) {
					opts.onResponse(new Response('', { status: 429 }));
					return new Promise(() => {});
				}
				if (requests <= 3) return { ok: false, res: new Response('', { status: 429 }) };
				return url.includes('/0/clean/') || url.includes('/1/clean/') ? { ok: false, res: new Response('', { status: 404 }) } : { ok: true, res: new Response(xml('EN')) };
			}
		}
	});
	return { result, requests, closes, waits: f.waits };
}
{
	const r = await retryProbe();
	assert.equal(r.result.status, 'ok');
	assert.deepEqual(r.waits.slice(0, 3), [1000, 5000, 20000]);
	assert.equal(r.requests, 6);
	assert.equal(r.closes, 1);
	const stalled = await retryProbe({ stallObserved: true });
	assert.equal(stalled.result.status, 'rate-limited');
	assert.equal(stalled.requests, 1);
	assert.equal(stalled.closes, 1);
	const failed = await retryProbe({ failClose: true });
	assert.equal(failed.result.status, 'unsafe');
	assert.equal(failed.result.reason, 'session cleanup failed');
	const recoveredThenUnsupported = await retryProbe({ unsupportedNext: true });
	assert.equal(recoveredThenUnsupported.result.status, 'fallback');
	assert.equal(recoveredThenUnsupported.result.reason, 'unsupported manifest');
	assert.equal(recoveredThenUnsupported.closes, 2, 'both leases close before ordinary metadata fallback after a recovered rate limit');
}
{
	const abort = new AbortController();
	abort.abort();
	let dispatched = 0;
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		signal: abort.signal,
		req: {},
		acquire: async () => {
			dispatched++;
		},
		close: async () => true
	});
	assert.equal(r.status, 'cancelled');
	assert.equal(dispatched, 0);
}
{
	const abort = new AbortController();
	let calls = 0,
		dispatched = 0;
	const f = testClock();
	const originalNow = f.clock.now;
	f.clock.now = () => {
		if (++calls === 3) abort.abort();
		return originalNow();
	};
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		signal: abort.signal,
		clock: f.clock,
		req: {},
		acquire: async () => {
			dispatched++;
		},
		close: async () => true
	});
	assert.equal(r.status, 'cancelled');
	assert.equal(dispatched, 0);
}
{
	const abort = new AbortController();
	let finishAuth;
	let startAuth;
	let playbackStarted = false;
	const refreshing = new Promise((resolve) => {
		finishAuth = resolve;
	});
	const started = new Promise((resolve) => {
		startAuth = resolve;
	});
	const run = discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		signal: abort.signal,
		req: {},
		authorize: () => {
			startAuth();
			return refreshing;
		},
		acquire: async () => {
			playbackStarted = true;
		},
		close: async () => assert.fail('authorization has no playback lease to close')
	});
	await started;
	abort.abort();
	assert.equal((await run).status, 'cancelled');
	finishAuth();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(playbackStarted, false);
}
{
	const abort = new AbortController();
	let reveal,
		closed = 0;
	const completion = new Promise((resolve) => {
		reveal = resolve;
	});
	let started;
	const startedPromise = new Promise((resolve) => {
		started = resolve;
	});
	const run = discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		signal: abort.signal,
		req: {},
		acquire: () => {
			started();
			return completion;
		},
		close: async () => {
			closed++;
			return true;
		}
	});
	await startedPromise;
	abort.abort();
	assert.equal((await run).status, 'unsafe');
	reveal({ token: 'late', url: 'https://example.test/test.mpd' });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(closed, 1);
}
{
	let callback,
		hook,
		cleared = 0;
	let indicatorNow = 0;
	const writes = [];
	const indicatorModule = compile(
		'modules/module.working-indicator.ts',
		{
			'./log': {
				console: output,
				setOutputClearHook: (value) => {
					hook = value;
				}
			}
		},
		{
			setInterval: (fn, ms) => {
				assert.equal(ms, 100);
				callback = fn;
				return 1;
			},
			clearInterval: () => {
				cleared++;
			},
			Date: { now: () => indicatorNow },
			process
		}
	);
	const indicator = new indicatorModule.WorkingIndicator(true, { write: (s) => writes.push(s) });
	indicator.start();
	assert.equal(writes.length, 0);
	callback();
	assert(writes.join('').includes('Discovering video qualities'));
	indicator.waiting(2, 5000);
	callback();
	assert(writes.at(-1).includes('Retrying video manifest (2/3 in 5s)'));
	indicatorNow += 1000;
	callback();
	assert(writes.at(-1).includes('Retrying video manifest (2/3 in 4s)'));
	indicatorNow += 1000;
	callback();
	assert(writes.at(-1).includes('Retrying video manifest (2/3 in 3s)'));
	indicatorNow += 1000;
	callback();
	assert(writes.at(-1).includes('Retrying video manifest (2/3 in 2s)'));
	indicatorNow += 1000;
	callback();
	assert(writes.at(-1).includes('Retrying video manifest (2/3 in 1s)'));
	indicator.waiting(1, 5000, 'playback', 1, 2);
	callback();
	assert(writes.at(-1).includes('Retrying playback (1/2 in 5s)'));
	indicatorNow += 1000;
	callback();
	assert(writes.at(-1).includes('Retrying playback (1/2 in 4s)'));
	indicator.extraTime();
	callback();
	assert(writes.at(-1).includes('Retrying playback'));
	indicator.waiting(0, 0);
	indicator.slot(2, 2, 5000);
	callback();
	assert(writes.at(-1).includes('Waiting for playback slot'));
	indicator.phase('Checking remaining sessions…');
	callback();
	assert(writes.at(-1).includes('Checking remaining sessions…'));
	indicator.phase('Discovering video qualities');
	callback();
	assert(writes.at(-1).endsWith('Discovering all qualities is taking extra time'));
	hook();
	assert(writes.join('').includes('\x1b[?25h'));
	indicator.stop();
	indicator.stop();
	assert.equal(cleared, 1);
	assert.equal(hook, undefined);
	const resetWrites = [];
	const resetIndicator = new indicatorModule.WorkingIndicator(true, { write: (s) => resetWrites.push(s) }, 'Clearing playback sessions…');
	resetIndicator.start();
	callback();
	assert(resetWrites.join('').includes('Clearing playback sessions…'));
	resetIndicator.stop();
	assert(resetWrites.join('').includes('\x1b[?25h'));
	assert.equal(hook, undefined);
	const disabled = new indicatorModule.WorkingIndicator(false, { write: () => assert.fail('disabled spinner wrote output') });
	disabled.start();
	disabled.stop();
}

{
	// One retry budget spans different manifest families.
	const f = testClock();
	const counts = new Map();
	let closed = 0;
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		acquire: async () => ({ token: 'P', url: 'https://example.test/static/EN/clean/dash/manifest.mpd' }),
		close: async () => {
			closed++;
			return true;
		},
		req: {
			getData: async (url) => {
				const count = (counts.get(url) ?? 0) + 1;
				counts.set(url, count);
				if (count === 1 || (url.includes('/1/clean/') && count === 2)) return { ok: false, res: new Response('', { status: 429 }) };
				return { ok: true, res: new Response(xml('EN')) };
			}
		}
	});
	assert.equal(r.status, 'rate-limited');
	assert.equal(r.reason, 'manifest rate limited: retries exhausted');
	assert.equal(r.entries, undefined, 'exhausted shared retries return no partial candidate catalogue');
	assert.equal(
		[...counts.values()].reduce((a, b) => a + b, 0),
		6
	);
	assert.equal(closed, 1);
	assert.deepEqual(f.waits.slice(0, 3), [1000, 5000, 20000]);
}
{
	// Cancel a paced boundary while holding a lease; closure must not inherit abort.
	const abort = new AbortController();
	let calls = 0,
		closes = 0;
	const f = testClock();
	f.clock.sleep = async () => {
		abort.abort();
		throw Error('discovery cancelled');
	};
	const r = await discoverVideoCandidates({
		sources: [sources[0], sources[1]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		signal: abort.signal,
		acquire: async (source) => ({ token: source.guid, url: `https://example.test/static/${source.guid}/clean/dash/manifest.mpd` }),
		close: async (_source, _token, signal) => {
			assert.equal(signal.aborted, false);
			closes++;
			return true;
		},
		req: {
			getData: async (url) => {
				calls++;
				return url.includes('/0/clean/') || url.includes('/1/clean/') ? { ok: false, res: new Response('', { status: 404 }) } : { ok: true, res: new Response(xml('EN')) };
			}
		}
	});
	assert.equal(r.status, 'cancelled');
	assert.equal(calls, 5);
	assert.equal(closes, 2);
}
{
	// A token that settles just before abort still has exactly one cleanup owner.
	const abort = new AbortController();
	let closed = 0;
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		signal: abort.signal,
		req: {},
		acquire: () => {
			const result = Promise.resolve({ token: 'race', url: 'https://example.test/test.mpd' });
			queueMicrotask(() => abort.abort());
			return result;
		},
		close: async () => {
			closed++;
			return true;
		}
	});
	assert.equal(r.status, 'unsafe');
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(closed, 1);
}

{
	// A rate response followed by expiry during cleanup must not fall back.
	const f = testClock();
	let calls = 0;
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		acquire: async () => ({ token: 'deadline', url: 'https://example.test/static/EN/clean/dash/manifest.mpd' }),
		close: async () => {
			f.advance(90000);
			return true;
		},
		req: {
			getData: async (url) => {
				calls++;
				if (calls === 1) return { ok: false, res: new Response('', { status: 429 }) };
				return url.includes('/0/clean/') || url.includes('/1/clean/') ? { ok: false, res: new Response('', { status: 404 }) } : { ok: true, res: new Response(xml('EN')) };
			}
		}
	});
	assert.equal(r.status, 'rate-limited');
	assert.equal(r.reason, 'discovery timed out');
}
{
	const r = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		req: {},
		acquire: async () => {
			throw Error('playback HTTP 429');
		},
		close: async () => true
	});
	assert.equal(r.status, 'unsafe');
	assert.equal(r.reason, 'playback HTTP 429');
}

output.log('Crunchy global metadata discovery contracts passed');

const languageItems = [
	{ code: 'eng', cr_locale: 'en-US', locale: 'en', name: 'English', language: 'English' },
	{ code: 'jpn', cr_locale: 'ja-JP', locale: 'ja', name: 'Japanese', language: 'Japanese' }
];
const reportLangData = compile('modules/module.langsData.ts');
const langData = {
	languages: languageItems,
	compactLanguageTags: reportLangData.compactLanguageTags,
	compactCrunchyDubTags: reportLangData.compactCrunchyDubTags,
	crunchyDubDisplayTag: reportLangData.crunchyDubDisplayTag,
	findLang: (locale) => languageItems.find((language) => language.cr_locale === locale) ?? languageItems[0],
	fixLanguageTag: (locale) => locale,
	fixAndFindCrLC: (locale) => languageItems.find((language) => language.cr_locale === locale) ?? languageItems[0],
	sortTags: (items) => items,
	locale2language: () => languageItems[0],
	sortSubtitles: (items) => items,
	subsFile: (base, index, lang, cc, tag, signs, format) => `${base}.${index}.${lang.cr_locale}.${cc ? tag : signs ? 'Signs' : 'Sub'}.${format}`
};
const activeTokens = new Set();
let peakTokens = 0,
	downloadCounter = 0;
const own = (token) => {
	activeTokens.add(token);
	peakTokens = Math.max(peakTokens, activeTokens.size);
	return token;
};
const fileWrites = new Map(),
	fileDeletes = [];
const mediaLogs = [],
	licenseCalls = [],
	downloads = [],
	decrypterCalls = [],
	pipelineEvents = [],
	mediaRequests = [],
	archiveWrites = [],
	muxCalls = [];
const fakePssh = Buffer.from('synthetic-pssh').toString('base64');
const japaneseAudioPssh = Buffer.from('synthetic-japanese-audio').toString('base64');
const audioDebugAuth = 'synthetic-audio-debug-user-auth';
const frenchAudioPssh = Buffer.from('synthetic-french-audio').toString('base64');
const japaneseAudioKey = '0123456789abcdef0123456789abcdef';
const control = {
	mismatch: false,
	reorder: false,
	vanish: false,
	failClose: false,
	sharedAudio: false,
	distinctAudio: false,
	hard: false,
	reorderBase: false,
	lateMismatch: false,
	audioClear: false,
	videoClear: false,
	playbackReject: undefined,
	playbackRefusals: undefined,
	refusalAfter: 0,
	refusalBody: undefined,
	refusalTransportError: false,
	downloadUnknown: false,
	downloadErrorStatus: false,
	refusalRetryAfter: undefined,
	nonzeroVerification: false,
	failRecoveryClose: false,
	downloadRefusals: 0,
	audioRefusals: 0,
	benefitDelayMs: 0,
	capacityLimit: 1,
	benefitsPayload: undefined,
	sessionSequence: undefined,
	rateFresh: false,
	rateDiscovery: false,
	failLicense: false,
	hls: false,
	hlsMany: false,
	downloadReject: false,
	downloadRate: false,
	downloadMalformed: false,
	downloadMissingToken: false,
	close202: false,
	deferExecDownload: false,
	close202ExecOnly: false,
	failAudioClose: false,
	failFirstDubClose: false,
	audioReject: '',
	videoReject: false,
	stallHead: false,
	badHead: 0,
	freshStructure: '',
	durationDrift: false,
	legacyMissing: false,
	allUnknown: false,
	fpsMismatch: false
};
let oldSessionActive = true;
let tokenCounter = 0;
let fastTimers = false;
let boundedTimers = 0;
let releaseExecutionDownload;
let notifyLateClose;
const mediaLocale = (source) => (source.startsWith('JA') ? 'ja-JP' : source === 'FR' ? 'fr-FR' : 'en-US');
const mediaMpd = (source, family, japaneseVariant = family === 'current' ? control.japaneseAudio : undefined) => {
	const bandwidth =
		source === 'FR' ? 15000000 : source === 'JA2' && family === '1' ? 14000000 : source === 'JA' && family === '1' ? 13000000 : source.startsWith('JA') ? 9000000 : 5000000;
	const locale = mediaLocale(source);
	const duration = control.durationDrift && source === 'JA' && (control.durationDrift !== 'legacy' || family === '1') ? 'PT6S' : 'PT4S';
	const fps =
		control.allUnknown || (control.mismatch && source === 'JA') || (control.lateMismatch && source === 'EN' && tokenCounter >= 4)
			? ''
			: control.fpsMismatch && source === 'JA'
				? ' frameRate="23.5"'
				: ' frameRate="24"';
	const fresh = source === 'JA' && family === '1' && tokenCounter >= 3;
	const other =
		fresh && control.reorder
			? '<Representation id="other" bandwidth="1000000" width="640" height="360"><SegmentTemplate timescale="1" duration="2" initialization="other.mp4" media="other-$Number$.m4s"/></Representation>'
			: '';
	const id = fresh && control.vanish ? 'vanished' : 'video';
	const protection = `<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"><cenc:pssh>${fakePssh}</cenc:pssh></ContentProtection>`;
	const videoAddress =
		(control.stallHead || control.badHead) && source === 'JA' && family === '1'
			? '<BaseURL>selected.mp4?sig=head</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase>'
			: '<SegmentTemplate timescale="1" duration="2" initialization="init.mp4" media="seg-$Number$.m4s"/>';
	const videoProtection = control.videoClear ? '' : control.videoMissingInit ? protection.replace(/<cenc:pssh>.*?<\/cenc:pssh>/, '') : protection;
	const audioProtection = control.audioClear ? '' : protection;
	const alternatives = [`<BaseURL>https://cdn.example.test/${source}/${family}/branch-a/</BaseURL>`, `<BaseURL>https://cdn.example.test/${source}/${family}/branch-b/</BaseURL>`];
	const bases =
		control.reorderBase && source === 'JA' && family === '1'
			? fresh
				? alternatives.reverse().join('')
				: alternatives.join('')
			: `<BaseURL>https://cdn.example.test/${source}/${family}/</BaseURL>`;
	const audio = `<AdaptationSet mimeType="audio/mp4" lang="${locale}">${audioProtection}<Representation id="low" bandwidth="128000"><SegmentTemplate timescale="1" duration="2" initialization="low-init.mp4" media="low-$Number$.m4s"/></Representation><Representation id="high" bandwidth="192000"><SegmentTemplate timescale="1" duration="2" initialization="high-init.mp4" media="high-$Number$.m4s"/></Representation></AdaptationSet>`;
	const alternate = `<AdaptationSet mimeType="audio/mp4" lang="fr-FR">${audioProtection.replace(fakePssh, frenchAudioPssh)}<Representation id="french" bandwidth="192000"><SegmentTemplate timescale="1" duration="2" initialization="french-init.mp4" media="french-$Number$.m4s"/></Representation></AdaptationSet>`;
	const mixed = source === 'JA' && japaneseVariant;
	let japaneseAudio = mixed === 'missing-protection' ? audio.replace(/<cenc:pssh>.*?<\/cenc:pssh>/, '') : audio.replace(fakePssh, japaneseAudioPssh);
	if (mixed === 'trace-conflict' || mixed === 'trace-redirect' || mixed === 'all-audio-conflicts') {
		japaneseAudio = japaneseAudio.replace(/(initialization|media)="([^"]+)"/g, (_, field, filename) => {
			const pathLocale = mixed === 'all-audio-conflicts' || (mixed === 'trace-conflict' && filename.startsWith('high-')) ? 'frfr' : 'jajp';
			return `${field}="dash/audio/main/${pathLocale}/${filename}?t=synthetic-cdn-signature&amp;access_token=${audioDebugAuth}"`;
		});
		if (mixed === 'trace-conflict' && audioProtection)
			japaneseAudio = japaneseAudio.replace(/(<Representation id="high"[^>]*>)/, '$1' + audioProtection.replace(fakePssh, frenchAudioPssh));
	}
	const tracks = mixed === 'french-only' ? alternate : mixed ? japaneseAudio + alternate : audio;
	const audioTracks = mixed === 'grouped' ? tracks.replaceAll(/(<AdaptationSet[^>]*>)/g, '$1<Label>Main</Label>') : tracks;
	const result = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="${duration}">${bases}<Period><AdaptationSet mimeType="video/mp4"${fps}>${videoProtection}${other}<Representation id="${id}" bandwidth="${bandwidth}" width="1920" height="1080">${videoAddress}</Representation></AdaptationSet>${audioTracks}</Period></MPD>`;
	if (fresh && control.freshStructure === 'dynamic') return result.replace('type="static"', 'type="dynamic"');
	if (fresh && control.freshStructure === 'multi')
		return result.replace(
			'</MPD>',
			'<Period><AdaptationSet mimeType="video/mp4"><Representation id="tail" bandwidth="1000000" width="640" height="360"><SegmentTemplate timescale="1" duration="2" initialization="tail-init.mp4" media="tail-$Number$.m4s"/></Representation></AdaptationSet></Period></MPD>'
		);
	return result;
};
const mediaLogger = {
	info: (...a) => {
		if (control.strictLicense && (String(a[0]).startsWith('Selected video:') || String(a[0]).startsWith('Available Audio Qualities:')))
			mediaRequests.push({ method: 'SELECT', target: String(a[0]) });
		mediaLogs.push(Object.assign(a, { licenseCount: licenseCalls.length, downloadCount: downloads.length }));
	},
	warn: (...a) => mediaLogs.push(a),
	error: (...a) => mediaLogs.push(a),
	debug: (...a) => mediaLogs.push(a)
};
const selectedHeads = [];
const dashAudioTraceLines = () => mediaLogs.map(([line]) => String(line)).filter((line) => line.startsWith('[DEBUG] DASH audio '));
const audioTraceLogMask = compile('modules/module.log-mask.ts');
audioTraceLogMask.registerLogCredentials('trace-fixture', { access_token: audioDebugAuth }, ['access_token']);
function traceFixtureAudioRequest({ observeMediaRequest, m3u8json }, redirect = false) {
	if (!observeMediaRequest) return;
	const segment = m3u8json.segments[0];
	const init = segment.map.uri;
	const url = segment.uri;
	observeMediaRequest({ part: 'initialization', backend: 'native', url: init, range: 'bytes=0-1679', response: { status: 206, url: init } });
	const media = { part: 'media', backend: 'native', url, range: 'bytes=1680-501679', response: { status: 206, url } };
	observeMediaRequest(media);
	observeMediaRequest({ ...media, range: 'bytes=501680-1001679' });
	if (redirect) {
		const final = url.replace('/audio/main/jajp/', '/audio/main/frfr/').replace('cdn.example.test', 'redirect.example.test');
		observeMediaRequest({
			...media,
			range: 'bytes=1001680-1501679',
			response: { status: 206, redirected: true, url: final }
		});
	}
}
let selectedReqInstances = 0;
const realTransform = compile('modules/module.transform-mpd.ts', {
	'./module.langsData': langData,
	'./log': { console: mediaLogger },
	'./module.fetch': {
		Req: class {
			constructor() {
				selectedReqInstances++;
			}
			async getData(target, options) {
				selectedHeads.push({ target, signal: options.signal });
				if (control.badHead) return { ok: false, res: { status: control.badHead, headers: { get: () => '150' } } };
				if (control.stallHead) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('HEAD aborted')), { once: true }));
				throw Error('Unexpected HEAD');
			}
		}
	}
});
assert.equal(selectedReqInstances, 0, 'manifest import does not construct a request client');
const realManifests = compile('modules/module.crunchy-manifests.ts', {
	'./module.transform-mpd': realTransform,
	'./log': { console: mediaLogger },
	'./module.crunchy-video-catalog': catalog
});
const realSelection = compile(
	'modules/module.crunchy-video-selection.ts',
	{
		'./log': { console: mediaLogger },
		'./module.crunchy-video-catalog': catalog,
		'./module.crunchy-discovery-scheduler': scheduler,
		'./module.crunchy-playback-recovery': recoveryModule,
		'./module.crunchy-manifests': realManifests
	},
	{
		setTimeout: (fn, ms) => {
			boundedTimers++;
			return setTimeout(fn, fastTimers ? 0 : ms);
		}
	}
);
let cliArgs = {};
const indicatorWaits = [];
let sessionBarrier;
let indicatorStarts = 0,
	indicatorStops = 0;
let stopAtCliArguments = false;
const cliBannerSentinel = new Error('stop after CLI banner');
let fakeMergeResult = false;
let fakeMuxerPresent = true;
let muxCleanupCount = 0;
let muxTimingCount = 0;
let observedMerger;
const fixtureFontData = {
	root: 'https://fonts.example.test/',
	assFonts: () => [],
	fontFamilies: {},
	fontMime: () => 'application/x-truetype-font'
};
class MergerFixture {
	constructor(options) {
		observedMerger = options;
	}
	static makeFontsList() {
		return [];
	}
	static checkMerger() {
		return fakeMuxerPresent ? { FFmpeg: 'fake' } : {};
	}
	async createDelays() {
		muxTimingCount++;
	}
	async merge() {
		return fakeMergeResult;
	}
	cleanUp() {
		muxCleanupCount++;
	}
}
let expectGuiArguments = false;
const mediaDeps = {
	'./modules/module.fetch': { requestPreview: new AsyncLocalStorage() },
	'./modules/module.app-args': {
		appArgv: (_cfg, isGUI, provider) => {
			if (expectGuiArguments) assert.deepEqual([isGUI, provider], [true, 'crunchy']);
			if (stopAtCliArguments) throw cliBannerSentinel;
			return cliArgs;
		}
	},
	'./modules/module.crunchy-device-auth': {},
	'./modules/module.crunchy-cli-auth': {
		cliInvocation: () => 'aniDL',
		crunchyCliAuthDecision: () => ({ kind: 'continue' }),
		crunchyLoginInstruction: (options) => `Keep your Crunchyroll command and replace its options with:\n  ${options}`
	},
	'./modules/module.crunchy-phone-auth': compile('modules/module.crunchy-phone-auth.ts', {
		'./module.web-profile': compile('modules/module.web-profile.ts'),
		'./module.api-urls': { api: {}, domain: {} },
		'./module.crunchy-device-auth': {},
		'./module.crunchy-phone-runtime': {}
	}),
	'./modules/module.crunchy-session-store': compile('modules/module.crunchy-session-store.ts'),
	'./package.json': packageMetadata,
	'./modules/module.account-display': compile('modules/module.account-display.ts'),
	'./modules/module.fork-display': compile('modules/module.fork-display.ts'),
	child_process: {
		spawnSync(binary, args, options) {
			assert.equal(binary, 'fake');
			assert.equal(options.timeout, 15000);
			assert.equal(options.maxBuffer, 1024 * 1024);
			assert.deepEqual(Array.from(args.slice(0, 7)), ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', downloads.at(-1).output]);
			mediaRequests.push({ method: 'LOCAL_AUDIO_CHECK', target: downloads.at(-1).output });
			return { status: control.missingHlsAudio ? 1 : 0, stdout: '' };
		}
	},
	fs: {
		existsSync: () => true,
		statSync: () => ({ isFile: () => true, size: 512 }),
		mkdirSync: () => {
			throw Error('unexpected mkdir');
		},
		unlinkSync(file) {
			fileDeletes.push(file);
			fileWrites.delete(file);
		},
		writeFileSync(file, body) {
			fileWrites.set(file, body);
		},
		copyFileSync() {}
	},
	'./modules/log': { console: mediaLogger },
	'./modules/module.langsData': langData,
	'./modules/module.fontsData': fixtureFontData,
	'./modules/module.vtt2ass': { default: () => '[Script Info]\nPlayResX: 1920\nPlayResY: 1080', __esModule: true },
	'./modules/module.transform-mpd': realTransform,
	'./modules/module.crunchy-manifests': realManifests,
	'./modules/module.crunchy-video-catalog': catalog,
	'./modules/module.crunchy-video-selection': realSelection,
	'./modules/module.crunchy-playback-recovery': recoveryModule,
	'./modules/module.account-rate-limits': compile('modules/module.account-rate-limits.ts'),
	'./modules/module.crunchy-playback-status': statusModule,
	'./modules/module.crunchy-discovery-scheduler': scheduler,
	'./modules/module.working-indicator': {
		WorkingIndicator: class {
			start() {
				indicatorStarts++;
			}
			stop() {
				indicatorStops++;
			}
			extraTime() {}
			phase() {}
			slot() {}
			waiting(...args) {
				indicatorWaits.push(args);
			}
		}
	},
	'./modules/module.cfg-loader': {
		cfgDir: undefined,
		loadBinCfg: async () => ({ ffmpeg: 'fake', mp4decrypt: 'fake' }),
		loadCRSessions: () => ({ sessions: {} }),
		saveRefreshedCRToken: () => assert.fail('unexpected saved session write'),
		withCRTokenRefreshLock: (_slot, fn) => fn()
	},
	'./modules/module.api-urls': {
		api: {
			crunchyDefHeader: {},
			content_cms: 'https://api.example.test/content/v2/cms',
			cms_bucket: 'https://api.example.test/cms/v2',
			content_music: 'https://api.example.test/content/v2/music',
			drm_widevine: 'https://license.example.test/streaming',
			drm_widevine_offline: 'https://www.example.test/license/v1/download/license/widevine',
			drm_widevine_offline_backup: 'https://license.example.test/v1/download/license/widevine',
			cms_auth: 'https://api.example.test/cms-auth',
			me: 'https://api.example.test/me',
			streaming_sessions: 'https://api.example.test/sessions',
			subscription_benefits: (id) => 'https://api.example.test/subs/v1/subscriptions/' + encodeURIComponent(id) + '/benefits',
			profile: 'https://api.example.test/profile'
		},
		domain: { cr_www: 'https://www.crunchyroll.com', cr_playback: 'https://cr-play-service.prd.crunchyrollsvc.com' }
	},
	// Keep a distinct audio route for the untyped legacy-session fixtures below.
	'./@types/enums': {
		CrunchyVideoPlayStreams: { androidtv: 'video', legacyAudio: 'video', android: 'phone', androidtab: 'tablet' },
		CrunchyAudioPlayStreams: { androidtv: 'audio', legacyAudio: 'audio', android: 'phone', androidtab: 'tablet' }
	},
	'./modules/cdm': {
		canDecrypt: true,
		cdm: 'widevine',
		getOfflineKeysWVD: async (pssh, url, headers, signal, _recordFailure, backup, request) => {
			assert.equal(request, service.req, 'offline licensing uses the provider request');
			licenseCalls.push({ pssh, url, headers, signal, backup, mediaStarted: downloads.length });
			return [{ kid: 'synthetic', key: 'synthetic' }];
		},
		getKeysWVD: async (pssh, url, headers, _recordFailure, request) => {
			assert.equal(request, service.req, 'streaming licensing uses the provider request');
			if (control.strictLicense) {
				const response = await service.req.getData(url, { method: 'POST', headers, body: 'synthetic-license-request' });
				if (!response.ok) return [];
			}
			licenseCalls.push({ pssh, headers });
			mediaRequests.push({ method: 'LICENSE', target: headers['x-cr-video-token'] });
			return control.failLicense ? [] : [{ kid: 'synthetic', key: pssh === japaneseAudioPssh ? japaneseAudioKey : 'synthetic' }];
		}
	},
	'./modules/hls-download': {
		default: class {
			constructor(options) {
				assert.equal(options.request, service.req, 'transfer uses the provider request');
				this.options = options;
			}
			async download() {
				mediaRequests.push({ target: this.options.output, method: 'MEDIA' });
				downloads.push(this.options);
				pipelineEvents.push({ kind: 'transfer', output: this.options.output });
				control.onMediaDownload?.(this.options);
				if (control.nativeDownload) return new control.nativeDownload(this.options).download();
				if (control.failTransferFor && this.options.m3u8json?.segments[0]?.uri.includes(`/${control.failTransferFor}/`)) return { ok: false };
				return { ok: true };
			}
		},
		__esModule: true
	},
	'./modules/module.parseSelect': compile('modules/module.parseSelect.ts', { './log': { console: output } }),
	'./modules/module.downloadArchive': {
		downloaded: (...args) => {
			pipelineEvents.push({ kind: 'archive' });
			if (control.strictLicense) mediaRequests.push({ method: 'ARCHIVE', target: '' });
			archiveWrites.push(args);
		}
	},
	'./modules/module.merger': { default: MergerFixture, __esModule: true },
	'./modules/module.filename': compile('modules/module.filename.ts', {
		'./log': { console: mediaLogger },
		'./module.helper': compile('modules/module.helper.ts', { './log': { console: mediaLogger } })
	}),
	'./modules/module.helper': {
		default: {
			exec: (binary, executable, command) => {
				const role = /\.audio\.enc\.m4s/.test(command) ? 'audio' : 'video';
				const call = { binary, executable, command, role };
				decrypterCalls.push(call);
				pipelineEvents.push({ kind: 'decrypt', ...call });
				return { isOk: true };
			}
		},
		__esModule: true
	},
	'm3u8-parser': require('m3u8-parser')
};
mediaDeps['./modules/module.download-log'] = compile('modules/module.download-log.ts', { './log': mediaDeps['./modules/log'] });
const ignored = new Set([
	'./modules/module.fontsData',
	'./modules/module.app-args',
	'./modules/module.parseSelect',
	'./modules/module.args',
	'./modules/module.vtt2ass',
	'./modules/module.crunchy-token',
	'./modules/module.crunchy-device-auth',
	'm3u8-parser'
]);
const { default: Crunchy } = compile('crunchy.ts', new Proxy(mediaDeps, { get: (target, key) => (key in target ? target[key] : ignored.has(key) ? {} : undefined) }), {
	Date: StatusDate
});
const service = Object.create(Crunchy.prototype);
service.cfg = { bin: { ffmpeg: 'fake', mp4decrypt: 'fake' }, dir: { content: '/synthetic' } };
service.token = { access_token: 'synthetic' };
service.signedCms = { bucket: '/US/index', policy: 'p', signature: 's', key_pair_id: 'k' };
service.debug = false;
const bannerLogStart = mediaLogs.length;
stopAtCliArguments = true;
await assert.rejects(service.cli(), (error) => error === cliBannerSentinel);
stopAtCliArguments = false;
assert.equal(mediaLogs[bannerLogStart][0], `\n=== Multi Downloader NX ${packageMetadata.version} (Nightly) [Rev${packageMetadata.fork.revision}] ===\n`);
service.deviceHeaders = () => ({});
service.refreshToken = async () => true;
service.sleep = async () => {};
service.muxStreams = async (data, options) => {
	pipelineEvents.push({ kind: 'mux' });
	if (control.strictLicense) mediaRequests.push({ method: 'MUX', target: '' });
	return muxCalls.push({ data, options });
};
service.req = {
	argv: { debug: false },
	async getData(target, options = {}) {
		mediaRequests.push({ target, method: options.method });
		if (options.method === 'head') {
			selectedHeads.push({ target, signal: options.signal });
			if (control.badHead) return { ok: false, res: { status: control.badHead, headers: { get: () => '150' } } };
			if (control.stallHead) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('HEAD aborted')), { once: true }));
			throw Error('Unexpected HEAD');
		}
		if (control.strictLicense && target === 'https://license.example.test/streaming') {
			assert.equal(options.method, 'POST');
			assert.equal(options.body, 'synthetic-license-request');
			const id = options.headers['x-cr-content-id'];
			const token = options.headers['x-cr-video-token'];
			assert(activeTokens.has(token), 'license must belong to an active playback session');
			assert(token.startsWith(`token-${id}-`), 'license content ID and session owner must match');
			return { ok: control.failLicenseFor !== id, res: Response.json({ keys: ['synthetic'] }) };
		}
		const hlsUrl = control.hls === 'opaque' ? 'https://example.test/master' : 'https://example.test/master.m3u8';
		if (control.subtitleFixture && target.startsWith('https://subtitle.example.test/'))
			return control.failSubtitle && target.endsWith('/full') ? { ok: false } : { ok: true, res: new Response('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nText') };
		if (control.chapterFixture) {
			const match = /\/(skip-events\/production|datalab-intro-v2|objects)\/([^./?]+)/.exec(target);
			if (match) {
				const [, route, id] = match;
				const chapter = control.chapterFixture[id];
				assert.equal(options.traceHttp, true, 'chapter requests can be counted in debug output');
				if (route === 'objects') {
					return chapter?.durationMs === undefined
						? { ok: false }
						: { ok: true, res: Response.json({ data: [{ id, episode_metadata: { duration_ms: chapter.durationMs } }] }) };
				}
				const body = route === 'datalab-intro-v2' ? chapter?.oldIntro : chapter?.markers;
				return body ? { ok: true, res: Response.json(body) } : { ok: false };
			}
		}
		if (control.subtitleFixture && target.includes('skip-events/production/'))
			return { ok: true, res: new Response(JSON.stringify({ intro: { type: 'intro', start: 1, end: 2 } })) };
		if (control.subtitleFixture && target.includes('/objects/'))
			return { ok: true, res: new Response(JSON.stringify({ data: [{ episode_metadata: { duration_ms: 10000 } }] })) };
		if (target === 'https://api.example.test/sessions') {
			if (sessionBarrier && mediaRequests.filter((r) => r.target === target).length === 2) {
				sessionBarrier.verifyStarted();
				await sessionBarrier.verify;
			}
			return {
				ok: true,
				res: new Response(
					JSON.stringify({
						items: control.sessionSequence?.length
							? control.sessionSequence.shift()
							: oldSessionActive
								? [{ contentId: 'old', token: 'old-token' }]
								: control.nonzeroVerification
									? [{ contentId: 'linger', token: 'linger' }]
									: []
					})
				)
			};
		}
		if (options.method === 'DELETE') {
			if (sessionBarrier && target.endsWith('/other/other-token')) {
				sessionBarrier.deleteStarted();
				await sessionBarrier.delete;
			}
			if (target.endsWith('/old/old-token')) oldSessionActive = false;
			if (control.failRecoveryClose && /token-EN-1$/.test(target)) return { ok: false, res: new Response('', { status: 503 }) };
			if (control.failFirstDubClose && target.endsWith('/EN/token-EN-4')) return { ok: false, res: new Response('', { status: 503 }) };
			if (target.endsWith('/late-D')) notifyLateClose?.();
			if (
				(control.close202 || (control.close202ExecOnly && tokenCounter >= 3) || (control.failAudioClose && target.endsWith('/EN/download-EN-4'))) &&
				target.includes('/download-')
			)
				return { ok: true, res: new Response('', { status: 202 }) };
			activeTokens.delete(target.split('/').at(-1));
			return { ok: !(control.failClose && target.includes('/JA/token-JA-3')), res: new Response('', { status: 200 }) };
		}
		if (options.method === 'PATCH') return { ok: true, res: new Response('', { status: 200 }) };
		if (target === 'https://api.example.test/me') {
			fakeNow += control.benefitDelayMs;
			return { ok: true, res: new Response(JSON.stringify({ external_id: 'synthetic' })) };
		}
		if (target.includes('/subs/v1/subscriptions/'))
			return {
				ok: true,
				res: new Response(
					JSON.stringify(control.benefitsPayload ?? { items: [{ benefit: 'offline_viewing' }, { benefit: `concurrent_streams.${control.capacityLimit}` }] })
				)
			};
		const download = /\/v3\/(EN|JA2|JA)\/(phone|tablet)\/download$/.exec(target);
		if (download) {
			if (control.downloadRefusals) {
				control.downloadRefusals--;
				const res = new Response(JSON.stringify({ error: 4294, reason: 'Too many requests' }), {
					status: 429,
					headers: control.refusalRetryAfter ? { 'Retry-After': control.refusalRetryAfter } : {}
				});
				options.onResponse?.(res);
				return { ok: false, res };
			}
			if (control.downloadUnknown) return { ok: false };
			if (control.downloadErrorStatus) return { ok: false, error: Error('truncated body'), res: new Response('', { status: 403 }) };
			if (control.downloadReject) return { ok: false, res: new Response('', { status: 404 }) };
			if (control.downloadRate) return { ok: false, res: new Response('', { status: 429 }) };
			const source = download[1];
			if (control.deferExecDownload && tokenCounter >= 3)
				return new Promise((resolve) => {
					releaseExecutionDownload = () => resolve({ ok: true, res: new Response(JSON.stringify({ token: own('late-D'), url: 'https://example.test/late.mpd' })) });
				});
			const token = own(`download-${source}-${++downloadCounter}`);
			return {
				ok: true,
				res: new Response(
					JSON.stringify({
						token: control.downloadMissingToken ? undefined : token,
						url: control.downloadMalformed
							? 'invalid-url'
							: `https://example.test/v2/manifest/download/${source}/static/majin/${source}/clean/cenc/dash/manifest.mpd?downloadGuid=synthetic`,
						hardSubs: {},
						audioLocale: control.audioLocale ?? mediaLocale(source),
						subtitles: control.subtitleFixture?.subtitles ?? {},
						captions: control.subtitleFixture?.captions ?? {}
					})
				)
			};
		}
		const playback = /\/v3\/(EN|JA2|JA|FR|MOVIE0001)\/video\/play\?queue=0$/.exec(target);
		if (playback) {
			const source = playback[1];
			const subtitleFixture = control.subtitleFixture?.byDub?.[source] ?? control.subtitleFixture;
			if (control.playbackRefusals?.[source] && tokenCounter >= control.refusalAfter) {
				control.playbackRefusals[source]--;
				const res = new Response(control.refusalBody ?? JSON.stringify({ error: 4294, reason: 'Too many requests' }), {
					status: 429,
					headers: control.refusalRetryAfter ? { 'Retry-After': control.refusalRetryAfter } : {}
				});
				options.onResponse?.(res);
				return { ok: false, error: control.refusalTransportError ? Error('synthetic transport error') : undefined, res };
			}
			if (control.playbackReject) return control.playbackReject === '429' ? { ok: false, res: new Response('', { status: 429 }) } : { ok: false };
			if (control.videoReject && source === 'EN' && tokenCounter >= 3) return { ok: false };
			const playbackToken = own(`token-${source}-${++tokenCounter}`);
			const reacquiredHlsAudio = control.hlsAudioOnReacquire && source === 'EN' && tokenCounter >= 5;
			if ((control.deferExecDownload || control.stallHead || control.stallSelectedManifest) && source === 'JA' && tokenCounter >= 3) fastTimers = true;
			return {
				ok: true,
				res: new Response(
					JSON.stringify({
						token: playbackToken,
						url:
							control.hls || reacquiredHlsAudio
								? hlsUrl
								: `https://example.test/v2/manifest/${source}/static/majin/${source}/clean/cenc/dash/manifest.mpd?sig=opaque`,
						hardSubs: control.hard
							? {
									en: {
										url: control.hls ? hlsUrl : `https://example.test/v2/manifest/${source}/static/majin/${source}/clean/cenc/dash/manifest.mpd?sig=opaque`,
										hlang: 'en-US'
									}
								}
							: {},
						audioLocale: source === 'JA' && control.japaneseAudio ? 'und' : (control.audioLocale ?? mediaLocale(source)),
						subtitles: subtitleFixture?.subtitles ?? {},
						captions: subtitleFixture?.captions ?? {}
					})
				)
			};
		}
		if (control.audioRefusals && /\/v3\/EN\/audio\/play\?queue=1$/.test(target)) {
			control.audioRefusals--;
			return { ok: false, res: new Response(JSON.stringify({ error: 4294, reason: 'Too many requests' }), { status: 429 }) };
		}
		if (control.audioReject && /\/v3\/EN\/audio\/play\?queue=1$/.test(target))
			return control.audioReject === '429' ? { ok: false, res: new Response('', { status: 429 }) } : { ok: false };
		if ((control.sharedAudio || control.distinctAudio) && /\/v3\/EN\/audio\/play\?queue=1$/.test(target))
			return {
				ok: true,
				res: new Response(
					JSON.stringify({
						token: own(control.distinctAudio ? 'token-EN-audio' : `token-EN-${tokenCounter}`),
						url: 'https://example.test/v2/manifest/EN/static/majin/EN/clean/cenc/dash/manifest.mpd?sig=opaque',
						hardSubs: {},
						audioLocale: 'en-US',
						subtitles: control.subtitleFixture?.subtitles ?? {},
						captions: control.subtitleFixture?.captions ?? {}
					})
				)
			};
		if (target === hlsUrl)
			return {
				ok: true,
				res: new Response(
					'#EXTM3U\n' +
						(control.hlsEncryption ? '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"\n' : '') +
						(control.hlsMany ? [5000000, 1000000, 4000000, 3000000, 2000000] : [1000000])
							.map(
								(bandwidth) =>
									`#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=1280x720${control.hlsNoAudio ? ',CODECS="avc1.4d401f"' : control.hls === 'opaque' ? '' : ',CODECS="avc1.4d401f,mp4a.40.2"'}\nhttps://cdn.example.test/chunk.m3u8?sig=ok\n`
							)
							.join('')
				)
			};
		if (target === 'https://cdn.example.test/chunk.m3u8?sig=ok')
			return { ok: true, res: new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nhttps://cdn.example.test/english.ts\n#EXT-X-ENDLIST\n') };
		const manifestRequest = /\/manifest\/(EN|JA2|JA|FR|MOVIE0001)\/static\/(?:majin\/)?\1\/(?:([01])\/)?clean\/(?:cenc\/)?dash\//.exec(target);
		if (manifestRequest && control.rateDiscovery && tokenCounter === 1) return { ok: false, res: new Response('', { status: 429 }) };
		if (manifestRequest && manifestRequest[2] && control.legacyMissing) return { ok: false, res: new Response('', { status: 404 }) };
		if (manifestRequest && control.rateFresh && manifestRequest[1] === 'JA' && manifestRequest[2] === '1' && tokenCounter >= 3)
			return { ok: false, res: new Response('', { status: 429 }) };
		if (manifestRequest) {
			const [, source, family = 'current'] = manifestRequest;
			const body = mediaMpd(source, family);
			const value = control.manifestOverride?.({ body, source, family, acquisition: tokenCounter, signal: options.signal });
			if (value !== undefined && typeof value !== 'string') return value;
			return { ok: true, res: new Response(value ?? body) };
		}
		throw Error(`Unexpected synthetic request ${target}`);
	}
};
const versions = [
	{ guid: 'EN', media_guid: 'media-en', audio_locale: 'en-US', original: false },
	{ guid: 'JA', media_guid: 'media-ja', audio_locale: 'ja-JP', original: true }
];
const mediaData = {
	data: [{ mediaId: 'EN', versions, lang: languageItems[0], playback: 'yes', isSubbed: false, isDubbed: true, durationMs: 4000 }],
	episodeNumber: '1',
	episodeTitle: 'Test',
	seasonTitle: 'Test',
	seasonID: 'season',
	showID: 'show',
	e: '1'
};
const mediaOptions = {
	qall: true,
	q: 0,
	x: 1,
	hslang: 'none',
	vstream: 'androidtv',
	astream: 'androidtv',
	cstream: false,
	dubLang: ['eng'],
	chapters: false,
	novids: false,
	noaudio: false,
	skipsubs: true,
	nosubs: true,
	dlsubs: ['none'],
	dlVideoOnce: true,
	fileName: 'show-${height}',
	numbers: 1,
	override: [],
	partsize: 2,
	fsRetryTime: 0,
	timeout: 1,
	force: 'y',
	nocleanup: false,
	waittime: 0,
	skipmux: false
};
function assertEpisodeHeading() {
	const headings = mediaLogs.filter(([message]) => String(message).startsWith('Requesting:'));
	assert.deepEqual(
		headings.map(([message]) => message),
		['Requesting: [EN] Test - 1 - Test']
	);
	const qualityList = mediaLogs.findIndex(([message]) => String(message).startsWith('Available Video Qualities:'));
	if (qualityList >= 0) assert(mediaLogs.indexOf(headings[0]) < qualityList, 'announce the episode before quality selection');
}
function selectedVideoRows() {
	return mediaLogs
		.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:'))
		.flatMap((entry) =>
			String(entry[0])
				.split('\n')
				.filter((line) => line.includes('<-- Selected'))
		);
}
assert.equal(await service.downloadEpisode(mediaData, mediaOptions), true);
assert.deepEqual(
	mediaLogs.map(([line]) => line).filter((line) => String(line).includes('license accepted')),
	['Streaming video license accepted (widevine).', 'Streaming audio license accepted (widevine).']
);
assert(!mediaLogs.some(([message]) => /^Skipping (?:audio|video) download/.test(message)), 'internal passes do not report an episode-level track skip');
assertEpisodeHeading();
assert(!mediaLogs.some(([message]) => message === 'Skipping subtitles during the video-only pass.'));
const videoPlaylists = mediaLogs.filter(([message]) => String(message).startsWith('Video Playlists URL:'));
const audioPlaylists = mediaLogs.filter(([message]) => String(message).startsWith('Audio Playlists URL:'));
assert.equal(videoPlaylists.length, 1);
assert.equal(audioPlaylists.length, 1);
assert(String(videoPlaylists[0][1]).includes('/JA/1/clean/dash/'), 'video playlist output names the selected legacy manifest');
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:')).length, 1);
const compactGlobalQualities = String(mediaLogs.find((entry) => String(entry[0]).startsWith('Available Video Qualities:'))[0]);
assert(compactGlobalQualities.includes('[3]') && compactGlobalQualities.includes('[5]'), 'current rows retain their original indices when compact display leaves gaps');
assert.equal((compactGlobalQualities.match(/\[Legacy M\]/g) ?? []).length, 4, 'four legacy rows remain visible');
assert.doesNotMatch(compactGlobalQualities, /qualit(?:y|ies) hidden|use --qall/);
assert.equal(selectedVideoRows().length, 1);
assert(mediaLogs.some((entry) => String(entry[0]).includes('[6]') && String(entry[0]).includes('[Legacy M] [V:jpn] <-- Selected')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('Selected video:') && String(entry[0]).includes('[V:jpn]')));
const globalAudioQualities = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Audio Qualities:'));
assert(globalAudioQualities);
const globalAudioLines = String(globalAudioQualities[0]).split('\n');
const globalSelectedAudioIndex = globalAudioLines.findIndex((line) => line.includes('<-- Selected'));
assert.equal(globalAudioLines[globalSelectedAudioIndex], '    [1] 192 kb/s [A:eng] <-- Selected');
assert.equal(globalAudioLines[globalSelectedAudioIndex + 1], '        Audio Server: cdn.example.test');
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Audio Qualities:')).length, 1);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Audio Server:')).length, 1);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('Selected audio:')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('[Legacy M] [V:jpn]')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('[Current M] [V:eng]')));

assert.deepEqual(
	licenseCalls.map((call) => [call.pssh, call.headers['x-cr-content-id'], call.headers['x-cr-video-token']]),
	[
		[fakePssh, 'JA', 'token-JA-3'],
		[fakePssh, 'EN', 'token-EN-4']
	]
);
assert.equal(downloads.length, 2);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/1/'));
assert(downloads[1].m3u8json.segments[0].uri.includes('/EN/current/high-'));
assert(muxCalls[0].data.every((item) => item.path.includes('show-1080.English')));
assert.equal(muxCalls.length, 1);
assert(muxCalls[0].options.output.includes('show-1080'));
assert.equal(archiveWrites.length, 1);
assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 4);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
const encryptedVideoClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3'));
const encryptedVideoMedia = mediaRequests.findIndex((request) => request.method === 'MEDIA' && request.target.includes('.video.enc.m4s'));
const encryptedAudioClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/EN/token-EN-4'));
const encryptedAudioMedia = mediaRequests.findIndex((request) => request.method === 'MEDIA' && request.target.includes('.audio.enc.m4s'));
assert(mediaRequests.findIndex((request) => request.method === 'LICENSE' && request.target === 'token-JA-3') < encryptedVideoClose);
assert(encryptedVideoClose >= 0 && encryptedVideoClose < encryptedVideoMedia);
assert(mediaRequests.findIndex((request) => request.method === 'LICENSE' && request.target === 'token-EN-4') < encryptedAudioClose);
assert(encryptedAudioClose >= 0 && encryptedAudioClose < encryptedAudioMedia);

function resetGlobal(overrides = {}) {
	mediaLogs.length = 0;
	fileWrites.clear();
	fileDeletes.length = 0;
	indicatorWaits.length = 0;
	sessionBarrier = undefined;
	selectedHeads.length = 0;
	licenseCalls.length = 0;
	downloads.length = 0;
	mediaRequests.length = 0;
	decrypterCalls.length = 0;
	pipelineEvents.length = 0;
	archiveWrites.length = 0;
	muxCalls.length = 0;
	tokenCounter = 0;
	oldSessionActive = true;
	downloadCounter = 0;
	fastTimers = false;
	releaseExecutionDownload = undefined;
	notifyLateClose = undefined;
	peakTokens = 0;
	activeTokens.clear();
	Object.assign(
		control,
		{
			mismatch: false,
			reorder: false,
			vanish: false,
			manifestOverride: undefined,
			stallSelectedManifest: false,
			failClose: false,
			sharedAudio: false,
			distinctAudio: false,
			hard: false,
			reorderBase: false,
			lateMismatch: false,
			audioClear: false,
			videoClear: false,
			playbackReject: undefined,
			playbackRefusals: undefined,
			refusalAfter: 0,
			refusalBody: undefined,
			refusalTransportError: false,
			downloadUnknown: false,
			downloadErrorStatus: false,
			refusalRetryAfter: undefined,
			nonzeroVerification: false,
			failRecoveryClose: false,
			downloadRefusals: 0,
			audioRefusals: 0,
			benefitDelayMs: 0,
			capacityLimit: 1,
			benefitsPayload: undefined,
			sessionSequence: undefined,
			rateFresh: false,
			rateDiscovery: false,
			failLicense: false,
			failTransferFor: undefined,
			nativeDownload: undefined,
			strictLicense: false,
			failLicenseFor: undefined,
			hls: false,
			hlsAudioOnReacquire: false,
			hlsMany: false,
			hlsEncryption: false,
			hlsNoAudio: false,
			missingHlsAudio: false,
			downloadReject: false,
			downloadRate: false,
			downloadMalformed: false,
			downloadMissingToken: false,
			close202: false,
			deferExecDownload: false,
			close202ExecOnly: false,
			failAudioClose: false,
			failFirstDubClose: false,
			audioReject: '',
			videoReject: false,
			stallHead: false,
			badHead: 0,
			freshStructure: '',
			durationDrift: false,
			videoMissingInit: false,
			legacyMissing: false,
			allUnknown: false,
			fpsMismatch: false,
			chapterFixture: undefined,
			subtitleFixture: undefined,
			failSubtitle: false,
			audioLocale: undefined,
			japaneseAudio: undefined
		},
		overrides
	);
}
// An oversized title formerly failed when copying the first decrypted track. Keep the requested title in metadata.
{
	const fileName = '[${service}] ${showTitle} - ${episode} - ${title} [WEB-DL ${height}p]';
	const episodeTitle = 'A long title with punctuation? '.repeat(10);
	const data = { ...mediaData, episodeTitle, seriesTitle: 'Fixture show', episodeNumber: '11' };
	const expected = '[CR] Fixture show - 11 [WEB-DL 1080p]';
	for (const dryRun of [true, false]) {
		resetGlobal();
		const args = { ...mediaOptions, fileName, dryRun };
		const dir = statusFixtureDir('episode-names-');
		const copy = mediaDeps.fs.copyFileSync;
		try {
			mediaDeps.fs.copyFileSync = (from, to) => {
				const source = path.join(dir, path.basename(from));
				fs.writeFileSync(source, 'synthetic track');
				fs.copyFileSync(source, path.join(dir, path.basename(to)));
			};
			assert.equal(await service.downloadEpisode(data, args), true);
			if (dryRun) assert.deepEqual(fixtureEntries(dir), []);
			else for (const item of muxCalls[0].data) assert.equal(fs.readFileSync(path.join(dir, path.basename(item.path)), 'utf8'), 'synthetic track');
		} finally {
			mediaDeps.fs.copyFileSync = copy;
			removeFixture(dir);
		}
		assert.equal(data.episodeTitle, episodeTitle);
		assert.equal(args.fileName, fileName);
		assert.deepEqual(
			mediaLogs.map(([line]) => String(line)).filter((line) => line.includes('Filename too long')),
			[`${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "${expected}".`]
		);
		if (dryRun) {
			assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + fileWrites.size + muxCalls.length + archiveWrites.length, 0);
		} else {
			assert.deepEqual(
				downloads.map(({ output }) => path.basename(output)),
				['temp-JA.video.enc.m4s', 'temp-EN.audio.enc.m4s']
			);
			assert.equal(path.basename(muxCalls[0].options.output), expected);
			assert.deepEqual(
				Array.from(muxCalls[0].data, (item) => path.basename(item.path)),
				[expected + '.CR-JA.English.video.m4s', expected + '.CR-JA.English.audio.m4s']
			);
			assert.equal(archiveWrites.length, 1);
		}
	}
	resetGlobal();
}
// Standalone episode and movie IDs reach the same download pipeline from the bearer catalog.
{
	const original = { req: service.req, logObject: service.logObject, cliArgs };
	const episode = {
		id: 'EPISODE01',
		title: 'Fixture episode',
		type: 'episode',
		streams_link: '/synthetic/episode',
		episode_metadata: { episode: '1', season_id: 'SEASON001', duration_ms: 4000, is_dubbed: true, versions }
	};
	const movie = {
		id: 'MOVIE0001',
		title: 'Fixture movie',
		type: 'movie',
		__links__: { streams: { href: '/synthetic/movie' } },
		movie_metadata: { duration_ms: 4000, is_dubbed: true }
	};
	const listing = { id: 'LISTING01', title: 'Fixture listing', type: 'movie_listing', movie_listing_metadata: { first_movie_id: movie.id } };
	const music = { id: 'MV1234567', title: 'Fixture music video', type: 'musicVideo', streams_link: '/synthetic/music', durationMs: 4000 };
	const records = [episode, movie, listing];
	const query = new URLSearchParams({ force_locale: '', preferred_audio_language: 'ja-JP', locale: 'en-US' });
	const catalogCalls = [];
	let bearerResponse;
	let signedResponse;
	const json = (body) => ({ ok: true, res: Response.json(body) });
	try {
		service.logObject = async () => {};
		service.locale = 'en-US';
		service.req = {
			...original.req,
			async getData(target, options) {
				const url = new URL(target);
				if (url.pathname.startsWith('/content/v2/cms/objects/')) {
					catalogCalls.push('bearer');
					assert.equal(options.headers.Authorization, 'Bearer synthetic');
					assert.equal(String(url.searchParams), String(query));
					return bearerResponse(url.pathname.split('/').at(-1).split(','));
				}
				if (url.pathname.endsWith('/channels/crunchyroll/objects')) {
					catalogCalls.push('external');
					assert.equal(url.searchParams.get('external_id'), 'SYN.42');
					assert.equal(url.searchParams.get('Policy'), 'p');
					return json({ items: [{ id: movie.id }] });
				}
				if (url.pathname.startsWith('/cms/v2/') && url.pathname.includes('/objects/')) {
					catalogCalls.push('signed');
					assert.equal(url.searchParams.get('Policy'), 'p');
					assert.equal(url.searchParams.get('Signature'), 's');
					assert.equal(url.searchParams.get('Key-Pair-Id'), 'k');
					return signedResponse(url.pathname.split('/').at(-1).split(','));
				}
				if (url.pathname.endsWith('/music_videos/' + music.id)) {
					catalogCalls.push('music');
					return json({ total: 1, data: [music] });
				}
				return original.req.getData(target, options);
			}
		};
		bearerResponse = (ids) => json({ total: ids.length, data: records.filter(({ id }) => ids.includes(id)) });
		signedResponse = (ids) => json({ total: ids.length, items: records.filter(({ id }) => ids.includes(id)) });

		const raw = await service.getObjectById(episode.id, true);
		assert.equal(raw.total, 1);
		assert.equal(raw.data[0].episode_metadata.duration_ms, 4000);
		assert.deepEqual(catalogCalls.splice(0), ['bearer']);
		for (const dryRun of [true, false]) {
			resetGlobal({ strictLicense: true });
			cliArgs = { ...mediaOptions, e: records.map(({ id }) => id).join(','), locale: 'en-US', dubLang: ['eng'], dryRun, qall: false };
			assert.equal(await service.cli(), true);
			assert.deepEqual(catalogCalls.splice(0), ['bearer']);
			assert(mediaRequests.some(({ target }) => target.includes('/EN/video/play')));
			assert(mediaRequests.some(({ target }) => target.includes('/MOVIE0001/video/play')));
			assert.deepEqual(
				licenseCalls.map(({ headers }) => headers['x-cr-content-id']),
				dryRun ? [] : ['EN', 'EN', 'MOVIE0001'],
				'the movie shares its playback lease and license across both tracks'
			);
			assert.equal(downloads.length, dryRun ? 0 : 4);
			assert.equal(decrypterCalls.length, dryRun ? 0 : 4);
			assert.equal(muxCalls.length, dryRun ? 0 : 2);
			if (dryRun) {
				assert.equal(fileWrites.size, 0);
				assert.equal(archiveWrites.length, 0);
			}
			assert.equal(activeTokens.size, 0);
		}

		const external = await service.getObjectById('SYN.42', false, true);
		assert.equal(external[0].data[0].mediaId, 'M:MOVIE0001');
		assert.deepEqual(catalogCalls.splice(0), ['external', 'bearer']);
		const withMusic = await service.getObjectById([music.id, episode.id].join(','));
		assert.deepEqual(
			Array.from(withMusic, ({ data }) => data[0].mediaId),
			['E:EPISODE01', 'V:MV1234567']
		);
		assert.deepEqual(catalogCalls.splice(0), ['music', 'bearer']);

		for (const incomplete of [
			() => json({ total: 0, data: [] }),
			() => json({ total: 2, data: [episode, { ...movie, id: 'OTHER0001' }] }),
			() => json({ total: 1, data: [episode] }),
			() => json({ total: 2, data: [episode, { ...movie, movie_metadata: undefined }] }),
			() => ({ ok: true, res: new Response('not JSON') }),
			() => ({ ok: false, res: new Response(null, { status: 404 }) })
		]) {
			bearerResponse = incomplete;
			const fallback = await service.getObjectById([episode.id, movie.id].join(','));
			assert.deepEqual(
				Array.from(fallback, ({ data }) => data[0].mediaId),
				['E:EPISODE01', 'M:MOVIE0001']
			);
			assert.deepEqual(catalogCalls.splice(0), ['bearer', 'signed']);
		}
		for (const status of [401, 403, 429]) {
			bearerResponse = () => ({ ok: false, res: new Response(null, { status }) });
			assert.equal((await service.getObjectById(movie.id)).length, 0);
			assert.deepEqual(catalogCalls.splice(0), ['bearer']);
		}
	} finally {
		service.req = original.req;
		service.logObject = original.logObject;
		cliArgs = original.cliArgs;
		resetGlobal();
	}
}
// Failed or missing mux results must not trigger source cleanup; valid output may clean up.
{
	const originalMux = service.muxStreams;
	service.muxStreams = Crunchy.prototype.muxStreams.bind(service);
	const source = [{ type: 'Video', path: '/synthetic/source.mp4', lang: languageItems[0] }];
	const options = {
		...mediaOptions,
		output: '/synthetic/output',
		defaultAudio: languageItems[0],
		defaultSub: languageItems[0],
		ffmpegOptions: [],
		mkvmergeOptions: []
	};
	muxCleanupCount = 0;
	fakeMuxerPresent = true;
	fakeMergeResult = false;
	assert.equal(await service.muxStreams(source, options), false);
	assert.equal(muxCleanupCount, 0, 'failed mux preserves source tracks');
	fakeMergeResult = true;
	assert.equal(await service.muxStreams(source, options), true);
	assert.equal(muxCleanupCount, 1, 'successful mux cleans source tracks');
	fakeMuxerPresent = false;
	assert.equal(await service.muxStreams(source, options), false);
	assert.equal(muxCleanupCount, 1, 'missing muxer preserves source tracks');
	service.muxStreams = originalMux;
}
// Fetch only missing catalog fonts before building attachments. Failures leave the mux usable.
{
	const fontDir = path.join(statusFixtureDir('crunchy-fonts-'), 'fonts');
	const fontService = Object.create(Crunchy.prototype);
	const fontRequests = [];
	const fontFile = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(16)]);
	fontService.cfg = { dir: { fonts: fontDir } };
	fontService.req = {
		getData: async (url) => {
			const filename = new URL(url).pathname.slice(1);
			fontRequests.push(filename);
			if (filename === 'throw.ttf') throw Error('synthetic CDN failure');
			return { ok: true, res: new Response(filename === 'html.ttf' ? '<html>challenge</html>' : fontFile) };
		}
	};
	const originalFs = { ...mediaDeps.fs };
	const originalFontList = MergerFixture.makeFontsList;
	const originalResults = [fakeMuxerPresent, fakeMergeResult];
	fixtureFontData.fontFamilies = { Cached: ['cached.ttf'], Needed: ['needed.ttf'], Unreachable: ['throw.ttf'], Invalid: ['html.ttf'], Unreferenced: ['other.ttf'] };
	Object.assign(mediaDeps.fs, { statSync: fs.statSync, mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, unlinkSync: fs.unlinkSync });

	try {
		const { default: AttachmentMerger } = compile('modules/module.merger.ts', {
			'./module.fontsData': fixtureFontData,
			'./log': { console: mediaLogger },
			'./module.helper': {},
			'./module.ffmpegChapter': {},
			'mediainfo.js': {}
		});
		MergerFixture.makeFontsList = AttachmentMerger.makeFontsList;
		fs.mkdirSync(fontDir);
		fs.writeFileSync(path.join(fontDir, 'cached.ttf'), fontFile);
		const items = [
			{ type: 'Video', path: '/synthetic/video.mp4', lang: languageItems[0] },
			{ type: 'Subtitle', path: '/synthetic/subtitle.ass', language: languageItems[0], fonts: ['Cached', 'Needed', 'Needed', 'Unreachable', 'Invalid', 'constructor'] }
		];
		const options = { output: '/synthetic/output', nocleanup: true };
		fakeMergeResult = true;
		fakeMuxerPresent = false;
		assert.equal(await fontService.muxStreams(items, options), false);
		fakeMuxerPresent = true;
		for (const flags of [{ dryRun: true }, { skipSubMux: true }, { skipmux: true }, { mp4: true }]) {
			assert.equal(await fontService.muxStreams(items, { ...options, ...flags }), true);
		}
		const sidecarNotice = 'Downloaded subtitles will not be muxed. They will stay as separate files. (--skipSubMux)';
		assert.equal(mediaLogs.filter(([message]) => message === sidecarNotice).length, 1, 'only the skipSubMux setting leaves the selected files separate');
		const sidecarOptions = { ...options, skipSubMux: true, dlsubsExplicit: true };
		assert.equal(await fontService.muxStreams(items.slice(0, 1), sidecarOptions), true);
		assert.equal(mediaLogs.filter(([message]) => message === sidecarNotice).length, 1, 'no sidecar message without downloaded subtitles');
		assert.equal(await fontService.muxStreams(items, sidecarOptions), true);
		assert.equal(await fontService.muxStreams(items, { ...options, subdlfailed: true, skipMuxOnSubFail: true, configuredSkipOptions: ['skipMuxOnSubFail'] }), true);
		assert(mediaLogs.some(([message]) => message === 'Skip muxing since some subtitles failed to download (config: skipMuxOnSubFail=true)'));
		assert.equal(await fontService.muxStreams(items.slice(1), { ...options, novids: true }), true);
		assert(mediaLogs.some(([message]) => message === 'Skip muxing since no vids are downloaded (--novids)'));
		assert(mediaLogs.some(([message]) => message === sidecarNotice));
		assert.deepEqual(fontRequests, []);
		assert.equal(await fontService.muxStreams(items, options), true);
		assert.deepEqual(fontRequests, ['needed.ttf', 'throw.ttf', 'html.ttf']);
		assert.deepEqual(
			Array.from(observedMerger.fonts, (font) => font.name),
			['cached.ttf', 'needed.ttf']
		);
		assert.deepEqual(fixtureEntries(fontDir).sort(), ['cached.ttf', 'needed.ttf']);
		assert.deepEqual(fs.readFileSync(path.join(fontDir, 'needed.ttf')), fontFile);
		assert(mediaLogs.some(([message]) => message === 'Could not fetch 3 subtitle fonts (Unreachable, Invalid, constructor). The MKV will omit them.'));
		items[1].fonts = ['Needed', 'Cached'];
		assert.equal(await fontService.muxStreams(items, options), true);
		assert.equal(fontRequests.length, 3, 'cached fonts are reused on the next mux');
		fontRequests.length = 0;
		await fontService.getFonts();
		assert.deepEqual(fontRequests, ['throw.ttf', 'html.ttf', 'other.ttf'], 'the explicit command still includes unreferenced catalog fonts');
	} finally {
		MergerFixture.makeFontsList = originalFontList;
		fixtureFontData.fontFamilies = {};
		[fakeMuxerPresent, fakeMergeResult] = originalResults;
		Object.assign(mediaDeps.fs, originalFs);
		mediaDeps.fs.statSync = () => ({ isFile: () => true, size: 512 });
		delete mediaDeps.fs.renameSync;
		removeFixture(path.dirname(fontDir));
	}
}
// A failed mux leaves downloaded tracks recoverable and never records the episode as complete.
{
	resetGlobal();
	const originalMux = service.muxStreams;
	service.muxStreams = async () => false;
	assert.equal(await service.downloadEpisode(mediaData, mediaOptions), false);
	assert(downloads.length > 0, 'media was downloaded before mux failure');
	assert.equal(archiveWrites.length, 0, 'mux failure is not recorded in the download archive');
	service.muxStreams = originalMux;
}
// Actual Crunchyroll mux wiring uses explicit stream layout even without separate audio.
{
	const originalMux = service.muxStreams;
	service.muxStreams = Crunchy.prototype.muxStreams.bind(service);
	try {
		resetGlobal();
		fakeMuxerPresent = true;
		fakeMergeResult = true;
		assert.equal(
			await service.muxStreams([{ type: 'Video', path: '/synthetic/split.m4s', lang: languageItems[0], layout: 'split' }], {
				...mediaOptions,
				output: '/synthetic/out',
				noaudio: true,
				muxAudioLanguages: [languageItems[1], languageItems[0]]
			}),
			true
		);
		assert.equal(observedMerger.onlyVid.length, 1);
		assert.equal(observedMerger.videoAndAudio.length, 0);
		assert.deepEqual(
			Array.from(observedMerger.trackOrder.languages, (lang) => lang.code),
			['jpn', 'eng']
		);
		assert.equal(observedMerger.trackOrder.noaudio, true);
		assert.equal(
			await service.muxStreams([{ type: 'Video', path: '/synthetic/combined.ts', lang: languageItems[0], layout: 'combined' }], {
				...mediaOptions,
				output: '/synthetic/out',
				noaudio: true,
				allDubs: true
			}),
			true
		);
		assert.equal(observedMerger.onlyVid.length, 0);
		assert.equal(observedMerger.videoAndAudio.length, 1);
		assert.equal(observedMerger.trackOrder.allDubs, true);
		const regional = { ...languageItems[0], cr_locale: 'en-IN', locale: 'en-IN', name: 'English (India)' };
		assert.equal(
			await service.muxStreams(
				[
					{ type: 'Video', path: '/synthetic/split.m4s', lang: languageItems[0], layout: 'split' },
					{ type: 'Audio', path: '/synthetic/audio.m4s', lang: languageItems[0], muxLang: regional }
				],
				{ ...mediaOptions, output: '/synthetic/out' }
			),
			true
		);
		assert.equal(observedMerger.onlyAudio[0].lang.cr_locale, 'en-US', 'existing source language remains unchanged');
		assert.equal(observedMerger.onlyAudio[0].orderLang.cr_locale, 'en-IN', 'mux grouping retains the actual regional locale');
		muxTimingCount = 0;
		assert.equal(
			await service.muxStreams(
				[
					{ type: 'Video', path: '/synthetic/split.m4s', lang: languageItems[0], layout: 'split' },
					{ type: 'Video', path: '/synthetic/combined.ts', lang: languageItems[1], layout: 'combined' },
					{ type: 'Audio', path: '/synthetic/audio.m4s', lang: languageItems[0] }
				],
				{ ...mediaOptions, output: '/synthetic/out', syncTiming: true }
			),
			true
		);
		assert.equal(muxTimingCount, 0, 'mixed inputs with separate audio retain the previous timing no-op');
		assert.equal(observedMerger.onlyVid[0].sourceIndex, 0);
		assert.equal(observedMerger.videoAndAudio[0].sourceIndex, 1);
		assert.equal(
			await service.muxStreams([{ type: 'Video', path: '/synthetic/combined.ts', lang: languageItems[0], layout: 'combined' }], {
				...mediaOptions,
				output: '/synthetic/out',
				syncTiming: true
			}),
			true
		);
		assert.equal(muxTimingCount, 1, 'unmixed combined input retains the existing timing call');
		const inputs = [
			{ type: 'Audio', embeddedAudio: true, path: '/synthetic/english.ts', lang: languageItems[0], isPrimary: false },
			{ type: 'Video', layout: 'combined', path: '/synthetic/japanese.ts', lang: languageItems[1], isPrimary: false },
			{ type: 'Audio', embeddedAudio: true, path: '/synthetic/french.ts', lang: languageItems[2], isPrimary: true }
		];
		const locked = { ...mediaOptions, output: '/synthetic/out', lockedVideo: inputs[1] };
		for (const syncTiming of [false, true]) {
			for (const bypasssync of [false, true]) {
				muxTimingCount = 0;
				assert.equal(await service.muxStreams(inputs, { ...locked, syncTiming, bypasssync }), true);
				assert.equal(muxTimingCount, Number(syncTiming));
				assert.equal(observedMerger.lockedVideo, observedMerger.videoAndAudio[1]);
				assert.deepEqual(
					Array.from(observedMerger.videoAndAudio, (item) => [item.path, item.isPrimary]),
					inputs.map((item) => [item.path, item.isPrimary])
				);
				assert.equal(observedMerger.onlyAudio.length, 0);
				assert.equal(observedMerger.onlyVid.length, 0);
			}
		}
		assert.equal(await service.muxStreams(inputs, { ...locked, lockedVideo: { ...inputs[1] } }), false, 'a missing selected input fails closed');
		muxTimingCount = 0;
		const split = { ...inputs[1], layout: 'split' };
		const separate = { type: 'Audio', path: '/synthetic/japanese.m4s', lang: languageItems[1] };
		assert.equal(await service.muxStreams([inputs[0], split, inputs[2], separate], { ...locked, lockedVideo: split, syncTiming: true }), true);
		assert.equal(muxTimingCount, 0);
		assert.equal(observedMerger.lockedVideo, observedMerger.onlyVid[0]);
		assert.equal(observedMerger.onlyAudio.length, 1);
		assert.equal(observedMerger.videoAndAudio.length, 2);
	} finally {
		service.muxStreams = originalMux;
	}
}
// Chapter metadata requests keep the original chapter output and follow each media ID.
{
	const markers = {
		credits: { type: 'credits', start: 9, end: 10 },
		recap: { type: 'recap', start: 3, end: 4 },
		preview: { type: 'preview', start: 5, end: 6 },
		intro: { type: 'intro', start: 1, end: 3 }
	};
	const shortChapters = [
		['00', 'Episode'],
		['01', 'Intro'],
		['03', 'Episode'],
		['05', 'Preview'],
		['06', 'Episode'],
		['09', 'Credits']
	];
	const longChapters = [...shortChapters, ['10', 'Episode']];
	const en = { ...mediaData.data[0], mediaId: 'E:EN' };
	const ja = { ...en, mediaId: 'JA', lang: languageItems[1], durationMediaId: 'EN', durationMs: 12000 };
	const fixture = { EN: { markers, durationMs: 12000 }, JA: { markers, durationMs: 16000 } };
	const options = { ...mediaOptions, novids: true, noaudio: true, chapters: true };
	const expectedText = (rows) => rows.flatMap(([second, name], i) => [`CHAPTER${i + 1}=00:00:${second}.00`, `CHAPTER${i + 1}NAME=${name}`]).join('\r\n');
	async function checkChapterPass(data, chapterFixture, expected, durationIds, markerIds, overrides = {}, oldIntroCount = 0) {
		resetGlobal({ chapterFixture });
		const result = await service.downloadMediaList({ ...mediaData, data }, { ...options, ...overrides });
		assert.equal(result?.error, false);
		assert.deepEqual(
			Array.from(
				result.data.filter(({ type }) => type === 'Chapters'),
				({ path }) => fileWrites.get(path)
			),
			expected.map(expectedText)
		);
		const requestedIds = (route) =>
			mediaRequests.flatMap(({ target }) => {
				const id = target.split(route)[1]?.split(/[.?]/)[0];
				return id ? [id] : [];
			});
		assert.deepEqual(requestedIds('/objects/'), durationIds);
		assert.deepEqual(requestedIds('/skip-events/production/'), markerIds);
		assert.equal(requestedIds('/datalab-intro-v2/').length, oldIntroCount);
		assert.equal(downloads.length, 0);
		assert.equal(licenseCalls.length, 0);
	}
	await checkChapterPass([en], fixture, [shortChapters], ['EN'], ['EN']);
	await checkChapterPass([en, ja], fixture, [shortChapters, longChapters], ['EN', 'JA'], ['EN', 'JA']);
	await checkChapterPass([en, en], fixture, [shortChapters, shortChapters], ['EN'], ['EN', 'EN']);
	await checkChapterPass([{ ...en, durationMediaId: 'EN', durationMs: 12000 }], fixture, [shortChapters], [], ['EN']);
	await checkChapterPass([{ ...en, durationMediaId: 'EN', durationMs: 0 }], fixture, [shortChapters], ['EN'], ['EN']);
	await checkChapterPass([en], { EN: { markers } }, [longChapters], ['EN'], ['EN']);
	await checkChapterPass([en], fixture, [], ['EN'], ['EN'], { dryRun: true });
	await checkChapterPass([en], fixture, [], [], [], { chapters: false });
	await checkChapterPass([en], { EN: { markers: {} } }, [], [], ['EN']);
	await checkChapterPass([en], { EN: { markers: { credits: { type: 'credits', end: 10 } } } }, [[['00', 'Episode']]], [], ['EN']);
	await checkChapterPass(
		[en],
		{ EN: { oldIntro: { startTime: 2, endTime: 4 } } },
		[
			[
				['00', 'Prologue'],
				['02', 'Intro'],
				['04', 'Episode']
			]
		],
		[],
		['EN'],
		{},
		1
	);
	resetGlobal();
}
// Real subtitle collection and subtitle-only chapter cleanup use isolated in-memory files.
{
	const originalMux = service.muxStreams;
	const regional = { code: 'eng', cr_locale: 'en-IN', locale: 'en-IN', name: 'English (India)', language: 'English (India)' };
	languageItems.push(regional);
	const subtitles = {
		signs: { language: 'en-US', format: 'vtt', url: 'https://subtitle.example.test/signs' },
		full: { language: 'en-IN', format: 'vtt', url: 'https://subtitle.example.test/full' }
	};
	const captions = { cc: { language: 'en-US', format: 'vtt', url: 'https://subtitle.example.test/cc' } };
	const fixture = { subtitles, captions };
	const subtitleOptions = {
		...mediaOptions,
		novids: true,
		noaudio: true,
		chapters: true,
		qall: false,
		skipsubs: false,
		nosubs: false,
		dlsubs: ['all'],
		ccTag: 'CC',
		noSubFix: true,
		fileName: 'subtitle-test'
	};
	try {
		service.muxStreams = Crunchy.prototype.muxStreams.bind(service);
		resetGlobal({ subtitleFixture: fixture });
		assert.equal(
			await service.downloadEpisode(mediaData, {
				...subtitleOptions,
				novids: false,
				noaudio: false,
				dryRun: true,
				dlsubsExplicit: true,
				skipSubMux: true
			}),
			true
		);
		assert(!mediaLogs.some(([message]) => /will not be muxed|will not be downloaded or muxed|Skipping subtitles during the video-only pass/.test(message)));
		assert(!mediaRequests.some((request) => request.target.startsWith('https://subtitle.example.test/')));
		for (const mode of [{}, { CC: false }, { noASSConv: true }, { nocleanup: true }, { skipmux: true }, { failSubtitle: true }]) {
			const { failSubtitle, ...options } = mode;
			resetGlobal({ subtitleFixture: fixture, failSubtitle: !!failSubtitle });
			fileWrites.set('/synthetic/unrelated.txt', 'keep');
			assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, ...options }), true);
			const subtitleFiles = [...fileWrites.keys()].filter((name) => /\.(?:ass|vtt)$/.test(name));
			assert.equal(subtitleFiles.length, mode.CC === false || mode.failSubtitle ? 2 : 3);
			assert(subtitleFiles.some((name) => name.includes('en-US.Signs.')));
			if (!mode.failSubtitle)
				assert(
					subtitleFiles.some((name) => name.includes('en-IN.Sub.')),
					'regional English full subtitles are not signs'
				);
			assert.equal(
				subtitleFiles.some((name) => name.includes('en-US.CC.')),
				mode.CC !== false
			);
			assert(subtitleFiles.every((name) => name.endsWith(mode.noASSConv ? '.vtt' : '.ass')));
			assert.equal(
				mediaRequests.some((request) => request.target.endsWith('/cc')),
				mode.CC !== false
			);
			assert.equal(fileWrites.get('/synthetic/unrelated.txt'), 'keep');
			assert.equal(fileDeletes.length, mode.nocleanup || mode.skipmux || mode.failSubtitle ? 0 : 1);
			assert.equal([...fileWrites.keys()].filter((name) => name.endsWith('.txt')).length, mode.nocleanup || mode.skipmux || mode.failSubtitle ? 2 : 1);
		}
		resetGlobal();
		fileWrites.set('/synthetic/chapter.txt', 'keep');
		const chapters = [{ type: 'Chapters', path: '/synthetic/chapter.txt', lang: languageItems[0] }];
		await service.muxStreams(chapters, { ...subtitleOptions, dryRun: true });
		assert.equal(fileWrites.get('/synthetic/chapter.txt'), 'keep', 'dry-run preserves recorded chapters');
		await service.muxStreams([...chapters, ...chapters], subtitleOptions);
		assert.deepEqual(fileDeletes, ['/synthetic/chapter.txt'], 'recorded chapter paths are deduplicated');
		resetGlobal({ subtitleFixture: fixture, audioLocale: 'xx-YY' });
		assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, chapters: false }), true);
		assert(![...fileWrites.keys()].some((name) => name.includes('.Signs.')), 'unknown audio locales cannot produce signs');
		for (const dlsubsExplicit of [false, true]) {
			resetGlobal({ subtitleFixture: fixture });
			assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, nosubs: true, dlsubsExplicit }), true);
			const messages = mediaLogs.map(([message]) => message);
			assert.equal(messages.includes('Subtitles will not be downloaded or muxed (--nosubs)'), dlsubsExplicit);
			assert.equal(messages.includes('Subtitles downloading skipped! (--nosubs)'), !dlsubsExplicit);
			assert(!mediaRequests.some((request) => request.target.startsWith('https://subtitle.example.test/')));
		}
		resetGlobal({ subtitleFixture: fixture });
		service.muxStreams = originalMux;
		assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, novids: false, noaudio: false, chapters: false, dlsubsExplicit: true }), true);
		assertEpisodeHeading();
		assert(!mediaLogs.some(([message]) => /subtitles.*skip|skipping subtitles/i.test(message)));
		assert(!mediaLogs.some(([message]) => /nosubs flag|will not be (downloaded|muxed)/.test(message)));
		assert.equal(
			mediaRequests.filter((request) => request.target.startsWith('https://subtitle.example.test/')).length,
			3,
			'global video pass does not duplicate subtitle fetching'
		);
		const globalSubs = muxCalls[0].data.filter((item) => item.type === 'Subtitle');
		assert.equal(globalSubs.length, 3);
		assert(globalSubs.every((item) => item.file.endsWith('.ass') && item.path.endsWith('.ass') && fileWrites.has(item.path)));
		assert(globalSubs.some((item) => item.language.cr_locale === 'en-US' && item.signs && !item.cc));
		assert(globalSubs.some((item) => item.language.cr_locale === 'en-IN' && !item.signs && !item.cc));
		assert(globalSubs.some((item) => item.cc && !item.signs));
		resetGlobal({ subtitleFixture: fixture });
		assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, novids: false, noaudio: false, chapters: false, dlsubs: ['en'], CC: false }), true);
		assertEpisodeHeading();
		assert(!mediaLogs.some(([message]) => /subtitles.*skip|skipping subtitles/i.test(message)));
		assert.deepEqual(
			mediaRequests.filter(({ target }) => target.startsWith('https://subtitle.example.test/')).map(({ target }) => target),
			['https://subtitle.example.test/signs']
		);
		const muxedSubs = muxCalls[0].data.filter((item) => item.type === 'Subtitle');
		assert.equal(muxedSubs.length, 1);
		assert.equal(muxedSubs[0].language.cr_locale, 'en-US');
		assert(muxedSubs[0].signs && !muxedSubs[0].cc);
		resetGlobal({ subtitleFixture: fixture });
		assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, novids: false, noaudio: false, nosubs: true, dlsubsExplicit: true }), true);
		assert.equal(mediaLogs.filter(([message]) => message === 'Subtitles will not be downloaded or muxed (--nosubs)').length, 1);
		assert(!mediaRequests.some(({ target }) => target.startsWith('https://subtitle.example.test/')));
		assert(!muxCalls[0].data.some((item) => item.type === 'Subtitle'));
		resetGlobal({ subtitleFixture: fixture });
		assert.equal(await service.downloadEpisode(mediaData, { ...subtitleOptions, novids: false, noaudio: false, dlsubs: ['none'], configuredSkipOptions: ['dlsubs'] }), true);
		assert.equal(mediaLogs.filter(([message]) => message === 'Subtitles downloading skipped! (config: dlsubs=none)').length, 1);
		assert(!mediaRequests.some(({ target }) => target.startsWith('https://subtitle.example.test/')));
	} finally {
		service.muxStreams = originalMux;
		languageItems.pop();
	}
}
resetGlobal();
const japaneseMediaData = { ...mediaData, data: [{ ...mediaData.data[0], lang: languageItems[1] }] };
const originalFindLang = langData.findLang;
langData.findLang = (locale) => languageItems.find((language) => language.cr_locale === locale) ?? { code: 'und', cr_locale: 'und', locale: 'un', name: 'Undetermined' };
try {
	assert.equal(await service.downloadEpisode(japaneseMediaData, { ...mediaOptions, dubLang: ['jpn'], dryRun: true }), true);
	const japaneseAudioQualities = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Audio Qualities:'));
	assert(japaneseAudioQualities);
	assert(String(japaneseAudioQualities[0]).includes('[A:jpn] <-- Selected'));
	assert(mediaLogs.some((entry) => String(entry[0]).includes('Selected video:') && String(entry[0]).includes('[V:jpn]')));
} finally {
	langData.findLang = originalFindLang;
}

{
	const savedDebug = service.debug;
	const debugOptions = { ...mediaOptions, dubLang: ['jpn'], qall: false, novids: true };
	languageItems.push({ code: 'fra', cr_locale: 'fr-FR', locale: 'fr', name: 'French' });
	try {
		for (const { debug, dryRun, redirect } of [
			{ debug: true, dryRun: true, redirect: false },
			{ debug: true, dryRun: false, redirect: false },
			{ debug: true, dryRun: false, redirect: true },
			{ debug: false, dryRun: false, redirect: false }
		]) {
			service.debug = debug;
			resetGlobal({ japaneseAudio: redirect ? 'trace-redirect' : 'trace-conflict' });
			control.onMediaDownload = (options) => traceFixtureAudioRequest(options, redirect);
			assert.equal(await service.downloadEpisode(japaneseMediaData, { ...debugOptions, dryRun }), true, 'a matching alternative remains eligible');
			assert.equal(downloads.length, dryRun ? 0 : 1);
			assert.equal(licenseCalls.length, dryRun ? 0 : 1);
			if (!dryRun) assert(downloads[0].m3u8json.segments.every((segment) => segment.uri.includes('/audio/main/jajp/')));
			const lines = dashAudioTraceLines().map(audioTraceLogMask.maskLogCredentials);
			if (!debug) {
				assert.deepEqual(lines, []);
				continue;
			}
			assert(lines.some((line) => line.includes('Play requested=jpn manifest MPD=fr-FR') && line.endsWith('excluded-language')));
			assert(lines.some((line) => line.includes(redirect ? 'ranked=2 selected=2' : 'ranked=1 selected=1')));
			assert.equal(
				lines.some((line) => line.includes('excluded-url-language locale=frfr') && line.includes('/frfr/high-init.mp4?t=synthetic-cdn-signature&access_token=****auth')),
				!redirect
			);
			const selected = lines.find((line) => line.includes('selected MPD=ja-JP label=jpn'));
			assert(selected?.includes(`/audio/main/jajp/${redirect ? 'high' : 'low'}-init.mp4?t=synthetic-cdn-signature&access_token=****auth`));
			assert(lines.every((line) => !line.includes(audioDebugAuth)));
			const transfers = lines.filter((line) => line.includes('native GET'));
			assert.equal(transfers.length, dryRun ? 0 : redirect ? 3 : 2);
			if (redirect) assert(transfers[2].includes('range=bytes=1001680-1501679 -> HTTP 206 redirected https://redirect.example.test/JA/current/dash/audio/main/frfr/'));
		}
		for (const dryRun of [true, false]) {
			service.debug = false;
			resetGlobal({ japaneseAudio: 'all-audio-conflicts' });
			assert.equal(await service.downloadEpisode(japaneseMediaData, { ...debugOptions, bypasssync: true, dryRun }), false);
			assert(mediaLogs.some(([line]) => /DASH audio language mismatch.*Japanese \(jpn\).*frfr.*--dubLang/.test(String(line))));
			assert.equal(licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
			assert.equal(activeTokens.size, 0);
		}
	} finally {
		service.debug = savedDebug;
		delete control.onMediaDownload;
		languageItems.pop();
	}
}

resetGlobal({ reorder: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/1/seg-'));
resetGlobal({ reorderBase: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/1/branch-b/'));
for (const dryRun of [true, false]) {
	resetGlobal({ vanish: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, q: 6, dryRun }), true);
	assert(mediaLogs.some(([line]) => /\[6\].*13000 kb\/s.*<-- Discarded/.test(line)));
	assert(mediaLogs.some(([line]) => /\[5\].*9000 kb\/s.*\[Current M\].*<-- Re-selected/.test(line)));
	assert.equal(downloads.length, dryRun ? 0 : 2);
	if (!dryRun) assert.match(downloads[0].m3u8json.segments[0].uri, /\/JA\/current\//);
	assert.equal(archiveWrites.length, dryRun ? 0 : 1);
	assert.equal(muxCalls.length, dryRun ? 0 : 1);
	assert.equal(activeTokens.size, 0);
}
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, q: 999 }), false);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Selected')).length, 0);
resetGlobal({ vanish: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert(downloads[0].m3u8json.segments[0].uri.includes('/EN/current/'));
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:')).length, 1);
const discardedRow = mediaLogs.findIndex((entry) => String(entry[0]).includes('<-- Discarded'));
const reselectedRow = mediaLogs.findIndex((entry) => String(entry[0]).includes('<-- Re-selected'));
assert(discardedRow >= 0 && reselectedRow > discardedRow);
assert(mediaLogs[discardedRow].join(' ').includes('[Legacy M] [V:jpn]'));
assert(mediaLogs[reselectedRow].join(' ').includes('[Current M] [V:eng]'));
const originalQualityRows = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Video Qualities:'))[0].split('\n');
assert.equal(mediaLogs[discardedRow][0], originalQualityRows.find((row) => row.endsWith('<-- Selected')).replace('<-- Selected', '<-- Discarded'));
assert(originalQualityRows.includes(mediaLogs[reselectedRow][0].replace(' <-- Re-selected', '')));
assert.equal(mediaLogs[reselectedRow].licenseCount, 0);
assert.equal(mediaLogs[reselectedRow].downloadCount, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — stream changed]').length, 1);
assert(mediaLogs.findIndex((entry) => String(entry[0]) === '[Notice: falling back to eng video — stream changed]') > reselectedRow);
assert.equal(selectedVideoRows().length, 1);
resetGlobal({ mismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert(downloads[0].m3u8json.segments[0].uri.includes('/EN/'));
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — timing unknown]').length, 1);
resetGlobal({ allUnknown: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun: true }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — timing unknown]').length, 1);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:')).length, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Discarded')).length, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Re-selected')).length, 1);
assert(mediaLogs.findIndex((entry) => String(entry[0]).includes('[Notice: falling back')) < mediaLogs.findIndex((entry) => String(entry[0]).includes('<-- Re-selected')));
resetGlobal({ allUnknown: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, q: 1, dryRun: true }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
assert.equal(selectedVideoRows().length, 1);
resetGlobal({ fpsMismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — frame rate differs]').length, 1);
resetGlobal({ durationDrift: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — timing drift 2.00s]').length, 1);
const timingReplacement = mediaLogs.find((entry) => String(entry[0]).includes('<-- Re-selected'));
assert(timingReplacement?.[0].includes('[Current M] [V:eng]'));
assert.equal(timingReplacement.licenseCount, 0);
assert.equal(timingReplacement.downloadCount, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Discarded')).length, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:')).length, 1);
{
	const french = { code: 'fra', cr_locale: 'fr-FR', locale: 'fr', name: 'French' };
	const undetermined = { code: 'und', cr_locale: 'und', locale: 'un', name: 'Undetermined' };
	const bin = service.cfg.bin;
	languageItems.push(french, undetermined);
	service.cfg.bin = { ffmpeg: 'fake', shaka: 'fixture-shaka' };
	try {
		const versionList = [...versions, { guid: 'FR', media_guid: 'media-fr', audio_locale: 'fr-FR', original: false }];
		const selectedEpisode = (dubs) => ({
			...mediaData,
			requiredDubLang: dubs,
			data: dubs.map((code) => ({
				...mediaData.data[0],
				versions: versionList,
				lang: languageItems.find((language) => language.code === code)
			}))
		});
		const selectedAudio = () => mediaLogs.flatMap(([line]) => [...String(line).matchAll(/\[A:(\w+)\] <-- Selected/g)].map((match) => match[1]));
		const dubs = ['jpn', 'eng'];
		const withFrench = [...dubs, 'fra'];
		const japaneseSubtitle = 'https://subtitle.example.test/japanese-source/en';
		const englishSigns = 'https://subtitle.example.test/english-source/signs';
		const englishCaptions = 'https://subtitle.example.test/english-source/cc';
		const enSubtitle = (url) => ({ language: 'en-US', format: 'vtt', url });
		const byDub = {
			JA: { subtitles: { en: enSubtitle(japaneseSubtitle) } },
			EN: { subtitles: { en: enSubtitle(englishSigns) }, captions: { en: enSubtitle(englishCaptions) } }
		};
		const options = { ...mediaOptions, dubLang: dubs, qall: false, dlVideoOnce: false, skipsubs: false, nosubs: false, dlsubs: ['en'], noASSConv: true };
		const fixture = { japaneseAudio: 'mixed', durationDrift: true, strictLicense: true, subtitleFixture: { byDub } };
		const subtitleRequests = () => mediaRequests.filter(({ target }) => target.startsWith('https://subtitle.example.test/')).map(({ target }) => target);
		const noOutput = () => {
			assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + subtitleRequests().length + muxCalls.length + archiveWrites.length, 0);
		};
		const formatLogs = () => mediaLogs.map(([line]) => String(line));
		// Keep the provider's real version selection, session accounting and subtitle metadata.
		// Replace only the returned master URL and the selected local HLS playlist bodies.
		const runHlsDubs = async ({
			order = ['eng', 'jpn'],
			allDubs = true,
			flags = {},
			settings = {},
			layouts = {},
			quality = {},
			durations = {},
			independentAudio = false,
			dryRun,
			playlist,
			useHls = () => true
		}) => {
			const original = service.req.getData;
			const plays = new Map();
			const playlists = [];
			resetGlobal({ subtitleFixture: { byDub }, strictLicense: true, ...settings });
			service.req.getData = async function (target, request) {
				const audioId = independentAudio && /\/v3\/(EN|JA)\/audio\/play\?queue=1$/.exec(target)?.[1];
				if (audioId) {
					mediaRequests.push({ target, method: request.method });
					return {
						ok: true,
						res: Response.json({
							token: own('token-' + audioId + '-audio'),
							url:
								independentAudio === 'DASH'
									? `https://example.test/v2/manifest/${audioId}/static/majin/${audioId}/clean/cenc/dash/manifest.mpd?sig=opaque`
									: 'https://example.test/' + audioId + '/master.m3u8?audio',
							hardSubs: {},
							audioLocale: mediaLocale(audioId)
						})
					};
				}
				const id = /\/v3\/(EN|JA|FR)\/video\/play/.exec(target)?.[1];
				if (id) {
					const result = await original.call(this, target, request);
					const number = (plays.get(id) ?? 0) + 1;
					plays.set(id, number);
					if (!result.ok || !useHls(id, number)) return result;
					const json = await result.res.json();
					return { ok: true, res: Response.json({ ...json, url: 'https://example.test/' + id + '/master.m3u8?session=' + number }) };
				}
				const match = /^https:\/\/example\.test\/(EN|JA|FR)\/(master|high|low|separate)\.m3u8/.exec(target);
				if (!match) return original.call(this, target, request);
				mediaRequests.push({ target, method: request?.method });
				const [, source, role] = match;
				playlists.push(source + '/' + role);
				const layout = layouts[source] ?? 'embedded';
				const locale = layout === 'wrong' ? 'es-ES' : mediaLocale(source);
				const audio = 'TYPE=AUDIO,GROUP-ID="dub",LANGUAGE="' + locale + '"';
				const preference = layout === 'prefer-separate';
				const groups = [
					...(['alias', 'alias-both'].includes(layout) ? ['#EXT-X-MEDIA:' + audio + ',NAME="Combined",DEFAULT=YES,URI="high.m3u8"'] : []),
					...(['both', 'prefer-separate', 'wrong', 'group'].includes(layout) ? ['#EXT-X-MEDIA:' + audio + ',NAME="Main",DEFAULT=' + (preference ? 'NO' : 'YES')] : []),
					...(['both', 'prefer-separate', 'separate', 'alias-both'].includes(layout)
						? ['#EXT-X-MEDIA:' + audio + ',NAME="Standalone",DEFAULT=' + (preference || layout === 'separate' ? 'YES' : 'NO') + ',URI="separate.m3u8"']
						: [])
				];
				const variant = 'CODECS="avc1.4d401f' + (layout === 'silent' ? '' : ',mp4a.40.2') + '"' + (groups.length || layout === 'absent' ? ',AUDIO="dub"' : '');
				const body =
					role === 'master'
						? [
								'#EXTM3U',
								...groups,
								'#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360,' + variant,
								'low.m3u8',
								'#EXT-X-STREAM-INF:BANDWIDTH=' + (quality[source] ?? 1000000) + ',RESOLUTION=1280x720,' + variant,
								'high.m3u8'
							]
						: ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:2,', role + '-1.ts', '#EXTINF:' + ((durations[source] ?? 4) - 2) + ',', role + '-2.ts', '#EXT-X-ENDLIST'];
				const text = body.join('\n') + '\n';
				return playlist?.(source, role, text, plays.get(source)) ?? { ok: true, res: new Response(text) };
			};
			try {
				const input = { ...selectedEpisode(order), allDubs };
				const args = { ...options, allDubs, dubLang: order, dryRun, ...flags };
				const result = await service.downloadEpisode(input, args);
				assert.equal(activeTokens.size, 0, 'every HLS discovery and execution session is released');
				if (dryRun) noOutput();
				return { result, plays, playlists, args, logs: formatLogs() };
			} finally {
				service.req.getData = original;
			}
		};
		const hlsNotices = () => mediaLogs.filter(([line]) => String(line).includes('audio is embedded.'));
		for (const dryRun of [true, false]) {
			const flags = {
				novids: true,
				skipmux: true,
				fileName: '${showTitle} - ${episode} - ${title} [${height}p]',
				override: [`title='${'日'.repeat(90)}'`],
				nosubs: true,
				dlsubs: ['none']
			};
			const audioOnly = await runHlsDubs({ order: ['eng'], dryRun, flags, layouts: { EN: 'both' } });
			assert.equal(audioOnly.result, true, JSON.stringify(audioOnly.logs.slice(-8)));
			assert.deepEqual(
				audioOnly.logs.filter((line) => line.includes('Filename too long')),
				[`${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "Test - 1 [0p]".`]
			);
			if (!dryRun) assert(path.basename(downloads[0].output).startsWith('Test - 1 [0p].CR-JA.English.audio.'));
		}
		{
			const fileName = 'x'.repeat(189);
			const disabled = await runHlsDubs({ order: ['eng'], dryRun: false, flags: { fileName, CC: false, ccTag: 'x'.repeat(24) } });
			assert.equal(disabled.result, true);
			assert(!disabled.logs.some((line) => line.includes('Filename too long')));
			assert(path.basename(downloads[0].output).startsWith(fileName + '.English.'));
		}
		// Two selected locales can share a display name. Only shortened tracks gain a locale in this case.
		{
			const previous = languageItems[1].name;
			try {
				languageItems[1].name = languageItems[0].name;
				const flags = { fileName: '${showTitle} - ${episode} - ${title}', override: [`title='${'x'.repeat(260)}'`], nosubs: true, dlsubs: ['none'] };
				const result = await runHlsDubs({ dryRun: false, flags });
				assert.equal(result.result, true, JSON.stringify(result.logs.slice(-8)));
				assert.deepEqual(
					downloads.map(({ output }) => path.basename(output)),
					['Test - 1.CR-JA.English.en-US.video.ts', 'Test - 1.CR-JA.English.ja-JP.audio.ts']
				);
				const mixed = await runHlsDubs({
					dryRun: false,
					independentAudio: 'DASH',
					useHls: (_id, play) => play === 1,
					flags: { ...flags, keepAllVideos: true, astream: 'legacyAudio' }
				});
				assert.equal(mixed.result, true, JSON.stringify(mixed.logs.slice(-10)));
				assert.deepEqual(
					Array.from(
						muxCalls[0].data.filter((track) => track.type === 'Audio'),
						(track) => path.basename(track.path)
					),
					['Test - 1.CR-JA.English.en-US.audio.m4s', 'Test - 1.CR-JA.English.ja-JP.audio.m4s']
				);
			} finally {
				languageItems[1].name = previous;
			}
		}
		const childPlaylists = (requests) => requests.filter((item) => !item.endsWith('/master'));
		const labels = { JA: 'Japanese (jpn)', EN: 'English (eng)', FR: 'French (fra)' };
		for (const scenario of [
			{ children: ['EN/high', 'JA/high'], extras: ['JA'] },
			{ layouts: { EN: 'alias-both', JA: 'alias-both' }, children: ['EN/high', 'JA/separate'], extras: [] },
			{ layouts: { JA: 'alias' }, children: ['EN/high', 'JA/high'], extras: ['JA'] },
			{ flags: { dlVideoOnce: true, q: 1 }, children: ['EN/low', 'JA/low'], extras: ['JA'] },
			{ flags: { dlVideoOnce: true, syncTiming: true }, quality: { JA: 2000000 }, durations: { JA: 5 }, children: ['JA/high', 'EN/high'], extras: ['EN'] },
			{ layouts: { EN: 'prefer-separate', JA: 'both' }, children: ['EN/high', 'JA/separate'], extras: [] },
			{ layouts: { EN: 'separate', JA: 'group' }, children: ['EN/high', 'EN/separate', 'JA/high'], extras: ['JA'] },
			{ allDubs: false, flags: { bypasssync: true, q: 2 }, layouts: { JA: 'separate' }, children: ['EN/high', 'JA/separate'], extras: [] },
			{ allDubs: false, flags: { bypasssync: true }, quality: { JA: 2000000 }, children: ['JA/high', 'EN/high'], extras: ['EN'] },
			{ order: ['eng', 'jpn', 'fra'], quality: { FR: 2000000 }, children: ['FR/high', 'EN/high', 'JA/high'], extras: ['EN', 'JA'] }
		]) {
			for (const dryRun of [true, false]) {
				const { result, plays, playlists, logs, args } = await runHlsDubs({ ...scenario, dryRun });
				const description = JSON.stringify({ dryRun, scenario, playlists, logs: logs.slice(-12) });
				assert.equal(result, true, description);
				const sources = (scenario.order ?? ['eng', 'jpn']).map((code) => ({ eng: 'EN', jpn: 'JA', fra: 'FR' })[code]);
				assert.deepEqual([...plays.keys()].sort(), [...sources].sort());
				for (const id of sources) {
					assert.equal(plays.get(id), dryRun ? 1 : 2, description);
					assert.equal(playlists.filter((name) => name === id + '/master').length, dryRun ? 1 : 2, description);
				}
				assert.deepEqual(childPlaylists(playlists), scenario.children, description);
				const winner = scenario.children[0].split('/')[0];
				const notices = hlsNotices();
				assert.deepEqual(
					notices.map(([line]) => line),
					scenario.extras.map(
						(id) => (dryRun ? '[Dry-Run] ' : '') + '[Notice] [HLS] ' + labels[id] + ' audio is embedded. Downloading an additional video for its audio only.'
					)
				);
				for (const [i, id] of scenario.extras.entries()) {
					const warning = logs.find((line) => line.startsWith('[HLS] ' + labels[id]));
					assert.match(warning, scenario.durations ? /durations differ by 1\.00 s/ : /timing is unknown/);
					assert.equal(notices[i].downloadCount, dryRun ? 0 : scenario.children.findIndex((child) => child.startsWith(id + '/')));
				}
				assert.equal(args.bypasssync, scenario.flags?.bypasssync);
				assert.equal(licenseCalls.length + decrypterCalls.length, 0);
				if (scenario.layouts?.JA === 'both') {
					assert(logs.some((line) => line.includes('Main [A:eng] (in-band) <-- Selected')));
					assert(logs.some((line) => line.includes('Standalone [A:jpn] (separate playlist) <-- Selected')));
				}
				if (dryRun) {
					assert.equal(logs.filter((line) => line === '[Dry-Run] Download Skipped').length, scenario.children.length + 3);
					assert.deepEqual(
						mediaLogs.filter(([line]) => /^(Subtitle|Caption|Signs) URL \(en\):$/.test(line)).map(([, url]) => url),
						[englishSigns, englishCaptions, japaneseSubtitle]
					);
					assert.deepEqual(
						mediaLogs
							.filter(([line]) => /^(Audio|Video) first media segment URL:$/.test(line))
							.map(([, url]) => url)
							.filter((url, index, all) => all.indexOf(url) === index),
						scenario.children.map((child) => 'https://example.test/' + child + '-1.ts')
					);
					continue;
				}
				assert.equal(downloads.length, scenario.children.length);
				for (const [i, child] of scenario.children.entries()) {
					const input = downloads[i];
					assert.deepEqual(
						Array.from(input.m3u8json.segments, (part) => part.uri),
						[1, 2].map((n) => 'https://example.test/' + child + '-' + n + '.ts')
					);
					assert.equal(input.request, service.req);
					assert.equal(input.timeout, args.timeout);
					assert.equal(input.threads, args.partsize);
					assert.equal(input.override, args.force);
				}
				assert.deepEqual(subtitleRequests(), [englishSigns, englishCaptions, japaneseSubtitle]);
				assert.equal(muxCalls.length, 1);
				const { data, options: mux } = muxCalls[0];
				const inputs = data.filter((item) => item.type === 'Video' || item.type === 'Audio');
				assert.deepEqual(
					Array.from(inputs, (item) => item.path),
					downloads.map((item) => item.output)
				);
				assert.deepEqual(
					Array.from(
						inputs.filter((item) => item.embeddedAudio),
						(item) => item.sourceGuid
					),
					scenario.extras
				);
				assert.deepEqual(
					Array.from(
						inputs.filter((item) => item.type === 'Video'),
						(item) => item.sourceGuid
					),
					[winner]
				);
				assert.equal(mux.lockedVideo, inputs[0]);
				assert.equal(mux.lockedVideo.layout, scenario.layouts?.[winner] === 'separate' ? 'split' : 'combined');
				assert.equal(mux.syncTiming, scenario.flags?.syncTiming);
				assert.deepEqual(
					Array.from(mux.muxAudioLanguages, (lang) => lang.code),
					scenario.order ?? ['eng', 'jpn']
				);
				assert.equal(archiveWrites.length, 1);
			}
		}
		for (const dryRun of [true, false]) {
			const strict = await runHlsDubs({ dryRun, allDubs: false });
			assert.equal(strict.result, false);
			assert(strict.logs.some((line) => line.includes('HLS video timing cannot be verified') && line.includes('--bypasssync')));
			assert.deepEqual(childPlaylists(strict.playlists), []);
			assert.equal(hlsNotices().length, 0);
			noOutput();
			for (const layout of ['absent', 'wrong', 'silent']) {
				const missing = await runHlsDubs({ dryRun, layouts: { JA: layout } });
				assert.equal(missing.result, false, layout);
				assert.deepEqual(childPlaylists(missing.playlists), ['EN/high']);
				assert.equal(downloads.length, dryRun ? 0 : 1);
				assert.equal(hlsNotices().length + muxCalls.length + archiveWrites.length, 0);
			}
		}
		for (const layout of ['both', 'embedded']) {
			const failed = await runHlsDubs({ layouts: { JA: layout }, settings: { failTransferFor: 'JA' }, dryRun: false });
			assert.equal(failed.result, false);
			assert.deepEqual(childPlaylists(failed.playlists), ['EN/high', layout === 'both' ? 'JA/separate' : 'JA/high']);
			assert.equal(hlsNotices().length, layout === 'both' ? 0 : 1);
			assert.equal(downloads.length, 2);
			assert.equal(muxCalls.length + archiveWrites.length, 0);
		}
		const hlsText = (text) => ({ ok: true, res: new Response(text) });
		for (const dryRun of [true, false]) {
			const listeners = process.listenerCount('SIGINT');
			const cancelled = await runHlsDubs({
				dryRun,
				playlist(id, role) {
					if (id === 'JA' && role === 'master') process.emit('SIGINT');
				}
			});
			assert.equal(cancelled.result, false);
			assert(cancelled.logs.some((line) => line.includes('discovery cancelled')));
			assert.equal(process.listenerCount('SIGINT'), listeners);
			assert.deepEqual(childPlaylists(cancelled.playlists), []);
			noOutput();
		}
		// Keep the real provider, native segment writer and checkpoints together. Only the
		// request responses and retry timer are synthetic. Each run reopens the same files.
		{
			const dir = statusFixtureDir('hls-recovery-');
			const original = { content: service.cfg.dir.content, getData: service.req.getData, statSync: mediaDeps.fs.statSync };
			const waits = [];
			const { default: nativeDownload } = compile(
				'modules/hls-download.ts',
				{
					'./module.aria2': compile('modules/module.aria2.ts'),
					'./module.fetch': {},
					'./module.helper': { formatTime: () => '' },
					'./log': { console: mediaLogger }
				},
				{
					setTimeout: (callback, ms) => {
						waits.push(ms);
						return setImmediate(callback);
					}
				}
			);
			const key = Buffer.alloc(16, 9);
			const requests = [];
			const run = async (name, { dryRun = false, stop, retry = false, cancel, signature = 'initial', force = 'y', version = '1' } = {}) => {
				requests.length = waits.length = 0;
				const interrupt = new AbortController();
				// Inject cancellation at the writer boundary while the second part is in flight.
				class InterruptibleDownload extends nativeDownload {
					constructor(options) {
						super({ ...options, signal: interrupt.signal });
					}
				}
				service.req.getData = async function (target, request) {
					const url = new URL(target);
					const match = /^\/(EN|JA)\/(high-([12])\.ts|keys\/synthetic)$/.exec(url.pathname);
					if (!match) return original.getData.call(this, target, request);
					const [, id, part, n] = match;
					const first = !requests.some((item) => item.target === target);
					requests.push({ target, path: id + '/' + part, request, active: activeTokens.size });
					if (!n) return { ok: true, res: new Response(key) };
					if (n === '2' && cancel === id) interrupt.abort();
					if (n === '2' && (stop === id || (retry && first))) {
						const res = new Response(null, { status: 503 });
						return { ok: false, res, error: { res } };
					}
					let body = Buffer.from(id + n);
					if (id === 'JA') {
						const iv = Buffer.alloc(16);
						iv.writeUInt32BE(Number(n) - 1, 12);
						const cipher = createCipheriv('aes-128-cbc', key, iv);
						body = Buffer.concat([cipher.update(body), cipher.final()]);
					}
					return { ok: true, res: new Response(body) };
				};
				const result = await runHlsDubs({
					dryRun,
					settings: { nativeDownload: cancel ? InterruptibleDownload : nativeDownload },
					flags: { fileName: name, override: [`title='${'長'.repeat(90)}'`], partsize: 1, force, nosubs: true, dlsubs: ['none'] },
					playlist(id, role, text) {
						if (role !== 'high') return;
						if (id === 'JA') text = text.replace('#EXTINF:2,', '#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="identity",URI="keys/synthetic"\n#EXTINF:2,');
						return hlsText(text.replaceAll('.ts\n', '.ts?asset=' + version + '&hdnts=' + signature + '\n'));
					}
				});
				for (const { target, request, active } of requests) {
					assert.equal(active, 0);
					assert.equal(request.method, 'GET');
					assert.deepEqual(Object.keys(request.headers), [], 'legacy media and key requests carry no account or device headers');
					if (!target.includes('/keys/')) assert(target.endsWith('?asset=' + version + '&hdnts=' + signature));
				}
				return result;
			};
			const paths = () => requests.map((item) => item.path);
			// The native writer first prefetches the identity key and then fills its cache on first use.
			const keyReads = ['JA/keys/synthetic', 'JA/keys/synthetic'];
			const completed = () => {
				assert.equal(downloads.length, 2);
				assert(downloads.every((item) => item.userAgent === undefined && item.request === service.req));
				assert.equal(hlsNotices().length, 1);
				assert.deepEqual(
					downloads.map((item) => fs.readFileSync(item.output, 'utf8')),
					['EN1EN2', 'JA1JA2']
				);
				assert(downloads.every((item) => !fs.existsSync(item.output + '.resume')));
				assert.equal(muxCalls[0].options.lockedVideo.path, downloads[0].output);
				assert.deepEqual(
					pipelineEvents.map(({ kind }) => kind),
					['transfer', 'transfer', 'mux', 'archive']
				);
			};
			// Feed actual fragmented MP4 playlists through the downloader and the provider's
			// Audio/Video mapping. The merger fixture separately checks signed cue timing.
			async function verifyHlsMux() {
				const { tools, missing } = findMuxTools();
				if (missing.length) {
					output.log('# SKIP actual HLS mux verification requires ' + missing.join(', '));
					return;
				}
				const invoke = (bin, ...args) => execFileSync(tools[bin], args, { cwd: dir, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
				const inspect = (file) => {
					const { streams, packets } = JSON.parse(invoke('ffprobe', '-v', 'error', '-show_streams', '-show_packets', '-show_data_hash', 'sha256', '-of', 'json', file));
					return streams.map(({ index, codec_type, tags, disposition }) => ({
						type: codec_type,
						lang: tags?.language,
						flags: [disposition.default, disposition.forced],
						hashes: packets.filter((packet) => packet.stream_index === index).map((packet) => packet.data_hash)
					}));
				};
				const fragments = new Map();
				const playlists = {};
				for (const [id, color, frequency] of [
					['EN', 'red', 320],
					['JA', 'blue', 630]
				]) {
					invoke(
						'ffmpeg',
						'-nostdin',
						'-v',
						'error',
						'-f',
						'lavfi',
						'-i',
						'color=c=' + color + ':size=32x32:rate=4:d=2',
						'-f',
						'lavfi',
						'-i',
						'sine=frequency=' + frequency + ':sample_rate=16000:duration=2',
						'-c:v',
						'libx264',
						'-preset',
						'ultrafast',
						'-threads',
						'1',
						'-g',
						'4',
						'-c:a',
						'aac',
						'-f',
						'hls',
						'-hls_segment_type',
						'fmp4',
						'-hls_time',
						'1',
						'-hls_fmp4_init_filename',
						id + '-init.mp4',
						id + '.m3u8'
					);
					playlists[id] = fs.readFileSync(path.join(dir, id + '.m3u8'), 'utf8');
					for (const file of [id + '-init.mp4', id + '0.m4s', id + '1.m4s']) fragments.set('/' + id + '/' + file, fs.readFileSync(path.join(dir, file)));
				}
				const loader = mediaDeps['./modules/module.cfg-loader'];
				const merger = mediaDeps['./modules/module.merger'];
				const saved = { load: loader.loadBinCfg, bin: service.cfg.bin, mux: service.muxStreams, merger: merger.default };
				try {
					let failure;
					const requested = [];
					service.req.getData = function (target, request) {
						const key = new URL(target).pathname;
						const body = fragments.get(key);
						if (!body) return original.getData.call(this, target, request);
						requested.push(key);
						if (key === failure) return { ok: false, res: new Response(null, { status: 503 }) };
						return { ok: true, res: new Response(body) };
					};
					loader.loadBinCfg = async () => ({ ffmpeg: 'ffmpeg', mkvmerge: 'mkvmerge' });
					merger.default = compile('modules/module.merger.ts', {
						'./module.fontsData': fixtureFontData,
						'./module.ffmpegChapter': {},
						'./log': { console: mediaLogger },
						'./module.helper': {
							exec(tool, _bin, command) {
								const args = command.match(/(?:[^\s"]+|"[^"]*")+/g).map((arg) => arg.replaceAll('"', ''));
								const result = spawnSync(tools[tool], args, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
								assert.ifError(result.error);
								pipelineEvents.push({ kind: tool });
								return { isOk: result.status === 0, err: { code: result.status, message: result.stderr } };
							}
						}
					}).default;
					service.muxStreams = async function (items, options) {
						assert.equal(options.lockedVideo.sourceGuid, 'JA');
						assert.equal(items.find((item) => item.type === 'Audio' && item.embeddedAudio)?.sourceGuid, 'EN');
						return Crunchy.prototype.muxStreams.call(this, items, options);
					};
					const mapped = (fileName, flags) =>
						runHlsDubs({
							dryRun: false,
							quality: { JA: 2000000 },
							settings: { nativeDownload },
							flags: { ffmpegOptions: [], mkvmergeOptions: [], fileName, nosubs: true, dlsubs: ['none'], ...flags },
							playlist: (id, role) => (role === 'high' ? hlsText(playlists[id]) : undefined)
						});
					for (failure of ['/JA/JA-init.mp4', '/JA/JA0.m4s']) {
						requested.length = 0;
						const failed = await mapped('failed-' + path.basename(failure), { partsize: 1 });
						assert.equal(failed.result, false);
						assert.deepEqual(requested, ['/JA/JA-init.mp4', ...Array(failure.endsWith('.mp4') ? 0 : 10).fill('/JA/JA0.m4s')]);
						assert.deepEqual(
							pipelineEvents.map(({ kind }) => kind),
							['transfer']
						);
						assert.equal(hlsNotices().length + archiveWrites.length, 0);
					}
					failure = undefined;
					let main, extra;
					for (const forceMuxer of ['ffmpeg', 'mkvmerge']) {
						const nocleanup = forceMuxer === 'ffmpeg';
						requested.length = 0;
						const result = await mapped(forceMuxer, { forceMuxer, nocleanup });
						assert.equal(result.result, true, JSON.stringify(result.logs.slice(-12)));
						assert.deepEqual(requested, ['/JA/JA-init.mp4', '/JA/JA0.m4s', '/JA/JA1.m4s', '/EN/EN-init.mp4', '/EN/EN0.m4s', '/EN/EN1.m4s']);
						assert.deepEqual(
							pipelineEvents.map(({ kind }) => kind),
							['transfer', 'transfer', forceMuxer, 'archive']
						);
						assert.equal(hlsNotices().length, 1);
						assert.equal(archiveWrites.length, 1);
						assert(downloads.every((item) => fs.existsSync(item.output) === nocleanup));
						if (nocleanup) {
							for (const [i, item] of downloads.entries()) {
								const expected = requested.slice(3 * i, 3 * i + 3).map((uri) => fragments.get(uri));
								assert.deepEqual(fs.readFileSync(item.output), Buffer.concat(expected));
							}
							[main, extra] = downloads.map((item) => inspect(item.output));
							for (const i of [0, 1]) {
								assert(main[i].hashes.length > 0 && main[i].hashes.every(Boolean));
								assert.notDeepEqual(main[i].hashes, extra[i].hashes);
							}
						}
						const tracks = inspect(forceMuxer + '.mkv');
						assert.deepEqual(
							tracks.map(({ type, flags }) => [type, flags]),
							[
								['video', [1, 0]],
								['audio', [1, 0]],
								['audio', [1, 0]]
							]
						);
						assert.deepEqual(
							tracks.slice(1).map(({ lang }) => lang),
							['eng', 'jpn']
						);
						assert.deepEqual(
							tracks.map(({ hashes }) => hashes),
							[main[0].hashes, extra[1].hashes, main[1].hashes]
						);
					}
				} finally {
					loader.loadBinCfg = saved.load;
					service.cfg.bin = saved.bin;
					service.muxStreams = saved.mux;
					merger.default = saved.merger;
				}
			}
			try {
				service.cfg.dir.content = dir;
				mediaDeps.fs.statSync = fs.statSync;
				const preview = await run('retry', { dryRun: true });
				assert.equal(preview.result, true);
				assert.deepEqual(paths(), []);
				assert.deepEqual(fixtureEntries(dir), []);
				assert.equal(hlsNotices().length, 1);
				const retried = await run('retry', { retry: true });
				assert.equal(retried.result, true, JSON.stringify(retried.logs.slice(-12)));
				assert.deepEqual(childPlaylists(retried.playlists), childPlaylists(preview.playlists));
				assert.deepEqual(paths(), ['EN/high-1.ts', 'EN/high-2.ts', 'EN/high-2.ts', ...keyReads, 'JA/high-1.ts', 'JA/high-2.ts', 'JA/high-2.ts']);
				assert.deepEqual(waits, [1000, 1000]);
				completed();
				for (const id of ['EN', 'JA']) {
					assert.equal((await run('interrupt-' + id, { cancel: id })).result, false);
					assert.equal(downloads.length, id === 'EN' ? 1 : 2);
					assert.equal(waits.length + muxCalls.length + archiveWrites.length, 0);
					assert.equal(hlsNotices().length, id === 'EN' ? 0 : 1);
					assert.equal(fs.readFileSync(downloads.at(-1).output, 'utf8'), id + '1');
					// Keep a legacy fitting name and an oversized, title-bearing template under the same retry assertions.
					const name = id === 'EN' ? 'resume-EN' : '${showTitle}-${episode} - ${title} [${height}p]';
					assert.equal((await run(name, { stop: id })).result, false);
					assert.equal(downloads.length, id === 'EN' ? 1 : 2);
					assert.equal(hlsNotices().length, id === 'EN' ? 0 : 1);
					assert.equal(waits.length, 9);
					assert.deepEqual(paths().slice(-10), Array(10).fill(id + '/high-2.ts'));
					assert.equal(muxCalls.length + archiveWrites.length, 0);
					const partial = downloads.at(-1).output;
					assert(path.basename(partial).startsWith(id === 'EN' ? 'resume-EN.' : 'Test-1 [720p].CR-JA.'), path.basename(partial));
					assert.equal(fs.readFileSync(partial, 'utf8'), id + '1');
					const { completed: parts, bytes, total, playlist } = JSON.parse(fs.readFileSync(partial + '.resume', 'utf8'));
					assert.deepEqual([parts, bytes, total], [1, 3, 2]);
					assert.match(playlist, /^[a-f0-9]{64}$/);
					if (id === 'EN') {
						const changed = await run(name, { version: '2', signature: 'rotated', force: 'n' });
						assert.equal(changed.result, false);
						assert(changed.logs.some((line) => line.includes('checkpoint cannot be reused')));
						assert.equal(requests.length + muxCalls.length + archiveWrites.length, 0);
						assert.equal(fs.readFileSync(partial, 'utf8'), 'EN1');
					}
					const resumed = await run(name, { signature: 'rotated', force: 'c' });
					assert.equal(resumed.result, true, JSON.stringify(resumed.logs.slice(-12)));
					assert.deepEqual(paths(), id === 'EN' ? ['EN/high-2.ts', ...keyReads, 'JA/high-1.ts', 'JA/high-2.ts'] : [...keyReads, 'JA/high-2.ts']);
					assert.equal(resumed.logs.filter((line) => line.includes('Resuming from the saved media checkpoint.')).length, 1);
					assert.equal(waits.length, 0);
					completed();
				}
				await verifyHlsMux();
			} finally {
				service.req.getData = original.getData;
				service.cfg.dir.content = original.content;
				mediaDeps.fs.statSync = original.statSync;
				removeFixture(dir);
			}
		}
		for (const dryRun of [true, false]) {
			const returned = await runHlsDubs({ dryRun, useHls: (_id, play) => play > 1 });
			assert.equal(returned.result, true, JSON.stringify(returned));
			assert.deepEqual(childPlaylists(returned.playlists), ['JA/high', 'EN/high'], 'the fresh manifest replaces DASH timing and the selected version supplies its own audio');
			assert.equal(returned.plays.get('JA'), dryRun ? 2 : 3);
			assert.equal(returned.plays.get('EN'), 2);
			assert.equal(hlsNotices().length, 1);
			assert.equal(licenseCalls.length, 0);
			assert.equal(downloads.length, dryRun ? 0 : 2);
			if (!dryRun) assert.equal(muxCalls[0].options.lockedVideo.sourceGuid, 'JA');
			const strict = await runHlsDubs({ dryRun, allDubs: false, useHls: (_id, play) => play > 1 });
			assert.equal(strict.result, false);
			assert.deepEqual(childPlaylists(strict.playlists), []);
			assert.equal(hlsNotices().length, 0);
			noOutput();
			const numbered = await runHlsDubs({ dryRun, flags: { q: 6 }, useHls: (_id, play) => play > 1 });
			assert.equal(numbered.result, false);
			assert.deepEqual(childPlaylists(numbered.playlists), []);
			assert.equal(hlsNotices().length, 0);
			noOutput();
			const late = await runHlsDubs({ dryRun, order: dubs, useHls: (id, play) => id === 'EN' && play > 1 });
			assert.equal(late.result, true, JSON.stringify(late));
			assert.deepEqual(childPlaylists(late.playlists), ['EN/high']);
			assert.equal(hlsNotices().length, 1);
			if (!dryRun) {
				assert.deepEqual(
					licenseCalls.map(({ headers }) => headers['x-cr-content-id']),
					['JA', 'JA']
				);
				assert.deepEqual(
					downloads.map((input) => new URL(input.m3u8json.segments[0].uri).pathname),
					['/JA/1/seg-1.m4s', '/JA/current/high-1.m4s', '/EN/high-1.ts']
				);
				assert.equal(muxCalls[0].options.lockedVideo.sourceGuid, 'JA');
				assert.equal(muxCalls[0].data.find((file) => file.embeddedAudio).sourceGuid, 'EN');
			}
			const lateSeparate = await runHlsDubs({ dryRun, order: dubs, layouts: { EN: 'separate' }, useHls: (id, play) => id === 'EN' && play > 1 });
			assert.equal(lateSeparate.result, dryRun, 'the informational standalone preview cannot relax the different-version execution check');
			assert.deepEqual(childPlaylists(lateSeparate.playlists), dryRun ? ['EN/separate'] : []);
			assert.equal(hlsNotices().length + archiveWrites.length + muxCalls.length, 0);
			const mixed = await runHlsDubs({ dryRun, useHls: (id) => id === 'JA' });
			assert.equal(mixed.result, true, JSON.stringify(mixed));
			assert.equal(mixed.plays.get('JA'), dryRun ? 1 : 2);
			assert.deepEqual(childPlaylists(mixed.playlists), ['JA/high']);
			assert.equal(hlsNotices().length, 1);
			if (!dryRun) {
				assert.equal(muxCalls[0].options.lockedVideo.sourceGuid, 'EN');
				assert.deepEqual(
					downloads.map((input) => new URL(input.m3u8json.segments[0].uri).pathname),
					['/EN/current/seg-1.m4s', '/EN/current/high-1.m4s', '/JA/high-1.ts']
				);
			}
			for (const rejected of ['master', 'child', 'missing', 'method', 'map', 'failed']) {
				const stopped = await runHlsDubs({
					dryRun,
					playlist(source, role, text) {
						if (source !== 'JA' || (role === 'master') !== (rejected === 'master')) return;
						if (rejected === 'failed') return { ok: false, res: new Response('', { status: 503 }) };
						if (rejected === 'missing') return hlsText('#EXTM3U\n#EXT-X-ENDLIST\n');
						if (rejected === 'map') return hlsText(text.replaceAll(/#EXTINF:2,\n(high-\d)\.ts/g, '#EXT-X-MAP:URI="$1.init"\n#EXTINF:2,\n$1.ts'));
						const tag = rejected === 'master' ? '#EXT-X-SESSION-KEY:' : '#EXT-X-KEY:';
						const protection =
							rejected === 'method' ? 'METHOD=SAMPLE-AES,URI="key"' : 'METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"';
						return hlsText(text.replace('#EXTM3U\n', '#EXTM3U\n' + tag + protection + '\n'));
					}
				});
				assert.equal(stopped.result, false, rejected + JSON.stringify(stopped));
				assert.equal(downloads.length, dryRun || rejected === 'master' ? 0 : 1);
				assert.equal(hlsNotices().length + muxCalls.length + archiveWrites.length + licenseCalls.length, 0);
				assert(!mediaRequests.some(({ target }) => target.endsWith('/key') || target.includes('skd://')));
			}
		}
		const lostHls = await runHlsDubs({
			dryRun: false,
			playlist(id, role, text, play) {
				if (id === 'EN' && role === 'master' && play > 1) return hlsText(text.replace('high.m3u8', 'different.m3u8'));
			}
		});
		assert.equal(lostHls.result, false);
		assert.deepEqual(childPlaylists(lostHls.playlists), []);
		noOutput();
		const refreshed = await runHlsDubs({
			dryRun: false,
			flags: { q: 2 },
			playlist(id, role, text, play) {
				if (role === 'master' && play > 1) {
					const extra = '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\nother.m3u8\n';
					return hlsText(text.replace('low.m3u8\n', 'low.m3u8\n' + extra).replace('high.m3u8', 'high.m3u8?session=fresh'));
				}
				if (role === 'high' && id === 'EN')
					return hlsText(
						text
							.replace('#EXTINF:2,', '#EXT-X-MAP:URI="init.mp4?session=fresh",BYTERANGE="20@0"\n#EXTINF:2,')
							.replace('high-1.ts', '#EXT-X-BYTERANGE:40@20\nfile.m4s?session=fresh')
							.replace('high-2.ts', '#EXT-X-BYTERANGE:50@60\nfile.m4s?session=fresh')
					);
				if (role === 'high' && id === 'JA') return hlsText(text.replace('#EXTINF:2,', '#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="identity",URI="keys/synthetic"\n#EXTINF:2,'));
			}
		});
		assert.equal(refreshed.result, true, JSON.stringify(refreshed));
		assert.equal(mediaRequests.filter(({ target }) => target.endsWith('/high.m3u8?session=fresh')).length, 2);
		assert.deepEqual(
			Array.from(downloads[0].m3u8json.segments, ({ uri, map, byterange }) => [uri, map.uri, map.byterange.offset, map.byterange.length, byterange.offset, byterange.length]),
			[
				[20, 40],
				[60, 50]
			].map(([start, length]) => ['https://example.test/EN/file.m4s?session=fresh', 'https://example.test/EN/init.mp4?session=fresh', 0, 20, start, length])
		);
		assert.deepEqual(
			Array.from(downloads[1].m3u8json.segments, ({ uri, key }) => [uri, key.uri, key.method]),
			[1, 2].map((part) => ['https://example.test/JA/high-' + part + '.ts', 'https://example.test/JA/keys/synthetic', 'AES-128'])
		);
		for (const dryRun of [true, false]) {
			for (const layout of ['alias', 'alias-both']) {
				const alias = await runHlsDubs({ dryRun, flags: { q: 1 }, layouts: { JA: layout } });
				assert.equal(alias.result, true);
				assert.deepEqual(childPlaylists(alias.playlists), ['EN/low', layout === 'alias' ? 'JA/high' : 'JA/separate']);
				assert.equal(hlsNotices().length, layout === 'alias' ? 1 : 0);
				if (!dryRun) assert.equal(!!muxCalls[0].data.find((file) => file.embeddedAudio), layout === 'alias');
			}
			const repeated = await runHlsDubs({
				dryRun,
				order: ['eng', 'jpn', 'eng', 'jpn'],
				playlist(id, role, text, play) {
					if (role === 'master') return hlsText(text.replace('high.m3u8', 'high.m3u8?session=' + play));
				}
			});
			assert.equal(repeated.result, true, JSON.stringify(repeated));
			assert.deepEqual(childPlaylists(repeated.playlists), ['EN/high', 'JA/high']);
			assert.equal(hlsNotices().length, 1);
			assert.equal(downloads.length, dryRun ? 0 : 2);
			const lateNumbered = await runHlsDubs({ dryRun, flags: { q: 1 }, useHls: (id, play) => id === 'JA' && play > 1 });
			assert.equal(lateNumbered.result, true, JSON.stringify(lateNumbered));
			assert.deepEqual(childPlaylists(lateNumbered.playlists), ['JA/high'], 'do not use a DASH catalogue index on a newly returned HLS audio master');
			for (const independentAudio of [false, true]) {
				const switched = await runHlsDubs({
					dryRun,
					independentAudio,
					flags: { q: 1, bypasssync: true, ...(independentAudio && { astream: 'legacyAudio' }) },
					useHls: (_id, play) => play > 1,
					layouts: { JA: 'separate', EN: independentAudio ? 'separate' : 'embedded' },
					playlist(_id, role, text) {
						// DASH row 1 is 1080p. Only the lower HLS variant has embedded audio.
						if (role === 'master') return hlsText(text.replace('1280x720', '1920x1080').replace(',AUDIO="dub"\nlow.m3u8', '\nlow.m3u8'));
					}
				});
				assert.equal(switched.result, true, JSON.stringify(switched));
				const expected = ['EN/high', ...(independentAudio ? ['EN/separate'] : []), 'JA/separate'];
				assert.deepEqual(childPlaylists(switched.playlists), expected);
				assert.equal(hlsNotices().length, 0);
				if (!dryRun) {
					assert.deepEqual(
						downloads.map((item) => new URL(item.m3u8json.segments[0].uri).pathname),
						expected.map((child) => '/' + child + '-1.ts')
					);
					assert.equal(muxCalls[0].options.lockedVideo.sourceGuid, 'EN');
					assert.deepEqual(
						Array.from(muxCalls[0].options.muxAudioLanguages, (lang) => lang.code),
						['eng', 'jpn']
					);
					assert.equal(archiveWrites.length, 1);
				}
			}
			const laterWinner = { dryRun, useHls: (id) => id === 'EN' };
			const legacy = await runHlsDubs({
				...laterWinner,
				settings: {
					reorder: true,
					manifestOverride: ({ body, acquisition }) => (acquisition > 2 ? body.replace(/(media="seg-\$Number\$\.m4s|initialization="init\.mp4)"/g, '$1?fresh=1"') : body)
				}
			});
			assert.equal(legacy.result, true, JSON.stringify(legacy));
			assert.equal(legacy.plays.get('JA'), 2, 'confirm the Legacy row and fetch Current audio under one fresh lease');
			assert.equal(legacy.plays.get('EN'), dryRun ? 1 : 2);
			assert.equal(hlsNotices().length, 1);
			assert(!legacy.logs.some((line) => line.includes('dubs within tolerance')));
			assert.deepEqual(childPlaylists(legacy.playlists), ['EN/high']);
			if (!dryRun) {
				assert.deepEqual(
					Array.from(downloads[0].m3u8json.segments, (part) => [part.map.uri, part.uri]),
					[1, 2].map((part) => ['https://cdn.example.test/JA/1/init.mp4?fresh=1', 'https://cdn.example.test/JA/1/seg-' + part + '.m4s?fresh=1'])
				);
				assert.deepEqual(
					downloads.slice(1).map((input) => new URL(input.m3u8json.segments[0].uri).pathname),
					['/JA/current/high-1.m4s', '/EN/high-1.ts']
				);
				assert.equal(muxCalls[0].options.lockedVideo.sourceGuid, 'JA');
				assert.deepEqual(subtitleRequests(), [englishSigns, englishCaptions, japaneseSubtitle]);
				assert.equal(archiveWrites.length, 1);
			}
			for (const fault of ['changed', 'server', 'transport', 'cleanup']) {
				const stopped = await runHlsDubs({
					...laterWinner,
					settings: {
						failClose: fault === 'cleanup',
						manifestOverride: ({ body, source, family, acquisition }) => {
							if (source !== 'JA' || family !== '1' || acquisition <= 2) return;
							if (fault === 'changed') return body.replace('id="video"', 'id="not-selected"');
							if (fault === 'server') return body.replace('<BaseURL>', '<BaseURL serviceLocation="not-selected">');
							if (fault === 'transport') return { ok: false, res: new Response('', { status: 503 }) };
						}
					}
				});
				assert.equal(stopped.result, false, fault + JSON.stringify(stopped));
				assert.equal(stopped.plays.get('JA'), 2);
				assert.equal(stopped.plays.get('EN'), 1, fault + JSON.stringify({ dryRun, logs: stopped.logs.slice(-9) }));
				assert.equal(downloads.length + subtitleRequests().length + muxCalls.length + archiveWrites.length + hlsNotices().length, 0);
				if (fault !== 'cleanup') assert.equal(licenseCalls.length, 0);
			}
		}
		for (const transition of ['new-master', 'new-format']) {
			const moved = await runHlsDubs({
				dryRun: false,
				useHls: (id, play) => play > 1 && !(transition === 'new-format' && id === 'JA' && play === 3),
				playlist: (id, role, text, play) => (id === 'JA' && role === 'master' && play === 3 ? hlsText(text.replace('high.m3u8', 'lost.m3u8')) : undefined)
			});
			assert.equal(moved.result, false, transition);
			assert.equal(moved.plays.get('JA'), 3);
			assert.deepEqual(childPlaylists(moved.playlists), []);
			noOutput();
		}
		const resolveRouting = service.resolveDownloadRouting;
		let selectedOwner;
		try {
			service.resolveDownloadRouting = async function (...args) {
				const routing = await resolveRouting.apply(this, args);
				selectedOwner = routing.video;
				return routing;
			};
			for (const phase of ['discovery', 'execution']) {
				resetGlobal({
					...fixture,
					manifestOverride({ body, acquisition }) {
						if (acquisition === (phase === 'discovery' ? 1 : 3)) selectedOwner.session = { ...selectedOwner.session, device_id: 'synthetic-other-owner' };
						return body;
					}
				});
				assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), allDubs: true }, { ...options, allDubs: true }), false, phase);
				assert(formatLogs().some((line) => line.includes('playback owner changed')));
				assert.equal(activeTokens.size, 0);
				noOutput();
			}
		} finally {
			service.resolveDownloadRouting = resolveRouting;
		}
		const fourRows = ({ body, source, family }) => {
			if (family === '0') return { ok: false, res: new Response('', { status: 404 }) };
			const mbps = source === 'EN' ? (family === '1' ? 2 : 5) : family === '1' ? 3 : 9;
			return body.replace(/bandwidth="[0-9]+"/, 'bandwidth="' + mbps + '000000"');
		};
		// The continuing path must make its actual selection before the first licence.
		for (const { order, settings, flags, winner, rate, summary, warnings, videoParts } of [
			{ order: ['eng', 'jpn'], settings: {}, flags: {}, winner: 'JA', rate: 13000, summary: '1/2', warnings: ['English'], videoParts: 3 },
			{ order: dubs, settings: {}, flags: { dlVideoOnce: true }, winner: 'JA', rate: 13000, summary: '1/2', warnings: ['English'], videoParts: 3 },
			{ order: withFrench, settings: {}, flags: {}, winner: 'FR', rate: 15000, summary: '2/3', warnings: ['Japanese'], videoParts: 2 },
			{ order: withFrench, settings: {}, flags: { q: 6 }, winner: 'JA', rate: 13000, summary: '1/3', warnings: ['English', 'French'], videoParts: 3 },
			{ order: ['eng', 'jpn'], settings: { manifestOverride: fourRows }, flags: { q: 2 }, winner: 'JA', rate: 3000, summary: '1/2', warnings: ['English'], videoParts: 3 },
			{ order: dubs, settings: { durationDrift: false }, flags: {}, winner: 'JA', rate: 13000, summary: '2/2', warnings: [], videoParts: 2 },
			{ order: dubs, settings: { durationDrift: false, lateMismatch: true }, flags: {}, winner: 'JA', rate: 13000, summary: '2/2', warnings: ['English'], videoParts: 2 },
			{ order: dubs, settings: { allUnknown: true }, flags: {}, winner: 'JA', rate: 13000, summary: '0/2', warnings: ['Japanese', 'English'], videoParts: 3 }
		]) {
			for (const dryRun of [true, false]) {
				resetGlobal({ ...fixture, ...settings });
				const input = { ...selectedEpisode(order), allDubs: true };
				const flagsForEpisode = { ...options, ...flags, dubLang: order, allDubs: true, dryRun };
				assert.equal(await service.downloadEpisode(input, flagsForEpisode), true, JSON.stringify({ order, flags, dryRun, logs: formatLogs().slice(-5) }));
				const logs = formatLogs();
				assert.equal(logs.filter((line) => line.startsWith('Available Video Qualities:')).length, 1);
				const notices = mediaLogs.filter(([line]) => String(line).startsWith('[Notice] Selected '));
				assert.equal(notices.length, 1);
				assert(notices[0][0].includes(summary), notices[0][0]);
				assert.equal(notices[0].licenseCount + notices[0].downloadCount, 0);
				assert.equal(logs.filter((line) => line.includes('Ignoring timing for this DASH selection only')).length, !flags.q && ['0/2', '1/2'].includes(summary) ? 1 : 0);
				assert.equal(logs.filter((line) => line.includes('Keeping the audio.')).length, warnings.length);
				for (const name of warnings) assert(logs.some((line) => line.startsWith(name + ' (') && line.includes('Keeping the audio.')));
				if (settings.lateMismatch) assert(logs.includes('[Notice] Updated timing for eng. 1/2 dubs within tolerance.'));
				const table = logs.find((line) => line.startsWith('Available Video Qualities:'));
				const row = table.split('\n').find((line) => line.endsWith('<-- Selected'));
				assert(row.includes('(' + rate + ' kb/s)'), row);
				if (flags.q) assert(row.includes('[' + flags.q + ']'));
				assert.equal(flagsForEpisode.bypasssync, undefined);
				assert.deepEqual(selectedAudio(), order);
				assert.equal(activeTokens.size, 0);
				if (dryRun) {
					noOutput();
					assert.equal(logs.filter((line) => line === '[Dry-Run] Download Skipped').length, 1 + order.length + 3);
					continue;
				}
				assert.equal(downloads.length, 1 + order.length);
				const ids = order.map((code) => ({ eng: 'EN', jpn: 'JA', fra: 'FR' })[code]);
				assert.deepEqual(
					licenseCalls.map(({ headers }) => headers['x-cr-content-id']),
					[winner, ...ids]
				);
				assert.equal(new Set(licenseCalls.map(({ headers }) => headers['x-cr-video-token'])).size, downloads.length);
				assert.equal(decrypterCalls.filter(({ binary }) => binary === 'shaka-packager').length, downloads.length);
				const base = 'https://cdn.example.test/' + winner + '/' + (winner === 'JA' ? '1' : 'current') + '/';
				const video = downloads[0].m3u8json.segments;
				assert.deepEqual(
					Array.from(video, (part) => [part.map.uri, part.uri]),
					Array.from({ length: videoParts }, (_, i) => [base + 'init.mp4', base + 'seg-' + (i + 1) + '.m4s'])
				);
				for (const [i, id] of ids.entries()) {
					const audio = downloads[i + 1].m3u8json.segments;
					const prefix = 'https://cdn.example.test/' + id + '/current/high-';
					const parts = id === 'JA' && settings.durationDrift !== false ? 3 : 2;
					assert.deepEqual(
						Array.from(audio, (part) => [part.map.uri, part.uri]),
						Array.from({ length: parts }, (_, i) => [prefix + 'init.mp4', prefix + (i + 1) + '.m4s'])
					);
				}
				assert.deepEqual(subtitleRequests().sort(), [japaneseSubtitle, englishSigns, englishCaptions].sort());
				assert.equal(muxCalls.length, 1);
				assert.deepEqual(
					Array.from(
						muxCalls[0].data.filter((item) => item.type === 'Audio'),
						(item) => item.sourceGuid
					),
					ids
				);
				assert.deepEqual(
					Array.from(
						muxCalls[0].data.filter((item) => item.type === 'Video'),
						(item) => item.sourceGuid
					),
					[winner]
				);
				assert.equal(archiveWrites.length, 1);
				assert.deepEqual(
					pipelineEvents.slice(-2).map(({ kind }) => kind),
					['mux', 'archive']
				);
			}
		}
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, manifestOverride: fourRows });
			assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), allDubs: true }, { ...options, allDubs: true, q: 5, dryRun }), false);
			assert(formatLogs().includes('Requested quality 5 is not available'));
			noOutput();
			assert.equal(activeTokens.size, 0);
		}
		// Five 720p rows and a higher-ranked 1080p row. The requested fifth row is Japanese Legacy.
		const changedVideo = (fault, { body, source, family, acquisition, signal }) => {
			const mbps = (source === 'JA' ? { current: 1, 0: 2, 1: 8 } : { 0: 3, current: 5, 1: 12 })[family];
			const width = mbps === 12 ? 1920 : fault === 'alone' && mbps < 8 ? 640 : 1280;
			const height = width === 1920 ? 1080 : width === 640 ? 360 : 720;
			let result = body
				.replace(/bandwidth="[0-9]+"/, 'bandwidth="' + mbps + '000000"')
				.replace('width="1920" height="1080"', 'width="' + width + '" height="' + height + '"');
			const suffix = acquisition <= 2 ? 'discovery' : 'execution';
			result = result.replace(/(media="seg-\$Number\$\.m4s|initialization="init\.mp4)"/g, '$1?phase=' + suffix + '"');
			if (acquisition <= 2) return result;
			if (mbps === 8) {
				if (fault === 'timeout') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('synthetic manifest timeout')), { once: true }));
				if (fault === 'missing-legacy') return { ok: false, res: new Response('', { status: 404 }) };
				if (fault === 'malformed') return '<MPD><Period>';
				if (fault === 'dynamic') return result.replace('type="static"', 'type="dynamic"');
				if (fault === 'server') return result.replace('<BaseURL>', '<BaseURL serviceLocation="unselected">');
				if (fault === 'height') return result.replace('height="720"', 'height="1080"');
				if (fault === 'drift') return result.replace('PT4S', 'PT6S');
				if (fault === 'protection') return result.replace('PT4S', 'PT6S').replace(/<cenc:pssh>.*?<\/cenc:pssh>/, '');
				if (fault === 'healthy') return result;
				return result.replace('id="video"', 'id="other"');
			}
			if (mbps === 5 && fault === 'twice') return result.replace('id="video"', 'id="second-loss"');
			return result;
		};
		for (const dryRun of [true, false]) {
			for (const fault of [
				'healthy',
				'vanish',
				'height',
				'drift',
				'missing-legacy',
				'twice',
				'alone',
				'timeout',
				'malformed',
				'dynamic',
				'server',
				'protection',
				'cleanup'
			]) {
				const replaces = ['vanish', 'height', 'drift', 'missing-legacy'].includes(fault);
				const success = replaces || fault === 'healthy';
				const manifestOverride = (item) => changedVideo(fault, item);
				const many = { ...selectedEpisode(dubs), allDubs: false };
				resetGlobal({ ...fixture, durationDrift: false, manifestOverride, stallSelectedManifest: fault === 'timeout', failClose: fault === 'cleanup' });
				const result = await service.downloadEpisode(many, { ...options, dryRun, q: 5 });
				fastTimers = false;
				const logs = formatLogs();
				assert.equal(result, success, JSON.stringify({ fault, dryRun, logs: logs.slice(-7) }));
				assert.equal(tokenCounter, success ? (replaces ? 6 : 5) : fault === 'twice' ? 4 : 3, fault);
				assert.equal(logs.filter((line) => line.includes('<-- Re-selected')).length, Number(replaces));
				assert.equal(activeTokens.size, 0);
				if (fault === 'cleanup') assert(mediaRequests.some(({ method, target }) => method === 'DELETE' && target.endsWith('/JA/token-JA-3')));
				if (replaces) {
					assert(logs.some((line) => /\[5\] 1280x720 .*<-- Discarded/.test(line)));
					assert(logs.some((line) => /\[4\] 1280x720 .*V:eng.*<-- Re-selected/.test(line)));
				}
				if (!success) {
					noOutput();
					if (['twice', 'alone'].includes(fault)) assert(logs.some((line) => line.includes('Quality 5 (720p) was lost')));
					continue;
				}
				const prefix = 'https://cdn.example.test/' + (replaces ? 'EN/current/' : 'JA/1/');
				if (dryRun) {
					noOutput();
					assert(mediaLogs.some(([line, url]) => line === 'Video first media segment URL:' && url === prefix + 'seg-1.m4s?phase=execution'));
				} else {
					assert.equal(downloads.length, 3);
					assert.equal(downloads[0].m3u8json.segments[0].map.uri, prefix + 'init.mp4?phase=execution');
					assert.deepEqual(
						Array.from(downloads[0].m3u8json.segments, (p) => p.uri),
						[1, 2].map((i) => prefix + 'seg-' + i + '.m4s?phase=execution')
					);
					assert.deepEqual(subtitleRequests(), [japaneseSubtitle, englishSigns, englishCaptions]);
					assert.equal(archiveWrites.length, 1);
				}
			}
			for (const flags of [{ allDubs: true }, { bypasssync: true }, { allDubs: true, qall: true, qallLanguages: ['eng'] }]) {
				resetGlobal({ ...fixture, durationDrift: false, manifestOverride: (item) => changedVideo('vanish', item) });
				assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), allDubs: !!flags.allDubs }, { ...options, ...flags, dryRun, q: 5 }), true);
				assert(formatLogs().some((line) => /\[4\].*V:eng.*<-- Re-selected/.test(line)));
				assert.equal(downloads.length, dryRun ? 0 : 3);
			}
			resetGlobal({ ...fixture, durationDrift: false, manifestOverride: (item) => changedVideo('drift', item) });
			assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), allDubs: true }, { ...options, allDubs: true, dryRun, q: 5 }), true);
			assert(!formatLogs().some((line) => line.includes('<-- Re-selected')));
			assert(formatLogs().some((line) => line.includes('0/2 dubs within tolerance')));
			assert.equal(downloads.length, dryRun ? 0 : 3);
		}
		// The output set has to match each version, locale and completed file.
		for (const fault of ['missing', 'duplicated', 'wrong-guid', 'wrong-locale', 'empty', 'missing-video', 'duplicate-path']) {
			resetGlobal(fixture);
			const original = service.downloadMediaList;
			const stat = mediaDeps.fs.statSync;
			service.downloadMediaList = async function (...args) {
				const result = await original.apply(this, args);
				if (fault === 'missing-video' && args[2]?.kind === 'video') result.data = result.data.filter((item) => item.type !== 'Video');
				if (args[2]?.kind === 'audio') {
					const ja = result.data.find((item) => item.type === 'Audio' && item.sourceGuid === 'JA');
					const en = result.data.find((item) => item.type === 'Audio' && item.sourceGuid === 'EN');
					if (fault === 'missing') result.data = result.data.filter((item) => item !== ja);
					if (fault === 'duplicated') result.data.push({ ...ja, path: ja.path + '.duplicate' });
					if (fault === 'wrong-guid') ja.sourceGuid = 'FR';
					if (fault === 'wrong-locale') ja.muxLang = en.muxLang;
					if (fault === 'duplicate-path') ja.path = en.path;
					if (fault === 'empty') mediaDeps.fs.statSync = (file) => (file === ja.path ? { isFile: () => true, size: 0 } : stat(file));
				}
				return result;
			};
			try {
				assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), allDubs: true }, { ...options, allDubs: true }), false, fault);
				if (fault === 'missing') assert(formatLogs().includes('Missing selected audio: Japanese (jpn).'));
				assert.equal(muxCalls.length + archiveWrites.length + activeTokens.size, 0);
			} finally {
				delete service.downloadMediaList;
				mediaDeps.fs.statSync = stat;
			}
		}
		for (const { dryRun, q } of [
			{ dryRun: true, q: 0 },
			{ dryRun: false, q: 0 },
			{ dryRun: true, q: 1 }
		]) {
			resetGlobal(fixture);
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, q, dryRun }), false);
			assert(
				mediaLogs.some(
					([line]) =>
						line ===
						'No video matches all 2 requested dubs. Best match: jpn, 1/2 within tolerance.\nEnglish (eng) differs from this video by 2.00 s.\nRemove eng from --dubLang and retry, or rerun with --bypasssync to keep all dubs despite the sync risk.'
				)
			);
			assert.equal(activeTokens.size, 0);
			assert.deepEqual(selectedAudio(), []);
			assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + subtitleRequests().length + muxCalls.length + archiveWrites.length, 0);
			assert.equal(mediaRequests.filter(({ target }) => target.includes('/video/play?queue=0')).length, 2, 'stop after discovery and cleanup');
		}
		for (const dryRun of [true, false]) {
			for (const order of [withFrench, ['eng', 'fra', 'jpn']]) {
				resetGlobal(fixture);
				assert.equal(await service.downloadEpisode(selectedEpisode(order), { ...options, dubLang: order, dryRun }), false);
				assert(
					mediaLogs.some(
						([line]) =>
							line ===
							'No video matches all 3 requested dubs. Best match: fra, 2/3 within tolerance.\nJapanese (jpn) differs from this video by 2.00 s.\nRemove jpn from --dubLang and retry, or rerun with --bypasssync to keep all dubs despite the sync risk.'
					)
				);
				assert.equal(activeTokens.size, 0);
				assert.deepEqual(selectedAudio(), []);
				assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + subtitleRequests().length + muxCalls.length + archiveWrites.length, 0);
			}
			resetGlobal({ ...fixture, allUnknown: true });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, dryRun }), false);
			const diagnostic = mediaLogs.find(([line]) => String(line).includes('0/2 within tolerance'))?.[0];
			assert.match(diagnostic, /Japanese \(jpn\) timing is unknown\./);
			assert.match(diagnostic, /English \(eng\) timing is unknown\./);
			assert.match(diagnostic, /--bypasssync/);
			assert.doesNotMatch(diagnostic, /Remove|drift/);
			assert.equal(
				activeTokens.size + licenseCalls.length + downloads.length + decrypterCalls.length + subtitleRequests().length + muxCalls.length + archiveWrites.length,
				0
			);
		}
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, japaneseAudio: 'trace-conflict' });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, dryRun, bypasssync: true }), true);
			assert.deepEqual(selectedAudio(), dubs);
			assert(mediaLogs.some(([line]) => String(line).includes('Forced video timing differs')));
			assert.equal(activeTokens.size, 0);
			if (dryRun) {
				assert.equal(licenseCalls.length + downloads.length + subtitleRequests().length + muxCalls.length + archiveWrites.length, 0);
			} else {
				assert.equal(downloads.length, 3, 'the override uses one video and both requested dubs');
				assert.match(downloads[0].m3u8json.segments[0].uri, /\/JA\/1\//);
				assert.match(downloads[1].m3u8json.segments[0].uri, /\/dash\/audio\/main\/jajp\/low-1\.m4s/);
				assert(!licenseCalls.some(({ pssh }) => pssh === frenchAudioPssh));
				assert.deepEqual(subtitleRequests(), [japaneseSubtitle, englishSigns, englishCaptions]);
				assert.equal(muxCalls.length, 1);
				const muxAudio = Array.from(muxCalls[0].data).filter((track) => track.type === 'Audio');
				assert.deepEqual(
					muxAudio.map((track) => track.muxLang.code),
					dubs
				);
				assert.equal(new Set(muxAudio.map((track) => track.path)).size, dubs.length);
				assert.equal(archiveWrites.length, 1);
			}
		}
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, durationDrift: 'legacy' });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, dryRun }), true);
			assert.deepEqual(selectedAudio(), dubs);
			assert(mediaLogs.some(([line]) => String(line).includes('Selected video: 1920x1080 (9000 kb/s) [Current M] [V:jpn]')));
			assert.equal(activeTokens.size, 0);
			assert.equal(downloads.length, dryRun ? 0 : 3);
			assert.equal(muxCalls.length, dryRun ? 0 : 1);
			assert.equal(archiveWrites.length, dryRun ? 0 : 1);
		}
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, durationDrift: false, hlsAudioOnReacquire: true });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, dryRun }), false);
			assert(mediaLogs.some(([line]) => /HLS audio timing cannot be verified.*Remove eng from --dubLang.*--bypasssync/.test(String(line))));
			assert.equal(activeTokens.size, 0);
			assert.equal(muxCalls.length + archiveWrites.length, 0);
			assert(!mediaRequests.some(({ target }) => target.includes('chunk.m3u8')));
		}
		const perDubOptions = { ...options, keepAllVideos: true };
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, japaneseAudio: 'trace-conflict' });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...perDubOptions, dryRun }), true);
			assert.deepEqual(selectedAudio(), dubs);
			assert(mediaLogs.some(([line]) => String(line).includes('[Legacy M] [V:jpn] <-- Selected')));
			assert.equal(activeTokens.size, 0);
			if (dryRun) {
				assert(mediaLogs.some(([line, url]) => line === 'Audio initialization URL:' && String(url).includes('/JA/current/dash/audio/main/jajp/low-init.mp4')));
				assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + muxCalls.length + archiveWrites.length, 0);
				assert.deepEqual(subtitleRequests(), []);
				for (const [kind, expectedUrl] of [
					['Subtitle', japaneseSubtitle],
					['Signs', englishSigns],
					['Caption', englishCaptions]
				]) {
					assert(mediaLogs.some(([line, url]) => line === kind + ' URL (en):' && url === expectedUrl));
				}
			} else {
				const paths = downloads.map((track) => new URL(track.m3u8json.segments[0].uri).pathname);
				assert.equal(paths.length, 4);
				assert.match(paths[0], /^\/JA\/[01]\//);
				assert.equal(paths[1], '/JA/current/dash/audio/main/jajp/low-1.m4s');
				assert.equal(paths[2], '/EN/current/seg-1.m4s');
				assert.equal(paths[3], '/EN/current/high-1.m4s');
				assert(licenseCalls.some(({ pssh, headers }) => pssh === japaneseAudioPssh && headers['x-cr-content-id'] === 'JA'));
				assert(!licenseCalls.some(({ pssh }) => pssh === frenchAudioPssh));
				assert.equal(decrypterCalls.filter(({ binary }) => binary === 'shaka-packager').length, 4);
				assert(decrypterCalls.some(({ command, role }) => role === 'audio' && command.includes(japaneseAudioKey)));
				assert.deepEqual(
					Array.from(muxCalls[0].data)
						.filter((track) => track.type === 'Audio')
						.map((track) => track.muxLang.code),
					dubs
				);
				assert.deepEqual(subtitleRequests(), [japaneseSubtitle, englishSigns, englishCaptions]);
				assert.deepEqual(
					Array.from(muxCalls[0].data)
						.filter((track) => track.type === 'Subtitle')
						.map(({ cc, signs }) => [cc, signs]),
					[
						[false, false],
						[false, true],
						[true, false]
					]
				);
				assert.equal(archiveWrites.length, 1);
			}
		}
		resetGlobal(fixture);
		assert.equal(await service.downloadEpisode(selectedEpisode(withFrench), { ...perDubOptions, dubLang: withFrench, dryRun: true }), true);
		assert.deepEqual(selectedAudio(), withFrench);
		resetGlobal(fixture);
		const versionless = { ...mediaData, data: [{ ...mediaData.data[0], mediaId: 'JA', lang: undefined, versions: null }] };
		assert.equal(await service.downloadEpisode(versionless, { ...options, dubLang: ['jpn'], dubLangExplicit: true, dryRun: true }), true);
		assert.deepEqual(selectedAudio(), ['jpn']);
		resetGlobal({ ...fixture, japaneseAudio: 'grouped' });
		assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...perDubOptions, dryRun: true }), true);
		assert.deepEqual(selectedAudio(), dubs);
		assert(!mediaLogs.some(([, url]) => typeof url === 'string' && url.includes('/french-init.mp4')));
		resetGlobal({ ...fixture, japaneseAudio: 'french-only' });
		assert.equal(await service.downloadEpisode(selectedEpisode(dubs), perDubOptions), false);
		assert(mediaLogs.some(([line]) => /no Japanese audio rendition/.test(String(line))));
		assert.equal(activeTokens.size, 0);
		assert.equal(licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
		for (const dryRun of [true, false]) {
			resetGlobal({ ...fixture, japaneseAudio: 'missing-protection' });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...perDubOptions, dryRun, bypasssync: true }), false);
			assert(mediaLogs.some(([line]) => /No compatible PSSH.*audio/.test(String(line))));
			assert.equal(activeTokens.size, 0);
			assert.deepEqual(selectedAudio(), []);
			assert.equal(licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
		}
		const cdmModule = mediaDeps['./modules/cdm'];
		const previousCdm = { cdm: cdmModule.cdm, canDecrypt: cdmModule.canDecrypt };
		try {
			Object.assign(cdmModule, { cdm: undefined, canDecrypt: false });
			resetGlobal(fixture);
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...perDubOptions, dryRun: true }), true, 'valid protection can be previewed without a local CDM');
			resetGlobal(fixture);
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), perDubOptions), false, 'normal transfer requires a local CDM');
			assert(mediaLogs.some(([line]) => /No valid Widevine or PlayReady CDM detected/.test(String(line))));
			assert.equal(activeTokens.size, 0);
			assert.equal(licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
			resetGlobal({ ...fixture, japaneseAudio: 'missing-protection' });
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...perDubOptions, dryRun: true }), false);
			assert(mediaLogs.some(([line]) => /No compatible PSSH.*audio/.test(String(line))));
			assert.equal(licenseCalls.length + downloads.length, 0);
		} finally {
			Object.assign(cdmModule, previousCdm);
		}
		for (const dryRun of [true, false]) {
			resetGlobal({ videoMissingInit: true, legacyMissing: true });
			assert.equal(await service.downloadEpisode(selectedEpisode(['jpn']), { ...perDubOptions, dubLang: ['jpn'], noaudio: true, dryRun }), false);
			assert(mediaLogs.some(([line]) => /No compatible PSSH.*video/.test(String(line))));
			assert.equal(activeTokens.size, 0);
			assert.equal(licenseCalls.length + downloads.length + archiveWrites.length, 0);
		}

		resetGlobal();
		const unlabelledManifest = mediaMpd('JA', 'current').replace(' lang="ja-JP"', '');
		for (const [playbackLanguage, count] of [
			[languageItems[1], 2],
			[undetermined, 0]
		]) {
			const parsed = await realTransform.parse(unlabelledManifest, playbackLanguage, undefined, { requestedAudio: languageItems[1] });
			assert.equal(parsed['cdn.example.test'].audio.length, count);
		}

		const extraSubtitle = 'https://subtitle.example.test/french-source/en';
		for (const dryRun of [true, false]) {
			resetGlobal({
				japaneseAudio: 'trace-conflict',
				strictLicense: true,
				subtitleFixture: {
					byDub: {
						...byDub,
						FR: { subtitles: { en: enSubtitle(extraSubtitle) } }
					}
				}
			});
			assert.equal(await service.downloadEpisode(selectedEpisode(dubs), { ...options, qall: true, qallLanguages: ['fra'], dryRun }), true);
			assert.deepEqual(selectedAudio(), dubs);
			assert(mediaLogs.some(([line]) => String(line).includes('Selected video:') && String(line).includes('[V:fra]')));
			if (dryRun) {
				assert.equal(licenseCalls.length + downloads.length + decrypterCalls.length + subtitleRequests().length + muxCalls.length + archiveWrites.length, 0);
			} else {
				assert.match(downloads[0].m3u8json.segments[0].uri, /\/FR\//);
				assert.match(downloads[1].m3u8json.segments[0].uri, /\/JA\/current\/dash\/audio\/main\/jajp\/low-1\.m4s/);
				assert.match(downloads[2].m3u8json.segments[0].uri, /\/EN\/current\/high-1\.m4s/);
				assert.deepEqual(subtitleRequests(), [japaneseSubtitle, englishSigns, englishCaptions]);
				assert.deepEqual(
					Array.from(muxCalls[0].data, (track) => track.type),
					['Video', 'Audio', 'Subtitle', 'Audio', 'Subtitle', 'Subtitle']
				);
				assert.equal(archiveWrites.length, 1);
			}
		}

		// Changing the video owner must leave the requested dubs' subtitle sources,
		// roles and file policy intact. Drive the real mux handoff in the normal run.
		const runSubtitleControls = async () => {
			const loader = mediaDeps['./modules/module.cfg-loader'];
			const converter = mediaDeps['./modules/module.vtt2ass'];
			const webAuth = mediaDeps['./modules/module.crunchy-phone-auth'];
			const saved = {
				mux: service.muxStreams,
				get: service.req.getData,
				sessions: loader.loadCRSessions,
				filename: langData.subsFile,
				convert: converter.default,
				mergeResult: fakeMergeResult,
				fonts: fixtureFontData.assFonts,
				getFonts: service.getFonts
			};
			const full = ['Subtitle', japaneseSubtitle, '01.eng.English'];
			const signs = ['Signs', englishSigns, '01.eng.English.signs'];
			const cc = ['Caption', englishCaptions, '02.eng.English'];
			const roles = [full, signs, cc];
			const profile = webAuth.webAuthProfile('chrome', 'darwin');
			const fallbackAgent = webAuth.webAuthProfile('firefox').userAgent;
			const webvtt = 'WEBVTT\n\nSTYLE\n::cue(.Subtitle) {font-size: 42px;color: white;}\n\n00:00:00.000 --> 00:00:01.000\n<c.Subtitle>Fixture text</c>\n';
			const ass = [
				'[Script Info]',
				'; www.closedcaptionconverter.com',
				'PlayResX: 640',
				'PlayResY: 360',
				'PlayDepth: 0',
				'WrapStyle: 0',
				'Original Script: Original',
				'[Events]',
				'Dialogue: 0,0:00:01.00,0:00:25.00,Default,,0,0,0,,Keep',
				'Dialogue: 0,0:00:26.00,0:00:27.00,Default,,0,0,0,,Past end'
			].join('\n');
			const fixes = { layoutResFix: true, scaledBorderAndShadowFix: true, scaledBorderAndShadow: 'no', originalScriptFix: true, subtitleTimestampFix: true, srtAssFix: true };
			const common = { ...options, qall: true, qallLanguages: ['fra'], ccTag: 'SDH', defaultSub: languageItems[1], skipMuxOnSubFail: true };
			// The 207-byte base fits the normal allowance, but the custom caption would need 269 bytes.
			const longCaption = {
				fileName: '${showTitle} - ${episode} - ${title}',
				override: [`title='${'x'.repeat(196)}'`],
				ccTag: 'English Closed Captions - Hearing Impaired'
			};
			const cases = [
				{ flags: { qall: false }, winner: 'JA' },
				{ flags: { syncTiming: true }, savedProfile: true },
				{ flags: { dlsubs: ['all', 'none'], allDubs: true, qallLanguages: undefined, nocleanup: true } },
				{ flags: { ...longCaption, dlsubs: ['all', 'none'] }, shortened: 'Test - 1' },
				{ flags: { ...longCaption, dlsubs: ['none', 'all'] }, shortened: 'Test - 1' },
				{ flags: { ...longCaption, dlsubs: ['none'] }, expected: [] },
				{ flags: { CC: false }, expected: [full, signs] },
				{ flags: { CC: false, skipSubMux: true }, expected: [full, signs] },
				{ flags: { dlsubs: ['none', 'en'], CC: true }, expected: [], notice: 'Subtitles downloading skipped! (--dlsubs none)' },
				{ flags: { dlsubs: ['none'] }, expected: [] },
				{ flags: { dlsubs: ['fr'] }, expected: [] },
				{ flags: { dlsubs: ['all'], nosubs: true, dlsubsExplicit: true }, expected: [], notice: 'Subtitles will not be downloaded or muxed (--nosubs)' },
				{ flags: { nosubs: true, dlsubsExplicit: false }, expected: [], notice: 'Subtitles downloading skipped! (--nosubs)' },
				{ flags: { skipmux: true, nocleanup: true } },
				{ flags: { noASSConv: false, fontName: 'Noto Sans', fontSize: 27, ...fixes }, conversion: 27 },
				{ flags: { noASSConv: false, fontName: 'Noto Sans', fontSize: 27, originalFontSize: true, skipSubMux: true }, conversion: 42 },
				{ flags: { ...fixes }, sourceAss: true },
				{ flags: { ...fixes, noSubFix: true }, sourceAss: true },
				...['layoutResFix', 'scaledBorderAndShadowFix', 'originalScriptFix', 'subtitleTimestampFix', 'srtAssFix'].map((flag) => ({
					flags: { ...fixes, [flag]: false },
					sourceAss: true
				})),
				{ flags: {}, unavailable: true, expected: [signs, cc] },
				{ flags: {}, muxFailure: true },
				...[full, cc].flatMap((failed) => [true, false].map((skipMuxOnSubFail) => ({ flags: { skipMuxOnSubFail, allDubs: true }, failed })))
			];
			try {
				langData.subsFile = reportLangData.subsFile;
				converter.default = compile('modules/module.vtt2ass.ts', {
					'./log': { console: mediaLogger },
					'./module.colors.json': require('../modules/module.colors.json')
				}).default;
				service.muxStreams = async (items, flags) => {
					await saved.mux(items, flags);
					return Crunchy.prototype.muxStreams.call(service, items, flags);
				};
				for (const { flags, winner = 'FR', expected = roles, notice, shortened, savedProfile, conversion, sourceAss, failed, unavailable, muxFailure } of cases) {
					const selected = { ...common, ...flags };
					const sources = { ...byDub, FR: { subtitles: { en: enSubtitle(extraSubtitle) } } };
					if (unavailable) sources.JA = {};
					if (sourceAss) sources.JA = { subtitles: { en: { ...enSubtitle(japaneseSubtitle), format: 'ass' } } };
					loader.loadCRSessions = () => ({ sessions: savedProfile ? { web: { auth_type: 'web', web_auth_profile: profile } } : {} });
					for (const dryRun of [true, false]) {
						const label = JSON.stringify({ flags, dryRun, failed, unavailable, muxFailure });
						resetGlobal({ japaneseAudio: 'trace-conflict', strictLicense: true, subtitleFixture: { byDub: sources } });
						const headers = [],
							fontRequests = [];
						observedMerger = undefined;
						muxTimingCount = muxCleanupCount = 0;
						fakeMergeResult = !muxFailure;
						fixtureFontData.assFonts = (body) => (body.includes('Noto Sans') ? ['Noto Sans'] : []);
						service.getFonts = async (preview, fonts) => fontRequests.push([preview, ...fonts]);
						service.req.getData = async (url, args) => {
							const response = await saved.get.call(service.req, url, args);
							if (!url.startsWith('https://subtitle.example.test/')) return response;
							headers.push({ ...args.headers });
							if (url === failed?.[1]) return { ok: false };
							return { ok: true, res: new Response(sourceAss && url === japaneseSubtitle ? ass : webvtt) };
						};
						const input = { ...selectedEpisode(dubs), allDubs: !!flags.allDubs };
						input.data[0].durationMs = 20000;
						const callOptions = { ...selected, dryRun };
						const result = await service.downloadEpisode(input, callOptions);
						assert.equal(result, dryRun || !muxFailure, label);
						assert.deepEqual(callOptions, { ...selected, dryRun }, label);
						assert(
							formatLogs().some((line) => line.includes('Selected video:') && line.includes(winner === 'FR' ? '[V:fra]' : '[V:jpn]')),
							label
						);
						assert.equal(activeTokens.size, 0, label);
						assert.deepEqual(selectedAudio(), dubs, label);
						if (notice) assert.equal(formatLogs().filter((line) => line === notice).length, dryRun ? 0 : 1, label);
						assert.deepEqual(
							formatLogs().filter((line) => line.includes('Filename too long')),
							shortened ? [`${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "${shortened}".`] : [],
							label
						);
						if (shortened && !dryRun) assert.equal(path.basename(muxCalls[0].options.output), shortened, label);
						assert.deepEqual(
							formatLogs().filter((line) => /^Downloading (subtitle|caption|signs) \(/.test(line)),
							expected.map(([kind]) => 'Downloading ' + kind.toLowerCase() + ' (en)...'),
							label
						);
						if (dryRun) {
							noOutput();
							assert.equal(fileWrites.size + fileDeletes.length, 0, label);
							assert.deepEqual(
								mediaLogs.filter(([line]) => /^(Subtitle|Caption|Signs) URL /.test(String(line))).map(([kind, url]) => [kind, url]),
								expected.map(([kind, url]) => [kind + ' URL (en):', url]),
								label
							);
							assert.deepEqual(fontRequests, conversion && !flags.skipSubMux ? [[true, 'Noto Sans']] : [], label);
							continue;
						}
						assert.equal(downloads.length, 3, label);
						assert.deepEqual(
							licenseCalls.map(({ headers }) => headers['x-cr-content-id']),
							[winner, 'JA', 'EN'],
							label
						);
						assert.equal(fileDeletes.filter((file) => file.endsWith('.enc.m4s')).length, flags.nocleanup ? 0 : 3, label);
						assert.deepEqual(
							subtitleRequests(),
							expected.map(([, url]) => url),
							label
						);
						assert.deepEqual(
							headers,
							expected.map(() => ({ 'User-Agent': savedProfile ? profile.userAgent : fallbackAgent })),
							label
						);
						const kept = expected.filter((role) => role !== failed);
						const files = [...fileWrites.keys()].filter((name) => /\.(?:ass|vtt)$/.test(name));
						assert.equal(files.length, kept.length, label);
						for (const [index, role] of kept.entries()) {
							const body = fileWrites.get(files[index]);
							const directAss = sourceAss && role === full;
							const suffix = role[2] + (role === cc ? '.' + selected.ccTag : '') + (conversion || directAss ? '.ass' : '.vtt');
							if (shortened) assert.equal(path.basename(files[index]), shortened + '.' + suffix, label);
							assert(files[index].endsWith('.' + suffix), files[index] + ' ' + label);
							assert(
								formatLogs().some((line) => line.startsWith('Subtitle downloaded: ') && line.endsWith('.' + suffix)),
								label
							);
							if (conversion) {
								assert(body.includes('Style: Subtitle,Noto Sans,' + conversion + ','), body);
								assert(body.includes('Fixture text'), label);
							} else if (directAss && !flags.noSubFix) {
								assert.equal(body.includes('LayoutResX: 640\nLayoutResY: 360'), flags.layoutResFix, label);
								assert.equal(body.includes('Original Script: Crunchyroll'), flags.originalScriptFix, label);
								assert.equal(body.includes('ScaledBorderAndShadow: no'), flags.scaledBorderAndShadowFix, label);
								assert.match(body, flags.subtitleTimestampFix ? /0:00:01.00,0:00:20.00,.*Keep/ : /0:00:01.00,0:00:25.00,.*Keep/);
								assert.equal(body.includes('Past end'), !flags.subtitleTimestampFix, label);
								assert.equal(body.includes('PlayDepth: 0'), !flags.srtAssFix, label);
								assert.doesNotMatch(body, /closedcaptionconverter/);
							} else assert.equal(body, directAss ? ass : webvtt, label);
						}
						assert.equal(archiveWrites.length, muxFailure ? 0 : 1, label);
						assert.equal(muxCalls.length, flags.skipmux ? 0 : 1, label);
						const skipForSubs = !!((failed || unavailable) && selected.skipMuxOnSubFail);
						const madeMerger = !flags.skipmux && !skipForSubs;
						assert.equal(!!observedMerger, madeMerger, label);
						assert.equal(muxCleanupCount, Number(madeMerger && !muxFailure && !flags.nocleanup), label);
						assert.equal(muxTimingCount, Number(!!flags.syncTiming && madeMerger), label);
						assert.deepEqual(fontRequests, conversion && !flags.skipSubMux ? [[false, 'Noto Sans', 'Noto Sans', 'Noto Sans']] : [], label);
						if (flags.skipmux) continue;
						assert.equal(!!muxCalls[0].options.subdlfailed, !!(failed || unavailable), label);
						assert.equal(
							formatLogs().some((line) => line.includes('Skip muxing since some subtitles failed')),
							skipForSubs,
							label
						);
						if (!madeMerger) {
							// Reuse the exact options object after an early or late failure.
							resetGlobal({ japaneseAudio: 'trace-conflict', strictLicense: true, subtitleFixture: { byDub } });
							service.req.getData = saved.get;
							assert.equal(await service.downloadEpisode({ ...selectedEpisode(dubs), e: '2', allDubs: !!flags.allDubs }, callOptions), true, label);
							assert.deepEqual(subtitleRequests(), [japaneseSubtitle, englishSigns, englishCaptions], label);
							assert.equal(observedMerger.subtitles.length, 3, label);
							assert.equal(archiveWrites.length, 1, label);
							continue;
						}
						assert.equal(observedMerger.ccTag, selected.ccTag);
						assert.equal(observedMerger.defaults.sub, languageItems[1]);
						assert.equal(!!observedMerger.skipSubMux, !!flags.skipSubMux);
						assert.deepEqual(
							Array.from(observedMerger.subtitles, (sub) => [sub.file, sub.language.code, sub.signs, sub.closedCaption]),
							kept.map((role, i) => [files[i], 'eng', role === signs, role === cc]),
							label
						);
					}
				}
			} finally {
				service.muxStreams = saved.mux;
				service.req.getData = saved.get;
				loader.loadCRSessions = saved.sessions;
				langData.subsFile = saved.filename;
				converter.default = saved.convert;
				fixtureFontData.assFonts = saved.fonts;
				if (saved.getFonts === Crunchy.prototype.getFonts) delete service.getFonts;
				else service.getFonts = saved.getFonts;
				fakeMergeResult = saved.mergeResult;
			}
		};
		await runSubtitleControls();
	} finally {
		service.cfg.bin = bin;
		languageItems.pop();
		languageItems.pop();
	}
}
resetGlobal({ mismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, q: 1 }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
assert.equal(selectedVideoRows().length, 1);
resetGlobal({ legacyMissing: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
resetGlobal({ mismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, bypasssync: true }), true);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/1/'));
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Forced video timing')).length, 1);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
resetGlobal({ mismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, noaudio: true }), true);
assert.equal(mediaLogs.filter(([message]) => message === 'Skipping audio download... (--noaudio)').length, 1, 'a genuine audio skip is reported once');
assert.equal(downloads.length, 1);
assert.equal(licenseCalls.length, 1);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/1/'));
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
const noaudioQualityList = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Audio Qualities:'));
if (noaudioQualityList) assert(!String(noaudioQualityList[0]).includes('<-- Selected'));
assert(!mediaLogs.some((entry) => String(entry[0]).includes('Audio Server:')));
assert(!mediaLogs.some((entry) => String(entry[0]).includes('Selected audio:')));
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, novids: true, qall: false }), true);
assert.equal(downloads.length, 1);
assert.equal(mediaLogs.filter(([message]) => message === 'Skipping video download... (--novids)').length, 1, 'a genuine video skip is reported once');
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, skipmux: true }), true);
assert(mediaLogs.some(([message]) => message === 'Skipping mux (--skipmux)'));
assert.equal(muxCalls.length, 0);
resetGlobal({ lateMismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(downloads.length, 1);
assert.equal(licenseCalls.length, 1);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
resetGlobal({ lateMismatch: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, bypasssync: true }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Forced video timing')).length, 1);
resetGlobal({ audioClear: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert.equal(licenseCalls.length, 1);
assert(downloads[1].output.endsWith('show-1080.English.audio.m4s'));
resetGlobal({ videoClear: true, audioClear: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
const clearVideoClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3'));
const clearVideoMedia = mediaRequests.findIndex((request) => request.method === 'MEDIA' && request.target.endsWith('.video.m4s'));
const clearAudioClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/EN/token-EN-4'));
const clearAudioMedia = mediaRequests.findIndex((request) => request.method === 'MEDIA' && request.target.endsWith('.audio.m4s'));
assert(clearVideoClose >= 0 && clearVideoClose < clearVideoMedia);
assert(clearAudioClose >= 0 && clearAudioClose < clearAudioMedia);
assert.equal(licenseCalls.length, 0);
resetGlobal({ videoClear: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), true);
assert.equal(licenseCalls.length, 1);
assert(downloads[0].output.endsWith('show-1080.English.video.m4s'));
assert(downloads[1].output.endsWith('.audio.enc.m4s'));
resetGlobal();
const originalDownloadMediaList = service.downloadMediaList;
service.downloadMediaList = async function (...args) {
	const result = await originalDownloadMediaList.apply(this, args);
	if (args[2]?.kind === 'audio') args[1].subdlfailed = true;
	return result;
};
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, skipMuxOnSubFail: true }), true);
assert.equal(muxCalls[0].options.subdlfailed, true);
delete service.downloadMediaList;
resetGlobal({ failLicense: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 0);
assert(mediaRequests.some((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3')));
assert.equal(archiveWrites.length, 0);
for (const [freshStructure, bypass] of [
	['dynamic', { noaudio: true }],
	['multi', { bypasssync: true }]
]) {
	resetGlobal({ freshStructure });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, ...bypass }), true);
	assert(downloads[0].m3u8json.segments[0].uri.includes('/EN/current/'));
	assert(!downloads.some((download) => download.m3u8json.segments.some((segment) => segment.uri.includes('/JA/1/'))));
}
for (const badHead of [403, 429]) {
	resetGlobal({ badHead });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
	assert.equal(selectedHeads.length, 1);
	assert.equal(tokenCounter, 3);
	assert.equal(licenseCalls.length, 0);
	assert.equal(downloads.length, 0);
	assert(mediaRequests.some((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3')));
	assert.equal(muxCalls.length, 0);
	assert.equal(archiveWrites.length, 0);
}
assert.equal(selectedReqInstances, 0, 'HEAD requests reuse the provider request client');
resetGlobal({ stallHead: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, q: 6 }), false);
assert.equal(selectedHeads.length, 1);
assert(selectedHeads[0].target.includes('/JA/1/selected.mp4?sig=head'));
assert.equal(selectedHeads[0].signal.aborted, true);
assert.equal(tokenCounter, 3);
assert.equal(licenseCalls.length, 0);
assert.equal(downloads.length, 0);
assert(mediaRequests.some((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3')));
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
fastTimers = false;
resetGlobal({ rateFresh: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 0);
assert.equal(archiveWrites.length, 0);
resetGlobal({ rateDiscovery: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 1);
assert.equal(
	mediaRequests.filter((request) => request.target.includes('/clean/cenc/dash/')).length,
	4,
	'initial discovery request and three retries stop at shared-budget exhaustion'
);
assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 1, 'the playback lease closes once after retry exhaustion');
assert(mediaLogs.some((entry) => String(entry[0]).includes('Video discovery stopped: manifest rate limited: retries exhausted')));
assert(!mediaLogs.some((entry) => String(entry[0]).startsWith('Available Video Qualities:')));
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
assert.equal(downloads.length, 0);
assert.equal(licenseCalls.length, 0);
assert(!mediaRequests.some((request) => request.method === 'MEDIA' || request.method === 'LICENSE'));
assert(!mediaRequests.some((request) => request.target.includes('/subs/')));
assert(!mediaLogs.some((entry) => ['Video first media segment URL:', 'Audio first media segment URL:'].includes(entry[0])));
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
resetGlobal();
mediaDeps['./modules/cdm'].cdm = 'playready';
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(downloads.length, 0);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
mediaDeps['./modules/cdm'].cdm = 'widevine';
resetGlobal({ vanish: true, failClose: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 0);
resetGlobal({ failClose: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions }), false);
assert.equal(downloads.length, 0);
assert.equal(archiveWrites.length, 0);
assert.equal(muxCalls.length, 0);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun: true }), true);
assert(mediaLogs.some(([message]) => message === '[Dry-Run] Download Skipped'));
assert.equal(downloads.length, 0);
assert.equal(licenseCalls.length, 0);
assert.equal(archiveWrites.length, 0);
assert.equal(muxCalls.length, 0);
assert(mediaLogs.some((entry) => entry[0] === 'Video first media segment URL:' && String(entry[1]).includes('/JA/1/')));
assert(mediaLogs.some((entry) => entry[0] === 'Audio first media segment URL:' && String(entry[1]).includes('/EN/current/high-')));
for (const [fixedPause, expectedWait] of [
	[undefined, 5600],
	[0, 0],
	[50, 400],
	[750, 6000]
]) {
	resetGlobal();
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, discoveryTimmer: fixedPause, dryRun: true }), true);
	assert.equal(fakeNow - before, expectedWait, 'real Crunchy consumer passes the fixed timer to discovery');
	assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 4);
}
resetGlobal();
service.debug = true;
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun: true }), true);
assert(mediaLogs.some((entry) => String(entry[0]).includes('Selected manifest request: https://')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('Selected manifest status: 200')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('parsed and matched representation')));
const selectionDebugStages = [
	'--qall start:',
	'--qall metadata: catalogue entry 1 (en-US): valid.',
	'--qall metadata: requested item 1: matched.',
	'--qall discovery starting:',
	'--qall discovery validation:',
	'--qall timing references:',
	'--qall ranking and timing:',
	'--qall discovery completed:',
	'--qall initial selection:',
	'--qall selection verification:',
	'--qall selection completed.'
];
for (const stage of selectionDebugStages) {
	assert(
		mediaLogs.some(([message]) => String(message).startsWith(stage)),
		`missing debug stage: ${stage}`
	);
}
service.debug = false;

const malformedCatalogue = {
	...mediaData,
	data: [
		{
			...mediaData.data[0],
			versions: [
				...versions,
				{ guid: 'private-fixture-id', media_guid: 'private-fixture-media', audio_locale: 'xx-ZZ', original: false },
				{ guid: '', media_guid: '', audio_locale: 'ja-JP', original: false },
				{ ...versions[1], media_guid: 'private-fixture-conflict' }
			]
		}
	]
};
let metadataFixtureRequests;
for (const debug of [false, true]) {
	resetGlobal();
	service.debug = debug;
	assert.equal(await service.downloadEpisode(malformedCatalogue, { ...mediaOptions, dryRun: true }), true);
	assert(mediaLogs.some(([message]) => String(message).includes('falling back to eng video — version metadata unavailable')));
	const trace = mediaLogs.map(([message]) => String(message)).filter((message) => message.startsWith('--qall '));
	if (debug) {
		assert(trace.some((message) => message.includes('sameEpisode=false, validSources=false')));
		assert(trace.some((message) => message.includes('catalogue entry 3 (xx-ZZ): unrecognized language')));
		assert(trace.some((message) => message.includes('catalogue entry 4 (ja-JP): missing version ID, missing media ID')));
		assert(trace.some((message) => message.includes('conflicting version metadata')));
		assert(trace.some((message) => message.includes('falling back: version metadata unavailable')));
		assert(!trace.some((message) => message.includes('private-fixture-')));
		assert.deepEqual(
			mediaRequests.map(({ method, target }) => ({ method, target })),
			metadataFixtureRequests,
			'diagnostics do not add or alter requests'
		);
	} else {
		assert.deepEqual(trace, [], 'metadata diagnostics are debug-only');
		metadataFixtureRequests = mediaRequests.map(({ method, target }) => ({ method, target }));
	}
	assert.equal(downloads.length, 0);
	assert.equal(licenseCalls.length, 0);
}
service.debug = false;

resetGlobal();
service.debug = true;
const selectedScopeCatalogue = {
	...mediaData,
	data: [{ ...mediaData.data[0], versions: [...versions, { guid: 'fixture-unknown', media_guid: 'fixture-unknown-media', audio_locale: 'xx-ZZ' }] }]
};
assert.equal(await service.downloadEpisode(selectedScopeCatalogue, { ...mediaOptions, qall: false, dryRun: true }), true);
for (const stage of selectionDebugStages.map((value) => value.replace('--qall', '--dubLang'))) {
	assert(
		mediaLogs.some(([message]) => String(message).startsWith(stage)),
		`missing selected-language debug stage: ${stage}`
	);
}
assert(mediaLogs.some(([message]) => String(message).includes('--dubLang scope: selected languages, 1 requested locale(s).')));
assert(mediaLogs.some(([message]) => String(message).includes('catalogue entry 3 (xx-ZZ): unrecognized language (outside selected-language scope)')));
assert(!mediaLogs.some(([message]) => String(message).startsWith('--qall ')));
assert.equal(downloads.length, 0);
resetGlobal();
const missingDebugDub = { ...mediaData, data: [{ ...mediaData.data[0], lang: languageItems[1], versions: [versions[0]] }] };
assert.equal(await service.downloadEpisode(missingDebugDub, { ...mediaOptions, qall: false, dubLang: ['jpn'], dryRun: true }), false);
assert(mediaLogs.some(([message]) => String(message).startsWith('--dubLang requested audio validation failed:')));
assert.equal(mediaRequests.length, 0);
service.debug = false;

{
	const filipino = compile('modules/module.langsData.ts', {}).findLang('tl-PH');
	languageItems.push(filipino);
	try {
		resetGlobal();
		service.debug = true;
		const catalogue = {
			...mediaData,
			data: [{ ...mediaData.data[0], versions: [...versions, { guid: 'JA2', media_guid: 'fixture-tgl', audio_locale: 'tl-PH' }] }]
		};
		assert.equal(await service.downloadEpisode(catalogue, { ...mediaOptions, dryRun: true }), true);
		assert(mediaLogs.some(([message]) => String(message).includes('--qall metadata: catalogue entry 3 (tl-PH): valid.')));
		assert(mediaLogs.some(([message]) => String(message).includes('sameEpisode=true, validSources=true')));
		assert(!mediaLogs.some(([message]) => String(message).includes('falling back to eng video — version metadata unavailable')));
		assert.equal(downloads.length, 0);
		assert.equal(licenseCalls.length, 0);
	} finally {
		service.debug = false;
		languageItems.pop();
	}
}

resetGlobal();
const variantVersions = [...versions, { guid: 'JA2', media_guid: 'media-ja2', audio_locale: 'ja-JP', original: true }];
const variantData = { ...mediaData, data: [{ ...mediaData.data[0], versions: variantVersions }] };
assert.equal(await service.downloadEpisode(variantData, { ...mediaOptions }), true);
assert.equal(licenseCalls[0].headers['x-cr-content-id'], 'JA2');
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA2/1/'));

{
	const budget = { used: false };
	resetGlobal();
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, queueRecovery: budget, dryRun: true }), true);
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, queueRecovery: budget, dryRun: true }), true);
	assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Full stream discovery scans')).length, 1);
}
// Filtered previews and downloads use the same video scope, without adding audio tracks.
{
	const registry = compile('modules/module.langsData.ts', {});
	languageItems.push(registry.findLang('de-DE'), registry.findLang('en-IN'));
	try {
		const filteredVersions = [
			...versions,
			{ guid: 'JA2', media_guid: 'fixture-de', audio_locale: 'de-DE' },
			{ guid: 'fixture-en-in', media_guid: 'fixture-en-in-media', audio_locale: 'en-IN' }
		];
		const base = { ...mediaData.data[0], versions: filteredVersions };
		const japanese = { ...base, mediaId: 'JA', lang: languageItems[1] };
		const subtitleFixture = {
			byDub: {
				EN: { subtitles: { signs: { language: 'en-US', format: 'vtt', url: 'https://subtitle.example.test/filtered-english' } } },
				JA: { subtitles: { signs: { language: 'ja-JP', format: 'vtt', url: 'https://subtitle.example.test/filtered-japanese' } } }
			}
		};
		for (const { items, codes, count, extra, winner } of [
			{ items: [japanese], codes: ['jpn'], count: 1, extra: ['jpn'], winner: 'JA' },
			{ items: [japanese], codes: ['jpn'], count: 2, extra: ['jpn', 'deu'], winner: 'JA2' },
			{ items: [japanese], codes: ['jpn'], count: 2, extra: ['deu'], winner: 'JA2' },
			{ items: [base, japanese], codes: ['eng', 'jpn'], count: 3, extra: ['deu'], winner: 'JA2' },
			{ items: [japanese, base], codes: ['jpn', 'eng'], count: 3, extra: ['deu'], winner: 'JA2' },
			{ items: [japanese], codes: ['jpn'], count: 1, extra: ['fra'], winner: 'JA' }
		]) {
			let previewRows;
			for (const dryRun of [true, false]) {
				resetGlobal({ videoClear: true, audioClear: true, subtitleFixture });
				service.debug = true;
				const options = { ...mediaOptions, dubLang: codes, qallLanguages: extra, skipsubs: false, nosubs: false, dlsubs: ['all'], noASSConv: true, dryRun };
				assert.equal(await service.downloadEpisode({ ...mediaData, data: items, requiredDubLang: codes }, options), true);
				assert(
					mediaLogs.some(([message]) =>
						String(message).includes(
							`--qall metadata: 4 catalogue entries, ${count} candidates, ${items.length} requested; eligible=true, sameEpisode=true, validSources=true.`
						)
					)
				);
				assert(mediaLogs.some(([message]) => String(message).includes('catalogue entry 4 (en-IN): valid (outside selected-language scope)')));
				assert(!mediaRequests.some(({ target }) => target.includes('fixture-en-in')));
				assert.equal(tokenCounter, count + 1 + items.length, 'each video source is discovered once before the selected video and audio passes');
				for (const stage of selectionDebugStages.filter((stage) => !stage.includes('catalogue entry'))) {
					assert(
						mediaLogs.some(([message]) => String(message).startsWith(stage)),
						`filtered discovery: missing stage ${stage}`
					);
				}
				assert(selectedVideoRows().some((row) => row.includes(winner === 'JA2' ? '[V:deu]' : '[V:jpn]')));
				assert.equal(mediaLogs.filter(([message]) => String(message).includes('skipping unavailable --qall language tags')).length, extra.includes('fra') ? 1 : 0);
				if (extra.includes('fra')) assert(mediaLogs.some(([message]) => message === '[Notice: skipping unavailable --qall language tags: fra]'));
				assert.equal(licenseCalls.length, 0, 'clear media needs no license');
				if (dryRun) {
					previewRows = selectedVideoRows();
					assert.equal(downloads.length + fileWrites.size + muxCalls.length + archiveWrites.length, 0);
				} else {
					assert.deepEqual(selectedVideoRows(), previewRows, 'download uses the same quality index and language as preview');
					assert.deepEqual(
						downloads.map((input) => new URL(input.m3u8json.segments[0].uri).pathname.split('/')[1]),
						[winner, ...items.map((item) => item.mediaId)]
					);
					assert.equal(muxCalls.length, 1);
					assert.deepEqual(
						Array.from(
							muxCalls[0].data.filter((item) => item.type === 'Audio'),
							(item) => item.lang.code
						),
						codes
					);
					assert.deepEqual(
						Array.from(muxCalls[0].options.muxAudioLanguages, (lang) => lang.code),
						codes
					);
					assert.deepEqual(
						Array.from(
							muxCalls[0].data.filter((item) => item.type === 'Subtitle'),
							(item) => item.language.code
						),
						codes
					);
					assert.equal(archiveWrites.length, 1);
					assert.deepEqual(
						pipelineEvents.map(({ kind }) => kind),
						[...Array(items.length + 1).fill('transfer'), 'mux', 'archive']
					);
				}
			}
		}
		resetGlobal({ videoClear: true, audioClear: true, failTransferFor: 'EN' });
		assert.equal(
			await service.downloadEpisode(
				{ ...mediaData, data: [base, japanese], requiredDubLang: ['eng', 'jpn'] },
				{ ...mediaOptions, dubLang: ['eng', 'jpn'], qallLanguages: ['deu'], dryRun: false }
			),
			false,
			'a failed required audio transfer must not complete a filtered download'
		);
		assert.equal(muxCalls.length + archiveWrites.length, 0);
		// A CLI code may cover several regional locales; preserve all of its matches.
		const regionalVersions = [...versions, { guid: 'JA2', media_guid: 'fixture-en-in-media', audio_locale: 'en-IN' }];
		let regionalPreview;
		for (const dryRun of [true, false]) {
			resetGlobal({ videoClear: true, audioClear: true, subtitleFixture });
			assert.equal(
				await service.downloadEpisode(
					{ ...mediaData, data: [{ ...japanese, versions: regionalVersions }], requiredDubLang: ['jpn'] },
					{ ...mediaOptions, dubLang: ['jpn'], qallLanguages: ['eng'], skipsubs: false, nosubs: false, dlsubs: ['all'], noASSConv: true, dryRun }
				),
				true
			);
			assert(
				mediaLogs.some(([message]) =>
					String(message).includes('--qall metadata: 3 catalogue entries, 3 candidates, 1 requested; eligible=true, sameEpisode=true, validSources=true.')
				)
			);
			assert(selectedVideoRows().some((row) => row.includes('[V:eng]')));
			assert.equal(tokenCounter, 5, 'both English locales and Japanese are discovered once');
			if (dryRun) {
				regionalPreview = selectedVideoRows();
				assert.equal(downloads.length + licenseCalls.length + fileWrites.size + muxCalls.length + archiveWrites.length, 0);
			} else {
				assert.deepEqual(selectedVideoRows(), regionalPreview);
				assert.deepEqual(
					downloads.map((input) => new URL(input.m3u8json.segments[0].uri).pathname.split('/')[1]),
					['JA2', 'JA']
				);
				assert.equal(muxCalls.length, 1);
				assert.deepEqual(
					Array.from(
						muxCalls[0].data.filter((item) => item.type === 'Audio'),
						(item) => item.lang.code
					),
					['jpn']
				);
				assert.deepEqual(
					Array.from(
						muxCalls[0].data.filter((item) => item.type === 'Subtitle'),
						(item) => item.language.code
					),
					['jpn']
				);
				assert.equal(archiveWrites.length, 1);
			}
		}
	} finally {
		service.debug = false;
		languageItems.splice(-2);
	}
}
// Default video scope follows selected item languages, not stale GUI dub options or other versions.
resetGlobal();
assert.equal(await service.downloadEpisode(variantData, { ...mediaOptions, qall: false, dryRun: true }), true);
assert(mediaRequests.some((r) => r.target.includes('/EN/video/play')));
assert(!mediaRequests.some((r) => r.target.includes('/JA/video/play') || r.target.includes('/JA2/video/play')));
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, qall: false }), true);
assert.equal(licenseCalls[0].headers['x-cr-content-id'], 'EN', 'q=0 selects video from the requested English source');
assert.equal(licenseCalls[1].headers['x-cr-content-id'], 'EN', 'English audio remains independently selected');
resetGlobal({ capacityLimit: 4 });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, qall: false, tsd: true, dryRun: true }), true);
assert(!mediaRequests.some((r) => r.target.includes('/JA/video/play')), 'TSD preflight uses only selected video sources');
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 1);

const japaneseData = { ...variantData, data: [{ ...variantData.data[0], mediaId: 'JA', lang: languageItems[1] }] };
resetGlobal();
assert.equal(await service.downloadEpisode(japaneseData, { ...mediaOptions, qall: false, dubLang: ['en'], dryRun: true }), true);
assert(mediaRequests.some((r) => r.target.includes('/JA/video/play')));
assert(mediaRequests.some((r) => r.target.includes('/JA2/video/play')));
assert(!mediaRequests.some((r) => r.target.includes('/EN/video/play')));
assert(mediaLogs.some((entry) => String(entry[0]).includes('14000 kb/s')));
assert(
	selectedVideoRows().some((row) => row.includes('14000 kb/s')),
	'q=0 picks the late same-language variant'
);
for (const pause of [0, 50]) {
	resetGlobal();
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(japaneseData, { ...mediaOptions, qall: false, discoveryTimmer: pause, dryRun: true }), true);
	assert.equal(fakeNow - before, pause);
}
const unknownLanguage = { ...mediaData, data: [{ ...mediaData.data[0], lang: undefined }] };
const soleJapaneseVersion = [{ ...versions[1] }];
const missingSelectedEnglish = { ...mediaData, data: [{ ...mediaData.data[0], versions: soleJapaneseVersion }] };
for (const mode of [
	{},
	{ dryRun: true },
	{ qall: true, dryRun: true },
	{ novids: true, dryRun: true },
	{ tsd: true, dryRun: true },
	{ keepAllVideos: true, dryRun: true },
	{ hslang: 'en', dryRun: true }
]) {
	resetGlobal();
	assert.equal(await service.downloadEpisode(missingSelectedEnglish, { ...mediaOptions, ...mode }), false);
	assert(
		mediaLogs.some((entry) => /eng|English/i.test(String(entry[0]))),
		'error names the selected audio language'
	);
	assert.equal(mediaRequests.length, 0, 'missing selected version fails before requests or discovery');
	assert.equal(licenseCalls.length, 0);
	assert.equal(downloads.length, 0);
	assert.equal(muxCalls.length, 0);
	assert.equal(archiveWrites.length, 0);
	assert.equal(selectedVideoRows().length, 0);
	assert(!mediaLogs.some((entry) => /Available (?:Video|Audio) Qualities:/i.test(String(entry[0]))));
}
resetGlobal();
const missingSelectedEnglishNoLang = { ...missingSelectedEnglish, data: [{ ...missingSelectedEnglish.data[0], lang: undefined }] };
assert.equal(await service.downloadEpisode(missingSelectedEnglishNoLang, { ...mediaOptions, qall: false, dubLang: ['eng'], dryRun: true }), false);
assert.equal(mediaRequests.length, 0, 'configured single-language fallback is also strict');
resetGlobal();
assert.equal(await service.downloadEpisode(unknownLanguage, { ...mediaOptions, qall: false, dubLang: ['unknown'], dryRun: true }), false);
assert.equal(mediaRequests.length, 0, 'an unavailable explicit fallback does not use an unrelated sole version');
resetGlobal();
const missingMediaGuid = { ...mediaData, data: [{ ...mediaData.data[0], versions: [{ ...versions[0], media_guid: '' }] }] };
assert.equal(await service.downloadEpisode(missingMediaGuid, { ...mediaOptions, dryRun: true }), false);
assert.equal(mediaRequests.length, 0, 'selected version without media_guid fails before requests');
resetGlobal();
const missingSelectedJapanese = { ...mediaData, data: [{ ...mediaData.data[0], lang: languageItems[1], versions: [versions[0]] }] };
assert.equal(await service.downloadEpisode(missingSelectedJapanese, { ...mediaOptions, dubLang: ['jpn'], dryRun: true }), false);
assert(mediaLogs.some((entry) => /jpn|Japanese/i.test(String(entry[0]))));
assert.equal(mediaRequests.length, 0, 'Japanese selection is required before video discovery too');
resetGlobal();
resetGlobal();
assert.equal(await service.downloadEpisode({ ...missingSelectedEnglish, requiredDubLang: [] }, { ...mediaOptions, tsd: true }), false);
assert(mediaLogs.some((entry) => String(entry[0]) === 'Selected audio languages were not found: English'));
assert.equal(mediaRequests.length, 0, 'empty required list cannot bypass the selected version guard');
const mixedSelection = { ...mediaData, data: [mediaData.data[0], { ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1], versions: [versions[0]] }] };
assert.equal(await service.downloadEpisode(mixedSelection, { ...mediaOptions }), false);
assert.equal(mediaRequests.length, 0, 'one missing item stops the batch before any download');
resetGlobal();
assert.equal(await service.downloadEpisode(missingSelectedEnglish, { ...mediaOptions, noaudio: true, qall: false, keepAllVideos: true }), true);
assert.equal(downloads.length, 1, 'noaudio uses a valid version for the video download');
assert.equal(licenseCalls.length, 1);
assert(downloads[0].m3u8json.segments[0].uri.includes('/JA/'));
assert(!mediaLogs.some((entry) => /Selected language not found in versions/i.test(String(entry[0]))));
resetGlobal();

// Exercise the real series selector and download guard together, including stale GUI defaults.
const episode = (id, episodeNumber, episodeVersions = versions) => ({
	id,
	episode_number: episodeNumber,
	episode: String(episodeNumber),
	series_title: 'Test',
	season_title: 'Test',
	title: 'Test',
	season_id: 'season',
	season_number: 1,
	series_id: 'show',
	playback: 'yes',
	versions: episodeVersions,
	is_subbed: true,
	is_dubbed: true,
	duration_ms: 4000
});
{
	const originalReq = service.req;
	const originalToken = service.token;
	const originalVerify = service.verifySavedAuth;
	const loader = mediaDeps['./modules/module.cfg-loader'];
	const originalLoad = loader.loadCRSessions;
	const phone = { auth_type: 'android', account_id: 'fixture-account', device_id: 'fixture-phone', device_user_agent: 'fixture-phone-ua', access_token: 'fixture-phone-token' };
	const web = { auth_type: 'web', account_id: 'fixture-account', device_id: 'fixture-web', access_token: 'fixture-web-token' };
	const first = {
		...episode('EPISODE01', 56),
		title: 'Episode one',
		versions: [...versions, { guid: 'DUB000001', audio_locale: 'ar-ME' }, { guid: 'DUB000002', audio_locale: 'ar-SA' }],
		subtitle_locales: ['ar-SA', 'de-DE', 'en-US', 'en-US'],
		available_offline: true
	};
	const second = { ...episode('EPISODE02', 57), title: 'Episode two', audio_locale: 'ar-SA', versions: [], subtitle_locales: [] };
	const special = { ...episode('SPECIAL01', 2, null), episode: 'special', title: 'Bonus episode', audio_locale: 'ja-JP', subtitle_locales: ['fr-FR'] };
	const movie = { id: 'MOVIE0001', type: 'movie', title: 'Fixture movie', movie_metadata: { audio_locale: 'fr-FR', subtitle_locales: ['en-US'], available_offline: false } };
	const calls = [];
	try {
		loader.loadCRSessions = () => ({ active: 'web', sessions: { android: phone, web } });
		service.token = web;
		service.verifySavedAuth = async (slot, session) => {
			assert.equal(slot, 'android');
			assert.equal(session, phone);
			return { session };
		};
		service.req = {
			getData: async (target, opts) => {
				const url = new URL(target);
				assert.equal(url.origin, 'https://api.example.test');
				assert(url.pathname.startsWith('/content/v2/cms/'), 'only catalogue metadata is requested');
				assert.equal(opts.headers.Authorization, cliArgs.offlineLic ? 'Bearer fixture-phone-token' : 'Bearer fixture-web-token');
				if (cliArgs.offlineLic) assert.equal(opts.headers['User-Agent'], 'fixture-phone-ua');
				calls.push(url.pathname);
				if (url.pathname.endsWith('/series/SERIES001/seasons')) return { ok: true, res: Response.json({ total: 1, data: [{ id: 'SEASON001', identifier: 'show|S1' }] }) };
				if (url.pathname.endsWith('/seasons/SEASON001/episodes')) return { ok: true, res: Response.json({ total: 3, data: [first, second, special] }) };
				assert(url.pathname.endsWith('/objects/EPISODE01,MOVIE0001'));
				return { ok: true, res: Response.json({ total: 2, data: [movie, { id: first.id, title: first.title, episode_metadata: first }] }) };
			}
		};
		const options = { checklangs: true, locale: 'en-US', numbers: 1, dubLang: ['hin'], tsd: true };
		resetGlobal();
		cliArgs = { ...options, s: 'SEASON001', e: '56-57' };
		assert.equal(await service.cli(), true);
		assert.deepEqual(calls.splice(0), ['/content/v2/cms/seasons/SEASON001/episodes']);
		assert(mediaLogs.some(([line]) => String(line).includes('[E:EPISODE01]')));
		assert(mediaLogs.some(([line]) => String(line).includes('[E:EPISODE02]')));
		assert(mediaLogs.every(([line]) => !String(line).includes('[E:SPECIAL01]')));
		assert(mediaLogs.some(([line]) => line === '    - Versions: en, ar-ME, ar-SA, ja'));
		assert(mediaLogs.some(([line]) => line === '    - Versions: ar-SA'));
		assert(mediaLogs.some(([line]) => line === '    - Subtitles: en, de, ar'));
		assert(mediaLogs.some(([line]) => line === '    - Subtitles: None advertised'));
		resetGlobal();
		cliArgs = { ...options, series: 'SERIES001', s: 'SEASON001', e: 'S1' };
		assert.equal(await service.cli(), true);
		assert.deepEqual(calls.splice(0), ['/content/v2/cms/series/SERIES001/seasons', '/content/v2/cms/seasons/SEASON001/episodes']);
		assert(mediaLogs.some(([line]) => String(line).includes('[S1] [E:SPECIAL01]')));
		assert(!mediaLogs.some(([line]) => String(line).includes('EPISODE01')));
		resetGlobal();
		cliArgs = { ...options, offlineLic: true, e: 'EPISODE01,MOVIE0001,EPISODE01', vstream: 'web', astream: 'web' };
		assert.equal(await service.cli(), true);
		assert.deepEqual(calls.splice(0), ['/content/v2/cms/objects/EPISODE01,MOVIE0001']);
		assert.equal(service.token, web, 'offline catalogue does not replace the active Web identity');
		assert.deepEqual(
			mediaLogs.map(([line]) => String(line)).filter((line) => /^\[[EM]:/.test(line)),
			['[E:EPISODE01] Episode one', '[M:MOVIE0001] Fixture movie']
		);
		assert(mediaLogs.some(([line]) => line === '    - Versions (catalogue): en, ar-ME, ar-SA, ja'));
		assert(mediaLogs.some(([line]) => line === '    - Subtitles (catalogue): en'));
		assert(mediaLogs.some(([line]) => line === '  Offline availability: Unavailable'));
		assert.equal(downloads.length + licenseCalls.length + muxCalls.length + archiveWrites.length + mediaRequests.length, 0);
		resetGlobal();
		await service.logObject({ ...first, type: 'episode', duration_ms: undefined, subtitle_locales: [] });
		assert(mediaLogs.some(([format, , tags]) => format === '%s- Versions: %s' && tags === 'en, ar-ME, ar-SA, ja'));
	} finally {
		service.req = originalReq;
		service.token = originalToken;
		service.verifySavedAuth = originalVerify;
		loader.loadCRSessions = originalLoad;
		resetGlobal();
	}
}
const seriesEpisodes = (items, langs) => ({ E1: { items, langs }, E2: { items: [episode('JA', 2)], langs: [languageItems[1]] } });
service.listSeriesID = async () => ({ data: seriesEpisodes([episode('JA', 1)], [languageItems[1]]) });
async function selectSeries(dubLang, extra = {}) {
	return service.downloadFromSeriesID('series', { e: '1', dubLang, ...extra });
}
async function captureDiscoveryWarning(selection, extraOptions = {}, repeat = 1) {
	const originalDownloadMediaList = service.downloadMediaList;
	service.downloadMediaList = async () => ({ data: [], fileName: 'warning-fixture', error: false });
	try {
		resetGlobal();
		for (let i = 0; i < repeat; i++)
			assert.equal(
				await service.downloadEpisode(selection, {
					...mediaOptions,
					qall: false,
					keepAllVideos: true,
					dryRun: true,
					...extraOptions
				}),
				true
			);
		return mediaLogs.map((entry) => String(entry[0])).filter((message) => message.includes('discovery scans more sources'));
	} finally {
		service.downloadMediaList = originalDownloadMediaList;
	}
}
for (const codes of [['eng', 'jpn'], ['eng']]) {
	resetGlobal();
	const selected = await selectSeries(codes);
	assert.equal(selected.isOk, true);
	assert.equal(selected.value.length, 1, 'episode filter excludes the other episode');
	assert.equal(await service.downloadEpisode(selected.value[0], { ...mediaOptions, dubLang: ['jpn'], tsd: true }), false);
	assert.equal(mediaRequests.length, 0, 'partial and zero matches fail before provider requests');
	assert.equal(selectedVideoRows().length, 0);
	assert.equal(downloads.length, 0);
}
for (const keepAllVideos of [false, true]) {
	resetGlobal();
	const selected = await selectSeries(['eng']);
	assert.equal(await service.downloadEpisode(selected.value[0], { ...mediaOptions, qall: false, noaudio: true, keepAllVideos }), true);
	assert.equal(downloads.length, 1, 'noaudio can use the fallback episode for video');
}
resetGlobal();
const allAvailable = await selectSeries(['eng', 'jpn', 'hin'], { allDubs: true });
assert.equal(allAvailable.value[0].data.length, 1, 'the fixture exposes one available dub for allDubs');
assert.equal(allAvailable.value[0].allDubs, true, 'the real series selector preserves allDubs intent');
assert.equal(allAvailable.value[0].requiredDubLang, undefined);
assert.deepEqual(await captureDiscoveryWarning(allAvailable.value[0]), [
	'Multi-stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'
]);
assert.deepEqual(
	await captureDiscoveryWarning(mediaData, { allDubs: true }),
	['Multi-stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'],
	'direct allDubs option warns even when this episode has one selected audio track'
);
const savedAllDubsListSeriesID = service.listSeriesID;
service.listSeriesID = async () => ({ data: seriesEpisodes([episode('EN', 1)], [languageItems[0]]) });
try {
	const allDubsEnglishOnly = await selectSeries(['eng'], { allDubs: true });
	assert.equal(allDubsEnglishOnly.value[0].allDubs, true);
	assert.equal(allDubsEnglishOnly.value[0].data.length, 1);
	resetGlobal();
	assert.equal(await service.downloadEpisode(allDubsEnglishOnly.value[0], { ...mediaOptions, qall: false, dryRun: true }), true);
	assert(mediaRequests.some((request) => request.target.includes('/EN/video/play')));
	assert(!mediaRequests.some((request) => request.target.includes('/JA/video/play')), 'allDubs discovers only audio tracks selected for this episode');
} finally {
	service.listSeriesID = savedAllDubsListSeriesID;
}
assert.equal(await service.downloadEpisode(allAvailable.value[0], { ...mediaOptions, qall: false, dryRun: true }), true);
service.listSeriesID = async () => ({ data: seriesEpisodes([episode('EN', 1), episode('JA', 1)], languageItems) });
resetGlobal();
const allWithStaleOptions = await selectSeries(['eng'], { allDubs: true });
assert.equal(allWithStaleOptions.value[0].data.length, 2, 'allDubs selects all available audio despite a limited input list');
resetGlobal();
assert.equal(await service.downloadEpisode(allWithStaleOptions.value[0], { ...mediaOptions, qall: false, dryRun: true }), true);
assert(mediaRequests.some((r) => r.target.includes('/EN/video/play')) && mediaRequests.some((r) => r.target.includes('/JA/video/play')));
assert.deepEqual(
	await captureDiscoveryWarning(mediaData, { qall: true, qallLanguages: ['jpn'], queueRecovery: { used: false } }, 2),
	['Multi-stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'],
	'filtered qall warns once with the multi-stream label even with one selected dub'
);
const combinedBudget = { used: false };
const combinedWarnings = await captureDiscoveryWarning(allWithStaleOptions.value[0], { qall: true, queueRecovery: combinedBudget }, 2);
assert.deepEqual(
	combinedWarnings,
	['Full stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'],
	'qall wins when combined with allDubs and warning suppression is shared across the command'
);
const fullSelection = await selectSeries(['eng', 'jpn']);
assert.equal(fullSelection.value[0].data.length, 2);
assert.deepEqual(
	Array.from(fullSelection.value[0].data, ({ durationMediaId }) => durationMediaId),
	['EN', 'JA']
);
assert.deepEqual(await captureDiscoveryWarning(fullSelection.value[0]), [], 'two explicitly selected dubs do not trigger the broad-scan warning');
const savedListSeriesID = service.listSeriesID;
const hindi = { code: 'hin', cr_locale: 'hi-IN', locale: 'hi', name: 'Hindi', language: 'Hindi' };
const hindiVersion = { guid: 'HI', media_guid: 'media-hi', audio_locale: 'hi-IN', original: false };
languageItems.push(hindi);
try {
	// Aggregate missing names in requested order, deduplicate, and retain available Japanese.
	service.listSeriesID = async () => ({ data: seriesEpisodes([episode('JA', 1, [versions[1]])], [languageItems[1]]) });
	const missing = await selectSeries(['eng', 'jpn', 'hin', 'eng']);
	resetGlobal();
	assert.equal(await service.downloadEpisode(missing.value[0], { ...mediaOptions, tsd: true }), false);
	assert.deepEqual(
		mediaLogs.map((entry) => String(entry[0])).filter((line) => line.startsWith('Selected audio languages')),
		['Selected audio languages were not found: English, Hindi']
	);
	assert.equal(mediaRequests.length, 0);
	const unavailableFallback = { ...missing.value[0], data: [{ ...missing.value[0].data[0], versions: [{ ...versions[1], media_guid: '' }] }] };
	resetGlobal();
	assert.equal(await service.downloadEpisode(unavailableFallback, mediaOptions), false);
	assert.deepEqual(
		mediaLogs.map((entry) => String(entry[0])).filter((line) => line.startsWith('Selected audio languages')),
		['Selected audio languages were not found: English, Japanese, Hindi']
	);
	resetGlobal();
	assert.equal(await service.downloadEpisode({ ...unavailableFallback, requiredDubLang: ['eng'] }, mediaOptions), false);
	assert.deepEqual(
		mediaLogs.map((entry) => String(entry[0])).filter((line) => line.startsWith('Selected audio languages')),
		['Selected audio languages were not found: English']
	);
	const brokenVersions = [{ ...versions[0], media_guid: '' }, versions[1], { ...hindiVersion, guid: '' }];
	service.listSeriesID = async () => ({
		data: seriesEpisodes([episode('EN', 1, brokenVersions), episode('JA', 1, brokenVersions), episode('HI', 1, brokenVersions)], languageItems)
	});
	const broken = await selectSeries(['eng', 'jpn', 'hin']);
	resetGlobal();
	assert.equal(await service.downloadEpisode(broken.value[0], mediaOptions), false);
	assert.deepEqual(
		mediaLogs.map((entry) => String(entry[0])).filter((line) => line.startsWith('Selected audio languages')),
		['Selected audio languages were not found: English, Hindi']
	);
	assert.equal(mediaRequests.length, 0);
	const savedGetObject = service.getObjectById;
	service.getObjectById = async () => [{ ...missingSelectedEnglish }];
	try {
		resetGlobal();
		cliArgs = { ...mediaOptions, e: 'ABCDEFGHI', locale: 'en-US', dubLang: ['eng', 'jpn', 'hin'], tsd: true };
		assert.equal(await service.cli(), false);
		assert.deepEqual(
			mediaLogs.map((entry) => String(entry[0])).filter((line) => line.startsWith('Selected audio languages')),
			['Selected audio languages were not found: English, Hindi']
		);
		assert.equal(mediaRequests.length, 0);
		resetGlobal();
		service.getObjectById = async () => [mediaData];
		cliArgs = { ...mediaOptions, e: 'ABCDEFGHI', locale: 'en-US', dubLang: ['eng', 'jpn', 'hin'], dryRun: true, qall: false };
		assert.equal(await service.cli(), true, 'direct episode first-dub success does not require discarded dubs');
	} finally {
		service.getObjectById = savedGetObject;
	}
	// The actual season builder consumes three metadata responses, then shares the series selection guard.
	const savedReq = service.req;
	const savedLogObject = service.logObject;
	service.logObject = async () => {};
	let seasonRows, seasonCalls;
	function seasonFixture(rows) {
		seasonRows = rows;
		seasonCalls = 0;
		service.req = {
			...savedReq,
			getData: async (target, opts) => {
				if (seasonCalls < 3) {
					const position = seasonCalls++;
					const data =
						position === 0
							? { data: [{}] }
							: position === 1
								? { total: seasonRows.length, items: structuredClone(seasonRows) }
								: { total: seasonRows.length, data: structuredClone(seasonRows) };
					return { ok: true, res: { json: async () => data } };
				}
				return savedReq.getData(target, opts);
			}
		};
	}
	try {
		const jpOnly = episode('JA', 1, [versions[1]]);
		const priorGui = process.env.isGUI;
		const previousParseSeries = service.parseSeriesById;
		const previousParseResult = service.parseSeriesResult;
		const previousGetSeason = service.getSeasonDataById;
		try {
			process.env.isGUI = 'true';
			expectGuiArguments = true;
			cliArgs = { ...mediaOptions, dubLang: ['eng', 'jpn'] };
			seasonFixture([episode('EN', 1)]);
			const guiSeason = await service.getSeasonById('ABCDEFGHI', 1, '1', false, false);
			assert.equal(guiSeason.isOk, true, 'GUI season lookup uses scoped defaults');
			service.parseSeriesById = async () => ({});
			service.parseSeriesResult = () => ({ group: { season: { id: 'ABCDEFGHI' } } });
			service.getSeasonDataById = async () => ({ data: [episode('EN', 1)] });
			const guiSeries = await Crunchy.prototype.listSeriesID.call(service, 'series');
			assert.equal(guiSeries.list.length, 1, 'GUI series listing uses scoped defaults');
			assert(mediaLogs.some(([line]) => String(line).includes('- Versions: en, ja')));
		} finally {
			expectGuiArguments = false;
			if (priorGui === undefined) delete process.env.isGUI;
			else process.env.isGUI = priorGui;
			service.parseSeriesById = previousParseSeries;
			service.parseSeriesResult = previousParseResult;
			service.getSeasonDataById = previousGetSeason;
		}
		seasonFixture([jpOnly]);
		resetGlobal();
		cliArgs = { ...mediaOptions, s: 'ABCDEFGHI', e: '1', locale: 'en-US', dubLang: ['eng', 'jpn', 'hin'], tsd: true };
		assert.equal(await service.cli(), false);
		assert.equal(seasonCalls, 3);
		assert.equal(mediaRequests.length, 0, 'missing season audio fails before playback');
		assert(mediaLogs.some((entry) => String(entry[0]) === 'Selected audio languages were not found: English, Hindi'));
		seasonFixture([episode('EN', 1)]);
		resetGlobal();
		cliArgs = { ...mediaOptions, s: 'ABCDEFGHI', e: '1', locale: 'en-US', dubLang: ['eng', 'jpn'], qall: false };
		assert.equal(await service.cli(), true);
		assert.equal(seasonCalls, 3);
		assert.equal(downloads.length, 3, 'season CLI downloads one video and both requested audio tracks');
		for (const mode of [{ noaudio: true }, { novids: true, dryRun: true, qall: true }]) {
			seasonFixture([jpOnly]);
			const selected = await service.getSeasonById('ABCDEFGHI', 1, '1', false, false, { dubLang: ['eng', 'jpn'] });
			resetGlobal();
			assert.equal(await service.downloadEpisode(selected.value[0], { ...mediaOptions, ...mode }), !!mode.noaudio);
		}
		seasonFixture([episode('EN', 1, [...versions, hindiVersion, { ...versions[1], guid: 'JA2' }])]);
		const three = await service.getSeasonById('ABCDEFGHI', 1, '1', false, false, { dubLang: ['hin', 'eng', 'jpn'] });
		assert.deepEqual(
			Array.from(three.value[0].data, (entry) => entry.lang.code),
			['hin', 'eng', 'jpn'],
			'season audio ordering follows the requested languages'
		);
		assert.equal(three.value[0].data[0].versions.length, 4, 'same-language video variants remain available');
		assert.deepEqual(
			Array.from(three.value[0].data, ({ mediaId, durationMediaId }) => [mediaId, durationMediaId]),
			[
				['HI', 'EN'],
				['EN', 'EN'],
				['JA', 'EN']
			],
			'selecting a different dub preserves the originating duration record ID'
		);
		seasonFixture([episode('JA', 1, [versions[1]]), episode('EN', 2)]);
		const available = await service.getSeasonById('ABCDEFGHI', 1, undefined, false, true, { dubLang: ['eng'], allDubs: true });
		assert.deepEqual(
			Array.from(available.value, (entry) => entry.data.length),
			[1, 2]
		);
		assert(available.value.every((entry) => entry.allDubs && entry.requiredDubLang === undefined));
		seasonFixture([episode('EN', 1), { ...episode('JA', 2), episode: 'special' }]);
		const special = await service.getSeasonById('ABCDEFGHI', 1, 'S1', false, false, { dubLang: ['jpn'] });
		assert.equal(special.value.length, 1);
		assert.equal(special.value[0].e, 'S1');
		assert.equal(special.value[0].episodeNumber, 'special');
		seasonFixture([{ ...episode('JA', 1, null), audio_locale: 'ja-JP' }]);
		const legacy = await service.getSeasonById('ABCDEFGHI', 1, '1', false, false, { dubLang: ['jpn'] });
		assert.equal(legacy.value[0].data[0].versions, null);
		assert.equal(legacy.value[0].data[0].lang.code, 'jpn');
		resetGlobal();
		assert.equal(await service.downloadEpisode(legacy.value[0], { ...mediaOptions, dubLang: ['jpn'], novids: true, dryRun: true }), true);
		seasonFixture([episode('EN', 1)]);
		const single = await service.getSeasonById('ABCDEFGHI', 1, '1', false, false, { dubLang: ['eng'] });
		assert.deepEqual(
			Array.from(single.value[0].data, (entry) => entry.lang.code),
			['eng']
		);
		service.req = { ...savedReq, getData: async () => ({ ok: false }) };
		cliArgs = { ...mediaOptions, s: 'ABCDEFGHI', e: '1', locale: 'en-US', dubLang: ['eng'] };
		assert.equal(await service.cli(), false, 'season metadata failure propagates to CLI');
	} finally {
		service.req = savedReq;
		service.logObject = savedLogObject;
	}
	const threeDubVersions = [...versions, hindiVersion];
	service.listSeriesID = async () => ({
		data: seriesEpisodes([episode('EN', 1, threeDubVersions), episode('JA', 1, threeDubVersions), episode('HI', 1, threeDubVersions)], languageItems)
	});
	const threeDubs = await selectSeries(['eng', 'jpn', 'hin']);
	assert.equal(threeDubs.value[0].data.length, 3);
	assert.deepEqual(Array.from(threeDubs.value[0].requiredDubLang), ['eng', 'jpn', 'hin']);
	const englishHindi = await selectSeries(['eng', 'hin']);
	const originalDiscovery = realSelection.discoverVideoCandidates;
	const originalDownloadMediaList = service.downloadMediaList;
	let observedLocales;
	realSelection.discoverVideoCandidates = async (input) => {
		observedLocales = input.sources.map((source) => source.locale);
		return { status: 'fallback', reason: 'capture selected source pool' };
	};
	service.downloadMediaList = async () => ({ data: [], fileName: 'warning-fixture', error: false });
	try {
		resetGlobal();
		assert.equal(await service.downloadEpisode(englishHindi.value[0], { ...mediaOptions, dubLang: ['hin'], qall: false, dryRun: true }), true);
		assert.deepEqual(Array.from(observedLocales), ['en-US', 'hi-IN'], 'multi-language English selections do not add an unselected Japanese source');
	} finally {
		realSelection.discoverVideoCandidates = originalDiscovery;
		service.downloadMediaList = originalDownloadMediaList;
	}
	const threeDubBudget = { used: false };
	const multiWarnings = await captureDiscoveryWarning(threeDubs.value[0], { dubLang: ['hin'], queueRecovery: threeDubBudget }, 2);
	assert.deepEqual(
		multiWarnings,
		['Multi-stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'],
		'three required languages warn once despite stale GUI dub options and repeated episode calls'
	);
} finally {
	service.listSeriesID = savedListSeriesID;
	languageItems.pop();
}
const multiDubSubtitleUrls = ['https://subtitle.example.test/english-signs', 'https://subtitle.example.test/japanese-signs'];
resetGlobal({
	strictLicense: true,
	subtitleFixture: {
		byDub: {
			EN: { subtitles: { signs: { language: 'en-US', format: 'vtt', url: multiDubSubtitleUrls[0] } } },
			JA: { subtitles: { signs: { language: 'ja-JP', format: 'vtt', url: multiDubSubtitleUrls[1] } } }
		}
	}
});
const multiDubOptions = { ...mediaOptions, dubLang: ['hin'], qall: true, skipsubs: false, nosubs: false, dlsubs: ['all'], noASSConv: true };
assert.equal(await service.downloadEpisode(fullSelection.value[0], multiDubOptions), true);
assert.equal(downloads.length, 3, 'one video and both selected audio tracks are downloaded');
assert.deepEqual(
	downloads.slice(1).map((input) => new URL(input.m3u8json.segments[0].uri).pathname.split('/')[1]),
	['EN', 'JA'],
	'all-language video discovery preserves the selected audio sources'
);
assert.deepEqual(
	Array.from(muxCalls.at(-1).options.muxAudioLanguages, (language) => language.code),
	['eng', 'jpn'],
	'effective selected languages override stale GUI options'
);
assert(
	muxCalls
		.at(-1)
		.data.filter((item) => item.type === 'Video')
		.every((item) => item.layout === 'split')
);
const multiDubMux = muxCalls.at(-1).data;
assert.deepEqual(
	Array.from(
		multiDubMux.filter((item) => item.type === 'Audio'),
		(item) => item.lang.code
	),
	['eng', 'jpn']
);
const multiDubSubs = multiDubMux.filter((item) => item.type === 'Subtitle');
assert.deepEqual(
	Array.from(multiDubSubs, (item) => item.language.cr_locale),
	['en-US', 'ja-JP']
);
assert(multiDubSubs.every((item) => item.signs && fileWrites.has(item.path)));
assert.deepEqual(
	mediaRequests.filter(({ target }) => target.startsWith('https://subtitle.example.test/')).map(({ target }) => target),
	multiDubSubtitleUrls
);
assert.equal(archiveWrites.length, 1);
const episodeFlow = mediaRequests.filter(
	({ method, target }) =>
		method === 'SELECT' ||
		method === 'MEDIA' ||
		method === 'MUX' ||
		method === 'ARCHIVE' ||
		target === 'https://license.example.test/streaming' ||
		target?.startsWith('https://subtitle.example.test/')
);
assert.deepEqual(
	episodeFlow.map(({ method, target }) =>
		method === 'SELECT'
			? target.startsWith('Selected video:')
				? 'select video'
				: 'select audio'
			: target === 'https://license.example.test/streaming'
				? 'license'
				: target?.startsWith('https://subtitle.example.test/')
					? 'subtitle'
					: method
	),
	['select video', 'license', 'MEDIA', 'select audio', 'license', 'MEDIA', 'subtitle', 'select audio', 'license', 'MEDIA', 'subtitle', 'MUX', 'ARCHIVE']
);
assert.deepEqual(
	licenseCalls.map(({ headers }) => headers['x-cr-content-id']),
	['JA', 'EN', 'JA']
);
resetGlobal({ strictLicense: true, failLicenseFor: 'EN' });
assert.equal(await service.downloadEpisode(fullSelection.value[0], multiDubOptions), false, 'failed audio license stops the episode');
assert.equal(downloads.length, 1);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
for (const tsd of [false, true]) {
	for (const discoveryTimmer of [undefined, 0]) {
		const elapsed = [];
		for (const qall of [false, true]) {
			resetGlobal();
			const before = fakeNow;
			assert.equal(await service.downloadEpisode(fullSelection.value[0], { ...multiDubOptions, qall, tsd, discoveryTimmer, dryRun: true }), true);
			assert.equal(downloads.length + licenseCalls.length + fileWrites.size + muxCalls.length + archiveWrites.length, 0);
			elapsed.push(fakeNow - before);
		}
		assert.equal(elapsed[0], elapsed[1], 'multi-audio uses qall pacing including TSD and fixed overrides');
		if (discoveryTimmer === 0) assert.equal(elapsed[0], 0);
		else assert(elapsed[0] > 0, 'default per-request pacing is active');
	}
}

service.listSeriesID = async () => ({ data: seriesEpisodes([episode('EN', 1, null), episode('JA', 1, null)], languageItems) });
const legacySelection = await selectSeries(['eng', 'jpn']);
resetGlobal();
assert.equal(await service.downloadEpisode(legacySelection.value[0], { ...mediaOptions, novids: true, dryRun: true }), true, 'legacy null versions pass selection preflight');
service.listSeriesID = async () => ({ data: seriesEpisodes([episode('JA', 1)], [languageItems[1]]) });
assert.equal((await selectSeries(['jpn'], { e: '99' })).isOk, false, 'empty episode selection fails');
{
	const original = {
		args: cliArgs,
		prepareMediaDownload: service.prepareMediaDownload,
		logSeriesById: service.logSeriesById,
		downloadEpisode: service.downloadEpisode
	};
	const episodes = { E25: { items: [episode('JA', 1)], langs: [languageItems[1]] } };
	const selected = [];
	service.prepareMediaDownload = async () => true;
	service.logSeriesById = async () => {};
	service.downloadEpisode = async (selection, options) => {
		assert.equal(options.dryRun, true);
		selected.push(selection.episodeNumber);
		return true;
	};
	try {
		const options = { ...mediaOptions, series: 'SERIES001', dubLang: ['jpn'], dryRun: true, debug: false };
		for (const { e, absolute, catalogue, diagnostic } of [
			{ e: '25', absolute: true, catalogue: episodes, diagnostic: 'Omit --absolute to use AniDL’s series-wide index.' },
			{ e: '99', absolute: false, catalogue: episodes, diagnostic: 'No episodes matched the selection.' },
			{ e: '25', absolute: true, catalogue: {}, diagnostic: 'No episodes were available for this Crunchyroll series.' }
		]) {
			resetGlobal();
			service.listSeriesID = async () => ({ data: catalogue });
			cliArgs = { ...options, e, absolute };
			assert.equal(await service.cli(), false);
			assert(
				mediaLogs.some(([line]) => String(line).includes(diagnostic)),
				diagnostic
			);
			assert.deepEqual(selected, []);
			assert.equal(mediaRequests.length + licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
		}
		resetGlobal();
		service.listSeriesID = async () => ({ data: episodes });
		cliArgs = { ...options, e: '25', absolute: false };
		assert.equal(await service.cli(), true);
		assert.deepEqual(selected, ['25']);
	} finally {
		cliArgs = original.args;
		service.prepareMediaDownload = original.prepareMediaDownload;
		service.logSeriesById = original.logSeriesById;
		service.downloadEpisode = original.downloadEpisode;
	}
}
delete service.listSeriesID;
resetGlobal();
assert.equal(await service.downloadEpisode(missingSelectedEnglish, { ...mediaOptions, noaudio: true, qall: false }), true);
assert.equal(downloads.length, 1, 'global noaudio discovery uses an available video version');

resetGlobal();
assert.equal(
	await service.downloadEpisode(
		{ ...mediaData, data: [...mediaData.data, { ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1] }] },
		{ ...mediaOptions, qall: false, dryRun: true }
	),
	true
);
assert(mediaRequests.some((r) => r.target.includes('/EN/video/play')) && mediaRequests.some((r) => r.target.includes('/JA/video/play')));

resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, novids: true, dryRun: true }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
assert.equal(selectedVideoRows().length, 0, 'qall with novids skips the video quality comparison');
assert(
	mediaLogs.some((entry) => String(entry[0]).startsWith('Available Audio Qualities:')),
	'novids still plans audio'
);
assert.equal(tokenCounter, 1);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, dryRun: true, q: 1 }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
const localAudioQualities = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Audio Qualities:'));
assert(localAudioQualities);
const localAudioLines = String(localAudioQualities[0]).split('\n');
const localSelectedAudioIndex = localAudioLines.findIndex((line) => line.includes('<-- Selected'));
assert.equal(localAudioLines[localSelectedAudioIndex], '    [1] 128 kb/s [A:eng] <-- Selected');
assert.equal(localAudioLines[localSelectedAudioIndex + 1], '        Audio Server: cdn.example.test');
assert.equal(localAudioLines[localSelectedAudioIndex + 2], '    [2] 192 kb/s [A:eng]');
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Audio Server:')).length, 1);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('Selected audio:')));
assert.equal(tokenCounter, 1);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, dryRun: true, q: 999 }), true);
const cappedAudioQualities = mediaLogs.find((entry) => String(entry[0]).startsWith('Available Audio Qualities:'));
assert(cappedAudioQualities);
assert(String(cappedAudioQualities[0]).includes('    [2] 192 kb/s [A:eng] <-- Selected\n        Audio Server: cdn.example.test'));
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('Audio Server:')).length, 1);
assert.equal(tokenCounter, 1);
resetGlobal({ hls: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun: true }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — unsupported manifest]').length, 1);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available qualities:')).length, 0);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Re-selected')).length, 1);
assert.equal(mediaLogs.filter((entry) => String(entry[0]).includes('<-- Discarded')).length, 0);
assert.equal(tokenCounter, 2);
assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 2);
assert.equal(downloads.length, 0);
resetGlobal({ hls: 'opaque' });
const oldCanDecrypt = mediaDeps['./modules/cdm'].canDecrypt;
const oldBinaries = { mp4decrypt: service.cfg.bin.mp4decrypt, shaka: service.cfg.bin.shaka };
mediaDeps['./modules/cdm'].canDecrypt = false;
service.cfg.bin.mp4decrypt = service.cfg.bin.shaka = undefined;
assert.equal(await service.downloadEpisode(mediaData, mediaOptions), true, 'clear legacy HLS does not require DASH decryption tools');
mediaDeps['./modules/cdm'].canDecrypt = oldCanDecrypt;
Object.assign(service.cfg.bin, oldBinaries);
assert.equal(downloads.length, 1, 'a full HLS fallback downloads the selected playlist');
assert.equal(downloads[0].m3u8json.segments[0].uri, 'https://cdn.example.test/english.ts');
assert.equal(muxCalls.length, 1);
assert.equal(muxCalls[0].data[0].layout, 'combined');
assert.equal(mediaRequests.filter((item) => item.method === 'LOCAL_AUDIO_CHECK').length, 1);
const hlsClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/EN/token-EN-2'));
const hlsTransfer = mediaRequests.findIndex((request) => request.method === 'MEDIA');
assert(hlsClose >= 0 && hlsClose < hlsTransfer, 'release the HLS playback session before transferring media');
for (const dryRun of [true, false]) {
	resetGlobal({ hls: 'opaque', hlsEncryption: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun }), false, 'legacy HLS slot still rejects FairPlay');
	assert.equal(downloads.length, 0);
	assert(mediaLogs.some(([line]) => String(line).includes('AniDL does not support FairPlay DRM')));
}
resetGlobal({ hls: 'opaque', missingHlsAudio: true });
assert.equal(await service.downloadEpisode(mediaData, mediaOptions), false, 'legacy combined file without audio stops before mux and archive');
assert.equal(downloads.length, 1);
assert.equal(mediaRequests.filter((item) => item.method === 'LOCAL_AUDIO_CHECK').length, 1);
assert.equal(muxCalls.length + archiveWrites.length, 0);
resetGlobal({ hls: 'opaque', hlsNoAudio: true });
assert.equal(await service.downloadEpisode(mediaData, mediaOptions), false, 'explicit video-only codecs cannot supply requested audio');
assert.equal(downloads.length, 0);
resetGlobal({ hls: true, hlsMany: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, qall: false, keepAllVideos: true, dryRun: true }), true);
const hlsRows = String(mediaLogs.find((entry) => String(entry[0]).startsWith('Available qualities:'))[0]);
assert(hlsRows.includes('[1] 1280x720 (5000 kb/s)'));
assert(!hlsRows.includes('[2] 1280x720 (1000 kb/s)'));
assert(hlsRows.includes('[5] 1280x720 (2000 kb/s)'));
assert.doesNotMatch(hlsRows, /qualit(?:y|ies) hidden|use --qall/);
resetGlobal({ hls: true });
const noLangSoleVersion = { ...mediaData, data: [{ ...mediaData.data[0], lang: undefined, versions: soleJapaneseVersion }] };
assert.equal(await service.downloadEpisode(noLangSoleVersion, { ...mediaOptions, dubLang: [], qall: false, dryRun: true }), true);
resetGlobal({ hls: true });
const noLangData = { ...mediaData, data: [{ ...mediaData.data[0], lang: undefined }] };
assert.equal(await service.downloadEpisode(noLangData, { ...mediaOptions, dryRun: true }), true);
assert.equal(mediaLogs.filter((entry) => String(entry[0]) === '[Notice: falling back to eng video — unsupported manifest]').length, 1);
resetGlobal({ hard: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, hslang: 'en', dryRun: true }), true);
assert(!mediaLogs.some((entry) => String(entry[0]).includes('[Notice: falling back')));
assert.equal(tokenCounter, 1);
resetGlobal({ audioReject: '429' });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio' }), false);
const playback429Close = mediaRequests.filter((request) => request.method === 'DELETE');
assert.equal(playback429Close.filter((request) => request.target.endsWith('/EN/token-EN-1')).length, 1);
assert.equal(playback429Close.filter((request) => request.target.endsWith('/EN/download-EN-1')).length, 1);
assert.equal(mediaRequests.filter((request) => request.target.includes('/video/play?queue=0')).length, 1);
assert.equal(downloads.length, 0);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
resetGlobal();
const noVersionData = { ...mediaData, data: [{ ...mediaData.data[0], versions: null }] };
assert.equal(await service.downloadEpisode(noVersionData, { ...mediaOptions, dryRun: true }), true);
assert.equal(tokenCounter, 1);
resetGlobal({ sharedAudio: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, astream: 'legacyAudio' }), true);
assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 4);
assert.equal(licenseCalls[1].headers['x-cr-video-token'], 'token-EN-4');
const multiDubData = { ...mediaData, data: [...mediaData.data, { ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1] }] };
resetGlobal();
service.debug = true;
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, qall: false, dubLang: ['eng', 'jpn'], dryRun: true }), true);
assert(mediaLogs.some(([message]) => String(message).includes('--dubLang scope: selected languages, 2 requested locale(s).')));
assert(mediaLogs.some(([message]) => String(message).includes('--dubLang metadata: requested item 2: matched.')));
assert(mediaLogs.some(([message]) => String(message).startsWith('--dubLang selection completed.')));
assert(!mediaLogs.some(([message]) => String(message).startsWith('--qall ')));
assert.equal(downloads.length, 0);
service.debug = false;
resetGlobal();
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, qall: false }), true);
assertEpisodeHeading();
assert(licenseCalls.some((call) => call.headers['x-cr-content-id'] === 'EN'));
assert(licenseCalls.some((call) => call.headers['x-cr-content-id'] === 'JA'));
assert.equal(mediaLogs.filter((entry) => String(entry[0]).startsWith('Available Video Qualities:')).length, 1);
resetGlobal();
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, keepAllVideos: true, dryRun: true }), true);
assertEpisodeHeading();
assert.equal(selectedVideoRows().length, 1);
resetGlobal({ failFirstDubClose: true });
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 4);
assert.equal(mediaRequests.filter((request) => request.target.includes('/v3/JA/video/play')).length, 2);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
for (const audioReject of ['429', 'network']) {
	resetGlobal({ audioReject });
	assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, astream: 'legacyAudio' }), false);
	assert.equal(tokenCounter, 4);
	assert.equal(downloads.length, 1);
	assert.equal(licenseCalls.length, 1);
	assert(mediaRequests.some((request) => request.method === 'DELETE' && request.target.endsWith('/EN/token-EN-4')));
	assert.equal(muxCalls.length, 0);
	assert.equal(archiveWrites.length, 0);
}
resetGlobal({ videoReject: true });
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions }), false);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 1);
assert.equal(licenseCalls.length, 1);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
resetGlobal({ distinctAudio: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, astream: 'legacyAudio' }), true);
assert.equal(mediaRequests.filter((request) => request.method === 'DELETE').length, 5);
assert.equal(licenseCalls[1].headers['x-cr-video-token'], 'token-EN-audio');
assert(
	mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/JA/token-JA-3')) <
		mediaRequests.findIndex((request) => request.target.includes('/v3/EN/video/') && request.target.includes('queue=0') && mediaRequests.indexOf(request) > 0)
);
resetGlobal({ distinctAudio: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'legacyAudio', dryRun: true }), true);
assert.equal(peakTokens, 2);
assert.equal(activeTokens.size, 0);
const enDownload = mediaRequests.findIndex((request) => request.target.includes('/v3/EN/phone/download'));
const enDownloadClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/EN/download-EN-1'));
const enProbePlay = mediaRequests.findIndex((request) => request.target.includes('/v3/EN/video/play'));
assert(enDownload < enDownloadClose && enDownloadClose < enProbePlay);
assert.equal(mediaRequests.filter((request) => request.target.includes('/v3/EN/phone/download')).length, 1);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'androidtab', astream: 'androidtab', dryRun: true }), true);
assert.equal(peakTokens, 2);
assert.equal(activeTokens.size, 0);
assert.equal(mediaRequests.filter((request) => request.target.includes('/v3/EN/tablet/download')).length, 2);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'androidtab' }), true);
assert.equal(peakTokens, 2);
assert.equal(activeTokens.size, 0);
assert.equal(licenseCalls[0].headers['x-cr-video-token'], 'token-JA-3');
assert.equal(licenseCalls[1].headers['x-cr-video-token'], 'token-EN-4');
const audioDownloadClose = mediaRequests.findIndex((request) => request.method === 'DELETE' && request.target.endsWith('/EN/download-EN-4'));
const audioKeepalive = mediaRequests.findIndex((request) => request.method === 'PATCH' && request.target.includes('/EN/token-EN-4/keepAlive'));
assert(audioDownloadClose >= 0 && audioDownloadClose < audioKeepalive);
assert(!mediaRequests.some((request) => request.method === 'PATCH' && request.target.includes('/EN/download-EN-4/keepAlive')));
assert.equal(mediaRequests.filter((request) => request.target.includes('/v3/EN/phone/download')).length, 1);
assert.equal(mediaRequests.filter((request) => request.target.includes('/v3/EN/tablet/download')).length, 1);
resetGlobal({ failAudioClose: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'androidtab' }), false);
assert.equal(downloads.length, 1);
assert.equal(licenseCalls.length, 1);
assert.equal(muxCalls.length, 0);
assert.equal(archiveWrites.length, 0);
assert(mediaRequests.some((request) => request.method === 'DELETE' && request.target.endsWith('/EN/token-EN-4')));
assert(!mediaRequests.some((request) => request.method === 'PATCH' && request.target.includes('/EN/token-EN-4/keepAlive')));
resetGlobal({ downloadReject: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'android', dryRun: true }), true);
assert.equal(activeTokens.size, 0);
resetGlobal({ downloadReject: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'androidtab', dryRun: true }), true);
assert.equal(activeTokens.size, 0);
assert(mediaLogs.some((entry) => entry[0] === 'Audio first media segment URL:' && String(entry[1]).includes('/EN/current/high-')));
resetGlobal({ downloadRate: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'android', dryRun: true }), false);
assert.equal(tokenCounter, 0);
resetGlobal({ downloadMalformed: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'android', dryRun: true }), false);
assert.equal(tokenCounter, 0);
assert.equal(activeTokens.size, 0);
resetGlobal({ downloadMissingToken: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'android', dryRun: true }), false);
assert.equal(tokenCounter, 0);
resetGlobal({ close202: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'android', dryRun: true }), false);
assert.equal(tokenCounter, 0);
assert.equal(activeTokens.size, 1);
for (const bypass of [{ bypasssync: true }, { noaudio: true }]) {
	resetGlobal({ close202: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, ...bypass, vstream: 'android', astream: 'android', dryRun: true }), false);
	assert.equal(tokenCounter, 0);
}
resetGlobal({ close202ExecOnly: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'legacyAudio', dryRun: true }), false);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 0);
assert.equal(archiveWrites.length, 0);
assert.equal(muxCalls.length, 0);
assert.equal(activeTokens.size, 1);
resetGlobal({ deferExecDownload: true });
const executionLateClosed = new Promise((resolve) => {
	notifyLateClose = resolve;
});
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'android', astream: 'legacyAudio', dryRun: true }), false);
assert.equal(tokenCounter, 3);
assert.equal(activeTokens.size, 0);
releaseExecutionDownload();
await within(executionLateClosed);
assert.equal(activeTokens.size, 0);
assert.equal(tokenCounter, 3);
assert.equal(downloads.length, 0);
fastTimers = false;
// Reset is explicit, precedes discovery, and is consumed once per episode.
resetGlobal();
const sharedOptions = { ...mediaOptions, tsd: true, dryRun: true };
assert.equal(await service.downloadEpisode(mediaData, sharedOptions), true);
assert.equal(sharedOptions.tsd, true);
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 2);
assert(mediaRequests.findIndex((r) => r.target.endsWith('/old/old-token')) < mediaRequests.findIndex((r) => r.target.includes('/v3/')));
assert.equal(downloads.length, 0);
assert.equal(licenseCalls.length, 0);
assert.equal(archiveWrites.length, 0);
assert(!mediaLogs.some((line) => String(line[0]).includes('Closed ')));
assert.equal(await service.downloadEpisode(mediaData, sharedOptions), true);
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 3);
resetGlobal();
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, dryRun: true }), true);
assert(!mediaRequests.some((r) => r.target === 'https://api.example.test/sessions'));
for (const [reason, tsd] of [
	['429', false],
	['network', false],
	['429', true]
]) {
	resetGlobal({ playbackReject: reason });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd }), false);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/video/play?queue=0')).length, 1);
	const notices = mediaLogs.filter((r) => /Rate limit/.test(String(r[0])));
	assert.equal(notices.length, reason === '429' ? 1 : 0);
	if (reason === '429') assert.equal(String(notices[0][0]).includes('--tsd'), !tsd);
}
{
	const savedReq = service.req;
	const headers = { headers: { Authorization: 'synthetic' } };
	const pair = (id, token = id) => ({ contentId: id, token });
	async function checkReset(items, deleteStatuses = [], verifyLists) {
		let gets = 0,
			deletes = 0;
		service.req = {
			argv: {},
			getData: async (_target, options = {}) => {
				if (options.method === 'DELETE') {
					const status = deleteStatuses[deletes++] ?? 204;
					return { ok: status === 200 || status === 204, res: { status } };
				}
				const body = verifyLists ? verifyLists[gets++] : gets++ === 0 ? items : [];
				if (body === null) return { ok: false };
				return { ok: true, res: { json: async () => (Array.isArray(body) ? { items: body } : body) } };
			}
		};
		const result = await service.resetPlaybackSessions(headers);
		return { result, gets, deletes };
	}
	let r = await checkReset([]);
	assert.equal(r.result.ok, true);
	assert.equal(r.result.closed, 0);
	assert.equal(r.deletes, 0);
	r = await checkReset([pair('A'), pair('A'), pair('B')]);
	assert.equal(r.result.ok, true);
	assert.equal(r.result.closed, 2);
	assert.equal(r.deletes, 2);
	for (const bad of [[pair('A'), { contentId: 'B' }], Array.from({ length: 33 }, (_, i) => pair(String(i)))]) {
		r = await checkReset(bad);
		assert.equal(r.result.ok, false);
		assert.equal(r.deletes, 0);
	}
	r = await checkReset([], [], [{ items: [], total: 1 }]);
	assert.equal(r.result.ok, false);
	assert.equal(r.deletes, 0);
	r = await checkReset([], [], [[pair('A')], { items: [], pagination: { next: 'more' } }]);
	assert.equal(r.result.ok, false);
	assert.equal(r.result.remaining, undefined);
	r = await checkReset([pair('A'), pair('B')], [204, 500]);
	assert.equal(r.result.ok, false);
	assert.equal(r.result.closed, 1);
	assert.equal(r.deletes, 2);
	r = await checkReset([], [], [[pair('A')], []]);
	assert.equal(r.result.ok, true);
	assert.equal(r.result.closed, 1);
	assert.equal(r.result.remaining, 0);
	assert.equal(r.gets, 2);
	r = await checkReset([], [], [[pair('A')], [pair('B')]]);
	assert.equal(r.result.ok, false);
	assert.equal(r.result.remaining, 1);
	assert.equal(r.deletes, 1);
	r = await checkReset([], [], [[pair('A')], null]);
	assert.equal(r.result.ok, false);
	assert.equal(r.result.closed, 1);
	assert.equal(r.result.remaining, undefined);
	service.req = {
		argv: {},
		getData: async () => ({
			ok: true,
			res: {
				json: async () => {
					throw Error('private parser details');
				}
			}
		})
	};
	assert.equal((await service.resetPlaybackSessions(headers)).reason, 'invalid session list');
	let verificationLists = 0;
	service.req = {
		argv: {},
		getData: async (_target, options = {}) => {
			if (options.method === 'DELETE') return { ok: true, res: { status: 204 } };
			if (++verificationLists === 1) return { ok: true, res: { json: async () => ({ items: [pair('A')] }) } };
			return new Promise(() => {});
		}
	};
	const timerCount = boundedTimers;
	fastTimers = true;
	const verifyTimeout = await service.resetPlaybackSessions(headers);
	fastTimers = false;
	assert.equal(verifyTimeout.ok, false);
	assert.equal(verifyTimeout.reason, 'session reset timed out');
	assert.equal(verifyTimeout.closed, 1);
	assert.equal(verifyTimeout.remaining, undefined);
	assert.equal(verificationLists, 2);
	assert.equal(boundedTimers - timerCount, 1, 'one timer bounds list, deletes and verification');

	let resolveLate,
		lateDeletes = 0;
	service.req = {
		argv: {},
		getData: async (_target, options = {}) => {
			if (options.method === 'DELETE') {
				lateDeletes++;
				return { ok: true, res: { status: 204 } };
			}
			return new Promise((resolve) => {
				resolveLate = resolve;
			});
		}
	};
	fastTimers = true;
	const timedReset = await service.resetPlaybackSessions(headers);
	assert.equal(timedReset.ok, false);
	resolveLate({ ok: true, res: { json: async () => ({ items: [pair('late')] }) } });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(lateDeletes, 0, 'late list cannot dispatch a delete after timeout');
	fastTimers = false;
	let resolveDelete,
		deleteCalls = 0,
		listCalls = 0;
	service.req = {
		argv: {},
		getData: async (_target, options = {}) => {
			if (options.method !== 'DELETE') {
				listCalls++;
				return { ok: true, res: { json: async () => ({ items: [pair('A'), pair('B')] }) } };
			}
			deleteCalls++;
			return new Promise((resolve) => {
				resolveDelete = resolve;
			});
		}
	};
	fastTimers = true;
	const timedDelete = await service.resetPlaybackSessions(headers);
	assert.equal(timedDelete.ok, false);
	assert.equal(timedDelete.closed, 0);
	resolveDelete({ ok: true, res: { status: 204 } });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(deleteCalls, 1);
	assert.equal(listCalls, 1, 'timeout forbids further deletions and verification');
	fastTimers = false;
	let begun;
	const started = new Promise((resolve) => {
		begun = resolve;
	});
	service.req = {
		argv: {},
		getData: async () => {
			begun();
			return new Promise(() => {});
		}
	};
	const cancelled = service.resetPlaybackSessions(headers);
	await started;
	process.emit('SIGINT');
	const cancelResult = await cancelled;
	assert.equal(cancelResult.ok, false);
	assert.equal(cancelResult.reason, 'session reset cancelled');
	service.req = savedReq;
}

{
	// The next stage cannot begin while session enumeration remains pending.
	resetGlobal();
	const saved = service.req;
	let finishList,
		began,
		resetListCount = 0;
	const started = new Promise((resolve) => {
		began = resolve;
	});
	service.req = {
		...saved,
		getData: async (target, options) => {
			if (target === 'https://api.example.test/sessions') {
				if (++resetListCount > 1) return { ok: true, res: new Response(JSON.stringify({ items: [] })) };
				began();
				return new Promise((resolve) => {
					finishList = resolve;
				});
			}
			return saved.getData(target, options);
		}
	};
	const pending = service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, dryRun: true });
	await started;
	assert(!mediaRequests.some((r) => r.target.includes('/v3/')));
	finishList({ ok: true, res: new Response(JSON.stringify({ items: [] })) });
	assert.equal(await pending, true);
	service.req = saved;
}
{
	// Standalone summaries follow one verification list and set CLI failure status.
	const saved = service.req;
	service.cfg.cli = {};
	let refreshCalled = 0,
		requestCalled = 0;
	const savedRefresh = service.refreshToken;
	service.refreshToken = async () => {
		refreshCalled++;
		return true;
	};
	service.req = {
		argv: {},
		getData: async () => {
			requestCalled++;
			throw Error('unexpected');
		}
	};
	service.token = { access_token: 'synthetic' };
	cliArgs = { tsd: true, tsdExplicit: true, dubLang: [], locale: 'en-US' };
	process.exitCode = undefined;
	mediaLogs.length = 0;
	assert.equal(await service.cli(), false);
	assert.equal(process.exitCode, 1);
	assert.equal(refreshCalled, 0);
	assert.equal(requestCalled, 0);
	assert(mediaLogs.some((line) => String(line[0]).includes('Login required')));
	assert(!mediaLogs.some((line) => String(line[0]).startsWith('Closed ')));
	service.refreshToken = savedRefresh;
	service.token = { access_token: 'synthetic', refresh_token: 'synthetic-refresh' };
	const initialToken = service.token;
	const stubbedHeaders = service.deviceHeaders;
	delete service.deviceHeaders;
	const webAuth = mediaDeps['./modules/module.crunchy-phone-auth'];
	const { api, domain } = mediaDeps['./modules/module.api-urls'];
	const originalCms = service.signedCms;
	const originalStoredRefresh = service.refreshStoredSession;
	service.refreshToken = Crunchy.prototype.refreshToken;
	cliArgs.debug = true;
	const runTsd = async (agent, bearer) => {
		const requests = [];
		let listed = false;
		const closeUrl = domain.cr_playback + '/v1/token/fixture-content/opaque%2Ffixture%2Btoken';
		service.signedCms = undefined;
		service.req = {
			argv: { debug: true },
			getData: async (url, options) => {
				assert.equal(options.headers.Authorization, 'Bearer ' + bearer);
				assert.equal(options.headers['User-Agent'], agent);
				if (url === api.cms_auth) {
					assert.equal(options.quietDebug, service.token.auth_type === 'android', 'preserve the existing per-client CMS debug setting');
				} else {
					assert.equal(options.traceHttp, true, 'standalone debug traces the list, close and verification');
					assert.equal(options.quietDebug, undefined, 'standalone keeps the existing verbose fetch dump');
				}
				const method = options.method ?? 'GET';
				requests.push([method, url]);
				if (url === api.cms_auth) return { ok: true, res: Response.json({ cms_web: { bucket: '/US/index', policy: 'p', signature: 's', key_pair_id: 'k' } }) };
				if (method === 'DELETE') return { ok: true, res: { status: 204 } };
				const items = listed ? [] : [{ contentId: 'fixture-content', token: 'opaque/fixture+token' }];
				listed = true;
				return { ok: true, res: Response.json({ items }) };
			}
		};
		process.exitCode = undefined;
		assert.equal(await service.cli(), true);
		assert.deepEqual(requests, [
			['GET', api.cms_auth],
			['GET', api.streaming_sessions],
			['DELETE', closeUrl],
			['GET', api.streaming_sessions]
		]);
	};
	const browserCases = ['chrome', 'firefox'].map((browserName) => {
		const profile = webAuth.webAuthProfile(browserName, 'darwin');
		return [{ auth_type: 'web', web_auth_profile: profile }, profile.userAgent];
	});
	for (const [identity, agent] of [
		[{ auth_type: 'device', device_user_agent: 'FixtureTV/1' }, 'FixtureTV/1'],
		[{ auth_type: 'android', device_user_agent: 'FixturePhone/1' }, 'FixturePhone/1'],
		...browserCases
	]) {
		const bearer = `fixture-${identity.auth_type}-${identity.web_auth_profile?.deviceType ?? 'device'}`;
		service.token = {
			...initialToken,
			...identity,
			account_id: 'fixture-account',
			device_id: 'fixture-device',
			expires: new Date(Date.now() + 60_000),
			access_token: bearer
		};
		await runTsd(agent, bearer);
	}
	const staleFirefox = webAuth.webAuthProfile('firefox', 'darwin');
	const refreshedBearer = 'fixture-refreshed-firefox';
	service.token = {
		...initialToken,
		auth_type: 'web',
		account_id: 'fixture-account',
		device_id: 'fixture-firefox-device',
		web_auth_profile: staleFirefox,
		expires: new Date(0),
		access_token: 'fixture-stale-firefox'
	};
	const staleToken = service.token;
	let refreshed = false;
	service.refreshStoredSession = async (previous, ifNeeded, options) => {
		assert.equal(previous, staleToken);
		assert.equal(ifNeeded, true);
		const session = { ...previous, access_token: refreshedBearer, expires: new Date(Date.now() + 60_000) };
		options.onProfile({ session });
		refreshed = true;
		return session;
	};
	await runTsd(staleFirefox.userAgent, refreshedBearer);
	assert(refreshed);
	assert.equal(service.token.auth_type, 'web');
	assert.equal(service.token.account_id, 'fixture-account');
	assert.equal(service.token.device_id, 'fixture-firefox-device');
	assert.deepEqual(service.token.web_auth_profile, staleFirefox);
	const deniedToken = service.token;
	let attemptedRefresh = false;
	let requestAfterDeniedRefresh = false;
	service.token = { ...deniedToken, expires: new Date(0) };
	const staleDeniedToken = service.token;
	service.refreshStoredSession = async (previous, ifNeeded) => {
		assert.equal(previous, staleDeniedToken);
		assert.equal(ifNeeded, true);
		attemptedRefresh = true;
		return undefined;
	};
	service.req = {
		argv: {},
		getData: async () => {
			requestAfterDeniedRefresh = true;
			throw Error('unexpected request after failed refresh');
		}
	};
	process.exitCode = undefined;
	assert.equal(await service.cli(), false);
	assert.equal(process.exitCode, 1);
	assert(attemptedRefresh);
	assert.equal(requestAfterDeniedRefresh, false);
	assert.equal(service.token, staleDeniedToken);
	process.exitCode = undefined;
	service.refreshStoredSession = originalStoredRefresh;
	service.signedCms = originalCms;
	service.refreshToken = savedRefresh;
	service.token = initialToken;
	service.deviceHeaders = stubbedHeaders;
	for (const [remaining, failure, expected] of [
		[0, false, true],
		[1, false, false],
		[0, true, false]
	]) {
		resetGlobal();
		let lists = 0,
			deletes = 0;
		service.req = {
			argv: {},
			getData: async (_target, options = {}) => {
				if (options.method === 'DELETE') {
					deletes++;
					return { ok: true, res: { status: 204 } };
				}
				lists++;
				if (lists === 2 && failure) return { ok: false };
				const items = lists === 1 ? [{ contentId: 'A', token: 'A' }] : Array.from({ length: remaining }, () => ({ contentId: 'B', token: 'B' }));
				return { ok: true, res: { json: async () => ({ items }) } };
			}
		};
		cliArgs = { tsd: true, tsdExplicit: true, dryRun: true, debug: true, dubLang: [], locale: 'en-US' };
		process.exitCode = undefined;
		assert.equal(await service.cli(), expected);
		assert.equal(lists, 2);
		assert.equal(deletes, 1);
		const summary = mediaLogs.find((line) => String(line[0]).startsWith('Closed 1 playback sessions.'));
		assert(summary && String(summary[0]).includes(`remaining: ${failure ? 'unknown' : remaining}`));
		assert.equal(process.exitCode, expected ? undefined : 1);
	}
	process.exitCode = undefined;
	for (const extra of [{ tsdExplicit: false }, { search: 'ab' }, { series: 'bad' }, { s: '' }, { _: ['unexpected'] }, { requestedActionOrSelector: true }, { all: true }]) {
		let called = false;
		service.req = {
			argv: {},
			getData: async () => {
				called = true;
				throw Error('unexpected reset');
			}
		};
		cliArgs = { tsd: true, tsdExplicit: true, dubLang: [], locale: 'en-US', ...extra };
		await service.cli();
		assert.equal(called, false);
	}
	service.req = saved;
	service.debug = false;
	process.exitCode = undefined;
}

{
	// The real serial series loop finishes muxing before the next episode reset.
	resetGlobal();
	const originalMux = service.muxStreams;
	let releaseMux,
		reachedMux,
		muxCount = 0;
	const firstMux = new Promise((resolve) => {
		reachedMux = resolve;
	});
	service.muxStreams = async () => {
		muxCount++;
		if (muxCount === 1) {
			reachedMux();
			await new Promise((resolve) => {
				releaseMux = resolve;
			});
		}
		return true;
	};
	service.logSeriesById = async () => {};
	service.downloadFromSeriesID = async () => ({ isOk: true, value: [mediaData, mediaData] });
	cliArgs = { ...mediaOptions, tsd: true, series: 'ABCDEFGHI', locale: 'en-US', requestedActionOrSelector: true };
	const batch = service.cli();
	await firstMux;
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 2);
	releaseMux();
	assert.equal(await batch, true);
	assert.equal(muxCount, 2);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 3);
	assert.equal(cliArgs.tsd, true);
	service.muxStreams = originalMux;
	delete service.logSeriesById;
	delete service.downloadFromSeriesID;
}

for (const [status, body, expected] of [
	[429, '{"error":4294,"reason":"Too many requests"}', true],
	[429, '{"error":4294,"reason":"Too many requests","token":"x"}', false],
	[429, '{"error":"4294","reason":"Too many requests"}', false],
	[429, '{"error":4294,"reason":"other"}', false],
	[429, '{', false],
	[503, '{"error":4294,"reason":"Too many requests"}', false]
])
	assert.equal(recoveryModule.isPlaybackRefusal(status, body), expected);
for (const body of ['{', '{"error":4294,"reason":"Too many requests","token":"x"}']) {
	resetGlobal({ playbackRefusals: { EN: 1 }, refusalBody: body });
	const budget = { used: false };
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, queueRecovery: budget, dryRun: true }), false);
	assert.equal(budget.used, false);
	assert(!mediaRequests.some((r) => r.target === 'https://api.example.test/sessions'));
}
resetGlobal({ playbackRefusals: { EN: 1 }, refusalRetryAfter: '61', capacityLimit: 2 });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, queueRecovery: { used: false }, dryRun: true }), false);
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 1);
resetGlobal({ playbackRefusals: { EN: 1 }, nonzeroVerification: true });
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: false }, dryRun: true }), false);
assert.equal(mediaRequests.filter((r) => r.target.includes('/video/play?queue=0')).length, 0);
{
	// The complete clear must precede fresh verification and a non-four allowance can admit a nonzero count.
	resetGlobal({ capacityLimit: 2 });
	const full = [
		{ contentId: 'old', token: 'old-token' },
		{ contentId: 'other', token: 'other-token' }
	];
	control.sessionSequence = [full, [{ contentId: 'new', token: 'new-token' }]];
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: false }, dryRun: true }), true);
	const operations = mediaRequests.filter(
		(r) =>
			r.target === 'https://api.example.test/sessions' ||
			r.target.endsWith('/old/old-token') ||
			r.target.endsWith('/other/other-token') ||
			r.target.includes('/video/play?queue=0')
	);
	assert.deepEqual(
		operations.slice(0, 5).map((r) => (r.target === 'https://api.example.test/sessions' ? 'list' : r.method === 'DELETE' ? 'delete' : 'acquire')),
		['list', 'delete', 'delete', 'list', 'acquire']
	);
}
{
	// A preflight clear owns the next complete group; an unchanged free refusal cannot replay blindly.
	resetGlobal({ playbackRefusals: { EN: 1 } });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: false }, dryRun: true }), false);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/video/play?queue=0')).length, 1);
}
{
	// A successful video subrequest does not release preflight ownership before dependent audio acquisition.
	resetGlobal({ audioRefusals: 1, distinctAudio: true });
	assert.equal(
		await service.downloadEpisode(mediaData, {
			...mediaOptions,
			keepAllVideos: true,
			vstream: 'androidtv',
			astream: 'legacyAudio',
			tsd: true,
			queueRecovery: { used: false },
			dryRun: true
		}),
		false
	);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/audio/play?queue=1')).length, 1);
}
{
	// An impossible server delay is rejected before clearing a full account.
	resetGlobal({ playbackRefusals: { EN: 1 }, refusalRetryAfter: '61', capacityLimit: 2 });
	control.sessionSequence = [
		[],
		[
			{ contentId: 'old', token: 'old-token' },
			{ contentId: 'other', token: 'other-token' }
		]
	];
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: false }, dryRun: true }), false);
	assert(!mediaRequests.some((r) => r.target.endsWith('/old/old-token')));
}
{
	// A spent-clear preflight that polls a full account must establish a known free slot.
	resetGlobal();
	control.sessionSequence = [[{ contentId: 'old', token: 'old-token' }], null];
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: true }, dryRun: true }), false);
	assert(!mediaRequests.some((r) => r.target.includes('/video/play?queue=0') || r.method === 'DELETE'));
}
{
	// Suspend the final DELETE and then verification, independently, to establish the barrier.
	resetGlobal({ capacityLimit: 2 });
	control.sessionSequence = [
		[
			{ contentId: 'old', token: 'old-token' },
			{ contentId: 'other', token: 'other-token' }
		],
		[]
	];
	let releaseDelete, releaseVerify, markDelete, markVerify;
	const deleteStarted = new Promise((resolve) => {
		markDelete = resolve;
	});
	const verifyStarted = new Promise((resolve) => {
		markVerify = resolve;
	});
	sessionBarrier = {
		delete: new Promise((resolve) => {
			releaseDelete = resolve;
		}),
		verify: new Promise((resolve) => {
			releaseVerify = resolve;
		}),
		deleteStarted: markDelete,
		verifyStarted: markVerify
	};
	const operation = service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: { used: false }, dryRun: true });
	await within(deleteStarted);
	assert.equal(mediaRequests.filter((r) => r.method === 'DELETE').length, 2);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 1);
	assert(!mediaRequests.some((r) => r.target.includes('/video/play?queue=0')));
	releaseDelete();
	await within(verifyStarted);
	assert(!mediaRequests.some((r) => r.target.includes('/video/play?queue=0')));
	releaseVerify();
	assert.equal(await within(operation), true);
	sessionBarrier = undefined;
}
{
	// Independent owned incidents restart their display sequence, but not the cumulative cap.
	resetGlobal({ playbackRefusals: { EN: 1, JA: 2 }, refusalRetryAfter: '10' });
	control.sessionSequence = [[{ contentId: 'old', token: 'old-token' }], [], [], [{ contentId: 'new', token: 'new-token' }], [], []];
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, discoveryTimmer: 0, tsd: true, queueRecovery: { used: false }, dryRun: true }), false);
	assert.deepEqual(
		indicatorWaits.filter((a) => a[0] && a[2] === 'playback').map((a) => [a[3], a[4]]),
		[
			[1, 2],
			[1, 2]
		]
	);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/JA/video/play?queue=0')).length, 2);
}
{
	// Two refusals within one owned incident show retry 1 then 2 when Retry-After authorizes replay.
	resetGlobal({ playbackRefusals: { EN: 2 }, refusalRetryAfter: '10' });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, discoveryTimmer: 0, tsd: true, queueRecovery: { used: false }, dryRun: true }), true);
	assert.deepEqual(
		indicatorWaits.filter((a) => a[0] && a[2] === 'playback').map((a) => [a[3], a[4]]),
		[
			[1, 2],
			[2, 2]
		]
	);
}
{
	// Successful download preparation is only a dependent subrequest, so the same owned incident keeps retry 2.
	resetGlobal({ playbackRefusals: { EN: 2 }, refusalRetryAfter: '10' });
	const partialResult = await service.downloadEpisode(mediaData, {
		...mediaOptions,
		discoveryTimmer: 0,
		vstream: 'android',
		astream: 'android',
		tsd: true,
		queueRecovery: { used: false },
		dryRun: true
	});
	assert.equal(partialResult, true);
	assert.deepEqual(
		indicatorWaits.filter((a) => a[0] && a[2] === 'playback').map((a) => [a[3], a[4]]),
		[
			[1, 2],
			[2, 2]
		]
	);
	assert(mediaRequests.filter((r) => r.target.includes('/EN/phone/download')).length >= 3);
}
{
	// Precreated scheduler reports a two-retry maximum after full-slot polling without a clear.
	resetGlobal({ playbackRefusals: { EN: 1 }, refusalRetryAfter: '10' });
	control.sessionSequence = [[{ contentId: 'old', token: 'old-token' }], [], []];
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, discoveryTimmer: 0, tsd: true, queueRecovery: { used: true }, dryRun: true }), true);
	assert.deepEqual(
		indicatorWaits.filter((a) => a[0] && a[2] === 'playback').map((a) => [a[3], a[4]]),
		[[1, 2]]
	);
}
resetGlobal({ downloadRefusals: 1, failRecoveryClose: true });
assert.equal(
	await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio', tsd: false, queueRecovery: { used: false } }),
	false
);
assert(!mediaRequests.some((r) => r.target === 'https://api.example.test/sessions'));

{
	// Both known tokens get one close attempt even when the first fails; the finalizer must not replay either DELETE.
	resetGlobal({ audioRefusals: 1, failRecoveryClose: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio', tsd: false }), false);
	assert.equal(mediaRequests.filter((r) => r.method === 'DELETE' && r.target.endsWith('/EN/token-EN-1')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.method === 'DELETE' && r.target.endsWith('/EN/download-EN-1')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 0);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/audio/play?queue=1')).length, 1);
}
{
	// Both playback tokens remain live until finalization. A failed video close must not skip the audio close.
	resetGlobal({ distinctAudio: true, failRecoveryClose: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'androidtv', astream: 'legacyAudio', dryRun: true }), false);
	assert.equal(peakTokens, 2);
	assert(mediaRequests.findIndex((r) => r.target.includes('/EN/audio/play?queue=1')) < mediaRequests.findIndex((r) => r.method === 'DELETE'));
	assert.equal(mediaRequests.filter((r) => r.method === 'DELETE' && r.target.endsWith('/EN/token-EN-1')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.method === 'DELETE' && r.target.endsWith('/EN/token-EN-audio')).length, 1);
	assert.equal(downloads.length, 0);
	assert.equal(muxCalls.length, 0);
	assert.equal(archiveWrites.length, 0);
}
{
	// Direct requested-version preflight reuses the existing validated Android benefits response.
	resetGlobal({ capacityLimit: 2 });
	await service.downloadMediaList(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio', tsd: true, dryRun: true });
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/me').length, 1);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/subs/v1/subscriptions/')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 1);
	assert(mediaRequests.some((r) => r.target.includes('/EN/video/play?queue=0')));
}

{
	const originalEpisode = service.downloadEpisode;
	const budget = { used: false };
	service.commandRecovery = budget;
	service.logSeriesById = async () => {};
	for (const [count, enabled] of [
		[4, true],
		[5, true],
		[5, false]
	]) {
		const seen = [];
		service.downloadFromSeriesID = async () => ({ isOk: true, value: Array.from({ length: count }, () => mediaData) });
		service.downloadEpisode = async (_item, options) => {
			seen.push(options.queueRecovery);
			return true;
		};
		cliArgs = { ...mediaOptions, tsd: enabled, series: 'ABCDEFGHI', locale: 'en-US', requestedActionOrSelector: true };
		assert.equal(await service.cli(), true);
		assert.equal(seen.length, count);
		assert(seen.every((entry) => entry === budget));
	}
	service.downloadEpisode = originalEpisode;
	delete service.downloadFromSeriesID;
	delete service.logSeriesById;
	delete service.commandRecovery;
}

{
	// Manifest and acquisition retries consume the same three-stage budget.
	const f = testClock();
	let enManifest = 0,
		jaAcquire = 0,
		closes = 0;
	const stages = [];
	const result = await discoverVideoCandidates({
		sources,
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		recoveryBudget: { used: false },
		onWaiting: (retry, _ms, kind, playbackRetry) => {
			if (retry) stages.push([retry, kind, playbackRetry]);
		},
		recover: async (attempt, pace, _signal, headers, refusedAt) => {
			await pace.waitPlayback(headers, attempt, refusedAt);
			return true;
		},
		acquire: async (source) => {
			if (source.guid === 'JA' && jaAcquire++ < 2) throw new recoveryModule.PlaybackRefusal(new Headers(), 'video');
			return { token: source.guid, url: `https://example.test/static/${source.guid}/clean/dash/manifest.mpd` };
		},
		close: async () => {
			closes++;
			return true;
		},
		req: {
			getData: async (url) => {
				if (url.includes('/EN/') && !url.includes('/0/clean/') && !url.includes('/1/clean/') && enManifest++ === 0)
					return { ok: false, res: new Response('', { status: 429 }) };
				if (url.includes('/0/clean/') || url.includes('/1/clean/')) return { ok: false, res: new Response('', { status: 404 }) };
				return { ok: true, res: new Response(xml(url.includes('/JA/') ? 'JA' : 'EN')) };
			}
		}
	});
	assert.equal(result.status, 'ok');
	assert.equal(result.entries.length, 2);
	assert.equal(jaAcquire, 3);
	assert.equal(closes, 2);
	assert.deepEqual(
		stages.map((x) => [x[0], x[1], x[2]]),
		[
			[1, 'manifest', 0],
			[2, 'playback', 1],
			[3, 'playback', 2]
		]
	);
	assert(f.waits.includes(1000) && f.waits.includes(10000) && f.waits.includes(30000));
}
{
	const f = testClock();
	const abort = new AbortController();
	f.clock.sleep = async () => {
		abort.abort();
		throw Error('discovery cancelled');
	};
	let acquires = 0,
		resets = 0;
	const result = await discoverVideoCandidates({
		sources: [sources[0]],
		requested: ['EN'],
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		clock: f.clock,
		signal: abort.signal,
		recoveryBudget: { used: false },
		recover: async (attempt, pace, _signal, headers, refusedAt) => {
			await pace.waitPlayback(headers, attempt, refusedAt);
			resets++;
			return true;
		},
		acquire: async () => {
			acquires++;
			throw new recoveryModule.PlaybackRefusal(new Headers(), 'video');
		},
		close: async () => true,
		req: {}
	});
	assert.equal(result.status, 'unsafe');
	assert.equal(acquires, 1);
	assert.equal(resets, 0);
}

{
	resetGlobal({ playbackRefusals: { JA: 3 }, capacityLimit: 2 });
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, dryRun: true }), true);
	assert(fakeNow - before >= 100000 && fakeNow - before <= 107000, `three waits with pacing credit: ${fakeNow - before}`);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
}
{
	resetGlobal({ playbackRefusals: { EN: 1 }, refusalTransportError: true, capacityLimit: 2 });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, dryRun: true }), false);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 0, 'transport error with a 429 body is not replayed');
	resetGlobal({ downloadUnknown: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio' }), false);
	assert.equal(downloads.length, 0);
	assert.equal(muxCalls.length, 0);
	resetGlobal({ downloadErrorStatus: true });
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio' }), false);
	assert.equal(downloads.length, 0);
}

{
	// Playback ordinal belongs to discovery, even when separate sources refuse.
	resetGlobal({ playbackRefusals: { EN: 1, JA: 1 }, capacityLimit: 2 });
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, dryRun: true }), true);
	assert(fakeNow - before >= 40000 && fakeNow - before < 46000);
}
{
	// A late full result cannot spend the one clear on the third discovery replay.
	resetGlobal({ playbackRefusals: { JA: 3 } });
	control.sessionSequence = [[], [], [], [{ contentId: 'old', token: 'old-token' }]];
	const budget = { used: false };
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: budget, dryRun: true }), false);
	assert.equal(budget.used, false);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
}
{
	// Unknown during polling does not restart its deadline on a later refusal.
	resetGlobal({ playbackRefusals: { EN: 2 } });
	control.sessionSequence = [[{ contentId: 'old', token: 'old-token' }], null, [{ contentId: 'old', token: 'old-token' }]];
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, dryRun: true }), false);
	assert(fakeNow - before >= 60000 && fakeNow - before < 63000, `slot interval restarted: ${fakeNow - before}`);
}
// Exact 4294 permits one incident and resumes the failing discovery source only.
for (const failures of [1, 2, 3]) {
	resetGlobal({ playbackRefusals: { JA: failures } });
	const budget = { used: false };
	const result = await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: budget, dryRun: true });
	assert.equal(result, failures < 3);
	assert.equal(budget.used, true);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, failures === 1 ? 3 : 4);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 1);
	const playbackEvents = mediaRequests.filter((r) => r.target.includes('/video/play?queue=0'));
	assert.equal(playbackEvents.filter((r) => r.target.includes('/EN/')).length, failures === 3 ? 1 : 2);
	assert.equal(playbackEvents.filter((r) => r.target.includes('/JA/')).length, failures === 3 ? 3 : failures + 2);
}
resetGlobal({ benefitDelayMs: 120000, distinctAudio: true });
const freshWindowResult = await service.downloadEpisode(mediaData, {
	...mediaOptions,
	tsd: false,
	queueRecovery: { used: false },
	vstream: 'android',
	astream: 'legacyAudio',
	dryRun: true
});
assert.equal(freshWindowResult, true, 'execution deadline starts after unrelated pre-acquisition metadata');
resetGlobal({ playbackRefusals: { JA: 1 }, refusalAfter: 2 });
const executionBudget = { used: false };
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: executionBudget }), true);
assert.equal(executionBudget.used, true);
assert.equal(downloads.length, 2);
assert.equal(muxCalls.length, 1);
assert.equal(archiveWrites.length, 1);
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 3);

for (const failures of [2, 3]) {
	resetGlobal({ playbackRefusals: { JA: failures }, refusalAfter: 2 });
	const budget = { used: false };
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: budget }), failures === 2);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 4);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/JA/video/play?queue=0')).length, 4);
	assert.equal(muxCalls.length, failures === 2 ? 1 : 0);
}
resetGlobal({ audioRefusals: 1, distinctAudio: true });
const audioBudget = { used: false };
assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, vstream: 'androidtv', astream: 'legacyAudio', tsd: true, queueRecovery: audioBudget }), true);
assert.equal(audioBudget.used, true);
assert.equal(downloads.length, 2);
assert.equal(muxCalls.length, 1);
assert.equal(archiveWrites.length, 1);
const ownCloseIndex = mediaRequests.findIndex((r) => r.target.endsWith('/EN/token-EN-4'));
const resetIndex = mediaRequests.findLastIndex((r) => r.target === 'https://api.example.test/sessions');
assert(ownCloseIndex >= 0 && ownCloseIndex < resetIndex);
assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/audio/play?queue=1')).length, 2);
resetGlobal({ playbackRefusals: { JA: 1 }, refusalAfter: 1 });
const laterDubBudget = { used: false };
assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, keepAllVideos: true, tsd: true, queueRecovery: laterDubBudget }), true);
assert.equal(laterDubBudget.used, true);
assert.equal(muxCalls.length, 1);
assert.equal(archiveWrites.length, 1);
assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/video/play?queue=0')).length, 1);
assert.equal(mediaRequests.filter((r) => r.target.includes('/JA/video/play?queue=0')).length, 2);
assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 3);

{
	const entitlement = recoveryModule.concurrentStreamLimit;
	assert.equal(entitlement({ items: [{ benefit: 'concurrent_streams.4' }, { benefit: 'concurrent_streams.4' }] }), 4);
	for (const items of [
		[],
		[{ benefit: 'concurrent_streams.0' }],
		[{ benefit: 'concurrent_streams.x' }],
		[{ benefit: 'concurrent_streams.1' }, { benefit: 'concurrent_streams.2' }]
	])
		assert.equal(entitlement({ items }), undefined);
	assert.equal(
		recoveryModule.playbackSessions({
			items: [
				{ contentId: 'a', token: 'b' },
				{ contentId: 'a', token: 'b' }
			]
		}).length,
		1
	);
	assert.equal(recoveryModule.playbackSessions({ items: [{ contentId: 'a' }] }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [{ contentId: '.', token: 't' }] }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [{ contentId: 'a', token: '..' }] }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [], total: 1 }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [], next: 'more' }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [], has_more: true }), undefined);
	assert.equal(recoveryModule.playbackSessions({ items: [], pagination: { next: 'more' } }), undefined);
}
{
	// One-episode free capacity is checked without deleting; the same applies to multiple dubs.
	resetGlobal({ capacityLimit: 2 });
	const budget = { used: false };
	assert.equal(await service.downloadEpisode(multiDubData, { ...mediaOptions, keepAllVideos: true, tsd: true, queueRecovery: budget, dryRun: true }), true);
	assert.equal(budget.used, false);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 1);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
}
{
	// A spent command budget waits for a free slot without a second account-wide clear.
	resetGlobal();
	const full = [{ contentId: 'old', token: 'old-token' }];
	control.sessionSequence = [full, []];
	const budget = { used: true };
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: budget, dryRun: true }), true);
	assert(fakeNow - before >= 5000);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
}
{
	// No-TSD success has no proactive capacity request; an exact refusal polls a full account.
	resetGlobal({ playbackRefusals: { EN: 1 } });
	const full = [{ contentId: 'old', token: 'old-token' }];
	control.sessionSequence = [full, []];
	const before = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, queueRecovery: { used: false }, dryRun: true }), true);
	assert(fakeNow - before >= 5000);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
	assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 2);
	resetGlobal({ playbackRefusals: { EN: 1 } });
	const expiredAt = fakeNow;
	assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: false, queueRecovery: { used: false }, dryRun: true }), false);
	assert(fakeNow - expiredAt >= 60000 && fakeNow - expiredAt < 63000);
	assert.equal(mediaRequests.filter((r) => r.target.includes('/EN/video/play?queue=0')).length, 1);
	assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
}
{
	// Missing or conflicting entitlement is unknown; no account reset is authorized.
	for (const benefitsPayload of [{ items: [] }, { items: [{ benefit: 'concurrent_streams.1' }, { benefit: 'concurrent_streams.2' }] }]) {
		resetGlobal({ benefitsPayload });
		const budget = { used: false };
		assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, tsd: true, queueRecovery: budget, dryRun: true }), true);
		assert.equal(budget.used, false);
		assert.equal(mediaRequests.filter((r) => r.target.endsWith('/old/old-token')).length, 0);
	}
}
{
	const f = testClock();
	const pace = new scheduler.DiscoveryScheduler(8, f.clock, undefined, undefined, 0);
	f.advance(89999);
	await pace.playbackSleep(60000);
	assert.equal(pace.remaining(), 1);
	f.advance(2);
	await assert.rejects(pace.playbackSleep(1), /deadline/, 'expired work cannot be revived by a later sleep');
	const g = testClock();
	const ordinary = new scheduler.DiscoveryScheduler(8, g.clock, undefined, undefined, 0);
	for (let i = 1; i <= 3; i++) {
		ordinary.reservePlaybackRetry();
		await ordinary.waitPlayback(new Headers(), i);
	}
	assert.deepEqual(g.waits, [10000, 30000, 60000]);
	assert.equal(ordinary.remaining(), 90000);
	await assert.rejects(ordinary.playbackSleep(21000), /required 21s; 20s remaining of the 120s allowance/);
	const diagnostic = testClock();
	const bounded = new scheduler.DiscoveryScheduler(8, diagnostic.clock);
	await assert.rejects(bounded.waitPlayback(new Headers({ 'Retry-After': '61' }), 1), /server Retry-After requested 61s; maximum 60s per wait/);
	await assert.rejects(bounded.waitServerDelay(new Headers({ 'Retry-After': '70' }), 0), /server Retry-After requested 70s; maximum 60s per wait/);
	await assert.rejects(bounded.waitPlayback(new Headers({ 'Retry-After': '9'.repeat(400) }), 1), /more than 60s \(too large to represent\)/);
	await assert.rejects(bounded.waitPlayback(new Headers(), 4), /invalid retry ordinal/);
	assert.deepEqual(diagnostic.waits, [], 'invalid waits never sleep');
	const exhausted = new scheduler.DiscoveryScheduler(8, diagnostic.clock, undefined, undefined, 0, { started: 0, creditedSleep: 0, admittedSleep: 115000 });
	await assert.rejects(exhausted.waitPlayback(new Headers(), 1), /required 10s; 5s remaining of the 120s allowance/);
	assert.deepEqual(diagnostic.waits, [], 'exhausted allowance never sleeps');
	const h = testClock();
	const paced = new scheduler.DiscoveryScheduler(16, h.clock, undefined, undefined, 70000);
	for (let i = 0; i < 8; i++) await paced.dispatch();
	await assert.rejects(paced.dispatch(false, 60000), /slot wait timed out/);
	assert.equal(h.clock.now(), 60000);
}

{
	// An observed header is informational even when the refusal body is ineligible.
	const dir = statusFixtureDir('status-fixture-');
	try {
		fs.mkdirSync(path.join(dir, 'config'));
		mediaDeps['./modules/module.cfg-loader'].cfgDir = path.join(dir, 'config');
		service.token.account_id = 'synthetic-account';
		const binding = statusModule.accountBinding('synthetic-account');
		const directory = path.join(dir, 'config');
		const early = new Response('', { status: 429, headers: { 'Retry-After': '120' } });
		statusModule.observePlaybackWait(directory, binding, early, 1000);
		statusModule.observePlaybackWait(directory, binding, new Response('', { status: 429, headers: { 'Retry-After': '5' } }), 2000);
		assert.equal(statusModule.readPlaybackWait(directory, binding).deadline, 121000);
		statusModule.observePlaybackWait(directory, binding, new Response('', { status: 429, headers: { 'Retry-After': '5' } }), 122000);
		assert.equal(statusModule.readPlaybackWait(directory, binding).observed, 122000, 'expired longer record can be replaced');
		assert.equal(statusModule.readPlaybackWait(directory, binding).deadline, 127000);

		assert.equal(statusModule.readPlaybackWait(directory, statusModule.accountBinding('different')), undefined);
		assert.equal(fs.statSync(path.join(directory, 'cr_playback_status.json')).mode & 0o777, 0o600);
		assert(!fs.readFileSync(path.join(directory, 'cr_playback_status.json'), 'utf8').includes('synthetic-account'));
		statusModule.observePlaybackWait('/missing/path', binding, early, 1000);
		fs.writeFileSync(path.join(directory, 'cr_playback_status.json'), '{invalid');
		assert.equal(statusModule.readPlaybackWait(directory, binding), undefined);
		resetGlobal({ playbackRefusals: { EN: 1 }, refusalBody: '{partial', refusalRetryAfter: '61' });
		assert.equal(await service.downloadEpisode(mediaData, { ...mediaOptions, qall: false, dryRun: true }), false);
		const record = statusModule.readPlaybackWait(directory, binding);
		assert(record && record.deadline - record.observed === 61000);
		assert.equal(mediaRequests.filter((r) => r.target === 'https://api.example.test/sessions').length, 0);
		fs.unlinkSync(path.join(directory, 'cr_playback_status.json'));
		resetGlobal({ downloadRefusals: 1, refusalRetryAfter: '61' });
		await service.downloadEpisode(mediaData, { ...mediaOptions, keepAllVideos: true, vstream: 'android', astream: 'legacyAudio', dryRun: true });
		const downloadRecord = statusModule.readPlaybackWait(directory, binding);
		assert(downloadRecord && downloadRecord.deadline - downloadRecord.observed === 61000);
	} finally {
		delete service.token.account_id;
		mediaDeps['./modules/module.cfg-loader'].cfgDir = undefined;
		removeFixture(dir);
	}
}
{
	// Read-only status keeps partial account data, reports a current 429, and always stops the indicator.
	const originalReq = service.req,
		originalToken = service.token,
		originalArgs = cliArgs;
	const originalRefresh = service.refreshToken;
	const originalStatusNow = statusNow;
	statusNow = new Date(2026, 10, 16, 12, 0, 0, 250).getTime();
	const dir = statusFixtureDir('status-output-');
	try {
		fs.mkdirSync(path.join(dir, 'config'));
		mediaDeps['./modules/module.cfg-loader'].cfgDir = path.join(dir, 'config');
		statusModule.observePlaybackWait(
			path.join(dir, 'config'),
			statusModule.accountBinding('status-account'),
			new Response('', { status: 429, headers: { 'Retry-After': '1' } }),
			statusNow - 5000
		);
		resetGlobal();
		service.token = { access_token: 'synthetic', refresh_token: 'synthetic', account_id: 'status-account' };
		cliArgs = { checkStatus: true, debug: false };
		const calls = [];
		service.req = {
			argv: {},
			getData: async (target, options) => {
				calls.push({ target, method: options.method });
				let res;
				if (target === 'https://api.example.test/me') res = new Response(JSON.stringify({ external_id: 'synthetic' }));
				else if (target.includes('/benefits')) res = new Response(JSON.stringify({ items: [{ benefit: 'concurrent_streams.4' }] }));
				else res = new Response('', { status: 429, headers: { 'Retry-After': '476' } });
				options.onResponse?.(res);
				return { ok: res.ok, res };
			}
		};
		const starts = indicatorStarts,
			stops = indicatorStops;
		assert.equal(await service.cli(), false);
		assert.equal(indicatorStarts - starts, 1);
		assert.equal(indicatorStops - stops, 1);
		assert(mediaLogs.some((entry) => String(entry[0]).includes('allowance: 4')));
		assert(mediaLogs.some((entry) => String(entry[0]).includes('sessions: unknown')));
		assert(mediaLogs.some((entry) => String(entry[0]).includes('Retry-After 07:56')));
		const elapsedStatus = mediaLogs.find((entry) => String(entry[0]).includes('playback wait elapsed'));
		assert.equal(String(elapsedStatus?.[0]), 'Last observed playback wait elapsed; current playback is unverified.');
		assert(!String(elapsedStatus?.[0]).includes('T') && !String(elapsedStatus?.[0]).includes('Z'));
		assert(calls.every((call) => !call.method && !call.target.includes('/play')));
		assert.equal(calls.length, 3);
		const stored = mediaDeps['./modules/module.account-rate-limits'];
		const sessionScope = { provider: 'cr', scope: 'sessions' };
		const wait = stored.readRateLimit(path.join(dir, 'config'), 'status-account', sessionScope);
		assert.equal(wait.retryAt - wait.observed, 476_000);
		assert.equal(stored.readRateLimit(path.join(dir, 'config'), 'different-account', sessionScope), undefined);
		const observed = statusNow;
		const binding = statusModule.accountBinding('status-account');
		statusModule.observePlaybackWait(path.join(dir, 'config'), binding, new Response('', { status: 429, headers: { 'Retry-After': '61' } }), observed);
		const activeWait = statusModule.readPlaybackWait(path.join(dir, 'config'), binding);
		assert(activeWait);
		mediaLogs.length = 0;
		cliArgs = { checkStatus: true, debug: true };
		assert.equal(await service.cli(), false);
		const activeStatus = mediaLogs.map((entry) => String(entry[0])).find((line) => line.includes('Earliest suggested retry'));
		assert(activeStatus);
		assert(activeStatus.includes(`Earliest suggested retry (local time): ${statusModule.formatLocalRetryTime(activeWait.deadline)}`));
		assert(activeStatus.includes('Last observed playback wait: 01:01 remaining.'));
		assert(mediaLogs.some((entry) => String(entry[0]).includes('[DEBUG] Status sessions: HTTP 429, Retry-After 07:56')));
		assert(!activeStatus.includes('T') && !activeStatus.includes('Z'));
		service.req.getData = async (target) => {
			if (target === 'https://api.example.test/me') return { ok: false };
			assert.equal(target, 'https://api.example.test/sessions');
			return { ok: true, res: new Response(JSON.stringify({ items: [] })) };
		};
		mediaLogs.length = 0;
		assert.equal(await service.cli(), false);
		assert(mediaLogs.some((entry) => String(entry[0]).includes('allowance: unknown')));
		assert(mediaLogs.some((entry) => String(entry[0]).includes('sessions: 0')));
		assert(mediaLogs.some(([s]) => /Last sessions HTTP 429:.*retry in \d+s/.test(s)));
		const latestHint = stored.readRateLimit(path.join(dir, 'config'), 'status-account', sessionScope);
		service.req.getData = async (target) => {
			const isSessions = target === 'https://api.example.test/sessions';
			const res = new Response('', { status: 429, headers: isSessions ? {} : { 'Retry-After': '90' } });
			return { ok: false, error: { res } };
		};
		mediaLogs.length = 0;
		assert.equal(await service.cli(), false);
		assert(mediaLogs.some(([s]) => /Status sessions.*saved retry in \d+s/.test(s)));
		assert(mediaLogs.some(([s]) => /Status account.*Retry-After 01:30/.test(s)));
		assert.equal(stored.readRateLimit(path.join(dir, 'config'), 'status-account', sessionScope).retryAt, latestHint.retryAt);
		const refreshBeforeFailure = service.refreshToken;
		service.refreshToken = async () => false;
		service.req.getData = async () => assert.fail('A failed refresh must stop the live snapshot');
		mediaLogs.length = 0;
		assert.equal(await service.cli(), false);
		assert(mediaLogs.some(([s]) => /Last sessions HTTP 429:.*retry in \d+s/.test(s)));
		assert(mediaLogs.some(([s]) => s.includes('Last observed playback wait:')));
		service.refreshToken = refreshBeforeFailure;
		const knownOwner = service.token;
		const olderTv = {
			auth_type: 'device',
			access_token: 'fixture-old-status-tv',
			refresh_token: 'fixture-status-refresh',
			device_id: 'fixture-status-device',
			expires: new Date(4e12)
		};
		for (const { deviceId, replacementDeviceId, sameDevice } of [
			{ deviceId: olderTv.device_id, replacementDeviceId: olderTv.device_id, sameDevice: true },
			{ deviceId: olderTv.device_id, replacementDeviceId: 'fixture-other-device', sameDevice: false },
			{ deviceId: undefined, replacementDeviceId: undefined, sameDevice: false }
		]) {
			service.token = { ...olderTv, device_id: deviceId };
			service.refreshToken = async () => {
				service.token = { ...olderTv, device_id: replacementDeviceId, access_token: 'fixture-renewed-status-tv', account_id: 'status-account' };
				return false;
			};
			mediaLogs.length = 0;
			assert.equal(await service.cli(), false);
			assert.equal(
				mediaLogs.some(([line]) => String(line).includes('Last observed playback wait:')),
				sameDevice
			);
			assert.equal(
				mediaLogs.some(([line]) => String(line).includes('Playback wait history is unavailable')),
				!sameDevice
			);
		}
		const storedRefresh = service.refreshStoredSession;
		const cmsBeforeFailure = service.signedCms;
		try {
			const configDir = path.join(dir, 'config');
			const cmsScope = { provider: 'cr', scope: 'cms-androidtv' };
			const profileScope = { provider: 'cr', scope: 'profile-androidtv' };
			stored.observeRateLimit(configDir, 'status-account', profileScope, new Response(null, { status: 429, headers: { 'Retry-After': '91' } }));
			service.refreshToken = Crunchy.prototype.refreshToken;
			service.refreshStoredSession = async (previous) => {
				assert.equal(previous.device_id, olderTv.device_id);
				return { ...olderTv, access_token: 'fixture-renewed-status-tv', account_id: 'status-account' };
			};
			for (const cmsStatus of [429, 503]) {
				service.token = { ...olderTv, expires: new Date(0) };
				const reads = [];
				service.req.getData = async (target, options) => {
					reads.push(target);
					assert.equal(options.headers.Authorization, 'Bearer fixture-renewed-status-tv');
					if (target === 'https://api.example.test/profile') return { ok: true, res: Response.json({ account_id: 'status-account' }) };
					assert.equal(target, 'https://api.example.test/cms-auth');
					return { ok: false, res: new Response(null, { status: cmsStatus, headers: { 'Retry-After': '20' } }) };
				};
				mediaLogs.length = 0;
				assert.equal(await service.cli(), false);
				assert.deepEqual(reads, ['https://api.example.test/profile', 'https://api.example.test/cms-auth']);
				const live = mediaLogs.filter(([line]) => String(line).includes('Crunchyroll authentication rate limited (HTTP 429). Retry-After: 20s.'));
				assert.equal(live.length, cmsStatus === 429 ? 1 : 0);
				assert.equal(
					mediaLogs.some(([line]) => String(line).startsWith('Last cms-androidtv HTTP 429:')),
					cmsStatus !== 429,
					'status shows CMS history only when it did not already report a live CMS refusal'
				);
				assert(
					mediaLogs.some(([line]) => String(line).startsWith('Last profile-androidtv HTTP 429:')),
					'other scopes keep their historical observations'
				);
				assert(mediaLogs.some(([line]) => String(line).includes('Last observed playback wait: 01:01 remaining.')));
				const cmsWait = stored.readRateLimit(configDir, 'status-account', cmsScope);
				assert.equal(cmsWait?.retryAt - cmsWait?.observed, 20_000, 'the CMS refusal stays cached for later commands');
			}
		} finally {
			service.refreshStoredSession = storedRefresh;
			service.signedCms = cmsBeforeFailure;
		}
		service.refreshToken = refreshBeforeFailure;
		service.token = olderTv;
		for (const { profile, status, message } of [
			{ profile: { account_id: 'status-account' }, status: 200, message: 'Last observed playback wait: 01:01 remaining.' },
			{ profile: { account_id: 'different-account' }, status: 200, message: 'No recorded playback wait' },
			{ profile: { username: 'fixture-profile' }, status: 200, message: 'Playback wait history is unavailable' },
			{ profile: {}, status: 429, message: 'Playback wait history is unavailable' }
		]) {
			mediaLogs.length = 0;
			const reads = [];
			service.req.getData = async (target, options) => {
				assert.equal(options.headers.Authorization, 'Bearer ' + olderTv.access_token);
				assert.equal(options.method, undefined, 'status only reads');
				reads.push(target);
				if (target === 'https://api.example.test/profile') {
					assert.equal(options.requireHttp2, true);
					return { ok: status === 200, res: Response.json(profile, { status }) };
				}
				if (target === 'https://api.example.test/me') return { ok: true, res: Response.json({ external_id: 'synthetic' }) };
				if (target.includes('/benefits')) return { ok: true, res: Response.json({ items: [{ benefit: 'concurrent_streams.4' }] }) };
				assert.equal(target, 'https://api.example.test/sessions');
				return { ok: true, res: Response.json({ items: [] }) };
			};
			assert.equal(await service.cli(), status === 200);
			assert(
				mediaLogs.some(([line]) => String(line).includes(message)),
				message
			);
			assert.equal(
				mediaLogs.some(([line]) => String(line).includes('Last observed playback wait:')),
				profile.account_id === 'status-account'
			);
			assert.equal(reads[0], 'https://api.example.test/profile');
			assert.equal(reads.length, status === 200 ? 4 : 1);
			assert.equal(olderTv.account_id, undefined, 'status must keep the saved sign-in untouched');
		}
		service.token = knownOwner;
		let pendingStart;
		const started = new Promise((resolve) => {
			pendingStart = resolve;
		});
		service.req.getData = async (_target, options) => {
			pendingStart();
			return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }));
		};
		const cancelled = service.cli();
		await started;
		process.emit('SIGINT');
		assert.equal(await cancelled, false);
		assert.equal(indicatorStarts - starts, indicatorStops - stops);
		let finishLate,
			count = 0;
		service.req.getData = async () => {
			count++;
			return new Promise((resolve) => {
				finishLate = resolve;
			});
		};
		const timers = boundedTimers;
		fastTimers = true;
		assert.equal(await service.cli(), false);
		fastTimers = false;
		assert.equal(boundedTimers - timers, 1, 'one deadline bounds the whole snapshot');
		finishLate({ ok: true, res: new Response(JSON.stringify({ external_id: 'late' })) });
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(count, 1, 'late completion starts no new status request');
		assert.equal(indicatorStarts - starts, indicatorStops - stops);
	} finally {
		fastTimers = false;
		service.req = originalReq;
		service.token = originalToken;
		service.refreshToken = originalRefresh;
		statusNow = originalStatusNow;
		cliArgs = originalArgs;
		mediaDeps['./modules/module.cfg-loader'].cfgDir = undefined;
		removeFixture(dir);
	}
}
{
	// Read-only config does not create media directories; normal setup retains its existing creation.
	let created = 0;
	const cfg = compile(
		'modules/module.cfg-loader.ts',
		{
			'./module.log-mask': { registerLogCredentials() {} },
			'./module.working-dir': { applicationDir: '/synthetic', workingDir: '/synthetic', cfgDir: '/synthetic/config', ensureDataRoot() {} },
			'./module.crunchy-session-store': mediaDeps['./modules/module.crunchy-session-store'],
			'./module.args': {},
			'./module.cli-config-migration': { prepareCliDefaultsAt() {} },
			fs: {
				existsSync: () => false,
				mkdirSync: () => {
					created++;
				}
			},
			'./log': { console: mediaLogger }
		},
		{ __dirname: path.join(root, 'modules'), process: { env: { contentDirectory: '/synthetic' } } }
	);
	cfg.loadCfg(true);
	assert.equal(created, 0);
	cfg.loadCfg();
	assert.equal(created, 1);
	const ignored = require('ignore')().add(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'));
	assert(ignored.ignores('config/cr_playback_status.json'));
	assert(ignored.ignores('config/cr_playback_status.json.synthetic.tmp'));
	assert(fs.readFileSync(path.join(root, 'tsc.ts'), 'utf8').includes("'./config/cr_playback_status.json*'"));
	const builder = fs.readFileSync(path.join(root, 'modules/build.ts'), 'utf8');
	assert(!builder.includes("copyFileSync('./config/cr_playback_status"));
}
{
	const previous = { request: service.req, token: service.token, cms: service.signedCms, loader: mediaDeps['./modules/module.cfg-loader'].loadCRSessions };
	const tv = { auth_type: 'device', device_id: 'test-tv', account_id: 'same-account', access_token: 'fake-tv-bearer', refresh_token: 'fake-tv-refresh', expires: new Date(4e12) };
	const phone = {
		auth_type: 'android',
		device_id: 'test-phone',
		device_user_agent: 'SyntheticAndroidPhone/1',
		account_id: 'same-account',
		access_token: 'fake-phone-bearer',
		refresh_token: 'fake-phone-refresh',
		expires: new Date(4e12)
	};
	const manifest = 'https://cr-play-service.prd.crunchyrollsvc.com/fixture.mpd';
	const observed = [];
	const hlsMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\n720.m3u8\n';
	let tvManifest = mediaMpd('EN', 'current');
	let nextTvManifest;
	const optionalManifest = 'https://cr-play-service.prd.crunchyrollsvc.com/optional.mpd';
	let optionalStartsAsDash = false;
	let failCleanup = false;
	let reject;
	let legacyTransition = false;
	let legacyReturnsDash = false;
	let videoOnlyExtras = false;
	let legacyAcquisitions = 0;
	const legacyManifest = 'https://cr-play-service.prd.crunchyrollsvc.com/v2/manifest/JA/static/majin/JA/clean/cenc/dash/manifest.mpd';
	const returnedManifest = 'https://cr-play-service.prd.crunchyrollsvc.com/returned.m3u8';
	try {
		resetGlobal();
		mediaDeps['./modules/module.cfg-loader'].loadCRSessions = () => ({ sessions: { androidtv: tv, android: phone } });
		service.token = tv;
		service.signedCms = { bucket: '/US/index', policy: 'p', signature: 's', key_pair_id: 'k' };
		service.req = {
			argv: { debug: false },
			async getData(url, options = {}) {
				observed.push({ url, method: options.method, bearer: options.headers?.Authorization });
				if (url === 'https://api.example.test/profile') return { ok: true, res: Response.json({ username: 'fixture-user', account_id: 'same-account' }) };
				if (options.method === 'DELETE') return { ok: !failCleanup, res: new Response(null, { status: failCleanup ? 503 : 204 }) };
				if (options.method === 'PATCH') return { ok: true, res: new Response(null, { status: 204 }) };
				if (videoOnlyExtras && url.startsWith('https://subtitle.example.test/')) return { ok: true, res: new Response('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nText') };
				if (videoOnlyExtras && url.includes('skip-events/production/')) return { ok: true, res: Response.json({ intro: { type: 'intro', start: 1, end: 2 } }) };
				if (videoOnlyExtras && url.includes('/objects/')) return { ok: true, res: Response.json({ data: [{ episode_metadata: { duration_ms: 10000 } }] }) };
				if (legacyTransition && url === returnedManifest)
					return { ok: true, res: new Response(hlsMaster + '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.4d401f,mp4a.40.2"\n1080.m3u8\n') };
				if (legacyTransition && url.startsWith('https://cr-play-service.prd.crunchyrollsvc.com/v2/manifest/JA/'))
					return { ok: true, res: new Response(mediaMpd('JA', /\/([01])\/clean\/dash\//.exec(url)?.[1] ?? 'current')) };
				if (url === optionalManifest) {
					const body = optionalStartsAsDash ? mediaMpd('JA', 'current') : hlsMaster;
					optionalStartsAsDash = false;
					return { ok: true, res: new Response(body) };
				}
				if (/^https:\/\/cr-play-service\.prd\.crunchyrollsvc\.com\/(?:720|1080)\.m3u8$/.test(url))
					return { ok: true, res: new Response('#EXTM3U\n#EXTINF:4,\nhttps://cdn.example.test/stream.ts\n#EXT-X-ENDLIST\n') };
				if (url === manifest) {
					const tvRequest = options.headers?.Authorization === 'Bearer fake-tv-bearer';
					const body = tvRequest ? tvManifest : mediaMpd('EN', 'current');
					if (tvRequest && nextTvManifest) {
						tvManifest = nextTvManifest;
						nextTvManifest = undefined;
					}
					return { ok: true, res: new Response(body) };
				}
				if (url.includes('/play?queue=')) {
					if (reject === 'video' && options.headers?.Authorization === 'Bearer fake-tv-bearer') {
						return { ok: false, res: Response.json({ code: 40016 }, { status: 400 }) };
					}
					if (reject === 'audio' && options.headers?.Authorization === 'Bearer fake-phone-bearer') {
						return { ok: false, res: Response.json({ error: 'unauthorized' }, { status: 401 }) };
					}
					const isJa = url.includes('/JA/');
					const playbackUrl =
						legacyTransition && isJa
							? ++legacyAcquisitions === 1 || (legacyReturnsDash && legacyAcquisitions >= 3)
								? legacyManifest
								: returnedManifest
							: isJa
								? optionalManifest
								: manifest;
					return {
						ok: true,
						res: new Response(
							JSON.stringify({
								token: 'same-playback-token',
								url: playbackUrl,
								hardSubs: {},
								audioLocale: 'en-US',
								subtitles: videoOnlyExtras ? { full: { language: 'en-US', format: 'vtt', url: 'https://subtitle.example.test/video-only' } } : {}
							})
						)
					};
				}
				throw Error(`Unexpected fixture URL ${url}`);
			}
		};
		const opts = { ...mediaOptions, vstream: 'androidtv', astream: 'android', dryRun: true };
		tvManifest = hlsMaster;
		for (const mixed of [false, true]) {
			observed.length = mediaLogs.length = 0;
			assert.equal(await service.downloadEpisode(mediaData, { ...opts, qall: false, cstream: mixed ? false : 'androidtv' }), true);
			const expectedOwners = mixed ? ['Bearer fake-tv-bearer', 'Bearer fake-phone-bearer'] : ['Bearer fake-tv-bearer'];
			for (const pick of [(r) => r.url.includes('/play?'), (r) => r.url === manifest, (r) => r.method === 'DELETE'])
				assert.deepEqual(
					observed.filter(pick).map((r) => r.bearer),
					expectedOwners,
					'one playback, manifest and cleanup per owner, including discovery'
				);
			const notice = mediaLogs.map(([line]) => String(line)).filter((line) => line.includes('using HLS'));
			assert.deepEqual(notice, [`[Notice] androidtv: expected DASH, using HLS (${mixed ? 'video' : 'video + audio'}).`]);
			assert(mediaLogs.some(([line]) => String(line).includes(mixed ? 'Available Audio Qualities:' : 'Audio: carried in the selected HLS variant')));
		}
		tvManifest = hlsMaster;
		observed.length = mediaLogs.length = downloads.length = muxCalls.length = 0;
		control.onMediaDownload = () => observed.push({ method: 'MEDIA' });
		assert.equal(await service.downloadEpisode(mediaData, { ...opts, dryRun: false, qall: false, cstream: 'androidtv' }), true);
		assert.equal(downloads.length, 1, 'typed DASH-route HLS fallback reaches segment transfer');
		assert.equal(downloads[0].m3u8json.segments[0].uri, 'https://cdn.example.test/stream.ts');
		assert.equal(muxCalls.length, 1);
		assert.equal(muxCalls[0].data[0].layout, 'combined');
		assert(observed.findIndex((item) => item.method === 'DELETE') < observed.findIndex((item) => item.method === 'MEDIA'));
		control.onMediaDownload = undefined;
		for (const dryRun of [false, true]) {
			tvManifest = hlsMaster.replace('#EXTM3U\n', '#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://synthetic"\n');
			nextTvManifest = hlsMaster;
			observed.length = mediaLogs.length = downloads.length = muxCalls.length = 0;
			assert.equal(await service.downloadEpisode(mediaData, { ...opts, dryRun, qall: false, cstream: 'androidtv' }), false);
			assert.equal(observed.filter(({ url }) => url === manifest).length, 1, 'a protected master is diagnosed on its original discovery lease');
			assert.equal(observed.filter(({ method }) => method === 'DELETE').length, 1);
			const selected = mediaLogs.findIndex(([line]) => String(line).includes('Selected quality: 1280x720'));
			assert(selected >= 0 && selected < mediaLogs.findIndex(([line]) => String(line).includes('does not support FairPlay')));
			assert.equal(downloads.length + muxCalls.length, 0);
		}
		tvManifest = mediaMpd('EN', 'current');
		nextTvManifest = hlsMaster + '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.4d401f,mp4a.40.2"\n1080.m3u8\n';
		observed.length = mediaLogs.length = downloads.length = muxCalls.length = 0;
		assert.equal(await service.downloadEpisode(mediaData, { ...opts, dryRun: false, qall: false, q: 1, cstream: 'androidtv' }), true);
		assert(
			observed.some((item) => item.url === 'https://cr-play-service.prd.crunchyrollsvc.com/1080.m3u8'),
			'a selected DASH quality that changes to HLS keeps its selected height'
		);
		assert.equal(downloads.length, 1);
		assert.equal(muxCalls.length, 1);
		failCleanup = true;
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadEpisode(mediaData, { ...opts, qall: false }), false, 'discard the cached HLS preview when its lease cannot be closed');
		assert.equal(observed.filter((r) => r.url.includes('/play?')).length, 1, 'uncertain cleanup stops before opening the separate audio route');
		assert(!mediaLogs.some(([line]) => String(line).includes('using HLS')));
		failCleanup = false;
		tvManifest = '<html><body>MPD</body></html>';
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadEpisode(mediaData, { ...opts, qall: false, cstream: 'androidtv' }), false);
		assert.equal(observed.filter((r) => r.url.includes('/play?')).length, 1);
		assert.equal(observed.filter((r) => r.url === manifest).length, 1);
		assert.equal(observed.filter((r) => r.method === 'DELETE').length, 1);
		assert(mediaLogs.some(([line]) => String(line).includes('expected DASH but received an unrecognized manifest')));
		tvManifest = mediaMpd('EN', 'current');
		nextTvManifest = hlsMaster + '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8\n';
		observed.length = mediaLogs.length = 0;
		assert.equal(
			await service.downloadEpisode(mediaData, { ...opts, qall: false, q: 1 }),
			true,
			'when the chosen DASH session changes to HLS, preview audio without the stale DASH timing reference'
		);
		assert.deepEqual(
			observed.filter((r) => r.url.includes('/play?')).map((r) => r.bearer),
			['Bearer fake-tv-bearer', 'Bearer fake-tv-bearer', 'Bearer fake-phone-bearer']
		);
		assert.equal(
			observed.filter((r) => r.url === manifest).length,
			3,
			'the discovery and selected video sessions each read one manifest, and the separate audio session reads one'
		);
		assert.equal(observed.filter((r) => r.method === 'DELETE').length, 3);
		assert(
			mediaLogs.some(([line]) => String(line).startsWith('Selected quality: 1920x1080')),
			'match the previously selected height, even though its HLS index is different'
		);
		assert.deepEqual(
			mediaLogs.map(([line]) => String(line)).filter((line) => line.includes('using HLS')),
			['[Notice] androidtv: expected DASH, using HLS (video).']
		);
		tvManifest = mediaMpd('EN', 'current');
		observed.length = mediaLogs.length = 0;
		const reordered = { ...mediaData, data: [{ ...mediaData.data[0], versions: [...versions].reverse() }] };
		assert.equal(await service.downloadEpisode(reordered, { ...opts, dryRun: false, discoveryTimmer: 0 }), true, 'optional HLS does not block a requested DASH dub');
		assert.equal(observed.filter((r) => r.url === optionalManifest).length, 1);
		assert(!mediaLogs.some(([line]) => String(line).includes('expected DASH but received HLS')));
		legacyTransition = true;
		for (const dryRun of [true, false]) {
			legacyAcquisitions = 0;
			observed.length = mediaLogs.length = downloads.length = muxCalls.length = licenseCalls.length = archiveWrites.length = 0;
			const result = await service.downloadEpisode(reordered, { ...opts, dryRun, q: 4, bypasssync: true, discoveryTimmer: 0 });
			assert.equal(result, true, 'legacy selection may become HLS on final acquisition');
			assert(observed.some((item) => item.url === returnedManifest));
			if (dryRun) {
				assert.equal(downloads.length, 0);
				assert.equal(licenseCalls.length, 0);
				assert.equal(muxCalls.length, 0);
				assert.equal(archiveWrites.length, 0);
			} else {
				assert(observed.some((item) => item.url.endsWith('/1080.m3u8')));
				assert(downloads.some((item) => item.m3u8json.segments[0].uri === 'https://cdn.example.test/stream.ts'));
				assert.equal(muxCalls.length, 1);
			}
		}
		for (const dryRun of [true, false]) {
			legacyAcquisitions = 0;
			observed.length = mediaLogs.length = downloads.length = muxCalls.length = licenseCalls.length = archiveWrites.length = 0;
			assert.equal(
				await service.downloadEpisode(reordered, { ...opts, dryRun, q: 0, discoveryTimmer: 0 }),
				true,
				'best quality falls back to requested version when HLS timing is unknown'
			);
			assert(mediaLogs.some(([line]) => String(line).includes('HLS timing is unknown')));
			assert(!observed.some((item) => item.url.endsWith('/1080.m3u8')));
			if (dryRun) assert.equal(downloads.length + licenseCalls.length + muxCalls.length + archiveWrites.length, 0);
			else assert.equal(muxCalls.length, 1);
			legacyAcquisitions = 0;
			observed.length = mediaLogs.length = downloads.length = 0;
			assert.equal(await service.downloadEpisode(reordered, { ...opts, dryRun, q: 4, discoveryTimmer: 0 }), false, 'explicit cross-dub quality stops on unknown HLS timing');
			assert.equal(downloads.length, 0);
		}
		for (const dryRun of [true, false]) {
			legacyAcquisitions = 0;
			observed.length = mediaLogs.length = downloads.length = muxCalls.length = licenseCalls.length = archiveWrites.length = 0;
			assert.equal(
				await service.downloadEpisode(reordered, { ...opts, dryRun, noaudio: true, q: 4, discoveryTimmer: 0 }),
				true,
				'video-only selection needs no cross-dub audio timing'
			);
			if (dryRun) assert.equal(downloads.length + licenseCalls.length + muxCalls.length + archiveWrites.length, 0);
			else assert.equal(downloads.length, 1);
		}
		videoOnlyExtras = true;
		legacyAcquisitions = 0;
		observed.length = mediaLogs.length = downloads.length = muxCalls.length = archiveWrites.length = 0;
		assert.equal(
			await service.downloadEpisode(reordered, {
				...opts,
				dryRun: false,
				noaudio: true,
				q: 4,
				discoveryTimmer: 0,
				skipsubs: false,
				nosubs: false,
				dlsubs: ['all'],
				noASSConv: true,
				chapters: true
			}),
			true
		);
		assert(observed.some((item) => item.url === 'https://subtitle.example.test/video-only'));
		assert(muxCalls[0].data.some((item) => item.type === 'Subtitle' && fileWrites.has(item.path)));
		assert(muxCalls[0].data.some((item) => item.type === 'Chapters' && fileWrites.has(item.path)));
		videoOnlyExtras = false;
		const originalExists = mediaDeps.fs.existsSync;
		try {
			mediaDeps.fs.existsSync = (file) => !String(file).endsWith('.video.ts');
			legacyAcquisitions = 0;
			downloads.length = muxCalls.length = archiveWrites.length = 0;
			assert.equal(
				await service.downloadEpisode(reordered, { ...opts, dryRun: false, noaudio: true, q: 4, discoveryTimmer: 0 }),
				false,
				'missing transferred video stops before mux and archive'
			);
			assert.equal(downloads.length, 1);
			assert.equal(muxCalls.length + archiveWrites.length, 0);
		} finally {
			mediaDeps.fs.existsSync = originalExists;
		}
		try {
			mediaDeps.fs.existsSync = (file) => !String(file).endsWith('.audio.m4s');
			legacyAcquisitions = 0;
			downloads.length = muxCalls.length = archiveWrites.length = 0;
			assert.equal(
				await service.downloadEpisode(reordered, { ...opts, dryRun: false, q: 4, bypasssync: true, discoveryTimmer: 0 }),
				false,
				'missing audio stops before mux and archive'
			);
			assert.equal(downloads.length, 2);
			assert.equal(muxCalls.length + archiveWrites.length, 0);
		} finally {
			mediaDeps.fs.existsSync = originalExists;
		}
		legacyReturnsDash = true;
		for (const dryRun of [true, false]) {
			legacyAcquisitions = 0;
			observed.length = mediaLogs.length = downloads.length = muxCalls.length = archiveWrites.length = 0;
			assert.equal(
				await service.downloadEpisode(reordered, { ...opts, dryRun, noaudio: true, q: 4, discoveryTimmer: 0 }),
				dryRun,
				'execution rejects a format change while preview reuses HLS'
			);
			if (!dryRun) assert(mediaLogs.some(([line]) => String(line).includes('selected HLS manifest changed format')));
			assert.equal(downloads.length + muxCalls.length + archiveWrites.length, 0);
		}
		legacyReturnsDash = false;
		legacyTransition = false;
		optionalStartsAsDash = true;
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadEpisode(reordered, { ...opts, discoveryTimmer: 0, bypasssync: true }), true);
		assert.deepEqual(
			observed.filter((r) => r.url.includes('/play?')).map((r) => [r.url.includes('/JA/') ? 'JA' : 'EN', r.bearer]),
			[
				['JA', 'Bearer fake-tv-bearer'],
				['EN', 'Bearer fake-tv-bearer'],
				['JA', 'Bearer fake-tv-bearer'],
				['EN', 'Bearer fake-phone-bearer']
			],
			'the optional DASH winner that changes to HLS provides video and the requested dub supplies its own audio'
		);
		assert.equal(observed.filter((r) => r.url === optionalManifest).length, 2);
		assert.equal(observed.filter((r) => r.method === 'DELETE').length, 4);
		assert.deepEqual(
			mediaLogs.map(([msg]) => String(msg)).filter((msg) => msg.includes('using HLS')),
			['[Notice] androidtv: expected DASH, using HLS (video).']
		);
		observed.length = mediaLogs.length = 0;
		const result = await service.downloadMediaList(mediaData, opts);
		assert.equal(result?.error, false);
		assert.deepEqual(
			observed.filter((item) => item.url.includes('/play?')).map((item) => item.bearer),
			['Bearer fake-tv-bearer', 'Bearer fake-phone-bearer']
		);
		assert.deepEqual(
			observed.filter((item) => item.url === manifest).map((item) => item.bearer),
			['Bearer fake-tv-bearer', 'Bearer fake-phone-bearer']
		);
		assert.deepEqual(
			observed.filter((item) => item.method === 'DELETE').map((item) => [new URL(item.url).hostname, item.bearer]),
			[
				['cr-play-service.prd.crunchyrollsvc.com', 'Bearer fake-tv-bearer'],
				['www.crunchyroll.com', 'Bearer fake-phone-bearer']
			]
		);
		observed.length = downloads.length = 0;
		const refresh = service.refreshStoredSession;
		try {
			control.onMediaDownload = ({ output }) => {
				observed.push({ url: output, method: 'MEDIA' });
				if (output.includes('.video.')) phone.expires = 0;
			};
			service.refreshStoredSession = async (session) => {
				assert.equal(session, phone);
				observed.push({ method: 'REFRESH' });
				return { ...phone, access_token: 'renewed-phone', expires: new Date(4e12) };
			};
			assert.equal((await service.downloadMediaList(mediaData, { ...opts, dryRun: false }))?.error, false);
			const video = observed.findIndex(({ method, url }) => method === 'MEDIA' && url.includes('.video.'));
			const renewal = observed.findIndex(({ method }) => method === 'REFRESH');
			const verified = observed.findIndex(({ bearer }) => bearer === 'Bearer renewed-phone');
			const audio = observed.findIndex(({ method, url }) => method === 'MEDIA' && url.includes('.audio.'));
			assert(video >= 0 && video < renewal && renewal < verified && verified < audio);
		} finally {
			phone.expires = new Date(4e12);
			service.refreshStoredSession = refresh;
			delete control.onMediaDownload;
		}
		{
			const original = { req: service.req, resolve: service.resolveDownloadRouting, verify: service.verifyPlaybackOwner };
			const route = await service.resolvePlaybackRouting({ ...opts, offlineLic: true, cstream: 'web', vstream: 'androidtv', astream: 'web' });
			const offlineEvents = [];
			const offlineCapacity = new Map([
				['https://api.example.test/me', { external_id: 'synthetic' }],
				['https://api.example.test/subs/v1/subscriptions/synthetic/benefits', { items: [{ benefit: 'concurrent_streams.1' }] }],
				['https://api.example.test/sessions', { items: [] }]
			]);
			const subtitleUrl = 'https://subtitle.example.test/offline-signs.vtt';
			const subtitleText = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nOffline signs';
			let offlineUnsupported = false;
			let offlineProtectedMaster = false;
			let offlineSeparate = false;
			let offlineMixed = false;
			let offlineChangesFormat = false;
			let offlineFiltered = false;
			let offlineUnavailable;
			const offline = {
				kind: 'offline',
				owner: route.video,
				controller: new AbortController(),
				async acquire(guid, resolution) {
					assert((offlineFiltered ? ['EN', 'JA', 'JA2'] : ['EN', 'JA']).includes(guid));
					const token = `synthetic-offline-${guid}-${resolution}-${offlineEvents.length}`;
					const url = `https://www.crunchyroll.com/offline/${resolution}/master.m3u8`;
					const audioLocale = offlineFiltered && guid === 'JA' ? 'ja-JP' : 'en-US';
					offlineEvents.push({ kind: 'acquire', guid, resolution, token });
					let closed = false;
					return {
						contentId: guid,
						accountId: phone.account_id,
						deviceId: phone.device_id,
						token,
						manifestUrl: url,
						stream: {
							token,
							url,
							hardSubs: {},
							audioLocale,
							subtitles: { signs: { language: audioLocale, format: 'vtt', url: subtitleUrl } },
							captions: {}
						},
						close: async () => {
							if (!closed) offlineEvents.push({ kind: 'close', token });
							closed = true;
							return true;
						}
					};
				}
			};
			try {
				service.resolveDownloadRouting = async (_options, unavailable) => {
					offlineUnavailable = unavailable;
					return { ...route, offline };
				};
				service.verifyPlaybackOwner = async () => true;
				service.req = {
					argv: { debug: false },
					async getData(url, options = {}) {
						if (offlineCapacity.has(url)) {
							assert.equal(options.method ?? 'GET', 'GET');
							assert.equal(options.headers.Authorization, 'Bearer ' + phone.access_token);
							assert.equal(options.headers['User-Agent'], phone.device_user_agent);
							offlineEvents.push({ kind: 'capacity', url });
							return { ok: true, res: Response.json(offlineCapacity.get(url)) };
						}
						if (url === subtitleUrl) {
							assert.equal(options.method ?? 'GET', 'GET');
							assert.deepEqual(Object.keys(options.headers), ['User-Agent']);
							assert.equal(options.headers['User-Agent'], mediaDeps['./modules/module.crunchy-phone-auth'].webAuthProfile('firefox').userAgent);
							offlineEvents.push({ kind: 'subtitle' });
							return { ok: true, res: new Response(subtitleText) };
						}
						const master = /\/offline\/(\d+)\/master\.m3u8$/.exec(url);
						if (master) {
							const height = Number(master[1]);
							if (offlineFiltered) {
								const guid = offlineEvents.filter(({ kind }) => kind === 'acquire').at(-1).guid;
								return {
									ok: true,
									res: new Response(
										mediaMpd(guid, '1', control.japaneseAudio).replace(
											'width="1920" height="1080"',
											`width="${Math.round((height * 16) / 9)}" height="${height}"`
										)
									)
								};
							}
							if ((offlineMixed && height === 1080) || (offlineChangesFormat && offlineEvents.filter((event) => event.kind === 'acquire').length > 4))
								return { ok: true, res: new Response(mediaMpd('EN', 'current')) };
							const group = offlineSeparate ? '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en-US",DEFAULT=YES,URI="audio.m3u8"\n' : '';
							const audio = offlineSeparate ? ',AUDIO="audio"' : '';
							const key = offlineProtectedMaster && height === 1080 ? '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://synthetic"\n' : '';
							return {
								ok: true,
								res: new Response(
									`#EXTM3U\n${group}${key}#EXT-X-STREAM-INF:BANDWIDTH=${height * 1000},RESOLUTION=${height * 2}x${height},CODECS="avc1.4d401f,mp4a.40.2"${audio}\nmedia.m3u8\n`
								)
							};
						}
						if (/\/offline\/\d+\/(?:media|audio)\.m3u8$/.test(url)) {
							const key = offlineUnsupported ? '#EXT-X-KEY:METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"\n' : '';
							offlineEvents.push({ kind: 'child', url });
							const segment = url.endsWith('/audio.m3u8') ? 'audio.ts' : 'segment.ts';
							return { ok: true, res: new Response(`#EXTM3U\n${key}#EXTINF:4,\n${segment}\n#EXT-X-ENDLIST\n`) };
						}
						throw Error(`Unexpected offline fixture URL ${url}`);
					}
				};
				const offlineOptions = { ...opts, vstream: 'android', astream: 'android', offlineLic: true, qall: false, q: 0, waittime: 0, discoveryTimmer: 0 };
				const offlineOutputOptions = { ...offlineOptions, qall: true, skipsubs: false, nosubs: false, dlsubs: ['all'], noASSConv: true };
				// Explicit offline language scopes use the same selection in previews and downloads.
				const registry = compile('modules/module.langsData.ts', {});
				languageItems.push(registry.findLang('de-DE'), registry.findLang('en-IN'), registry.findLang('fr-FR'));
				try {
					offlineFiltered = true;
					const mismatchedDubs = {
						...mediaData,
						data: [{ ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1] }, mediaData.data[0]],
						requiredDubLang: ['jpn', 'eng']
					};
					for (const dryRun of [true, false]) {
						resetGlobal({ durationDrift: true, videoClear: true, audioClear: true });
						offlineEvents.length = 0;
						assert.equal(await service.downloadEpisode(mismatchedDubs, { ...offlineOptions, dubLang: ['jpn', 'eng'], dryRun }), false);
						assert(mediaLogs.some(([line]) => /English \(eng, timing drift 2\.00s\).*Remove eng from --dubLang.*--bypasssync/.test(String(line))));
						assert.equal(offlineUnavailable, undefined);
						assert.equal(offlineEvents.filter(({ kind }) => kind === 'acquire').length, 8);
						assert.equal(offlineEvents.filter(({ kind }) => kind === 'close').length, 8);
						assert.equal(licenseCalls.length + downloads.length + muxCalls.length + archiveWrites.length, 0);
					}
					const filteredData = {
						...mediaData,
						data: [
							{
								...mediaData.data[0],
								versions: [
									...versions,
									{ guid: 'JA2', media_guid: 'fixture-de', audio_locale: 'de-DE' },
									{ guid: 'fixture-en-in', media_guid: 'fixture-en-in-media', audio_locale: 'en-IN' }
								]
							}
						],
						requiredDubLang: ['eng']
					};
					const japaneseOnly = {
						...filteredData,
						data: [{ ...filteredData.data[0], mediaId: 'JA', lang: registry.findLang('ja-JP') }],
						requiredDubLang: ['jpn']
					};
					for (const dryRun of [true, false]) {
						resetGlobal({ videoClear: true, japaneseAudio: 'all-audio-conflicts' });
						offlineEvents.length = 0;
						assert.equal(await service.downloadEpisode(japaneseOnly, { ...offlineOptions, dubLang: ['jpn'], dryRun }), false);
						assert(mediaLogs.some(([line]) => /DASH audio language mismatch.*Japanese \(jpn\).*frfr.*--dubLang/.test(String(line))));
						assert.equal(licenseCalls.length + decrypterCalls.length + muxCalls.length + archiveWrites.length, 0);
						assert.equal(downloads.length, dryRun ? 0 : 1, 'the shared video pass can finish before the audio manifest is reacquired');
						assert(downloads.every(({ output }) => output.endsWith('.video.m4s')));
						assert.deepEqual(
							offlineEvents
								.filter(({ kind }) => kind === 'close')
								.map(({ token }) => token)
								.sort(),
							offlineEvents
								.filter(({ kind }) => kind === 'acquire')
								.map(({ token }) => token)
								.sort()
						);
					}
					for (const { extra, scope, winner, audio = 'eng' } of [
						{ extra: ['jpn'], scope: ['JA'], winner: 'JA', audio: 'jpn' },
						{ extra: ['jpn'], scope: ['EN', 'JA'], winner: 'JA' },
						{ extra: ['deu', 'jpn'], scope: ['EN', 'JA', 'JA2'], winner: 'JA2' },
						{ extra: ['fra'], scope: ['EN'], winner: 'EN' }
					]) {
						const audioGuid = audio === 'jpn' ? 'JA' : 'EN';
						const data = {
							...filteredData,
							data: [{ ...filteredData.data[0], mediaId: audioGuid, lang: registry.languages.find((lang) => lang.code === audio) }],
							requiredDubLang: [audio]
						};
						let previewRows;
						for (const dryRun of [true, false]) {
							resetGlobal({ videoClear: true, audioClear: audio !== 'jpn', japaneseAudio: audio === 'jpn' ? 'trace-conflict' : undefined });
							offlineEvents.length = 0;
							const previousDebug = service.debug;
							const previousBin = service.cfg.bin;
							control.onMediaDownload = (options) => {
								offlineEvents.push({ kind: 'media' });
								traceFixtureAudioRequest(options);
							};
							try {
								if (audio === 'jpn') {
									service.debug = true;
									service.cfg.bin = { ...previousBin, shaka: 'fixture-shaka' };
								}
								assert.equal(await service.downloadEpisode(data, { ...offlineOutputOptions, dubLang: [audio], qallLanguages: extra, dryRun }), true);
							} finally {
								service.debug = previousDebug;
								service.cfg.bin = previousBin;
							}
							if (audio === 'jpn') {
								const trace = dashAudioTraceLines();
								const manifestChoices = trace.filter((line) => line.includes('offline requested=jpn manifest MPD=ja-JP'));
								const selected = manifestChoices.filter((line) => line.includes(' selected base='));
								assert.equal(selected.length, 1);
								assert.match(selected[0], /bandwidth=128000 selected base=/);
								assert(manifestChoices.some((line) => line.includes('bandwidth=192000 excluded-url-language base=')));
								assert(trace.some((line) => line.includes('offline requested=jpn candidate=1 selected MPD=ja-JP label=jpn') && line.includes('/jajp/low-')));
								assert.equal(trace.filter((line) => line.includes('native GET')).length, dryRun ? 0 : 2);
							}
							assert.equal(offlineUnavailable, undefined, 'filtered scope fits the offline discovery budget');
							assert.deepEqual([...new Set(offlineEvents.filter(({ kind }) => kind === 'acquire').map(({ guid }) => guid))], scope);
							assert.equal(offlineEvents.filter(({ kind }) => kind === 'acquire').length, scope.length * 4 + 2);
							assert.deepEqual(
								offlineEvents
									.filter(({ kind }) => kind === 'close')
									.map(({ token }) => token)
									.sort(),
								offlineEvents
									.filter(({ kind }) => kind === 'acquire')
									.map(({ token }) => token)
									.sort()
							);
							assert(!mediaLogs.some(([message]) => String(message).includes('--qall is disabled with --offline-lic')));
							assert.equal(
								mediaLogs.filter(([message]) => String(message).includes('skipping unavailable --qall language tags')).length,
								extra.includes('fra') ? 1 : 0
							);
							assert.equal(licenseCalls.length, !dryRun && audio === 'jpn' ? 1 : 0);
							if (dryRun) {
								previewRows = selectedVideoRows();
								assert.equal(downloads.length + fileWrites.size + muxCalls.length + archiveWrites.length, 0);
							} else {
								assert.deepEqual(selectedVideoRows(), previewRows);
								assert.deepEqual(
									downloads.map((input) => new URL(input.m3u8json.segments[0].uri).pathname.split('/')[1]),
									[winner, audioGuid]
								);
								if (audio === 'jpn') {
									const lease = offlineEvents.findLast(({ kind }) => kind === 'acquire');
									const license = licenseCalls[0];
									assert.equal(license.pssh, japaneseAudioPssh);
									assert.equal(license.headers['x-cr-content-id'], lease.guid);
									assert.equal(license.headers['x-cr-video-token'], lease.token);
									assert.equal(license.url, 'https://www.example.test/license/v1/download/license/widevine');
									assert.match(downloads[1].m3u8json.segments[0].uri, /\/dash\/audio\/main\/jajp\/low-1\.m4s/);
									assert.equal(decrypterCalls[0].binary, 'shaka-packager');
									assert(decrypterCalls[0].command.includes('key_id=synthetic:key=synthetic'));
								}
								assert.equal(muxCalls.length, 1);
								assert.deepEqual(
									Array.from(
										muxCalls[0].data.filter((item) => item.type === 'Audio'),
										(item) => item.lang.code
									),
									[audio]
								);
								assert.equal(muxCalls[0].data.filter((item) => item.type === 'Subtitle' && item.language.code === audio).length, 1);
								assert.equal(archiveWrites.length, 1);
								assert.deepEqual(
									pipelineEvents.map(({ kind }) => kind),
									audio === 'jpn' ? ['transfer', 'transfer', 'decrypt', 'mux', 'archive'] : ['transfer', 'transfer', 'mux', 'archive']
								);
							}
						}
					}
					resetGlobal({ videoClear: true, audioClear: true, failTransferFor: 'EN' });
					offlineEvents.length = 0;
					assert.equal(await service.downloadEpisode(filteredData, { ...offlineOutputOptions, dubLang: ['eng'], qallLanguages: ['deu', 'jpn'], dryRun: false }), false);
					assert.equal(muxCalls.length + archiveWrites.length, 0);
					assert.deepEqual(
						offlineEvents
							.filter(({ kind }) => kind === 'close')
							.map(({ token }) => token)
							.sort(),
						offlineEvents
							.filter(({ kind }) => kind === 'acquire')
							.map(({ token }) => token)
							.sort()
					);
				} finally {
					offlineFiltered = false;
					languageItems.splice(-3);
					resetGlobal();
				}
				// A requested dub plus an optional HLS source is not a safe single-source catalogue.
				for (const dryRun of [true, false]) {
					offlineEvents.length = mediaLogs.length = downloads.length = muxCalls.length = archiveWrites.length = 0;
					assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, qall: true, qallLanguages: ['jpn'], dryRun }), false);
					assert.equal(offlineEvents.filter(({ kind }) => kind === 'close').length, 8);
					assert.equal(downloads.length + muxCalls.length + archiveWrites.length, 0);
					assert(mediaLogs.some(([message]) => String(message).includes('Cannot safely compare offline HLS across multiple video languages.')));
				}
				for (const dryRun of [true, false]) {
					offlineEvents.length = mediaLogs.length = downloads.length = muxCalls.length = archiveWrites.length = licenseCalls.length = 0;
					fileWrites.clear();
					control.onMediaDownload = () => offlineEvents.push({ kind: 'media' });
					assert.equal(await service.downloadEpisode(mediaData, { ...offlineOutputOptions, dryRun, tsd: dryRun }), true);
					assert.deepEqual(
						offlineEvents.filter(({ kind }) => kind === 'capacity').map(({ url }) => url),
						dryRun ? [...offlineCapacity.keys()] : []
					);
					if (dryRun) assert(offlineEvents.slice(0, 3).every(({ kind }) => kind === 'capacity'));
					assert.deepEqual(
						offlineEvents.filter((event) => event.kind === 'acquire').map((event) => event.resolution),
						dryRun ? [360, 480, 720, 1080] : [360, 480, 720, 1080, 1080]
					);
					assert.equal(downloads.length, dryRun ? 0 : 1);
					assert.equal(muxCalls.length, dryRun ? 0 : 1);
					assert.equal(licenseCalls.length, 0);
					assert.equal(archiveWrites.length, dryRun ? 0 : 1);
					if (dryRun) {
						assert.deepEqual(
							offlineEvents.filter((event) => event.kind === 'child').map((event) => event.url),
							['https://www.crunchyroll.com/offline/1080/media.m3u8']
						);
						for (const role of ['Video', 'Audio']) {
							assert(
								mediaLogs.some(([label, value]) => label === `${role} first media segment URL:` && value === 'https://www.crunchyroll.com/offline/1080/segment.ts')
							);
						}
						assert(mediaLogs.some(([label, value]) => label.startsWith('Signs URL') && value === subtitleUrl));
					}
					assert.equal(offlineEvents.filter((event) => event.kind === 'subtitle').length, dryRun ? 0 : 1);
					assert.equal(fileWrites.size, dryRun ? 0 : 1);
					assert.equal(mediaLogs.filter(([message]) => String(message).includes('--qall is disabled with --offline-lic')).length, 1);
					assert.equal(mediaLogs.filter(([message]) => String(message).includes('expected DASH, using HLS')).length, 1);
					if (!dryRun) {
						const lastAcquire = offlineEvents.filter((event) => event.kind === 'acquire').at(-1);
						assert(
							offlineEvents.findIndex((event) => event.kind === 'media') <
								offlineEvents.findIndex((event) => event.kind === 'close' && event.token === lastAcquire.token)
						);
						assert.equal(downloads[0].m3u8json.segments[0].uri, 'https://www.crunchyroll.com/offline/1080/segment.ts');
						const subtitle = muxCalls[0].data.find((item) => item.type === 'Subtitle');
						assert.equal(subtitle?.signs, true);
						assert.equal(fileWrites.get(subtitle.path), subtitleText);
						assert(offlineEvents.findIndex((event) => event.kind === 'media') < offlineEvents.findIndex((event) => event.kind === 'subtitle'));
					}
				}
				offlineEvents.length = mediaLogs.length = downloads.length = muxCalls.length = 0;
				offlineSeparate = true;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false, q: 1 }), true);
				assert.equal(offlineEvents.filter((event) => event.kind === 'acquire').at(-1).resolution, 360, 'offline HLS quality numbers select the recorded resolution');
				assert.equal(downloads.length, 2, 'offline HLS video and its separate audio both reach transfer');
				assert.deepEqual(
					downloads.map((input) => input.m3u8json.segments[0].uri),
					['https://www.crunchyroll.com/offline/360/segment.ts', 'https://www.crunchyroll.com/offline/360/audio.ts']
				);
				assert.equal(muxCalls[0].data[0].layout, 'split');
				assert.equal(muxCalls[0].data[1].type, 'Audio');
				offlineSeparate = false;
				offlineEvents.length = mediaLogs.length = downloads.length = muxCalls.length = licenseCalls.length = 0;
				decrypterCalls.length = pipelineEvents.length = 0;
				offlineMixed = true;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false }), true);
				assert.equal(downloads.length, 2, 'the highest selected DASH quality continues through both offline tracks');
				assert.equal(mediaLogs.filter(([message]) => String(message).includes('expected DASH, using HLS')).length, 0);
				const trackLeases = offlineEvents.filter((event) => event.kind === 'acquire').slice(-2);
				assert.deepEqual(
					trackLeases.map((lease) => lease.resolution),
					[1080, 1080]
				);
				assert.notEqual(trackLeases[0].token, trackLeases[1].token);
				assert.equal(licenseCalls.length, 2);
				assert.deepEqual(
					mediaLogs.map(([line]) => line).filter((line) => String(line).includes('license accepted')),
					['Offline video license accepted (widevine).', 'Offline audio license accepted (widevine).']
				);
				const mediaIndices = offlineEvents.flatMap((event, i) => (event.kind === 'media' ? [i] : []));
				for (const [i, call] of licenseCalls.entries()) {
					const lease = trackLeases[i];
					assert.equal(call.pssh, fakePssh);
					assert.equal(call.headers['x-cr-content-id'], lease.guid);
					assert.equal(call.headers['x-cr-video-token'], lease.token);
					assert.equal(call.headers.Authorization, 'Bearer fake-phone-bearer');
					assert.equal(call.headers['User-Agent'], phone.device_user_agent);
					assert.equal(downloads[i].userAgent, phone.device_user_agent);
					assert.equal(call.url, 'https://www.example.test/license/v1/download/license/widevine');
					assert.equal(call.backup, 'https://license.example.test/v1/download/license/widevine');
					assert.ok(call.signal);
					assert.equal(call.mediaStarted, i);
					assert(offlineEvents.findIndex((event) => event.kind === 'close' && event.token === lease.token) > mediaIndices[i]);
				}
				assert.equal(muxCalls.length, 1);
				assert.equal(decrypterCalls.length, 2, 'offline DASH decrypts both licensed track files');
				assert.deepEqual(
					decrypterCalls.map(({ role }) => role),
					['video', 'audio']
				);
				for (const role of ['video', 'audio']) {
					const input = downloads.find(({ output }) => output.endsWith(`.${role}.enc.m4s`))?.output;
					assert(input, `offline ${role} encrypted media was transferred`);
					const call = decrypterCalls.find((item) => item.role === role);
					assert.equal(call.binary, 'mp4decrypt');
					assert.equal(call.executable, '"fake"');
					assert.match(call.command, /--key synthetic:synthetic/);
					assert(call.command.includes(`"${input}"`));
					assert(call.command.includes(`"${input.replace('.enc.m4s', '.m4s')}"`));
				}
				const pipelineDecrypts = pipelineEvents.flatMap((event, index) => (event.kind === 'decrypt' ? [index] : []));
				const pipelineMux = pipelineEvents.findIndex(({ kind }) => kind === 'mux');
				const pipelineArchive = pipelineEvents.findIndex(({ kind }) => kind === 'archive');
				for (const role of ['video', 'audio']) {
					const transfer = pipelineEvents.findIndex((event) => event.kind === 'transfer' && event.output.endsWith(`.${role}.enc.m4s`));
					const decrypt = pipelineEvents.findIndex((event) => event.kind === 'decrypt' && event.role === role);
					assert(transfer >= 0 && transfer < decrypt, `offline ${role} transfer finishes before its decryption`);
				}
				assert(pipelineDecrypts[0] < pipelineDecrypts[1] && pipelineDecrypts[1] < pipelineMux && pipelineMux < pipelineArchive);
				offlineEvents.length = mediaLogs.length = downloads.length = licenseCalls.length = 0;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false, q: 1 }), true);
				assert.equal(downloads.length, 1, 'an explicitly selected HLS quality reaches offline transfer in the mixed catalogue');
				assert.equal(licenseCalls.length, 0);
				assert.equal(offlineEvents.filter((event) => event.kind === 'acquire').at(-1).resolution, 360);
				assert.equal(mediaLogs.filter(([message]) => String(message).includes('expected DASH, using HLS')).length, 1);
				offlineMixed = false;
				offlineEvents.length = mediaLogs.length = downloads.length = 0;
				offlineChangesFormat = true;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false }), false);
				assert.equal(downloads.length, 0, 'a different format after reacquisition cannot use the prior HLS selection');
				assert.equal(offlineEvents.filter((event) => event.kind === 'close').length, 5);
				offlineChangesFormat = false;
				offlineEvents.length = mediaLogs.length = downloads.length = 0;
				const multiDub = {
					...mediaData,
					data: [mediaData.data[0], { ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1] }],
					requiredDubLang: ['eng', 'jpn']
				};
				assert.equal(await service.downloadEpisode(multiDub, { ...offlineOptions, dryRun: false, dubLang: ['eng', 'jpn'] }), false);
				assert.equal(downloads.length, 0, 'unverified cross-dub HLS timing must not reach transfer');
				assert.equal(offlineEvents.filter((event) => event.kind === 'close').length, 8);
				offlineEvents.length = mediaLogs.length = downloads.length = 0;
				offlineUnsupported = true;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false }), false);
				assert.equal(downloads.length, 0, 'unsupported offline HLS encryption stops before transfer');
				assert(mediaLogs.some(([message]) => String(message).includes('HLS video playlist. AniDL does not support FairPlay DRM.')));
				assert.equal(licenseCalls.length, 0);
				assert.equal(offlineEvents.filter((event) => event.kind === 'close').length, 5, 'all discovery and execution sessions close on rejection');
				offlineUnsupported = false;
				offlineProtectedMaster = true;
				offlineEvents.length = mediaLogs.length = downloads.length = 0;
				assert.equal(await service.downloadEpisode(mediaData, { ...offlineOptions, dryRun: false }), false);
				assert.equal(offlineEvents.filter((event) => event.kind === 'acquire').length, 4, 'FairPlay on the selected offline master needs no execution lease');
				assert.equal(offlineEvents.filter((event) => event.kind === 'close').length, 4);
				assert.equal(downloads.length + licenseCalls.length, 0);
				const choice = mediaLogs.findIndex(([line]) => String(line).includes('Selected quality: 2160x1080'));
				assert(choice >= 0 && choice < mediaLogs.findIndex(([line]) => String(line).includes('does not support FairPlay')));
			} finally {
				service.req = original.req;
				service.resolveDownloadRouting = original.resolve;
				service.verifyPlaybackOwner = original.verify;
				delete control.onMediaDownload;
			}
		}
		const roleErrors = () => mediaLogs.map(([message]) => String(message)).filter((message) => message.includes('rejected the access token during playback'));
		reject = 'audio';
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadMediaList(mediaData, opts), undefined);
		assert.equal(roleErrors().length, 1);
		assert.match(roleErrors()[0], /Audio endpoint "android" rejected the access token during playback\./);
		assert.match(roleErrors()[0], /Check your saved sign-ins with --check-auth\./);
		assert.doesNotMatch(roleErrors()[0], /Sign in first|--device/);
		assert.deepEqual(
			observed.filter((item) => item.method === 'DELETE').map((item) => item.bearer),
			['Bearer fake-tv-bearer']
		);
		reject = 'video';
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadEpisode(mediaData, opts), false);
		assert.equal(roleErrors().length, 1);
		assert.match(roleErrors()[0], /Video endpoint "androidtv" rejected the access token during playback\./);
		assert.match(roleErrors()[0], /Check your saved sign-ins with --check-auth\./);
		assert.doesNotMatch(roleErrors()[0], /Sign in first|--device/);
		assert.equal(observed.filter((item) => item.url.includes('/play?')).length, 1);
		assert.equal(observed[0].url, 'https://api.example.test/profile');
		reject = undefined;
		phone.account_id = 'different-account';
		observed.length = mediaLogs.length = 0;
		assert.equal(await service.downloadMediaList(mediaData, opts), undefined);
		assert.deepEqual(observed, []);
		assert(mediaLogs.some(([message]) => /same account[\s\S]*--check-auth/i.test(String(message))));
	} finally {
		service.req = previous.request;
		service.token = previous.token;
		service.signedCms = previous.cms;
		mediaDeps['./modules/module.cfg-loader'].loadCRSessions = previous.loader;
	}
}
{
	const endpoints = mediaDeps['./modules/module.api-urls'];
	const webOrigin = 'https://playlist.example.test';
	const playOrigin = 'https://playback.example.test';
	const firefox = {
		auth_type: 'web',
		account_id: 'fixture-account',
		device_id: 'fixture-firefox',
		access_token: 'fixture-firefox-access',
		refresh_token: 'fixture-firefox-refresh',
		web_auth_profile: mediaDeps['./modules/module.crunchy-phone-auth'].webAuthProfile('firefox'),
		expires: new Date(4e12)
	};
	const phone = {
		...firefox,
		auth_type: 'android',
		device_id: 'fixture-phone',
		device_user_agent: 'FixtureAndroid/1',
		access_token: 'fixture-phone-access'
	};
	const oldTv = {
		auth_type: 'device',
		device_id: 'fixture-older-tv',
		access_token: 'fixture-older-tv-access',
		refresh_token: 'fixture-older-tv-refresh',
		expires: new Date(4e12)
	};
	const untyped = { ...oldTv, auth_type: undefined, access_token: 'fixture-untyped-access' };
	const loader = mediaDeps['./modules/module.cfg-loader'];
	const keys = mediaDeps['./modules/cdm'];
	const executable = mediaDeps['./modules/module.helper'].default;
	const original = {
		req: service.req,
		token: service.token,
		bin: service.cfg.bin,
		domain: endpoints.domain,
		defaultHeaders: endpoints.api.crunchyDefHeader,
		load: loader.loadCRSessions,
		config: loader.cfgDir,
		play: keys.getKeysWVD,
		offline: keys.getOfflineKeysWVD,
		exec: executable.exec
	};
	const legacyPssh = Buffer.from('fixture-legacy-video-pssh').toString('base64');
	const legacyKey = '00112233445566778899aabbccddeeff';
	const currentKey = 'ffeeddccbbaa99887766554433221100';
	const keyFor = (pssh) => [{ kid: 'synthetic', key: pssh === legacyPssh ? legacyKey : pssh === japaneseAudioPssh ? japaneseAudioKey : currentKey }];
	const subtitleUrl = 'https://subtitle.example.test/issue4-jpn.vtt';
	const japanese = {
		...mediaData,
		data: [{ ...mediaData.data[0], mediaId: 'JA', lang: languageItems[1], versions: [versions[1]] }],
		requiredDubLang: ['jpn']
	};
	let failDecrypt = false;
	let legacyProfileRequests = 0;
	const readFixtureLicense = async (pssh, url, headers, request, signal) => {
		assert.equal(request, service.req);
		const result = await request.getData(url, { method: 'POST', headers, signal, body: JSON.stringify({ pssh }) });
		assert.equal(result.ok, true);
		return (await result.res.json()).keys;
	};
	try {
		endpoints.domain = { cr_www: webOrigin, cr_playback: playOrigin };
		service.cfg.bin = { ...original.bin, shaka: '/fixture/shaka-packager' };
		keys.getKeysWVD = async (...args) => {
			await original.play(...args);
			return readFixtureLicense(args[0], args[1], args[2], args[4]);
		};
		keys.getOfflineKeysWVD = async (...args) => {
			await original.offline(...args);
			return readFixtureLicense(args[0], args[1], args[2], args[6], args[3]);
		};
		executable.exec = (...args) => {
			const result = original.exec(...args);
			return failDecrypt && decrypterCalls.at(-1)?.role === 'video' ? { isOk: false, err: { code: 1 } } : result;
		};
		const run = async ({
			offlineLic = false,
			dryRun = false,
			keepAllVideos = false,
			missingLegacy = false,
			failTransfer = false,
			olderTv = false,
			untypedLegacy = false,
			wrongPlaylistAccount = false,
			missingProfileAccount = false,
			rateLimited = false,
			staticPlay = false,
			audioFirst = false,
			legacyMissingInit = false
		} = {}) => {
			resetGlobal({ failTransferFor: failTransfer ? '0' : undefined });
			const activeLegacy = missingProfileAccount ? { ...untyped, access_token: 'fixture-untyped-without-profile-id' } : untyped;
			loader.loadCRSessions = () => ({ sessions: untypedLegacy ? { legacy: activeLegacy } : { web: firefox, android: phone, androidtv: oldTv } });
			service.token = untypedLegacy ? activeLegacy : olderTv ? oldTv : firefox;
			const tvRoute = olderTv || untypedLegacy;
			const videoOwner = offlineLic ? phone : service.token;
			const audioOwner = tvRoute ? service.token : phone;
			const selectedAudioPssh = audioFirst ? japaneseAudioPssh : fakePssh;
			const legacyAvailable = !missingLegacy && !legacyMissingInit && !wrongPlaylistAccount && !missingProfileAccount;
			const leases = new Map();
			const requested = [];
			const closed = [];
			const licenseUrl = offlineLic ? endpoints.api.drm_widevine_offline : endpoints.api.drm_widevine;
			const licenseRequests = [];
			let subtitleFetches = 0;
			service.req = {
				argv: { debug: true },
				async getData(target, options = {}) {
					const url = new URL(target);
					const bearer = options.headers?.Authorization;
					if (target === 'https://api.example.test/profile') {
						if (untypedLegacy) {
							legacyProfileRequests++;
							assert.equal(bearer, 'Bearer ' + activeLegacy.access_token);
							assert.equal(options.headers.Cookie, undefined);
						}
						assert.equal(options.requireHttp2, true);
						return { ok: true, res: Response.json({ username: 'fixture-profile', account_id: missingProfileAccount ? undefined : firefox.account_id }) };
					}
					if (target === licenseUrl) {
						assert.equal(options.method, 'POST');
						const token = options.headers['x-cr-video-token'];
						const lease = leases.get(token);
						assert(lease && !closed.includes(token) && lease.download === offlineLic);
						assert.equal(bearer, `Bearer ${lease.owner.access_token}`);
						assert.equal(options.headers['x-cr-content-id'], 'JA');
						if (offlineLic) assert.ok(options.signal);
						const { pssh } = JSON.parse(options.body);
						assert([fakePssh, legacyPssh, selectedAudioPssh, ...(audioFirst ? [frenchAudioPssh] : [])].includes(pssh));
						licenseRequests.push({ token, pssh });
						return { ok: true, res: Response.json({ keys: keyFor(pssh) }) };
					}
					if (target === subtitleUrl) {
						assert.equal(bearer, undefined);
						subtitleFetches++;
						return { ok: true, res: new Response('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSigns') };
					}
					if (url.pathname.endsWith('/play') || url.pathname.endsWith('/android/phone/download')) {
						const download = url.pathname.endsWith('/download');
						if (!download) {
							assert.equal(options.traceHttp, true, 'trace playback during discovery and execution');
							assert.equal(options.debugMethodAndHeaders, true);
						}
						assert.equal(download, offlineLic);
						assert(url.pathname.includes('/JA/'));
						const owner = bearer === `Bearer ${phone.access_token}` ? phone : videoOwner;
						assert.equal(bearer, `Bearer ${owner.access_token}`);
						assert.equal(url.origin, owner === phone ? webOrigin : playOrigin);
						const token = `fixture-token-${leases.size + 1}`;
						const binding = `fixture-binding-${leases.size + 1}`;
						const resolution = download ? Number(url.searchParams.get('resolution')) : 1080;
						const path = download
							? '/playback/v2/manifest/download/JA/static/majin/fixture-asset/clean/cenc/dash/manifest.mpd'
							: owner === phone
								? '/audio-fixture.mpd'
								: staticPlay
									? '/v2/manifest/JA/static/majin/fixture-asset/clean/cenc/dash/manifest.mpd'
									: '/playlist/v1/manifest/header.payload.signature/dash/manifest.mpd';
						const origin = staticPlay && owner !== phone ? playOrigin : webOrigin;
						const account = wrongPlaylistAccount ? 'different-account' : firefox.account_id;
						const manifestUrl = `${origin}${path}?${download ? 'downloadGuid' : 'playbackGuid'}=${binding}&accountid=${account}&extra=fixture`;
						leases.set(token, { owner, download, binding, resolution, manifestUrl });
						return {
							ok: true,
							res: Response.json({
								token,
								url: manifestUrl,
								assetId: 'fixture-asset',
								hardSubs: {},
								audioLocale: 'ja-JP',
								subtitles: { signs: { language: 'ja-JP', format: 'vtt', url: subtitleUrl } },
								captions: {}
							})
						};
					}
					if (options.method === 'DELETE' || options.method === 'PATCH') {
						assert.equal(options.debugMethodAndHeaders, true, 'show method and headers for keep-alive and cleanup');
						assert.equal(options.traceHttp, undefined, 'keep token URLs out of full playback traces');
						const token = url.pathname.split('/').at(options.method === 'PATCH' ? -2 : -1);
						const lease = leases.get(token);
						assert(lease && !closed.includes(token));
						assert.equal(bearer, `Bearer ${lease.owner.access_token}`);
						assert(url.pathname.includes('/JA/'));
						if (options.method === 'DELETE') closed.push(token);
						return { ok: true, res: new Response(null, { status: 204 }) };
					}
					if (!url.pathname.endsWith('.mpd')) return original.req.getData(target, options);
					const binding = url.searchParams.get(offlineLic ? 'downloadGuid' : 'playbackGuid');
					const [token, lease] = [...leases].find(([, entry]) => entry.binding === binding) ?? [];
					assert(lease && !closed.includes(token), 'manifest uses the current open lease');
					assert.equal(bearer, `Bearer ${lease.owner.access_token}`);
					const family = /\/([01])\/clean\/dash\//.exec(url.pathname)?.[1] ?? 'current';
					requested.push({ token, family });
					if (family === 'current') assert.equal(target, lease.manifestUrl);
					else if (offlineLic || staticPlay) {
						assert.equal(target, lease.manifestUrl.replace('/majin/', '/').replace('/clean/cenc/', `/${family}/clean/`));
					} else {
						assert.equal(lease.owner, videoOwner);
						assert.equal(
							target,
							`${playOrigin}/v2/manifest/JA/static/fixture-asset/${family}/clean/dash/manifest.mpd?playbackGuid=${binding}&accountid=${firefox.account_id}`
						);
					}
					if (family !== 'current' && rateLimited) {
						const res = new Response(null, { status: 429, headers: { 'Retry-After': '20' } });
						options.onResponse?.(res);
						return { ok: false, res };
					}
					if (family === '1' || (missingLegacy && family === '0')) return { ok: false, res: new Response(null, { status: 404 }) };
					let body = mediaMpd('JA', family).replace('width="1920" height="1080"', `width="${Math.round((lease.resolution * 16) / 9)}" height="${lease.resolution}"`);
					if (family === '0') body = body.replace('bandwidth="9000000"', 'bandwidth="10732000"').replaceAll(fakePssh, legacyPssh);
					if (audioFirst || (family === '0' && legacyMissingInit)) {
						body = body.replace(
							/(<AdaptationSet mimeType="video\/mp4"[^>]*>.*?<\/AdaptationSet>)(<AdaptationSet mimeType="audio\/mp4"[^>]*>.*?<\/AdaptationSet>)/,
							(_, video, audio) => {
								if (family === 'current') return audio.replace(fakePssh, lease.owner === videoOwner ? frenchAudioPssh : japaneseAudioPssh) + video;
								const videoProtection = /<ContentProtection.*?<\/ContentProtection>/.exec(video)[0];
								const protection = legacyMissingInit ? videoProtection.replace(/<cenc:pssh>.*?<\/cenc:pssh>/, '') : videoProtection;
								const scopedVideo = video.replace(videoProtection, '').replace(/<Representation[^>]*>/, '$&' + protection);
								return audio.replace(legacyPssh, frenchAudioPssh) + scopedVideo;
							}
						);
					}
					return { ok: true, res: new Response(body) };
				}
			};
			const options = {
				...mediaOptions,
				vstream: tvRoute ? 'androidtv' : 'firefox',
				astream: tvRoute ? 'androidtv' : 'android',
				dubLang: ['jpn'],
				qall: false,
				offlineLic,
				dryRun,
				keepAllVideos,
				discoveryTimmer: 0,
				skipsubs: false,
				nosubs: false,
				dlsubs: ['all'],
				noASSConv: true
			};
			if (untypedLegacy) {
				const before = legacyProfileRequests;
				assert.equal(await service.prepareMediaDownload(options), true);
				assert.equal(legacyProfileRequests, before, 'catalogue preflight does not verify the legacy profile');
			}
			const ok = await service.downloadEpisode(japanese, options);
			assert.deepEqual([...closed].sort(), [...leases.keys()].sort(), 'close only the sessions acquired in this run');
			if (wrongPlaylistAccount || missingProfileAccount)
				assert(
					requested.every(({ family }) => family === 'current'),
					'no trusted account match means no signed Legacy requests'
				);
			if (rateLimited) {
				assert.equal(ok, false, 'requested-version Legacy 429 must stop the download');
				assert.deepEqual(
					requested.filter(({ family }) => family !== 'current').map(({ family }) => family),
					['0']
				);
				assert.equal(licenseRequests.length + downloads.length + decrypterCalls.length + subtitleFetches + muxCalls.length + archiveWrites.length, 0);
				const debugLines = mediaLogs.map(([line]) => String(line));
				assert(debugLines.some((line) => line.startsWith('[DEBUG] Current manifest request: ')));
				assert(debugLines.includes('[DEBUG] Current manifest status: 200'));
				assert(debugLines.some((line) => line.startsWith('[DEBUG] Legacy 0 manifest request: ')));
				assert(debugLines.includes('[DEBUG] Legacy 0 manifest status: 429'));
				const wait = statusModule.readPlaybackWait(loader.cfgDir, statusModule.accountBinding(firefox.account_id));
				assert.equal(wait.deadline - wait.observed, 20_000);
				assert.equal(mediaLogs.filter(([line]) => String(line).includes('Rate limited (429)')).length, 1);
			} else if (dryRun || failTransfer || failDecrypt) {
				assert.equal(muxCalls.length + archiveWrites.length + subtitleFetches, 0);
				if (dryRun) assert.equal(licenseRequests.length + licenseCalls.length + downloads.length + fileWrites.size + decrypterCalls.length, 0);
				assert.equal(ok, dryRun);
			} else {
				assert.equal(ok, true, mediaLogs.map(([line]) => String(line)).join('\n'));
				const last = [...leases.keys()].slice(-2);
				assert.deepEqual(
					licenseCalls.map(({ pssh, headers }) => [pssh, headers['x-cr-content-id'], headers['x-cr-video-token'], headers.Authorization]),
					[
						[legacyAvailable ? legacyPssh : fakePssh, 'JA', last[0], `Bearer ${videoOwner.access_token}`],
						[selectedAudioPssh, 'JA', last[1], `Bearer ${audioOwner.access_token}`]
					]
				);
				assert.match(downloads[0].m3u8json.segments[0].uri, legacyAvailable ? /\/JA\/0\// : /\/JA\/current\//);
				assert.match(downloads[1].m3u8json.segments[0].uri, /\/JA\/current\//);
				assert.deepEqual(licenseRequests, [
					{ token: last[0], pssh: legacyAvailable ? legacyPssh : fakePssh },
					{ token: last[1], pssh: selectedAudioPssh }
				]);
				assert.match(decrypterCalls[0].command, new RegExp(legacyAvailable ? legacyKey : currentKey));
				assert.match(decrypterCalls[1].command, new RegExp(audioFirst ? japaneseAudioKey : currentKey));
				for (const { binary, executable, command, role } of decrypterCalls) {
					assert.equal(binary, 'shaka-packager');
					assert.equal(executable, '"/fixture/shaka-packager"');
					assert.match(command, new RegExp(`^input=".*\\.${role}\\.enc\\.m4s",stream=${role},output=".*\\.${role}\\.m4s" --enable_raw_key_decryption --keys`));
				}
				assert.equal(pipelineEvents.length, 6);
				assert.deepEqual(
					pipelineEvents.slice(-2).map(({ kind }) => kind),
					['mux', 'archive']
				);
				for (const role of ['video', 'audio']) {
					const transfer = pipelineEvents.findIndex((event) => event.kind === 'transfer' && event.output.includes(`.${role}.`));
					const decrypt = pipelineEvents.findIndex((event) => event.kind === 'decrypt' && event.role === role);
					assert(transfer >= 0 && transfer < decrypt && decrypt < pipelineEvents.length - 2);
				}
				assert.equal(subtitleFetches, 1);
				assert.deepEqual(
					Array.from(muxCalls[0].data, (item) => item.type),
					['Video', 'Audio', 'Subtitle']
				);
				if (legacyAvailable && !keepAllVideos) {
					const legacyLeases = requested.filter(({ family }) => family === '0').map(({ token }) => token);
					assert(legacyLeases.length > 1 && new Set(legacyLeases).size === legacyLeases.length);
					assert.equal(legacyLeases.at(-1), last[0], 'download uses the fresh video lease to replay Legacy');
				}
			}
			return selectedVideoRows();
		};
		for (const options of [{}, { offlineLic: true }, { keepAllVideos: true, audioFirst: true }]) {
			const preview = await run({ ...options, dryRun: true });
			assert(preview.some((row) => /10732 kb\/s.*\[Legacy M\]/.test(row)));
			assert.deepEqual(await run(options), preview);
		}
		assert((await run({ missingLegacy: true })).some((row) => row.includes('[Current M]')));
		const splitCurrent = { keepAllVideos: true, legacyMissingInit: true, audioFirst: true };
		const splitPreview = await run({ ...splitCurrent, dryRun: true });
		assert(splitPreview.some((row) => row.includes('[Current M]')));
		assert.deepEqual(await run(splitCurrent), splitPreview);
		const retryDir = statusFixtureDir('anidl-legacy-retry-');
		try {
			loader.cfgDir = retryDir;
			await run({ keepAllVideos: true, rateLimited: true });
			await run({ keepAllVideos: true, rateLimited: true, olderTv: true });
			await run({ keepAllVideos: true, rateLimited: true, staticPlay: true, dryRun: true });
		} finally {
			loader.cfgDir = original.config;
			removeFixture(retryDir);
		}
		endpoints.api.crunchyDefHeader = { ...original.defaultHeaders, Cookie: 'fixture-unrelated-cookie' };
		const untypedPreview = await run({ untypedLegacy: true, dryRun: true });
		assert(
			untypedPreview.some((row) => row.includes('[Legacy M]')),
			'untyped legacy gets an independently verified binding'
		);
		assert.deepEqual(await run({ untypedLegacy: true }), untypedPreview);
		assert.equal(legacyProfileRequests, 1, 'preview and download in one instance reuse the same verified bearer and device');
		assert.equal(untyped.account_id, undefined);
		for (const options of [{ wrongPlaylistAccount: true }, { missingProfileAccount: true }])
			assert((await run({ ...options, untypedLegacy: true })).some((row) => row.includes('[Current M]')));
		assert.equal(legacyProfileRequests, 2, 'a different bearer requires its own profile');
		const refused = { ...untyped, access_token: 'fixture-profile-refused' };
		service.token = refused;
		loader.loadCRSessions = () => ({ sessions: { legacy: refused } });
		let refusedReads = 0;
		service.req.getData = async (target, options) => {
			refusedReads++;
			assert.equal(target, 'https://api.example.test/profile');
			assert.equal(options.headers.Authorization, 'Bearer ' + refused.access_token);
			assert.equal(options.headers.Cookie, undefined);
			return { ok: false, res: new Response(null, { status: 429 }) };
		};
		assert.equal(await service.downloadEpisode(japanese, { ...mediaOptions, vstream: 'androidtv', astream: 'androidtv', dubLang: ['jpn'], dryRun: true }), false);
		assert.equal(refusedReads, 1, 'a legacy profile refusal stops before playback and is not retried');
		endpoints.api.crunchyDefHeader = original.defaultHeaders;
		const olderPreview = await run({ olderTv: true, dryRun: true });
		assert(olderPreview.some((row) => row.includes('[Legacy M]')));
		assert.deepEqual(await run({ olderTv: true }), olderPreview);
		assert.equal(oldTv.account_id, undefined, 'profile account stays separate from the stored sign-in');
		for (const options of [{ wrongPlaylistAccount: true }, { missingProfileAccount: true }])
			assert((await run({ ...options, olderTv: true })).some((row) => row.includes('[Current M]')));
		const exchange = service.requestRefreshedSession;
		const profile = service.savedAuthStatus;
		const load = loader.loadCRSessions;
		const save = loader.saveRefreshedCRToken;
		const oldExpiry = oldTv.expires;
		const savedAccounts = [];
		try {
			oldTv.expires = new Date(0);
			loader.saveRefreshedCRToken = async (updated, previous) => {
				assert.equal(previous, oldTv);
				savedAccounts.push(updated.account_id);
				return true;
			};
			const owner = service.playbackAuth('androidtv', oldTv, firefox.account_id);
			service.requestRefreshedSession = async () => ({ ...oldTv, account_id: 'different-account', expires: oldExpiry });
			assert.equal(await service.refreshPlaybackOwner(owner), false);
			assert.equal(owner.session, oldTv);
			assert.deepEqual(savedAccounts, []);
			service.requestRefreshedSession = async () => ({ ...oldTv, account_id: firefox.account_id, expires: oldExpiry });
			assert.equal(await service.refreshPlaybackOwner(owner), true);
			assert.deepEqual(savedAccounts, [firefox.account_id]);
			const replacement = { ...oldTv, expires: oldExpiry, access_token: 'fixture-replacement-access' };
			loader.loadCRSessions = () => ({ sessions: { androidtv: replacement } });
			service.requestRefreshedSession = async () => assert.fail('a current replacement should be verified through its profile, without a refresh exchange');
			for (const accountId of ['unexpected-account', undefined, firefox.account_id]) {
				service.savedAuthStatus = async (candidate) => {
					assert.equal(candidate, replacement);
					return { session: candidate, accountId };
				};
				const replacedOwner = service.playbackAuth('androidtv', oldTv, firefox.account_id);
				const matches = accountId === firefox.account_id;
				assert.equal(await service.refreshPlaybackOwner(replacedOwner), matches);
				assert.equal(replacedOwner.session, matches ? replacement : oldTv);
				assert.equal(replacedOwner.verifiedAccountId, firefox.account_id);
			}
			const currentOwner = service.playbackAuth('androidtv', { ...oldTv, expires: oldExpiry }, firefox.account_id);
			service.savedAuthStatus = async (session) => ({ session, accountId: 'unexpected-account' });
			assert.equal(await service.verifyPlaybackOwner(currentOwner, 'Video'), false);
			assert.equal(currentOwner.verifiedAccountId, firefox.account_id);
		} finally {
			service.requestRefreshedSession = exchange;
			service.savedAuthStatus = profile;
			loader.loadCRSessions = load;
			loader.saveRefreshedCRToken = save;
			oldTv.expires = oldExpiry;
		}
		await run({ failTransfer: true });
		assert.equal(decrypterCalls.length, 0);
		failDecrypt = true;
		await run({ offlineLic: true });
		assert.equal(decrypterCalls.length, 1);
	} finally {
		endpoints.api.crunchyDefHeader = original.defaultHeaders;
		endpoints.domain = original.domain;
		loader.loadCRSessions = original.load;
		keys.getKeysWVD = original.play;
		keys.getOfflineKeysWVD = original.offline;
		executable.exec = original.exec;
		service.cfg.bin = original.bin;
		service.token = original.token;
		service.req = original.req;
	}
}
output.log('Crunchy global two-pass consumer contract passed');
