import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import output from 'node:console';
import process from 'node:process';
import vm from 'node:vm';
import { fileURLToPath, URL } from 'node:url';
import ts from 'typescript';
import { require as requireTs } from 'tsx/cjs/api';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-dry-run-'));
process.env.ANIDL_HOME = tmp; // Real merger and manifest imports initialize the logger.
const logs = [];
const requestPreview = new AsyncLocalStorage();
const fakeConsole = Object.fromEntries(['info', 'warn', 'error', 'debug'].map((method) => [method, (...args) => logs.push([method, args.map(String).join(' ')])]));
const jsonResponse = (value) => ({ ok: true, res: { ok: true, json: async () => value, text: async () => JSON.stringify(value) } });
const textResponse = (value) => ({ ok: true, res: { text: async () => value, json: async () => JSON.parse(value) } });
const v5Unavailable = () => ({ ok: false, res: { status: 405 } });
const languages = [
	{ code: 'fra', name: 'French', locale: 'fr', new_hd_locale: 'fr-FR' },
	{ code: 'deu', name: 'German', locale: 'de', new_hd_locale: 'de-DE' },
	{ code: 'pol', name: 'Polish', locale: 'pl', new_hd_locale: 'pl-PL' }
];
const effects = { bin: 0, cdm: 0, download: 0, mux: 0, archive: 0, path: 0, files: 0 };
const sideEffect =
	(name) =>
	(...args) => {
		effects[name]++;
		throw new Error(`unexpected ${name} side effect: ${args.map(String).join(' ')}`);
	};

// Only reuse the compiled program. Every provider instance still gets its own
// VM, module exports, dependency overrides and mutable state.
const scripts = new Map();
function compile(file, requireFn, extra = {}) {
	if (!scripts.has(file)) {
		const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
		}).outputText;
		scripts.set(file, new vm.Script(code, { filename: file }));
	}
	const exports = {};
	const module = { exports };
	scripts.get(file).runInNewContext({
		exports,
		module,
		require: requireFn,
		process,
		console: output,
		Buffer,
		URL,
		crypto: webcrypto,
		AbortSignal: globalThis.AbortSignal,
		setTimeout,
		clearTimeout,
		...extra
	});
	return module.exports;
}

// HIDIVE consumes the shared HLS helpers. Exercise their real implementation
// with the catalogue constants intact and catch any attempt to rank its video.
const crunchyVideoCalls = [];
const catalog = requireTs(path.join(root, 'modules/module.crunchy-video-catalog.ts'), import.meta.url);
const guardedCatalog = Object.fromEntries(
	Object.entries(catalog).map(([name, value]) => [
		name,
		typeof value !== 'function'
			? value
			: () => {
					crunchyVideoCalls.push(name);
					assert.fail('Unexpected Crunchyroll video operation in HIDIVE: ' + name);
				}
	])
);
const sharedManifests = compile(path.join(root, 'modules/module.crunchy-manifests.ts'), (id) => {
	if (id === './module.crunchy-video-catalog') return guardedCatalog;
	if (id === './log') return { console: fakeConsole };
	if (id === './module.transform-mpd') return requireTs(path.join(root, 'modules/module.transform-mpd.ts'), import.meta.url);
	if (id === '@xmldom/xmldom' || id === 'm3u8-parser') return requireTs(id, import.meta.url);
	throw new Error('Unexpected shared manifest import ' + id);
});

const accountDisplay = compile(path.join(root, 'modules/module.account-display.ts'));
const forkDisplay = compile(path.join(root, 'modules/module.fork-display.ts'), () => {
	throw new Error('Unexpected fork display helper dependency');
});
const downloadLog = compile(path.join(root, 'modules/module.download-log.ts'), (id) => {
	if (id === './log') return { console: fakeConsole };
	throw new Error(`Unexpected download log import ${id}`);
});

// Dry runs may render a name in memory. Keep all output path, file and transfer traps active.
const filenames = compile(path.join(root, 'modules/module.filename.ts'), (id) => {
	if (id === './log') return { console: fakeConsole };
	if (id === 'path') return path;
	if (id === './module.helper') return requireTs(path.join(root, 'modules/module.helper.ts'), import.meta.url);
	throw new Error(`Unexpected filename dependency ${id}`);
});

function fakeFs() {
	return {
		existsSync: () => false,
		mkdirSync: sideEffect('files'),
		writeFileSync: sideEffect('files'),
		copyFileSync: sideEffect('files'),
		unlinkSync: sideEffect('files'),
		renameSync: sideEffect('files')
	};
}

function loadHidive(mpd = hidiveManifest, canDecrypt = false, cliArgv = {}, archive = sideEffect('archive'), overrides = {}) {
	const stubs = {
		'node:timers/promises': { setTimeout: () => assert.fail('Unexpected HIDIVE recovery delay in the dry-run fixture') },
		'@xmldom/xmldom': requireTs('@xmldom/xmldom', import.meta.url),
		'm3u8-parser': requireTs('m3u8-parser', import.meta.url),
		'mpd-parser': requireTs('mpd-parser', import.meta.url),
		'./modules/module.crunchy-manifests': sharedManifests,
		'./modules/module.hidive-offline': requireTs(path.join(root, 'modules/module.hidive-offline.ts'), import.meta.url),
		'./package.json': { version: 'test' },
		'./modules/module.account-display': accountDisplay,
		'./modules/module.fork-display': forkDisplay,
		'./modules/module.download-log': downloadLog,
		'./modules/log': { console: fakeConsole },
		'./modules/hls-download': {
			default: class {
				download = sideEffect('download');
			},
			__esModule: true
		},
		'./modules/module.fontsData': { assFonts: () => [] },
		'./modules/module.langsData': {
			languages,
			dubLanguageCodes: ['fra', 'deu', 'pol'],
			compactLanguageTags: requireTs(path.join(root, 'modules/module.langsData.ts'), import.meta.url).compactLanguageTags,
			hidiveDubDisplayTag: requireTs(path.join(root, 'modules/module.langsData.ts'), import.meta.url).hidiveDubDisplayTag,
			fixAndFindCrLC: (a) => a,
			fixLanguageTag: (a) => a,
			findLang: () => ({ code: 'und', name: 'Undetermined' })
		},
		'./modules/module.cfg-loader': {
			cfgDir: path.join(tmp, 'config'),
			loadCfg: () => ({ cli: {}, bin: {}, dir: { content: tmp } }),
			loadNewHDToken: () => ({ authorisationToken: 'auth', refreshToken: 'refresh', account_info: { email: 'fixture@example.invalid' } }),
			loadNewHDSessions: () => ({ sessions: {} }),
			loadBinCfg: async () => sideEffect('bin')()
		},
		'./modules/module.app-args': { appArgv: () => cliArgv },
		'./modules/module.merger': {
			default: class {
				constructor() {
					sideEffect('mux')();
				}
			},
			__esModule: true
		},
		'./modules/module.vtt2ass': { default: () => '', __esModule: true },
		'./modules/module.helper': { default: {}, __esModule: true },
		'./modules/module.working-indicator': {},
		'./modules/module.account-rate-limits': {},
		'./modules/module.http-rate-limit': {},
		'./modules/module.api-urls': {
			api: {
				hd_new_api: 'https://api.hidive.test',
				hd_new_apiKey: 'k',
				hd_new_version: 'v',
				hd_android_api: 'https://api.hidive.test',
				hd_android_apiKey: 'fixture-phone-key',
				hd_android_version: 'fixture-phone-version',
				hd_android_userAgent: 'fixture-phone',
				hd_android_offlineBoard: 'fixture-phone-board',
				hd_androidtv_api: 'https://api.hidive.test',
				hd_androidtv_apiKey: 'fixture-tv-key',
				hd_androidtv_version: 'fixture-tv-version',
				hd_androidtv_userAgent: 'fixture-tv'
			}
		},
		'./modules/module.fetch': { Req: class {}, requestPreview },
		'./modules/module.filename': {
			...filenames,
			__esModule: true,
			episodeFileName: (...args) => (args.at(-1).dryRun ? filenames.episodeFileName(...args) : sideEffect('path')())
		},
		'./modules/module.downloadArchive': { downloaded: archive },
		'./modules/module.parseSelect': { default: () => [], __esModule: true },
		'./modules/module.transform-mpd': { parse: async () => mpd },
		'./modules/cdm': { canDecrypt, getKeysWVD: sideEffect('cdm'), getKeysPRD: sideEffect('cdm') },
		path,
		fs: fakeFs(),
		...overrides
	};
	const Constructor = compile(path.join(root, 'hidive.ts'), (id) => {
		if (Object.hasOwn(stubs, id)) return stubs[id];
		if (id === 'path' || id === 'fs') return stubs[id];
		throw new Error(`unexpected HIDIVE import ${id}`);
	}).default;
	return new Constructor();
}

function hidiveOptions(overrides = {}) {
	return {
		dryRun: true,
		bypasssync: true, // Crunchyroll-only settings must not affect this provider.
		q: 0,
		x: 1,
		dubLang: ['fra', 'deu'],
		noaudio: false,
		novids: false,
		originalFontSize: false,
		fontSize: 24,
		fileName: '{title}',
		numbers: 1,
		override: [],
		...overrides
	};
}

function selectedHidiveEpisode() {
	return {
		id: 55,
		titleId: 55,
		title: 'Episode title',
		nameLong: 'Episode title',
		seasonTitle: 'Season',
		seriesTitle: 'Series',
		episodeInformation: { episodeNumber: 1, seasonNumber: 1 },
		offlinePlaybackLanguages: ['fra', 'deu'],
		jwtToken: 'jwt'
	};
}

const hidiveManifest = {
	cdn: {
		video: [
			{
				bandwidth: 900000,
				quality: { width: 640, height: 360 },
				segments: [{ uri: 'https://video.example/360/first.m4s?media=360', map: { uri: 'https://video.example/360/init.mp4?token=full-video-360' } }]
			},
			{
				bandwidth: 3200000,
				quality: { width: 1280, height: 720 },
				segments: [{ uri: 'https://video.example/720/first.m4s?media=720', map: { uri: 'https://video.example/720/init.mp4?token=full-video-720' } }]
			}
		],
		audio: [
			{
				bandwidth: 192000,
				language: { code: 'fra', name: 'French' },
				segments: [{ uri: 'https://audio.example/fra/first.m4s?media=fra', map: { uri: 'https://audio.example/fra/init.mp4?token=full-audio-fra' } }]
			},
			{
				bandwidth: 128000,
				language: { code: 'deu', name: 'German' },
				segments: [{ uri: 'https://audio.example/deu/first.m4s?media=deu', map: { uri: 'https://audio.example/deu/init.mp4?token=full-audio-deu' } }]
			}
		]
	}
};

const adnManifests = {
	selected: { segments: [{ uri: 'part.ts' }] },
	masterEmpty: { playlists: [] },
	masterFra: {
		playlists: [
			{ uri: 'https://cdn.example/fra/360.m3u8?cdn=fra', attributes: { RESOLUTION: { width: 640, height: 360 }, BANDWIDTH: 850000, CODECS: 'avc1.640028,mp4a.40.2' } },
			{ uri: 'https://cdn.example/fra/720.m3u8?cdn=fra', attributes: { RESOLUTION: { width: 1280, height: 720 }, BANDWIDTH: 2750000, CODECS: 'avc1.640028,mp4a.40.2' } }
		]
	},
	masterDeu: {
		playlists: [
			{ uri: 'https://cdn.example/deu/360.m3u8?cdn=deu', attributes: { RESOLUTION: { width: 640, height: 360 }, BANDWIDTH: 900000, CODECS: 'avc1.640028,mp4a.40.2' } },
			{ uri: 'https://cdn.example/deu/720.m3u8?cdn=deu', attributes: { RESOLUTION: { width: 1280, height: 720 }, BANDWIDTH: 2800000, CODECS: 'avc1.640028,mp4a.40.2' } }
		]
	}
};

function loadAdn(allowOutputPath = false, archive = sideEffect('archive'), overrides = {}) {
	const stubs = {
		'./package.json': { version: 'test' },
		'./modules/module.account-display': accountDisplay,
		'./modules/module.fork-display': forkDisplay,
		'./modules/log': { console: fakeConsole },
		'./modules/hls-download': {
			default: class {
				download = sideEffect('download');
			},
			__esModule: true
		},
		'./modules/module.fontsData': { assFonts: () => [] },
		'./modules/module.langsData': { languages, dubLanguageCodes: ['fra', 'deu', 'pol'], subsFile: () => 'sub.ass' },
		'./modules/module.cfg-loader': {
			cfgDir: path.join(tmp, 'config'),
			loadCfg: () => ({ cli: {}, bin: {}, dir: { content: tmp } }),
			loadADNToken: () => ({ accessToken: 'saved-access' }),
			loadBinCfg: async () => sideEffect('bin')()
		},
		'./modules/module.app-args': { appArgv: () => ({}) },
		'./modules/module.fetch': { Req: class {} },
		'./modules/module.merger': {
			default: class {
				constructor() {
					sideEffect('mux')();
				}
			},
			__esModule: true
		},
		'./modules/module.parseSelect': { default: () => [], __esModule: true },
		'./modules/module.filename': {
			episodeFileName: (...args) => {
				if (!args.at(-1).dryRun) {
					effects.path++;
					if (!allowOutputPath) throw new Error('unexpected output path construction');
				}
				return filenames.episodeFileName(...args);
			},
			__esModule: true
		},
		'./modules/module.downloadArchive': { downloaded: archive },
		'./modules/module.helper': { default: {}, __esModule: true },
		'm3u8-parser': {
			Parser: class {
				push(body) {
					this.body = body;
				}
				end() {
					this.manifest = adnManifests[this.body];
				}
			}
		},
		crypto: { constants: { RSA_PKCS1_PADDING: 1 }, publicEncrypt: () => Buffer.from('test') },
		path,
		fs: fakeFs(),
		...overrides
	};
	const Constructor = compile(path.join(root, 'adn.ts'), (id) => {
		if (Object.hasOwn(stubs, id)) return stubs[id];
		if (id === 'path' || id === 'fs') return stubs[id];
		throw new Error(`unexpected ADN import ${id}`);
	}).default;
	const service = new Constructor();
	service.refreshToken = async () => ({ isOk: true });
	service.sleep = async () => {};
	return service;
}

