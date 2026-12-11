import { DOMParser } from '@xmldom/xmldom';
import { Parser, type Manifest } from 'm3u8-parser';
import { console } from './log';
import { FetchParams, Req } from './module.fetch';
import { LanguageItem } from './module.langsData';
import { MPDParsed, parse, type DashAudioManifestCandidate } from './module.transform-mpd';
import type { MediaRequestObservation } from './hls-download';
import { VIDEO_SELECTION_DEFAULTS } from './module.crunchy-video-catalog';

type Family = 'Current' | 'Legacy 0' | 'Legacy 1';
type LegacyManifestCandidate = { family: Exclude<Family, 'Current'>; url: string };
export type LegacyPlaybackManifest = { url: string; playlistOrigin: string; playbackOrigin: string; contentId: string; assetId: string; accountId?: string };
type Video = MPDParsed[string]['video'][number];
export type Quality = Video & { family: Family; server: string; resolutionText: string };

export function dashAudioQualities(playlists: MPDParsed, ordinal: number, quality: number) {
	const servers = Object.keys(playlists);
	const requested = servers[ordinal - 1];
	const server = requested && playlists[requested].audio.length ? requested : servers.find((name) => playlists[name].audio.length);
	const audios = (server ? playlists[server].audio : [])
		.map((item) => ({ ...item, resolutionText: `${Math.round(item.bandwidth / 1000)} kb/s` }))
		.sort((a, b) => a.bandwidth - b.bandwidth);
	const selected = (quality === 0 ? audios.length : Math.min(quality, audios.length)) - 1;
	return { server, audios, selected };
}

export function formatDashAudioQualities({ server, audios, selected }: ReturnType<typeof dashAudioQualities>, language: string, enabled: boolean) {
	const lines = audios.map((audio, index) => {
		const code = audio.language?.code && audio.language.code !== 'und' ? audio.language.code : language || 'und';
		const marker = enabled && index === selected ? ` <-- Selected\n        Audio Server: ${server}` : '';
		return `    [${index + 1}] ${audio.resolutionText} [A:${code}]${marker}`;
	});
	return `Available Audio Qualities:\n${lines.join('\n')}`;
}

function traceLanguage(language?: string | null) {
	if (!language) return 'unspecified';
	return /^[a-z0-9][a-z0-9_-]{0,34}$/i.test(language) ? language : 'unrecognized';
}

const audioLocalePath = String.raw`/audio/main/([a-z]{4}|[a-z]{2}(?:-[a-z]{2}|-?\d{3}))(?=/|$)`;
const audioPathLocale = new RegExp(audioLocalePath, 'i');
const dashAudioPathLocale = new RegExp('/dash' + audioLocalePath, 'i');

export function dashAudioLanguageGuard(requested: LanguageItem, languages: readonly LanguageItem[], debug: boolean) {
	const normalize = (locale: string) => locale.replace(/-/g, '').toLowerCase();
	const recognized = new Map<string, LanguageItem>();
	for (const language of languages) {
		if (language.cr_locale && language.code !== 'und') recognized.set(normalize(language.cr_locale), language);
	}
	const conflicts = new Set<string>();
	return {
		accepts(address: string) {
			const url = URL.parse(address);
			if (!url || !['http:', 'https:'].includes(url.protocol)) return true;
			const locale = dashAudioPathLocale.exec(url.pathname)?.[1]?.toLowerCase();
			if (!locale) return true;
			const observed = recognized.get(normalize(locale));
			// The registry has two Crunchyroll tags for the same Latin American Spanish dub.
			if (!observed || observed.code === requested.code || (observed.locale === 'es-419' && requested.locale === 'es-419')) return true;
			if (debug) console.debug(`[DEBUG] DASH audio requested=${requested.code} excluded-url-language locale=${locale} (${observed.code}) URL=${traceAudioUrl(address).text}`);
			conflicts.add(locale);
			return false;
		},
		reportConflict() {
			if (!conflicts.size) return false;
			console.error(
				`DASH audio language mismatch for ${requested.name} (${requested.code}). Rejected CDN audio locales ${[...conflicts].join(', ')}. No usable rendition matches --dubLang.`
			);
			return true;
		}
	};
}

