import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import output from 'node:console';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import ts from 'typescript';

const { AbortController, AbortSignal, Response } = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const logs = [];
const log = {
	info() {},
	warn(...args) {
		logs.push(args);
	},
	debug(...args) {
		logs.push(args);
	}
};
function transpile(file) {
	return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	}).outputText;
}
function compile(file, deps, overrides = {}, code = transpile(file)) {
	const module = { exports: {} };
	vm.runInNewContext(
		code,
		{
			module,
			exports: module.exports,
			require: (id) => deps[id] ?? (id === './module.http-rate-limit' ? rateLimits : require(id)),
			URL,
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
const webProfiles = compile('modules/module.crunchy-phone-auth.ts', {
	'./module.web-profile': compile('modules/module.web-profile.ts', {}),
	'./module.api-urls': { api: {}, domain: {} },
	'./module.crunchy-device-auth': {},
	'./module.crunchy-phone-runtime': {}
});
const lang = { findLang: () => ({ code: 'en' }), languages: [] };
const mpd = compile('modules/module.transform-mpd.ts', { './module.langsData': lang, './log': { console: log }, './module.fetch': { Req: class {} } });
const catalogModule = compile('modules/module.crunchy-video-catalog.ts', {});
const recoveryModule = compile('modules/module.crunchy-playback-recovery.ts', {});
const forkDisplay = compile('modules/module.fork-display.ts', {});
let fakeNow = 0;
const schedulerModule = compile('modules/module.crunchy-discovery-scheduler.ts', { './module.crunchy-video-catalog': catalogModule }, { performance: { now: () => fakeNow } });
schedulerModule.defaultDiscoveryClock.sleep = async (ms) => {
	fakeNow += ms;
};
schedulerModule.defaultDiscoveryClock.random = () => 0;
const helper = compile('modules/module.crunchy-manifests.ts', {
	'./module.transform-mpd': mpd,
	'./log': { console: log },
	'./module.langsData': lang,
	'./module.crunchy-video-catalog': catalogModule
});
const parseHlsMaster = (body) => {
	const parser = new (require('m3u8-parser').Parser)();
	parser.push(body);
	parser.end();
	return parser.manifest;
};
const requestedEnglish = { code: 'eng', locale: 'en', cr_locale: 'en-US' };
const inBandAudio = parseHlsMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\nhttps://cdn.example.test/video.m3u8\n');
assert.equal(helper.formatHlsAudio(inBandAudio, inBandAudio.playlists[0], requestedEnglish), 'Audio: carried in the selected HLS variant (no separate audio playlist).');
const unknownAudio = parseHlsMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d401f"\nhttps://cdn.example.test/video.m3u8\n');
assert.equal(helper.formatHlsAudio(unknownAudio, unknownAudio.playlists[0], requestedEnglish), 'Audio: the HLS manifest does not identify an audio rendition for this variant.');
const missingHlsGroup = parseHlsMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="missing"\nhttps://cdn.example.test/video.m3u8\n');
assert.equal(helper.formatHlsAudio(missingHlsGroup, missingHlsGroup.playlists[0], requestedEnglish), 'Audio: HLS variant references an unavailable audio group (missing).');
const mismatchedHlsLanguage = parseHlsMaster(
	'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Japanese",LANGUAGE="ja",DEFAULT=YES,URI="https://cdn.example.test/audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="audio"\nhttps://cdn.example.test/video.m3u8\n'
);
const mismatchedHlsOutput = helper.formatHlsAudio(mismatchedHlsLanguage, mismatchedHlsLanguage.playlists[0], requestedEnglish);
assert(mismatchedHlsOutput.includes('[1] Japanese [A:ja] (separate playlist)'));
assert(mismatchedHlsOutput.includes('The requested audio language is not advertised in this group.'));
assert.equal(helper.selectHlsAudio(mismatchedHlsLanguage, mismatchedHlsLanguage.playlists[0], requestedEnglish).selected, undefined);
const hlsMedia = helper.parseHlsTransferPlaylist(
	'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="../keys/key.bin",IV=0x00000000000000000000000000000001\n#EXTINF:4,\nsegment.ts?sig=synthetic\n#EXT-X-ENDLIST\n',
	'https://cdn.example.test/show/video/index.m3u8?sig=synthetic'
);
assert.equal(hlsMedia.mediaSequence, 7);
assert.equal(hlsMedia.segments[0].uri, 'https://cdn.example.test/show/video/segment.ts?sig=synthetic');
assert.equal(hlsMedia.segments[0].key.uri, 'https://cdn.example.test/show/keys/key.bin');
assert.throws(
	() =>
		helper.parseHlsTransferPlaylist(
			'#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"\n#EXTINF:4,\npart.ts\n',
			'https://cdn.example.test/media.m3u8'
		),
	/AniDL does not support FairPlay DRM/
);
assert.throws(() => helper.assertSupportedHlsEncryption('#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://synthetic"\n'), /AniDL does not support FairPlay DRM/);
assert.equal(helper.hasFairPlay('#EXT-X-KEY:METHOD=AES-128,URI="https://example.test/key?note=x,KEYFORMAT=com.apple.streamingkeydelivery,foo"'), false);
assert.throws(
	() =>
		helper.assertSupportedHlsEncryption(
			'#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,KEYFORMAT="synthetic.other"\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://synthetic"\n'
		),
	/AniDL does not support FairPlay DRM/
);
assert.throws(
	() => helper.assertSupportedHlsEncryption('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://synthetic.test/key"\n'),
	/HLS encryption method or key format is not supported/
);
assert.throws(
	() => helper.parseHlsTransferPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="skd://synthetic"\n#EXTINF:4,\npart.ts\n', 'https://cdn.example.test/media.m3u8'),
	/AniDL does not support FairPlay DRM/
);
assert.throws(() => helper.parseHlsTransferPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128\n#EXTINF:4,\npart.ts\n', 'https://cdn.example.test/media.m3u8'), /key URI is missing/);
const initMap = '#EXT-X-MAP:URI="init.mp4",BYTERANGE="64@0"';
const twoHlsSegments = (first, second) => `#EXTM3U\n${first}\n#EXTINF:4,\nfirst.m4s\n${second}\n#EXTINF:4,\nsecond.m4s\n#EXT-X-ENDLIST\n`;
const initMapUrl = 'https://cdn.example.test/media.m3u8';
assert.equal(helper.parseHlsTransferPlaylist(twoHlsSegments(initMap, initMap.replace('init.mp4', './init.mp4')), initMapUrl).segments.length, 2);
for (const [first, second] of [
	['', initMap],
	[initMap, initMap.replace('init.mp4', 'next-init.mp4')],
	[initMap, initMap.replace('64@0', '64@64')],
	[initMap, initMap.replace('64@0', '128@0')]
]) {
	assert.throws(() => helper.parseHlsTransferPlaylist(twoHlsSegments(first, second), initMapUrl), /initialization segment changes/);
}
const manifest = (id, bandwidth = 8000000) =>
	`<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="PT4S" minBufferTime="PT1S"><BaseURL>https://cdn.example.test/${id}/</BaseURL><Period><AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"><cenc:pssh>${Buffer.from(`fake-${id}`).toString('base64')}</cenc:pssh></ContentProtection><Representation id="v" bandwidth="${bandwidth}" width="1920" height="1080"><SegmentTemplate timescale="1" duration="2" initialization="init.mp4" media="seg-$Number$.m4s" startNumber="1"/></Representation></AdaptationSet></Period></MPD>`;
const defaultManifest = manifest('default').replace(
	'</Period>',
	'<AdaptationSet mimeType="audio/mp4" lang="en"><Representation id="a" bandwidth="128000"><SegmentTemplate timescale="1" duration="2" initialization="audio-init.mp4" media="audio-$Number$.m4s" startNumber="1"/></Representation></AdaptationSet></Period>'
);
const defaultParsed = await mpd.parse(defaultManifest);
const fakePssh = Buffer.from('fake-default').toString('base64');
assert.equal(defaultParsed['cdn.example.test'].video[0].pssh_wvd, fakePssh);
assert.equal(defaultParsed['cdn.example.test'].audio[0].pssh_wvd, fakePssh);
const selectedVideo = await mpd.parse(defaultManifest, undefined, undefined, { selection: { kind: 'video', period: 1, adaptation: 1, representation: 1 } });
assert.equal(selectedVideo['cdn.example.test'].video.length, 1);
assert.equal(selectedVideo['cdn.example.test'].audio.length, 0);
const relativeManifest = defaultManifest.replace('https://cdn.example.test/default/', 'video/');
const selectedRelative = await mpd.parse(relativeManifest, undefined, undefined, {
	selection: { kind: 'video', period: 1, adaptation: 1, representation: 1, baseUrlOrdinals: [1, 0, 0, 0], manifestUrl: 'https://example.test/episode/manifest.mpd?sig=source' }
});
assert.equal(selectedRelative['example.test'].video[0].segments[0].map.uri, 'https://example.test/episode/video/init.mp4');

const selectedAudio = await mpd.parse(defaultManifest, undefined, undefined, { selection: { kind: 'audio' } });
assert.equal(selectedAudio['cdn.example.test'].audio.length, 1);
assert.equal(selectedAudio['cdn.example.test'].video.length, 0);
const multiAudioManifest = defaultManifest
	.replace(
		'</Representation></AdaptationSet></Period>',
		'</Representation><Representation id="a-high" bandwidth="192000"><SegmentTemplate timescale="1" duration="2" initialization="high-init.mp4" media="high-$Number$.m4s"/></Representation></AdaptationSet></Period>'
	)
	.replace(
		'</Period>',
		'<AdaptationSet mimeType="audio/mp4" lang="ja"><Representation id="other" bandwidth="256000"><SegmentTemplate timescale="1" duration="2" initialization="other-init.mp4" media="other-$Number$.m4s"/></Representation></AdaptationSet></Period>'
	);
const requestedAudio = await mpd.parse(multiAudioManifest, undefined, undefined, { selection: { kind: 'audio', language: 'en' } });
assert.equal(requestedAudio['cdn.example.test'].audio.length, 1);
assert.equal(requestedAudio['cdn.example.test'].audio[0].bandwidth, 192000);
assert.match(requestedAudio['cdn.example.test'].audio[0].segments[0].map.uri, /high-init\.mp4$/);

const heads = [];
const suppliedHeadUserAgent = 'AniDL synthetic MPD client/1.0';
let headResult = { ok: true, res: { headers: { get: () => '150' } } };
const mpdWithHeads = compile('modules/module.transform-mpd.ts', {
	'./module.langsData': lang,
	'./log': { console: log },
	'./module.fetch': {
		Req: class {
			async getData(target, options) {
				heads.push([target, options.method, options.headers]);
				return headResult;
			}
		}
	}
});
const twoBases = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><BaseURL>http://[broken</BaseURL><BaseURL>https://cdn.example.test/chosen/</BaseURL><Period><AdaptationSet mimeType="video/mp4"><Representation id="other" bandwidth="1000000" width="1280" height="720"><BaseURL>other.mp4</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase></Representation><Representation id="selected" bandwidth="8000000" width="1920" height="1080"><BaseURL>selected.mp4?sig=good</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase></Representation></AdaptationSet></Period></MPD>`;
const selection = { kind: 'video', period: 1, adaptation: 1, representation: 2, baseUrlOrdinals: [2, 0, 0, 1] };
const selectedBase = await mpdWithHeads.parse(twoBases, undefined, undefined, { selection, userAgent: suppliedHeadUserAgent });
assert.equal(heads.length, 1);
assert.deepEqual(heads[0].slice(0, 2), ['https://cdn.example.test/chosen/selected.mp4?sig=good', 'head']);
assert.deepEqual({ ...heads[0][2] }, { 'User-Agent': suppliedHeadUserAgent });
assert.equal(selectedBase['cdn.example.test'].video.length, 1);
heads.length = 0;
await assert.rejects(mpdWithHeads.parse(twoBases, undefined, undefined, { selection: { ...selection, baseUrlOrdinals: [3, 0, 0, 1] } }), /BaseURL locator/);
assert.equal(heads.length, 0);
await assert.rejects(mpdWithHeads.parse(twoBases.replace('</MPD>', '<Period/></MPD>'), undefined, undefined, { selection }), /single static Period/);
await assert.rejects(mpdWithHeads.parse(twoBases.replace('type="static"', 'type="dynamic"'), undefined, undefined, { selection }), /single static Period/);
await assert.rejects(mpdWithHeads.parse(twoBases.replace('type="static"', 'type=""'), undefined, undefined, { selection: { kind: 'audio' } }), /single static Period/);
assert.equal(heads.length, 0);
const twoTemplates = twoBases.replace(
	'<BaseURL>selected.mp4?sig=good</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase>',
	'<BaseURL>selected/</BaseURL><SegmentTemplate timescale="1" duration="2" initialization="init.mp4?sig=good" media="seg-$Number$.m4s?sig=good"/>'
);
const selectedTemplate = await mpdWithHeads.parse(twoTemplates, undefined, undefined, { selection });
assert.equal(heads.length, 0);
assert.equal(selectedTemplate['cdn.example.test'].video[0].segments[0].map.uri, 'https://cdn.example.test/chosen/selected/init.mp4?sig=good');
assert.equal(selectedTemplate['cdn.example.test'].video[0].segments[0].uri, 'https://cdn.example.test/chosen/selected/seg-1.m4s?sig=good');
const audioBase = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><BaseURL>https://first.example.test/a/</BaseURL><BaseURL>https://second.example.test/a/</BaseURL><Period><AdaptationSet mimeType="audio/mp4" lang="en-US"><Representation id="low" bandwidth="128000"><BaseURL>low.mp4</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase></Representation><Representation id="high" bandwidth="192000"><BaseURL>high.mp4?sig=audio</BaseURL><SegmentBase indexRange="100-120"><Initialization range="0-99"/></SegmentBase></Representation></AdaptationSet></Period></MPD>`;
const audioSelected = await mpdWithHeads.parse(audioBase, undefined, undefined, {
	selection: { kind: 'audio', language: 'en-US', serverOrdinal: 2, manifestUrl: 'https://example.test/audio.mpd' },
	userAgent: suppliedHeadUserAgent
});
assert.equal(heads.length, 1);
assert.deepEqual(heads[0].slice(0, 2), ['https://second.example.test/a/high.mp4?sig=audio', 'head']);
assert.deepEqual({ ...heads[0][2] }, { 'User-Agent': suppliedHeadUserAgent });
assert.equal(audioSelected['second.example.test'].audio[0].bandwidth, 192000);
heads.length = 0;
const audioRegistry = compile('modules/module.langsData.ts', {});
const audioGuard = (locale) => helper.dashAudioLanguageGuard(audioRegistry.findLang(locale), audioRegistry.languages, false).accepts;
const audioUrl = (locale, filename) => `https://cdn.example.test/static/majin/item/clean/cenc/dash/audio/main/${locale}/${filename}`;
const isJapaneseAudio = audioGuard('ja-JP');
assert(isJapaneseAudio(audioUrl('JA-JP', 'init.mp4')));
assert(!isJapaneseAudio(audioUrl('frfr', 'audio.mp4')));
assert(isJapaneseAudio(audioUrl('xyzq', 'audio.mp4')), 'an unrecognized path locale supplies no conflicting evidence');
assert(isJapaneseAudio('https://cdn.example.test/other/audio.mp4?path=/dash/audio/main/frfr/'));
assert(!isJapaneseAudio('https://cdn.example.test/audio/main/jajp/dash/audio/main/frfr/audio.mp4'));
assert(audioGuard('es-LA')(audioUrl('es419', 'audio.mp4')));
assert(audioGuard('en-IN')(audioUrl('enus', 'audio.mp4')), 'both English locales use the same dub code');
assert(!audioGuard('ar-SA')(audioUrl('arme', 'audio.mp4')), 'different dub codes can share a generic subtitle locale');

const audioSelection = { kind: 'audio', language: 'en-US', serverOrdinal: 2, manifestUrl: 'https://example.test/audio.mpd' };
const twoLocaleBases = audioBase.replaceAll('/a/', '/dash/audio/main/');
const guardedAudioBase = twoLocaleBases.replace('>low.mp4<', '>enus/low.mp4<').replace('>high.mp4?', '>frfr/high.mp4?');
const alternateAudioServer = twoLocaleBases
	.replace('first.example.test/dash/audio/main/', 'first.example.test/dash/audio/main/enus/')
	.replace('second.example.test/dash/audio/main/', 'second.example.test/dash/audio/main/frfr/');
for (const [xml, server, bitrate, file] of [
	[guardedAudioBase, 'second.example.test', 128000, 'low.mp4'],
	[alternateAudioServer, 'first.example.test', 192000, 'high.mp4?sig=audio']
]) {
	const selected = await mpdWithHeads.parse(xml, undefined, undefined, { selection: audioSelection, acceptAudioUrl: audioGuard('en-US') });
	assert.equal(selected[server].audio[0].bandwidth, bitrate);
	assert.deepEqual(
		heads.map(([url, method]) => [url, method]),
		[[`https://${server}/dash/audio/main/enus/${file}`, 'head']]
	);
	heads.length = 0;
}
const rejectedAudioDecisions = [];
const noMatchingAudio = await mpdWithHeads.parse(guardedAudioBase.replace('>enus/', '>frfr/'), undefined, undefined, {
	selection: audioSelection,
	acceptAudioUrl: audioGuard('en-US'),
	observeAudioCandidate: ({ decision }) => rejectedAudioDecisions.push(decision)
});
assert.deepEqual(Object.keys(noMatchingAudio), []);
assert.equal(heads.length, 0, 'rejected audio files are not probed');
assert.deepEqual(rejectedAudioDecisions, Array(4).fill('excluded-url-language'), 'every server alternative is reported once and none is selected');

const audioList = (name, bandwidth, init, last) =>
	`<Representation id="${name}" bandwidth="${bandwidth}"><SegmentList duration="2"><Initialization sourceURL="${audioUrl(init, 'init.mp4')}"/><SegmentURL media="${audioUrl('jajp', 'first.m4s')}"/><SegmentURL media="${audioUrl(last, 'last.m4s')}"/></SegmentList></Representation>`;
const listWithOverrides = `<MPD type="static" mediaPresentationDuration="PT4S"><BaseURL>${audioUrl('frfr', '')}</BaseURL><Period><AdaptationSet mimeType="audio/mp4" lang="ja-JP">${audioList('valid', 128000, 'jajp', 'jajp')}${audioList('wrong-init', 192000, 'frfr', 'jajp')}${audioList('wrong-tail', 256000, 'jajp', 'frfr')}</AdaptationSet></Period></MPD>`;
for (const options of [{ requestedAudio: audioRegistry.findLang('ja-JP') }, { selection: { ...audioSelection, language: 'ja-JP' } }]) {
	const { audio: tracks } = (await mpdWithHeads.parse(listWithOverrides, undefined, undefined, { ...options, acceptAudioUrl: isJapaneseAudio }))['cdn.example.test'];
	assert.deepEqual(
		Array.from(tracks, ({ bandwidth }) => bandwidth),
		[128000]
	);
	assert.deepEqual(
		Array.from(tracks[0].segments, ({ uri }) => uri),
		[audioUrl('jajp', 'first.m4s'), audioUrl('jajp', 'last.m4s')]
	);
}
assert.equal(heads.length, 0);

for (const [ok, length] of [
	[false, '150'],
	[true, '0'],
	[true, '-1'],
	[true, '9007199254740992'],
	[true, '150junk'],
	[true, '']
]) {
	headResult = { ok, res: { status: ok ? 200 : 403, headers: { get: () => length } } };
	await assert.rejects(mpdWithHeads.parse(twoBases, undefined, undefined, { selection }), /Selected SIDX HEAD/);
	await assert.rejects(
		mpdWithHeads.parse(audioBase, undefined, undefined, { selection: { kind: 'audio', language: 'en-US', serverOrdinal: 2, manifestUrl: 'https://example.test/audio.mpd' } }),
		/Selected SIDX HEAD/
	);
}
headResult = { ok: false, res: { status: 403, headers: { get: () => '150' } } };
const legacyHeadManifest = twoBases
	.replace('<BaseURL>http://[broken</BaseURL>', '')
	.replace(
		'</Period>',
		'<AdaptationSet mimeType="audio/mp4" lang="en"><Representation id="audio" bandwidth="128000"><SegmentTemplate timescale="1" duration="2" initialization="audio-init.mp4" media="audio-$Number$.m4s"/></Representation></AdaptationSet></Period>'
	);
const defaultHeadParsed = await mpdWithHeads.parse(legacyHeadManifest);
assert(
	defaultHeadParsed['cdn.example.test'].video.some((track) => track.segments.length > 0),
	'default parser retains its legacy HEAD handling'
);
logs.length = 0;
heads.length = 0;
headResult = { ok: true, res: { headers: { get: () => '150' } } };

const legacyUrls = (url) => Array.from(helper.legacyManifestCandidates(url), (candidate) => candidate.url);
const url = 'https://example.test/static/majin/7/clean/cenc/dash/movie.mpd?x=%2f&x=+&sig=a%3Db';
assert.deepEqual(legacyUrls(url), [
	'https://example.test/static/7/0/clean/dash/movie.mpd?x=%2f&x=+&sig=a%3Db',
	'https://example.test/static/7/1/clean/dash/movie.mpd?x=%2f&x=+&sig=a%3Db'
]);
const realShape = 'https://example.test/v2/manifest/GE00384054ENUS/static/majin/e00384054a00384700enus/clean/cenc/dash/manifest.mpd?x=%2f&x=+&sig=a%3Db';
assert.deepEqual(legacyUrls(realShape), [
	'https://example.test/v2/manifest/GE00384054ENUS/static/e00384054a00384700enus/0/clean/dash/manifest.mpd?x=%2f&x=+&sig=a%3Db',
	'https://example.test/v2/manifest/GE00384054ENUS/static/e00384054a00384700enus/1/clean/dash/manifest.mpd?x=%2f&x=+&sig=a%3Db'
]);
assert.deepEqual(legacyUrls('https://example.test/v2/static/123456/0/clean/dash/manifest.mpd?sig=%2B'), [
	'https://example.test/v2/static/123456/1/clean/dash/manifest.mpd?sig=%2B'
]);
assert.deepEqual(legacyUrls('https://example.test/hardsub/en/movie.mpd?clean/dash/'), []);
const signedPlaylist = 'https://www.example.test/playlist/v1/manifest/header.payload.signature/dash/manifest.mpd?playbackGuid=lease%2B1&accountid=owner&extra=private';
const signedPlayback = {
	url: signedPlaylist,
	playlistOrigin: 'https://www.example.test',
	playbackOrigin: 'https://play.example.test',
	contentId: 'EPISODE',
	assetId: 'asset1',
	accountId: 'owner'
};
const signedCandidates = Array.from(helper.legacyManifestCandidates(signedPlaylist, signedPlayback), ({ family, url }) => ({ family, url }));
assert.deepEqual(
	signedCandidates,
	[0, 1].map((index) => ({
		family: `Legacy ${index}`,
		url: `https://play.example.test/v2/manifest/EPISODE/static/asset1/${index}/clean/dash/manifest.mpd?playbackGuid=lease%2B1&accountid=owner`
	}))
);
for (const rejected of [
	signedPlaylist.replace('https://www.', 'https://other.'),
	signedPlaylist.replace('/dash/manifest.mpd', '/hls/manifest.m3u8'),
	signedPlaylist.replace('playbackGuid=lease%2B1', 'downloadGuid=lease%2B1'),
	signedPlaylist.replace('accountid=owner', 'accountid=other'),
	signedPlaylist + '&playbackGuid=other',
	signedPlaylist + '&accountid=owner',
	signedPlaylist + '&downloadGuid=other'
])
	assert.equal(helper.legacyManifestCandidates(rejected, { ...signedPlayback, url: rejected }).length, 0, rejected);
assert.equal(helper.legacyManifestCandidates(signedPlaylist.replace('lease%2B1', 'new-lease'), signedPlayback).length, 0, 'only the original lease can supply context');
assert.equal(helper.legacyManifestCandidates(signedPlaylist, { ...signedPlayback, assetId: undefined }).length, 0);
assert.equal(helper.legacyManifestCandidates(signedPlaylist, { ...signedPlayback, contentId: '../other' }).length, 0);
const signedExtras = await helper.optionalManifests(
	{
		async getData(url, options) {
			assert.equal(options.headers['X-Synthetic-Manifest'], url);
			return { ok: true, res: { status: 200, text: async () => manifest('relative').replace('https://cdn.example.test/relative/', 'media/') } };
		}
	},
	signedPlaylist,
	(url) => ({ headers: { 'X-Synthetic-Manifest': url } }),
	{ code: 'en' },
	false,
	signedPlayback
);
assert.equal(signedExtras.length, 2);
assert.equal(
	signedExtras[0].playlists['play.example.test'].video[0].segments[0].map.uri,
	'https://play.example.test/v2/manifest/EPISODE/static/asset1/0/clean/dash/media/init.mp4'
);
const current = await mpd.parse(manifest('current'), undefined, undefined, { videoOnly: true });
const calls = [];
const req = {
	async getData(candidate, options) {
		calls.push([candidate, options]);
		return { ok: true, res: { status: 200, text: async () => manifest(candidate.includes('/0/') ? 'zero' : 'one', 9000000) } };
	}
};
const extra = await helper.optionalManifests(req, url, () => ({}), { code: 'en' }, false);
assert.equal(calls.length, 2);
assert(calls.every(([, options]) => options.quietErrors && options.signal));
const qualities = helper.videoQualities(current, extra, 1);
assert.equal(qualities.length, 3);
assert.equal(qualities[2].family, 'Legacy 0');
assert.equal(qualities[2].pssh_wvd, Buffer.from('fake-zero').toString('base64'));
assert.equal(qualities[2].segments.length, 2);
assert.match(qualities[2].segments[0].map.uri, /zero\/init\.mp4$/);
assert.match(qualities[2].resolutionText, /9000 kb\/s/);
assert.match(helper.videoQualities(current, extra, 1, false, 'jpn')[2].resolutionText, /\[Legacy M\] \[V:jpn\]$/);
assert.match(helper.videoQualities(current, [], 1, false, 'eng')[0].resolutionText, /\[Current M\] \[V:eng\]$/);
const same = await mpd.parse(manifest('zero', 9000000), undefined, undefined, { videoOnly: true });
assert.equal(
	helper.videoQualities(
		current,
		[
			{ family: 'Legacy 0', playlists: same },
			{ family: 'Legacy 1', playlists: same }
		],
		5
	).length,
	2
);
for (const response of [
	{ ok: false, res: { status: 404 } },
	{ ok: false, res: { status: 403 } },
	{ ok: true, res: { status: 200, text: async () => '<MPD><bad></MPD>' } },
	{ ok: true, res: { status: 200, text: async () => '<MPD />' } }
]) {
	assert.equal((await helper.optionalManifests({ getData: async () => response }, url, () => ({}), { code: 'en' }, false)).length, 0);
}
assert.equal(logs.length, 0);
await helper.optionalManifests({ getData: async () => ({ ok: false, res: { status: 403 } }) }, url, () => ({}), { code: 'en' }, true);
assert(logs.some((args) => String(args[0]).includes('403')));
const limitedResponse = new Response(null, { status: 429, headers: { 'Retry-After': '20' } });
for (const [reply, starts] of [
	[() => ({ ok: false, res: limitedResponse }), 2],
	[() => ({ ok: false, error: { res: limitedResponse } }), 2],
	[
		(options) => {
			options.onResponse(limitedResponse);
			throw new Error('transport closed after the headers');
		},
		1
	]
]) {
	const attempted = [];
	const signals = [];
	await assert.rejects(
		helper.optionalManifests(
			{
				getData: async (candidate, options) => {
					attempted.push(candidate);
					signals.push(options.signal);
					assert.equal(options.skipErrorBody, true);
					return reply(options);
				}
			},
			url,
			() => ({}),
			{ code: 'en' },
			false
		),
		(error) => error instanceof helper.LegacyManifestRateLimit && error.response === limitedResponse
	);
	assert.deepEqual(attempted, legacyUrls(url).slice(0, starts));
	assert(signals.every((signal) => signal.aborted));
}
const sidx = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><BaseURL>https://cdn.example.test/</BaseURL><Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="8000000" width="1920" height="1080"><BaseURL>video.mp4</BaseURL><SegmentBase indexRange="100-200"><Initialization range="0-99"/></SegmentBase></Representation></AdaptationSet></Period></MPD>`;
assert.equal(
	(await helper.optionalManifests({ getData: async () => ({ ok: true, res: { status: 200, text: async () => sidx } }) }, url, () => ({}), { code: 'en' }, false)).length,
	0
);

const timedHelper = compile(
	'modules/module.crunchy-manifests.ts',
	{ './module.transform-mpd': mpd, './log': { console: log }, './module.langsData': lang, './module.crunchy-video-catalog': catalogModule },
	{ setTimeout: (fn) => setTimeout(fn, 0) }
);
const timedSignals = [];
const expired = await timedHelper.optionalManifests(
	{
		getData: async (candidate, options) => {
			timedSignals.push(options.signal);
			return { ok: true, res: { status: 200, text: async () => (candidate.includes('/1/clean/') ? manifest('one') : new Promise(() => {})) } };
		}
	},
	url,
	() => ({}),
	{ code: 'en' },
	false
);
assert.equal(expired.length, 1);
assert.equal(expired[0].family, 'Legacy 1', 'the healthy candidate remains available when its peer times out');
assert.equal(timedSignals.length, 2);
assert(timedSignals.every((signal) => signal.aborted));
let limitedStarts = 0;
await assert.rejects(
	timedHelper.optionalManifests(
		{
			getData: async (_candidate, options) => {
				limitedStarts++;
				options.onResponse(limitedResponse);
				return new Promise(() => {});
			}
		},
		url,
		() => ({}),
		{ code: 'en' },
		false
	),
	(error) => error instanceof timedHelper.LegacyManifestRateLimit && error.response === limitedResponse
);
assert.equal(limitedStarts, 1, 'a received 429 stays terminal when response disposal stalls until the shared deadline');

const originalTrack = current['cdn.example.test'].video[0];
const makeFamily = (name, count, baseBandwidth, server) => ({
	[server]: {
		audio: [],
		video: Array.from({ length: count }, (_, i) => ({
			...originalTrack,
			bandwidth: baseBandwidth + i * 1000,
			quality: { width: 640 + i * 320, height: 360 + i * 180 },
			segments: originalTrack.segments.map((segment) => ({ ...segment, uri: `https://${server}/${name}/${i}/${segment.number}` })),
			pssh_wvd: `${name}-${i}`
		}))
	}
});
const fourteen = helper.videoQualities(
	makeFamily('current', 4, 1000000, 'current.example.test'),
	[
		{ family: 'Legacy 0', playlists: makeFamily('legacy0', 5, 2000000, 'zero.example.test') },
		{ family: 'Legacy 1', playlists: makeFamily('legacy1', 5, 3000000, 'one.example.test') }
	],
	2
);
assert.equal(fourteen.length, 14);
assert.equal(fourteen[13].family, 'Legacy 1');
assert.equal(fourteen[11].family, 'Legacy 1');
assert.equal(fourteen[13].server, 'one.example.test');
assert.equal(fourteen[13].pssh_wvd, 'legacy1-4');
assert.match(fourteen[13].segments[0].uri, /legacy1\/4/);

const invalidTracks = [
	{ ...originalTrack, quality: { width: 0, height: 1080 } },
	{ ...originalTrack, quality: { width: 1920, height: -1 } },
	{ ...originalTrack, quality: { width: NaN, height: 1080 } },
	{ ...originalTrack, bandwidth: 0 },
	{ ...originalTrack, bandwidth: Infinity }
];
const invalidMap = { 'invalid.example.test': { audio: [], video: invalidTracks } };
logs.length = 0;
assert.equal(helper.videoQualities(current, [{ family: 'Legacy 0', playlists: invalidMap }], 1).length, 1);
assert.equal(logs.length, 0);
assert.equal(helper.videoQualities(current, [{ family: 'Legacy 0', playlists: invalidMap }], 1, true).length, 1);
assert.equal(logs.filter((entry) => String(entry[0]).includes('invalid video metadata')).length, invalidTracks.length);

const selectedLogs = [];
const sideEffects = [];
const timeline = [];
let optionalCalls = 0;
let optionalDebug = false;
const optionalUrls = [];
const keyInputs = [];
const downloaderInputs = [];
const muxInputs = [];
const subtitleWrites = new Map();
const audioSubtitleUrl = 'https://subtitle.example.test/audio-signs.vtt?sig=synthetic';
const videoSubtitleUrl = 'https://subtitle.example.test/video-signs.vtt';
const frenchSubtitleUrl = 'https://subtitle.example.test/french-subtitle.vtt?sig=synthetic';
const japaneseCaptionUrl = 'https://subtitle.example.test/japanese-caption.vtt?sig=synthetic';
const subtitleBody = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nSynthetic audio signs\n';
const licenseOrigin = 'https://license.example.test';
let licenseStatus = 200;
let distinctFixtureLicenseKeys = false;
let distinctFixtureLicenseIndex = 0;
const parseFixtureLicense = (body) => {
	const payload = body.toString();
	assert(payload.startsWith('fixture-license-response'));
	if (distinctFixtureLicenseKeys) {
		const role = payload.endsWith(':audio') ? 'audio' : 'video';
		return [{ kid: `fixture-${role}-kid`, key: `fixture-${role}-key` }];
	}
	assert.equal(payload, 'fixture-license-response');
	return [{ kid: 'fixture-kid', key: 'fixture-key' }];
};
const fixtureLicenseRequest = async (url, { method, body, headers, traceHttp }) => {
	assert.equal(traceHttp, true, 'streaming license POSTs opt into full debug traces');
	const backend = body.toString() === 'fixture-widevine-challenge' ? 'widevine' : 'playready';
	assert.equal(body.toString(), `fixture-${backend}-challenge`);
	assert.equal(method, 'POST');
	assert.equal(url, `${licenseOrigin}/${backend}`);
	const role = headers['x-cr-video-token'] === 'audio-token' || distinctFixtureLicenseIndex > 0 ? 'audio' : 'video';
	distinctFixtureLicenseIndex++;
	const responseBody = distinctFixtureLicenseKeys ? `fixture-license-response:${role}` : 'fixture-license-response';
	timeline.push({ kind: 'license', backend, url, headers, responseBody });
	return { ok: licenseStatus === 200, res: new globalThis.Response(responseBody, { status: licenseStatus }) };
};
// Exercise the production POST and response handling, with in-memory devices and transport.
const cdmCode = transpile('modules/cdm.ts');
const loadFixtureCdm = (
	devices,
	{ reads = [], inspected = [], widevineFiles = { 'fixture.wvd': 'WVD-fixture' }, rejectWvd = false, rejectPair = false, errors = [], warnings = [] } = {}
) =>
	compile(
		'modules/cdm.ts',
		{
			fs: {
				existsSync: (dir) => {
					assert([path.join('/synthetic', 'widevine'), path.join('/synthetic', 'playready')].includes(dir));
					return devices.includes(path.basename(dir));
				},
				readdirSync: (dir) => (dir.endsWith('widevine') ? Object.keys(widevineFiles) : ['fixture.prd']),
				lstatSync: (file) => {
					inspected.push(path.basename(file));
					const contents = widevineFiles[path.basename(file)];
					return { size: Buffer.byteLength(contents ?? ''), isFile: () => contents !== null };
				},
				readFileSync: (file, encoding) => {
					reads.push(path.basename(file));
					const contents = widevineFiles[path.basename(file)] ?? 'fixture-prd';
					return encoding ? contents : Buffer.from(contents);
				}
			},
			'./module.cfg-loader': { workingDir: '/synthetic' },
			'./log': { console: { ...log, error: (message) => errors.push(message), warn: (message) => warnings.push(message) } },
			widevine: {
				LicenseType: { STREAMING: 1 },
				Widevine: {
					init: () => {
						if (rejectPair) throw new Error('synthetic pair initialization failure');
						return {};
					},
					initWVD: () => {
						if (rejectWvd) throw new Error('synthetic initialization failure');
						return { createSession: () => ({ generateChallenge: () => Buffer.from('fixture-widevine-challenge'), parseLicense: parseFixtureLicense }) };
					}
				}
			},
			'node-playready': { initPRD: () => ({ generateChallenge: () => 'fixture-playready-challenge', parseLicense: parseFixtureLicense }) },
			'./module.fetch': {
				Req: class {
					getData = fixtureLicenseRequest;
				}
			}
		},
		{ TextDecoder: globalThis.TextDecoder },
		cdmCode
	);
const fixtureCdm = loadFixtureCdm(['widevine', 'playready']);
assert.equal(fixtureCdm.cdm, 'widevine', 'prefer Widevine when both devices initialize');
assert.equal(loadFixtureCdm(['playready']).cdm, 'playready');
assert.equal(loadFixtureCdm(['widevine']).cdm, 'widevine');
assert.equal(loadFixtureCdm([]).canDecrypt, false);
{
	const errors = [];
	const warnings = [];
	const pair = {
		device_client_id_blob: 'synthetic widevine_cdm_version oem_crypto_security_patch_level',
		device_private_key: '-----BEGIN PRIVATE KEY-----\nplaceholder\n-----END PRIVATE KEY-----'
	};
	const device = { 'fixture.wvd': 'WVD-fixture' };
	const otherPair = { 'client_id.bin': pair.device_client_id_blob, 'private_key.pem': pair.device_private_key.replaceAll('PRIVATE KEY', 'RSA PRIVATE KEY') };
	const ignored = {
		'README.md': 'WVD-example',
		'GUIDE.MD': pair.device_private_key,
		'notes.txt': 'WVD-example',
		'device.whatever': pair.device_client_id_blob,
		'backup.bin': pair.device_client_id_blob,
		'key.pem': pair.device_private_key,
		'device_private_key.bak': pair.device_private_key,
		'.hidden.wvd': 'WVD-hidden',
		'old.wvd.bak': 'WVD-backup',
		'._device.wvd': 'WVD-metadata',
		'folder.wvd': null
	};
	const uppercasePair = { 'CLIENT_ID.BIN': otherPair['client_id.bin'], 'PRIVATE_KEY.PEM': otherPair['private_key.pem'] };
	const mixedPair = { Device_Client_ID_Blob: pair.device_client_id_blob, DEVICE_Private_Key: pair.device_private_key };
	const mixedExtensions = { 'Client_Id.Bin': otherPair['client_id.bin'], 'Private_Key.PeM': otherPair['private_key.pem'] };
	for (const valid of [pair, otherPair, uppercasePair, mixedPair, mixedExtensions, device, { 'Any device name.WvD': 'WVD-fixture' }]) {
		const reads = [];
		const widevineFiles = { ...valid, ...ignored };
		assert.equal(loadFixtureCdm(['widevine'], { widevineFiles, reads, errors, warnings }).cdm, 'widevine');
		assert.deepEqual(reads.sort(), Object.keys(valid).sort(), 'only the selected device files are read, once each');
	}
	const reads = [];
	const inspected = [];
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: ignored, inspected, reads, errors, warnings }).canDecrypt, false);
	assert.deepEqual(inspected, ['folder.wvd'], 'skip unrelated names before checking file metadata');
	assert.deepEqual(reads, []);
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: { ...device, device_private_key: pair.device_private_key }, reads, errors }).cdm, 'widevine');
	assert.deepEqual(reads, ['fixture.wvd']);
	assert.deepEqual(warnings, []);
	assert.deepEqual(errors, []);
	for (const conflict of [
		{ ...pair, ...device },
		{ ...otherPair, ...device },
		{ ...device, 'second.WVD': 'WVD-second' },
		{ ...device, 'backup.wvd': '' },
		{ ...pair, ...otherPair },
		{ ...mixedPair, ...mixedExtensions },
		{ ...mixedPair, device_client_id_blob: pair.device_client_id_blob },
		{ ...otherPair, 'PRIVATE_KEY.PEM': pair.device_private_key }
	]) {
		for (const files of [conflict, Object.fromEntries(Object.entries(conflict).reverse())]) {
			for (const widevineFiles of [files, { ...ignored, ...files }]) {
				const reads = [];
				assert.equal(loadFixtureCdm(['widevine'], { widevineFiles, reads, errors, warnings }).canDecrypt, false);
				assert.deepEqual(reads, [], 'reject ambiguous input before opening any device');
				assert.deepEqual(errors, []);
				assert.equal(warnings.length, 1);
				assert.match(warnings.pop(), /one.*key pair.*\.wvd/i);
			}
		}
	}
	assert.equal(loadFixtureCdm(['widevine', 'playready'], { widevineFiles: { ...pair, ...device }, errors, warnings }).cdm, 'playready');
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 1);
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: pair, rejectPair: true, errors }).canDecrypt, false);
	assert.match(errors.pop(), /invalid.*key pair.*initialization failed/i);
	for (const widevineFiles of [
		{ device_private_key: pair.device_private_key },
		{ ...pair, device_private_key: 'x'.repeat(8192) },
		{ device_client_id_blob: pair.device_client_id_blob, 'private_key.pem': pair.device_private_key },
		{ ...pair, device_private_key: 'invalid' },
		{ ...pair, device_client_id_blob: 'invalid' }
	]) {
		assert.equal(loadFixtureCdm(['widevine'], { widevineFiles, errors }).canDecrypt, false);
		assert.equal(errors.length, 1);
		errors.length = 0;
	}
}
for (const contents of ['', 'not a device file', 'x'.repeat(8192)]) {
	const errors = [];
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: { 'damaged.WVD': contents }, errors }).canDecrypt, false);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /invalid.*damaged\.WVD/i);
}
{
	const errors = [];
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: {}, errors }).canDecrypt, false);
	assert.equal(loadFixtureCdm(['widevine'], { widevineFiles: { 'README.md': 'Instructions' }, errors }).canDecrypt, false);
	assert.equal(loadFixtureCdm(['widevine'], { errors }).canDecrypt, true);
	assert.deepEqual(errors, [], 'empty folders, guides and recognized devices do not emit invalid-device errors');
	assert.equal(loadFixtureCdm(['widevine'], { rejectWvd: true, errors }).canDecrypt, false);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /invalid.*fixture\.wvd/i);
	errors.length = 0;
	assert.equal(loadFixtureCdm(['widevine', 'playready'], { rejectWvd: true, errors }).cdm, 'playready');
	assert.equal(errors.length, 1);
	assert.match(errors[0], /invalid.*fixture\.wvd/i);
}
let allowTransfer = false;
let parseError = false;
let decrypterCalls = [];
let decryptFailureRole = '';
let extraTransferFailureRole = '';
let currentAudioId = '';
const fullLang = { code: 'eng', name: 'English', locale: 'en', cr_locale: 'en', language: 'English' };
const frenchLang = { code: 'fra', name: 'French', locale: 'fr', cr_locale: 'fr', language: 'French' };
const japaneseLang = { code: 'jpn', name: 'Japanese', locale: 'ja', cr_locale: 'ja', language: 'Japanese' };
const findFixtureLanguage = (value) => [fullLang, frenchLang, japaneseLang].find((item) => [item.code, item.locale, item.cr_locale].includes(value)) ?? fullLang;
const currentMap = makeFamily('current', 4, 1000000, 'current.example.test');
const firefoxProfile = webProfiles.webAuthProfile('firefox', 'darwin');
const firefoxUserAgent = firefoxProfile.userAgent;
const legacySafariProfile = {
	browser: 'safari',
	platform: 'darwin',
	deviceType: 'Safari on Mac',
	userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/99.0 Safari/605.1.15'
};
const chromeProfile = webProfiles.webAuthProfile('chrome', 'darwin');
const chromeUserAgent = chromeProfile.userAgent;
const webSession = {
	auth_type: 'web',
	account_id: 'synthetic-same-account',
	device_id: 'synthetic-web-device',
	access_token: 'synthetic-web-access-token',
	refresh_token: 'synthetic-web-refresh-token',
	expires: new Date(Date.now() + 60_000),
	web_auth_profile: firefoxProfile
};
let savedWebSession = webSession;
let savedPhoneSession;
let savedTvSession;
const originalAudio = {
	bandwidth: 128000,
	language: fullLang,
	default: true,
	pssh_wvd: 'original-audio',
	pssh_prd: 'synthetic-playready-audio',
	segments: [{ uri: 'https://audio.example.test/media?x=1', map: { uri: 'https://audio.example.test/init?x=1' }, duration: 2, timeline: 0 }]
};
function dubFamily(family, bandwidth, server, sourceUrl) {
	const id = /\/manifest\/(ID\d+)\//.exec(sourceUrl)?.[1] || 'unknown';
	const playlists = makeFamily(family, 5, bandwidth, server);
	for (const video of playlists[server].video) {
		video.segments = video.segments.map((segment) => ({ ...segment, uri: `${segment.uri}?dub=${id}` }));
	}
	return playlists;
}
const audioMap = { 'audio.example.test': { video: [], audio: [originalAudio] } };
currentMap['current.example.test'].audio = [originalAudio];
const deps = {
	'./modules/module.fetch': { requestPreview: new AsyncLocalStorage() },
	'./modules/module.account-display': compile('modules/module.account-display.ts', {}),
	'./modules/module.fork-display': forkDisplay,
	'./modules/module.crunchy-session-store': compile('modules/module.crunchy-session-store.ts', {}),
	'./modules/module.crunchy-phone-auth': webProfiles,
	'./package.json': {},
	'./modules/module.crunchy-video-catalog': catalogModule,
	'./modules/module.working-indicator': {
		WorkingIndicator: class {
			start() {}
			stop() {}
			phase() {}
			waiting() {}
		}
	},
	'./modules/module.crunchy-playback-recovery': recoveryModule,
	'./modules/module.account-rate-limits': compile('modules/module.account-rate-limits.ts', {}),
	'./modules/module.crunchy-playback-status': { accountBinding: () => undefined, observePlaybackWait() {}, readPlaybackWait() {} },
	'./modules/module.crunchy-discovery-scheduler': schedulerModule,
	'./modules/module.crunchy-video-selection': {
		discoverVideoCandidates: async () => ({ status: 'fallback' }),
		readLimitedManifest: async (response) => response.text(),
		boundedRequest: async (operation) => operation(new AbortController().signal)
	},
	fs: {
		existsSync: () => true,
		statSync: (file) => (file === '/fonts/two.ttf' ? { isFile: () => true, size: 12 } : undefined),
		copyFileSync(source, target) {
			timeline.push({ kind: 'copy', source, target });
		},
		unlinkSync(file) {
			timeline.push({ kind: 'unlink', file });
		},
		renameSync(source, target) {
			timeline.push({ kind: 'rename', source, target });
		},
		writeFileSync: (file, body) => subtitleWrites.set(file, body),
		mkdirSync: () => {
			throw Error('unexpected file creation');
		}
	},
	'./modules/module.fontsData': { root: 'https://fonts.example.test/', fontFamilies: { a: ['one.ttf', 'two.ttf'] }, assFonts: () => ['a'] },
	'./modules/log': {
		console: { info: (...a) => selectedLogs.push(a), warn: (...a) => selectedLogs.push(a), error: (...a) => selectedLogs.push(a), debug: (...a) => selectedLogs.push(a) }
	},
	'./modules/module.langsData': {
		languages: [fullLang, frenchLang, japaneseLang],
		findLang: (value) => findFixtureLanguage(value),
		fixLanguageTag: (v) => v,
		sortTags: (v) => v,
		fixAndFindCrLC: (value) => findFixtureLanguage(value),
		sortSubtitles: (items) => items,
		subsFile: (name, _index, language, _cc, _tag, signs, format) => `${name}.${language.locale}.${signs ? 'Signs' : 'Full'}.${format}`,
		locale2language: () => fullLang
	},
	'./modules/module.transform-mpd': {
		parse: async (body) => {
			if (parseError) throw Error('parse failed');
			const audio = { ...originalAudio, segments: originalAudio.segments.map((segment) => ({ ...segment, uri: `${segment.uri}&id=${currentAudioId}` })) };
			return body.includes('VIDEO MPD')
				? currentMap
				: {
						'audio.example.test': {
							...audioMap['audio.example.test'],
							audio: body.includes('HIGH AUDIO')
								? [audio, { ...audio, bandwidth: 192000, segments: audio.segments.map((segment) => ({ ...segment, uri: `${segment.uri}&quality=high` })) }]
								: [audio]
						}
					};
		}
	},
	'm3u8-parser': require('m3u8-parser'),
	'./modules/module.crunchy-manifests': {
		...helper,
		optionalManifests: async (_req, _url, _headers, _lang, debug) => (
			optionalUrls.push(_url),
			optionalCalls++,
			(optionalDebug = debug),
			[
				{ family: 'Legacy 0', playlists: dubFamily('legacy0', 2000000, 'zero.example.test', _url) },
				{ family: 'Legacy 1', playlists: dubFamily('legacy1', 3000000, 'one.example.test', _url) }
			]
		)
	},
	'./modules/module.cfg-loader': {
		loadCRSessions: () => ({
			sessions: { web: savedWebSession, ...(savedPhoneSession ? { android: savedPhoneSession } : {}), ...(savedTvSession ? { androidtv: savedTvSession } : {}) }
		}),
		loadBinCfg: async () => {
			sideEffects.push('loadBin');
			return {};
		}
	},
	'./modules/module.api-urls': {
		api: {
			crunchyDefHeader: {},
			drm_playready: `${licenseOrigin}/playready`,
			drm_widevine: `${licenseOrigin}/widevine`,
			me: 'https://example.test/me',
			profile: 'https://example.test/profile',
			streaming_sessions: 'https://example.test/sessions',
			subscription_benefits: (id) => 'https://example.test/subs/v1/subscriptions/' + encodeURIComponent(id) + '/benefits'
		},
		domain: { cr_www: 'https://www.crunchyroll.com', cr_playback: 'https://cr-play-service.prd.crunchyrollsvc.com' }
	},
	'./@types/enums': {
		CrunchyVideoPlayStreams: { androidtv: 'tv/android_tv', android: 'android/phone', androidtab: 'android/tablet', web: 'web' },
		CrunchyAudioPlayStreams: { androidtv: 'tv/android_tv', android: 'android/phone', androidtab: 'android/tablet', web: 'web' }
	},
	'./modules/cdm': {
		canDecrypt: false,
		cdm: 'widevine',
		getKeysWVD: (pssh, ...args) => {
			keyInputs.push(pssh);
			return fixtureCdm.getKeysWVD(pssh, ...args);
		},
		getKeysPRD: (pssh, ...args) => {
			keyInputs.push(pssh);
			return fixtureCdm.getKeysPRD(pssh, ...args);
		}
	},
	'./modules/hls-download': {
		default: class {
			constructor(options) {
				this.options = options;
			}
			async download() {
				sideEffects.push('downloader');
				downloaderInputs.push(this.options);
				const role = /\.audio\.enc\.m4s$/.test(this.options.output) ? 'audio' : 'video';
				const ok = allowTransfer && extraTransferFailureRole !== role;
				timeline.push({ kind: 'transfer', role, output: this.options.output, ok });
				if (ok) return { ok: true, parts: {} };
				throw Error('intentional downloader stop');
			}
		},
		__esModule: true
	},
	'./modules/module.downloadArchive': {
		downloaded: () => {
			sideEffects.push('archive');
			timeline.push({ kind: 'archive' });
		}
	},
	'./modules/module.filename': { default: () => ['test'], episodeFileName: () => ({ base: 'test', media: 'test', track: () => 'test' }), __esModule: true },
	'./modules/module.helper': {
		default: {
			exec: (binary, executable, command) => {
				const role = /\.audio\.enc\.m4s/.test(command) ? 'audio' : 'video';
				const call = { binary, executable, command, role };
				decrypterCalls.push(call);
				timeline.push({ kind: 'decrypt', ...call });
				return decryptFailureRole === role ? { isOk: false, err: { code: 1 } } : { isOk: true };
			}
		},
		__esModule: true
	}
};
deps['./modules/module.download-log'] = compile('modules/module.download-log.ts', { './log': deps['./modules/log'] });
deps['./modules/module.crunchy-cli-auth'] = compile('modules/module.crunchy-cli-auth.ts', {});
const other = new Set([
	'./modules/module.fontsData',
	'./modules/module.app-args',
	'./modules/module.merger',
	'./modules/module.parseSelect',
	'./modules/module.args',
	'./modules/module.vtt2ass',
	'./modules/module.crunchy-token',
	'./modules/module.crunchy-device-auth',
	'm3u8-parser'
]);
const { default: Crunchy } = compile('crunchy.ts', new Proxy(deps, { get: (target, key) => (key in target ? target[key] : other.has(key) ? {} : undefined) }));
async function preview(q, sameToken = false, failAudio = false, count = 1, extraOptions = {}) {
	selectedLogs.length = 0;
	sideEffects.length = 0;
	optionalCalls = 0;
	optionalUrls.length = 0;
	keyInputs.length = 0;
	downloaderInputs.length = 0;
	decrypterCalls = [];
	muxInputs.length = 0;
	subtitleWrites.clear();
	timeline.length = 0;
	allowTransfer = !!extraOptions.testTransfer;
	decryptFailureRole = extraOptions.testDecryptFailureRole ?? '';
	extraTransferFailureRole = extraOptions.testTransferFailureRole ?? '';
	licenseStatus = extraOptions.testLicenseStatus ?? 200;
	distinctFixtureLicenseKeys = !!extraOptions.testDistinctRoleKeys;
	distinctFixtureLicenseIndex = 0;
	const device = extraOptions.testWidevineFiles
		? loadFixtureCdm(['widevine'], { widevineFiles: extraOptions.testWidevineFiles })
		: { canDecrypt: !!extraOptions.testNormal, cdm: extraOptions.testPlayReady ? 'playready' : 'widevine' };
	deps['./modules/cdm'].canDecrypt = device.canDecrypt;
	deps['./modules/cdm'].cdm = device.cdm;
	optionalDebug = false;
	parseError = !!extraOptions.testParseFailure;
	const browser = extraOptions.browser ?? 'chrome';
	const webProfile = extraOptions.testSavedSafari ? legacySafariProfile : webProfiles.webAuthProfile(browser, 'darwin');
	savedWebSession = { ...webSession, expires: new Date(Date.now() + 60_000), web_auth_profile: webProfile };
	savedPhoneSession =
		extraOptions.testPhone || extraOptions.testTypedRoutes
			? {
					auth_type: 'android',
					account_id: 'synthetic-same-account',
					device_id: 'synthetic-phone-device',
					device_user_agent: 'SyntheticAndroidPhone/1',
					access_token: 'synthetic-phone-access-token',
					refresh_token: 'synthetic-phone-refresh-token',
					expires: new Date(Date.now() + 60_000)
				}
			: undefined;
	savedTvSession = extraOptions.testTypedRoutes
		? {
				auth_type: 'device',
				account_id: 'synthetic-same-account',
				device_id: 'synthetic-tv-device',
				device_user_agent: 'SyntheticAndroidTV/1',
				access_token: 'synthetic-tv-access-token',
				refresh_token: 'synthetic-tv-refresh-token',
				expires: new Date(Date.now() + 60_000)
			}
		: undefined;
	const videoFormat = extraOptions.videoManifestFormat ?? (extraOptions.testHls || extraOptions.testHlsGroup ? 'hls' : 'dash');
	const audioFormat =
		extraOptions.audioManifestFormat ??
		(extraOptions.testAudioHlsGroup ? 'hls-group' : (extraOptions.testHls && !extraOptions.testDashAudio) || extraOptions.testAudioHls ? 'hls' : 'dash');
	let videoUrl = extraOptions.videoUrlOverride ?? (videoFormat === 'hls' ? 'https://example.test/video.m3u8' : url);
	const audioUrl = extraOptions.audioUrlOverride ?? (audioFormat.startsWith('hls') ? 'https://audio.example.test/audio.m3u8' : 'https://audio.example.test/audio.mpd');
	let videoBodyBase =
		videoFormat === 'hls'
			? extraOptions.testInBandAudio
				? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\nrelative/inband.m3u8?sig=synthetic\n'
				: extraOptions.testHlsGroup
					? '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-low",NAME="English Low",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="https://audio.example.test/group-low.m3u8?sig=synthetic"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-high",NAME="English High",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="https://audio.example.test/group-high.m3u8?sig=synthetic"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="audio-low"\nhttps://cdn.example.test/video-low.m3u8?sig=synthetic\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="audio-high"\nhttps://cdn.example.test/video-high.m3u8?sig=synthetic\n'
					: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nhttps://cdn.example.test/chunk.m3u8?sig=123\n'
			: videoFormat === 'dash'
				? '<?xml version="1.0"?><MPD>VIDEO MPD</MPD>'
				: 'opaque video body';
	if (extraOptions.testFairPlayAt && videoFormat === 'dash') videoBodyBase = manifest('fixture-dash-video');
	if (extraOptions.testReverseHlsVariants) {
		videoBodyBase = videoBodyBase.replace(/(#EXT-X-STREAM-INF:[^\n]+\n[^\n]+\n)(#EXT-X-STREAM-INF:[^\n]+\n[^\n]+\n)/, '$2$1');
	}
	const fairPlayKey = 'METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"';
	const videoBody = extraOptions.testWrongHlsAudio
		? videoBodyBase.replaceAll('LANGUAGE="en"', 'LANGUAGE="ja"')
		: extraOptions.testFairPlayAt === 'master'
			? videoBodyBase.replace('#EXTM3U\n', `#EXTM3U\n#EXT-X-SESSION-KEY:${fairPlayKey}\n`)
			: videoBodyBase;
	const audioBodyBase =
		audioFormat === 'hls-group'
			? `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="${extraOptions.testRelativeHlsAudio ? '../rendition.m3u8?sig=synthetic' : 'https://audio.example.test/rendition.m3u8?sig=synthetic'}"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="audio"\nhttps://cdn.example.test/video.m3u8?sig=synthetic\n`
			: audioFormat === 'hls'
				? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nhttps://cdn.example.test/audio.m3u8?sig=synthetic\n'
				: audioFormat === 'dash'
					? `<?xml version="1.0"?><MPD>AUDIO MPD${extraOptions.testAudioVariants ? ' HIGH AUDIO' : ''}</MPD>`
					: 'opaque audio body';
	const audioBody = extraOptions.testFairPlayAt === 'audio-master' ? audioBodyBase.replace('#EXTM3U\n', `#EXTM3U\n#EXT-X-SESSION-KEY:${fairPlayKey}\n`) : audioBodyBase;
	const requests = [];
	let oldSessionActive = !extraOptions.testSpareCapacity;
	const refusals = [...(extraOptions.testRefusals ?? [])];
	const service = Object.create(Crunchy.prototype);
	service.cfg = {
		bin: extraOptions.testNormal ? { ffmpeg: 'fake', ...(extraOptions.testShaka ? { shaka: 'fake-shaka' } : { mp4decrypt: 'fake' }) } : {},
		dir: { content: '/unused', fonts: '/fonts' }
	};
	service.token = { access_token: 'test', account_id: 'synthetic-same-account' };
	service.signedCms = { bucket: '/US/index', policy: 'p', signature: 's', key_pair_id: 'k' };
	service.debug = !extraOptions.testGuiDebug;
	service.deviceHeaders = () => ({});
	service.refreshToken = async () => true;
	service.muxStreams = async (data, options) => {
		sideEffects.push('mux');
		timeline.push({ kind: 'mux' });
		muxInputs.push({ data, options });
		return true;
	};
	service.sleep = async () => {};
	service.req = {
		argv: { debug: !!extraOptions.testGuiDebug },
		async getData(target, opts = {}) {
			if (target.includes('/play?') || opts.method === 'DELETE') assert.equal(deps['./modules/module.fetch'].requestPreview.getStore(), !!options.dryRun);
			requests.push([target, opts.method, opts]);
			timeline.push({ kind: opts.method ?? 'GET', target });
			if (target.startsWith(`${licenseOrigin}/`)) return fixtureLicenseRequest(target, opts);
			if (target === 'https://example.test/profile')
				return { ok: true, res: { status: 200, json: async () => ({ account_id: 'synthetic-same-account', username: 'synthetic' }) } };
			if (target === 'https://example.test/me') return { ok: true, res: { json: async () => ({ external_id: 'synthetic' }) } };
			if (target.includes('/subs/v1/subscriptions/')) return { ok: true, res: { json: async () => ({ items: [{ benefit: 'concurrent_streams.1' }] }) } };
			if (target === 'https://example.test/sessions')
				return { ok: true, res: { json: async () => ({ items: oldSessionActive ? [{ contentId: 'old', token: 'old-token' }] : [] }) } };
			if (opts.method === 'DELETE' && target.endsWith('/old/old-token')) {
				oldSessionActive = false;
				return { ok: true, res: { status: 204 } };
			}
			if (opts.method === 'DELETE' || opts.method === 'PATCH') return { ok: true, res: { status: 204 } };
			if (extraOptions.testSubtitles && target === audioSubtitleUrl) return { ok: true, res: { text: async () => subtitleBody } };
			const videoEndpoint = extraOptions.cstream || (extraOptions.novids && !extraOptions.noaudio ? extraOptions.astream : extraOptions.vstream) || 'androidtv';
			const audioEndpoint = extraOptions.cstream || extraOptions.noaudio ? videoEndpoint : extraOptions.astream || 'web';
			const endpointRoute = (endpoint) =>
				endpoint === 'web'
					? `/web/${browser}/play?queue=`
					: { androidtv: '/tv/android_tv/play?queue=', android: '/android/phone/play?queue=', androidtab: '/android/tablet/play?queue=' }[endpoint];
			const routeMatches = (endpoint) => !!endpointRoute(endpoint) && target.includes(endpointRoute(endpoint));
			const isVideoPlayback = routeMatches(videoEndpoint);
			const isAudioPlayback = audioEndpoint !== videoEndpoint && routeMatches(audioEndpoint);
			if (isVideoPlayback || isAudioPlayback) {
				if (refusals[0]?.track === (isAudioPlayback ? 'audio' : 'video')) {
					oldSessionActive = refusals.shift().full;
					return { ok: false, res: new globalThis.Response(JSON.stringify({ error: 4294, reason: 'Too many requests' }), { status: 429 }) };
				}
				const audioOnlyPreview = extraOptions.testGlobalAudioPass && isVideoPlayback;
				if (isAudioPlayback || audioOnlyPreview) currentAudioId = target.match(/\/v3\/(ID\d+)\//)?.[1] ?? target.match(/\/playback\/v3\/(ID\d+)\//)?.[1] ?? '';
				if (isVideoPlayback && !extraOptions.videoUrlOverride && videoFormat === 'dash')
					videoUrl = url.replace('/static/', `/v2/manifest/${target.match(/\/v3\/(ID\d+)\//)?.[1]}/static/`);
				if ((isAudioPlayback || audioOnlyPreview) && failAudio) return { ok: false };
				return {
					ok: true,
					res: {
						json: async () => ({
							url: isAudioPlayback || audioOnlyPreview ? audioUrl : videoUrl,
							token: isAudioPlayback || audioOnlyPreview ? (sameToken ? 'video-token' : 'audio-token') : 'video-token',
							hardSubs:
								(extraOptions.testHardsubsOnAudioOnly ? isAudioPlayback : isVideoPlayback && !audioOnlyPreview) && extraOptions.hslang === 'en'
									? { en: { url: isAudioPlayback ? audioUrl : videoUrl, hlang: 'en' } }
									: {},
							audioLocale: 'en',
							subtitles: extraOptions.testSubtitleCandidates
								? {
										en: { language: 'en', format: 'vtt', url: audioSubtitleUrl },
										fr: { language: 'fr', format: 'vtt', url: frenchSubtitleUrl }
									}
								: extraOptions.testSubtitles
									? { en: { language: 'en', format: 'vtt', url: isAudioPlayback ? audioSubtitleUrl : videoSubtitleUrl } }
									: {},
							captions: extraOptions.testSubtitleCandidates ? { ja: { language: 'ja', format: 'vtt', url: japaneseCaptionUrl } } : {}
						})
					}
				};
			}
			if (target === videoUrl)
				return {
					ok: true,
					res: { text: async () => videoBody }
				};
			if (target === audioUrl)
				return {
					ok: true,
					res: { text: async () => audioBody }
				};
			if (
				/^https:\/\/(?:example\.example\.test|example\.test|cdn\.example\.test|audio\.example\.test)\/.*\.m3u8(?:\?.*)?$/.test(target) &&
				target !== videoUrl &&
				target !== audioUrl
			) {
				const kind = new URL(target).hostname.startsWith('audio.') ? 'audio' : 'video';
				if (extraOptions.testChangingHlsMap === kind && !extraOptions.dryRun)
					return { ok: true, res: { text: async () => twoHlsSegments(initMap, initMap.replace('64@0', '64@64')) } };
				const fairPlay = extraOptions.testChildFairPlay === kind || extraOptions.testFairPlayAt === kind ? `#EXT-X-KEY:${fairPlayKey}\n` : '';
				const aes = extraOptions.testAesVideo && kind === 'video' ? '#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="identity",URI="keys/synthetic.bin"\n' : '';
				const map = extraOptions.testHlsChildInit ? `#EXT-X-MAP:URI="init-${kind}.m4s"\n` : '';
				const segment = `${path.posix.basename(new URL(target).pathname, '.m3u8')}.${extraOptions.testHlsChildInit ? 'm4s' : 'ts'}`;
				return { ok: true, res: { text: async () => `#EXTM3U\n${fairPlay}${aes}${map}#EXTINF:4,\n${segment}?sig=synthetic\n#EXT-X-ENDLIST\n` } };
			}
			throw Error(`Unexpected request ${target}`);
		}
	};
	const data = {
		episodeNumber: '1',
		episodeTitle: 'Episode',
		seasonTitle: 'Season',
		data: Array.from({ length: count }, (_, i) => ({
			mediaId: `ID${i}`,
			playback: true,
			versions: extraOptions.testEpisodeVersion ? [{ guid: `ID${i}`, media_guid: `media-ID${i}`, audio_locale: fullLang.cr_locale, original: true }] : undefined
		}))
	};
	const options = {
		dryRun: true,
		vstream: 'androidtv',
		astream: 'web',
		cstream: false,
		dubLang: [],
		chapters: false,
		q,
		x: 2,
		hslang: 'none',
		novids: false,
		noaudio: false,
		skipsubs: true,
		fileName: 'fixture',
		partsize: 2,
		fsRetryTime: 0,
		timeout: 1000,
		tsd: true,
		dlsubs: ['all'],
		...extraOptions
	};
	let result;
	let error;
	try {
		if (extraOptions.testGlobalAudioPass) {
			const routing = await service.resolvePlaybackRouting(options);
			result = routing ? await service.downloadMediaList(data, options, { kind: 'audio', selected: {}, references: [], ignoreTiming: false }, undefined, routing) : undefined;
		} else if (extraOptions.testDirectPreview) {
			const routing = await service.resolvePlaybackRouting(options);
			result = routing ? await service.downloadMediaList(data, options, undefined, undefined, routing) : undefined;
		} else result = await service.downloadEpisode(data, options);
	} catch (caught) {
		error = caught;
	}
	return {
		result,
		error,
		requests,
		logs: [...selectedLogs],
		effects: [...sideEffects],
		optionalCalls,
		optionalDebug,
		optionalUrls: [...optionalUrls],
		keyInputs: [...keyInputs],
		downloaderInputs: [...downloaderInputs],
		decrypterCalls: [...decrypterCalls],
		muxInputs: [...muxInputs],
		subtitleWrites: new Map(subtitleWrites),
		timeline: [...timeline]
	};
}

function assertPublicManifestUserAgent(run, matches, expectedUserAgent, expectedCount = 1) {
	const requests = run.requests.filter(([target]) => matches(target));
	assert.equal(requests.length, expectedCount, 'expected public manifest request count');
	for (const [, , options] of requests) {
		assert.deepEqual({ ...(options.headers ?? {}) }, expectedUserAgent ? { 'User-Agent': expectedUserAgent } : {});
		assert(!options.headers?.Authorization, 'public CDN requests never carry a bearer token');
	}
}

function typedUserAgent(endpoint, browser = 'firefox') {
	return endpoint === 'androidtv' ? 'SyntheticAndroidTV/1' : endpoint === 'web' ? webProfiles.webAuthProfile(browser, 'darwin').userAgent : 'SyntheticAndroidPhone/1';
}

function typedBearer(endpoint) {
	return endpoint === 'androidtv' ? 'Bearer synthetic-tv-access-token' : endpoint === 'web' ? 'Bearer synthetic-web-access-token' : 'Bearer synthetic-phone-access-token';
}

const downloadSkipped = '[Dry-Run] Download Skipped';
function skippedTransfers(logs) {
	return logs.flatMap(([message], index) => (message === downloadSkipped ? [logs[index - 1]?.[0]] : []));
}

const plainPreview = await preview(0, false, false, 1, { tsd: false, browser: 'chrome' });
assert.equal(plainPreview.result, true);
assert.deepEqual(skippedTransfers(plainPreview.logs), ['Total parts in video stream:', 'Total parts in audio stream:']);
assert(!plainPreview.requests.some(([target]) => target.includes('/sessions')));
const chromeAudioPlay = plainPreview.requests.find(([target]) => /\/v3\/ID0\/web\/chrome\/play\?queue=0$/.test(target));
assert(chromeAudioPlay, 'DASH audio uses the selected Chrome web route');
assert.equal(chromeAudioPlay[2].traceHttp, true);
assert.equal(chromeAudioPlay[2].debugMethodAndHeaders, true);
assert(!plainPreview.logs.some(([line]) => String(line).includes('license accepted')));
assert.equal(chromeAudioPlay[2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(chromeAudioPlay[2].headers['User-Agent'], chromeUserAgent);
const genericVideoPlay = plainPreview.requests.find(([target]) => /\/v3\/ID0\/tv\/android_tv\/play\?queue=0$/.test(target));
assert(genericVideoPlay, 'video playback keeps using the original generic fixture session');
assert.equal(genericVideoPlay[2].traceHttp, true);
assert.equal(genericVideoPlay[2].debugMethodAndHeaders, true);
assert.equal(genericVideoPlay[2].headers.Authorization, 'Bearer test');
assertPublicManifestUserAgent(plainPreview, (target) => target.includes('/v2/manifest/ID0/static/'), undefined);
const chromeAudioDelete = plainPreview.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/audio-token'));
assert(chromeAudioDelete, 'the audio playback token is deleted through its owning Chrome session');
assert.equal(chromeAudioDelete[2].debugMethodAndHeaders, true);
assert.equal(chromeAudioDelete[2].traceHttp, undefined, 'cleanup does not opt into full URL traces');
assert.equal(chromeAudioDelete[2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(chromeAudioDelete[2].headers['User-Agent'], chromeUserAgent);
const chromeAudioManifest = plainPreview.requests.find(([target]) => target === 'https://audio.example.test/audio.mpd');
assert(chromeAudioManifest, 'the selected external audio manifest is fetched');
assert.deepEqual({ ...chromeAudioManifest[2].headers }, { 'User-Agent': chromeUserAgent });
const high = await preview(0, false, false, 2);
assert.equal(high.result, true);
const requestedDashDisplay = String(high.logs.find((entry) => String(entry[0]).startsWith('Available Video Qualities:'))?.[0]);
assert(
	requestedDashDisplay.includes('[7]') &&
		requestedDashDisplay.includes('[9]') &&
		requestedDashDisplay.includes('[8]') &&
		requestedDashDisplay.includes('[10]') &&
		requestedDashDisplay.includes('[11]') &&
		requestedDashDisplay.includes('[12]') &&
		requestedDashDisplay.includes('[13]') &&
		requestedDashDisplay.includes('[14]')
);
assert.equal((requestedDashDisplay.match(/\[Legacy M\]/g) ?? []).length, 6, 'both available legacy families remain visible when only two exist per height');
assert.equal((requestedDashDisplay.match(/\[Current M\]/g) ?? []).length, 2);
assert.doesNotMatch(requestedDashDisplay, /qualit(?:y|ies) hidden|use --qall/);
assert(requestedDashDisplay.includes('[14]') && requestedDashDisplay.includes('<-- Selected'), 'q0 selected marker keeps the original full-catalogue number');
const fullRequestedDash = await preview(0, false, false, 1, { qall: true });
const fullRequestedDashDisplay = String(fullRequestedDash.logs.find((entry) => String(entry[0]).startsWith('Available Video Qualities:'))?.[0]);
assert.equal(fullRequestedDashDisplay.split('\n').filter((line) => /^\s+\[\d+\]/.test(line)).length, 14);
assert.doesNotMatch(fullRequestedDashDisplay, /qualit(?:y|ies) hidden|use --qall/);
assert(fullRequestedDashDisplay.includes('[8]') && fullRequestedDashDisplay.includes('[13]') && fullRequestedDashDisplay.includes('[14]'));
assert(fullRequestedDashDisplay.includes('<-- Selected'));
assert.equal(high.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 4);
assert.equal(high.effects.length, 0);
assert(high.logs.some((entry) => entry.join(' ').includes('one.example.test/legacy1/4')));
assert(high.logs.some((entry) => entry.join(' ').includes('audio.example.test/media?x=1')));
assert.equal(high.requests.filter(([target]) => target.includes('/sessions')).length, 2);
assert.equal(high.requests.filter(([target]) => target.endsWith('/old/old-token')).length, 1);
assert.equal(high.optionalUrls.length, 2);
assert(high.optionalUrls[0].includes('/v2/manifest/ID0/'));
assert(high.optionalUrls[1].includes('/v2/manifest/ID1/'));
assert(high.logs.some((entry) => entry[0] === 'Video first media segment URL:' && entry[1].includes('dub=ID0')));
assert(high.logs.some((entry) => entry[0] === 'Video first media segment URL:' && entry[1].includes('dub=ID1')));
const explicit = await preview(12, true);
assert.equal(explicit.result, true);
const explicitDeletes = explicit.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
assert.equal(explicitDeletes.length, 2, 'identical playback token strings are released separately for their video and Firefox audio owners');
assert.deepEqual(explicitDeletes.map(([, , options]) => options.headers.Authorization).sort(), ['Bearer synthetic-web-access-token', 'Bearer test'].sort());
assert(explicit.logs.some((entry) => entry.join(' ').includes('one.example.test/legacy1/3')));
const failure = await preview(0, false, true);
assert.equal(failure.result, false);
assert.equal(failure.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);
assert.equal(failure.effects.length, 0);

const once = await preview(0, false, false, 2, { dlVideoOnce: true });
assert.equal(once.result, true);
assert.deepEqual(skippedTransfers(once.logs), ['Total parts in video stream:', 'Total parts in audio stream:', 'Total parts in audio stream:']);
assert.equal(once.optionalCalls, 1);
assert(once.optionalUrls[0].includes('/v2/manifest/ID0/'));
assert.deepEqual(
	once.logs.filter((entry) => entry[0] === 'Audio first media segment URL:').map((entry) => entry[1]),
	['https://audio.example.test/media?x=1&id=ID0', 'https://audio.example.test/media?x=1&id=ID1']
);
assert(once.logs.some((entry) => entry.join(' ').includes('128 kb/s')));
const guiDebug = await preview(0, false, false, 1, { testGuiDebug: true });
assert.equal(guiDebug.result, true);
assert.equal(guiDebug.optionalDebug, true);
const noVideo = await preview(0, false, false, 1, { novids: true, astream: 'androidtv' });
assert.equal(noVideo.result, true);
assert.deepEqual(skippedTransfers(noVideo.logs), ['Total parts in audio stream:']);
assert.equal(noVideo.optionalCalls, 0);
const subtitleOnly = await preview(0, false, false, 1, { novids: true, noaudio: true });
assert.equal(subtitleOnly.result, true);
assert.equal(subtitleOnly.optionalCalls, 0);
assert.equal(subtitleOnly.effects.length, 0);
const hard = await preview(0, false, false, 1, { hslang: 'en' });
assert.equal(hard.result, true);
assert.equal(hard.optionalCalls, 0);
const hardDownload = await preview(0, false, false, 1, { dryRun: false, testNormal: true, testTransfer: true, skipsubs: false, hslang: 'en', configuredSkipOptions: ['hslang'] });
assert.equal(hardDownload.result, true);
assert(hardDownload.logs.some(([message]) => message === 'Subtitles downloading disabled for hardsubs streams. (config: hslang=en)'));
const missingHardVideo = await preview(0, false, false, 1, { hslang: 'en', testHardsubsOnAudioOnly: true });
assert.equal(missingHardVideo.result, false);
assert(missingHardVideo.logs.some(([message]) => message === 'Selected stream with %s hardsubs not available'));
assert(!missingHardVideo.logs.some(([message]) => message === 'Raw video streams not available!'));
const reusedVideo = await preview(0, false, false, 2, { dryRun: false, testNormal: true, testTransfer: true, dlVideoOnce: true, configuredSkipOptions: ['dlVideoOnce'] });
assert.equal(reusedVideo.result, true);
assert.equal(reusedVideo.logs.filter(([message]) => message === 'Already downloaded video, skipping video download... (config: dlVideoOnce=true)').length, 1);
const serviceControl = Object.create(Crunchy.prototype);
serviceControl.token = { access_token: 'test' };
serviceControl.downloadMediaList = async () => ({ error: false, data: [], fileName: 'unused' });
serviceControl.muxStreams = async () => {
	sideEffects.push('mux');
	return true;
};
sideEffects.length = 0;
assert.equal(await serviceControl.downloadEpisode({ e: '1', seasonID: 'test', data: [] }, { skipmux: false }), true);
assert.deepEqual(sideEffects, ['mux', 'archive']);
selectedLogs.length = 0;
serviceControl.cfg = { dir: { fonts: '/fonts' } };
await serviceControl.getFonts(true);
assert.equal(selectedLogs.filter((entry) => entry[0] === 'Font URL:').length, 2);
assert.deepEqual(skippedTransfers(selectedLogs), ['Downloading font: one.ttf']);
assert(selectedLogs.some(([message]) => message === 'two.ttf already downloaded!'));

const malformed = await preview(0, false, false, 1, { testParseFailure: true });
assert.match(String(malformed.error), /parse failed/);
assert.equal(malformed.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 2);
const hls = await preview(0, false, false, 1, { testHls: true, testDashAudio: true, browser: 'firefox', vstream: 'web', astream: 'androidtv', tsd: false });
if (hls.error) throw hls.error;
assert.equal(hls.result, true);
assert(hls.logs.some((entry) => entry.join(' ').includes('720p\n        [1] 1280x720 (1000 kb/s) [Current M] [V:eng]')));
assert(hls.logs.some((entry) => entry.join(' ').includes('[1] 1280x720 (1000 kb/s) [Current M] [V:eng] <-- Selected')));
assert(hls.logs.some((entry) => entry.join(' ').includes('Selected quality: 1280x720 [Current M] [V:eng]')));
assert(!hls.logs.some((entry) => entry.join(' ').includes('KiB/s')));
assert(hls.logs.some((entry) => entry.join(' ').includes('https://cdn.example.test/chunk.m3u8?sig=123')));
assert.equal(
	hls.requests.filter(([target]) => target === 'https://cdn.example.test/chunk.m3u8?sig=123').length,
	1,
	'the selected HLS child is fetched once for its segment metadata'
);
assert.equal(hls.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 2);

const webFlagsGroup = await preview(0, false, false, 1, { testHlsGroup: true, browser: 'firefox', vstream: 'web', astream: 'web', tsd: false });
assert.equal(webFlagsGroup.result, true);
const webFlagsPlayback = webFlagsGroup.requests.filter(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=0$/.test(target));
assert.equal(webFlagsPlayback.length, 1, 'web/web stream flags share one Firefox playback acquisition');
assert.equal(
	webFlagsGroup.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length,
	1,
	'the shared Firefox playback is released once'
);
const webFlagsDelete = webFlagsGroup.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/video-token'));
assert.equal(webFlagsDelete?.[2].headers.Authorization, 'Bearer synthetic-web-access-token', 'the shared playback is deleted by its Firefox owner');
assert(webFlagsGroup.logs.some((entry) => entry.join(' ').includes('Available Audio Renditions (HLS):')));
assert(webFlagsGroup.logs.some((entry) => entry.join(' ').includes('[1] English High [A:eng] (separate playlist) <-- Selected')));
assert(webFlagsGroup.logs.some((entry) => entry.join(' ').includes('1280x720 (2000 kb/s) [Current M] [V:eng] <-- Selected')));
assert(webFlagsGroup.logs.some((entry) => entry.join(' ').includes('https://cdn.example.test/video-high.m3u8?sig=synthetic')));
assert(webFlagsGroup.logs.some((entry) => entry.join(' ').includes('adaptive_web_hls_drm')));
assert(!webFlagsGroup.requests.some(([target]) => /license|widevine|\.m4s/i.test(target)), 'dry-run reads selected playlist metadata but no media or license content');
assert.equal(webFlagsGroup.requests.filter(([target]) => target === 'https://cdn.example.test/video-high.m3u8?sig=synthetic').length, 1);
assert.equal(webFlagsGroup.requests.filter(([target]) => target === 'https://audio.example.test/group-high.m3u8?sig=synthetic').length, 1);
for (const childUrl of ['https://cdn.example.test/video-high.m3u8?sig=synthetic', 'https://audio.example.test/group-high.m3u8?sig=synthetic'])
	assertPublicManifestUserAgent(webFlagsGroup, (target) => target === childUrl, firefoxUserAgent);

const webCstreamGroup = await preview(0, false, false, 1, { testHlsGroup: true, browser: 'firefox', vstream: 'androidtv', astream: 'web', cstream: 'web', tsd: false });
assert.equal(webCstreamGroup.result, true);
assert.equal(webCstreamGroup.requests.filter(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=0$/.test(target)).length, 1, 'cstream web shares the Firefox playback route');
assert.equal(webCstreamGroup.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1, 'cstream web playback is released once');
const webCstreamDelete = webCstreamGroup.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/video-token'));
assert.equal(webCstreamDelete?.[2].headers.Authorization, 'Bearer synthetic-web-access-token', 'cstream web cleanup uses its Firefox owner');
assert(webCstreamGroup.logs.some((entry) => entry.join(' ').includes('[1] English High [A:eng] (separate playlist) <-- Selected')));
assert(webCstreamGroup.logs.some((entry) => entry.join(' ').includes('adaptive_web_hls_drm')));

const webFlagsLowGroup = await preview(1, false, false, 1, { testHlsGroup: true, browser: 'firefox', vstream: 'web', astream: 'web', tsd: false });
assert.equal(webFlagsLowGroup.result, true);
assert(webFlagsLowGroup.logs.some((entry) => entry.join(' ').includes('[1] English Low [A:eng] (separate playlist) <-- Selected')));
assert(webFlagsLowGroup.logs.some((entry) => entry.join(' ').includes('1280x720 (1000 kb/s) [Current M] [V:eng] <-- Selected')));
assert(webFlagsLowGroup.logs.some((entry) => entry.join(' ').includes('https://cdn.example.test/video-low.m3u8?sig=synthetic')));

const mixedFirefoxDash = await preview(0, false, false, 1, { testHls: true, testDashAudio: true, browser: 'firefox', vstream: 'web', astream: 'androidtv', tsd: false });
assert.equal(mixedFirefoxDash.result, true);
assert(
	mixedFirefoxDash.requests.some(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=\d+$/.test(target)),
	'Firefox owns HLS video playback'
);
assert(
	mixedFirefoxDash.requests.some(([target]) => /\/v3\/ID0\/tv\/android_tv\/play\?queue=\d+$/.test(target)),
	'Android TV independently owns DASH audio playback'
);
assert(mixedFirefoxDash.logs.some((entry) => entry.join(' ').includes('[1] 128 kb/s [A:eng] <-- Selected')));
assert(mixedFirefoxDash.logs.some((entry) => entry.join(' ').includes('adaptive_web_hls_drm')));
assert(mixedFirefoxDash.logs.some((entry) => entry.join(' ').includes('adaptive_androidtv_dash_drm')));
assert.equal(
	mixedFirefoxDash.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length,
	2,
	'each mixed selection owner releases its own playback'
);
const mixedDeletes = mixedFirefoxDash.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
assert.deepEqual(mixedDeletes.map(([, , options]) => options.headers.Authorization).sort(), ['Bearer synthetic-web-access-token', 'Bearer test'].sort());
assertPublicManifestUserAgent(mixedFirefoxDash, (target) => target === 'https://example.test/video.m3u8', firefoxUserAgent);
assertPublicManifestUserAgent(mixedFirefoxDash, (target) => target === 'https://cdn.example.test/chunk.m3u8?sig=123', firefoxUserAgent);
assertPublicManifestUserAgent(mixedFirefoxDash, (target) => target === 'https://audio.example.test/audio.mpd', undefined);
assert(!mixedFirefoxDash.requests.some(([target]) => /license|widevine|\.m4s/i.test(target)), 'mixed dry-run avoids media and license requests');

const reverseMixed = await preview(0, false, false, 1, { testAudioHls: true, browser: 'firefox', vstream: 'androidtv', astream: 'web', tsd: false });
assert.equal(reverseMixed.result, true);
assert(
	reverseMixed.requests.some(([target]) => /\/v3\/ID0\/tv\/android_tv\/play\?queue=\d+$/.test(target)),
	'Android TV owns the native DASH video route'
);
assert(
	reverseMixed.requests.some(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=\d+$/.test(target)),
	'Firefox independently owns HLS audio playback'
);
assert(reverseMixed.logs.some((entry) => entry.join(' ').includes('adaptive_androidtv_dash_drm')));
assert(reverseMixed.logs.some((entry) => entry.join(' ').includes('adaptive_web_hls_drm')));
assert.equal(
	reverseMixed.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length,
	2,
	'reverse mixed selection releases each owner'
);
const reverseDeletes = reverseMixed.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
assert.deepEqual(reverseDeletes.map(([, , options]) => options.headers.Authorization).sort(), ['Bearer synthetic-web-access-token', 'Bearer test'].sort());
assertPublicManifestUserAgent(reverseMixed, (target) => target.includes('/v2/manifest/ID0/static/'), undefined);
assertPublicManifestUserAgent(reverseMixed, (target) => target === 'https://audio.example.test/audio.m3u8', firefoxUserAgent);
assert(!reverseMixed.requests.some(([target]) => /license|widevine|\.m4s/i.test(target)), 'reverse mixed dry-run avoids media and license requests');

const androidPhoneAndFirefox = await preview(0, false, false, 1, {
	testPhone: true,
	testDirectPreview: true,
	testAudioHls: true,
	browser: 'firefox',
	tsd: false,
	vstream: 'android',
	astream: 'web'
});
assert.equal(androidPhoneAndFirefox.result?.error, false);
const phonePlayback = androidPhoneAndFirefox.requests.find(([target]) => /\/playback\/v3\/ID0\/android\/phone\/play\?queue=false$/.test(target));
assert(phonePlayback, `Android phone playback uses the www playback origin and phone endpoint: ${androidPhoneAndFirefox.requests.map(([target]) => target).join(', ')}`);
assert.equal(phonePlayback[2].headers.Authorization, 'Bearer synthetic-phone-access-token');
assert.equal(phonePlayback[2].headers['User-Agent'], 'SyntheticAndroidPhone/1');
const phoneCleanup = androidPhoneAndFirefox.requests.find(([target, method]) => method === 'DELETE' && target.includes('/playback/v1/token/ID0/video-token'));
assert(phoneCleanup, 'the phone-owned video token is cleaned through the phone origin');
assert.equal(phoneCleanup[2].headers.Authorization, 'Bearer synthetic-phone-access-token');
assert.equal(phoneCleanup[2].headers['User-Agent'], 'SyntheticAndroidPhone/1');
const firefoxAudioPlayback = androidPhoneAndFirefox.requests.find(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=\d+$/.test(target));
assert(firefoxAudioPlayback, 'Firefox separately owns audio playback through the playback service origin');
assert.equal(firefoxAudioPlayback[2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(firefoxAudioPlayback[2].headers['User-Agent'], firefoxUserAgent);
assert(androidPhoneAndFirefox.requests.some(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/audio-token')));

const hlsGlobalAudioPass = await preview(0, false, false, 1, {
	testAudioHlsGroup: true,
	testGlobalAudioPass: true,
	browser: 'firefox',
	tsd: false,
	novids: true,
	vstream: 'androidtv',
	astream: 'web'
});
assert.equal(hlsGlobalAudioPass.error, undefined);
const failedAudioPass = await preview(0, false, true, 1, { testGlobalAudioPass: true, novids: true, astream: 'web' });
assert(failedAudioPass.logs.some(([message]) => message === 'Request Audio Stream URLs FAILED!'));
assert(!failedAudioPass.logs.some(([message]) => message === 'Request Video Stream URLs FAILED!'));
assert.equal(
	hlsGlobalAudioPass.result?.error,
	false,
	JSON.stringify({ logs: hlsGlobalAudioPass.logs, requests: hlsGlobalAudioPass.requests.map(([target, method]) => [target, method]) })
);
assert(hlsGlobalAudioPass.logs.some((entry) => entry.join(' ').includes('[1] English [A:eng] (separate playlist) <-- Selected')));
assert(hlsGlobalAudioPass.logs.some((entry) => entry.join(' ').includes('The HLS audio preview does not verify timing against the selected video.')));
assert(!hlsGlobalAudioPass.logs.some((entry) => entry.join(' ').includes('Available Video Qualities:')));
const hlsPassPlayback = hlsGlobalAudioPass.requests.find(([target]) => /\/v3\/ID0\/web\/firefox\/play\?queue=\d+$/.test(target));
assert(hlsPassPlayback, 'audio pass acquires only the requested Firefox owner');
assert.equal(hlsPassPlayback[2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(hlsPassPlayback[2].headers['User-Agent'], firefoxUserAgent);
const hlsPassManifest = hlsGlobalAudioPass.requests.find(([target]) => target === 'https://audio.example.test/audio.m3u8');
assert(hlsPassManifest, 'audio pass fetches its HLS manifest');
assert.deepEqual({ ...hlsPassManifest[2].headers }, { 'User-Agent': firefoxUserAgent });
const hlsPassDeletes = hlsGlobalAudioPass.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
assert.equal(hlsPassDeletes.length, 1, 'audio pass releases only its owned Firefox playback session');
assert(hlsPassDeletes[0][0].endsWith('/v1/token/ID0/audio-token'));
assert.equal(hlsPassDeletes[0][2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(hlsPassDeletes[0][2].headers['User-Agent'], firefoxUserAgent);
assert(!hlsGlobalAudioPass.requests.some(([target]) => /video\/play|tv\/android_tv\/play|license|widevine|\.m4s/i.test(target)));

const dashRouteCases = [
	{ endpoint: 'web', browser: 'chrome' },
	{ endpoint: 'web', browser: 'firefox' },
	{ endpoint: 'android', browser: 'chrome' },
	{ endpoint: 'androidtab', browser: 'chrome' },
	{ endpoint: 'androidtv', browser: 'chrome' }
];
for (const { endpoint, browser } of dashRouteCases) {
	const dashPreview = await preview(0, false, false, 1, {
		testTypedRoutes: true,
		browser,
		vstream: endpoint,
		astream: endpoint,
		tsd: false
	});
	assert.equal(dashPreview.result, true, `${endpoint}/${browser} accepts XML DASH manifests`);
	const route =
		endpoint === 'web'
			? `/web/${browser}/play?queue=0`
			: endpoint === 'android'
				? '/playback/v3/ID0/android/phone/play?queue=false'
				: endpoint === 'androidtab'
					? '/android/tablet/play?queue=0'
					: '/tv/android_tv/play?queue=0';
	const playback = dashPreview.requests.filter(([target]) => target.includes(route));
	assert.equal(playback.length, 1, `${endpoint}/${browser} same-owner preview acquires once`);
	const expectedToken = endpoint === 'androidtv' ? 'synthetic-tv-access-token' : endpoint === 'web' ? 'synthetic-web-access-token' : 'synthetic-phone-access-token';
	assert.equal(playback[0][2].headers.Authorization, `Bearer ${expectedToken}`);
	const expectedUa = endpoint === 'androidtv' ? 'SyntheticAndroidTV/1' : endpoint === 'web' ? webProfiles.webAuthProfile(browser, 'darwin').userAgent : 'SyntheticAndroidPhone/1';
	assert.equal(playback[0][2].headers['User-Agent'], expectedUa);
	assertPublicManifestUserAgent(dashPreview, (target) => /\.mpd(?:\?|$)/i.test(target), expectedUa);
	assert(dashPreview.logs.some((entry) => entry.join(' ').includes(`adaptive_${endpoint}_dash_drm`)));
	const dashDeletes = dashPreview.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
	assert.equal(dashDeletes.length, 1, `${endpoint}/${browser} releases its one playback token`);
	assert.equal(dashDeletes[0][2].headers.Authorization, `Bearer ${expectedToken}`);
	assert.equal(dashDeletes[0][2].headers['User-Agent'], expectedUa);
	assert(!dashPreview.requests.some(([target]) => /license|widevine|\.m4s|chunk\.m3u8/i.test(target)));
}

for (const videoEndpoint of ['androidtv', 'android', 'androidtab', 'web']) {
	for (const audioEndpoint of ['androidtv', 'android', 'androidtab', 'web']) {
		const browsers = videoEndpoint === 'web' || audioEndpoint === 'web' ? ['firefox', 'chrome'] : ['firefox'];
		for (const browser of browsers) {
			const pair = await preview(0, false, false, 1, {
				testTypedRoutes: true,
				testNormal: true,
				testTransfer: true,
				testDistinctRoleKeys: true,
				browser,
				vstream: videoEndpoint,
				astream: audioEndpoint,
				dryRun: false,
				tsd: false
			});
			assert.equal(pair.error, undefined, `${videoEndpoint} video / ${audioEndpoint} audio completes normal transfer`);
			assert.equal(pair.result, true);
			assert.equal(pair.downloaderInputs.length, 2);
			assert.equal(pair.decrypterCalls.length, 2);
			assert.deepEqual(
				pair.decrypterCalls.map(({ role }) => role),
				['video', 'audio']
			);
			const videoUa = typedUserAgent(videoEndpoint, browser);
			const audioUa = typedUserAgent(audioEndpoint, browser);
			assert.deepEqual(
				pair.downloaderInputs.map(({ output, userAgent }) => [output.includes('.audio.') ? 'audio' : 'video', userAgent]),
				[
					['video', videoUa],
					['audio', audioUa]
				]
			);
			for (const role of ['video', 'audio']) {
				const call = pair.decrypterCalls.find((item) => item.role === role);
				const ownKey = `fixture-${role}-kid:fixture-${role}-key`;
				const otherRole = role === 'video' ? 'audio' : 'video';
				assert(call.command.includes(`--key ${ownKey}`), `${videoEndpoint}/${audioEndpoint} ${role} decrypts with its own license key`);
				assert(!call.command.includes(`fixture-${otherRole}-key`), `${videoEndpoint}/${audioEndpoint} ${role} does not receive the other track key`);
				const transfer = pair.timeline.find((event) => event.kind === 'transfer' && event.role === role);
				const decryptIndex = pair.timeline.findIndex((event) => event.kind === 'decrypt' && event.role === role);
				assert(transfer?.ok && pair.timeline.findIndex((event) => event === transfer) < decryptIndex);
			}
			const licenses = pair.timeline.filter(({ kind }) => kind === 'license');
			assert.equal(licenses.length, 2, 'both encrypted roles submit synthetic licenses');
			for (const role of ['video', 'audio']) {
				const license = licenses.find((event) => event.responseBody.endsWith(`:${role}`));
				const ownerEndpoint = role === 'video' ? videoEndpoint : audioEndpoint;
				assert(license);
				assert.equal(license.headers['x-cr-content-id'], 'ID0');
				assert.equal(license.headers['x-cr-video-token'], videoEndpoint === audioEndpoint ? 'video-token' : `${role}-token`);
				assert.equal(license.headers.Authorization, typedBearer(ownerEndpoint));
				assert.equal(license.headers['User-Agent'], typedUserAgent(ownerEndpoint, browser));
			}
			assertPublicManifestUserAgent(pair, (target) => target.includes('/v2/manifest/ID0/static/'), videoUa);
			if (videoEndpoint !== audioEndpoint) assertPublicManifestUserAgent(pair, (target) => target === 'https://audio.example.test/audio.mpd', audioUa);
		}
	}
}

for (const endpoint of ['androidtv', 'android', 'androidtab', 'web']) {
	const browser = endpoint === 'web' ? 'firefox' : 'chrome';
	const sharedDash = await preview(0, false, false, 1, { testTypedRoutes: true, browser, cstream: endpoint, vstream: 'androidtv', astream: 'web', tsd: false });
	assert.equal(sharedDash.result, true, `--cstream ${endpoint} accepts XML DASH manifests`);
	assert.equal(
		sharedDash.requests.filter(([target]) => /\/play\?queue=/.test(target) || /\/play\?queue=false$/.test(target)).length,
		1,
		`--cstream ${endpoint} shares one playback route`
	);
	const sharedDeletes = sharedDash.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'));
	assert.equal(sharedDeletes.length, 1);
	const owner = endpoint === 'androidtv' ? 'synthetic-tv-access-token' : endpoint === 'web' ? 'synthetic-web-access-token' : 'synthetic-phone-access-token';
	assert.equal(sharedDeletes[0][2].headers.Authorization, `Bearer ${owner}`);
	const ownerUa = endpoint === 'androidtv' ? 'SyntheticAndroidTV/1' : endpoint === 'web' ? webProfiles.webAuthProfile(browser, 'darwin').userAgent : 'SyntheticAndroidPhone/1';
	assertPublicManifestUserAgent(sharedDash, (target) => /\.mpd(?:\?|$)/i.test(target), ownerUa);
}

const firefoxOpaqueHls = await preview(0, false, false, 1, {
	browser: 'firefox',
	vstream: 'web',
	astream: 'web',
	cstream: 'web',
	testHlsGroup: true,
	videoUrlOverride: 'https://opaque.example.test/manifest?signature=synthetic&name=episode.mpd',
	tsd: false
});
assert.equal(firefoxOpaqueHls.result, true, 'Firefox HLS is accepted from the manifest signature even when its URL looks like DASH');
assert(firefoxOpaqueHls.logs.some((entry) => entry.join(' ').includes('adaptive_web_hls_drm')));
assert(firefoxOpaqueHls.logs.some((entry) => entry.join(' ').includes('[1] English High [A:eng] (separate playlist) <-- Selected')));

const chromeOpaqueDash = await preview(0, false, false, 1, {
	browser: 'chrome',
	cstream: 'web',
	vstream: 'androidtv',
	astream: 'web',
	videoUrlOverride: 'https://opaque.example.test/master.m3u8?signature=synthetic',
	tsd: false
});
assert.equal(chromeOpaqueDash.result, true, 'Chrome DASH is accepted from the XML prolog even when its URL looks like HLS');
assert(chromeOpaqueDash.logs.some((entry) => entry.join(' ').includes('adaptive_web_dash_drm')));

for (const endpoints of [{ vstream: 'web', astream: 'androidtv' }, { cstream: 'web' }, { vstream: 'androidtv', astream: 'web' }]) {
	const retired = await preview(0, false, false, 1, { ...endpoints, testTypedRoutes: true, testSavedSafari: true, tsd: false });
	assert.equal(retired.error, undefined);
	assert.equal(retired.result, false);
	assert(retired.logs.some((entry) => entry.join(' ').includes('Safari web playback was removed')));
	assert(retired.logs.some((entry) => entry.join(' ').includes('--device web')));
	assert.deepEqual(retired.requests, [], 'retired playback fails before refreshing or acquiring either route');
	assertSimulationStopsBeforeOutput(retired);
}

const sharedChromeHlsPreview = await preview(0, false, false, 1, {
	browser: 'chrome',
	vstream: 'web',
	astream: 'web',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'hls',
	testHlsGroup: true,
	tsd: false
});
assert.equal(sharedChromeHlsPreview.result, true, 'a DASH route can preview returned HLS during a dry run');
assert(sharedChromeHlsPreview.logs.some((entry) => entry.join(' ').includes('[Notice] web/chrome: expected DASH, using HLS (video + audio).')));
assert.equal(sharedChromeHlsPreview.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);
assert.equal(
	sharedChromeHlsPreview.requests.find(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'))[2].headers.Authorization,
	'Bearer synthetic-web-access-token'
);

const firefoxVideoHlsPreview = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	browser: 'firefox',
	vstream: 'web',
	astream: 'androidtv',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'dash',
	testHlsGroup: true,
	tsd: false
});
assert.equal(firefoxVideoHlsPreview.result, true);
assert.deepEqual(skippedTransfers(firefoxVideoHlsPreview.logs), ['Total parts in video stream:', 'Total parts in audio stream:']);
assert(firefoxVideoHlsPreview.logs.some((entry) => entry.join(' ').includes('[Notice] web/firefox: expected DASH, using HLS (video).')));
assert.equal(firefoxVideoHlsPreview.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 2);
assert.deepEqual(
	firefoxVideoHlsPreview.requests
		.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token'))
		.map(([, , options]) => options.headers.Authorization)
		.sort(),
	['Bearer synthetic-web-access-token', 'Bearer synthetic-tv-access-token'].sort()
);

for (const [where, dryRun] of [
	['master', true],
	['master', false],
	['video', false],
	['audio', false]
]) {
	const protectedHls = await preview(0, false, false, 1, {
		testNormal: true,
		testTransfer: true,
		testFairPlayAt: where,
		testHlsGroup: true,
		testTypedRoutes: true,
		dryRun,
		tsd: false,
		cstream: 'androidtv',
		videoManifestFormat: 'hls',
		audioManifestFormat: 'hls'
	});
	assert.equal(protectedHls.error, undefined);
	assert.equal(protectedHls.result, false);
	const role = where === 'master' ? 'video + audio' : where;
	const expectedUrl =
		where === 'master'
			? 'https://example.test/video.m3u8'
			: where === 'video'
				? 'https://cdn.example.test/video-high.m3u8?sig=synthetic'
				: 'https://audio.example.test/group-high.m3u8?sig=synthetic';
	assertFairPlayAfterSelection(protectedHls, role, expectedUrl);
	assert.equal(protectedHls.keyInputs.length, 0);
	assert.equal(protectedHls.downloaderInputs.length, 0);
	assert.equal(protectedHls.subtitleWrites.size, 0);
	assert.equal(protectedHls.muxInputs.length, 0);
	assert(!protectedHls.effects.includes('archive'));
	assert.equal(protectedHls.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);
	assert(!protectedHls.requests.some(([target]) => /license|widevine|skd:|\.m4s|\/download/.test(target)));
	if (where === 'master') assertSimulationStopsBeforeOutput(protectedHls);
}

for (const [q, variant] of [
	[0, 'high'],
	[1, 'high'],
	[2, 'low']
]) {
	const options = {
		q,
		testNormal: true,
		testTransfer: true,
		testHlsGroup: true,
		testTypedRoutes: true,
		testReverseHlsVariants: true,
		tsd: false,
		cstream: 'androidtv',
		videoManifestFormat: 'hls',
		audioManifestFormat: 'hls'
	};
	const selectedUrl = `https://cdn.example.test/video-${variant}.m3u8?sig=synthetic`;
	const dry = await preview(q, false, false, 1, { ...options, dryRun: true });
	assert.equal(dry.result, true);
	assert(dry.logs.some(([label, url]) => label === 'Stream URL:' && url === selectedUrl));
	const download = await preview(q, false, false, 1, { ...options, dryRun: false });
	assert.equal(download.result, true);
	assert.equal(download.downloaderInputs[0].m3u8json.segments[0].uri, selectedUrl.replace('.m3u8', '.ts'));
	const protectedRun = await preview(q, false, false, 1, { ...options, dryRun: false, testFairPlayAt: 'master' });
	assert.equal(protectedRun.result, false);
	assert(protectedRun.logs.some(([label, url]) => label === 'Stream URL:' && url === selectedUrl));
	assertSimulationStopsBeforeOutput(protectedRun);
}

for (const dryRun of [true, false]) {
	const run = await preview(0, false, false, 1, {
		testNormal: true,
		testTransfer: true,
		testChangingHlsMap: 'audio',
		testHlsGroup: true,
		testTypedRoutes: true,
		dryRun,
		tsd: false,
		cstream: 'androidtv',
		videoManifestFormat: 'hls',
		audioManifestFormat: 'hls'
	});
	assert.equal(run.result, dryRun);
	if (dryRun) assertSimulationStopsBeforeOutput(run);
	else assert(run.logs.some((entry) => entry.join(' ').includes('HLS audio playlist.') && entry.join(' ').includes('initialization segment changes')));
	assert.equal(run.downloaderInputs.length, 0);
	assert.equal(run.muxInputs.length, 0);
	assert(!run.effects.includes('archive'));
	assert.equal(run.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);
}

const sharedHlsDownload = await preview(0, false, false, 1, {
	testAesVideo: true,
	testNormal: true,
	testTransfer: true,
	testTypedRoutes: true,
	testHlsGroup: true,
	dryRun: false,
	tsd: false,
	cstream: 'androidtv',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'hls'
});
assert.equal(sharedHlsDownload.error, undefined);
assert.equal(sharedHlsDownload.result, true);
assert.equal(sharedHlsDownload.downloaderInputs.length, 2, 'separate HLS video and audio both reach the downloader');
assert.equal(sharedHlsDownload.downloaderInputs[0].m3u8json.segments[0].uri, 'https://cdn.example.test/video-high.ts?sig=synthetic');
assert.equal(sharedHlsDownload.downloaderInputs[1].m3u8json.segments[0].uri, 'https://audio.example.test/group-high.ts?sig=synthetic');
assert.equal(sharedHlsDownload.downloaderInputs[0].m3u8json.segments[0].key.uri, 'https://cdn.example.test/keys/synthetic.bin');
assert.equal(sharedHlsDownload.downloaderInputs[1].m3u8json.segments[0].key, undefined, 'clear HLS audio is preserved beside identity AES-128 video');
assert.deepEqual(
	sharedHlsDownload.downloaderInputs.map(({ userAgent }) => userAgent),
	['SyntheticAndroidTV/1', 'SyntheticAndroidTV/1']
);
assertPublicManifestUserAgent(sharedHlsDownload, (target) => target === 'https://cdn.example.test/video-high.m3u8?sig=synthetic', 'SyntheticAndroidTV/1');
assertPublicManifestUserAgent(sharedHlsDownload, (target) => target === 'https://audio.example.test/group-high.m3u8?sig=synthetic', 'SyntheticAndroidTV/1');
assert.equal(sharedHlsDownload.keyInputs.length, 0);
assert.equal(sharedHlsDownload.muxInputs.length, 1);
assert.equal(sharedHlsDownload.muxInputs[0].data[0].type, 'Video');
assert.equal(sharedHlsDownload.muxInputs[0].data[0].layout, 'split');
assert.equal(sharedHlsDownload.muxInputs[0].data[1].type, 'Audio');
assert(sharedHlsDownload.logs.some((entry) => entry.join(' ').includes('expected DASH, using HLS')));
assert.equal(sharedHlsDownload.keyInputs.length, 0, 'clear HLS needs no Widevine license');
assert(sharedHlsDownload.timeline.findIndex((event) => event.kind === 'DELETE') < sharedHlsDownload.timeline.findIndex((event) => event.kind === 'transfer'));

const wrongHlsLanguage = await preview(0, false, false, 1, {
	testNormal: true,
	testTransfer: true,
	testTypedRoutes: true,
	testHlsGroup: true,
	testWrongHlsAudio: true,
	dryRun: false,
	tsd: false,
	cstream: 'androidtv',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'hls'
});
assert.equal(wrongHlsLanguage.result, false);
assert.equal(wrongHlsLanguage.downloaderInputs.length, 0, 'a different advertised audio language cannot replace the requested dub');
assert.equal(wrongHlsLanguage.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);

const hlsVideoDashAudioOptions = {
	testNormal: true,
	testTransfer: true,
	testTypedRoutes: true,
	testHlsGroup: true,
	testAudioVariants: true,
	testSubtitles: true,
	skipsubs: false,
	noASSConv: true,
	tsd: false,
	browser: 'firefox',
	vstream: 'web',
	astream: 'androidtv',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'dash'
};
const hlsVideoDashAudioPreview = await preview(1, false, false, 1, { ...hlsVideoDashAudioOptions, dryRun: true });
assert.equal(hlsVideoDashAudioPreview.result, true);
assert(hlsVideoDashAudioPreview.logs.some((entry) => entry.join(' ').includes('[2] 192 kb/s [A:eng] <-- Selected')));
assert(hlsVideoDashAudioPreview.logs.some((entry) => entry[0] === 'Audio initialization URL:' && entry[1] === 'https://audio.example.test/init?x=1'));
assert(hlsVideoDashAudioPreview.logs.some((entry) => entry[0] === 'Audio first media segment URL:' && entry[1] === 'https://audio.example.test/media?x=1&id=ID0&quality=high'));
assert(hlsVideoDashAudioPreview.logs.some((entry) => entry[0] === 'Video first media segment URL:' && String(entry[1]).includes('video-low.ts')));
assertSimulationStopsBeforeOutput(hlsVideoDashAudioPreview);

const relativeHlsAudioPreview = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	browser: 'firefox',
	vstream: 'androidtv',
	astream: 'web',
	videoManifestFormat: 'dash',
	audioManifestFormat: 'hls-group',
	testRelativeHlsAudio: true,
	dryRun: true
});
assert.equal(relativeHlsAudioPreview.result, true);
const relativeAudioPlaylist = 'https://audio.example.test/rendition.m3u8?sig=synthetic';
assert(relativeHlsAudioPreview.logs.some((entry) => entry[0] === 'Audio playlist URL:' && entry[1] === relativeAudioPlaylist));
assert(relativeHlsAudioPreview.logs.some((entry) => entry[0] === 'Audio first media segment URL:' && String(entry[1]).includes('rendition.ts')));
assert.equal(relativeHlsAudioPreview.requests.filter(([target]) => target === relativeAudioPlaylist).length, 1, 'the selected relative audio child playlist is read once');
assertSimulationStopsBeforeOutput(relativeHlsAudioPreview);

const inBandHlsAudioPreview = await preview(0, false, false, 1, {
	browser: 'firefox',
	vstream: 'web',
	astream: 'web',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'hls',
	testInBandAudio: true,
	testHlsChildInit: true,
	dryRun: true,
	tsd: false
});
assert.equal(inBandHlsAudioPreview.result, true);
assert.deepEqual(skippedTransfers(inBandHlsAudioPreview.logs), ['Total parts in video stream:']);
const inBandAudioPlaylist = 'https://example.test/relative/inband.m3u8?sig=synthetic';
assert(inBandHlsAudioPreview.logs.some((entry) => entry[0] === 'Audio playlist URL:' && entry[1] === inBandAudioPlaylist));
assert(inBandHlsAudioPreview.logs.some((entry) => entry[0] === 'Audio initialization URL:' && String(entry[1]).includes('init-video.m4s')));
assert(inBandHlsAudioPreview.logs.some((entry) => entry[0] === 'Audio first media segment URL:' && String(entry[1]).includes('inband.m4s')));
assert.equal(
	inBandHlsAudioPreview.requests.filter(([target]) => target === inBandAudioPlaylist).length,
	1,
	'the shared in-band child playlist is fetched once for its shared owner and URL'
);
assertSimulationStopsBeforeOutput(inBandHlsAudioPreview);

const separateOwnerSameHlsUrl = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	browser: 'firefox',
	vstream: 'androidtv',
	astream: 'web',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'hls',
	testInBandAudio: true,
	videoUrlOverride: 'https://example.test/shared.m3u8',
	audioUrlOverride: 'https://example.test/shared.m3u8',
	dryRun: true,
	tsd: false
});
assert.equal(separateOwnerSameHlsUrl.result, true);
assert.deepEqual(skippedTransfers(separateOwnerSameHlsUrl.logs), ['Total parts in video stream:', 'Total parts in audio stream:']);
assert.equal(
	separateOwnerSameHlsUrl.requests.filter(([target]) => target === 'https://example.test/relative/inband.m3u8?sig=synthetic').length,
	2,
	'the same child URL is read once for each distinct playback owner'
);
assertSimulationStopsBeforeOutput(separateOwnerSameHlsUrl);

const childFairPlayPreview = await preview(0, false, false, 1, {
	browser: 'firefox',
	vstream: 'web',
	astream: 'androidtv',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'dash',
	testChildFairPlay: 'video',
	dryRun: true,
	tsd: false
});
assert.notEqual(childFairPlayPreview.result, true);
assert.deepEqual(skippedTransfers(childFairPlayPreview.logs), []);
assert(childFairPlayPreview.requests.some(([target]) => target === 'https://cdn.example.test/chunk.m3u8?sig=123'));
const childFairPlayLines = childFairPlayPreview.logs.map((entry) => entry.join(' '));
assert(childFairPlayLines.some((line) => /Selected quality/.test(line)));
assert(childFairPlayLines.some((line) => line.includes('Playlist URL: https://cdn.example.test/chunk.m3u8?sig=123')));
assert(childFairPlayLines.some((line) => line.includes('HLS video playlist. AniDL does not support FairPlay DRM.')));
assertSimulationStopsBeforeOutput(childFairPlayPreview);

const allSubtitleCandidates = await preview(0, false, false, 1, {
	testSubtitleCandidates: true,
	dlsubs: ['all'],
	skipsubs: false,
	CC: true,
	dryRun: true
});
assert.equal(allSubtitleCandidates.result, true);
const subtitlePreviewLines = allSubtitleCandidates.logs.map((entry) => entry.join(' '));
for (const [url, kind, language] of [
	[audioSubtitleUrl, 'Signs', 'en'],
	[frenchSubtitleUrl, 'Subtitle', 'fr'],
	[japaneseCaptionUrl, 'Caption', 'ja']
]) {
	assert(
		subtitlePreviewLines.some((line) => line.includes(url) && line.includes(kind) && new RegExp(`\\b${language}\\b`, 'i').test(line)),
		`${kind} preview includes its URL and language`
	);
}
assertSimulationStopsBeforeOutput(allSubtitleCandidates);
const subtitleStages = skippedTransfers(allSubtitleCandidates.logs);
assert.deepEqual(subtitleStages.slice(0, 2), ['Total parts in video stream:', 'Total parts in audio stream:']);
assert.deepEqual(subtitleStages.slice(2).sort(), ['Downloading caption (ja)...', 'Downloading signs (en)...', 'Downloading subtitle (fr)...']);

const filteredSubtitleCandidates = await preview(0, false, false, 1, {
	testSubtitleCandidates: true,
	dlsubs: ['fr'],
	skipsubs: false,
	CC: false,
	dryRun: true
});
const filteredSubtitleLines = filteredSubtitleCandidates.logs.map((entry) => entry.join(' '));
assert(filteredSubtitleLines.some((line) => line.includes(frenchSubtitleUrl) && line.includes('Subtitle')));
assert(!filteredSubtitleLines.some((line) => line.includes(audioSubtitleUrl) || line.includes(japaneseCaptionUrl)));
assertSimulationStopsBeforeOutput(filteredSubtitleCandidates);
assert.deepEqual(skippedTransfers(filteredSubtitleCandidates.logs), ['Total parts in video stream:', 'Total parts in audio stream:', 'Downloading subtitle (fr)...']);

const disabledSubtitleCandidates = await preview(0, false, false, 1, {
	testSubtitleCandidates: true,
	dlsubs: ['all'],
	skipsubs: false,
	nosubs: true,
	dryRun: true
});
assert(!disabledSubtitleCandidates.logs.some((entry) => [audioSubtitleUrl, frenchSubtitleUrl, japaneseCaptionUrl].some((url) => entry.join(' ').includes(url))));
assertSimulationStopsBeforeOutput(disabledSubtitleCandidates);
assert.deepEqual(skippedTransfers(disabledSubtitleCandidates.logs), ['Total parts in video stream:', 'Total parts in audio stream:']);

const convertedSubtitlePreview = await preview(0, false, false, 1, {
	testSubtitleCandidates: true,
	dlsubs: ['all'],
	skipsubs: false,
	CC: true,
	fontName: 'a',
	noASSConv: false,
	dryRun: true
});
assert(convertedSubtitlePreview.logs.some((entry) => entry[0] === 'Selected subtitle font:' && entry[1] === 'a'));
assert.deepEqual(
	convertedSubtitlePreview.logs
		.filter((entry) => entry[0] === 'Font URL:')
		.map((entry) => entry[1])
		.sort(),
	['https://fonts.example.test/one.ttf', 'https://fonts.example.test/two.ttf']
);
assert(!convertedSubtitlePreview.requests.some(([target]) => target.startsWith('https://fonts.example.test/')));
assertSimulationStopsBeforeOutput(convertedSubtitlePreview);
assert.equal(skippedTransfers(convertedSubtitlePreview.logs).at(-1), 'Downloading font: one.ttf');

const noConversionFontPreview = await preview(0, false, false, 1, {
	testSubtitleCandidates: true,
	dlsubs: ['all'],
	skipsubs: false,
	CC: true,
	fontName: 'a',
	noASSConv: true,
	dryRun: true
});
assert(!noConversionFontPreview.logs.some((entry) => entry[0] === 'Selected subtitle font:' || entry[0] === 'Font URL:'));
assert(!noConversionFontPreview.requests.some(([target]) => target.startsWith('https://fonts.example.test/')));
assertSimulationStopsBeforeOutput(noConversionFontPreview);

const hlsVideoDashAudio = await preview(1, false, false, 1, { ...hlsVideoDashAudioOptions, dryRun: false });
assert.equal(hlsVideoDashAudio.error, undefined);
assert.equal(hlsVideoDashAudio.result, true);
assert.equal(hlsVideoDashAudio.downloaderInputs.length, 2, 'HLS video and DASH audio reach their transfer paths');
const mixedDashAudio = hlsVideoDashAudio.downloaderInputs.find((input) => /\.audio(?:\.enc)?\.m4s$/.test(input.output));
assert.match(mixedDashAudio?.m3u8json.segments[0].uri ?? '', /&quality=high$/);
assert(hlsVideoDashAudioPreview.logs.some((entry) => entry.join(' ').includes('https://cdn.example.test/video-low.m3u8?sig=synthetic')));
assert(hlsVideoDashAudio.downloaderInputs.some((input) => input.m3u8json.segments[0].uri === 'https://cdn.example.test/video-low.ts?sig=synthetic'));
assert.deepEqual(
	hlsVideoDashAudio.downloaderInputs.map(({ output, userAgent }) => [output.includes('.audio.') ? 'audio' : 'video', userAgent]),
	[
		['video', firefoxUserAgent],
		['audio', 'SyntheticAndroidTV/1']
	]
);
assertPublicManifestUserAgent(hlsVideoDashAudio, (target) => target === 'https://example.test/video.m3u8', firefoxUserAgent);
assertPublicManifestUserAgent(hlsVideoDashAudio, (target) => target === 'https://cdn.example.test/video-low.m3u8?sig=synthetic', firefoxUserAgent);
assertPublicManifestUserAgent(hlsVideoDashAudio, (target) => target === 'https://audio.example.test/audio.mpd', 'SyntheticAndroidTV/1', 2);
assertMixedMuxHandoff(hlsVideoDashAudio, 'audio-token', firefoxUserAgent);
assert.equal(hlsVideoDashAudio.timeline.find(({ kind }) => kind === 'license').backend, 'widevine');
assert(hlsVideoDashAudio.timeline.filter((event) => event.kind === 'DELETE').length >= 2, 'mixed tracks close their independently owned sessions');

const playReadyMix = await preview(1, false, false, 1, { ...hlsVideoDashAudioOptions, dryRun: false, testPlayReady: true });
assert.equal(playReadyMix.error, undefined);
assert.equal(playReadyMix.result, true);
assert.deepEqual(playReadyMix.keyInputs, ['synthetic-playready-audio']);
const playReadyLicense = playReadyMix.timeline.find(({ kind }) => kind === 'license');
assert.equal(playReadyLicense?.backend, 'playready');
assert.equal(playReadyLicense?.url, 'https://license.example.test/playready');
assert(playReadyMix.logs.some(([line]) => line === 'Streaming audio license accepted (playready).'));
assertMixedMuxHandoff(playReadyMix, 'audio-token', firefoxUserAgent);

for (const testPlayReady of [false, true]) {
	const rejected = await preview(1, false, false, 1, { ...hlsVideoDashAudioOptions, dryRun: false, testPlayReady, testLicenseStatus: 403 });
	assert.equal(rejected.result, false);
	assert.equal(rejected.timeline.filter(({ kind }) => kind === 'license').length, 1);
	assert(!rejected.logs.some(([line]) => String(line).includes('license accepted')));
	assert(!rejected.downloaderInputs.some(({ output }) => /\.audio\./.test(output)));
	assert.equal(rejected.subtitleWrites.size, 0);
	assert.equal(rejected.muxInputs.length, 0);
	assert.equal(rejected.decrypterCalls.length, 0, 'a rejected license never reaches decryption');
	assert(!rejected.effects.includes('archive'));
}

function assertDecrypterRun(run, backend, executable) {
	assert.equal(run.error, undefined);
	assert.equal(run.result, true);
	assert.equal(run.decrypterCalls.length, 2, `${backend} decrypts video and audio`);
	assert.deepEqual(
		run.decrypterCalls.map(({ role }) => role),
		['video', 'audio']
	);
	for (const role of ['video', 'audio']) {
		const input = run.downloaderInputs.find(({ output }) => output.endsWith(`.${role}.enc.m4s`))?.output;
		assert(input, `the ${role} encrypted segments were transferred`);
		const call = run.decrypterCalls.find((item) => item.role === role);
		assert.equal(call.binary, backend);
		assert.equal(call.executable, executable);
		if (backend === 'mp4decrypt') {
			assert.match(call.command, /--show-progress/);
			assert.match(call.command, /--key fixture-kid:fixture-key/);
			assert(call.command.includes(`"${input}"`));
			assert(call.command.includes(`"${input.replace('.enc.m4s', '.m4s')}"`));
		} else {
			assert(call.command.includes(`input="${input}",stream=${role},output="${input.replace('.enc.m4s', '.m4s')}"`));
			assert.match(call.command, /--enable_raw_key_decryption/);
			assert.match(call.command, /--keys "label=KEY1:key_id=fixture-kid:key=fixture-key"/);
		}
	}
	const transfers = run.timeline.flatMap((event, index) => (event.kind === 'transfer' ? [index] : []));
	const decrypts = run.timeline.flatMap((event, index) => (event.kind === 'decrypt' ? [index] : []));
	const mux = run.timeline.findIndex(({ kind }) => kind === 'mux');
	const archive = run.timeline.findIndex(({ kind }) => kind === 'archive');
	assert.equal(transfers.length, 2);
	assert(run.timeline[transfers[0]].ok && run.timeline[transfers[1]].ok, 'both role transfers succeeded');
	assert(
		transfers.every((index) => decrypts[0] > index),
		'both segment transfers finish before decryption begins'
	);
	assert(decrypts[0] < decrypts[1] && decrypts[1] < mux && mux < archive, 'both decryptions finish before muxing and archiving');
}

for (const [testShaka, backend, executable] of [
	[false, 'mp4decrypt', '"fake"'],
	[true, 'shaka-packager', '"fake-shaka"']
]) {
	const decrypted = await preview(0, false, false, 1, {
		testNormal: true,
		testTransfer: true,
		testShaka,
		testWidevineFiles: { 'fixture.wvd': 'WVD-fixture', 'README.md': 'WVD-example' },
		dryRun: false,
		tsd: false
	});
	assertDecrypterRun(decrypted, backend, executable);
}

const ambiguousDevice = await preview(0, false, false, 1, {
	testNormal: true,
	testTransfer: true,
	testShaka: true,
	testWidevineFiles: { 'first.wvd': 'WVD-first', 'second.wvd': 'WVD-second' },
	dryRun: false,
	tsd: false
});
assert.equal(ambiguousDevice.error, undefined);
assert.equal(ambiguousDevice.result, false);
assert(ambiguousDevice.logs.some(([line]) => /No valid Widevine or PlayReady CDM/.test(line)));
assert.deepEqual(ambiguousDevice.keyInputs, []);
assert.deepEqual(ambiguousDevice.downloaderInputs, []);
assert.deepEqual(ambiguousDevice.decrypterCalls, []);
assert.deepEqual(ambiguousDevice.muxInputs, []);
assert(!ambiguousDevice.effects.includes('archive'));

const failedAudioTransfer = await preview(0, false, false, 1, {
	testNormal: true,
	testTransfer: true,
	testTransferFailureRole: 'audio',
	dryRun: false,
	tsd: false
});
assert.notEqual(failedAudioTransfer.result, true);
assert.equal(failedAudioTransfer.decrypterCalls.length, 0, 'a failed role transfer prevents all decryption');
assert(!failedAudioTransfer.effects.includes('mux') && !failedAudioTransfer.effects.includes('archive'));

for (const role of ['video', 'audio']) {
	const failedDecrypt = await preview(0, false, false, 1, {
		testNormal: true,
		testTransfer: true,
		testDecryptFailureRole: role,
		dryRun: false,
		tsd: false
	});
	assert.notEqual(failedDecrypt.result, true, `${role} decryption failure stops the download`);
	assert.equal(failedDecrypt.decrypterCalls.filter((call) => call.role === role).length, 1);
	assert(!failedDecrypt.effects.includes('mux') && !failedDecrypt.effects.includes('archive'), `${role} decrypt failure prevents mux and archive`);
}

const dashVideoHlsAudioOptions = {
	testNormal: true,
	testTransfer: true,
	testTypedRoutes: true,
	testAudioHlsGroup: true,
	testEpisodeVersion: true,
	keepAllVideos: true,
	testSubtitles: true,
	skipsubs: false,
	noASSConv: true,
	tsd: false,
	browser: 'firefox',
	vstream: 'androidtv',
	astream: 'web',
	videoManifestFormat: 'dash',
	audioManifestFormat: 'hls-group'
};
const dashVideoHlsAudioPreview = await preview(0, false, false, 1, { ...dashVideoHlsAudioOptions, dryRun: true });
assert.equal(dashVideoHlsAudioPreview.result, true);
assert.deepEqual(skippedTransfers(dashVideoHlsAudioPreview.logs), ['Total parts in video stream:', 'Total parts in audio stream:', 'Downloading signs (en)...']);
assert(dashVideoHlsAudioPreview.logs.some((entry) => entry.join(' ').includes('expected DASH, using HLS (audio)')));
assertSimulationStopsBeforeOutput(dashVideoHlsAudioPreview);

for (const [where, dryRun] of [
	['audio-master', true],
	['audio-master', false],
	['audio', true],
	['audio', false]
]) {
	const run = await preview(0, false, false, 1, { ...dashVideoHlsAudioOptions, testFairPlayAt: where, dryRun });
	assert.equal(run.error, undefined);
	assert.equal(run.result, false);
	assertFairPlayAfterSelection(run, 'audio', where === 'audio' ? 'https://audio.example.test/rendition.m3u8?sig=synthetic' : 'https://audio.example.test/audio.m3u8');
	assert.equal(run.keyInputs.length + run.downloaderInputs.length + run.subtitleWrites.size + run.muxInputs.length, 0);
	assert.equal(run.decrypterCalls.length, 0, 'FairPlay is rejected before invoking either decrypter');
	assert(!run.effects.includes('archive'));
	assert.equal(run.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 2);
}

const dashVideoHlsAudio = await preview(0, false, false, 1, { ...dashVideoHlsAudioOptions, dryRun: false });
assert.equal(dashVideoHlsAudio.error, undefined);
assert.equal(dashVideoHlsAudio.result, true);
assert(dashVideoHlsAudio.logs.some((entry) => entry.join(' ').includes('expected DASH, using HLS (audio)')));
assert.equal(dashVideoHlsAudio.downloaderInputs.length, 2, 'DASH video and HLS audio reach their transfer paths');
const previewedDashSegment = dashVideoHlsAudioPreview.logs.find(([label]) => label === 'Video first media segment URL:')?.[1];
const transferredDashVideo = dashVideoHlsAudio.downloaderInputs.find((input) => /\.video(?:\.enc)?\.m4s$/.test(input.output));
assert.equal(previewedDashSegment, transferredDashVideo.m3u8json.segments[0].uri);
assert(dashVideoHlsAudio.downloaderInputs.some((input) => input.m3u8json.segments[0].uri === 'https://audio.example.test/rendition.ts?sig=synthetic'));
assert.deepEqual(
	dashVideoHlsAudio.downloaderInputs.map(({ output, userAgent }) => [output.includes('.audio.') ? 'audio' : 'video', userAgent]),
	[
		['video', 'SyntheticAndroidTV/1'],
		['audio', firefoxUserAgent]
	]
);
assertPublicManifestUserAgent(dashVideoHlsAudio, (target) => target.includes('/v2/manifest/ID0/static/'), 'SyntheticAndroidTV/1', 2);
assertPublicManifestUserAgent(dashVideoHlsAudio, (target) => target === 'https://audio.example.test/audio.m3u8', firefoxUserAgent);
assertPublicManifestUserAgent(dashVideoHlsAudio, (target) => target === 'https://audio.example.test/rendition.m3u8?sig=synthetic', firefoxUserAgent);
assertMixedMuxHandoff(dashVideoHlsAudio, 'video-token', firefoxUserAgent);

const webVideoPhoneAudio = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	testNormal: true,
	testTransfer: true,
	testDistinctRoleKeys: true,
	testHls: true,
	testDashAudio: true,
	browser: 'firefox',
	vstream: 'web',
	astream: 'android',
	videoManifestFormat: 'hls',
	audioManifestFormat: 'dash',
	dryRun: false,
	tsd: false
});
assert.equal(webVideoPhoneAudio.result, true);
assert.equal(webVideoPhoneAudio.downloaderInputs.length, 2);
assert.deepEqual(
	webVideoPhoneAudio.downloaderInputs.map(({ output, userAgent }) => [output.includes('.audio.') ? 'audio' : 'video', userAgent]),
	[
		['video', firefoxUserAgent],
		['audio', 'SyntheticAndroidPhone/1']
	]
);
assertPublicManifestUserAgent(webVideoPhoneAudio, (target) => target === 'https://example.test/video.m3u8', firefoxUserAgent);
assertPublicManifestUserAgent(webVideoPhoneAudio, (target) => target === 'https://cdn.example.test/chunk.m3u8?sig=123', firefoxUserAgent);
assertPublicManifestUserAgent(webVideoPhoneAudio, (target) => target === 'https://audio.example.test/audio.mpd', 'SyntheticAndroidPhone/1', 2);
const phoneAudioLicense = webVideoPhoneAudio.timeline.find((event) => event.kind === 'license');
assert(phoneAudioLicense?.responseBody.endsWith(':audio'));
assert.equal(phoneAudioLicense.headers.Authorization, 'Bearer synthetic-phone-access-token');
assert.equal(phoneAudioLicense.headers['User-Agent'], 'SyntheticAndroidPhone/1');
assert.equal(phoneAudioLicense.headers['x-cr-content-id'], 'ID0');
assert.equal(phoneAudioLicense.headers['x-cr-video-token'], 'audio-token');
assert(webVideoPhoneAudio.decrypterCalls.find(({ role }) => role === 'audio')?.command.includes('--key fixture-audio-kid:fixture-audio-key'));

const phoneVideoWebAudio = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	testNormal: true,
	testTransfer: true,
	testDistinctRoleKeys: true,
	testAudioHlsGroup: true,
	browser: 'firefox',
	vstream: 'android',
	astream: 'web',
	videoManifestFormat: 'dash',
	audioManifestFormat: 'hls-group',
	dryRun: false,
	tsd: false
});
assert.equal(phoneVideoWebAudio.result, true);
assert.equal(phoneVideoWebAudio.downloaderInputs.length, 2);
assert.deepEqual(
	phoneVideoWebAudio.downloaderInputs.map(({ output, userAgent }) => [output.includes('.audio.') ? 'audio' : 'video', userAgent]),
	[
		['video', 'SyntheticAndroidPhone/1'],
		['audio', firefoxUserAgent]
	]
);
assertPublicManifestUserAgent(phoneVideoWebAudio, (target) => target.includes('/v2/manifest/ID0/static/'), 'SyntheticAndroidPhone/1', 2);
assertPublicManifestUserAgent(phoneVideoWebAudio, (target) => target === 'https://audio.example.test/audio.m3u8', firefoxUserAgent);
assertPublicManifestUserAgent(phoneVideoWebAudio, (target) => target === 'https://audio.example.test/rendition.m3u8?sig=synthetic', firefoxUserAgent);
const phoneVideoLicense = phoneVideoWebAudio.timeline.find((event) => event.kind === 'license');
assert(phoneVideoLicense?.responseBody.endsWith(':video'));
assert.equal(phoneVideoLicense.headers.Authorization, 'Bearer synthetic-phone-access-token');
assert.equal(phoneVideoLicense.headers['User-Agent'], 'SyntheticAndroidPhone/1');
assert.equal(phoneVideoLicense.headers['x-cr-content-id'], 'ID0');
assert.equal(phoneVideoLicense.headers['x-cr-video-token'], 'video-token');
assert(phoneVideoWebAudio.decrypterCalls.find(({ role }) => role === 'video')?.command.includes('--key fixture-video-kid:fixture-video-key'));

const resetMixedOwnership = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	testNormal: true,
	testTransfer: true,
	testDistinctRoleKeys: true,
	browser: 'firefox',
	vstream: 'web',
	astream: 'android',
	dryRun: false,
	tsd: true,
	videoManifestFormat: 'dash',
	audioManifestFormat: 'dash'
});
assert.equal(resetMixedOwnership.result, true);
const accountSnapshots = resetMixedOwnership.requests.filter(([target, method]) => target === 'https://example.test/sessions' && method !== 'DELETE');
assert.equal(accountSnapshots.length, 2, 'preflight takes one session snapshot and rechecks it after the account-wide reset');
const accountStatusRequests = resetMixedOwnership.requests.filter(
	([target]) => target === 'https://example.test/me' || target.includes('/subs/v1/subscriptions/') || target === 'https://example.test/sessions'
);
assert.equal(accountStatusRequests.length, 4, 'account status, benefits, snapshot, and recheck all use the selected actor');
const accountResetDelete = resetMixedOwnership.requests.filter(([target, method]) => method === 'DELETE' && target.endsWith('/old/old-token'));
assert.equal(accountResetDelete.length, 1, 'the preflight snapshot session is deleted once');
for (const [, , options] of [...accountStatusRequests, ...accountResetDelete]) {
	assert.equal(options.headers.Authorization, 'Bearer synthetic-web-access-token');
	assert.equal(options.headers['User-Agent'], firefoxUserAgent, 'account-wide status, snapshot, reset, and recheck stay with the selected web actor');
}
const snapshotIndexes = resetMixedOwnership.requests.flatMap(([target, method], index) => (target === 'https://example.test/sessions' && method !== 'DELETE' ? [index] : []));
const resetIndex = resetMixedOwnership.requests.findIndex(([target, method]) => method === 'DELETE' && target.endsWith('/old/old-token'));
assert(snapshotIndexes[0] < resetIndex && resetIndex < snapshotIndexes[1], 'the account-wide snapshot is rechecked after its DELETE');
const webVideoCleanup = resetMixedOwnership.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/video-token'));
const phoneAudioCleanup = resetMixedOwnership.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/audio-token'));
assert(webVideoCleanup && phoneAudioCleanup, 'video and audio playback tokens retain their own cleanup operations');
assert.equal(webVideoCleanup[2].headers.Authorization, 'Bearer synthetic-web-access-token');
assert.equal(webVideoCleanup[2].headers['User-Agent'], firefoxUserAgent);
assert.equal(phoneAudioCleanup[2].headers.Authorization, 'Bearer synthetic-phone-access-token');
assert.equal(phoneAudioCleanup[2].headers['User-Agent'], 'SyntheticAndroidPhone/1');

async function assertTsdActorOwnership(videoEndpoint, audioEndpoint, spareCapacity) {
	const run = await preview(0, false, false, 1, {
		testTypedRoutes: true,
		testNormal: true,
		testTransfer: true,
		testDistinctRoleKeys: true,
		testSpareCapacity: spareCapacity,
		browser: 'firefox',
		vstream: videoEndpoint,
		astream: audioEndpoint,
		dryRun: false,
		tsd: true,
		videoManifestFormat: 'dash',
		audioManifestFormat: 'dash'
	});
	assert.equal(run.result, true, `${videoEndpoint} video / ${audioEndpoint} audio completes with TSD`);
	const actorBearer = typedBearer(videoEndpoint);
	const actorUserAgent = typedUserAgent(videoEndpoint);
	const audioBearer = typedBearer(audioEndpoint);
	const audioUserAgent = typedUserAgent(audioEndpoint);
	const snapshots = run.requests.filter(([target, method]) => target === 'https://example.test/sessions' && method !== 'DELETE');
	assert.equal(snapshots.length, spareCapacity ? 1 : 2, 'capacity reset rechecks only when it deletes the at-capacity snapshot');
	const resetDeletes = run.requests.filter(([target, method]) => method === 'DELETE' && target.endsWith('/old/old-token'));
	assert.equal(resetDeletes.length, spareCapacity ? 0 : 1, spareCapacity ? 'a spare slot skips account reset' : 'an at-capacity account snapshot is reset');
	const statusRequests = run.requests.filter(
		([target]) => target === 'https://example.test/me' || target.includes('/subs/v1/subscriptions/') || target === 'https://example.test/sessions'
	);
	assert.equal(statusRequests.length, spareCapacity ? 3 : 4);
	for (const [, , options] of [...statusRequests, ...resetDeletes]) {
		assert.equal(options.headers.Authorization, actorBearer);
		assert.equal(options.headers['User-Agent'], actorUserAgent, 'capacity reads and reset use the video actor selected for the account');
	}
	const videoCleanup = run.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/video-token'));
	const audioCleanup = run.requests.find(([target, method]) => method === 'DELETE' && target.endsWith('/v1/token/ID0/audio-token'));
	assert(videoCleanup && audioCleanup);
	assert.equal(videoCleanup[2].headers.Authorization, actorBearer);
	assert.equal(videoCleanup[2].headers['User-Agent'], actorUserAgent);
	assert.equal(audioCleanup[2].headers.Authorization, audioBearer);
	assert.equal(audioCleanup[2].headers['User-Agent'], audioUserAgent);
}

for (const [videoEndpoint, audioEndpoint, spareCapacity] of [
	['web', 'android', true],
	['android', 'web', false],
	['android', 'web', true],
	['androidtv', 'web', false],
	['androidtv', 'web', true]
]) {
	await assertTsdActorOwnership(videoEndpoint, audioEndpoint, spareCapacity);
}

// Capacity is free at episode preflight. The selected request is then refused once.
for (const [video, audio, refused, browser, tsd] of [
	['web', 'android', 'audio', 'firefox', true],
	['android', 'androidtv', 'audio', 'chrome', true],
	['androidtv', 'web', 'audio', 'chrome', true],
	['androidtv', 'web', 'audio', 'firefox', false],
	['androidtv', 'web', 'video', 'chrome', true]
]) {
	const run = await preview(0, false, false, 1, {
		testTypedRoutes: true,
		testSpareCapacity: true,
		testRefusals: [{ track: refused, full: tsd }],
		vstream: video,
		astream: audio,
		browser,
		tsd
	});
	assert.equal(run.result, true, `${video}/${audio}: a single ${refused} refusal recovers`);
	assert(run.logs.some(([message]) => message.startsWith(`[DEBUG] TSD ${refused} retry 1:`) && message.includes(tsd ? 'clearing listed sessions' : 'no reset')));
	const actor = refused === 'video' ? video : audio;
	const accountCalls = run.requests.filter(
		([url]) => url === 'https://example.test/me' || url.includes('/subs/v1/subscriptions/') || url === 'https://example.test/sessions' || url.endsWith('/old/old-token')
	);
	const preflight = tsd ? accountCalls.slice(0, 3) : [];
	const recovery = accountCalls.slice(preflight.length);
	const list = 'https://example.test/sessions';
	assert.equal(preflight.filter(([url]) => url === list).length, tsd ? 1 : 0);
	assert.deepEqual(
		recovery.filter(([url]) => url === list || url.endsWith('/old/old-token')).map(([url, method]) => [url === list ? 'list' : 'close', method ?? 'GET']),
		tsd
			? [
					['list', 'GET'],
					['close', 'DELETE'],
					['list', 'GET']
				]
			: [['list', 'GET']]
	);
	for (const [calls, endpoint] of [
		[preflight, video],
		[recovery, actor]
	]) {
		for (const [, , { headers }] of calls) {
			assert.equal(headers.Authorization, typedBearer(endpoint), `${refused} refusal during ${video}/${audio}`);
			assert.equal(headers['User-Agent'], typedUserAgent(endpoint, browser));
		}
	}
	if (refused === 'audio') {
		const closes = run.requests.filter(([url, method]) => method === 'DELETE' && url.endsWith('/ID0/video-token'));
		assert.equal(closes.length, 2, 'release the original video, then the reacquired video');
		assert(run.requests.indexOf(closes[0]) < run.requests.indexOf(recovery[0]));
		for (const [, , { headers }] of closes) {
			assert.equal(headers.Authorization, typedBearer(video));
			assert.equal(headers['User-Agent'], typedUserAgent(video, browser));
		}
	}
}

// After an audio refusal, a video refusal on the replay must change the recovery identity again.
const changingRefusals = await preview(0, false, false, 1, {
	testTypedRoutes: true,
	testSpareCapacity: true,
	tsd: true,
	vstream: 'web',
	astream: 'androidtv',
	browser: 'firefox',
	testRefusals: [
		{ track: 'audio', full: false },
		{ track: 'video', full: true }
	]
});
assert.equal(changingRefusals.result, true);
const snapshots = changingRefusals.requests.filter(([url]) => url === 'https://example.test/sessions');
assert.deepEqual(
	snapshots.map(([, , { headers }]) => [headers.Authorization, headers['User-Agent']]),
	['web', 'androidtv', 'web', 'web'].map((owner) => [typedBearer(owner), typedUserAgent(owner, 'firefox')])
);
const accountClosures = changingRefusals.requests.filter(([url, method]) => method === 'DELETE' && url.endsWith('/old/old-token'));
assert.equal(accountClosures.length, 1);
assert.equal(accountClosures[0][2].headers.Authorization, typedBearer('web'));
assert.equal(accountClosures[0][2].headers['User-Agent'], typedUserAgent('web', 'firefox'));

for (const [options, owner] of [
	[{ novids: true, vstream: 'web', astream: 'android' }, 'android'],
	[{ vstream: 'web', astream: 'android', cstream: 'androidtv' }, 'androidtv']
]) {
	const run = await preview(0, false, false, 1, { ...options, testTypedRoutes: true, testSpareCapacity: true, tsd: true });
	assert.equal(run.result, true);
	const lists = run.requests.filter(([url]) => url === 'https://example.test/sessions');
	assert.equal(lists.length, 1);
	assert.equal(lists[0][2].headers.Authorization, typedBearer(owner));
	assert.equal(lists[0][2].headers['User-Agent'], typedUserAgent(owner));
}

function assertFairPlayAfterSelection(run, role, playlistUrl) {
	assert.deepEqual(skippedTransfers(run.logs), [], 'FairPlay stops before the first transfer');
	const lines = run.logs.map((entry) => entry.join(' '));
	const choice = lines.findIndex((line) => /Selected quality:|<-- (?:Re-)?Selected/i.test(line));
	const url = run.logs.findIndex(([label, value]) => label === 'Playlist URL:' && value === playlistUrl);
	const stop = lines.findIndex((line) => line.includes(`HLS ${role} playlist. AniDL does not support FairPlay DRM.`));
	assert(choice >= 0 && choice < url && url < stop, lines.join('\n'));
}

function assertSimulationStopsBeforeOutput(simulation) {
	assert.equal(simulation.keyInputs.length, 0);
	assert.equal(simulation.downloaderInputs.length, 0);
	assert.equal(simulation.subtitleWrites.size, 0);
	assert.equal(simulation.muxInputs.length, 0);
	assert(!simulation.effects.includes('mux') && !simulation.effects.includes('archive'));
	assert.equal(simulation.timeline.filter(({ kind }) => kind === 'license').length, 0);
	assert(
		!simulation.requests.some(
			([target]) =>
				target.startsWith('https://subtitle.example.test/') ||
				target.startsWith('https://fonts.example.test/') ||
				target.includes('/keys/') ||
				/license/i.test(target) ||
				/\.(?:ts|m4s)(?:\?|$)/.test(target)
		)
	);
}

function assertMixedMuxHandoff(run, dashPlaybackToken, subtitleUserAgent) {
	assert(
		!run.logs.some(([message]) => /Skipping (?:video|audio) download|Subtitles downloading skipped/i.test(message)),
		'internal mixed-format passes never announce a user skip'
	);
	assert.equal(run.muxInputs.length, 1);
	const tracks = Array.from(run.muxInputs[0].data);
	assert.equal(tracks.length, 3);
	const video = tracks.find((item) => item.type === 'Video');
	const audio = tracks.find((item) => item.type === 'Audio');
	const subtitle = tracks.find((item) => item.type === 'Subtitle');
	assert.equal(video?.layout, 'split');
	assert.equal(audio?.lang.code, 'eng');
	assert.equal(subtitle?.signs, true);
	assert.equal(subtitle?.language.cr_locale, 'en');
	assert.equal(run.subtitleWrites.size, 1);
	assert.equal(run.subtitleWrites.get(subtitle.path), subtitleBody);
	const subtitleRequests = run.requests.filter(([target]) => target.startsWith('https://subtitle.example.test/'));
	assert.deepEqual(
		subtitleRequests.map(([target]) => target),
		[audioSubtitleUrl]
	);
	const [, method, options] = subtitleRequests[0];
	assert.equal(method ?? 'GET', 'GET');
	assert.deepEqual(Object.keys(options.headers), ['User-Agent']);
	assert.equal(options.headers['User-Agent'], subtitleUserAgent);
	const subtitleIndex = run.timeline.findIndex(({ target }) => target === audioSubtitleUrl);
	const muxIndex = run.timeline.findIndex(({ kind }) => kind === 'mux');
	const archiveIndex = run.timeline.findIndex(({ kind }) => kind === 'archive');
	const transferIndices = run.timeline.flatMap(({ kind }, i) => (kind === 'transfer' ? [i] : []));
	assert.equal(transferIndices.length, 2);
	assert.match(run.timeline[transferIndices[0]].output, /\.video\./);
	assert.match(run.timeline[transferIndices[1]].output, /\.audio\./);
	assert.deepEqual(
		tracks.map(({ type }) => type),
		['Video', 'Audio', 'Subtitle']
	);
	const license = run.timeline.filter(({ kind }) => kind === 'license');
	assert.equal(license.length, 1, 'only the encrypted DASH track needs a license');
	assert.equal(license[0].headers['x-cr-content-id'], 'ID0');
	assert.equal(license[0].headers['x-cr-video-token'], dashPlaybackToken);
	assert.equal(license[0].headers.Authorization, 'Bearer synthetic-tv-access-token');
	assert.equal(license[0].headers['User-Agent'], 'SyntheticAndroidTV/1', 'license request uses the DASH track owner User-Agent');
	const licensedTrack = dashPlaybackToken === 'audio-token' ? 1 : 0;
	assert(run.timeline.indexOf(license[0]) < transferIndices[licensedTrack]);
	assert(transferIndices[1] < subtitleIndex && subtitleIndex < muxIndex && muxIndex < archiveIndex);
}

const savedWebProfile = savedWebSession;
try {
	savedWebSession = { ...savedWebProfile, web_auth_profile: legacySafariProfile };
	assert.equal(Crunchy.prototype.subtitleUserAgent(), legacySafariProfile.userAgent);
	savedWebSession = { ...savedWebProfile, web_auth_profile: { ...firefoxProfile, userAgent: 'invalid synthetic user agent' } };
	assert.equal(Crunchy.prototype.subtitleUserAgent(), webProfiles.webAuthProfile('firefox').userAgent);
	savedWebSession = { ...savedWebProfile, web_auth_profile: undefined };
	assert.equal(Crunchy.prototype.subtitleUserAgent(), webProfiles.webAuthProfile('firefox').userAgent);
} finally {
	savedWebSession = savedWebProfile;
}

const unknownFirefoxFormat = await preview(0, false, false, 1, {
	browser: 'firefox',
	cstream: 'web',
	videoManifestFormat: 'unknown',
	audioManifestFormat: 'unknown',
	tsd: false
});
assert.equal(unknownFirefoxFormat.result, false);
assert(unknownFirefoxFormat.logs.some((entry) => /(?:Video|Video \+ audio) route web\/firefox expected DASH but received an unrecognized manifest\./.test(entry.join(' '))));
assert.equal(unknownFirefoxFormat.requests.filter(([target, method]) => method === 'DELETE' && !target.endsWith('/old/old-token')).length, 1);
assert(!unknownFirefoxFormat.requests.some(([target]) => /license|widevine|\.m4s|chunk\.m3u8|\/download/.test(target)));

const fractionalHls = await preview(0.5, false, false, 1, { testHls: true, testDashAudio: true, browser: 'firefox', vstream: 'web', astream: 'androidtv', tsd: false });
assert.equal(fractionalHls.error, undefined, 'a fractional HLS quality keeps the existing unavailable-quality path without a display exception');
assert(!fractionalHls.logs.some((entry) => entry.join(' ').includes('<-- Selected')));

const normal = await preview(0, false, false, 1, { testNormal: true, dryRun: false, tsd: false, partsize: 4 });
assert.match(String(normal.error), /intentional downloader stop/);
assert.equal(normal.decrypterCalls.length, 0, 'failed segment transfer never invokes decryption');
assert(normal.logs.some((entry) => entry.join(' ').includes('<-- Selected')));
assert.deepEqual(normal.keyInputs, ['legacy1-4', 'original-audio']);
assert.equal(normal.downloaderInputs.length, 1);
const expectedLegacy = dubFamily('legacy1', 3000000, 'one.example.test', normal.optionalUrls[0])['one.example.test'].video[4];
assert.deepEqual(JSON.parse(JSON.stringify(normal.downloaderInputs[0].m3u8json.segments)), JSON.parse(JSON.stringify(expectedLegacy.segments)));
assert.equal(normal.downloaderInputs[0].m3u8json.segments[0].map.uri, expectedLegacy.segments[0].map.uri);
assert(!normal.effects.includes('mux') && !normal.effects.includes('archive'));
assert.deepEqual(skippedTransfers(normal.logs), []);

output.log('Crunchy manifest and preview contracts passed');