function adnOptions(overrides = {}) {
	return {
		dryRun: true,
		bypasssync: true, // Crunchyroll-only settings must not affect this provider.
		dubLang: ['fra', 'deu'],
		q: 0,
		x: 1,
		novids: false,
		chapters: true,
		dlsubs: ['all'],
		skipsubs: false,
		fileName: '{title}',
		numbers: 1,
		override: [],
		partsize: 1,
		waittime: 0,
		...overrides
	};
}

function adnVideo() {
	return {
		id: 91,
		shortNumber: 'S1E1',
		title: 'Episode title',
		name: 'Episode title',
		season: '1',
		image: 'https://image.example/episode.jpg',
		show: { title: 'Series', shortTitle: 'Series', countryOfOrigin: 'France' }
	};
}

function adnRequests({ failMaster = false, failSelected = false, emptyMaster = false, emptyStreaming = false } = {}) {
	const calls = [];
	const responses = {
		'https://gw.api.animationdigitalnetwork.com/player/video/91/configuration': jsonResponse({
			player: { options: { user: { hasAccess: true, refreshTokenUrl: 'https://api.example/refresh', refreshToken: 'rt' }, video: { url: 'https://api.example/links' } } }
		}),
		'https://api.example/refresh': jsonResponse({ token: 't', accessToken: 'a', refreshToken: 'r' }),
		'https://api.example/links?freeWithAds=true&adaptive=true&withMetadata=true&source=Web': jsonResponse({
			links: { streaming: emptyStreaming ? {} : { vf: { auto: 'https://api.example/auto/fra' }, vde: { auto: 'https://api.example/auto/deu' } }, subtitles: {} },
			video: {}
		}),
		'https://api.example/auto/fra': jsonResponse({ location: 'https://cdn.example/master/fra' }),
		'https://api.example/auto/deu': jsonResponse({ location: 'https://cdn.example/master/deu' }),
		'https://cdn.example/master/fra': failMaster ? { ok: false } : textResponse(emptyMaster ? 'masterEmpty' : 'masterFra'),
		'https://cdn.example/master/deu': textResponse('masterDeu')
	};
	return {
		calls,
		getData: async (url, options) => {
			calls.push({ url, options });
			if (failSelected && url.includes('/720.m3u8')) return { ok: false };
			return responses[url] ?? { ok: false };
		}
	};
}