function traceAudioUrl(address?: string, groupByDirectory = false) {
	const url = address && URL.parse(address);
	if (!url || !['http:', 'https:'].includes(url.protocol)) return { text: 'unavailable', location: '' };
	url.username = '';
	url.password = '';
	const { pathname } = url;
	const locale = audioPathLocale.exec(pathname)?.[1]?.toLowerCase();
	const path = groupByDirectory ? pathname.slice(0, pathname.lastIndexOf('/') + 1) : pathname;
	return { text: `${url.href} (locale=${locale ?? 'unknown'})`, location: `${url.origin}${path}${url.search}` };
}

export function dashAudioDebugTrace(route: 'Play' | 'offline', requested?: string) {
	const prefix = `[DEBUG] DASH audio ${route} requested=${traceLanguage(requested)}`;
	const lastLocation = new Map<MediaRequestObservation['part'], string>();
	return {
		manifest({ language, bandwidth, decision, baseUrl }: DashAudioManifestCandidate) {
			const rate = Number.isFinite(bandwidth) && bandwidth > 0 ? String(bandwidth) : 'unknown';
			console.debug(`${prefix} manifest MPD=${traceLanguage(language)} bandwidth=${rate} ${decision}${baseUrl ? ' base=' + traceAudioUrl(baseUrl).text : ''}`);
		},
		selection({ audios, selected }: ReturnType<typeof dashAudioQualities>) {
			console.debug(`${prefix} ranked=${audios.length} selected=${selected >= 0 ? selected + 1 : 'none'}`);
			for (const [index, audio] of audios.entries()) {
				const segment = audio.segments[0];
				console.debug(
					`${prefix} candidate=${index + 1}${index === selected ? ' selected' : ''} MPD=${traceLanguage(audio.manifestLanguage)} label=${traceLanguage(audio.language?.code)} bandwidth=${audio.bandwidth} init=${traceAudioUrl(segment?.map?.uri).text} media=${traceAudioUrl(segment?.uri).text}`
				);
			}
		},
		transfer({ part, backend, url, range, response }: MediaRequestObservation) {
			const groupByDirectory = part === 'media' && !range && !response?.redirected;
			const source = traceAudioUrl(url, groupByDirectory);
			const destination = traceAudioUrl(response?.url, groupByDirectory);
			const location = JSON.stringify([backend, source.location, destination.location, response?.status, response?.redirected]);
			if (location === lastLocation.get(part)) return;
			lastLocation.set(part, location);
			const request = `${prefix} ${part} ${backend} ${backend === 'native' ? 'GET' : 'submitted'} ${source.text}${range ? ' range=' + range : ''}`;
			if (backend === 'aria2c') {
				console.debug(`${request} response URL unavailable`);
				return;
			}
			console.debug(`${request} -> ${response ? 'HTTP ' + response.status : 'no response'}${response?.redirected ? ' redirected' : ''} ${destination.text}`);
		}
	};
}

export function selectHlsAudio(manifest: Manifest, variant: NonNullable<Manifest['playlists']>[number] | undefined, requested?: LanguageItem) {
	const groups = manifest.mediaGroups?.AUDIO ?? {};
	const groupId = variant?.attributes.AUDIO;
	const entries = Object.entries(groupId ? (groups[groupId] ?? {}) : {});
	const tags = [requested?.cr_locale, requested?.locale, requested?.code].filter(Boolean).map((tag) => tag!.toLowerCase());
	const matches = entries.filter(([, track]) => typeof track.language === 'string' && tags.includes(track.language.toLowerCase()));
	// Without LANGUAGE, use the playlist default only when no conflicting language is declared.
	const candidates = matches.length ? matches : entries.filter(([, track]) => !track.language || !tags.length);
	const selected = candidates.find(([, track]) => track.default) ?? candidates.find(([, track]) => track.autoselect) ?? candidates[0];
	return { entries, groupId, matches, selected };
}

