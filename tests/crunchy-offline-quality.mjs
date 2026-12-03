import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import output from 'node:console';
import { setTimeout, clearTimeout } from 'node:timers';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import ts from 'typescript';

const { AbortController, Response } = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const log = { info() {}, warn() {}, debug() {} };
function compile(file, deps = {}) {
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
			AbortController,
			Buffer,
			setTimeout,
			clearTimeout,
			console: output
		},
		{ filename: file }
	);
	return module.exports;
}
const rateLimits = compile('modules/module.http-rate-limit.ts', {});
const langs = compile('modules/module.langsData.ts');
const catalog = compile('modules/module.crunchy-video-catalog.ts');
const transform = compile('modules/module.transform-mpd.ts', {
	'./module.langsData': langs,
	'./log': { console: log },
	'./module.fetch': { Req: class {} }
});
const manifests = compile('modules/module.crunchy-manifests.ts', {
	'./module.transform-mpd': transform,
	'./log': { console: log },
	'./module.crunchy-video-catalog': catalog
});
const scheduler = compile('modules/module.crunchy-discovery-scheduler.ts', { './module.crunchy-video-catalog': catalog });
const recovery = compile('modules/module.crunchy-playback-recovery.ts');
const { discoverVideoCandidates } = compile('modules/module.crunchy-video-selection.ts', {
	'./log': { console: log },
	'./module.crunchy-video-catalog': catalog,
	'./module.crunchy-discovery-scheduler': scheduler,
	'./module.crunchy-playback-recovery': recovery,
	'./module.crunchy-manifests': manifests
});
const audioMpd = (language) =>
	`<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"><BaseURL>https://cdn.example.test/</BaseURL><Period><AdaptationSet mimeType="audio/mp4" lang="${language}"><Representation id="audio" bandwidth="192000"><SegmentTemplate timescale="1" duration="2" initialization="init.mp4" media="seg-$Number$.m4s"/></Representation></AdaptationSet></Period></MPD>`;
for (const [tag, expectedLocale, expectedCode] of [
	['en-US', 'en-US', 'eng'],
	['en-us', 'en-US', 'eng'],
	['ja-JP', 'ja-JP', 'jpn'],
	['es-419', 'es-419', 'spa-419'],
	['eng', 'en-US', 'eng'],
	['unknown', 'und', 'und']
]) {
	const tracks = await transform.parse(audioMpd(tag), undefined, undefined, { selection: { kind: 'audio', language: tag } });
	const audio = tracks['cdn.example.test'].audio[0];
	assert.equal(audio.language.cr_locale, expectedLocale, tag);
	assert.equal(audio.language.code, expectedCode, tag);
}
const sources = [
	{ guid: 'EN', locale: 'en-US', languageCode: 'eng' },
	{ guid: 'JA', locale: 'ja-JP', languageCode: 'jpn' }
];
const videoMpd = (id, bandwidth, duration) =>
	`<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${duration}S"><BaseURL>https://cdn.example.test/${id}/</BaseURL><Period><AdaptationSet mimeType="video/mp4" frameRate="24"><Representation id="${id}" bandwidth="${bandwidth}" width="1920" height="1080"><SegmentTemplate timescale="1" duration="2" initialization="init.mp4" media="seg-$Number$.m4s"/></Representation></AdaptationSet></Period></MPD>`;