try {
	let passed = 0;
	async function test(name, run) {
		logs.length = 0;
		for (const key of Object.keys(effects)) effects[key] = 0;
		await run();
		passed++;
		output.log(`ok ${passed} - ${name}`);
	}

	const hd = loadHidive();
	const playback = {
		dash: [
			{
				url: 'https://playback.example/manifest/master.mpd?full=1',
				drm: { jwtToken: 'jwt' },
				subtitles: [
					{ format: 'vtt', language: 'fr-FR', url: 'https://subs.example/fra.vtt?sub=1' },
					{ format: 'vtt', language: 'de-DE', url: 'https://subs.example/deu.vtt' },
					{ format: 'srt', language: 'fr-FR', url: 'https://subs.example/unused.srt' }
				]
			}
		]
	};
	const episodeData = {
		id: 55,
		title: 'Episode title',
		episodeInformation: { season: 10, seasonNumber: 1, episodeNumber: 1 },
		playerUrlCallback: 'https://playback.example/player',
		offlinePlaybackLanguages: ['fra', 'deu']
	};
	await test('HIDIVE -s, --srz and --series pass the numeric catalogue and episode selections through the CLI', async () => {
		for (const [alias, id, episodeId] of [
			['--srz', '12345', '4'],
			['--series', '67890', '7'],
			['-s', '18884', '1']
		]) {
			const useSeason = alias === '-s';
			const argv = { service: 'hidive', ...(useSeason ? { s: id } : { srz: id, series: id }), e: episodeId, dryRun: true };
			const service = loadHidive(undefined, false, argv);
			const selectedEpisode = { episodeInformation: { episodeNumber: Number(episodeId) } };
			const selections = [];
			const downloads = [];
			service[useSeason ? 'selectSeason' : 'selectSeries'] = async (...args) => {
				selections.push(args);
				return { isOk: true, showData: { id: Number(id) }, value: [selectedEpisode] };
			};
			service.downloadEpisode = async (episode, options) => {
				downloads.push({ episode, options });
				return { isOk: true };
			};
			assert.equal(await service.cli(), useSeason ? true : undefined);
			assert.deepEqual(
				selections.map((args) => args.slice(0, 4)),
				[[Number(id), episodeId, undefined, undefined]],
				alias
			);
			assert.equal(selections[0][4].primary, service);
			assert.equal(downloads.length, 1);
			assert.equal(downloads[0].episode, selectedEpisode);
			assert.equal(downloads[0].options.e, episodeId);
		}
	});
	await test('HIDIVE --checklangs follows catalogue cursors and reads only selected episode manifests', async () => {
		const calls = [];
		const selection = { checklangs: true, srz: '1011', e: '2', astream: 'api', vstream: 'web' };
		const service = loadHidive(undefined, false, selection, undefined, {
			'./modules/module.parseSelect': requireTs(path.join(root, 'modules/module.parseSelect.ts'), import.meta.url)
		});
		const item = (id, episodeNumber) => ({
			...episodeData,
			id,
			title: `E${episodeNumber} - Episode ${episodeNumber}`,
			episodeInformation: { season: 10, seasonNumber: 1, episodeNumber }
		});
		const rows = {
			'/v4/series/1011?rpp=20': { id: 1011, seasons: [{ id: 10 }], paging: { moreDataAvailable: true, lastSeen: 10 } },
			'/v4/series/1011?rpp=20&lastSeen=10': { id: 1011, seasons: [{ id: 11 }], paging: { moreDataAvailable: false } },
			'/v4/season/10?rpp=20': { id: 10, episodes: [item(55, 1)], paging: { moreDataAvailable: true, lastSeen: 55 } },
			'/v4/season/10?rpp=20&lastSeen=55': { id: 10, episodes: [item(56, 2)], paging: { moreDataAvailable: false } },
			'/v4/season/11?rpp=20': { id: 11, episodes: [item(57, 3)], paging: { moreDataAvailable: false } },
			'/v5/manifest/video/56?includePlaybackDetails=URL&displayGeoblocked=HIDE': {
				...item(56, 2),
				streams: [{ protocol: 'DASH', url: playback.dash[0].url, subtitles: playback.dash[0].subtitles }]
			}
		};
		const mpd =
			'<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2S"><Period><AdaptationSet mimeType="audio/mp4" lang="fr-FR"><Representation id="audio" bandwidth="128000"><BaseURL>audio.mp4</BaseURL><SegmentBase indexRange="20-50"><Initialization range="0-19"/></SegmentBase></Representation></AdaptationSet></Period></MPD>';
		service.apiReq = async (endpoint) => {
			calls.push(endpoint);
			assert(rows[endpoint], `unexpected catalogue or manifest route ${endpoint}`);
			return jsonResponse(rows[endpoint]);
		};
		service.req = {
			getData: async (url) => {
				calls.push(url);
				assert.equal(url, playback.dash[0].url, 'no SIDX or other asset request');
				return textResponse(mpd);
			}
		};
		assert.equal(await service.cli(), true);
		assert.deepEqual(calls, [...Object.keys(rows), playback.dash[0].url]);
		assert(logs.some(([, value]) => value === '    - Versions: fr'));
		assert(logs.some(([, value]) => value === '    - Subtitles: fr, de'));
		assert(logs.every(([, value]) => !/Quality|Playlist URL/.test(value)));
		assert(Object.values(effects).every((count) => count === 0));

		calls.length = 0;
		const originalApiReq = service.apiReq;
		service.apiReq = async (endpoint) => {
			if (!endpoint.endsWith('&lastSeen=55')) return originalApiReq(endpoint);
			calls.push(endpoint);
			return { ok: false, res: { status: 429 } };
		};
		assert.equal(await service.cli(), false);
		assert.deepEqual(calls, Object.keys(rows).slice(0, 4), 'a catalogue rate limit stops before another season or manifest');
	});
	await test('HIDIVE offline --checklangs batches a movie and episode using the phone catalogue', async () => {
		const calls = [];
		const registry = requireTs(path.join(root, 'modules/module.langsData.ts'), import.meta.url);
		const selection = { checklangs: true, offlineLic: true, e: '55,540,55', astream: 'web', vstream: 'web' };
		const service = loadHidive(undefined, false, selection, undefined, { './modules/module.langsData': registry });
		service.token = {
			auth_type: 'android',
			authorisationToken: 'synthetic-phone-access',
			refreshToken: 'synthetic-phone-refresh',
			viewing_profile_id: null,
			android_sign_in_id: 'synthetic-phone'
		};
		service.apiReq = async (endpoint) => {
			calls.push(endpoint);
			if (endpoint === '/v4/vod/55') return jsonResponse({ ...episodeData, contentDownload: { permission: 'ALLOWED' }, offlinePlaybackLanguages: ['fra'] });
			assert.equal(endpoint, '/v4/vod/540');
			return jsonResponse({ id: 540, title: 'Fixture movie', contentDownload: { permission: 'DENIED' }, offlinePlaybackLanguages: ['spa', 'spa-419'] });
		};
		assert.equal(await service.cli(), true);
		assert.deepEqual(calls, ['/v4/vod/55', '/v4/vod/540']);
		assert(logs.some(([, value]) => value === '    - Versions (catalogue): fr'));
		assert(logs.some(([, value]) => value === '    - Versions (catalogue): es-MX, spa-419'));
		assert(logs.some(([, value]) => value === '[E.540] Fixture movie'));
		assert(logs.some(([, value]) => value === '  Offline availability: DENIED'));
		assert(logs.some(([, value]) => value === '    - Subtitles (catalogue): Unreported'));
		assert(Object.values(effects).every((count) => count === 0));
	});
	hd.apiReq = async (endpoint) => (endpoint.startsWith('/v5/') ? v5Unavailable() : jsonResponse(episodeData));
	hd.req = {
		getData: async (url) => {
			if (url.endsWith('/v3/i18n/country-codes')) return jsonResponse({ callerCountryCode: 'NZ' });
			if (url === 'https://playback.example/player') return jsonResponse(playback);
			assert.equal(url, playback.dash[0].url, 'The authorized preview requests playback metadata, caller country and the MPD');
			return textResponse('<MPD/>');
		}
	};

	await test('HIDIVE selected episode previews metadata, decimal bitrates and complete selected URLs before IO', async () => {
		const result = await hd.downloadEpisode(selectedHidiveEpisode(), hidiveOptions({ dlsubs: ['all'], fontName: 'Fixture Sans', partsize: 4 }));
		assert.equal(result.isOk, true);
		assert.equal(result.dryRun, true);
		assert(logs.some(([, line]) => line === 'Available Video Qualities:\n\t[1] 640x360 (900 kb/s)\n\t[2] 1280x720 (3200 kb/s) <-- Selected'));
		assert(logs.some(([, line]) => line === 'Available Audio Qualities:\n\t[1] 128 kb/s <-- Selected\n\t[2] 192 kb/s <-- Selected'));
		const userLine = logs.findIndex(([, line]) => line === 'USER: fixture@example.invalid');
		const manifestLine = logs.findIndex(([, line]) => line.startsWith('DASH manifest URL:'));
		assert(userLine >= 0 && userLine < manifestLine);
		assert(logs.some(([, line]) => line.includes('1280x720 (3200 kb/s)')));
		assert(logs.some(([, line]) => line.includes('Video Stream URL: https://video.example/720/init.mp4?token=full-video-720')));
		assert(logs.some(([, line]) => line.includes('Audio Stream URL (French): https://audio.example/fra/init.mp4?token=full-audio-fra')));
		assert(logs.some(([, line]) => line.includes('Audio Stream URL (German): https://audio.example/deu/init.mp4?token=full-audio-deu')));
		const urls = logs
			.map(([, line]) => line)
			.filter((line) => line.includes('first media segment URL') || line.startsWith('Subtitle URL') || line.startsWith('Selected subtitle font'));
		assert.deepEqual(urls, [
			'Video first media segment URL: https://video.example/720/first.m4s?media=720',
			'Audio first media segment URL (French): https://audio.example/fra/first.m4s?media=fra',
			'Audio first media segment URL (German): https://audio.example/deu/first.m4s?media=deu',
			'Subtitle URL (fr): https://subs.example/fra.vtt?sub=1',
			'Subtitle URL (de): https://subs.example/deu.vtt',
			'Selected subtitle font: Fixture Sans'
		]);
		const transferLogs = logs
			.map(([, line]) => line)
			.filter((line) => line.startsWith('Total parts in ') || line.startsWith('Downloading subtitle (') || line === '[Dry-Run] Download Skipped');
		assert.deepEqual(transferLogs, [
			'Total parts in video stream: 1 (1*4)',
			'[Dry-Run] Download Skipped',
			'Total parts in audio stream: 1 (1*4)',
			'[Dry-Run] Download Skipped',
			'Total parts in audio stream: 1 (1*4)',
			'[Dry-Run] Download Skipped',
			'Downloading subtitle (fr)...',
			'[Dry-Run] Download Skipped',
			'Downloading subtitle (de)...',
			'[Dry-Run] Download Skipped'
		]);
		for (const line of ['Downloading subtitle (fr)...', 'Downloading subtitle (de)...']) {
			const index = logs.findIndex(([, loggedLine]) => loggedLine === line);
			assert.equal(logs[index + 1][1], '[Dry-Run] Download Skipped');
		}
		assert(logs.some(([, line]) => line === `DASH manifest URL: ${playback.dash[0].url}`));
		assert.deepEqual(effects, { bin: 0, cdm: 0, download: 0, mux: 0, archive: 0, path: 0, files: 0 });
	});

	await test('HIDIVE quality tables mark only the enabled selected tracks for explicit, capped and disabled choices', async () => {
		const service = loadHidive();
		const audioChoices = globalThis.structuredClone(hidiveManifest);
		audioChoices.cdn.audio.push({
			bandwidth: 384000,
			language: { code: 'fra', name: 'French' },
			segments: [{ uri: 'https://audio.example/fra/high.m4s', map: { uri: 'https://audio.example/fra/high-init.mp4' } }]
		});
		const tables = async (overrides) => {
			logs.length = 0;
			await service.downloadMPD(audioChoices, [], selectedHidiveEpisode(), hidiveOptions(overrides));
			return logs.map(([, line]) => line).filter((line) => line.startsWith('Available Video Qualities:') || line.startsWith('Available Audio Qualities:'));
		};

		assert.deepEqual(await tables({ q: 1, dubLang: ['fra'] }), [
			'Available Video Qualities:\n\t[1] 640x360 (900 kb/s) <-- Selected\n\t[2] 1280x720 (3200 kb/s)',
			'Available Audio Qualities:\n\t[1] 128 kb/s\n\t[2] 192 kb/s <-- Selected\n\t[3] 384 kb/s'
		]);
		assert.deepEqual(await tables({ q: 99 }), [
			'Available Video Qualities:\n\t[1] 640x360 (900 kb/s)\n\t[2] 1280x720 (3200 kb/s) <-- Selected',
			'Available Audio Qualities:\n\t[1] 128 kb/s <-- Selected\n\t[2] 192 kb/s\n\t[3] 384 kb/s <-- Selected'
		]);
		assert.deepEqual(await tables({ novids: true }), [
			'Available Video Qualities:\n\t[1] 640x360 (900 kb/s)\n\t[2] 1280x720 (3200 kb/s)',
			'Available Audio Qualities:\n\t[1] 128 kb/s <-- Selected\n\t[2] 192 kb/s\n\t[3] 384 kb/s <-- Selected'
		]);
		assert.deepEqual(await tables({ noaudio: true }), [
			'Available Video Qualities:\n\t[1] 640x360 (900 kb/s)\n\t[2] 1280x720 (3200 kb/s) <-- Selected',
			'Available Audio Qualities:\n\t[1] 128 kb/s\n\t[2] 192 kb/s\n\t[3] 384 kb/s'
		]);
		logs.length = 0;
		await service.downloadMPD(audioChoices, [], selectedHidiveEpisode(), hidiveOptions({ q: 99, novids: true }));
		assert(!logs.some(([, line]) => line.includes('requested quality of 99')));

		logs.length = 0;
		assert.equal(await service.downloadMPD(audioChoices, [], selectedHidiveEpisode(), hidiveOptions({ dubLang: ['pol'] })), undefined);
		assert(logs.some(([, line]) => line === 'Selected audio languages were not found: Polish'));
		assert(logs.some(([, line]) => line.startsWith('Available Audio Qualities:')));
		assert(!logs.some(([, line]) => line.includes(' <-- Selected')));
		assert(!logs.some(([, line]) => line.startsWith('Total parts in ')));

		logs.length = 0;
		await service.downloadMPD({ cdn: { video: [], audio: hidiveManifest.cdn.audio } }, [], selectedHidiveEpisode(), hidiveOptions({ novids: true }));
		assert(!logs.some(([, line]) => line.includes('Video: undefined')));
		assert(!logs.some(([, line]) => line.startsWith('Available Video Qualities:') && line.includes(' <-- Selected')));
		assert(logs.some(([, line]) => line === 'Available Audio Qualities:\n\t[1] 128 kb/s <-- Selected\n\t[2] 192 kb/s <-- Selected'));
	});

	await test('HIDIVE single-episode route returns preview before mux and archive', async () => {
		hd.getSeason = async () => ({ isOk: true, value: { title: 'Season', series: { title: 'Series' } } });
		const result = await hd.downloadSingleEpisode(55, hidiveOptions());
		assert(!logs.some(([, line]) => line.startsWith('USER:')), 'the same session was already reported');
		assert.equal(result.isOk, true);
		assert.equal(result.dryRun, true);
		assert(logs.some(([, line]) => line === 'Total parts in video stream: 1'));
		assert(!logs.some(([, line]) => line.includes('undefined')));
		assert.equal(effects.mux, 0);
		assert.equal(effects.archive, 0);
	});

	await test('HIDIVE reacquires a rejected playback link once and stops on a rate limit', async () => {
		for (const firstStatus of [401, 429]) {
			const waits = [];
			const playerRequests = [];
			let lookups = 0;
			const freshCallback = 'https://playback.example/fresh';
			const service = loadHidive(hidiveManifest, false, {}, undefined, {
				'node:timers/promises': { setTimeout: async (milliseconds) => waits.push(milliseconds) }
			});
			service.apiReq = async (endpoint) =>
				endpoint.startsWith('/v5/')
					? v5Unavailable()
					: jsonResponse({ ...episodeData, playerUrlCallback: lookups++ === 0 ? episodeData.playerUrlCallback : freshCallback });
			service.req = {
				getData: async (url) => {
					if (url.endsWith('/v3/i18n/country-codes')) return jsonResponse({});
					playerRequests.push(url);
					if (url === episodeData.playerUrlCallback) return { ok: false, res: { status: firstStatus } };
					return url === freshCallback ? jsonResponse(playback) : textResponse('<MPD/>');
				}
			};
			const result = await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions());
			assert.equal(result.isOk, firstStatus === 401);
			assert.deepEqual(waits, firstStatus === 401 ? [1000] : []);
			assert.equal(lookups, firstStatus === 401 ? 2 : 1);
			assert.deepEqual(playerRequests, firstStatus === 401 ? [episodeData.playerUrlCallback, freshCallback, playback.dash[0].url] : [episodeData.playerUrlCallback]);
		}
	});

	await test('HIDIVE V5 falls back before transfer and preserves the V4 ticket and subtitles', async () => {
		for (const v5Fault of ['unavailable', 'missing route', 'timeout', 'bad manifest', 'malformed MPD', 'unexpected license host', 'missing playback ticket']) {
			const requests = [];
			const service = loadHidive();
			const v5Url = 'https://playback.example/unsupported.mpd';
			service.apiReq = async (endpoint, _body, _auth, method) => {
				requests.push(`${method} ${endpoint}`);
				if (endpoint.startsWith('/v4/')) return jsonResponse(episodeData);
				if (v5Fault === 'unavailable') return v5Unavailable();
				if (v5Fault === 'missing route') return { ok: false, res: globalThis.Response.json({ error: { code: 'route_not_found' } }, { status: 404 }) };
				if (v5Fault === 'timeout') return { ok: false, error: { name: 'TimeoutError' } };
				const drm = v5Fault === 'unexpected license host' ? { jwtToken: 'unused-v5', url: 'https://invalid.example/license', keySystems: ['WIDEVINE'] } : undefined;
				return jsonResponse({ ...episodeData, streams: [{ protocol: 'DASH', url: v5Url, drm }] });
			};
			service.showAccount = async () => true;
			service.req = {
				getData: async (url) => {
					requests.push(url);
					if (url === v5Url) {
						if (v5Fault === 'malformed MPD') return textResponse('<MPD><Period><AdaptationSet><Representation id="broken"/>');
						if (v5Fault === 'missing playback ticket')
							return textResponse('<MPD><Period><AdaptationSet><ContentProtection/><Representation/></AdaptationSet></Period></MPD>');
						return { ok: false, res: { status: 404 } };
					}
					return url === episodeData.playerUrlCallback ? jsonResponse(playback) : textResponse('<MPD/>');
				}
			};
			service.downloadMPD = async (_streams, subtitles, episode, options, owner) => {
				assert.equal(episode.jwtToken, 'jwt');
				assert.equal(owner, service.accountClient);
				assert.equal(subtitles.length, 2);
				assert.equal(options.dryRun, true);
				return { dryRun: true, data: [] };
			};
			assert.equal((await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions())).isOk, true);
			assert.deepEqual(requests, [
				'POST /v5/manifest/video/55?includePlaybackDetails=URL&displayGeoblocked=HIDE',
				...(['bad manifest', 'malformed MPD', 'missing playback ticket'].includes(v5Fault) ? [v5Url] : []),
				'GET /v4/vod/55?includePlaybackDetails=URL',
				episodeData.playerUrlCallback,
				playback.dash[0].url
			]);
		}
	});

	await test('HIDIVE V5 denial, rate limits and failed renewal never trigger V4', async () => {
		for (const blocked of [401, 403, 404, 429, undefined, 'app-key', 'provider-error', 'retry-after', 'challenge', 'cancelled']) {
			const service = loadHidive();
			let calls = 0;
			service.apiReq = async (endpoint) => {
				assert.match(endpoint, /^\/v5\//);
				calls++;
				if (blocked === 'app-key') return { ok: false, res: { status: 405 }, appKeyInvalid: true };
				if (blocked === 'provider-error') return jsonResponse({ error: 'content_geo_restricted' });
				if (blocked === 'retry-after') return { ok: false, res: new globalThis.Response(null, { status: 503, headers: { 'Retry-After': '10' } }) };
				if (blocked === 'challenge') return { ok: false, res: new globalThis.Response(null, { status: 503, headers: { 'CF-Mitigated': 'challenge' } }) };
				if (blocked === 'cancelled') return { ok: false, error: { name: 'AbortError' } };
				return blocked === undefined ? { ok: false } : { ok: false, res: { status: blocked } };
			};
			assert.equal((await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions())).isOk, false);
			assert.equal(calls, 1);
		}
	});

	await test('HIDIVE ends playback when its one V4 fallback also fails', async () => {
		for (const failure of ['metadata', 'callback', 'manifest', 'parser']) {
			const stages = [];
			const service = loadHidive(hidiveManifest, false, {}, undefined, {
				'./modules/module.transform-mpd': {
					parse: async () => {
						stages.push('parser');
						throw new Error('fixture MPD parse failed');
					}
				}
			});
			service.apiReq = async (endpoint) => {
				if (endpoint.startsWith('/v5/')) {
					stages.push('V5');
					return v5Unavailable();
				}
				assert.match(endpoint, /^\/v4\/vod\//);
				stages.push('metadata');
				return failure === 'metadata' ? textResponse('invalid V4 metadata') : jsonResponse(episodeData);
			};
			service.showAccount = async () => true;
			service.req = {
				getData: async (url) => {
					if (url === episodeData.playerUrlCallback) {
						stages.push('callback');
						return failure === 'callback' ? textResponse('invalid V4 callback') : jsonResponse(playback);
					}
					assert.equal(url, playback.dash[0].url);
					stages.push('manifest');
					return failure === 'manifest' ? { ok: false, res: { status: 503 } } : textResponse('<MPD/>');
				}
			};
			service.downloadMPD = () => assert.fail('Fallback failure reached the download stage');
			assert.equal((await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions({ dryRun: false }))).isOk, false);
			const expected = ['V5', 'metadata', 'callback', 'manifest', 'parser'];
			assert.deepEqual(stages, expected.slice(0, expected.indexOf(failure) + 1));
		}
	});

	await test('HIDIVE falls back once from a parsed V5 response with an unusable catalogue', async () => {
		const stages = [];
		const url = 'https://cdn.example/v5.mpd';
		const service = loadHidive(hidiveManifest, false, {}, undefined, {
			'./modules/module.transform-mpd': {
				parse: async (_xml, _lang, _base, { manifestUrl }) => {
					stages.push(manifestUrl ? 'V5 parser' : 'V4 parser');
					return manifestUrl ? { cdn: { audio: [], video: [] } } : hidiveManifest;
				}
			}
		});
		service.apiReq = async (endpoint) => {
			stages.push(endpoint.startsWith('/v5/') ? 'V5' : 'V4');
			return endpoint.startsWith('/v5/') ? jsonResponse({ ...episodeData, streams: [{ protocol: 'DASH', url }] }) : jsonResponse(episodeData);
		};
		service.showAccount = async () => true;
		service.req = {
			getData: async (target) => (target === episodeData.playerUrlCallback ? jsonResponse(playback) : textResponse('<MPD><Period><Representation/></Period></MPD>'))
		};
		const result = await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions());
		assert.equal(result.dryRun, true);
		assert.deepEqual(stages, ['V5', 'V5 parser', 'V4', 'V4 parser']);
	});

	await test('HIDIVE honours cooldown and challenge response headers before account or callback recovery', async () => {
		for (const headers of [{ 'Retry-After': '20' }, { 'CF-Mitigated': 'challenge' }]) {
			const service = loadHidive();
			const denied = { ok: false, res: new globalThis.Response(null, { status: 401, headers }) };
			let callbacks = 0;
			service.apiReqOnce = async () => denied;
			service.recoverSession = () => assert.fail('A cooldown or challenge cannot trigger refresh');
			service.req = { getData: async () => (callbacks++, denied) };
			assert.equal(await service.getPlaybackEpisode(55), undefined);
			assert.equal(await service.getEpisodePlayback(episodeData), undefined);
			assert.equal(callbacks, 1);
		}
	});

	await test('HIDIVE keeps dub order, selects all available dubs per episode and skips audio checks with --noaudio', async () => {
		const service = loadHidive();
		const showSelection = async (tracks, opts) => {
			logs.length = 0;
			const manifest = { cdn: { ...hidiveManifest.cdn, audio: tracks } };
			const result = await service.downloadMPD(manifest, [], selectedHidiveEpisode(), hidiveOptions(opts));
			assert.equal(result?.dryRun, true);
			return logs.find(([, line]) => line.startsWith('Selected (Available) Audio Languages: '))?.[1];
		};
		const [french, german] = hidiveManifest.cdn.audio;
		const english = { ...french, language: { code: 'eng', name: 'English' } };
		const japanese = { ...french, language: { code: 'jpn', name: 'Japanese' } };
		const englishUS = { ...english, language: { ...english.language, cr_locale: 'en-US' } };
		const englishIndia = { ...english, language: { ...english.language, name: 'English (India)', cr_locale: 'en-IN' } };
		assert.equal(await showSelection([french, german], { dubLang: ['deu', 'fra', 'deu'] }), 'Selected (Available) Audio Languages: German, French');
		const all = { allDubs: true, dubLang: ['pol'] };
		assert.equal(await showSelection([german, japanese, french, english], all), 'Selected (Available) Audio Languages: English, Japanese, French, German');
		assert.equal(await showSelection([japanese], all), 'Selected (Available) Audio Languages: Japanese');
		assert.equal(await showSelection([englishUS, french, englishIndia], { dubLang: ['fra', 'eng'] }), 'Selected (Available) Audio Languages: French, English, English (India)');
		assert.deepEqual(all.dubLang, ['pol']);
		await showSelection([], { noaudio: true, dubLang: ['fra', 'pol'] });
		assert(!logs.some(([, line]) => line.startsWith('Selected audio languages were not found:') || line.startsWith('Audio first media segment URL')));
	});

	await test('HIDIVE reports every missing requested dub from the audio owner before either transfer pass', async () => {
		for (const dryRun of [true, false]) {
			logs.length = 0;
			const video = loadHidive();
			const audio = loadHidive();
			const sessions = { primary: video, primaryOwner: video.accountClient, audio, audioOwner: audio.accountClient };
			const requests = [];
			for (const [client, slot] of [
				[video, 'video'],
				[audio, 'audio']
			]) {
				client.getPlaybackEpisode = async () => ({ episode: episodeData });
				client.episodeSource = async () => (requests.push(slot), { episode: episodeData });
				client.downloadMPD = () => assert.fail('Incomplete dub selection reached a transfer pass');
			}
			video.parsePlaybackManifest = async () => ({ streams: hidiveManifest, subtitles: [] });
			audio.parsePlaybackManifest = async () => ({ streams: { cdn: { audio: [hidiveManifest.cdn.audio[0]], video: [] } }, subtitles: [] });
			const result = await video.downloadEpisode(selectedHidiveEpisode(), hidiveOptions({ dryRun, dubLang: ['deu', 'fra', 'pol', 'deu'] }), sessions);
			assert.equal(result.isOk, false);
			assert.deepEqual(requests, ['video', 'audio']);
			assert.deepEqual(
				logs.filter(([, line]) => line.startsWith('Selected audio languages were not found:')),
				[['error', 'Selected audio languages were not found: German, Polish']]
			);
		}
	});

	await test('HIDIVE offline uses the Android phone owner, previews without acquisition, and finalizes only a completed transfer', async () => {
		for (const scenario of ['preview', 'complete', 'license failure', 'compatible dubs', 'incompatible dubs', 'missing dubs']) {
			logs.length = 0;
			const events = [];
			const acquisitionIds = new Map();
			const account = {
				auth_type: 'android',
				android_sign_in_id: 'fixture-sign-in',
				viewing_profile_id: null,
				authorisationToken: 'fixture-account-token',
				refreshToken: 'fixture-refresh'
			};
			const fixture = globalThis.structuredClone(hidiveManifest);
			const video = fixture.cdn.video[1];
			const kid = '11111111-1111-1111-1111-111111111111';
			fixture.cdn.video = [video];
			video.pssh_wvd = 'fixture-init';
			fixture.cdn.audio.forEach((track) => {
				track.pssh_wvd = video.pssh_wvd;
			});
			const firstVideo = 'https://dve-streams.akamaized.net/fixture/first.m4s';
			video.segments[0] = { uri: firstVideo, map: { uri: firstVideo } };
			const episode = { ...selectedHidiveEpisode(), contentDownload: { permission: 'ALLOWED' }, episodeInformation: { episodeNumber: 1, seasonNumber: 1, season: 17 } };
			const service = loadHidive(fixture, true, {}, async () => events.push('archive'), {
				'./modules/module.cfg-loader': {
					cfgDir: path.join(tmp, 'config'),
					loadCfg: () => ({ cli: {}, bin: { ffmpeg: 'fixture', mp4decrypt: 'fixture' }, dir: { content: tmp } }),
					loadNewHDToken: (slot) => {
						assert(slot == null || slot === 'android');
						return account;
					}
				},
				'./modules/module.account-rate-limits': { remainingRateWait: () => 0, readRateLimit: () => undefined },
				'./modules/module.transform-mpd': {
					parse: async (_body, _lang, _base, opts) => {
						if (scenario !== 'incompatible dubs' || !opts.manifestUrl.endsWith('/deu/fixture.mpd')) return fixture;
						const other = globalThis.structuredClone(fixture);
						other.cdn.video[0].segments[0] = { uri: `${firstVideo}.different`, map: { uri: `${firstVideo}.different` } };
						return other;
					}
				},
				'./modules/cdm': {
					canDecrypt: true,
					cdm: 'widevine',
					getKeysWVD: () => assert.fail('Offline reached the streaming license handler'),
					getOfflineKeysWVD: async (init, url, headers) => {
						assert.equal(init, 'fixture-init');
						assert.equal(url, 'https://shield-drm.onvesper.com/api/v2/license');
						const dub = headers.Authorization === 'Bearer fixture-offline-fra-ticket' ? 'fra' : 'deu';
						assert.equal(headers.Authorization, `Bearer fixture-offline-${dub}-ticket`);
						assert.deepEqual(JSON.parse(Buffer.from(headers['X-Drm-Info'], 'base64').toString()), { system: 'com.widevine.alpha', key_ids: [kid] });
						events.push('offline license ' + dub);
						return scenario === 'license failure' ? [] : [{ kid, key: 'fixture-test-key' }];
					}
				},
				'./modules/hls-download': {
					__esModule: true,
					default: class {
						constructor(opts) {
							events.push(opts.output.endsWith('.video.enc.m4s') ? 'video' : 'audio');
						}
						async download() {
							return { ok: true };
						}
					}
				},
				'./modules/module.helper': { __esModule: true, default: { exec: () => ({ isOk: true }) } },
				'./modules/module.filename': filenames,
				fs: { ...fakeFs(), existsSync: () => true, unlinkSync() {}, copyFileSync() {} }
			});
			service.req = {
				getData: async (target, options) => {
					const url = new URL(target);
					if (url.hostname === 'api.hidive.test') {
						assert.equal(options.headers.Authorization, 'Bearer ' + account.authorisationToken);
						assert.equal(options.headers['X-Api-Key'], 'fixture-phone-key');
						if (url.pathname.startsWith('/v4/vod/')) {
							assert.equal(url.search, '');
							events.push('episode policy');
							return jsonResponse(episode);
						}
						assert.equal(options.headers['X-Device-Id'], 'fixture-phone-board');
						assert.equal(options.headers['X-App-Var'], undefined);
						if (url.pathname.startsWith('/v2/download/vod/')) {
							const dub = url.pathname.split('/').at(-1);
							assert.match(url.pathname, /\/55\/HIGH\/(fra|deu)$/);
							const acquisitionId = url.searchParams.get('sessionId');
							assert(acquisitionId);
							acquisitionIds.set(dub, acquisitionId);
							events.push('acquire ' + dub);
							return jsonResponse({
								videoId: 55,
								downloadId: `fixture-download-${dub}`,
								playerUrlCallback: `https://vod-api.onvesper.com/video/55/download?lc=${dub}`
							});
						}
						assert.equal(url.pathname, '/v2/download/track/fixture-download-fra');
						const body = JSON.parse(options.body);
						assert.equal(body.sessionId === acquisitionIds.get('fra'), body.action === 'DOWNLOADED');
						assert.notEqual(body.sessionId, acquisitionIds.get('deu'));
						events.push(body.action);
						return jsonResponse({});
					}
					if (url.hostname === 'vod-api.onvesper.com') {
						const dub = url.searchParams.get('lc');
						assert.equal(options.headers['X-Device-Id'], undefined);
						return jsonResponse({
							dash: [
								{
									url: `https://dve-streams.akamaized.net/${dub}/fixture.mpd`,
									subtitles: [],
									drm: { jwtToken: `fixture-offline-${dub}-ticket`, url: 'https://shield-drm.onvesper.com/api/v2/license' }
								}
							]
						});
					}
					assert.equal(url.hostname, 'dve-streams.akamaized.net');
					assert.equal(options.headers.Authorization, undefined);
					return textResponse(
						`<MPD xmlns:cenc="urn:mpeg:cenc:2013"><Period><AdaptationSet><ContentProtection cenc:default_KID="${kid}"/><Representation/></AdaptationSet></Period></MPD>`
					);
				}
			};
			const dubs = scenario === 'missing dubs' ? ['pol', 'jpn'] : ['compatible dubs', 'incompatible dubs'].includes(scenario) ? ['fra', 'deu'] : ['fra'];
			const result = await service.downloadEpisode(
				episode,
				hidiveOptions({
					offlineLic: true,
					dryRun: scenario === 'preview',
					vstream: 'web',
					astream: 'androidtv',
					dubLang: dubs,
					dlsubs: ['none'],
					skipmux: true,
					partsize: 1,
					fsRetryTime: 0
				})
			);
			assert.equal(Boolean(result.isOk), ['preview', 'complete', 'compatible dubs'].includes(scenario));
			if (scenario === 'preview') assert(!logs.some(([, line]) => line.startsWith('Available Video Qualities:') || line.startsWith('Available Audio Qualities:')));
			if (scenario === 'complete') {
				assert(logs.some(([, line]) => line === 'Available Video Qualities:\n\t[1] 1280x720 (3200 kb/s) <-- Selected'));
				assert(logs.some(([, line]) => line.startsWith('Available Audio Qualities:') && line.includes(' <-- Selected')));
			}
			const expected = {
				preview: ['episode policy'],
				complete: ['episode policy', 'acquire fra', 'offline license fra', 'video', 'audio', 'DOWNLOADED', 'DELETED', 'archive'],
				'license failure': ['episode policy', 'acquire fra', 'offline license fra'],
				'compatible dubs': [
					'episode policy',
					'acquire fra',
					'acquire deu',
					'offline license fra',
					'video',
					'audio',
					'offline license deu',
					'audio',
					'DOWNLOADED',
					'DELETED',
					'archive'
				],
				'incompatible dubs': ['episode policy', 'acquire fra', 'acquire deu'],
				'missing dubs': ['episode policy']
			};
			assert.deepEqual(events, expected[scenario]);
			assert.equal(
				logs.filter(([, line]) => line === 'Offline route pipeline enabled (--offline-lic). Both vstream & astream tracks use the saved Android phone login.').length,
				1
			);
			if (scenario === 'incompatible dubs') assert(logs.some(([, line]) => line.includes('shared offline video for fra, deu')));
			if (scenario === 'missing dubs') assert(logs.some(([, line]) => line.includes('Selected audio languages were not found: Polish, jpn')));
		}
	});

	await test('HIDIVE stops protected transfer when its streaming license cannot be used', async () => {
		for (const failure of ['rate limit', 'empty keys', 'invalid response', 'missing ticket']) {
			logs.length = 0;
			let attempted = 0;
			const manifest = globalThis.structuredClone(hidiveManifest);
			manifest.cdn.video[1].pssh_wvd = 'synthetic-init-data';
			const service = loadHidive(manifest, true, {}, undefined, {
				'./modules/module.filename': filenames,
				'./modules/cdm': {
					canDecrypt: true,
					cdm: 'widevine',
					getKeysWVD: async (_pssh, url, _headers, onFailure) => {
						attempted++;
						assert.equal(url, 'https://shield-drm.imggaming.com/api/v2/license');
						if (failure === 'invalid response') throw new Error('fixture parse failure');
						if (failure === 'rate limit') onFailure('the license server returned HTTP 429');
						return [{ kid: 'synthetic-id', key: '' }];
					}
				},
				'./modules/hls-download': {
					default: class {
						constructor() {
							assert.fail('Invalid license reached media transfer');
						}
					},
					__esModule: true
				}
			});
			service.cfg.bin = { ffmpeg: 'fixture', shaka: 'fixture' };
			const episode = selectedHidiveEpisode();
			if (failure === 'missing ticket') delete episode.jwtToken;
			assert.equal(await service.downloadMPD(manifest, [], episode, hidiveOptions({ dryRun: false, dubLang: ['fra'] })), undefined);
			assert.equal(attempted, failure === 'missing ticket' ? 0 : 1);
			assert(logs.some(([, line]) => line.startsWith('HIDIVE license failed:')));
		}
	});

	await test('HIDIVE FairPlay stops at the selected master or child before parsing media or creating output', async () => {
		const fairPlay = 'METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",URI="skd://synthetic"';
		const dashMaster = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S">
			<Period><AdaptationSet mimeType="video/mp4"><Representation id="video" width="1280" height="720" bandwidth="2000000">
			<SegmentTemplate timescale="1" duration="4" media="segment-$Number$.m4s" initialization="init.mp4"/>
			</Representation></AdaptationSet></Period></MPD>`;
		const hlsOrigin = 'https://hls.example';
		const masterUrl = hlsOrigin + '/master.m3u8';
		const master =
			'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="French",LANGUAGE="fr",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"\nvideo.m3u8\n';
		for (const dryRun of [true, false]) {
			for (const scenario of ['declared', 'master', 'video', 'audio']) {
				logs.length = 0;
				const touched = [];
				const primary = loadHidive(undefined, false, {}, undefined, { './modules/module.transform-mpd': { parse: sideEffect('download') } });
				const audio = scenario === 'audio' ? loadHidive(undefined, false, {}, undefined, { './modules/module.transform-mpd': { parse: sideEffect('download') } }) : primary;
				const sessions = { primary, primaryOwner: primary.accountClient, audio, audioOwner: audio.accountClient };
				const protectedSlot = scenario === 'audio' ? audio : primary;
				for (const client of new Set([primary, audio])) {
					client.apiReq = async (endpoint) => {
						assert.match(endpoint, /^\/v5\//);
						const declared = scenario === 'declared' && client === protectedSlot;
						return jsonResponse({
							...episodeData,
							streams: [
								{
									protocol: declared ? 'HLS' : 'DASH',
									url: client === protectedSlot ? masterUrl : 'https://dash.example/inline.mpd',
									...(declared && { drm: { keySystems: ['FAIRPLAY'] } })
								}
							]
						});
					};
					client.showAccount = async () => true;
					client.req = {
						getData: async (url) => {
							touched.push(url);
							if (url === 'https://dash.example/inline.mpd') return textResponse(dashMaster);
							if (url === masterUrl) return textResponse(scenario === 'master' ? master.replace('#EXTM3U\n', `#EXTM3U\n#EXT-X-SESSION-KEY:${fairPlay}\n`) : master);
							assert.equal(url, hlsOrigin + `/${scenario}.m3u8`);
							return textResponse(`#EXTM3U\n#EXT-X-KEY:${fairPlay}\n#EXTINF:4,\nsegment.m4s\n`);
						}
					};
				}
				const result = await primary.downloadEpisode(selectedHidiveEpisode(), hidiveOptions({ dryRun, dubLang: ['fra'] }), sessions);
				assert.equal(result.isOk, false);
				const child = scenario === 'video' || scenario === 'audio';
				const expectedUrl = child ? hlsOrigin + `/${scenario}.m3u8` : masterUrl;
				const expectedRole = child ? scenario : 'video + audio';
				assert.deepEqual(touched, [...(scenario === 'audio' ? ['https://dash.example/inline.mpd'] : []), masterUrl, ...(child ? [expectedUrl] : [])]);
				const choice = logs.findIndex(([, line]) => line.startsWith('Selected quality: '));
				const playlist = logs.findIndex(([, line]) => line === `Playlist URL: ${expectedUrl}`);
				const stop = logs.findIndex(([, line]) => line === `HLS ${expectedRole} playlist. AniDL does not support FairPlay DRM.`);
				assert(choice >= 0 && choice < playlist && playlist < stop, `${scenario} dryRun=${dryRun}\n${JSON.stringify(logs)}`);
				assert(!logs.some(([, line]) => line.includes('[Dry-Run] Download Skipped')));
			}
		}
		assert.deepEqual(effects, { bin: 0, cdm: 0, download: 0, mux: 0, archive: 0, path: 0, files: 0 });
	});

	await test('HIDIVE subtitle-only dry run respects all, none, skip and conversion flags', async () => {
		for (const [flags, count] of [
			[{ dlsubs: ['all', 'none'] }, 2],
			[{ dlsubs: ['none'] }, 0],
			[{ dlsubs: ['all'], nosubs: true }, 0],
			[{ dlsubs: ['all'], skipsubs: true }, 0]
		]) {
			logs.length = 0;
			const result = await loadHidive().downloadMPD(
				hidiveManifest,
				playback.dash[0].subtitles.filter((track) => track.format === 'vtt'),
				selectedHidiveEpisode(),
				hidiveOptions({ noaudio: true, novids: true, dubLang: [], fontName: 'Fixture Sans', noASSConv: true, ...flags })
			);
			assert.equal(result.dryRun, true);
			assert.equal(logs.filter(([, line]) => line.startsWith('Subtitle URL')).length, count);
			assert.equal(logs.filter(([, line]) => line.startsWith('Downloading subtitle (')).length, count);
			assert(!logs.some(([, line]) => /Stream URL|first media segment URL|Selected subtitle font/.test(line)));
			assert(!logs.some(([, line]) => line.startsWith('Total parts in ')));
			assert.equal(logs.filter(([, line]) => line === '[Dry-Run] Download Skipped').length, count);
			for (const [index, [, line]] of logs.entries()) {
				if (line.startsWith('Downloading subtitle (')) assert.equal(logs[index + 1][1], '[Dry-Run] Download Skipped');
			}
		}
		const unavailable = [
			{ format: 'vtt', language: 'fr-FR' },
			{ format: 'vtt', language: 'unknown-XX', url: 'https://subs.example/unknown.vtt' }
		];
		const unavailableResult = await loadHidive().downloadMPD(
			hidiveManifest,
			unavailable,
			selectedHidiveEpisode(),
			hidiveOptions({ noaudio: true, novids: true, dubLang: [], dlsubs: ['all'] })
		);
		assert.equal(unavailableResult.dryRun, true);
		assert(!logs.some(([, line]) => line.startsWith('Subtitle URL') || line.startsWith('Downloading subtitle (') || line === '[Dry-Run] Download Skipped'));
		logs.length = 0;
		const selectedFormats = [
			{ format: 'vtt', language: 'fr-FR', url: 'https://subs.example/fra.vtt' },
			{ format: 'srt', language: 'de-DE', url: 'https://subs.example/deu.srt' }
		];
		const formatsResult = await loadHidive().downloadMPD(
			hidiveManifest,
			selectedFormats,
			selectedHidiveEpisode(),
			hidiveOptions({ noaudio: true, novids: true, dubLang: [], dlsubs: ['all'], fontName: 'Fixture Sans' })
		);
		assert.equal(formatsResult.dryRun, true);
		assert.deepEqual(
			logs.map(([, line]) => line).filter((line) => line.startsWith('Downloading subtitle (') || line === '[Dry-Run] Download Skipped'),
			['Downloading subtitle (fr)...', '[Dry-Run] Download Skipped', 'Downloading subtitle (de)...', '[Dry-Run] Download Skipped']
		);
		assert(logs.some(([, line]) => line === 'Selected subtitle font: Fixture Sans'));
		assert.equal(effects.bin, 0);
		assert.equal(effects.cdm, 0);
		assert.equal(effects.download, 0);
	});

	await test('HIDIVE manifest discovery failures do not report a successful preview', async () => {
		const service = loadHidive();
		assert.equal(await service.downloadMPD({}, [], selectedHidiveEpisode(), hidiveOptions()), undefined);
		assert.equal(await service.downloadMPD({ cdn: { video: [], audio: [] } }, [], selectedHidiveEpisode(), hidiveOptions()), undefined);
	});

	await test('HIDIVE binds different DRM initialization data to the selected DASH tracks', async () => {
		const { parse } = requireTs(path.join(root, 'modules/module.transform-mpd.ts'), import.meta.url);
		const protection = (init) => `<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"><cenc:pssh>${init}</cenc:pssh></ContentProtection>`;
		const segments = '<SegmentTemplate timescale="1" duration="2" media="$Number$.m4s" initialization="init.m4s"/>';
		const xml = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" type="static" mediaPresentationDuration="PT2S">
			<BaseURL>https://media.example/</BaseURL><Period>
			<AdaptationSet mimeType="audio/mp4" lang="fr-FR" codecs="mp4a.40.2">${segments}<Representation id="fra" bandwidth="128000"><BaseURL>fra/</BaseURL></Representation></AdaptationSet>
			<AdaptationSet mimeType="audio/mp4" lang="de-DE" codecs="mp4a.40.2">${protection('YXVkaW8=')}${segments}<Representation id="deu" bandwidth="128000"><BaseURL>deu/</BaseURL></Representation></AdaptationSet>
			<AdaptationSet mimeType="video/mp4" codecs="avc1.640028">${segments}<Representation id="video" width="1920" height="1080" bandwidth="5337000">${protection('dmlkZW8=')}<BaseURL>video/</BaseURL></Representation></AdaptationSet>
			</Period></MPD>`;
		const catalogue = await parse(xml, undefined, undefined, { preserveTrackProtection: true });
		assert.deepEqual(
			catalogue['media.example'].audio.map((track) => [track.language.code, track.pssh_wvd]),
			[
				['fra', undefined],
				['deu', 'YXVkaW8=']
			]
		);
		assert.equal(catalogue['media.example'].video[0].pssh_wvd, 'dmlkZW8=');
		for (const denyGerman of [false, true]) {
			const stages = [];
			const service = loadHidive(catalogue, true, {}, undefined, {
				'./modules/cdm': {
					canDecrypt: true,
					cdm: 'widevine',
					getKeysWVD: async (init, _url, headers) => {
						assert.equal(headers.Authorization, 'Bearer fixture-ticket');
						stages.push(init);
						return denyGerman && init === 'YXVkaW8=' ? [] : [{ kid: 'fixture', key: Buffer.from(init, 'base64').toString() + '-key' }];
					}
				},
				'./modules/hls-download': {
					__esModule: true,
					default: class {
						constructor({ m3u8json }) {
							stages.push(new URL(m3u8json.segments[0].uri).pathname.split('/')[1]);
						}
						async download() {
							return { ok: true };
						}
					}
				},
				'./modules/module.helper': {
					__esModule: true,
					default: {
						exec: (_name, _bin, args) => {
							const video = args.includes('.video.enc.m4s');
							assert(args.includes(video ? 'video-key' : 'audio-key'));
							assert(!args.includes(video ? 'audio-key' : 'video-key'));
							stages.push(video ? 'decrypt video' : 'decrypt German');
							return { isOk: true };
						}
					}
				},
				'./modules/module.filename': filenames,
				fs: { ...fakeFs(), existsSync: () => true, copyFileSync() {}, unlinkSync() {}, renameSync() {} }
			});
			service.cfg.bin = { ffmpeg: 'fixture', mp4decrypt: 'fixture' };
			const result = await service.downloadMPD(catalogue, [], { ...selectedHidiveEpisode(), jwtToken: 'fixture-ticket' }, hidiveOptions({ dryRun: false, dlsubs: ['none'] }));
			assert.equal(result?.error, denyGerman ? undefined : false);
			assert.deepEqual(stages, ['dmlkZW8=', 'YXVkaW8=', ...(denyGerman ? [] : ['video', 'decrypt video', 'fra', 'deu', 'decrypt German'])]);
		}
	});

	await test('HIDIVE writes real VTT and ASS sidecar extensions and ignores role settings without provider metadata', async () => {
		const langs = requireTs(path.join(root, 'modules/module.langsData.ts'), import.meta.url);
		for (const noASSConv of [true, false]) {
			const written = [];
			const service = loadHidive(hidiveManifest, false, {}, undefined, {
				'./modules/module.langsData': langs,
				'./modules/module.filename': filenames,
				'./modules/module.vtt2ass': { default: () => '[Script Info]', __esModule: true },
				fs: { ...fakeFs(), existsSync: () => true, writeFileSync: (file, body) => written.push([file, body]) }
			});
			service.req = { getData: async () => textResponse('WEBVTT') };
			const result = await service.downloadMPD(
				hidiveManifest,
				[{ format: 'vtt', language: 'en-US', url: 'https://subs.example/english.vtt' }],
				selectedHidiveEpisode(),
				hidiveOptions({
					dryRun: false,
					noaudio: true,
					novids: true,
					noASSConv,
					CC: false,
					ccTag: 'fixture-caption',
					dlsubs: ['all']
				})
			);
			assert.equal(result?.error, false);
			assert.equal(result.data[0].cc, false);
			assert.equal(result.data[0].signs, undefined);
			assert.equal(written.length, 1);
			assert.equal(path.extname(written[0][0]), noASSConv ? '.vtt' : '.ass');
			assert.equal(written[0][1], noASSConv ? 'WEBVTT' : '[Script Info]');
			assert(!written[0][0].includes('fixture-caption'));
		}
	});

	await test('HIDIVE muxes split DASH tracks with und video, ordered defaults and no forced subtitles', async () => {
		const Merger = requireTs(path.join(root, 'modules/module.merger.ts'), import.meta.url).default;
		const [french, german] = languages;
		const video = { type: 'Video', path: 'hidive-video.m4s', lang: french, uncut: true };
		const sub = { type: 'Subtitle', path: 'hidive-sub.ass', language: german, cc: false, fonts: [] };
		for (const [muxer, noaudio, skipSubMux, mp4] of [
			['ffmpeg', true, false, false],
			['mkvmerge', false, false, false],
			['ffmpeg', false, true, true]
		]) {
			let args;
			class CaptureMerger extends Merger {
				static checkMerger() {
					return muxer === 'mkvmerge' ? { MKVmerge: 'fixture' } : { FFmpeg: 'fixture' };
				}
				static makeFontsList() {
					assert(!skipSubMux && !mp4);
					return [];
				}
				async merge(type) {
					args = type === 'mkvmerge' ? this.MkvMerge() : this.FFmpeg();
					return true;
				}
			}
			const service = loadHidive(undefined, false, {}, undefined, {
				'./modules/module.cfg-loader': {
					cfgDir: path.join(tmp, 'config'),
					loadCfg: () => ({ cli: {}, bin: {}, dir: { content: tmp, fonts: tmp } }),
					loadNewHDToken: () => ({ authorisationToken: 'auth', refreshToken: 'refresh' }),
					loadBinCfg: async () => ({})
				},
				'./modules/module.merger': { default: CaptureMerger, __esModule: true }
			});
			const audio = [german, french].map((lang) => ({ type: 'Audio', path: `hidive-audio-${lang.code}.m4s`, lang }));
			assert(
				await service.muxStreams([video, ...(!noaudio ? audio : []), sub], {
					noaudio,
					skipSubMux,
					mp4,
					output: 'hidive-output',
					nocleanup: true,
					ccTag: 'CC',
					ffmpegOptions: [],
					mkvmergeOptions: []
				})
			);
			if (muxer === 'mkvmerge') {
				assert.match(args, /--language 0:und/);
				assert(args.indexOf(audio[0].path) < args.indexOf(audio[1].path));
				assert.equal((args.match(/--default-track-flag 0:1/g) ?? []).length, 4);
				assert.equal((args.match(/--forced-display-flag 0:0/g) ?? []).length, 4);
			} else {
				assert.match(args, /-metadata:s:v:0 language=und/);
				assert.match(args, /-disposition:v:0 \+default-forced/);
				if (noaudio) {
					assert.doesNotMatch(args, /-map \d+:a/);
					assert.match(args, /-disposition:s:0 \+default-forced/);
				}
				if (skipSubMux) {
					assert.doesNotMatch(args, /hidive-sub.ass/);
					assert.match(args, /-disposition:a:1 \+default-forced/);
				}
			}
		}
	});

	await test('HIDIVE check-auth reports an empty store before loading download binaries', async () => {
		logs.length = 0;
		const service = loadHidive(undefined, false, { checkAuth: true });
		assert.equal(await service.cli(), false);
		assert.deepEqual(
			logs.map(([, line]) => line).filter((line) => line.includes(': Not present.')),
			[
				'API: Not present. Sign in with `anidl --service hidive --device api`.',
				'Web: Not present. Sign in with `anidl --service hidive --device web`.',
				'Android: Not present. Sign in with `anidl --service hidive --device android`.',
				'Android TV: Not present. Sign in with `anidl --service hidive --device androidtv`.'
			]
		);
		assert.equal(effects.bin, 0);
	});

	await test('HIDIVE normal mode proceeds beyond the preview boundary', async () => {
		const service = loadHidive(hidiveManifest, true);
		service.cfg.bin = { ffmpeg: '/ffmpeg', mp4decrypt: '/decrypt' };
		await assert.rejects(service.downloadMPD(hidiveManifest, [], selectedHidiveEpisode(), hidiveOptions({ dryRun: false })), /unexpected path side effect/);
		assert.equal(effects.path, 1);
	});

	await test('HIDIVE legacy sign-in masks only the password prompt and honors cancellation and explicit credentials', async () => {
		for (const mode of ['interactive', 'cancelled', 'supplied']) {
			const calls = [];
			const credentials = { username: 'fixture-user', password: 'synthetic-password' };
			const service = loadHidive(undefined, false, { auth: true, dryRun: true, ...(mode === 'supplied' ? credentials : {}) }, undefined, {
				'./modules/module.helper': {
					__esModule: true,
					default: {
						question: async () => {
							calls.push('visible username');
							return credentials.username;
						},
						password: async () => {
							calls.push('masked password');
							return mode === 'cancelled' ? undefined : credentials.password;
						}
					}
				}
			});
			service.doAuth = async (account) => {
				assert.deepEqual({ ...account }, credentials);
				calls.push('sign-in');
				return { isOk: true };
			};
			assert.equal(await service.cli(), mode !== 'cancelled');
			const expected = mode === 'supplied' ? [] : ['visible username', 'masked password'];
			if (mode !== 'cancelled') expected.push('sign-in');
			assert.deepEqual(calls, expected);
		}
	});

	await test('HIDIVE DASH video and audio opt into HTTP/1.1 for their segment downloads', async () => {
		const tracks = [];
		class Downloader {
			constructor(options) {
				tracks.push([options.output.endsWith('.video.enc.m4s') ? 'video' : 'audio', options.mediaHttp1]);
			}

			async download() {
				return { ok: true };
			}
		}
		const service = loadHidive(hidiveManifest, true, {}, undefined, {
			'./modules/hls-download': { default: Downloader, __esModule: true },
			'./modules/module.filename': filenames,
			fs: { ...fakeFs(), existsSync: () => true, renameSync() {} }
		});
		service.cfg.bin = { ffmpeg: '/ffmpeg', mp4decrypt: '/decrypt' };
		const options = hidiveOptions({ dryRun: false, dubLang: ['fra'], dlsubs: ['none'], partsize: 1, fsRetryTime: 0 });
		const result = await service.downloadMPD(hidiveManifest, [], selectedHidiveEpisode(), options);
		assert.equal(result.error, false);
		assert.deepEqual(tracks, [
			['video', true],
			['audio', true]
		]);
	});

	await test('HIDIVE keeps the playback owner through quality, transfer, local decryption and subtitles', async () => {
		for (const [browser, mode, decryptor] of [
			['firefox', 'widevine', 'shaka'],
			['chrome', 'playready', 'mp4decrypt']
		]) {
			const userAgent = 'fixture-' + browser;
			const account = { auth_type: 'web', web_auth_profile: { userAgent }, authorisationToken: 'fixture-account-access', refreshToken: 'fixture-account-refresh' };
			const ticket = 'fixture-episode-ticket-' + browser;
			const manifest = globalThis.structuredClone(hidiveManifest);
			const [dash] = playback.dash;
			const stages = [];
			for (const track of [...manifest.cdn.video, ...manifest.cdn.audio]) track[mode === 'widevine' ? 'pssh_wvd' : 'pssh_prd'] = 'fixture-init-data';
			const license = async (_data, _url, headers) => {
				assert.equal(headers['User-Agent'], userAgent);
				assert.equal(headers.Authorization, 'Bearer ' + ticket);
				assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'User-Agent', 'X-Drm-Info']);
				stages.push('license');
				return [{ kid: 'fixture-id', key: 'fixture-local-key' }];
			};
			const service = loadHidive(manifest, true, {}, () => {}, {
				'./modules/module.cfg-loader': {
					cfgDir: path.join(tmp, 'config'),
					loadCfg: () => ({ cli: {}, bin: { ffmpeg: 'fixture', [decryptor]: 'fixture' }, dir: { content: tmp } }),
					loadNewHDToken: () => ({ ...account, account_info: { email: 'fixture@example.invalid' } })
				},
				'./modules/module.transform-mpd': {
					parse: async (_body, _lang, _base, options) => {
						assert.equal(options.userAgent, userAgent);
						stages.push('quality');
						return manifest;
					}
				},
				'./modules/cdm': { canDecrypt: true, cdm: mode, [mode === 'widevine' ? 'getKeysWVD' : 'getKeysPRD']: license },
				'./modules/hls-download': {
					__esModule: true,
					default: class {
						constructor(options) {
							assert.equal(options.userAgent, userAgent);
							assert.equal(options.headers, undefined);
							stages.push(options.output.endsWith('.video.enc.m4s') ? 'video' : 'audio');
						}
						async download() {
							return { ok: true };
						}
					}
				},
				'./modules/module.helper': {
					__esModule: true,
					default: {
						exec: (name, _bin, args) => {
							assert.equal(name, decryptor === 'shaka' ? 'shaka-packager' : 'mp4decrypt');
							assert(args.includes('fixture-local-key'));
							assert(![ticket, account.authorisationToken, account.refreshToken].some((secret) => args.includes(secret)));
							stages.push('local decrypt');
							return { isOk: true };
						}
					}
				},
				'./modules/module.filename': filenames,
				'./modules/module.langsData': { languages, dubLanguageCodes: ['fra'], subsFile: () => 'fixture.vtt' },
				fs: { ...fakeFs(), existsSync: () => true, copyFileSync() {}, unlinkSync() {}, writeFileSync() {} }
			});
			service.req = {
				getData: async (url, { headers }) => {
					assert.equal(headers['User-Agent'], userAgent);
					if (url.startsWith('https://api.hidive.test/')) {
						assert.equal(headers.Authorization, 'Bearer ' + account.authorisationToken);
						if (url.includes('/v5/')) return v5Unavailable();
						if (url.endsWith('/v3/i18n/country-codes')) return jsonResponse({});
						if (url.includes('/season/')) return jsonResponse({ title: 'Season', series: { title: 'Series' } });
						stages.push('metadata');
						return jsonResponse(episodeData);
					}
					assert.deepEqual({ ...headers }, { 'User-Agent': userAgent });
					if (url === episodeData.playerUrlCallback) {
						stages.push('playback');
						return jsonResponse({ dash: [{ ...dash, drm: { jwtToken: ticket } }] });
					}
					if (url === dash.url) {
						stages.push('manifest');
						// A later login must not replace the identity of an already acquired playback.
						service.accountClient = { userAgent: 'fixture-other-session' };
						return textResponse('<MPD/>');
					}
					assert.equal(url, dash.subtitles[0].url);
					stages.push('subtitle');
					return textResponse('WEBVTT');
				}
			};
			const options = hidiveOptions({
				vstream: 'web',
				astream: 'web',
				dryRun: false,
				dubLang: ['fra'],
				dlsubs: ['fr'],
				noASSConv: true,
				skipmux: true,
				partsize: 1,
				fsRetryTime: 0
			});
			const selected = selectedHidiveEpisode();
			const originalTicket = selected.jwtToken;
			const result = browser === 'firefox' ? await service.downloadEpisode(selected, options) : await service.downloadSingleEpisode(55, options);
			assert(result.isOk);
			assert.equal(selected.jwtToken, originalTicket);
			assert.deepEqual(stages, ['metadata', 'playback', 'manifest', 'quality', 'license', 'video', 'local decrypt', 'audio', 'local decrypt', 'subtitle']);
		}
	});

	await test('HIDIVE uses each selected sign-in from episode lookup to transfer and archives only the completed episode', async () => {
		for (const [vstream, astream, dryRun, fault] of [
			['web', 'api', false],
			['api', 'web', false],
			['web', 'web', true],
			['api', 'api', true],
			['web', 'api', true],
			['api', 'web', true],
			['android', 'android', true],
			['android', 'android', false],
			['android', 'api', true],
			['android', 'api', false],
			['web', 'android', true],
			['web', 'android', false],
			['androidtv', 'androidtv', true],
			['androidtv', 'androidtv', false],
			['androidtv', 'android', true],
			['androidtv', 'android', false],
			['web', 'androidtv', true],
			['web', 'androidtv', false],
			['androidtv', 'web', true, 'different account'],
			['android', 'web', true, 'different account'],
			['android', 'api', true, 'missing slot'],
			['api', 'web', true, 'different account'],
			['api', 'web', false, 'missing slot'],
			['web', 'api', false, 'wrong episode'],
			['api', 'web', false, 'audio failed']
		]) {
			logs.length = 0;
			const events = [];
			const jwt = (sub, slot) => 'fixture.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.' + slot;
			const saved = Object.fromEntries(
				['api', 'web', 'android', 'androidtv'].map((slot) => [
					slot,
					{
						...(slot !== 'api' && { auth_type: slot }),
						authorisationToken: jwt(fault === 'different account' && slot === 'web' ? 'other' : 'same', slot),
						refreshToken: 'fixture-refresh-' + slot,
						account_info: { email: 'viewer@example.invalid', country: 'AU' },
						...(slot === 'web' && { web_auth_profile: { userAgent: 'fixture-firefox', deviceType: 'Firefox on Linux' } }),
						...(slot.startsWith('android') && {
							viewing_profile_id: 'fixture-profile',
							android_device_id: 'fixture-device-' + slot,
							android_sign_in_id: 'fixture-generation'
						})
					}
				])
			);
			const ua = (slot) => ({ web: 'fixture-firefox', api: 'undici', android: 'fixture-phone', androidtv: 'fixture-tv' })[slot];
			const cdn = (slot) => 'https://' + slot + '.example.invalid';
			const episode = selectedHidiveEpisode();
			episode.episodeInformation.season = 10;
			const service = loadHidive(undefined, true, {}, () => events.push('archive'), {
				'./modules/module.cfg-loader': {
					cfgDir: path.join(tmp, 'config'),
					loadCfg: () => ({ cli: {}, bin: { ffmpeg: 'fixture', shaka: 'fixture' }, dir: { content: tmp } }),
					loadNewHDToken: (slot = 'api') => (fault === 'missing slot' && slot !== 'api' ? {} : saved[slot])
				},
				'./modules/module.fetch': {
					requestPreview,
					Req: class {
						async getData(url, { method, headers, body, redirect }) {
							assert.equal(requestPreview.getStore(), dryRun);
							const slot = ['api', 'web', 'android', 'androidtv'].find((slot) => headers['User-Agent'] === ua(slot));
							assert(slot);
							assert.equal(headers['User-Agent'], ua(slot));
							if (url.startsWith('https://api.hidive.test/')) {
								assert.equal(headers.Authorization, 'Bearer ' + saved[slot].authorisationToken);
								assert.equal(headers['x-device-id'], slot.startsWith('android') ? 'fixture-device-' + slot : undefined);
								if (slot === 'android') assert.equal(headers['X-Api-Key'], 'fixture-phone-key');
								if (slot === 'androidtv') assert.equal(headers['X-Api-Key'], 'fixture-tv-key');
								if (url.endsWith('/v3/i18n/country-codes')) {
									assert.equal(slot, vstream);
									events.push('country ' + slot);
									return jsonResponse({ callerCountryCode: 'NZ' });
								}
								if (url.includes('/season/')) return jsonResponse({ title: 'Season', series: { title: 'Series' } });
								if (url.includes('/v5/')) {
									assert.equal(url, 'https://api.hidive.test/v5/manifest/video/55?includePlaybackDetails=URL&displayGeoblocked=HIDE');
									assert.equal(method, 'POST');
									assert.equal(redirect, 'manual');
									assert.deepEqual(JSON.parse(body), {
										macros: {},
										mediaCapabilities: [
											{ protocols: ['HLS', 'DASH'], audioCodecs: ['aac', 'mp3'], videoCodecs: ['h264', 'vp8', 'vp9', 'hevc', 'av1'] },
											{
												protocols: ['HLS', 'DASH'],
												audioCodecs: ['aac', 'mp3'],
												videoCodecs: ['h264', 'vp8', 'vp9', 'hevc', 'av1'],
												keySystem: 'WIDEVINE',
												robustness: 'software',
												encryptionMode: ['CBC', 'CTR']
											}
										]
									});
									events.push('episode ' + slot);
									return jsonResponse({
										...episode,
										id: fault === 'wrong episode' && slot === astream ? 99 : episode.id,
										streams: [
											{ protocol: 'HLS', url: cdn(slot) + '/unused-fairplay.m3u8', drm: { keySystems: ['FAIRPLAY'] } },
											{
												protocol: 'DASH',
												url: cdn(slot) + '/playback.mpd',
												drm: {
													jwtToken: 'fixture-ticket-' + slot,
													url: 'https://shield-drm.onvesper.com/api/v2/license',
													keySystems: ['WIDEVINE', 'PLAYREADY']
												},
												subtitles: [{ format: 'vtt', language: 'fr-FR', url: cdn(slot) + '/sub.vtt' }]
											}
										]
									});
								}
								assert.fail('Unexpected V4 fallback ' + url);
							}
							assert.deepEqual({ ...headers }, { 'User-Agent': ua(slot) });
							assert(url.startsWith(cdn(slot) + '/'));
							if (url.endsWith('/playback.mpd')) return textResponse(`<MPD slot="${slot}"><Period><AdaptationSet><Representation/></AdaptationSet></Period></MPD>`);
							assert.equal(url, cdn(astream) + '/sub.vtt');
							events.push('sub ' + slot);
							return textResponse('WEBVTT');
						}
					}
				},
				'./modules/module.transform-mpd': {
					parse: async (body, _lang, base, profile) => {
						const slot = /slot="(\w+)"/.exec(body)[1];
						assert.equal(base, undefined);
						assert.equal(profile.manifestUrl, cdn(slot) + '/playback.mpd');
						assert.equal(profile.userAgent, ua(slot));
						events.push('manifest ' + slot);
						const manifest = globalThis.structuredClone(hidiveManifest);
						for (const role of ['audio', 'video'])
							for (const rendition of manifest.cdn[role]) {
								rendition.pssh_wvd = 'fixture-' + slot + '-' + role;
								for (const seg of rendition.segments) {
									seg.uri = cdn(slot) + '/' + role + '/' + rendition.bandwidth;
									seg.map.uri = seg.uri + '/init';
								}
							}
						if (slot === astream && vstream !== astream) manifest.cdn.video = [];
						return manifest;
					}
				},
				'./modules/cdm': {
					canDecrypt: true,
					cdm: 'widevine',
					getKeysWVD: async (init, _url, headers) => {
						const [, slot, role] = init.split('-');
						assert.equal(slot, role === 'video' ? vstream : astream);
						assert.equal(headers['User-Agent'], ua(slot));
						assert.equal(headers.Authorization, 'Bearer fixture-ticket-' + slot);
						assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'User-Agent', 'X-Drm-Info']);
						events.push('license ' + slot);
						return [{ kid: 'fixture-id', key: 'fixture-key-' + slot }];
					}
				},
				'./modules/hls-download': {
					__esModule: true,
					default: class {
						constructor(options) {
							this.role = options.output.endsWith('video.enc.m4s') ? 'video' : 'audio';
							const slot = this.role === 'video' ? vstream : astream;
							assert.equal(options.userAgent, ua(slot));
							assert.equal(options.headers, undefined);
							assert(options.m3u8json.segments[0].uri.startsWith(cdn(slot) + '/' + this.role + '/'));
							events.push(this.role + ' ' + slot);
						}
						async download() {
							return { ok: this.role !== 'audio' || fault !== 'audio failed', parts: {} };
						}
					}
				},
				'./modules/module.helper': {
					__esModule: true,
					default: {
						exec: (_name, _bin, args) => {
							const role = args.includes('stream=video') ? 'video' : 'audio';
							assert(args.includes('fixture-key-' + (role === 'video' ? vstream : astream)));
							events.push('decrypt ' + role);
							return { isOk: true };
						}
					}
				},
				'./modules/module.filename': filenames,
				'./modules/module.langsData': { languages, subsFile: () => 'fixture.vtt' },
				fs: { ...fakeFs(), existsSync: () => true, copyFileSync() {}, unlinkSync() {}, writeFileSync() {} }
			});
			const oversized = !fault && vstream === 'web' && astream === 'api';
			const expected = '[HD] Series - 1 [720p]';
			service.constructor.prototype.muxStreams = async (files, options) => {
				if (oversized) {
					assert.equal(path.basename(options.output), expected);
					assert.equal(path.basename(files[0].path), expected + '.HD-55.video.m4s');
					assert.equal(path.basename(files[1].path), expected + '.HD-55.French.audio.m4s');
				}
				assert.deepEqual(
					Array.from(files, (f) => f.type),
					['Video', 'Audio', 'Subtitle']
				);
				events.push('mux');
				return true;
			};
			const options = hidiveOptions({ vstream, astream, dryRun, dubLang: ['fra'], dlsubs: ['fr'], noASSConv: true });
			if (oversized) {
				options.fileName = '[${service}] ${showTitle} - ${episode} - ${title} [${height}p]';
				options.override = [`title='${'界'.repeat(100)}'`];
			}
			const firstLog = logs.length;
			const result = vstream === 'web' ? await service.downloadEpisode(episode, options) : await service.downloadSingleEpisode(55, options);
			if (oversized)
				assert.deepEqual(
					logs.slice(firstLog).filter(([, line]) => line.includes('Filename too long')),
					[['warn', `${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "${expected}".`]]
				);
			assert.equal(!!result.isOk, !fault);
			if (fault === 'missing slot') {
				const [role, slot] = vstream === 'api' ? ['Audio', astream] : ['Video', vstream];
				assert(
					logs.some(
						([level, line]) =>
							level === 'error' && line.includes(`${role} endpoint "${slot}" has no saved sign-in.`) && line.includes(`--service hidive --device ${slot}`)
					)
				);
			}
			if (fault === 'different account' || fault === 'missing slot') {
				assert.deepEqual(events, []);
				continue;
			}
			const slots = [...new Set([vstream, astream])];
			assert.deepEqual(
				events.filter((x) => x.startsWith('episode ')),
				slots.map((x) => 'episode ' + x)
			);
			if (fault === 'wrong episode') {
				assert(!events.some((x) => x.startsWith('license') || x === 'archive'));
				continue;
			}
			assert.deepEqual(
				events.filter((x) => x.startsWith('manifest ')),
				slots.map((x) => 'manifest ' + x)
			);
			const countryEvent = 'country ' + vstream;
			assert.deepEqual(
				events.filter((x) => x.startsWith('country ')),
				[countryEvent]
			);
			const streamEvents = events.filter((x) => x !== countryEvent);
			if (dryRun) {
				assert(!events.some((x) => /^(license|video|audio|sub |decrypt|archive|mux)/.test(x)));
				assert.equal(streamEvents.length, slots.length * 2);
				assert(logs.some(([, line]) => line.includes('Video first media segment URL: ' + cdn(vstream) + '/video/3200000')));
				assert(logs.some(([, line]) => line.includes('Audio first media segment URL (French): ' + cdn(astream) + '/audio/192000')));
				const subtitleUrls = logs.filter(([, line]) => line.startsWith('Subtitle URL'));
				assert.equal(subtitleUrls.length, 1);
				assert(subtitleUrls[0][1].endsWith(cdn(astream) + '/sub.vtt'));
			} else if (fault) {
				assert(!events.includes('mux') && !events.includes('archive'));
			} else
				assert.deepEqual(streamEvents.slice(slots.length * 2), [
					'license ' + vstream,
					...(vstream === astream ? ['license ' + astream] : []),
					'video ' + vstream,
					'decrypt video',
					...(vstream !== astream ? ['license ' + astream] : []),
					'audio ' + astream,
					'decrypt audio',
					'sub ' + astream,
					'mux',
					'archive'
				]);
		}
	});

	await test('HIDIVE season and series listings sample subtitles with the selected audio session', async () => {
		const registry = requireTs(path.join(root, 'modules/module.langsData.ts'), import.meta.url);
		const primary = loadHidive(undefined, false, {}, undefined, { './modules/module.langsData': registry });
		const audio = loadHidive();
		const sessions = { primary, primaryOwner: primary.accountClient, audio, audioOwner: audio.accountClient };
		const selected = { ...selectedHidiveEpisode(), offlinePlaybackLanguages: ['deu', 'fra', 'fr-FR', 'es-MX', 'es-419'] };
		const series = { id: 1, title: 'Series', seasons: [{ id: 2 }] };
		const season = { id: 2, title: 'Season', series, paging: {}, episodes: [selected] };
		const calls = [];
		primary.showAccount = async (owner) => owner === sessions.primaryOwner;
		primary.getSeries = async (id, owner) => {
			assert.equal(owner, sessions.primaryOwner);
			return { isOk: id === series.id, value: series };
		};
		primary.getSeason = async (id, lastSeen, owner) => {
			assert.equal(owner, sessions.primaryOwner);
			return { isOk: id === season.id, value: season };
		};
		audio.getEpisodeData = async (id, owner) => {
			assert.equal(owner, sessions.audioOwner);
			assert.equal(id, selected.id);
			calls.push('metadata');
			return selected;
		};
		audio.getEpisodePlayback = async (episode, owner) => {
			assert.equal(owner, sessions.audioOwner);
			assert.equal(episode, selected);
			calls.push('playback');
			return playback;
		};
		assert((await primary.listSeason(season.id, sessions)).isOk);
		assert(logs.some(([, line]) => line === '      - Versions: es-419, es-MX, fr, de'));
		selected.offlinePlaybackLanguages = ['deu', 'fra', 'es-MX'];
		assert((await primary.listSeries(series.id, sessions)).isOk);
		assert(logs.some(([, line]) => line === '      - Versions: es-419, fr, de'));
		assert.deepEqual(calls, ['metadata', 'playback', 'metadata', 'playback']);
	});

	await test('HIDIVE queued downloads retain the selected sessions and stop the queue on transfer failure', async () => {
		const events = [];
		const config = { hidive: { vstream: 'web', astream: 'api' }, crunchyroll: { vstream: 'androidtv' }, astream: 'android' };
		const sessions = {
			primary: {
				selectSeries: async (id, episode, but, all, bound) => {
					assert.equal(bound, sessions);
					return { isOk: true, showData: {}, value: [{ id: 55 }, { id: 56 }] };
				}
			}
		};
		class Service {
			cfg = { cli: config };
			mediaSessions(options) {
				assert.deepEqual([options.vstream, options.astream], ['web', 'api']);
				assert.equal(options.allDubs, false);
				assert.deepEqual(Array.from(options.dubLang), ['deu', 'fra']);
				return sessions;
			}
			async downloadEpisode(episode, options, bound) {
				assert.equal(bound, sessions);
				events.push(episode.id);
				return { isOk: false };
			}
		}
		class Base {
			initState() {}
			makeProgressHandler() {}
			setDownloading(value) {
				events.push(value);
			}
			setDownloadQueue(value) {
				assert.equal(value, false);
				events.push('pause');
			}
			alertError(error) {
				assert.match(error.message, /55/);
				events.push('error');
			}
			sendMessage(message) {
				events.push(message.name);
			}
			onFinish() {
				events.push('done');
			}
		}
		const Handler = compile(path.join(root, 'gui/server/services/hidive.ts'), (id) => {
			if (id === './base') return Base;
			if (id === '../../../hidive') return Service;
			if (id.endsWith('/log')) return { console: fakeConsole };
			if (id.endsWith('/module.app-args')) return { appArgv: () => ({ vstream: 'androidtv', astream: 'android', allDubs: true }) };
			if (id.endsWith('/module.args')) return requireTs('../modules/module.args.ts', import.meta.url);
			if (id.endsWith('/module.langsData')) return {};
			throw new Error('Unexpected GUI dependency ' + id);
		}).default;
		await new Handler().downloadItem({ id: '1', e: '1', dubLang: ['deu', 'fra'] });
		assert.deepEqual(events, [true, 55, 'pause', 'error', 'finish', false, 'done']);
	});

	await test('HIDIVE single-slot playback ignores the unrequested track and keeps the saved browser profile', async () => {
		for (const active of ['api', 'web']) {
			const other = active === 'api' ? 'web' : 'api';
			const account = {
				auth_type: active,
				authorisationToken: 'fixture-user',
				refreshToken: 'fixture-refresh',
				...(active === 'web' && { web_auth_profile: { deviceType: 'Chrome on Windows', userAgent: 'fixture-chrome' } })
			};
			let lookups = 0;
			const service = loadHidive(undefined, false, {}, undefined, {
				'./modules/module.cfg-loader': {
					cfgDir: path.join(tmp, 'config'),
					loadCfg: () => ({ cli: {}, bin: {}, dir: { content: tmp } }),
					loadNewHDToken: (slot) => {
						if (slot) {
							lookups++;
							return {};
						}
						return account;
					}
				}
			});
			for (const options of [
				{ vstream: active, astream: active },
				{ vstream: active, astream: other, noaudio: true },
				{ vstream: other, astream: active, novids: true }
			]) {
				const selected = service.mediaSessions(options);
				assert.equal(selected.primary, service);
				assert.equal(selected.audio, service);
				assert.equal(selected.primaryOwner.userAgent, active === 'api' ? 'undici' : 'fixture-chrome');
			}
			assert.equal(lookups, 0);
			assert.equal(service.mediaSessions({ vstream: other }), undefined);
			assert.equal(lookups, 1);
			assert.equal(service.mediaSessions({})?.primary, active === 'api' ? service : undefined);
			assert.equal(lookups, active === 'api' ? 1 : 2);
		}
	});

	await test('HIDIVE episode and single-episode mux failures do not archive completion', async () => {
		for (const single of [false, true]) {
			const service = loadHidive();
			service.cfg.bin = { ffmpeg: '/ffmpeg' };
			service.apiReq = async (endpoint) => (endpoint.startsWith('/v5/') ? v5Unavailable() : jsonResponse(episodeData));
			service.req = hd.req;
			service.downloadMPD = async () => ({ data: [], fileName: 'episode' });
			service.muxStreams = async () => false;
			service.getSeason = async () => ({ isOk: true, value: { title: 'Season', series: { title: 'Series' } } });
			const result = single
				? await service.downloadSingleEpisode(55, hidiveOptions({ dryRun: false }))
				: await service.downloadEpisode(selectedHidiveEpisode(), hidiveOptions({ dryRun: false }));
			assert.equal(result.isOk, false);
			assert.equal(effects.archive, 0);
		}
	});

	await test('HIDIVE completed selected and direct episodes archive by season, and missing parents are skipped', async () => {
		const records = [];
		const service = loadHidive(undefined, false, {}, (...args) => records.push(JSON.parse(JSON.stringify(args))));
		const episode = { ...episodeData, id: 901, episodeInformation: { season: 120, seasonNumber: 1, episodeNumber: 4 } };
		service.apiReq = async () => jsonResponse(episode);
		service.req = { getData: async (url) => (url === episode.playerUrlCallback ? jsonResponse(playback) : textResponse('<MPD/>')) };
		service.getSeason = async (id) => {
			assert.equal(id, 120);
			return { isOk: true, value: { title: 'Season', series: { title: 'Series' } } };
		};
		service.downloadMPD = async () => ({ data: [], fileName: 'episode' });
		service.muxStreams = async () => true;
		const selected = { ...selectedHidiveEpisode(), id: 901, titleId: 901, episodeInformation: episode.episodeInformation };
		assert((await service.downloadEpisode(selected, hidiveOptions({ dryRun: false }))).isOk);
		assert((await service.downloadSingleEpisode(901, hidiveOptions({ dryRun: false }))).isOk);
		assert.deepEqual(records, [
			[{ service: 'hidive', type: 's' }, '120', ['4']],
			[{ service: 'hidive', type: 's' }, '120', ['4']]
		]);
		service.apiReq = async () => jsonResponse({ ...episode, episodeInformation: undefined });
		assert((await service.downloadSingleEpisode(901, hidiveOptions({ dryRun: false }))).isOk);
		assert.equal(records.length, 2);
		assert((await service.downloadEpisode({ ...selected, episodeInformation: { ...episode.episodeInformation, season: 0 } }, hidiveOptions({ dryRun: false }))).isOk);
		assert.equal(records.length, 2);
	});

	await test('ADN completed episodes and listed specials archive by show, and missing parents are skipped', async () => {
		const records = [];
		const service = loadAdn(false, (...args) => records.push(JSON.parse(JSON.stringify(args))));
		service.downloadEpisode = async () => ({ data: [], fileName: 'episode' });
		service.muxStreams = async () => true;
		const episode = { ...adnVideo(), id: 901, shortNumber: '4', show: { ...adnVideo().show, id: 120 } };
		assert((await service.getEpisode(episode, adnOptions({ dryRun: false }))).isOk);
		service.getShow = async () => ({ isOk: true, value: { videos: [{ ...episode, id: 902, shortNumber: '0', number: 'Special' }] } });
		const listed = await service.listShow(120);
		assert.equal(listed.value.videos[0].shortNumber, 'S1');
		assert((await service.getEpisode(listed.value.videos[0], adnOptions({ dryRun: false }))).isOk);
		assert.deepEqual(records, [
			[{ service: 'adn', type: 's' }, '120', ['4']],
			[{ service: 'adn', type: 's' }, '120', ['S1']]
		]);
		assert((await service.getEpisode({ ...episode, show: { ...episode.show, id: 0 } }, adnOptions({ dryRun: false }))).isOk);
		assert((await service.getEpisode({ ...episode, show: undefined }, adnOptions({ dryRun: false }))).isOk);
		assert.equal(records.length, 2);
	});

	await test('ADN preview lists all selected-language quality URLs without fetching rendition playlists', async () => {
		const service = loadAdn();
		const req = adnRequests();
		service.req = req;
		const result = await service.getEpisode(adnVideo(), adnOptions());
		assert.equal(result.isOk, true);
		assert.equal(result.dryRun, true);
		assert(logs.some(([, line]) => line.includes('1280x720 (2750 kb/s)')));
		assert(logs.some(([, line]) => line.includes('1280x720 (2800 kb/s)')));
		assert(logs.some(([, line]) => line.includes('https://cdn.example/fra/720.m3u8?cdn=fra')));
		assert(logs.some(([, line]) => line.includes('https://cdn.example/deu/720.m3u8?cdn=deu')));
		assert.equal(req.calls.filter(({ url }) => url.includes('/720.m3u8')).length, 0);
		assert.deepEqual(effects, { bin: 0, cdm: 0, download: 0, mux: 0, archive: 0, path: 0, files: 0 });
	});

	await test('ADN mux failure does not archive completion', async () => {
		const service = loadAdn();
		service.downloadEpisode = async () => ({ data: [], fileName: 'episode' });
		service.muxStreams = async () => false;
		const result = await service.getEpisode(adnVideo(), adnOptions({ dryRun: false }));
		assert.equal(result.isOk, false);
		assert.equal(effects.archive, 0);
	});

	await test('ADN multi-dub preview simulates video-once selection without fetching variants', async () => {
		const service = loadAdn();
		const req = adnRequests();
		service.req = req;
		const result = await service.getEpisode(adnVideo(), adnOptions({ dlVideoOnce: true }));
		assert.equal(result.dryRun, true);
		assert.deepEqual(
			logs.filter(([, line]) => line.startsWith('Stream URL:')).map(([, line]) => line),
			['Stream URL: https://cdn.example/fra/720.m3u8?cdn=fra', 'Stream URL: https://cdn.example/deu/360.m3u8?cdn=deu']
		);
		assert.equal(req.calls.filter(({ url }) => url.includes('.m3u8')).length, 0);
		assert.deepEqual(effects, { bin: 0, cdm: 0, download: 0, mux: 0, archive: 0, path: 0, files: 0 });
	});

	await test('ADN subtitle-only preview stops before output paths and subtitle or chapter writes', async () => {
		const service = loadAdn();
		const req = adnRequests();
		service.req = req;
		const result = await service.getEpisode(adnVideo(), adnOptions({ novids: true, chapters: true, dlsubs: ['all'] }));
		assert.equal(result.dryRun, true);
		assert(logs.some(([, line]) => line.includes('Downloading skipped!')));
		assert.equal(
			req.calls.some(({ url }) => url.includes('/master/')),
			false
		);
		assert.equal(effects.path, 0);
		assert.equal(effects.files, 0);
	});

	await test('ADN uses one shortened name through two dubs, mux and archive, and only previews it in dry runs', async () => {
		const expected = '[ADN] 91 [720p]';
		for (const dryRun of [true, false]) {
			const events = [];
			const service = loadAdn(!dryRun, async () => events.push('archive'), {
				'./modules/hls-download': {
					__esModule: true,
					default: class {
						constructor({ output }) {
							events.push(path.basename(output));
						}
						async download() {
							return { ok: true };
						}
					}
				},
				fs: { ...fakeFs(), existsSync: () => true }
			});
			service.cfg.bin = { ffmpeg: 'fixture' };
			const req = adnRequests();
			service.req = { getData: (url, ...args) => (url.includes('.m3u8') ? textResponse('selected') : req.getData(url, ...args)) };
			service.muxStreams = async (files, { output }) => {
				assert.deepEqual(
					Array.from(files, (file) => path.basename(file.path)),
					events
				);
				events.push('mux ' + path.basename(output));
				return true;
			};
			const data = adnVideo();
			data.show.id = 8;
			data.show.title = 'Long series name '.repeat(20);
			const firstLog = logs.length;
			const result = await service.getEpisode(data, adnOptions({ dryRun, dlVideoOnce: true, fileName: '${showTitle} - ${episode} - ${title}', skipsubs: true }));
			assert(result.isOk);
			assert.deepEqual(
				logs.slice(firstLog).filter(([, line]) => line.includes('Filename too long')),
				[['warn', `${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "${expected}".`]]
			);
			assert.deepEqual(events, dryRun ? [] : [expected + '.French.ts', expected + '.German.ts', 'mux ' + expected, 'archive']);
		}
	});

	await test('ADN discovery failure cannot yield a successful preview', async () => {
		const service = loadAdn();
		service.req = adnRequests({ failMaster: true });
		assert.equal(await service.downloadEpisode(adnVideo(), adnOptions()), undefined);
		service.req = adnRequests({ emptyMaster: true });
		assert.equal(await service.downloadEpisode(adnVideo(), adnOptions({ dubLang: ['fra'] })), undefined);
		service.req = adnRequests();
		assert.equal(await service.downloadEpisode(adnVideo(), adnOptions({ dubLang: ['pol'] })), undefined);
		service.req = adnRequests({ emptyStreaming: true });
		assert.equal(await service.downloadEpisode(adnVideo(), adnOptions()), undefined);
	});

	await test('ADN normal mode proceeds to the selected rendition request', async () => {
		const service = loadAdn(true);
		service.cfg.bin = { ffmpeg: '/ffmpeg' };
		const req = adnRequests({ failSelected: true });
		service.req = req;
		const result = await service.downloadEpisode(adnVideo(), adnOptions({ dryRun: false, chapters: false, skipsubs: true, dlsubs: [] }));
		assert.equal(result.error, true);
		assert.equal(req.calls.filter(({ url }) => url.includes('/720.m3u8')).length, 1);
		assert(effects.path > 0);
	});

	assert.deepEqual(crunchyVideoCalls, [], 'Neighbouring providers must never run Crunchyroll video selection');
	output.log(`# ${passed} dry-run provider checks passed`);
} finally {
	await new Promise((resolve, reject) => requireTs('log4js', import.meta.url).shutdown((error) => (error ? reject(error) : resolve())));
	removeFixture(tmp);
}