export function formatHlsAudio(manifest: Manifest, variant: NonNullable<Manifest['playlists']>[number] | undefined, requested?: LanguageItem): string {
	const { entries, groupId, matches, selected } = selectHlsAudio(manifest, variant, requested);
	if (!entries.length) {
		if (groupId) return `Audio: HLS variant references an unavailable audio group (${groupId}).`;
		if (/(?:^|,)\s*(?:mp4a|ac-3|ec-3|opus|flac|alac)(?:[.,]|$)/i.test(variant?.attributes.CODECS ?? ''))
			return 'Audio: carried in the selected HLS variant (no separate audio playlist).';
		return 'Audio: the HLS manifest does not identify an audio rendition for this variant.';
	}
	const lines = entries.map(([name, track], index) => {
		const code = matches.some(([matched]) => matched === name) ? requested?.code : track.language;
		return `    [${index + 1}] ${name} [A:${code || 'und'}] (${track.uri ? 'separate playlist' : 'in-band'})${name === selected?.[0] ? ' <-- Selected' : ''}`;
	});
	if (!selected) lines.push('    The requested audio language is not advertised in this group.');
	return `Available Audio Renditions (HLS):\n${lines.join('\n')}`;
}

export class FairPlayError extends Error {
	constructor() {
		super('AniDL does not support FairPlay DRM.');
	}
}

export function hasFairPlay(body: string): boolean {
	return body.split(/\r?\n/).some((line) => {
		const tag = /^\s*#EXT-X-(?:SESSION-)?KEY:(.*)$/i.exec(line);
		if (!tag) return false;
		for (const attribute of tag[1].matchAll(/(?:^|,)\s*([\w-]+)\s*=\s*(?:"([^"]*)"|([^,]*))/g)) {
			const name = attribute[1].toUpperCase();
			const value = (attribute[2] ?? attribute[3]).trim().toLowerCase();
			if ((name === 'KEYFORMAT' && value === 'com.apple.streamingkeydelivery') || (name === 'URI' && value.startsWith('skd:'))) return true;
		}
		return false;
	});
}

/** Only forward playlists the shared segment downloader can actually decrypt. */
export function assertSupportedHlsEncryption(body: string): void {
	if (hasFairPlay(body)) throw new FairPlayError();
	for (const line of body.split(/\r?\n/)) {
		const keyTag = /^\s*#EXT-X-(SESSION-)?KEY:/i.exec(line);
		if (!keyTag) continue;
		const attrs = line.slice(line.indexOf(':') + 1);
		const method = /(?:^|,)\s*METHOD=([^,]+)/i.exec(attrs)?.[1]?.trim().toUpperCase();
		const format = /(?:^|,)\s*KEYFORMAT=(?:"([^"]+)"|([^,]+))/i.exec(attrs);
		const keyFormat = (format?.[1] ?? format?.[2] ?? 'identity').trim().toLowerCase();
		if (keyTag[1]) throw new Error('HLS session-level encryption is not supported');
		if (method !== 'NONE' && (method !== 'AES-128' || keyFormat !== 'identity')) throw new Error('HLS encryption method or key format is not supported');
		if (method === 'AES-128' && !/(?:^|,)\s*URI=(?:"[^"]+"|[^,\s"]+)/i.test(attrs)) throw new Error('HLS AES-128 key URI is missing');
	}
}