async function discover(selectedSources, requested, mismatch = false) {
	const opened = [],
		closed = [];
	const result = await discoverVideoCandidates({
		sources: selectedSources,
		requested,
		ordinal: 1,
		ignoreTiming: false,
		debug: false,
		headers: {},
		fixedPauseMs: 0,
		clock: { now: () => 0, wallNow: () => 0, random: () => 0, sleep: async () => {} },
		async acquire(source) {
			opened.push(source.guid);
			return { token: `synthetic-${source.guid}`, url: `https://www.example.test/static/${source.guid}/clean/dash/manifest.mpd?signature=synthetic` };
		},
		async close(source, token) {
			closed.push([source.guid, token]);
			return true;
		},
		req: {
			async getData(target) {
				const japanese = target.includes('/JA/');
				const legacy0 = target.includes('/0/clean/');
				const legacy1 = target.includes('/1/clean/');
				if (!japanese && (legacy0 || legacy1)) return { ok: false, res: new Response(null, { status: 404 }) };
				const family = legacy0 ? 'legacy0' : legacy1 ? 'legacy1' : 'current';
				const bandwidth = japanese ? (legacy0 ? 10796942 : legacy1 ? 7719008 : 7224096) : 7353872;
				return { ok: true, res: new Response(videoMpd(`${japanese ? 'JA' : 'EN'}-${family}`, bandwidth, japanese && mismatch ? 6 : 4)) };
			}
		}
	});
	return { result, opened, closed };
}
const english = await discover([sources[0]], ['EN']);
assert.equal(english.result.status, 'ok');
assert.deepEqual(english.opened, ['EN']);
assert.equal(english.result.entries.length, 1, 'missing optional legacy manifests retain Current');
const both = await discover(sources, ['EN', 'JA']);
assert.equal(both.result.status, 'ok');
assert.deepEqual(both.opened, ['EN', 'JA']);
assert.deepEqual(both.closed, [
	['EN', 'synthetic-EN'],
	['JA', 'synthetic-JA']
]);
assert.equal(both.result.entries.length, 4);
assert.equal(both.result.entries.at(-1).family, 'Legacy 0', '-q 0 ranks the highest compatible advertised bandwidth');
assert.equal(both.result.entries.at(-1).source.guid, 'JA');
assert(!JSON.stringify(both.result).includes('signature=synthetic'));
const mismatch = await discover(sources, ['EN'], true);
assert.equal(mismatch.result.status, 'ok');
assert.deepEqual(
	Array.from(mismatch.result.entries, (entry) => entry.source.guid),
	['EN'],
	'incompatible other-dub video is excluded'
);

const resolutions = [360, 480, 720, 1080];
const openedResolutions = [];
const closedResolutions = [];
const multiInput = {
	sources: [sources[0]],
	requested: ['EN'],
	resolutions,
	ordinal: 1,
	ignoreTiming: false,
	debug: false,
	headers: {},
	fixedPauseMs: 0,
	clock: { now: () => 0, wallNow: () => 0, random: () => 0, sleep: async () => {} },
	async acquire(source, _signal, resolution) {
		openedResolutions.push(resolution);
		return { token: `synthetic-${resolution}`, url: `https://www.example.test/static/${source.guid}/${resolution}/clean/dash/manifest.mpd?signature=synthetic` };
	},
	async close(_source, token) {
		closedResolutions.push(token);
		return true;
	},
	req: {
		async getData(target) {
			if (/\/[01]\/clean\/dash\//.test(target)) return { ok: false, res: new Response(null, { status: 404 }) };
			const resolution = Number(target.match(/\/(360|480|720|1080)\/clean\//)[1]);
			const mpd = videoMpd(`video-${resolution}`, resolution * 10000, 4).replace(
				'width="1920" height="1080"',
				`width="${Math.round((resolution * 16) / 9)}" height="${resolution}"`
			);
			return { ok: true, res: new Response(mpd) };
		}
	}
};
const multi = await discoverVideoCandidates(multiInput);
assert.equal(multi.status, 'ok');
assert.deepEqual(openedResolutions, resolutions);
assert.deepEqual(
	closedResolutions,
	resolutions.map((resolution) => `synthetic-${resolution}`)
);
assert.deepEqual(
	Array.from(multi.entries, (entry) => entry.offlineResolution),
	resolutions,
	'each quality retains its acquisition resolution'
);
assert.equal(multi.references.length, 1, 'one timing reference is retained for the requested dub');
assert.equal(multi.entries.at(-1).offlineResolution, 1080, '-q 0 can choose the highest available quality');
openedResolutions.length = 0;
closedResolutions.length = 0;
const missingResolution = await discoverVideoCandidates({
	...multiInput,
	req: {
		async getData(target) {
			if (target.includes('/480/clean/')) return { ok: false, res: new Response(null, { status: 404 }) };
			return multiInput.req.getData(target);
		}
	}
});
assert.equal(missingResolution.status, 'ok');
assert.deepEqual(
	Array.from(missingResolution.entries, (entry) => entry.offlineResolution),
	[360, 720, 1080]
);
assert.deepEqual(openedResolutions, resolutions);
assert.deepEqual(
	closedResolutions,
	resolutions.map((resolution) => `synthetic-${resolution}`)
);
openedResolutions.length = 0;
const failedCleanup = await discoverVideoCandidates({
	...multiInput,
	async close() {
		return false;
	}
});
assert.equal(failedCleanup.status, 'unsafe');
assert.deepEqual(openedResolutions, [360], 'failed cleanup stops further resolution requests');
output.log('Crunchyroll offline quality contracts passed');