export function parseHlsTransferPlaylist(body: string, playlistUrl: string): Manifest {
	assertSupportedHlsEncryption(body);
	const parser = new Parser();
	parser.push(body);
	parser.end();
	const manifest = parser.manifest;
	if (!/^\s*#EXTM3U(?:\s|$)/.test(body) || !manifest.segments?.length || manifest.playlists?.length || manifest.contentProtection)
		throw new Error('HLS media playlist is missing, invalid or uses unsupported protection');
	const absolute = (uri: string) => {
		if (typeof uri !== 'string' || !uri.trim()) throw new Error('HLS playlist contains an empty URI');
		const resolved = new URL(uri, playlistUrl);
		if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') throw new Error('HLS playlist contains an unsupported URI');
		return resolved.href;
	};
	for (const segment of manifest.segments) {
		segment.uri = absolute(segment.uri);
		if (segment.map) {
			if (segment.key) throw new Error('Encrypted HLS initialization segments are not supported');
			segment.map.uri = absolute(segment.map.uri);
		}
		if (segment.key) {
			if (segment.key.method !== 'AES-128' || !segment.key.uri) throw new Error('HLS segment encryption is not supported');
			segment.key.uri = absolute(segment.key.uri);
		}
	}
	// The segment writer emits one initialization section for the whole track.
	const firstMap = manifest.segments[0].map;
	if (
		manifest.segments.some(
			({ map }) => map?.uri !== firstMap?.uri || map?.byterange?.offset !== firstMap?.byterange?.offset || map?.byterange?.length !== firstMap?.byterange?.length
		)
	)
		throw new Error('The HLS initialization segment changes within this track.');
	return manifest;
}

function staticPlaybackManifest(url: string, playback?: LegacyPlaybackManifest): string | undefined {
	if (playback?.url !== url || !URL.canParse(url)) return;
	const playlist = new URL(url);
	if (
		playlist.protocol !== 'https:' ||
		playlist.origin !== playback.playlistOrigin ||
		playlist.username ||
		playlist.password ||
		playlist.hash ||
		!/^\/playlist\/v1\/manifest\/[^./]+\.[^./]+\.[^./]+\/dash\/manifest\.mpd$/.test(playlist.pathname) ||
		playlist.searchParams.has('downloadGuid') ||
		!/^[A-Za-z0-9_-]+$/.test(playback.contentId) ||
		typeof playback.assetId !== 'string' ||
		!/^[A-Za-z0-9_-]+$/.test(playback.assetId)
	)
		return;

	const guids = playlist.searchParams.getAll('playbackGuid');
	const accounts = playlist.searchParams.getAll('accountid');
	if (guids.length !== 1 || !guids[0].trim() || accounts.length !== 1 || !accounts[0] || accounts[0] !== playback.accountId) return;

	// The playback service can serve the static families with the active play session's query.
	const manifest = new URL(`/v2/manifest/${playback.contentId}/static/majin/${playback.assetId}/clean/cenc/dash/manifest.mpd`, playback.playbackOrigin);
	manifest.searchParams.set('playbackGuid', guids[0]);
	manifest.searchParams.set('accountid', accounts[0]);
	return manifest.href;
}

export function legacyManifestCandidates(url: string, playback?: LegacyPlaybackManifest): LegacyManifestCandidate[] {
	const match = /^(https?:\/\/[^/?#]+)([^?#]*)([?#][\s\S]*)?$/.exec(staticPlaybackManifest(url, playback) ?? url);
	if (!match) return [];
	const clean = /^(.*\/static\/)(?:majin\/)?([^/]+)\/(?:\d+\/)?clean\/(?:cenc\/)?dash\/(.*)$/.exec(match[2]);
	if (!clean) return [];
	return (['Legacy 0', 'Legacy 1'] as const)
		.map((family, index) => ({ family, url: `${match[1]}${clean[1]}${clean[2]}/${index}/clean/dash/${clean[3]}${match[3] || ''}` }))
		.filter((candidate) => candidate.url !== url);
}

export class LegacyManifestRateLimit extends Error {
	constructor(readonly response: Response) {
		super('Legacy manifest rate limited');
	}
}

export async function optionalManifests(
	req: Req,
	currentUrl: string,
	headers: (url: string) => FetchParams,
	language: LanguageItem,
	debug: boolean,
	playback?: LegacyPlaybackManifest
): Promise<{ family: Family; playlists: MPDParsed }[]> {
	const candidates = legacyManifestCandidates(currentUrl, playback);
	if (!candidates.length) return [];

	const controller = new AbortController();
	let limited: Response | undefined;
	const results: ({ family: Family; playlists: MPDParsed } | undefined)[] = [];
	const cutoff = new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
	const timer = setTimeout(() => controller.abort(), VIDEO_SELECTION_DEFAULTS.requestTimeoutMs);
	try {
		const requests = candidates.map(async ({ family, url }, index) => {
			if (controller.signal.aborted) return;
			const observeResponse = (response: Response) => {
				if (response.status !== 429 || controller.signal.aborted) return;
				limited = response;
				if (debug) console.debug(`[DEBUG] ${family} manifest status: 429`);
				controller.abort();
			};
			try {
				if (debug) console.debug(`[DEBUG] ${family} manifest request: ${url}`);
				const response = await req.getData(url, { ...headers(url), quietErrors: true, skipErrorBody: true, signal: controller.signal, onResponse: observeResponse });
				const http = response.res ?? response.error?.res;
				if (http) observeResponse(http);
				if (controller.signal.aborted) return;
				if (debug) console.debug(`[DEBUG] ${family} manifest status: ${http?.status ?? 'request failed'}`);
				if (!response.ok || !response.res) throw new Error('request failed');
				const body = await response.res.text();
				if (controller.signal.aborted) return;
				const fail = (message: string) => {
					throw new Error(message);
				};
				const doc = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(body, 'application/xml');
				if (doc.documentElement?.localName !== 'MPD') throw new Error('not an MPD');
				const playlists = await parse(body, language, url.match(/.*\.urlset\//)?.[0], {
					manifestUrl: url,
					videoOnly: true,
					preserveTrackProtection: true,
					noNetwork: true,
					onSkipped: (reason) => {
						if (debug) console.debug(`[DEBUG] ${family} track excluded: ${reason}`);
					}
				});
				if (controller.signal.aborted) return;
				for (const server of Object.values(playlists)) {
					server.video = server.video.filter((track) => !track.protected || !!track.pssh_wvd || !!track.pssh_prd);
				}
				if (!Object.values(playlists).some((server) => server.video.length)) throw new Error('no usable video tracks (including unresolved SIDX)');
				results[index] = { family, playlists };
				if (debug) console.debug(`[DEBUG] ${family} manifest parsed successfully`);
			} catch (error) {
				if (debug && !controller.signal.aborted) console.debug(`[DEBUG] ${family} manifest excluded: ${String(error)}`);
			}
		});
		await Promise.race([Promise.all(requests), cutoff]);
		if (limited) throw new LegacyManifestRateLimit(limited);
		if (debug && controller.signal.aborted) console.debug('[DEBUG] Legacy manifest checks timed out');
		return results.filter((result): result is NonNullable<typeof result> => !!result);
	} finally {
		clearTimeout(timer);
	}
}

export function videoQualities(current: MPDParsed, optional: { family: Family; playlists: MPDParsed }[], ordinal: number, debug = false, languageCode = 'und'): Quality[] {
	const seen = new Set<string>();
	const videos: Quality[] = [];
	for (const { family, playlists } of [{ family: 'Current' as Family, playlists: current }, ...optional]) {
		const servers = Object.keys(playlists);
		const valid = (item: Video) =>
			!!item.quality &&
			[item.quality.width, item.quality.height, item.bandwidth].every((value) => Number.isFinite(value) && value > 0) &&
			!!item.segments.length &&
			!!item.segments[0].map;
		if (debug && family !== 'Current') {
			for (const name of servers)
				for (const item of playlists[name].video) if (!valid(item)) console.debug(`[DEBUG] ${family} track excluded: invalid video metadata on ${name}`);
		}
		const usable = (name: string) => playlists[name].video.some(valid);
		const requested = servers[ordinal - 1];
		const server = requested && usable(requested) ? requested : servers.find(usable);
		if (!server) continue;
		for (const item of playlists[server].video) {
			if (!valid(item)) continue;
			const identity = JSON.stringify([item.segments.map((segment) => [segment.map, segment.uri, segment.byterange]), item.pssh_wvd, item.pssh_prd]);
			if (seen.has(identity)) continue;
			seen.add(identity);
			videos.push({
				...item,
				family,
				server,
				resolutionText: `${item.quality.width}x${item.quality.height} (${Math.round(item.bandwidth / 1000)} kb/s) [${family === 'Current' ? 'Current M' : 'Legacy M'}] [V:${languageCode}]`
			});
		}
	}
	const rank: Record<Family, number> = { Current: 2, 'Legacy 0': 1, 'Legacy 1': 0 };
	return videos.sort((a, b) => a.quality.height - b.quality.height || a.quality.width - b.quality.width || a.bandwidth - b.bandwidth || rank[a.family] - rank[b.family]);
}
