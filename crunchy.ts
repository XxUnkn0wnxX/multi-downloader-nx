// build-in
import path from 'path';
import fs from 'fs';
import { spawnSync } from 'child_process';
import { AsyncLocalStorage } from 'node:async_hooks';

// package program
import packageJson from './package.json';
import { displayVersion } from './modules/module.fork-display';
import { printAccountDetails } from './modules/module.account-display';

// plugins
import { console } from './modules/log';
import { logDownloadSkipped, logStreamParts, logSubtitleDownload } from './modules/module.download-log';
import streamdl, { M3U8Json } from './modules/hls-download';
import Helper from './modules/module.helper';
import { Parser } from 'm3u8-parser';

// custom modules
import * as fontsData from './modules/module.fontsData';
import * as langsData from './modules/module.langsData';
import * as yamlCfg from './modules/module.cfg-loader';
import * as yargs from './modules/module.app-args';
import Merger, { Font, MergerInput, SubtitleInput } from './modules/module.merger';
import { canDecrypt, getKeysPRD, getKeysWVD, getOfflineKeysWVD, cdm } from './modules/cdm';

// load req
import { domain, api } from './modules/module.api-urls';
import * as reqModule from './modules/module.fetch';
import { CrunchySearch } from './@types/crunchySearch';
import { CrunchyEpisodeList, CrunchyEpisode } from './@types/crunchyEpisodeList';
import {
	CrunchyDownloadOptions,
	CrunchyEpMeta,
	CrunchyMuxOptions,
	CrunchyMultiDownload,
	DownloadedMedia,
	ParseItem,
	SeriesSearch,
	SeriesSearchItem,
	EpisodeVersion
} from './@types/crunchyTypes';
import { ObjectInfo } from './@types/objectInfo';
import parseFileName, { episodeFileName, Variable } from './modules/module.filename';
import { CrunchyStreams, PlaybackData } from './@types/playbackData';
import { downloaded } from './modules/module.downloadArchive';
import parseSelect from './modules/module.parseSelect';
import { AvailableFilenameVars, getDefault } from './modules/module.args';
import { AuthData, AuthResponse, Episode, ResponseBase, SearchData, SearchResponse, SearchResponseItem } from './@types/messageHandler';
import { ServiceClass } from './@types/serviceClassInterface';
import { CrunchyAndroidEpisodes } from './@types/crunchyAndroidEpisodes';
import { parse, type PlaylistItem } from './modules/module.transform-mpd';
import {
	assertSupportedHlsEncryption,
	FairPlayError,
	hasFairPlay,
	dashAudioDebugTrace,
	dashAudioLanguageGuard,
	dashAudioQualities,
	formatDashAudioQualities,
	formatHlsAudio,
	LegacyManifestRateLimit,
	legacyManifestCandidates,
	type LegacyPlaybackManifest,
	optionalManifests,
	parseHlsTransferPlaylist,
	selectHlsAudio,
	videoQualities
} from './modules/module.crunchy-manifests';
import {
	CatalogVideo,
	formatGroupedVideoQualities,
	formatVideoCandidate,
	formatVideoQualityRow,
	inspectVideoManifest,
	rankVideoCandidates,
	timingCompatible,
	scoreVideoTiming,
	VideoTimingScore,
	describeTimingMismatch,
	VideoSource,
	VIDEO_SELECTION_DEFAULTS
} from './modules/module.crunchy-video-catalog';
import {
	boundedRequest,
	chooseCatalogueVideo,
	chooseVideoReplacement,
	chooseHlsDubAudio,
	chooseRequestedVideo,
	embeddedAudioNotice,
	describeDubMismatch,
	discoverVideoCandidates,
	readLimitedManifest,
	strictTimingFailure,
	timingNotices
} from './modules/module.crunchy-video-selection';
import {
	PlaybackRecoveryBudget,
	PlaybackRefusal,
	isPlaybackRefusal,
	concurrentStreamLimit,
	playbackSessions,
	PlaybackSession,
	PlaybackRecoveryState
} from './modules/module.crunchy-playback-recovery';
import { defaultDiscoveryClock, DiscoveryScheduler, retryAfterMs, rateLimitNotice } from './modules/module.crunchy-discovery-scheduler';
import { WorkingIndicator } from './modules/module.working-indicator';
import { crunchyRateScopes, readRateLimit, observeRateLimit, savedRateWait } from './modules/module.account-rate-limits';
import { accountBinding, formatLocalRetryTime, formatPlaybackDuration, observePlaybackWait, readPlaybackWait } from './modules/module.crunchy-playback-status';
import { AndroidObject, CrunchyAndroidObject, CrunchyMVObject } from './@types/crunchyAndroidObject';
import { CrunchyChapters, CrunchyChapter, CrunchyOldChapter } from './@types/crunchyChapters';
import vtt2ass from './modules/module.vtt2ass';
import { CrunchyPlayStream } from './@types/crunchyPlayStreams';
import { CrunchyVideoPlayStreams, CrunchyAudioPlayStreams } from './@types/enums';
import { randomUUID } from 'node:crypto';
import { FetchParams } from './modules/module.fetch';
import { CrunchyTokenInputError, parseCrunchyTokenInput } from './modules/module.crunchy-token';
import {
	webAuthProfile,
	savedWebAuthProfile,
	WEB_PROFILE_INVALID,
	loginWithPhone,
	PHONE_BROWSER_DEVICE_MISSING,
	PHONE_CLIENT_REJECTED,
	PHONE_CLIENT_REQUIRED,
	PHONE_RUNTIME_ERROR,
	PHONE_WEBVIEW_FAILED,
	readCrunchyWebCookies,
	phoneUserAgent,
	refreshPhoneToken,
	type WebAuthProfile,
	WEB_COOKIES_MISSING,
	WEB_WINDOW_FAILED,
	WINDOW_RATE_LIMIT
} from './modules/module.crunchy-phone-auth';
import { cliInvocation, crunchyCliAuthDecision, crunchyLoginInstruction, isWebBrowser, WEB_BROWSER_INVALID, type WebBrowser } from './modules/module.crunchy-cli-auth';
import { CrunchySession, CrunchySessionSlot, crunchySessionSlot } from './modules/module.crunchy-session-store';
import {
	requestDeviceToken,
	validDeviceToken,
	DEVICE_NAME,
	DEVICE_TYPE,
	DEVICE_USER_AGENT,
	deviceAuthAttempt,
	deviceCountdownOutput,
	deviceFallbackEligible,
	deviceErrorDetails,
	classifyOAuthError,
	validBasicClient,
	CR_BASIC_REQUIRED,
	CR_BASIC_REJECTED,
	CR_WEB_BASIC_REQUIRED,
	CR_WEB_BASIC_REJECTED
} from './modules/module.crunchy-device-auth';

function authTransportNotice(error: unknown): string | undefined {
	return error instanceof Error && error.name === 'AuthHttp2RequiredError' ? error.message : undefined;
}

const clientSettingsNotice = (error: unknown): string | undefined => {
	const message = error && typeof error === 'object' && 'message' in error ? error.message : undefined;
	return typeof message === 'string' &&
		[PHONE_CLIENT_REQUIRED, PHONE_CLIENT_REJECTED, CR_BASIC_REQUIRED, CR_BASIC_REJECTED, CR_WEB_BASIC_REQUIRED, CR_WEB_BASIC_REJECTED, WEB_PROFILE_INVALID].includes(message)
		? message
		: undefined;
};

type VideoEndpoint = keyof typeof CrunchyVideoPlayStreams;
type PlaybackRole = 'Video' | 'Audio' | 'Subtitle metadata';

function skipReason(options: CrunchyDownloadOptions, name: keyof CrunchyDownloadOptions, value?: string): string {
	return options.configuredSkipOptions?.includes(name) ? `(config: ${name}=${value ?? 'true'})` : `(--${name}${value ? ' ' + value : ''})`;
}
type PlaybackAuthFailure = 'invalid' | 'unavailable' | 'account' | 'playback-rejected';
type PlaybackSessionCheck = { session: CrunchySession; verifiedAccountId?: string } | { failure: PlaybackAuthFailure } | { clientSettingsNotice: string };
type SavedAuthStatus = {
	message: string;
	session?: CrunchySession;
	accountId?: string;
	refresh?: true;
	failure?: 'invalid' | 'account';
	rateLimited?: true;
	clientSettingsNotice?: string;
};
type RefreshOutcome = boolean | 'sign-in-pending';
const statusAuthNotices = new AsyncLocalStorage<Set<string>>();
type RefreshOptions = {
	onSignInPending?: () => void;
	onRejected?: () => void;
	onRequest?: () => void;
	onResponse?: FetchParams['onResponse'];
	onProfile?: (status: SavedAuthStatus) => void;
	showProfile?: boolean;
	onRetryableDeviceFailure?: () => void;
	requireSaved?: boolean;
	expectedAccountId?: string;
	signal?: AbortSignal;
};
function hlsQualities(body: string, manifestUrl: string, serverOrdinal: number) {
	const parser = new Parser();
	parser.push(body);
	parser.end();
	const master = parser.manifest;
	const candidates = (master.playlists ?? []).map((variant) => {
		const uri = new URL(variant.uri, manifestUrl);
		const cdn = uri.searchParams.get('cdn');
		const { RESOLUTION, BANDWIDTH = 0, CODECS } = variant.attributes;
		const dim = RESOLUTION ? `${RESOLUTION.width}x${RESOLUTION.height}` : 'Unknown resolution';
		return {
			variant,
			uri: uri.href,
			server: cdn ? `${uri.hostname} (${cdn})` : uri.hostname,
			dim,
			str: `${dim} (${Math.round(BANDWIDTH / 1000)} kb/s)`,
			bandwidth: BANDWIDTH,
			RESOLUTION,
			CODECS
		};
	});
	const servers = [...new Set(candidates.map((item) => item.server))];
	const server = servers[serverOrdinal - 1] ?? servers[0];
	// Keep the provider's order for equal resolutions so existing quality indices remain stable.
	const qualities = candidates.filter((item) => item.server === server).sort((a, b) => (a.RESOLUTION?.width ?? 0) - (b.RESOLUTION?.width ?? 0));
	return { master, servers, server, qualities };
}

function selectHlsQuality(master: ReturnType<typeof hlsQualities>, quality: number, previous?: Pick<CatalogVideo, 'height' | 'bandwidth'>) {
	const choices = master.qualities;
	if (previous) {
		let closest: (typeof choices)[number] | undefined;
		for (const item of choices) {
			if (item.RESOLUTION?.height === previous.height && (!closest || Math.abs(item.bandwidth - previous.bandwidth) < Math.abs(closest.bandwidth - previous.bandwidth)))
				closest = item;
		}
		return closest;
	}
	if (quality !== 0) return choices[Math.min(quality, choices.length) - 1];
	// Numbered entries keep their displayed order, even when equal-size variants arrive in descending bitrate order.
	let best = choices[0];
	for (const item of choices) {
		const rank =
			(item.RESOLUTION?.height ?? 0) - (best.RESOLUTION?.height ?? 0) || (item.RESOLUTION?.width ?? 0) - (best.RESOLUTION?.width ?? 0) || item.bandwidth - best.bandwidth;
		if (rank > 0) best = item;
	}
	return best;
}

type HlsQuality = ReturnType<typeof hlsQualities>['qualities'][number];

function hlsVideoIdentity(quality: HlsQuality) {
	return JSON.stringify([
		quality.server,
		new URL(quality.uri).pathname,
		quality.RESOLUTION?.width,
		quality.RESOLUTION?.height,
		quality.bandwidth,
		quality.CODECS,
		quality.variant.attributes.AUDIO
	]);
}

function showHlsSelection(body: string, url: string, server: number, quality: number, previous?: Pick<CatalogVideo, 'height' | 'bandwidth'>) {
	try {
		const selected = selectHlsQuality(hlsQualities(body, url, server), quality, previous);
		if (selected) {
			console.info(`Selected quality: ${selected.str}`);
			console.info('Stream URL:', selected.uri);
		}
	} catch {
		// A malformed variant cannot supply a quality. The caller still reports the protected playlist itself.
	}
}

function reportFairPlay(role: string, playlistUrl: string) {
	// Diagnostic stop after rendition selection: keep the playlist URL available for inspection, before licensing or segment downloads.
	console.info('Playlist URL:', playlistUrl);
	console.error(`HLS ${role.toLowerCase()} playlist. ${new FairPlayError().message}`);
}

function previewHlsAudio(body: string, manifestUrl: string, serverOrdinal: number, quality: number, language?: langsData.LanguageItem) {
	const parsed = hlsQualities(body, manifestUrl, serverOrdinal);
	return formatHlsAudio(parsed.master, selectHlsQuality(parsed, quality)?.variant, language);
}

function hlsAudioLocation(
	master: ReturnType<typeof hlsQualities>,
	variant: ReturnType<typeof selectHlsQuality>,
	url: string,
	language?: langsData.LanguageItem,
	reuseMain?: boolean
) {
	const selection = selectHlsAudio(master.master, variant?.variant, language);
	const declared = !selection.groupId && /(?:^|,)\s*(?:mp4a|ac-3|ec-3|opus|flac|alac)(?:[.,]|$)/i.test(variant?.CODECS ?? '');
	// A URI can point back to this variant, or to a different advertised video-bearing playlist.
	const advertised = new Set(
		(master.master.playlists ?? [])
			.filter(({ attributes }) => attributes.RESOLUTION || /(?:^|,)\s*(?:avc[13]|hvc1|hev1|vp09|av01|dvhe|dvh1)(?:[.,]|$)/i.test(attributes.CODECS ?? ''))
			.map((item) => new URL(item.uri, url).href)
	);
	const identify = (uri: string) => {
		const href = URL.canParse(uri, url) ? new URL(uri, url).href : undefined;
		if (reuseMain && href && href === variant?.uri) return 'main';
		return href && (href === variant?.uri || advertised.has(href)) ? 'extra' : 'separate';
	};
	const decision = reuseMain === undefined ? undefined : chooseHlsDubAudio(selection, declared, reuseMain, identify);
	const selected = decision?.selected ?? selection.selected;
	const uri = selected?.[1].uri;
	const href = uri ? new URL(uri, url).href : undefined;
	const inBand = decision ? decision.kind === 'main' || decision.kind === 'extra' : (!!selected && !uri) || declared;
	// Reflect the actual selected rendition without changing the shared manifest or formatter.
	let display = master.master;
	if (decision && selected && selection.groupId && (selected !== selection.selected || (inBand && uri))) {
		const entries = selection.entries.map(([name, track]) => [name, { ...track, default: name === selected[0], uri: name === selected[0] && inBand ? undefined : track.uri }]);
		display = { ...display, mediaGroups: { ...display.mediaGroups, AUDIO: { [selection.groupId]: Object.fromEntries(entries) } } };
	}
	return {
		selection,
		inBand,
		url: href ?? (inBand ? variant?.uri : undefined),
		embeddedAudio: decision?.kind === 'extra',
		description: formatHlsAudio(display, variant?.variant, language)
	};
}

type PreviewSegment = { uri: string; map?: { uri: string } };

function hasUsableDashProtection(track: Pick<PlaylistItem, 'protected' | 'pssh_wvd' | 'pssh_prd'>, system?: typeof cdm) {
	if (!track.protected && !track.pssh_wvd && !track.pssh_prd) return true;
	if (system === 'widevine') return !!track.pssh_wvd;
	if (system === 'playready') return !!track.pssh_prd;
	return !!(track.pssh_wvd || track.pssh_prd);
}

function previewSegmentDownload(kind: 'video' | 'audio', segments: readonly PreviewSegment[], partSize: number, sharesTransfer = false) {
	const first = segments[0];
	if (!first) return;
	const role = kind === 'video' ? 'Video' : 'Audio';
	if (first.map?.uri) console.info(`${role} initialization URL:`, first.map.uri);
	if (first.uri) console.info(`${role} first media segment URL:`, first.uri);
	if (!sharesTransfer) {
		logStreamParts(kind, segments.length, partSize);
		logDownloadSkipped();
	}
}

function videoSourceName(source: VideoSource) {
	return langsData.languages.find((lang) => lang.cr_locale === source.locale)?.name ?? source.locale;
}

function subtitleKind(isCC: boolean, isSigns: boolean) {
	return isCC ? 'Caption' : isSigns ? 'Signs' : 'Subtitle';
}

const sessionAccountId = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const playbackSignIns = {
	androidtv: { session: 'Android TV', command: '--device androidtv' },
	android: { session: 'Android phone', command: '--device android' },
	web: { session: 'web', command: '--token' }
} as const;
type PlaybackSlot = keyof typeof playbackSignIns;

function playbackSlot(endpoint: VideoEndpoint): PlaybackSlot {
	return endpoint === 'androidtv' ? 'androidtv' : endpoint === 'android' || endpoint === 'androidtab' ? 'android' : 'web';
}

const playbackAuthHint = 'Check your saved sign-ins with --check-auth.';

function reportPlaybackAuthError(message: string): void {
	console.error(`${message}\n${playbackAuthHint}`);
}

function playbackAuthError(role: PlaybackRole, endpoint: VideoEndpoint, failure: PlaybackAuthFailure, action = 'playback'): void {
	const prefix = `${role} endpoint "${endpoint}"`;
	const { session, command } = playbackSignIns[playbackSlot(endpoint)];
	if (failure === 'playback-rejected') {
		reportPlaybackAuthError(`${prefix} rejected the access token during ${action}.`);
		return;
	}
	if (failure === 'unavailable') {
		reportPlaybackAuthError(`${prefix} could not verify the saved session. Retry later.`);
		return;
	}
	const reason =
		failure === 'account' ? 'requires a session for the active Crunchyroll account. Sign in using the same account.' : `has no valid ${session} session. Sign in first.`;
	reportPlaybackAuthError(`${prefix} ${reason}\n${crunchyLoginInstruction(command)}\nWhen AniDL confirms you’re signed in, run your download command again.`);
}

async function playbackCredentialsRejected(response?: Response, offlineDebug = false): Promise<boolean> {
	if (response?.status === 401) return true;
	if (!response || (response.status !== 400 && response.status !== 403)) return false;
	try {
		const body = JSON.parse(await readLimitedManifest(response));
		const code = body?.error?.code ?? body?.errors?.[0]?.code ?? body?.code ?? body?.error;
		if (offlineDebug && (typeof code === 'number' || (typeof code === 'string' && /^\d{1,12}$/.test(code)))) {
			console.debug(`Offline acquisition provider error code: ${code}`);
		}
		return code === 40016 || code === '40016';
	} catch {
		return false;
	}
}

type PlaybackAuth = {
	endpoint: VideoEndpoint;
	session: CrunchySession;
	slot: CrunchySessionSlot;
	origin: string;
	prefix: string;
	verifiedAccountId?: string;
};
const playbackAccountId = (auth: PlaybackAuth): string | undefined => sessionAccountId(auth.session.account_id) ?? auth.verifiedAccountId;
type ManifestFormat = 'DASH' | 'HLS';
function dashPlaybackRoute(auth: PlaybackAuth): string | undefined {
	if (auth.slot === 'legacy') return;
	return auth.endpoint === 'web' ? `web/${savedWebAuthProfile(auth.session).browser}` : auth.endpoint;
}

function manifestFormat(body: string): ManifestFormat | undefined {
	let start = body.trimStart();
	if (/^#EXTM3U(?:\s|$)/.test(start)) return 'HLS';
	while (start.startsWith('<?') || start.startsWith('<!--')) {
		const terminator = start.startsWith('<?') ? '?>' : '-->';
		const end = start.indexOf(terminator, 2);
		if (end < 0) return;
		start = start.slice(end + terminator.length).trimStart();
	}
	if (/^<(?:[\w.-]+:)?MPD(?=[\s/>])/.test(start)) return 'DASH';
}

function acceptsPlaybackFormat(route: string, actual: ManifestFormat | undefined, role: PlaybackRole | 'Video + audio', mode: 'preview' | 'download' | 'offline'): boolean {
	if (actual === 'DASH') return true;
	if (actual === 'HLS') {
		console.info(`[Notice] ${route}: expected DASH, using HLS (${role.toLowerCase()}).`);
		return true;
	}
	const mismatch = `${role} route ${route} expected DASH but received an unrecognized manifest.`;
	if (mode === 'offline') console.error(`${mismatch} The offline manifest format is not supported.`);
	else console.error(mismatch);
	return false;
}

type HlsTransferTrack = { kind: 'video' | 'audio'; url: string; owner: PlaybackAuth; combined?: boolean; verifyAudio?: boolean; embeddedAudio?: boolean };
// Discovery closes its lease before any preview reuses these metadata. No live token is retained here.
type ReturnedHlsPreview = {
	guid: string;
	owner: PlaybackAuth;
	stream: CrunchyPlayStream;
	body: string;
	previousQuality?: Pick<CatalogVideo, 'height' | 'bandwidth'>;
	offlineResolution?: number;
};

type OfflineLease = {
	contentId: string;
	accountId: string;
	deviceId: string;
	token: string;
	manifestUrl: string;
	stream: CrunchyPlayStream;
	close: () => Promise<boolean>;
};
// Phone app choices plus the 1080p route observed in the offline research.
const OFFLINE_RESOLUTIONS = [360, 480, 720, 1080] as const;
class OfflineAcquisitionError extends Error {
	constructor(
		readonly status?: number,
		readonly authRejected = false,
		reason?: string
	) {
		super(
			reason ??
				(authRejected
					? 'Offline acquisition rejected the saved access token'
					: status === 429
						? 'Offline acquisition rate limited (offline HTTP 429)'
						: status !== undefined
							? `Offline acquisition returned HTTP ${status}`
							: 'Offline acquisition failed or outcome is unknown')
		);
	}
}
type OfflineEligibility =
	| { kind: 'offline'; owner: PlaybackAuth; acquire: (contentId: string, resolution: number, signal?: AbortSignal) => Promise<OfflineLease> }
	| { kind: 'streaming'; reason: 'hardsub' | 'device' | 'identity' | 'entitlement' }
	| { kind: 'unavailable'; status?: number };
type EpisodeMedia = DownloadedMedia & { sourceGuid?: string; embeddedAudio?: boolean };
type EpisodeVideo = {
	requested: Map<string, VideoSource>;
	allDubs: boolean;
	main?: {
		guid: string;
		format: ManifestFormat;
		family: CatalogVideo['family'];
		identity: string;
		owner: string;
		height: number;
		bandwidth: number;
		started: boolean;
		duration?: number;
	};
	owners: Map<PlaybackAuth, string>;
	embedded: Set<string>;
	requestedVideo?: string;
	hlsVariants?: Map<string, string>;
	mixedDash?: GlobalVideoPass & { rows: CatalogVideo[] };
	previews?: Map<string, ReturnedHlsPreview>;
};

function playbackOwnerIdentity(owner: PlaybackAuth): string {
	return JSON.stringify([owner.slot, owner.origin, owner.endpoint, playbackAccountId(owner), owner.session.device_id]);
}

function confirmEpisodeOwner(episode: EpisodeVideo | undefined, owner: PlaybackAuth, role: PlaybackRole) {
	if (!episode) return true;
	const identity = playbackOwnerIdentity(owner);
	const acquired = episode.owners.get(owner);
	if (acquired && acquired !== identity) {
		console.error(`${role} playback owner changed.`);
		return false;
	}
	episode.owners.set(owner, identity);
	return true;
}

function lockEpisodeVideo(episode: EpisodeVideo | undefined, main: Omit<NonNullable<EpisodeVideo['main']>, 'started'>) {
	if (!episode) return true;
	if (episode.main) {
		console.error('The main video has already been selected for this episode.');
		return false;
	}
	episode.main = { ...main, started: false };
	return true;
}

function startEpisodeVideo(episode: EpisodeVideo | undefined, guid: string, owner: PlaybackAuth) {
	if (!episode) return true;
	const main = episode.main;
	if (!main || main.started || main.guid !== guid || main.owner !== playbackOwnerIdentity(owner)) {
		console.error('The selected video or playback owner changed before transfer.');
		return false;
	}
	main.started = true;
	return true;
}

function completeEpisodeMedia(episode: EpisodeVideo, files: EpisodeMedia[]) {
	const expected = new Map(episode.requested);
	const paths = new Set<string>();
	let videos = 0;
	for (const file of files) {
		if (file.type !== 'Video' && file.type !== 'Audio') continue;
		const video = file.type === 'Video' && !file.embeddedAudio;
		const audio = file.type === 'Audio' || file.layout === 'combined';
		const lang = file.muxLang ?? file.lang;
		const label = video ? 'video' : `${lang.name} (${lang.code}) audio`;
		if (!file.path || paths.has(file.path) || !fs.existsSync(file.path) || !usableMediaFile(file.path)) {
			console.error(`Missing, empty or duplicate ${label} output.`);
			return false;
		}
		paths.add(file.path);
		if (video && (++videos !== 1 || file.sourceGuid !== episode.main?.guid || !episode.main?.started)) {
			console.error('Unexpected video output for the selected episode.');
			return false;
		}
		if (audio) {
			const requested = file.sourceGuid && expected.get(file.sourceGuid);
			if (!requested || requested.locale !== lang.cr_locale || requested.languageCode !== lang.code) {
				console.error(`Unexpected or duplicate ${label} output.`);
				return false;
			}
			expected.delete(requested.guid);
		}
	}
	if (videos !== 1) console.error('The selected video output is missing.');
	for (const source of expected.values()) console.error(`Missing selected audio: ${videoSourceName(source)} (${source.languageCode}).`);
	return videos === 1 && !expected.size;
}

function usableMediaFile(file: string) {
	try {
		const stat = fs.statSync(file);
		return stat.isFile() && stat.size > 0;
	} catch {
		return false;
	}
}

function filenameCaptionTag(options: CrunchyDownloadOptions) {
	const skipByLanguage = options.dlsubs?.includes('none') && !options.dlsubs.includes('all');
	return options.CC !== false && !options.nosubs && !options.skipsubs && options.hslang === 'none' && !skipByLanguage ? options.ccTag : undefined;
}

type PlaybackRouting = {
	output?: { id: string; ccTag?: string; dubs: CrunchyEpMeta['data']; names?: ReturnType<typeof episodeFileName> };
	episode?: EpisodeVideo;
	video: PlaybackAuth;
	audio: PlaybackAuth;
	checkOffline: (hardsub: string, signal?: AbortSignal) => Promise<OfflineEligibility>;
	offline?: Extract<OfflineEligibility, { kind: 'offline' }> & { controller: AbortController };
};
type PlaybackSelection = Pick<CrunchyDownloadOptions, 'cstream' | 'vstream' | 'astream' | 'novids' | 'noaudio' | 'hslang' | 'offlineLic'>;
type CrunchyLanguageMetadata = {
	audio_locale?: string;
	versions?: { audio_locale: string }[] | null;
	subtitle_locales?: string[];
	available_offline?: boolean;
};

function nextSeasonSelector(episode: string, width: number, labels: { ep: number[]; sp: number }) {
	const number = parseInt(episode, 10);
	if (!/^\d+$/.test(episode) || labels.ep.includes(number)) return 'S' + String(++labels.sp).padStart(width, '0');
	labels.ep.push(number);
	return String(number).padStart(width, '0');
}

type GlobalVideoPass = {
	kind: 'video' | 'audio';
	selected: CatalogVideo;
	references: CatalogVideo[];
	ignoreTiming: boolean;
	requestedName?: string;
	selectionLost?: boolean;
	replacementReason?: string;
	allowTimingExceptions?: boolean;
	score?: VideoTimingScore;
	returnedHls?: ReturnedHlsPreview;
	cleanupFailed?: boolean;
	noRetry?: boolean;
	bypassSync?: boolean;
	forceWarning?: boolean;
	onSelectionConfirmed?: (entry: CatalogVideo) => void;
};

export type sxItem = {
	language: langsData.LanguageItem;
	path: string;
	file: string;
	title: string;
	fonts: Font[];
};

export default class Crunchy implements ServiceClass {
	public cfg: yamlCfg.ConfigObject;
	public locale: string;
	private token: Record<string, any>;
	private req: reqModule.Req;
	private refreshInFlight?: Promise<RefreshOutcome>;
	private signedCms?: Record<string, string>;
	private verifiedLegacyAccount?: { accessToken: string; deviceId?: string; accountId: string };
	private experimentalNoticeShown = false;
	private temporarySignIn = false;

	private get signInSessionNotice(): string {
		return this.temporarySignIn ? 'Temporary session. Saved sign-ins were preserved.' : 'Session saved.';
	}

	constructor(
		private debug = false,
		private readonly commandRecovery?: PlaybackRecoveryBudget,
		readOnly = false
	) {
		this.cfg = yamlCfg.loadCfg(readOnly);
		this.token = yamlCfg.loadCRToken();
		this.req = new reqModule.Req(readOnly, 'crunchy');
		this.locale = 'en-US';
	}

	public checkToken(): boolean {
		return Object.keys(this.signedCms ?? {}).length > 0;
	}

	/** Explicit account playback reset; the limit is a client safety bound. */
	private async resetPlaybackSessions(
		headers: FetchParams,
		context?: {
			checkOnly?: boolean;
			snapshot?: PlaybackSession[];
			availableBelow?: number;
			budget?: PlaybackRecoveryBudget;
			signal?: AbortSignal;
			timeoutMs?: number;
			phase?: (label: string) => void;
			dispatch?: () => Promise<void>;
		}
	): Promise<{ ok: boolean; closed: number; remaining?: number; reason?: string }> {
		const controller = new AbortController();
		const onSignal = () => controller.abort();
		if (context?.signal?.aborted) controller.abort();
		context?.signal?.addEventListener('abort', onSignal, { once: true });
		const cli = process.env.isGUI !== 'true';
		const indicator = context?.phase
			? undefined
			: new WorkingIndicator(
					cli && !this.debug && !this.req.argv?.debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb',
					process.stdout,
					'Clearing playback sessions…'
				);
		if (cli) {
			process.on('SIGINT', onSignal);
			process.on('SIGTERM', onSignal);
		}
		indicator?.start();
		const phase = (label: string) => {
			indicator?.phase(label);
			context?.phase?.(label);
		};
		phase(context?.checkOnly ? 'Checking remaining sessions…' : 'Clearing playback sessions…');
		let closed = 0;
		const check = (signal: AbortSignal) => {
			if (signal.aborted) throw new Error('reset cancelled or timed out');
		};
		try {
			return await boundedRequest(
				async (signal) => {
					const list = async () => {
						check(signal);
						await context?.dispatch?.();
						check(signal);
						const response = await this.req.getData(api.streaming_sessions, { ...headers, signal, traceHttp: true });
						check(signal);
						if (!response.ok || !response.res) throw new Error('session list failed');
						let data: { items?: unknown };
						try {
							data = (await response.res.json()) as { items?: unknown };
						} catch {
							check(signal);
							throw new Error('invalid session list');
						}
						check(signal);
						const sessions = playbackSessions(data);
						if (!sessions) throw new Error('invalid session list');
						return sessions;
					};
					const sessions = context?.snapshot ?? (await list());
					if (context?.checkOnly) return { ok: sessions.length === 0, closed, remaining: sessions.length };
					for (const item of sessions) {
						check(signal);
						await context?.dispatch?.();
						check(signal);
						if (context?.budget) context.budget.used = true;
						const response = await this.req.getData(`${domain.cr_playback}/v1/token/${encodeURIComponent(item.contentId)}/${encodeURIComponent(item.token)}`, {
							...headers,
							traceHttp: true,
							method: 'DELETE',
							signal
						});
						check(signal);
						if (!response.ok || (response.res?.status !== 200 && response.res?.status !== 204)) throw new Error('session deletion failed');
						closed++;
					}
					phase('Checking remaining sessions…');
					const remaining = (await list()).length;
					return { ok: context?.availableBelow === undefined ? remaining === 0 : remaining < context.availableBelow, closed, remaining };
				},
				undefined,
				controller.signal,
				context?.timeoutMs
			);
		} catch (error) {
			const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : '';
			const reason = controller.signal.aborted
				? 'session reset cancelled'
				: message === 'request deadline exceeded'
					? 'session reset timed out'
					: ['session list failed', 'invalid session list', 'session list exceeds reset limit', 'session deletion failed'].includes(message)
						? message
						: 'session reset failed';
			return { ok: false, closed, reason };
		} finally {
			indicator?.stop();
			context?.signal?.removeEventListener('abort', onSignal);
			if (cli) {
				process.removeListener('SIGINT', onSignal);
				process.removeListener('SIGTERM', onSignal);
			}
		}
	}

	private async inspectPlaybackCapacity(
		headers: FetchParams,
		scheduler: DiscoveryScheduler,
		signal: AbortSignal | undefined,
		state: PlaybackRecoveryState,
		pollUntil?: number
	): Promise<{ limit?: number; sessions?: PlaybackSession[] }> {
		try {
			const getJson = async (url: string) => {
				await scheduler.dispatch(false, pollUntil);
				const pollRemaining = pollUntil === undefined ? Infinity : pollUntil - scheduler.clock.now();
				if (pollRemaining <= 0) throw new Error('playback slot wait timed out');
				return boundedRequest(
					async (requestSignal) => {
						const result = await this.req.getData(url, { ...headers, signal: requestSignal, traceHttp: true });
						if (!result.ok || !result.res || result.error) throw new Error('capacity request failed');
						return result.res.json();
					},
					undefined,
					signal,
					Math.min(scheduler.remaining(), pollRemaining)
				);
			};
			const binding = String((headers.headers as Record<string, string>)?.Authorization ?? '');
			let limit = state.capacityCache?.binding === binding ? state.capacityCache.limit : undefined;
			if (limit === undefined) {
				const me = (await getJson(api.me)) as { external_id?: unknown };
				if (!me || typeof me.external_id !== 'string' || !me.external_id.trim()) return {};
				const benefits = await getJson(api.subscription_benefits(me.external_id));
				limit = concurrentStreamLimit(benefits);
				if (limit === undefined) return {};
				state.capacityCache = { binding, limit };
			}
			const sessions = playbackSessions(await getJson(api.streaming_sessions));
			return sessions ? { limit, sessions } : {};
		} catch {
			scheduler.check();
			if (signal?.aborted) throw new Error('playback recovery cancelled');
			return {};
		}
	}

	private async resolvePlaybackCapacity(
		headers: FetchParams,
		scheduler: DiscoveryScheduler,
		signal: AbortSignal | undefined,
		state: PlaybackRecoveryState,
		indicator: WorkingIndicator,
		refusal?: { headers: Headers; ordinal: number; at: number; wall: number; track: 'video' | 'audio' },
		allowClear = true
	): Promise<boolean> {
		try {
			indicator.phase('Checking remaining sessions…');
			let capacity = await this.inspectPlaybackCapacity(headers, scheduler, signal, state);
			let didReset = false;
			let polled = false;
			const full = capacity.limit !== undefined && !!capacity.sessions && capacity.sessions.length >= capacity.limit;
			const canClear = state.permitClear && !state.budget.used && allowClear;
			if (this.debug || this.req.argv?.debug) {
				const stage = refusal ? `${refusal.track} retry ${refusal.ordinal}` : 'preflight';
				const action = full ? (canClear ? 'clearing listed sessions' : 'waiting for a slot') : 'no reset';
				console.debug(`[DEBUG] TSD ${stage}: ${capacity.sessions?.length ?? 'unknown'}/${capacity.limit ?? 'unknown'} active; ${action}.`);
			}
			if (refusal && state.permitClear && (state.owned || full)) scheduler.serverDelayAvailable(refusal.headers, refusal.at, refusal.wall);
			if (capacity.limit !== undefined && capacity.sessions && capacity.sessions.length >= capacity.limit) {
				if (canClear) {
					const result = await this.resetPlaybackSessions(headers, {
						snapshot: capacity.sessions,
						availableBelow: capacity.limit,
						budget: state.budget,
						signal,
						timeoutMs: scheduler.remaining(),
						phase: (label) => indicator.phase(label),
						dispatch: () => scheduler.dispatch()
					});
					state.resetPerformed ||= state.budget.used;
					if (!result.ok) {
						console.error(`Playback recovery stopped: ${result.reason ?? 'sessions remain'}`);
						return false;
					}
					didReset = true;
					state.owned = true;
				} else {
					if (state.permitClear) state.owned = true;
					const slotDeadline = (scheduler.getWindow().slotDeadline ??= scheduler.clock.now() + 60000);
					polled = true;
					while (capacity.limit !== undefined && capacity.sessions && capacity.sessions.length >= capacity.limit) {
						const remaining = slotDeadline - scheduler.clock.now();
						if (remaining <= 0) {
							console.error('Playback slot wait timed out.');
							return false;
						}
						indicator.slot(capacity.sessions.length, capacity.limit, remaining);
						await scheduler.playbackSleep(Math.min(5000, remaining));
						if (scheduler.clock.now() >= slotDeadline) {
							console.error('Playback slot wait timed out.');
							return false;
						}
						capacity = await this.inspectPlaybackCapacity(headers, scheduler, signal, state, slotDeadline);
						if (scheduler.clock.now() >= slotDeadline) {
							console.error('Playback slot wait timed out.');
							return false;
						}
					}
				}
			}
			if (!refusal && state.permitClear && polled && (capacity.limit === undefined || !capacity.sessions || capacity.sessions.length >= capacity.limit)) {
				console.error('Playback recovery stopped: unable to verify available capacity');
				return false;
			}
			if (refusal) {
				const recovered = didReset || (polled && capacity.limit !== undefined && capacity.sessions && capacity.sessions.length < capacity.limit);
				if (state.owned) {
					state.ordinal = state.ownedOrdinal = (state.ownedOrdinal ?? 0) + 1;
					if (state.ordinal > 2 || (state.resetPerformed && refusal.ordinal > 2)) return false;
					const serverWait = scheduler.serverDelayAvailable(refusal.headers, refusal.at, refusal.wall);
					if (!recovered && !serverWait) return false;
					await scheduler.waitServerDelay(refusal.headers, refusal.at, refusal.wall);
				} else if (recovered) await scheduler.waitServerDelay(refusal.headers, refusal.at, refusal.wall);
				else await scheduler.waitPlayback(refusal.headers, refusal.ordinal, refusal.at, refusal.wall);
			}
			return true;
		} catch (error) {
			console.error(`Playback recovery stopped: ${String(error).replace(/^Error: /, '')}`);
			return false;
		} finally {
			indicator.phase('Discovering video qualities');
		}
	}

	private playbackRateNotice(alreadyReset: boolean, clearingUnavailable = false): void {
		console.warn(
			alreadyReset
				? 'Rate limit (429) persists after session reset. Wait and try again.'
				: clearingUnavailable
					? 'Rate limited (429). Wait and try again.'
					: 'Rate limited (429). Wait, or try --tsd to clear playback sessions without logging out; this may not clear the limit.'
		);
	}

	private rateLimitDirectory(): string {
		return yamlCfg.cfgDir ?? this.cfg?.dir?.config ?? '';
	}

	private async playbackStatus(debug: boolean): Promise<boolean> {
		if (!this.token.refresh_token) {
			console.error('Login required to check Crunchyroll playback status.');
			return false;
		}
		const directory = this.rateLimitDirectory();
		const original = this.token;
		const owner = sessionAccountId(original.account_id);
		const loadSaved = (identity: string | undefined) => new Map(crunchyRateScopes.map((scope) => [scope, readRateLimit(directory, identity, { provider: 'cr', scope })]));
		let saved = loadSaved(owner);
		const printedAuthNotices = new Set<string>();
		const showSaved = (identity: string | undefined) => {
			for (const [scope, record] of saved) {
				if (record && !printedAuthNotices.has(`${scope}:${identity}`))
					console.info(`Last ${scope} HTTP 429: ${new Date(record.observed).toLocaleString()} (local), ${savedRateWait(record) ?? 'Retry-After unknown'}.`);
			}
			if (!identity) {
				console.info('Playback wait history is unavailable because the active account could not be verified.');
				return;
			}
			const record = readPlaybackWait(directory, accountBinding(identity));
			if (record) {
				const remaining = Math.max(0, record.deadline - Date.now());
				console.info(
					remaining
						? `Last observed playback wait: ${formatPlaybackDuration(remaining)} remaining. Earliest suggested retry (local time): ${formatLocalRetryTime(record.deadline)}. Current playback is unverified.`
						: 'Last observed playback wait elapsed; current playback is unverified.'
				);
			} else console.info('No recorded playback wait; current playback is unverified.');
		};
		if (!(await statusAuthNotices.run(printedAuthNotices, () => this.refreshToken(true, true)))) {
			// A refresh can install a confirmed session before CMS authorization fails.
			const current = this.token;
			const deviceId = original.device_id;
			const sameDevice = typeof deviceId === 'string' && !!deviceId.trim() && current.device_id === deviceId;
			const renewedOwner = !owner && sameDevice && crunchySessionSlot(current) === crunchySessionSlot(original) ? sessionAccountId(current.account_id) : undefined;
			if (renewedOwner) saved = loadSaved(renewedOwner);
			showSaved(renewedOwner ?? owner);
			return false;
		}
		const session = this.token;
		let account = sessionAccountId(session.account_id);
		if (owner !== account) saved = loadSaved(account);
		const headers: Record<string, string> = { ...this.deviceHeaders(), Authorization: `Bearer ${session.access_token}` };
		if (!account) delete headers.Cookie;
		const controller = new AbortController();
		const onSignal = () => controller.abort();
		const cli = process.env.isGUI !== 'true';
		const indicator = new WorkingIndicator(
			cli && !debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb',
			undefined,
			'Checking Crunchyroll playback status'
		);
		if (cli) {
			process.on('SIGINT', onSignal);
			process.on('SIGTERM', onSignal);
		}
		indicator.start();
		let limit: number | undefined,
			active: number | undefined,
			failed = false;
		type Stage = { name: 'account' | 'benefits' | 'sessions'; status?: number; wait?: number; cached?: string };
		const stages: Stage[] = [];
		try {
			await boundedRequest(
				async (signal) => {
					if (!account) {
						const profile = await this.playbackAccountStatus(session, signal);
						if (signal.aborted) throw new Error('status cancelled');
						if (profile.rateLimited) {
							failed = true;
							return;
						}
						if (profile.accountId) {
							account = profile.accountId;
							saved = loadSaved(account);
						}
					}
					const get = async (name: Stage['name'], url: string): Promise<any> => {
						if (signal.aborted) throw new Error('status cancelled');
						const stage: Stage = { name };
						const received = (res: Response) => {
							if (signal.aborted) return;
							stage.status = res.status;
							stage.wait = retryAfterMs(res.headers.get('retry-after'), res.headers.get('date'), Date.now());
							if (res.status === 429) {
								const record = observeRateLimit(directory, account, { provider: 'cr', scope: name }, res);
								stage.cached = savedRateWait(record ?? saved.get(name));
								saved.delete(name);
							}
						};
						stages.push(stage);
						try {
							const response = await this.req.getData(url, {
								headers,
								signal,
								quietErrors: true,
								quietDebug: true,
								skipErrorBody: true,
								onResponse: received
							});
							if (signal.aborted) throw new Error('status cancelled');
							const res = response.res ?? response.error?.res;
							if (stage.status === undefined && res) received(res);
							if (!response.ok || !response.res || response.error) {
								failed = true;
								return undefined;
							}
							const body = await response.res.json();
							if (signal.aborted) throw new Error('status cancelled');
							return body;
						} catch (error) {
							if (signal.aborted) throw error;
							failed = true;
							return undefined;
						}
					};
					const me = await get('account', api.me);
					if (typeof me?.external_id === 'string' && me.external_id.trim()) {
						limit = concurrentStreamLimit(await get('benefits', api.subscription_benefits(me.external_id)));
					}
					if (limit === undefined) failed = true;
					const sessions = playbackSessions(await get('sessions', api.streaming_sessions));
					if (sessions) active = sessions.length;
					else failed = true;
				},
				undefined,
				controller.signal,
				15000
			);
		} catch {
			failed = true;
		} finally {
			indicator.stop();
			if (cli) {
				process.removeListener('SIGINT', onSignal);
				process.removeListener('SIGTERM', onSignal);
			}
		}
		console.info(`Concurrent-stream allowance: ${limit ?? 'unknown'}`);
		console.info(`Active playback sessions: ${active ?? 'unknown'}`);
		console.info(`Available slots (calculated): ${limit !== undefined && active !== undefined ? Math.max(0, limit - active) : 'unknown'}`);
		for (const stage of stages) {
			if (debug)
				console.debug(
					`[DEBUG] Status ${stage.name}: HTTP ${stage.status ?? 'unknown'}${stage.wait !== undefined ? `, Retry-After ${Number.isFinite(stage.wait) ? formatPlaybackDuration(stage.wait) : 'too large to represent'}` : ''}`
				);
			if (stage.status === 429)
				console.warn(
					`Status ${stage.name} request returned HTTP 429; ${stage.wait !== undefined ? `Retry-After ${Number.isFinite(stage.wait) ? formatPlaybackDuration(stage.wait) : 'too large to represent'}` : stage.cached ? `saved ${stage.cached}` : 'Retry-After unknown'}.`
				);
		}
		showSaved(account);
		return !failed;
	}

	public async cli() {
		console.info(`\n=== Multi Downloader NX ${displayVersion(packageJson)} ===\n`);
		const argv = yargs.appArgv(this.cfg.cli);
		if (argv.checkAuth) return this.checkAuth();
		if (argv.checkStatus) return this.playbackStatus(!!argv.debug);
		this.temporarySignIn = argv.nosess === true;
		const authDecision = crunchyCliAuthDecision({ ...argv, service: 'crunchy' });
		if (authDecision.kind !== 'continue') {
			(authDecision.kind === 'notice' ? console.info : console.error)(authDecision.message);
			if (authDecision.kind === 'error') process.exitCode = 1;
			return authDecision.kind === 'notice';
		}
		this.locale = argv.locale;
		if (argv.debug) this.debug = true;
		if (argv.checklangs) return this.checkLanguages(argv);

		// load binaries
		this.cfg.bin = await yamlCfg.loadBinCfg();
		if (argv.allDubs) {
			argv.dubLang = langsData.dubLanguageCodes;
		}
		// select mode
		if (argv.device === 'androidtv' || argv.device === 'android' || argv.device === 'web') {
			const signIn = () => {
				if (argv.device === 'androidtv') return this.loginWithDevice(undefined, argv.dryRun);
				if (argv.device === 'android') return this.loginWithAndroidPhone(argv.dryRun);
				return this.loginWithWebWindow(argv.dryRun, argv.webProfile);
			};
			const completed = argv.dryRun ? await signIn() : await yamlCfg.withCRDeviceSignIn(signIn);
			if (completed === undefined) console.error('Could not start Crunchyroll sign-in. Wait for any sign-in or token refresh to finish, then try again.');
			if (!completed) {
				process.exitCode = 1;
				return false;
			}
			if (argv.dryRun) console.info('Dry run: sign-in cancelled.');
		} else if (argv.dlFonts) {
			await this.getFonts(argv.dryRun);
		} else if (typeof argv.token === 'string') {
			if (!(await this.loginWithToken(argv.token))) {
				process.exitCode = 1;
			}
		} else if (argv.cmsindex) {
			if (!(await this.refreshToken())) return false;
			await this.getCmsData();
		} else if (argv.new) {
			if (!(await this.refreshToken())) return false;
			await this.getNewlyAdded(argv.page, argv.searchType, argv.raw, argv.rawoutput);
		} else if (argv.search && argv.search.length > 2) {
			if (!(await this.refreshToken())) return false;
			await this.doSearch({ ...argv, search: argv.search as string });
		} else if (argv.series && argv.series.match(/^[0-9A-Z]{9,}$/)) {
			const selectingEpisodes = argv.e || argv.all || argv.but;
			if (!(await (selectingEpisodes ? this.prepareMediaDownload(argv) : this.refreshToken()))) return false;
			await this.logSeriesById(argv.series as string);
			const selected = await this.downloadFromSeriesID(argv.series, { ...argv });
			if (!selected.isOk) {
				if (selectingEpisodes) console.error(selected.reason.message);
				return false;
			}
			for (const select of selected.value) {
				if (!(await this.downloadEpisode(select, { ...argv, skipsubs: false, queueRecovery: this.commandRecovery }, true))) {
					console.error(`Unable to download selected episode ${select.episodeNumber}`);
					return false;
				}
			}
			return true;
		} else if (argv.movieListing && argv.movieListing.match(/^[0-9A-Z]{9,}$/)) {
			if (!(await this.refreshToken())) return false;
			await this.logMovieListingById(argv.movieListing as string);
		} else if (argv.showRaw && argv.showRaw.match(/^[0-9A-Z]{9,}$/)) {
			if (!(await this.refreshToken())) return false;
			await this.logShowRawById(argv.showRaw as string);
		} else if (argv.seasonRaw && argv.seasonRaw.match(/^[0-9A-Z]{9,}$/)) {
			if (!(await this.refreshToken())) return false;
			await this.logSeasonRawById(argv.seasonRaw as string);
		} else if (argv.showListRaw) {
			if (!(await this.refreshToken())) return false;
			await this.logShowListRaw();
		} else if (argv.s && argv.s.match(/^[0-9A-Z]{9,}$/)) {
			if (!(await (argv.e || argv.all || argv.but ? this.prepareMediaDownload(argv) : this.refreshToken()))) return false;
			const selected = await this.getSeasonById(argv.s, argv.numbers, argv.e, argv.but, argv.all, { dubLang: argv.dubLang, allDubs: argv.allDubs });
			if (!selected.isOk) return false;
			for (const select of selected.value) {
				if (!(await this.downloadEpisode(select, { ...argv, skipsubs: false, queueRecovery: this.commandRecovery }))) {
					console.error(`Unable to download selected episode ${select.episodeNumber}`);
					return false;
				}
			}
			return true;
		} else if (argv.e) {
			if (!(await this.prepareMediaDownload(argv))) return false;
			if (argv.dubLang.length > 1) {
				console.info('One show can only be downloaded with one dub. Use --srz instead.');
			}
			const requestedDubLang = argv.allDubs ? undefined : [...argv.dubLang];
			argv.dubLang = [argv.dubLang[0]];
			const selected = await this.getObjectById(argv.e, false);
			for (const select of selected as Partial<CrunchyEpMeta>[]) {
				if (
					!(await this.downloadEpisode(select as CrunchyEpMeta, {
						...argv,
						skipsubs: false,
						queueRecovery: this.commandRecovery,
						requestedDubLang
					}))
				) {
					console.error(`Unable to download selected episode ${select.episodeNumber}`);
					return false;
				}
			}
			return true;
		} else if (argv.extid) {
			if (!(await this.prepareMediaDownload(argv))) return false;
			if (argv.dubLang.length > 1) {
				console.info('One show can only be downloaded with one dub. Use --srz instead.');
			}
			const requestedDubLang = argv.allDubs ? undefined : [...argv.dubLang];
			argv.dubLang = [argv.dubLang[0]];
			const selected = await this.getObjectById(argv.extid, false, true);
			for (const select of selected as Partial<CrunchyEpMeta>[]) {
				if (
					!(await this.downloadEpisode(select as CrunchyEpMeta, {
						...argv,
						skipsubs: false,
						queueRecovery: this.commandRecovery,
						requestedDubLang
					}))
				) {
					console.error(`Unable to download selected episode ${select.episodeNumber}`);
					return false;
				}
			}
			return true;
		} else if (
			argv.tsd &&
			argv.tsdExplicit &&
			!argv.requestedActionOrSelector &&
			!argv.all &&
			!argv.but &&
			![argv.search, argv.series, argv.movieListing, argv.showRaw, argv.seasonRaw, argv.s, argv.e, argv.extid].some((value) => value !== undefined) &&
			!argv._?.length
		) {
			if (typeof this.token?.refresh_token !== 'string' || !this.token.refresh_token.trim()) {
				console.error('Login required before resetting playback sessions.');
				process.exitCode = 1;
				return false;
			}
			if (!(await this.refreshToken(true, true))) {
				process.exitCode = 1;
				return false;
			}
			if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Standalone TSD using active ${crunchySessionSlot(this.token)} login.`);
			const reset = await this.resetPlaybackSessions({
				headers: { Authorization: `Bearer ${this.token.access_token}`, ...this.deviceHeaders() }
			});
			console.info(`Closed ${reset.closed} playback sessions. Active sessions remaining: ${reset.remaining ?? 'unknown'}.`);
			if (!reset.ok) {
				if (reset.reason) console.error(`Playback session reset incomplete: ${reset.reason}`);
				process.exitCode = 1;
				return false;
			}
			return true;
		} else {
			console.info('No option selected or invalid value entered. Try --help.');
		}
	}

	public async logShowRawById(id: string) {
		// check token
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}
		// opts
		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};
		// seasons list
		const seriesSeasonListReq = await this.req.getData(
			`${api.content_cms}/series/${id}/seasons?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
			AuthHeaders
		);
		if (!seriesSeasonListReq.ok || !seriesSeasonListReq.res) {
			console.error('Series Request FAILED!');
			return;
		}
		const seriesData = await seriesSeasonListReq.res.json();
		for (const item of seriesData.data) {
			// stringify each object, then a newline
			console.log(JSON.stringify(item));
		}
		return seriesData.data;
	}

	public async logSeasonRawById(id: string) {
		// check token
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}
		// opts
		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};
		//get episode info
		const reqEpsListOpts = [
			api.cms_bucket,
			this.signedCms.bucket,
			'/episodes?',
			new URLSearchParams({
				force_locale: '',
				preferred_audio_language: 'ja-JP',
				locale: this.locale,
				season_id: id,
				Policy: this.signedCms.policy,
				Signature: this.signedCms.signature,
				'Key-Pair-Id': this.signedCms.key_pair_id
			})
		].join('');
		const reqEpsList = await this.req.getData(reqEpsListOpts, AuthHeaders);
		if (!reqEpsList.ok || !reqEpsList.res) {
			console.error('Episode List Request FAILED!');
			return { isOk: false, reason: new Error('Episode List request failed. No more information provided.') };
		}
		//CrunchyEpisodeList
		const episodeListAndroid = (await reqEpsList.res.json()) as CrunchyAndroidEpisodes;
		const episodeList: CrunchyEpisodeList = {
			total: episodeListAndroid.total,
			data: episodeListAndroid.items,
			meta: {}
		};
		for (const item of episodeList.data) {
			// stringify each object, then a newline
			console.log(JSON.stringify(item));
		}

		// Return the data directly if this function is called by other code
		return episodeList.data;
	}

	public async logShowListRaw() {
		// check token
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}

		// opts
		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		const allShows: any[] = [];
		let page = 1;
		let hasMorePages = true;

		if (this.debug) {
			console.info('Retrieving complete show list...');
		}

		while (hasMorePages) {
			const searchStart = (page - 1) * 50;
			const params = new URLSearchParams({
				preferred_audio_language: 'ja-JP',
				locale: this.locale,
				ratings: 'true',
				sort_by: 'alphabetical',
				n: '50',
				start: searchStart.toString()
			}).toString();

			const showListReq = await this.req.getData(`${api.browse_all_series}?${params}`, AuthHeaders);

			if (!showListReq.ok || !showListReq.res) {
				console.error(`Show List Request FAILED on page ${page}!`);
				return allShows;
			}

			const showListData = await showListReq.res.json();

			// Add current page data
			for (const item of showListData.data) {
				// stringify each object, then a newline
				console.log(JSON.stringify(item));
				allShows.push(item);
			}

			// Calculate pagination info
			const totalItems = showListData.total;
			const totalPages = Math.ceil(totalItems / 50);
			if (this.debug) {
				console.info(`Retrieved page ${page}/${totalPages} (${allShows.length}/${totalItems} items)`);
			}

			// Check if we need to fetch more pages
			if (page >= totalPages) {
				hasMorePages = false;
			} else {
				page++;
				// Add a small delay to avoid rate limiting
				await this.sleep(1000);
			}
		}

		if (this.debug) {
			console.info(`Complete show list retrieved: ${allShows.length} items`);
		}
		return allShows;
	}

	public async getFonts(dryRun = false, requiredFonts?: readonly Font[], cancellation?: AbortSignal) {
		const catalog = fontsData.fontFamilies;
		const families = new Map(
			(requiredFonts ?? (Object.keys(catalog) as Font[])).map((name) => [name, Object.prototype.hasOwnProperty.call(catalog, name) ? catalog[name] : []])
		);
		const files = new Set(Array.from(families.values()).flat());
		if (!requiredFonts) console.info('Downloading fonts...');
		const timeout = requiredFonts ? AbortSignal.timeout(15_000) : undefined;
		const signal = cancellation && timeout ? AbortSignal.any([cancellation, timeout]) : (cancellation ?? timeout);
		const unavailable = new Set<string>();
		for (const file of files) {
			if (cancellation?.aborted) return;
			if (dryRun) console.info('Font URL:', fontsData.root + file);
			if (await this.cacheSubtitleFont(file, signal, dryRun)) continue;
			unavailable.add(file);
			if (!requiredFonts && !dryRun) console.warn(`Failed to download: ${file}`);
		}
		if (dryRun || cancellation?.aborted) return;

		if (requiredFonts) {
			const missing = Array.from(families).filter(([, fonts]) => fonts.length === 0 || fonts.some((file) => unavailable.has(file)));
			if (missing.length)
				console.warn(
					`Could not fetch ${missing.length} subtitle font${missing.length === 1 ? '' : 's'} (${missing.map(([name]) => name).join(', ')}). The MKV will omit them.`
				);
		} else if (unavailable.size === 0) {
			console.info('All required fonts downloaded!');
		}
	}

	private async cacheSubtitleFont(filename: string, signal?: AbortSignal, dryRun = false): Promise<boolean> {
		const target = path.join(this.cfg.dir.fonts, filename);
		let temporary: string | undefined;
		try {
			const existing = fs.statSync(target, { throwIfNoEntry: false });
			if (existing?.isFile() && existing.size > 0) {
				if (!signal) console.info(`${filename} already downloaded!`);
				return true;
			}
			if ((existing && !existing.isFile()) || signal?.aborted) return false;

			console.info(`Downloading font: ${filename}`);
			if (dryRun) {
				logDownloadSkipped();
				return true;
			}
			fs.mkdirSync(this.cfg.dir.fonts, { recursive: true });
			const response = await this.req.getData(fontsData.root + filename, {
				headers: this.publicUserAgentHeaders(this.token),
				signal,
				skipErrorBody: true,
				quietErrors: Boolean(signal)
			});
			if (!response.ok || !response.res) return false;
			const contents = Buffer.from(await response.res.arrayBuffer());
			if (signal?.aborted) return false;
			const format = contents.toString('latin1', 0, 4);
			if (contents.length < 12 || !['\x00\x01\x00\x00', 'OTTO', 'true', 'ttcf'].includes(format)) return false;

			const cached = fs.statSync(target, { throwIfNoEntry: false });
			if (cached?.isFile() && cached.size > 0) return true;
			temporary = `${target}.${randomUUID()}.tmp`;
			fs.writeFileSync(temporary, contents, { flag: 'wx' });
			fs.renameSync(temporary, target);
			console.info(`Downloaded: ${filename}`);
			return true;
		} catch (error) {
			if (temporary) {
				try {
					fs.unlinkSync(temporary);
				} catch {
					/* A failed font cache write is nonfatal. */
				}
			}
			if (this.debug) console.debug(`Font download failed for ${filename}: ${String(error)}`);
			return false;
		}
	}

	private async authRequest(url: string, options?: FetchParams, owner?: CrunchySession) {
		const result = await this.req.getData(url, { ...options, requireHttp2: true });
		if (authTransportNotice(result.error)) throw result.error;
		const response = result.res ?? result.error?.res;
		if (response?.status === 429) {
			const operation = url === api.profile ? 'profile' : url === api.cms_auth ? 'cms' : 'refresh';
			const account = owner && sessionAccountId(owner.account_id);
			const scope = owner && (`${operation}-${crunchySessionSlot(owner)}` as const);
			const observation = scope && observeRateLimit(this.rateLimitDirectory(), account, { provider: 'cr', scope }, response);
			console.warn(rateLimitNotice('Crunchyroll authentication', response.headers.get('retry-after'), response.headers.get('date'), savedRateWait(observation)));
			if (scope && account) statusAuthNotices.getStore()?.add(`${scope}:${account}`);
			return { ...result, res: response };
		}
		return result;
	}

	public async doAuth(data: AuthData): Promise<AuthResponse> {
		// GUI workaround: a UUID-shaped username is treated as an etp_rt cookie and logged in like --token
		if (/^(etp_rt=)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.username.trim())) {
			return (await this.loginWithToken(data.username)) ? { isOk: true, value: undefined } : { isOk: false, reason: new Error('Token Authentication failed') };
		}
		if (!validBasicClient(api.basic_auth_token)) {
			console.error(CR_BASIC_REQUIRED);
			return { isOk: false, reason: new Error(CR_BASIC_REQUIRED) };
		}
		const basic = atob(api.basic_auth_token);
		const client = basic.split(':');

		const uuid = randomUUID();
		const authData = new URLSearchParams({
			username: data.username,
			password: data.password,
			grant_type: 'password',
			scope: 'offline_access',
			client_id: client[0],
			client_secret: client[1],
			device_id: uuid,
			device_name: 'emu64xa',
			device_type: 'ANDROIDTV'
		}).toString();
		const authReqOpts: FetchParams = {
			method: 'POST',
			headers: { ...api.crunchyAuthHeader, 'ETP-Anonymous-ID': uuid },
			body: authData,
			useProxy: true,
			quietDebug: true
		};
		const authReq = await this.authRequest(api.auth, authReqOpts);
		if (!authReq.ok || !authReq.res) {
			if ((await classifyOAuthError(authReq.res)) === 'invalid_client') {
				console.error(CR_BASIC_REJECTED);
				return { isOk: false, reason: new Error(CR_BASIC_REJECTED) };
			}
			console.error('Authentication failed!');
			if (authReq.res?.status === 400) {
				console.warn(
					'Crunchyroll may no longer accept username/password login. Log in with --service crunchy --token and the etp_rt cookie from your browser instead (GUI: paste it as the username).'
				);
			}
			return { isOk: false, reason: new Error('Authentication failed') };
		}

		const loginHeaders: Record<string, string> = {};
		const cookie = authReq.headers?.['Set-Cookie'] || authReq.res.headers.get('Set-Cookie');
		if (cookie) loginHeaders.Cookie = cookie;
		if (authReq.headers?.['Set-Cookie'] && authReq.headers['User-Agent']) loginHeaders['User-Agent'] = authReq.headers['User-Agent'];

		const token = await authReq.res.json();
		token.device_id = uuid;
		token.expires = new Date(Date.now() + token.expires_in * 1000);
		const issuedOwner = sessionAccountId(token.account_id);
		if (!issuedOwner) {
			const previousOwner = yamlCfg.loadCRSessions().sessions[crunchySessionSlot(token)]?.account_id;
			const profile = await this.savedAuthStatus(token, undefined, !previousOwner, { ...this.sessionHeaders(token), ...loginHeaders });
			if (previousOwner && profile.accountId !== previousOwner) return { isOk: false, reason: new Error('Could not confirm the saved Crunchyroll account') };
			if (profile.accountId) token.account_id = profile.accountId;
		}
		if (!yamlCfg.saveCRToken(token)) return { isOk: false, reason: new Error('Could not save the Crunchyroll sign-in') };
		Object.assign(api.crunchyDefHeader, loginHeaders);
		Object.assign(api.crunchyAuthHeader, loginHeaders);
		this.token = token;
		this.signedCms = undefined;
		if (issuedOwner) await this.getProfile();
		await this.reportOptionalCmsCountry(token, true);
		return { isOk: true, value: undefined };
	}

	public async doAnonymousAuth(): Promise<boolean> {
		if (!validBasicClient(api.basic_auth_token)) {
			console.error(CR_BASIC_REQUIRED);
			return false;
		}
		const basic = atob(api.basic_auth_token);
		const client = basic.split(':');

		const uuid = randomUUID();
		const authData = new URLSearchParams({
			grant_type: 'client_id',
			scope: 'offline_access',
			client_id: client[0],
			client_secret: client[1],
			device_id: uuid,
			device_name: 'emu64xa',
			device_type: 'ANDROIDTV'
		}).toString();
		const authReqOpts: FetchParams = {
			method: 'POST',
			headers: { ...api.crunchyAuthHeader, 'ETP-Anonymous-ID': uuid },
			body: authData,
			useProxy: true,
			quietDebug: true
		};
		const authReq = await this.authRequest(api.auth, authReqOpts);
		if (!authReq.ok || !authReq.res) {
			if ((await classifyOAuthError(authReq.res)) === 'invalid_client') {
				console.error(CR_BASIC_REJECTED);
				return false;
			}
			console.error('Anonymous Authentication failed!');
			return false;
		}
		// To prevent any Cloudflare errors in the future
		if (authReq.res.headers.get('Set-Cookie')) {
			api.crunchyDefHeader['Cookie'] = authReq.res.headers.get('Set-Cookie') as string;
			api.crunchyAuthHeader['Cookie'] = authReq.res.headers.get('Set-Cookie') as string;
		}
		if (authReq.headers && authReq.headers['Set-Cookie']) {
			api.crunchyDefHeader['Cookie'] = authReq.headers['Set-Cookie'];
			api.crunchyAuthHeader['Cookie'] = authReq.headers['Set-Cookie'];
			api.crunchyDefHeader['User-Agent'] = authReq.headers['User-Agent'];
			api.crunchyAuthHeader['User-Agent'] = authReq.headers['User-Agent'];
		}

		const token = await authReq.res.json();
		token.device_id = uuid;
		token.expires = new Date(Date.now() + token.expires_in * 1000);
		if (!yamlCfg.saveCRToken(token)) return false;
		this.token = token;
		return true;
	}

	private deviceUserAgent(token = this.token): string {
		return typeof token.device_user_agent === 'string' && token.device_user_agent ? token.device_user_agent : DEVICE_USER_AGENT;
	}

	private sessionHeaders(token: CrunchySession): Record<string, string> {
		if (token.auth_type === 'android') return { 'User-Agent': phoneUserAgent(token), Accept: 'application/json' };
		if (token.auth_type === 'web') return { Accept: 'application/json', 'User-Agent': savedWebAuthProfile(token).userAgent };
		if (token.auth_type === 'device') {
			const headers: Record<string, string> = { ...api.crunchyDefHeader, 'User-Agent': this.deviceUserAgent(token) };
			// Legacy sign-in can store its own Cookie in the shared defaults.
			delete headers.Cookie;
			return headers;
		}
		return api.crunchyDefHeader;
	}

	private async savedAuthStatus(session: CrunchySession, parentSignal?: AbortSignal, showProfile = false, headers = this.sessionHeaders(session)): Promise<SavedAuthStatus> {
		if (!this.sessionIsCurrent(session)) return { message: 'Missing or expired access token', refresh: true };
		const timeout = AbortSignal.timeout(8000);
		const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
		if (signal.aborted) return { message: 'Unverified (auth check cancelled)' };
		try {
			const { ok, res } = await this.authRequest(
				api.profile,
				{
					headers: { ...headers, Authorization: `Bearer ${session.access_token}` },
					redirect: 'manual',
					quietDebug: true,
					skipErrorBody: true,
					signal
				},
				session
			);
			if (res?.status === 429) return { message: 'Unverified (profile returned HTTP 429)', rateLimited: true };
			if (!res || signal.aborted) return { message: 'Unverified (profile request unavailable)' };
			if (res.status === 401) return { message: 'Rejected access token (HTTP 401)', refresh: true };
			if (!ok) return { message: `Unverified (HTTP ${res.status})` };
			const profile = await res.json();
			const accountId = sessionAccountId(profile?.account_id);
			if (session.account_id && accountId && session.account_id !== accountId) return { message: 'Invalid (profile account does not match)', failure: 'account' };
			const hasIdentity = [profile?.username, profile?.email].some((value) => typeof value === 'string' && value.trim());
			if ((!accountId && !hasIdentity) || signal.aborted) return { message: 'Unverified (unexpected profile response)' };
			if (showProfile) printAccountDetails(console, { user: profile.username, email: profile.email });
			return { message: 'Valid', session, accountId };
		} catch (error) {
			const transport = authTransportNotice(error);
			if (transport) return { message: transport };
			return { message: 'Unverified (profile request unavailable)' };
		}
	}

	private playbackAccountStatus(session: CrunchySession, signal?: AbortSignal): Promise<SavedAuthStatus> {
		const headers = { ...this.sessionHeaders(session) };
		delete headers.Cookie;
		return this.savedAuthStatus(session, signal, false, headers);
	}

	private async verifySavedAuth(
		slot: PlaybackSlot,
		session: CrunchySession | undefined,
		{
			online = true,
			refresh: forceRefresh = false,
			maxAttempts = 3,
			expectedAccountId,
			signal
		}: { online?: boolean; refresh?: boolean; maxAttempts?: number; expectedAccountId?: string; signal?: AbortSignal } = {}
	): Promise<SavedAuthStatus> {
		if (signal?.aborted) return { message: 'Unverified (auth check cancelled)' };
		if (!session) return { message: 'Not present', failure: 'invalid' };
		if (typeof session.refresh_token !== 'string' || !session.refresh_token.trim()) return { message: 'Invalid saved sign-in (missing refresh token)', failure: 'invalid' };
		if (!online) return { message: 'Unverified (skipped after HTTP 429)' };
		if (slot === 'web') {
			try {
				savedWebAuthProfile(session);
			} catch {
				return { message: WEB_PROFILE_INVALID, clientSettingsNotice: WEB_PROFILE_INVALID };
			}
		}

		if (!forceRefresh) {
			const access = await this.savedAuthStatus(session, signal);
			if (!access.refresh) return access;
		}

		let requests = 0;
		let localMisses = 0;
		while (requests < maxAttempts) {
			if (signal?.aborted) return { message: 'Unverified (auth check cancelled)' };
			let dispatched = false;
			let rejected = false;
			let retryableDeviceFailure = false;
			let status: number | undefined;
			let updated: CrunchySession | undefined;
			const refresh: { profile?: SavedAuthStatus } = {};
			try {
				updated = await this.refreshStoredSession(session, false, {
					requireSaved: forceRefresh,
					expectedAccountId,
					signal,
					onRequest: () => {
						dispatched = true;
						requests++;
						const retry = requests > 1 ? ` (attempt ${requests} of ${maxAttempts})` : '';
						console.info(`Refreshing Crunchyroll ${playbackSignIns[slot].session} session${retry}...`);
					},
					onRejected: () => {
						rejected = true;
					},
					onProfile: (profile) => {
						refresh.profile = profile;
					},
					onResponse: (response) => {
						status = response.status;
					},
					onRetryableDeviceFailure:
						slot === 'androidtv'
							? () => {
									retryableDeviceFailure = true;
								}
							: undefined
				});
			} catch (error) {
				const transport = authTransportNotice(error);
				if (transport) return { message: transport };
				const notice = clientSettingsNotice(error);
				if (notice) return { message: notice, clientSettingsNotice: notice };
			}
			if (signal?.aborted) return { message: 'Unverified (auth check cancelled)' };
			if (updated) {
				const checked = refresh.profile ?? (await this.savedAuthStatus(updated, signal));
				if (checked.session) {
					if (!forceRefresh && crunchySessionSlot(this.token) === slot && this.token.device_id === session.device_id && this.token.account_id === session.account_id) {
						this.token = checked.session;
					}
					return { ...checked, message: 'Valid (refreshed)' };
				}
				if (checked.refresh) return { message: 'Unverified (access still rejected after refresh)' };
				return checked;
			}
			if (refresh.profile) return refresh.profile;
			if (rejected) return { message: 'Invalid saved sign-in (refresh rejected)', failure: 'invalid' };
			if (status === 429) return { message: 'Unverified (refresh returned HTTP 429)', rateLimited: true };
			// Do not replay a refresh that received a success response but could not be saved.
			if (dispatched) localMisses = 0;
			else if (++localMisses === 3) break;
			if (requests === maxAttempts || (!retryableDeviceFailure && status !== undefined && status !== 408 && status < 500)) break;
			await this.sleep(1000);
		}
		return { message: 'Unverified (refresh failed; retry later)' };
	}

	public async checkAuth(): Promise<boolean> {
		const slots = [
			['androidtv', 'Android TV'],
			['android', 'Android phone'],
			['web', 'Browser cookie']
		] as const;
		let saved: ReturnType<typeof yamlCfg.loadCRSessions>;
		try {
			saved = yamlCfg.loadCRSessions(true);
		} catch {
			for (const [, label] of slots) console.info(`${label}: Unverified (cannot read saved sign-ins)`);
			return false;
		}
		let allValid = true;
		let online = true;
		for (const [index, [slot, label]] of slots.entries()) {
			if (index > 0) console.info('');
			const session = saved.sessions[slot];
			const status = await this.verifySavedAuth(slot, session, { online, refresh: true });
			const command = slot === 'web' ? '--device web' : playbackSignIns[slot].command;
			const signIn = status.failure ? `. Sign in${session ? ' again' : ''} with \`${cliInvocation()} --service crunchy ${command}\`.` : '';
			console.info(`${label}: ${status.message}${signIn}`);
			allValid &&= !!status.session;
			online &&= !status.rateLimited;
			if (online && status.session) online = !(await this.reportOptionalCmsCountry(status.session));
		}
		return allValid;
	}

	private lookupPlaybackSession(slot: PlaybackSlot, savedOnly = false): PlaybackSessionCheck {
		const activeSlot = crunchySessionSlot(this.token);
		const saved = yamlCfg.loadCRSessions().sessions[slot];
		const session = saved ?? (!savedOnly && (activeSlot === slot || activeSlot === 'legacy') ? this.token : undefined);
		if (!session || (savedOnly && crunchySessionSlot(session) !== slot)) return { failure: 'invalid' };
		if (
			session !== this.token &&
			((session.account_id && this.token.account_id && session.account_id !== this.token.account_id) ||
				(activeSlot !== slot && !!this.token.access_token && (!session.account_id || !this.token.account_id)))
		) {
			return { failure: 'account' };
		}
		return { session };
	}

	private async checkPlaybackSession(slot: PlaybackSlot, selected = this.lookupPlaybackSession(slot), verifyLegacyAccount = false): Promise<PlaybackSessionCheck> {
		if (!('session' in selected)) return selected;
		const { session } = selected;
		if (crunchySessionSlot(session) === 'legacy') {
			const accessToken = session.access_token;
			const deviceId = session.device_id;
			if (typeof accessToken !== 'string' || !accessToken.trim()) return { failure: 'invalid' };
			const refreshToken = session.refresh_token;
			if (!verifyLegacyAccount || sessionAccountId(session.account_id) || typeof refreshToken !== 'string' || !refreshToken.trim() || !this.sessionIsCurrent(session))
				return { session };
			const cached = this.verifiedLegacyAccount;
			if (cached?.accessToken === accessToken && cached.deviceId === deviceId) return { session, verifiedAccountId: cached.accountId };
			const profile = await this.playbackAccountStatus(session);
			if (profile.rateLimited) return { failure: 'unavailable' };
			if (session.access_token !== accessToken || session.device_id !== deviceId) return { session };
			if (profile.accountId) this.verifiedLegacyAccount = { accessToken, deviceId, accountId: profile.accountId };
			return { session, verifiedAccountId: profile.accountId };
		}
		const access = await this.verifySavedAuth(slot, session);
		if (access.session) return { session: access.session, verifiedAccountId: access.accountId };
		if (access.clientSettingsNotice) return { clientSettingsNotice: access.clientSettingsNotice };
		return { failure: access.failure ?? 'unavailable' };
	}

	private playbackAuth(endpoint: VideoEndpoint, session: CrunchySession, verifiedAccountId?: string): PlaybackAuth {
		const phonePlayback = session.auth_type === 'android' && endpoint === 'android';
		return {
			endpoint,
			session,
			slot: crunchySessionSlot(session),
			origin: phonePlayback ? domain.cr_www : domain.cr_playback,
			prefix: phonePlayback ? '/playback' : '',
			verifiedAccountId
		};
	}

	private playbackHeaders(auth: PlaybackAuth): FetchParams {
		return {
			headers: { ...this.sessionHeaders(auth.session), Authorization: `Bearer ${auth.session.access_token}` },
			quietDebug: true,
			redirect: 'manual'
		};
	}

	private async refreshPlaybackOwner(auth: PlaybackAuth): Promise<boolean> {
		if (!auth.session.refresh_token || auth.slot === 'legacy' || this.sessionIsCurrent(auth.session)) return true;
		let refreshed: CrunchySession | undefined;
		const expectedAccountId = playbackAccountId(auth);
		try {
			refreshed = await this.refreshStoredSession(auth.session, true, { expectedAccountId });
		} catch (error) {
			const notice = clientSettingsNotice(error);
			if (!notice) throw error;
			reportPlaybackAuthError(notice);
			return false;
		}
		if (!refreshed) {
			console.info(playbackAuthHint);
			return false;
		}
		auth.session = refreshed;
		auth.verifiedAccountId = sessionAccountId(refreshed.account_id) ? undefined : expectedAccountId;
		return true;
	}

	private async verifyPlaybackOwner(auth: PlaybackAuth, role: PlaybackRole, maxAttempts = 3, signal?: AbortSignal): Promise<boolean> {
		if (auth.slot === 'legacy') return true;
		const expectedAccountId = playbackAccountId(auth);
		const access = await this.verifySavedAuth(auth.slot, auth.session, { maxAttempts, expectedAccountId, signal });
		if (signal?.aborted) return false;
		if (!access.session) {
			if (access.clientSettingsNotice) reportPlaybackAuthError(access.clientSettingsNotice);
			else playbackAuthError(role, auth.endpoint, access.failure ?? 'unavailable');
			return false;
		}
		const verifiedAccountId = access.accountId ?? sessionAccountId(access.session.account_id);
		if (expectedAccountId && verifiedAccountId && expectedAccountId !== verifiedAccountId) {
			playbackAuthError(role, auth.endpoint, 'account');
			return false;
		}
		if (verifiedAccountId || auth.session.access_token !== access.session.access_token) auth.verifiedAccountId = verifiedAccountId;
		auth.session = access.session;
		return true;
	}

	private playbackURL(auth: PlaybackAuth, contentId: string, audio = false): string {
		const endpoint = auth.slot === 'legacy' && !audio ? 'androidtv' : auth.endpoint;
		const queue = auth.prefix ? 'false' : auth.slot === 'legacy' && audio ? '1' : '0';
		const route = endpoint === 'web' ? 'web/' + savedWebAuthProfile(auth.session).browser : audio ? CrunchyAudioPlayStreams[endpoint] : CrunchyVideoPlayStreams[endpoint];
		return `${auth.origin}${auth.prefix}/v3/${contentId}/${route}/play?queue=${queue}`;
	}

	private legacyPlaybackManifest(owner: PlaybackAuth, contentId: string, stream: CrunchyPlayStream): LegacyPlaybackManifest | undefined {
		if (owner.origin !== domain.cr_playback || owner.prefix) return;
		return {
			url: stream.url,
			playlistOrigin: domain.cr_www,
			playbackOrigin: owner.origin,
			contentId,
			assetId: stream.assetId,
			accountId: playbackAccountId(owner)
		};
	}

	private playbackTokenURL(auth: PlaybackAuth, contentId: string | undefined, token: string): string {
		return `${auth.origin}${auth.prefix}/v1/token/${contentId}/${encodeURIComponent(token)}`;
	}

	private async resolvePlaybackRouting(options: PlaybackSelection, verifyLegacyAccount = !options.novids && options.hslang === 'none'): Promise<PlaybackRouting | undefined> {
		if (options.offlineLic && !(this.commandRecovery?.experimentalNoticeShown || this.experimentalNoticeShown)) {
			console.info('Offline route pipeline enabled (--offline-lic). Both vstream & astream tracks use the saved Android phone login.');
			this.experimentalNoticeShown = true;
			if (this.commandRecovery) this.commandRecovery.experimentalNoticeShown = true;
		}
		const defaultEndpoint: VideoEndpoint = this.token.auth_type === 'android' ? 'android' : this.token.auth_type === 'web' ? 'web' : 'androidtv';
		const endpoint = (configured: string): VideoEndpoint => {
			if (configured === 'chrome' || configured === 'firefox') return 'web';
			return Object.prototype.hasOwnProperty.call(CrunchyVideoPlayStreams, configured) ? (configured as VideoEndpoint) : defaultEndpoint;
		};
		const videoEndpoint = options.offlineLic ? 'android' : endpoint(options.cstream || (options.novids && !options.noaudio ? options.astream : options.vstream));
		const audioEndpoint = options.offlineLic || options.noaudio || options.cstream ? videoEndpoint : endpoint(options.astream);
		const videoSlot = playbackSlot(videoEndpoint);
		const audioSlot = playbackSlot(audioEndpoint);
		const selectedVideo = this.lookupPlaybackSession(videoSlot, options.offlineLic || videoEndpoint === 'web');
		const selectedAudio = videoSlot === audioSlot ? selectedVideo : this.lookupPlaybackSession(audioSlot, audioEndpoint === 'web');
		if (
			videoSlot !== audioSlot &&
			(('failure' in selectedVideo && selectedVideo.failure === 'account') ||
				('failure' in selectedAudio && selectedAudio.failure === 'account') ||
				('session' in selectedVideo &&
					'session' in selectedAudio &&
					crunchySessionSlot(selectedVideo.session) !== crunchySessionSlot(selectedAudio.session) &&
					(!selectedVideo.session.account_id || selectedVideo.session.account_id !== selectedAudio.session.account_id)))
		) {
			reportPlaybackAuthError('Crunchyroll video and audio sessions must belong to the same account.');
			return;
		}
		const selectedWeb = videoSlot === 'web' ? selectedVideo : audioSlot === 'web' ? selectedAudio : undefined;
		if (selectedWeb && 'session' in selectedWeb) {
			try {
				if (savedWebAuthProfile(selectedWeb.session).browser === 'safari') {
					console.error(`Safari web playback was removed because AniDL does not support FairPlay DRM.\n${crunchyLoginInstruction('--device web')}`);
					return;
				}
			} catch {
				reportPlaybackAuthError(WEB_PROFILE_INVALID);
				return;
			}
		}
		const videoCheck = await this.checkPlaybackSession(videoSlot, selectedVideo, verifyLegacyAccount);
		if ('clientSettingsNotice' in videoCheck) {
			reportPlaybackAuthError(videoCheck.clientSettingsNotice);
			return;
		}
		if (videoSlot !== audioSlot && 'failure' in videoCheck && videoCheck.failure === 'unavailable') {
			playbackAuthError('Video', videoEndpoint, videoCheck.failure);
			return;
		}
		const audioCheck = videoSlot === audioSlot ? videoCheck : await this.checkPlaybackSession(audioSlot, selectedAudio, false);
		if ('clientSettingsNotice' in audioCheck) {
			reportPlaybackAuthError(audioCheck.clientSettingsNotice);
			return;
		}
		if ('failure' in videoCheck && (!options.novids || options.noaudio)) {
			playbackAuthError(options.novids ? 'Subtitle metadata' : 'Video', videoEndpoint, videoCheck.failure);
		}
		if ('failure' in audioCheck && !options.noaudio) playbackAuthError('Audio', audioEndpoint, audioCheck.failure);
		if ('failure' in videoCheck || 'failure' in audioCheck) return;
		const video = this.playbackAuth(videoEndpoint, videoCheck.session, videoCheck.verifiedAccountId);
		const audio = videoEndpoint === audioEndpoint ? video : this.playbackAuth(audioEndpoint, audioCheck.session, audioCheck.verifiedAccountId);
		if (video.slot !== audio.slot && (!video.session.account_id || video.session.account_id !== audio.session.account_id)) {
			reportPlaybackAuthError('Crunchyroll video and audio sessions must belong to the same account.');
			return;
		}
		return { video, audio, checkOffline: (hardsub, signal) => this.checkOfflineEligibility(video, audio, hardsub, signal) };
	}

	private async checkOfflineEligibility(video: PlaybackAuth, audio: PlaybackAuth, hardsub: string, signal?: AbortSignal): Promise<OfflineEligibility> {
		if (hardsub !== 'none') return { kind: 'streaming', reason: 'hardsub' };
		if (video.endpoint !== 'android' || audio.endpoint !== 'android' || video.slot !== 'android' || audio.slot !== 'android') return { kind: 'streaming', reason: 'device' };
		const validIdentity = (auth: PlaybackAuth) =>
			auth.session.auth_type === 'android' &&
			['account_id', 'device_id', 'device_user_agent', 'access_token'].every((key) => typeof auth.session[key] === 'string' && auth.session[key].trim());
		if (!validIdentity(video) || !validIdentity(audio) || video.session.account_id !== audio.session.account_id || video.session.device_id !== audio.session.device_id)
			return { kind: 'streaming', reason: 'identity' };
		if (signal?.aborted) return { kind: 'unavailable' };
		const account = video.session.account_id;
		const device = video.session.device_id;
		const debug = this.debug || this.req.argv?.debug;
		let status: number | undefined;
		try {
			if (!(await this.verifyPlaybackOwner(video, 'Video', 3, signal)) || signal?.aborted) return { kind: 'unavailable' };
			if (!validIdentity(video) || video.session.account_id !== account || video.session.device_id !== device) return { kind: 'unavailable' };
			const readJson = (stage: 'profile' | 'benefits', url: string) =>
				boundedRequest(
					async (requestSignal) => {
						const response = await this.req.getData(url, { ...this.playbackHeaders(video), signal: requestSignal, quietErrors: true, requireHttp2: true });
						if (debug) {
							const http = response.res ?? response.error?.res;
							console.debug(`Offline eligibility ${stage}: ${http ? `HTTP ${http.status} ${http.statusText}` : (response.error?.name ?? 'no response')}`);
						}
						if (!response.ok || !response.res) {
							status = response.res?.status ?? response.error?.res?.status;
							throw new Error('Offline eligibility request failed');
						}
						return JSON.parse(await readLimitedManifest(response.res)) as unknown;
					},
					undefined,
					signal
				);
			const profile = await readJson('profile', api.me);
			if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return { kind: 'unavailable' };
			const externalId = (profile as { external_id?: unknown }).external_id;
			if (typeof externalId !== 'string' || !externalId.trim()) return { kind: 'unavailable' };
			const benefits = await readJson('benefits', api.subscription_benefits(externalId));
			if (!benefits || typeof benefits !== 'object' || Array.isArray(benefits) || !Array.isArray((benefits as { items?: unknown }).items)) return { kind: 'unavailable' };
			const items = (benefits as { items: unknown[] }).items;
			if (!items.every((item) => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { benefit?: unknown }).benefit === 'string'))
				return { kind: 'unavailable' };
			return items.some((item) => (item as { benefit: string }).benefit === 'offline_viewing')
				? {
						kind: 'offline',
						owner: video,
						acquire: (contentId, resolution, acquireSignal) => this.acquireOfflineSession(video, account, device, contentId, resolution, acquireSignal)
					}
				: { kind: 'streaming', reason: 'entitlement' };
		} catch {
			return { kind: 'unavailable', status };
		}
	}

	private async resolveDownloadRouting(options: PlaybackSelection, offlineUnavailable?: string): Promise<PlaybackRouting | undefined> {
		const configured = await this.resolvePlaybackRouting(options);
		if (!configured || !options.offlineLic) return configured;
		if (offlineUnavailable) {
			console.error(`Experimental Crunchyroll pipeline unavailable: ${offlineUnavailable}.`);
			return;
		}
		const controller = new AbortController();
		const onSignal = () => controller.abort();
		const cli = process.env.isGUI !== 'true';
		if (cli) {
			process.on('SIGINT', onSignal);
			process.on('SIGTERM', onSignal);
		}
		try {
			const eligibility = await configured.checkOffline(options.hslang, controller.signal);
			if (controller.signal.aborted) {
				console.error('Offline eligibility check cancelled');
				return;
			}
			if (eligibility.kind === 'unavailable') {
				if (eligibility.status === 429) console.error('Crunchyroll offline eligibility check was rate limited (HTTP 429).');
				else playbackAuthError('Video', 'android', eligibility.status === 401 ? 'playback-rejected' : 'unavailable');
				return;
			}
			if (eligibility.kind === 'streaming') {
				if (eligibility.reason === 'entitlement') console.error('This Crunchyroll account does not have the offline viewing benefit.');
				else if (eligibility.reason === 'hardsub') console.error('The experimental Crunchyroll pipeline does not provide hardsubs.');
				else playbackAuthError('Video', 'android', 'invalid');
				return;
			}
			return { ...configured, offline: { ...eligibility, controller } };
		} finally {
			if (cli) {
				process.removeListener('SIGINT', onSignal);
				process.removeListener('SIGTERM', onSignal);
			}
		}
	}

	// A download lease retains the exact phone owner, content ID, manifest and token.
	// Callers must await close() and stop if it fails; an uncertain acquisition is never replayed here.
	private async acquireOfflineSession(
		owner: PlaybackAuth,
		expectedAccount: string,
		expectedDevice: string,
		contentId: string,
		resolution: number,
		signal?: AbortSignal
	): Promise<OfflineLease> {
		if (
			owner.endpoint !== 'android' ||
			owner.slot !== 'android' ||
			owner.session.auth_type !== 'android' ||
			typeof contentId !== 'string' ||
			!contentId.trim() ||
			contentId === '.' ||
			contentId === '..' ||
			contentId.length > 256 ||
			!Number.isSafeInteger(resolution) ||
			resolution <= 0 ||
			typeof owner.session.account_id !== 'string' ||
			!owner.session.account_id.trim() ||
			typeof owner.session.device_id !== 'string' ||
			!owner.session.device_id.trim() ||
			owner.session.account_id !== expectedAccount ||
			owner.session.device_id !== expectedDevice
		)
			throw new Error('Invalid offline session request');
		const accountId = owner.session.account_id;
		const deviceId = owner.session.device_id;
		const playbackBinding = accountBinding(accountId);
		const url = new URL(`/playback/v2/${encodeURIComponent(contentId)}/android/phone/download`, domain.cr_www);
		url.searchParams.set('resolution', String(resolution));
		const debug = this.debug || this.req.argv?.debug;
		const dryRun = reqModule.requestPreview.getStore() ?? this.req.argv?.dryRun;
		const acquisitionLabel = `${dryRun ? '[Dry-Run]' : '[DEBUG]'} Offline acquisition`;
		if (debug) console.debug(`${acquisitionLabel} GET ${url}`);
		const lease = await boundedRequest(
			async (requestSignal) => {
				const result = await this.req.getData(url.toString(), {
					...this.playbackHeaders(owner),
					signal: requestSignal,
					requireHttp2: true,
					quietErrors: true,
					onResponse: (response) => {
						if (debug) {
							console.debug(
								`${acquisitionLabel} HTTP ${response.status} ${response.statusText}, ` +
									`Content-Type: ${response.headers.get('content-type') ?? 'absent'}, Retry-After: ${response.headers.get('retry-after') ?? 'absent'}`
							);
						}
						observePlaybackWait(this.rateLimitDirectory(), playbackBinding, response);
					}
				});
				if (!result.ok || !result.res) {
					if (debug && result.error) console.debug(`${acquisitionLabel} transport: ${result.error.name}: ${result.error.message}`);
					const response = result.res ?? result.error?.res;
					throw new OfflineAcquisitionError(response?.status, await playbackCredentialsRejected(response, debug));
				}
				let stream: CrunchyPlayStream;
				try {
					stream = JSON.parse(await readLimitedManifest(result.res)) as CrunchyPlayStream;
				} catch {
					throw new OfflineAcquisitionError(undefined, false, 'Offline acquisition response could not be read as session metadata');
				}
				if (typeof stream?.token !== 'string' || !/^[A-Za-z0-9._~+\x2f=-]{1,2048}$/.test(stream.token) || stream.token === '.' || stream.token === '..')
					throw new OfflineAcquisitionError(undefined, false, 'Offline acquisition returned an unknown session');
				const token = stream.token;
				let closure: Promise<boolean> | undefined;
				const cleanupLabel = `${dryRun ? '[Dry-Run] ' : ''}${contentId} ${resolution}p offline session cleanup`;
				const close = () =>
					(closure ??= (async () => {
						try {
							if (owner.session.account_id !== accountId || owner.session.device_id !== deviceId) return false;
							if (!(await this.refreshPlaybackOwner(owner)) || owner.session.account_id !== accountId || owner.session.device_id !== deviceId) return false;
							if (debug) console.debug(`${cleanupLabel}: DELETE`);
							const closed = await boundedRequest((cleanupSignal) =>
								this.req.getData(this.playbackTokenURL(owner, encodeURIComponent(contentId), token), {
									...this.playbackHeaders(owner),
									signal: cleanupSignal,
									method: 'DELETE',
									debugMethodAndHeaders: true,
									requireHttp2: true,
									quietErrors: true
								})
							);
							if (debug) {
								const response = closed.res ?? closed.error?.res;
								console.debug(`${cleanupLabel}: ${response ? `HTTP ${response.status} ${response.statusText}` : (closed.error?.name ?? 'no response')}`);
							}
							return closed.ok && (closed.res?.status === 200 || closed.res?.status === 204);
						} catch (error) {
							if (debug) console.debug(`${cleanupLabel}: ${String(error)}`);
							return false;
						}
					})());
				return { contentId, accountId, deviceId, token, manifestUrl: stream.url, stream, close };
			},
			async (late) => {
				if (!(await late.close())) console.warn('Failed to close a late offline session');
			},
			signal
		);
		try {
			const manifest = new URL(lease.manifestUrl);
			if (
				manifest.protocol !== 'https:' ||
				manifest.username ||
				manifest.password ||
				manifest.hash ||
				![domain.cr_www, domain.cr_playback].includes(manifest.origin) ||
				!/(?:\.mpd|\.m3u8)$/i.test(manifest.pathname)
			)
				throw new Error('Invalid offline manifest');
			return lease;
		} catch {
			if (!(await lease.close())) throw new OfflineAcquisitionError(undefined, false, 'Invalid offline manifest and uncertain session cleanup');
			throw new OfflineAcquisitionError(undefined, false, 'Invalid offline manifest');
		}
	}

	private async prepareMediaDownload(options: PlaybackSelection): Promise<boolean> {
		// Verify the legacy account during playback, using the credential that survives preflight refresh.
		const routing = await this.resolvePlaybackRouting(options, false);
		if (!routing) return false;
		const selected = routing.video.session;
		if (
			this.token.access_token !== selected.access_token ||
			this.token.auth_type !== selected.auth_type ||
			this.token.device_id !== selected.device_id ||
			this.token.device_user_agent !== selected.device_user_agent ||
			this.token.web_auth_profile?.userAgent !== selected.web_auth_profile?.userAgent
		) {
			this.token = selected;
			this.signedCms = undefined;
		}
		return this.refreshToken(true);
	}

	private publicUserAgentHeaders(session?: CrunchySession): Record<string, string> {
		const ua = (session ? this.sessionHeaders(session) : api.crunchyDefHeader)?.['User-Agent'];
		return ua ? { 'User-Agent': ua } : {};
	}

	private subtitleUserAgent(): string {
		const saved = yamlCfg.loadCRSessions().sessions.web;
		if (saved?.web_auth_profile) {
			try {
				return savedWebAuthProfile(saved).userAgent;
			} catch {
				// A malformed saved profile must not block subtitle downloads.
			}
		}
		const platform = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
		return webAuthProfile('firefox', platform).userAgent;
	}

	private mediaUserAgent(owner: PlaybackAuth): string | undefined {
		return owner.slot === 'legacy' ? undefined : this.sessionHeaders(owner.session)['User-Agent'];
	}

	private manifestHeaders(url: string, auth: PlaybackAuth): FetchParams {
		const origin = new URL(url).origin;
		if (origin === domain.cr_www || origin === domain.cr_playback) return this.playbackHeaders(auth);
		const userAgent = this.mediaUserAgent(auth);
		return { ...(userAgent ? { headers: { 'User-Agent': userAgent } } : {}), quietDebug: true, redirect: 'manual' };
	}

	private async closeOwnedOfflineLease(lease: OfflineLease, previewToken?: string): Promise<boolean> {
		try {
			const closed = await lease.close();
			return closed && (!previewToken || previewToken === lease.token);
		} catch {
			return false;
		}
	}

	private playbackMetadata(stream: CrunchyPlayStream, selectedLocale?: CrunchyPlayStream['audioLocale']): PlaybackData['meta'] {
		return {
			audio_locale: selectedLocale || stream.audioLocale,
			bifs: [stream.bifs],
			captions: stream.captions ?? {},
			closed_captions: stream.captions ?? {},
			media_id: stream.assetId,
			subtitles: stream.subtitles ?? {},
			versions: stream.versions
		};
	}

	private subtitleTracks(meta: PlaybackData['meta'], includeCaptions: boolean) {
		const subtitles = Object.values(meta.subtitles ?? {}).map((item) => {
			const locale = langsData.fixAndFindCrLC(item.language);
			return { ...item, isCC: false, locale, language: locale.locale };
		});
		const captions = (includeCaptions ? Object.values(meta.closed_captions ?? {}) : []).map((item) => {
			const locale = langsData.fixAndFindCrLC(item.language);
			return { ...item, isCC: true, locale, language: locale.locale };
		});
		const audioLocale = langsData.fixLanguageTag(meta.audio_locale as string);
		const knownAudioLocale = !!audioLocale && audioLocale !== 'und' && langsData.languages.some((language) => language.cr_locale === audioLocale && language.code !== 'und');
		return langsData.sortSubtitles(subtitles.concat(captions), 'language').map((item) => ({
			...item,
			isSigns: !item.isCC && knownAudioLocale && audioLocale === langsData.fixLanguageTag(item.locale.cr_locale || '')
		}));
	}

	private deviceHeaders(): Record<string, string> {
		return this.sessionHeaders(this.token);
	}

	public async getProfile(silent = false, signal?: AbortSignal, quietErrors = false, onError?: (details: string) => void): Promise<boolean> {
		if (!this.token.access_token) {
			if (quietErrors) onError?.('No access token');
			else console.error('No access token!');
			return false;
		}

		const profileReqOptions = {
			signal,
			quietErrors,
			quietDebug: this.token.auth_type === 'android' || (quietErrors && this.token.auth_type === 'web'),
			headers: {
				...this.deviceHeaders(),
				Authorization: `Bearer ${this.token.access_token}`
			}
		};
		const profileReq = await this.authRequest(api.profile, profileReqOptions, this.token);
		if (!profileReq.ok || !profileReq.res) {
			if (quietErrors) onError?.(await deviceErrorDetails(profileReq));
			else console.error('Get profile failed!');
			return false;
		}
		const profile = await profileReq.res.json();
		if (!silent) {
			printAccountDetails(console, { user: profile.username, email: profile.email });
		}
		return true;
	}

	public sleep(ms: number) {
		return new Promise((resolve) => {
			setTimeout(resolve, ms);
		});
	}

	private async requestWebToken(
		refreshToken: string,
		deviceId: string,
		errorMessage: string,
		{
			onRejected,
			onRequest,
			onResponse,
			signal,
			refreshOwner,
			profile
		}: {
			onRejected?: () => void;
			onRequest?: () => void;
			onResponse?: FetchParams['onResponse'];
			signal?: AbortSignal;
			refreshOwner?: CrunchySession;
			profile: WebAuthProfile;
		}
	): Promise<Record<string, any> | undefined> {
		if (!validBasicClient(api.web_basic_auth_token, true)) throw new Error(CR_WEB_BASIC_REQUIRED);
		const authData = new URLSearchParams({
			device_id: deviceId,
			device_type: profile.deviceType,
			grant_type: 'etp_rt_cookie'
		}).toString();
		const authReqOpts: FetchParams = {
			method: 'POST',
			headers: {
				...api.crunchyWebAuthHeader,
				'User-Agent': profile.userAgent,
				Cookie: `device_id=${deviceId}; etp_rt=${refreshToken}`
			},
			body: authData,
			useProxy: true,
			quietDebug: true,
			onResponse,
			...(signal ? { signal, redirect: 'manual' as const } : {})
		};
		onRequest?.();
		const authReq = await this.authRequest(api.auth, authReqOpts, refreshOwner);
		if (!authReq.ok || !authReq.res) {
			const providerError = await classifyOAuthError(authReq.res);
			if (providerError === 'invalid_client') throw new Error(CR_WEB_BASIC_REJECTED);
			if (onRejected) {
				if (providerError === 'invalid_grant' || providerError === 'invalid_refresh_token') onRejected();
			} else {
				console.error(errorMessage);
				if (authReq.res?.status === 400) {
					console.warn('Token is likely wrong (Or invalid for given API), please login again!');
				}
			}
			return;
		}

		const token = await authReq.res.json();
		if (!token.access_token) {
			if (!onRejected) console.error(errorMessage);
			return;
		}

		token.auth_type = 'web';
		token.device_id = deviceId;
		token.web_auth_profile = profile;
		token.expires = new Date(Date.now() + token.expires_in * 1000);
		return token;
	}

	public async loginWithToken(input: string): Promise<boolean> {
		let tokenInput;
		try {
			tokenInput = parseCrunchyTokenInput(input);
		} catch (error) {
			const source = error instanceof CrunchyTokenInputError ? error.source : 'direct token';
			const message = error instanceof Error ? error.message : 'Invalid token input.';
			console.error(`Token authentication failed (${source}): ${message}`);
			return false;
		}

		return this.loginWithWebCookie(tokenInput.refreshToken, randomUUID(), tokenInput.source, webAuthProfile('chrome'));
	}

	public async loginWithWebWindow(dryRun = false, browser: WebBrowser = 'firefox'): Promise<boolean> {
		try {
			if (!isWebBrowser(browser)) {
				console.error(WEB_BROWSER_INVALID);
				return false;
			}
			if (!validBasicClient(api.web_basic_auth_token, true)) throw new Error(CR_WEB_BASIC_REQUIRED);
			const profile = webAuthProfile(browser);
			if (dryRun) {
				console.info('Dry run: the Crunchyroll web sign-in window would open.');
				console.info('Web token exchange: %s\nUser-Agent: %s', profile.deviceType, profile.userAgent);
				return true;
			}
			const cookies = await readCrunchyWebCookies(profile);
			if (cookies) return this.loginWithWebCookie(cookies.refreshToken, cookies.deviceId, 'sign-in window', profile);
			console.error('Crunchyroll web sign-in was cancelled.');
		} catch (error) {
			const windowError =
				error instanceof Error &&
				(error.name === PHONE_RUNTIME_ERROR || error.name === WINDOW_RATE_LIMIT || [WEB_WINDOW_FAILED, WEB_COOKIES_MISSING].includes(error.message));
			console.error(authTransportNotice(error) ?? clientSettingsNotice(error) ?? (windowError ? error.message : WEB_WINDOW_FAILED));
		}
		return false;
	}

	private async loginWithWebCookie(
		refreshToken: string,
		deviceId: string,
		source: 'direct token' | 'cookies file' | 'sign-in window',
		profile: WebAuthProfile
	): Promise<boolean> {
		const previousToken = this.token;
		const previousCMS = this.signedCms;
		let committed = false;
		try {
			const signal = source === 'sign-in window' ? AbortSignal.timeout(30_000) : undefined;
			const token = await this.requestWebToken(refreshToken, deviceId, `Token authentication failed (${source})!`, { signal, profile });
			if (!token) return false;
			if (signal && !validDeviceToken(token)) {
				console.error('Crunchyroll web sign-in did not return a usable session.');
				return false;
			}

			this.token = token;
			this.signedCms = undefined;
			const quietAuth = !!signal || this.temporarySignIn;
			if (!(await this.getProfile(false, signal, quietAuth)) || signal?.aborted) {
				console.error(`Token authentication failed (${source}): profile lookup failed.`);
				return false;
			}
			if (!(await this.getCMStoken(false, signal, quietAuth)) || signal?.aborted) {
				console.error(`Token authentication failed (${source}): CMS authentication failed.`);
				return false;
			}
			if (!yamlCfg.saveCRTokenAtomic(token)) return false;
			committed = true;
			console.info(`Signed in with a Crunchyroll browser cookie (${source}). ${this.signInSessionNotice}`);
			return true;
		} catch (error) {
			console.error(authTransportNotice(error) ?? clientSettingsNotice(error) ?? `Token authentication failed (${source}).`);
			return false;
		} finally {
			if (!committed) {
				this.token = previousToken;
				this.signedCms = previousCMS;
			}
		}
	}

	public async loginWithAndroidPhone(dryRun = false): Promise<boolean> {
		const previousToken = this.token;
		const previousCMS = this.signedCms;
		let committed = false;
		try {
			const token = await loginWithPhone(this.authRequest.bind(this), dryRun);
			if (token === 'dry-run') return true;
			if (!token) {
				console.error('Android phone sign-in failed or was cancelled.');
				return false;
			}
			this.token = token;
			this.signedCms = undefined;
			const signal = AbortSignal.timeout(30_000);
			if (!(await this.getProfile(false, signal, true)) || signal.aborted) {
				console.error('Could not verify the Crunchyroll profile for this Android phone sign-in.');
				return false;
			}
			if (!(await this.getCMStoken(false, signal, true)) || signal.aborted) {
				console.error('Could not verify CMS access for this Android phone sign-in.');
				return false;
			}
			if (!yamlCfg.saveCRTokenAtomic(token)) return false;
			committed = true;
			console.info(`Signed in with Android phone. ${this.signInSessionNotice}`);
			return true;
		} catch (error) {
			const callbackError =
				error instanceof Error &&
				(error.name === PHONE_RUNTIME_ERROR ||
					error.name === WINDOW_RATE_LIMIT ||
					error.message === PHONE_WEBVIEW_FAILED ||
					error.message === PHONE_BROWSER_DEVICE_MISSING);
			console.error(authTransportNotice(error) ?? clientSettingsNotice(error) ?? (callbackError ? error.message : 'Android phone sign-in failed.'));
			return false;
		} finally {
			if (!committed) {
				this.token = previousToken;
				this.signedCms = previousCMS;
			}
		}
	}

	public async loginWithDevice(signal?: AbortSignal, dryRun = false): Promise<boolean> {
		if (!validBasicClient(api.basic_auth_token)) {
			console.error(CR_BASIC_REQUIRED);
			return false;
		}
		const controller = new AbortController();
		const cancel = () => controller.abort();
		if (signal) {
			if (signal.aborted) cancel();
			else signal.addEventListener('abort', cancel, { once: true });
		} else process.once('SIGINT', cancel);
		const previousToken = this.token;
		const previousCMS = this.signedCms;
		let committed = false;
		let validationTimer: ReturnType<typeof setTimeout> | undefined;
		let validationStage = 'profile validation';
		let validationError = '';
		const rememberValidationError = (details: string) => (validationError = details);
		const failValidation = (detail: string) => {
			console.error('Status: Error');
			console.error(`Device authentication failed: ${detail}.`);
			return false;
		};
		try {
			const deviceId = randomUUID();
			const token = await requestDeviceToken({
				dryRun,
				request: this.authRequest.bind(this),
				authUrl: `${domain.cr_www}/auth/v1/token`,
				headers: { Authorization: `Basic ${api.basic_auth_token}`, 'User-Agent': DEVICE_USER_AGENT, Accept: 'application/json' },
				deviceId,
				signal: controller.signal,
				debug: this.debug,
				log: (message) => console.info(message),
				openActivation: (url) => {
					void import('open')
						.then(({ default: open }) => {
							if (!controller.signal.aborted) return open(url);
						})
						.catch(() => {});
				},
				onCountdown: deviceCountdownOutput(
					!this.debug && !!process.stdout.isTTY,
					(message) => console.info(message),
					(message) => process.stdout.write(message)
				)
			});
			if (token === 'dry-run') return true;
			if (!token) return false;
			this.token = {
				...token,
				device_id: deviceId,
				device_name: DEVICE_NAME,
				device_type: DEVICE_TYPE,
				device_user_agent: DEVICE_USER_AGENT,
				device_auth_origin: 'www',
				auth_type: 'device',
				expires: new Date(Date.now() + token.expires_in * 1000)
			};
			this.signedCms = undefined;
			validationTimer = setTimeout(cancel, 30000);
			if (!(await this.getProfile(false, controller.signal, true, rememberValidationError)) || controller.signal.aborted) {
				return failValidation(`profile validation failed${validationError ? ` (${validationError})` : ''}`);
			}
			validationStage = 'CMS authentication';
			if (!(await this.getCMStoken(false, controller.signal, true, rememberValidationError)) || controller.signal.aborted) {
				return failValidation(`CMS validation failed${validationError ? ` (${validationError})` : ''}`);
			}
			validationStage = 'session save';
			if (!yamlCfg.saveCRTokenAtomic(this.token)) {
				return failValidation('session could not be saved');
			}
			committed = true;
			console.info(`Signed in with Android TV. ${this.signInSessionNotice}`);
			return true;
		} catch {
			return failValidation(`${validationStage} failed${validationError ? ` (${validationError})` : ''}`);
		} finally {
			if (validationTimer) clearTimeout(validationTimer);
			if (signal) signal.removeEventListener('abort', cancel);
			else process.removeListener('SIGINT', cancel);
			// A candidate is committed only after the durable save succeeds.
			if (!committed) {
				this.token = previousToken;
				this.signedCms = previousCMS;
			}
		}
	}

	public async refreshToken(ifNeeded = false, silent = false, onSignInPending?: () => void): Promise<boolean> {
		const work = this.refreshInFlight ?? this.refreshTokenOnce(ifNeeded, silent);
		this.refreshInFlight = work;
		try {
			const outcome = await work;
			if (outcome !== 'sign-in-pending') return outcome;
			onSignInPending?.();
			return false;
		} finally {
			if (this.refreshInFlight === work) this.refreshInFlight = undefined;
		}
	}

	private async requestRefreshedSession(
		previous: CrunchySession,
		{ onRejected, onRequest, onResponse, onRetryableDeviceFailure, signal }: RefreshOptions
	): Promise<CrunchySession | undefined> {
		const request: reqModule.Req['getData'] = (url, options) => {
			onRequest?.();
			return this.authRequest(url, options, previous);
		};
		if (previous.auth_type === 'android') return refreshPhoneToken(request, previous, onRejected, onResponse);
		if (previous.auth_type === 'web') {
			const profile = savedWebAuthProfile(previous);
			const token = await this.requestWebToken(previous.refresh_token, previous.device_id || randomUUID(), 'Token Refresh Failed!', {
				onRejected,
				onRequest,
				refreshOwner: previous,
				profile,
				onResponse,
				signal: AbortSignal.timeout(15_000)
			});
			if (!token) return;
			if (!Object.prototype.hasOwnProperty.call(token, 'refresh_token')) token.refresh_token = previous.refresh_token;
			if (!validDeviceToken(token)) return;
			return token;
		}
		if (!validBasicClient(api.basic_auth_token)) throw new Error(CR_BASIC_REQUIRED);
		if (this.debug && previous.auth_type !== 'device') console.debug(`[DEBUG] Refresh request: ${api.auth}`);
		const client = atob(api.basic_auth_token).split(':');
		const uuid = previous.device_id || randomUUID();
		const body = new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: previous.refresh_token,
			scope: 'offline_access',
			client_id: client[0],
			client_secret: client[1],
			device_id: uuid,
			device_name: previous.device_name || 'emu64xa',
			device_type: previous.device_type || 'ANDROIDTV'
		}).toString();
		const device = previous.auth_type === 'device';
		const requestOptions: FetchParams = {
			method: 'POST',
			headers: device
				? { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': this.deviceUserAgent(previous) }
				: { ...api.crunchyAuthHeader },
			body,
			useProxy: true,
			quietDebug: true,
			onResponse
		};
		let result;
		if (device) {
			const url = `${domain.cr_www}/auth/v1/token`;
			if (this.debug) console.debug(`[DEBUG] Refresh request: ${url} (HTTP/2 required)`);
			const attempt = await deviceAuthAttempt(request, url, requestOptions, signal);
			if (attempt.cancelled) return;
			result = attempt.timedOut ? { ...attempt.result, ok: false } : attempt.result;
			if (onRetryableDeviceFailure && !result.ok && (await deviceFallbackEligible(result))) onRetryableDeviceFailure();
		} else {
			result = await request(api.auth, { ...requestOptions, signal: AbortSignal.timeout(15_000) });
		}

		if (this.debug) console.debug(`[DEBUG] Refresh response: ${result.res?.status ?? 'network error'}`);
		if (!result.ok || !result.res) {
			const providerError = await classifyOAuthError(result.res);
			if (providerError === 'invalid_client') throw new Error(CR_BASIC_REJECTED);
			const rejected = providerError === 'invalid_grant' || providerError === 'invalid_refresh_token';
			if (onRejected) {
				if (rejected) onRejected();
			} else {
				console.error(
					rejected && previous.auth_type === 'device'
						? `Device refresh rejected. Sign in again.\n${crunchyLoginInstruction('--device androidtv')}`
						: 'Token refresh failed; retry later. Saved login was retained.'
				);
			}
			return;
		}
		// Preserve the existing native client's Cloudflare cookie propagation.
		if (!device && result.res.headers.get('Set-Cookie')) {
			api.crunchyDefHeader['Cookie'] = result.res.headers.get('Set-Cookie') as string;
			api.crunchyAuthHeader['Cookie'] = result.res.headers.get('Set-Cookie') as string;
		}
		if (!device && result.headers && result.headers['Set-Cookie']) {
			api.crunchyDefHeader['Cookie'] = result.headers['Set-Cookie'];
			api.crunchyAuthHeader['Cookie'] = result.headers['Set-Cookie'];
			api.crunchyDefHeader['User-Agent'] = result.headers['User-Agent'];
			api.crunchyAuthHeader['User-Agent'] = result.headers['User-Agent'];
		}
		const token = await result.res.json();
		if (token && !Object.prototype.hasOwnProperty.call(token, 'refresh_token')) token.refresh_token = previous.refresh_token;
		if (!validDeviceToken(token)) {
			if (!onRejected) console.error('Invalid refresh response; retry later. Saved login was retained.');
			return;
		}
		return {
			...token,
			device_id: uuid,
			device_name: previous.device_name,
			device_type: previous.device_type,
			...(device ? { device_user_agent: this.deviceUserAgent(previous), device_auth_origin: 'www' } : {}),
			auth_type: previous.auth_type,
			expires: new Date(Date.now() + token.expires_in * 1000)
		};
	}

	private sessionIsCurrent(token: CrunchySession): boolean {
		return typeof token.access_token === 'string' && !!token.access_token.trim() && Date.now() < new Date(token.expires).getTime();
	}

	private async refreshStoredSession(previous: CrunchySession, ifNeeded: boolean, options: RefreshOptions = {}): Promise<CrunchySession | undefined> {
		if (ifNeeded && this.sessionIsCurrent(previous)) return previous;
		const slot = crunchySessionSlot(previous);
		const interrupt = !options.signal && process.env.isGUI !== 'true' && process.listenerCount('SIGINT') === 0 ? new AbortController() : undefined;
		const onInterrupt = () => interrupt?.abort();
		if (interrupt) process.on('SIGINT', onInterrupt);
		const signal = options.signal ?? interrupt?.signal;
		try {
			const refreshed = await yamlCfg.withCRTokenRefreshLock(
				slot,
				async () => {
					if (signal?.aborted) return;
					const saved = yamlCfg.loadCRSessions(true).sessions[slot];
					if (!saved && options.requireSaved) return;
					if (saved && ((previous.account_id && saved.account_id !== previous.account_id) || saved.device_id !== previous.device_id)) return;
					if (saved && slot === 'web' && savedWebAuthProfile(previous).userAgent !== savedWebAuthProfile(saved).userAgent) {
						console.error('Saved web browser profile changed during refresh.');
						return;
					}
					const current = saved ?? previous;
					const storedAccountId = sessionAccountId(current.account_id);
					if (storedAccountId && options.expectedAccountId && storedAccountId !== options.expectedAccountId) {
						options.onProfile?.({ message: 'Invalid (stored account does not match the verified playback account)', failure: 'account' });
						return;
					}
					if ((ifNeeded || current.refresh_token !== previous.refresh_token || current.access_token !== previous.access_token) && this.sessionIsCurrent(current)) {
						if (options.expectedAccountId && !storedAccountId && current.access_token !== previous.access_token) {
							const verified = await this.savedAuthStatus(current, signal);
							if (verified.accountId !== options.expectedAccountId) {
								options.onProfile?.(
									verified.accountId
										? { message: 'Invalid (replacement account does not match)', failure: 'account' }
										: { message: 'Unverified (could not confirm the replacement playback account)', rateLimited: verified.rateLimited }
								);
								return;
							}
							options.onProfile?.(verified);
						}
						return current;
					}
					// A bounded exchange may rotate the credential even if the current command stops.
					const updated = await this.requestRefreshedSession(current, { ...options, signal });
					if (!updated) return;
					const expected = storedAccountId ?? options.expectedAccountId;
					const issued = sessionAccountId(updated.account_id);
					if (expected && issued && expected !== issued) {
						options.onProfile?.({ message: 'Invalid (refreshed account does not match)', failure: 'account' });
						return;
					}
					updated.account_id = expected ?? issued;
					const checked = !signal?.aborted && (options.onProfile || !issued) ? await this.savedAuthStatus(updated, signal, options.showProfile) : undefined;
					if (checked?.failure === 'account') {
						options.onProfile?.(checked);
						return;
					}
					const confirmed = issued ?? checked?.accountId;
					if (!confirmed) {
						options.onProfile?.({
							message: checked?.rateLimited ? checked.message : 'Unverified (could not confirm the refreshed account)',
							rateLimited: checked?.rateLimited
						});
						return;
					}
					updated.account_id = confirmed;
					if (!(await yamlCfg.saveRefreshedCRToken(updated, saved ?? null))) {
						options.onProfile?.({ message: 'Unverified (could not save the refreshed session)' });
						return;
					}
					if (checked) options.onProfile?.(checked);
					return updated;
				},
				options.onSignInPending
			);
			if (!refreshed && !options.onRejected) console.error('Unable to refresh the saved Crunchyroll session. Saved login was retained.');
			return refreshed;
		} finally {
			if (interrupt) {
				process.removeListener('SIGINT', onInterrupt);
				if (signal?.aborted) process.exit(130);
			}
		}
	}

	private async refreshTokenOnce(ifNeeded: boolean, silent: boolean): Promise<RefreshOutcome> {
		try {
			if (['device', 'android', 'web'].includes(this.token.auth_type) && !this.token.refresh_token) {
				console.error(
					this.token.auth_type === 'device'
						? `Device login is missing its refresh token. Sign in again.\n${crunchyLoginInstruction('--device androidtv')}`
						: 'The saved login is missing its refresh token. Sign in again.'
				);
				return false;
			}
			if (!this.token.refresh_token) {
				if (this.token.account_id) {
					console.error('The saved login is missing its refresh token. Sign in again.');
					return false;
				}
				if (!(await this.doAnonymousAuth())) return false;
				if (this.token.refresh_token) {
					if (!(await this.getProfile(silent))) return false;
				} else printAccountDetails(console, { user: 'Anonymous' });
			} else {
				if (ifNeeded && this.sessionIsCurrent(this.token)) return await this.getCMStoken(true);
				let signInPending = false;
				const report: { profile?: SavedAuthStatus } = {};
				const token = await this.refreshStoredSession(this.token, ifNeeded, {
					onSignInPending: () => {
						signInPending = true;
					},
					onProfile: (profile) => {
						report.profile = profile;
					},
					showProfile: !silent
				});
				if (!token) return signInPending ? 'sign-in-pending' : false;
				const profile = report.profile ?? (await this.savedAuthStatus(token, undefined, !silent));
				if (profile.failure !== 'account') {
					if (this.token.access_token !== token.access_token) this.signedCms = undefined;
					this.token = token;
				}
				if (!profile.session) {
					console.error('Get profile failed!');
					return false;
				}
			}
			return await this.getCMStoken();
		} catch (error) {
			console.error(authTransportNotice(error) ?? clientSettingsNotice(error) ?? 'Authentication failed; retry later. Saved login was retained.');
			return false;
		}
	}

	public async getCMStoken(ifNeeded = false, signal?: AbortSignal, quietErrors = false, onError?: (details: string) => void): Promise<boolean> {
		if (!this.token.access_token) {
			if (quietErrors) onError?.('No access token');
			else console.error('No access token!');
			return false;
		}

		if (ifNeeded && this.signedCms) {
			if (Number.isFinite(new Date(this.signedCms.expires).getTime()) && Date.now() < new Date(this.signedCms.expires).getTime()) {
				return true;
			}
		}

		const session = this.token;
		const cmsTokenReq = await this.requestCmsPolicy(session, { signal, quietErrors });
		if (!cmsTokenReq.ok || !cmsTokenReq.res) {
			if (quietErrors) onError?.(await deviceErrorDetails(cmsTokenReq));
			else console.error('Authentication CMS token failed!');
			return false;
		}
		const policy = await this.readCmsPolicy(cmsTokenReq.res);
		if (this.token !== session || signal?.aborted) return false;
		this.signedCms = policy;
		this.printCmsCountry(policy, true);
		const valid = this.checkToken();
		if (!valid && quietErrors) onError?.('CMS response did not include a valid web policy');
		return valid;
	}

	private requestCmsPolicy(session: CrunchySession, options: FetchParams) {
		return this.authRequest(
			api.cms_auth,
			{
				...options,
				quietDebug: options.quietDebug ?? (session.auth_type === 'android' || (options.quietErrors && session.auth_type === 'web')),
				headers: { Authorization: `Bearer ${session.access_token}`, ...this.sessionHeaders(session) }
			},
			session
		);
	}

	private async readCmsPolicy(response: Response): Promise<Record<string, string> | undefined> {
		// The CDN policy and bucket must both come from the www CMS entry.
		const { cms_web } = (await response.json()) as { cms_web?: Record<string, string> };
		return cms_web && [cms_web.bucket, cms_web.policy, cms_web.signature, cms_web.key_pair_id].every((field) => typeof field === 'string' && field.length > 0)
			? cms_web
			: undefined;
	}

	private printCmsCountry(policy?: Record<string, string>, blankLineAfterCountry = false) {
		const country = policy?.bucket.split('/')[1];
		if (country && /^[A-Z]{2}$/i.test(country)) printAccountDetails(console, { country: country.toUpperCase() }, blankLineAfterCountry);
	}

	private async reportOptionalCmsCountry(session: CrunchySession, retainPolicy = false): Promise<boolean> {
		const signal = AbortSignal.timeout(5000);
		try {
			const result = await this.requestCmsPolicy(session, { signal, quietErrors: true, quietDebug: true, skipErrorBody: true });
			if ((result.res ?? result.error?.res)?.status === 429) return true;
			if (!result.ok || !result.res?.ok) return false;
			const policy = await this.readCmsPolicy(result.res);
			if (signal.aborted || (retainPolicy && this.token !== session)) return false;
			if (retainPolicy) this.signedCms = policy;
			this.printCmsCountry(policy);
		} catch {
			// Account verification and playback can proceed when the optional country is unavailable.
		}
		return false;
	}

	public async getCmsData() {
		// check token
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}
		// opts
		const indexReqOpts = [
			api.cms_bucket,
			this.signedCms.bucket,
			'/index?',
			new URLSearchParams({
				force_locale: '',
				preferred_audio_language: 'ja-JP',
				locale: this.locale,
				Policy: this.signedCms.policy,
				Signature: this.signedCms.signature,
				'Key-Pair-Id': this.signedCms.key_pair_id
			})
		].join('');
		const indexReq = await this.req.getData(indexReqOpts, {
			headers: {
				'User-Agent': this.deviceHeaders()['User-Agent']
			}
		});
		if (!indexReq.ok || !indexReq.res) {
			console.error('Get CMS index FAILED!');
			return;
		}
		console.info(await indexReq.res.json());
	}

	public async doSearch(data: SearchData): Promise<SearchResponse> {
		if (!this.token.access_token) {
			console.error('Authentication required!');
			return { isOk: false, reason: new Error('Not authenticated') };
		}
		const searchReqOpts = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};
		const searchStart = data.page ? (data.page - 1) * 5 : 0;
		const searchParams = new URLSearchParams({
			q: data.search,
			n: '5',
			start: data.page ? `${(data.page - 1) * 5}` : '0',
			type: data['search-type'] ?? getDefault('search-type', this.cfg.cli, 'crunchy'),
			locale: this.locale
		}).toString();
		const searchReq = await this.req.getData(`${api.search}?${searchParams}`, searchReqOpts);
		if (!searchReq.ok || !searchReq.res) {
			console.error('Search FAILED!');
			return { isOk: false, reason: new Error('Search failed. No more information provided') };
		}
		const searchResults = (await searchReq.res.json()) as CrunchySearch;
		if (searchResults.total < 1) {
			console.info('Nothing Found!');
			return { isOk: true, value: [] };
		}

		const searchTypesInfo = {
			top_results: 'Top results',
			series: 'Found series',
			movie_listing: 'Found movie lists',
			episode: 'Found episodes'
		};
		for (const search_item of searchResults.data) {
			console.info('%s:', searchTypesInfo[search_item.type as keyof typeof searchTypesInfo]);
			// calculate pages
			const pageCur = searchStart > 0 ? Math.ceil(searchStart / 5) + 1 : 1;
			const pageMax = Math.ceil(search_item.count / 5);
			// pages per category
			if (search_item.count < 1) {
				console.info('  Nothing Found...');
			}
			if (search_item.count > 0) {
				if (pageCur > pageMax) {
					console.info('  Last page is %s...', pageMax);
					continue;
				}
				for (const item of search_item.items) {
					await this.logObject(item);
				}
				console.info(`  Total results: ${search_item.count} (Page: ${pageCur}/${pageMax})`);
			}
		}
		const toSend = searchResults.data.filter((category) => category.type === 'series' || category.type === 'movie_listing').flatMap((category) => category.items);
		return {
			isOk: true,
			value: toSend.map((item): SearchResponseItem => {
				const images = (item.images?.poster_tall ?? [[{ source: '/notFound.png' }]])[0];
				return {
					id: item.id,
					image: images[Math.floor(images.length / 2)].source,
					name: item.title,
					rating: -1,
					desc: item.description
				};
			})
		};
	}

	public async logObject(item: ParseItem, pad?: number, getSeries?: boolean, getMovieListing?: boolean) {
		if (this.debug) {
			console.info(item);
		}
		pad = pad ?? 2;
		getSeries = getSeries === undefined ? true : getSeries;
		getMovieListing = getMovieListing === undefined ? true : getMovieListing;
		item.isSelected = item.isSelected === undefined ? false : item.isSelected;
		if (!item.type) {
			item.type = item.__class__;
		}

		//guess item type
		//TODO: look into better methods of getting item type
		let iType = item.type;
		if (!iType) {
			if (item.episode_number) {
				iType = 'episode';
			} else if (item.season_number) {
				iType = 'season';
			} else if (item.season_count) {
				iType = 'series';
			} else if (item.media_type == 'movie') {
				iType = 'movie';
			} else if (item.movie_release_year) {
				iType = 'movie_listing';
			} else if (item.type && item.type === 'musicVideo') {
				iType = 'music_video';
			} else {
				if (item.identifier !== '') {
					const iTypeCheck = item.identifier?.split('|');
					if (iTypeCheck) {
						if (iTypeCheck[1] == 'M') {
							iType = 'movie';
						} else if (!iTypeCheck[2]) {
							iType = 'season';
						} else {
							iType = 'episode';
						}
					} else {
						iType = 'series';
					}
				} else {
					iType = 'movie_listing';
				}
			}
			item.type = iType;
		}

		const oTypes = {
			series: 'Z', // SRZ
			season: 'S', // VOL
			episode: 'E', // EPI
			movie_listing: 'F', // FLM
			movie: 'M', // MED
			musicVideo: 'MV' // MVD
		};
		// check title
		item.title = item.title != '' ? item.title : 'NO_TITLE';
		// static data
		const oMetadata: string[] = [],
			oBooleans: string[] = [],
			tMetadata = item.type + '_metadata',
			iMetadata = (Object.prototype.hasOwnProperty.call(item, tMetadata) ? item[tMetadata as keyof ParseItem] : item) as Record<string, any>,
			iTitle = [item.title];

		const audio_languages: string[] = [];

		// set object booleans
		if (iMetadata.duration_ms) {
			oBooleans.push(Helper.formatTime(iMetadata.duration_ms / 1000));
		}
		if (iMetadata.is_simulcast) {
			oBooleans.push('SIMULCAST');
		}
		if (iMetadata.is_mature) {
			oBooleans.push('MATURE');
		}
		if (item.versions) {
			for (const version of item.versions) {
				audio_languages.push(version.audio_locale);
				if (version.original) {
					oBooleans.push('SUB');
				} else {
					if (!oBooleans.includes('DUB')) {
						oBooleans.push('DUB');
					}
				}
			}
		} else {
			if (iMetadata.is_subbed) {
				oBooleans.push('SUB');
			}
			if (iMetadata.is_dubbed) {
				oBooleans.push('DUB');
			}
		}
		if (item.playback && item.type != 'movie_listing') {
			oBooleans.push('STREAM');
		}
		// set object metadata
		if (iMetadata.season_count) {
			oMetadata.push(`Seasons: ${iMetadata.season_count}`);
		}
		if (iMetadata.episode_count) {
			oMetadata.push(`EPs: ${iMetadata.episode_count}`);
		}
		if (item.season_number && !iMetadata.hide_season_title && !iMetadata.hide_season_number) {
			oMetadata.push(`Season: ${item.season_number}`);
		}
		if (item.type == 'episode') {
			if (iMetadata.episode) {
				iTitle.unshift(iMetadata.episode);
			}
			if (!iMetadata.hide_season_title && iMetadata.season_title) {
				iTitle.unshift(iMetadata.season_title);
			}
		}
		if (item.is_premium_only) {
			iTitle[0] = `☆ ${iTitle[0]}`;
		}
		// display metadata
		if (item.hide_metadata) {
			iMetadata.hide_metadata = item.hide_metadata;
		}
		const showObjectMetadata = oMetadata.length > 0 && !iMetadata.hide_metadata;
		const showObjectBooleans = oBooleans.length > 0 && !iMetadata.hide_metadata;
		// make obj ids
		const objects_ids: string[] = [];
		objects_ids.push(oTypes[item.type as keyof typeof oTypes] + ':' + item.id);
		if (item.seq_id) {
			objects_ids.unshift(item.seq_id);
		}
		if (item.f_num) {
			objects_ids.unshift(item.f_num);
		}
		if (item.s_num) {
			objects_ids.unshift(item.s_num);
		}
		if (item.external_id) {
			objects_ids.push(item.external_id);
		}
		if (item.ep_num) {
			objects_ids.push(item.ep_num);
		}

		// show entry
		console.info(
			'%s%s[%s] %s%s%s',
			''.padStart(item.isSelected ? pad - 1 : pad, ' '),
			item.isSelected ? '✓' : '',
			objects_ids.join('|'),
			iTitle.join(' - '),
			showObjectMetadata ? ` (${oMetadata.join(', ')})` : '',
			showObjectBooleans ? ` [${oBooleans.join(', ')}]` : ''
		);
		if (item.last_public) {
			console.info(''.padStart(pad + 1, ' '), '- Last updated:', item.last_public);
		}
		if (item.subtitle_locales) {
			iMetadata.subtitle_locales = item.subtitle_locales;
		}
		if (item.versions && audio_languages.length > 0) {
			console.info('%s- Versions: %s', ''.padStart(pad + 2, ' '), langsData.compactCrunchyDubTags(audio_languages));
		}
		if (iMetadata.subtitle_locales && iMetadata.subtitle_locales.length > 0) {
			console.info('%s- Subtitles: %s', ''.padStart(pad + 2, ' '), langsData.parseSubtitlesArray(iMetadata.subtitle_locales));
		}
		if (item.availability_notes) {
			console.info('%s- Availability notes: %s', ''.padStart(pad + 2, ' '), item.availability_notes.replace(/\[[^\]]*]?/gm, ''));
		}
		if (item.type == 'series' && getSeries) {
			await this.logSeriesById(item.id, pad, true);
			console.info('');
		}
		if (item.type == 'movie_listing' && getMovieListing) {
			await this.logMovieListingById(item.id, pad + 2);
			console.info('');
		}
	}

	public async logSeriesById(id: string, pad?: number, hideSeriesTitle?: boolean) {
		// parse
		pad = pad || 0;
		hideSeriesTitle = hideSeriesTitle !== undefined ? hideSeriesTitle : false;
		// check token
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}
		// opts
		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};
		// reqs
		if (!hideSeriesTitle) {
			const seriesReq = await this.req.getData(`${api.content_cms}/series/${id}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`, AuthHeaders);
			if (!seriesReq.ok || !seriesReq.res) {
				console.error('Series Request FAILED!');
				return;
			}
			const seriesData = await seriesReq.res.json();
			await this.logObject(seriesData.data[0], pad, false);
		}
		// seasons list
		const seriesSeasonListReq = await this.req.getData(
			`${api.content_cms}/series/${id}/seasons?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
			AuthHeaders
		);
		if (!seriesSeasonListReq.ok || !seriesSeasonListReq.res) {
			console.error('Series Request FAILED!');
			return;
		}
		// parse data
		const seasonsList = (await seriesSeasonListReq.res.json()) as SeriesSearch;
		if (seasonsList.total < 1) {
			console.info('Series is empty!');
			return;
		}
		for (const item of seasonsList.data) {
			await this.logObject(item, pad + 2);
		}
	}

	public async logMovieListingById(id: string, pad?: number) {
		pad = pad || 2;
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}

		// opts
		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		//Movie Listing
		const movieListingReq = await this.req.getData(`${api.content_cms}/movie_listings/${id}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`, AuthHeaders);
		if (!movieListingReq.ok || !movieListingReq.res) {
			console.error('Movie Listing Request FAILED!');
			return;
		}
		const movieListing = await movieListingReq.res.json();
		if (movieListing.total < 1) {
			console.info('Movie Listing is empty!');
			return;
		}
		for (const item of movieListing.data) {
			await this.logObject(item, pad, false, false);
		}

		//Movies
		const moviesListReq = await this.req.getData(
			`${api.content_cms}/movie_listings/${id}/movies?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
			AuthHeaders
		);
		if (!moviesListReq.ok || !moviesListReq.res) {
			console.error('Movies List Request FAILED!');
			return;
		}
		const moviesList = await moviesListReq.res.json();
		for (const item of moviesList.data) {
			await this.logObject(item, pad + 2);
		}
	}

	public async getNewlyAdded(page: number = 1, type: string, raw: boolean = false, rawoutput?: string) {
		if (!this.token.access_token) {
			console.error('Authentication required!');
			return;
		}
		const newlyAddedReqOpts = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};
		const pageStep = 25;
		const start = page ? (page - 1) * pageStep : 0;
		const newlyAddedParams = new URLSearchParams({
			sort_by: 'newly_added',
			type: type || 'series',
			n: '50',
			start: start.toString(),
			preferred_audio_language: 'ja-JP',
			force_locale: '',
			locale: this.locale
		}).toString();
		const newlyAddedReq = await this.req.getData(`${api.browse_all_series}?${newlyAddedParams}`, newlyAddedReqOpts);
		if (!newlyAddedReq.ok || !newlyAddedReq.res) {
			console.error('Get newly added FAILED!');
			return;
		}
		const newlyAddedResults = await newlyAddedReq.res.json();

		if (raw) {
			console.info(JSON.stringify(newlyAddedResults, null, 2));
			if (rawoutput) {
				try {
					fs.writeFileSync(rawoutput, JSON.stringify(newlyAddedResults), { encoding: 'utf-8' });
					console.info(`Raw output saved to ${rawoutput}`);
				} catch (e) {
					console.error(`Failed to save raw output to ${rawoutput}:`, e);
				}
			}
			return;
		}

		if (!Array.isArray(newlyAddedResults?.data) || !Number.isFinite(newlyAddedResults.total)) {
			console.error('Get newly added FAILED!');
			return;
		}

		const { data, total } = newlyAddedResults;
		console.info('Newly added:');
		for (const item of data) {
			await this.logObject(item, 2);
		}
		const pageCur = start > 0 ? Math.ceil(start / pageStep) + 1 : 1;
		const pageMax = Math.ceil(total / pageStep);
		console.info(`  Total results: ${total} (Page: ${pageCur}/${pageMax})`);
	}

	public async getSeasonById(
		id: string,
		numbers: number,
		e: string | undefined,
		but: boolean,
		all: boolean,
		selection?: Pick<CrunchyMultiDownload, 'dubLang' | 'allDubs'>
	): Promise<ResponseBase<CrunchyEpMeta[]>> {
		selection ??= { dubLang: yargs.appArgv(this.cfg.cli, process.env.isGUI === 'true', 'crunchy').dubLang };
		if (!this.signedCms) {
			console.error('Authentication required!');
			return { isOk: false, reason: new Error('Authentication required') };
		}

		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		//get show info
		const showInfoReq = await this.req.getData(`${api.content_cms}/seasons/${id}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`, AuthHeaders);
		if (!showInfoReq.ok || !showInfoReq.res) {
			console.error('Show Request FAILED!');
			return { isOk: false, reason: new Error('Show request failed. No more information provided.') };
		}
		const showInfo = await showInfoReq.res.json();
		await this.logObject(showInfo.data[0], 0);

		let episodeList: CrunchyEpisodeList;
		//get episode info CMS
		const reqEpsCMSListOpts = [
			api.cms_bucket,
			this.signedCms.bucket,
			'/episodes?',
			new URLSearchParams({
				force_locale: '',
				preferred_audio_language: 'ja-JP',
				locale: this.locale,
				season_id: id,
				Policy: this.signedCms.policy,
				Signature: this.signedCms.signature,
				'Key-Pair-Id': this.signedCms.key_pair_id
			})
		].join('');
		const reqEpsCMSList = await this.req.getData(reqEpsCMSListOpts, AuthHeaders);
		if (!reqEpsCMSList.ok || !reqEpsCMSList.res) {
			console.error('Episode List Request FAILED!');
			return { isOk: false, reason: new Error('Episode List request failed. No more information provided.') };
		}
		//CrunchyEpisodeList
		const episodeListAndroid = (await reqEpsCMSList.res.json()) as CrunchyAndroidEpisodes;

		//get episode info API
		const reqEpsListOpts = [
			api.content_cms + '/seasons/',
			id,
			'/episodes?',
			new URLSearchParams({
				force_locale: '',
				preferred_audio_language: 'ja-JP',
				locale: this.locale
			})
		].join('');
		const reqEpsList = await this.req.getData(reqEpsListOpts, AuthHeaders);
		if (!reqEpsList.ok || !reqEpsList.res) {
			console.error('Episode List Request FAILED!');
			return { isOk: false, reason: new Error('Episode List request failed. No more information provided.') };
		}
		//CrunchyEpisodeList
		const episodeListAPI = (await reqEpsList.res.json()) as CrunchyEpisodeList;

		// if API has more items than CMS use API episodes
		if (episodeListAPI.total > episodeListAndroid.total) {
			episodeList = {
				total: episodeListAPI.total,
				data: episodeListAPI.data,
				meta: {}
			};
		} else {
			episodeList = {
				total: episodeListAndroid.total,
				data: episodeListAndroid.items,
				meta: {}
			};
		}

		const epNumList: {
			ep: number[];
			sp: number;
		} = { ep: [], sp: 0 };
		const epNumLen = numbers;

		if (episodeList.total < 1) {
			console.info('  Season is empty!');
			return { isOk: true, value: [] };
		}

		const doEpsFilter = parseSelect(e as string);
		const selectedMedia: CrunchyEpMeta[] = [];

		episodeList.data.forEach((item) => {
			item.hide_season_title = true;
			if (item.season_title == '' && item.series_title != '') {
				item.season_title = item.series_title;
				item.hide_season_title = false;
				item.hide_season_number = true;
			}
			if (item.season_title == '' && item.series_title == '') {
				item.season_title = 'NO_TITLE';
				item.series_title = 'NO_TITLE';
			}
			item.isSelected = false;
			const selEpId = nextSeasonSelector(item.episode, epNumLen, epNumList);
			// set data
			const images = (item.images?.thumbnail ?? [[{ source: '/notFound.png' }]])[0];
			const epMeta: CrunchyEpMeta = {
				data: [
					{
						mediaId: item.id,
						versions: item.versions ?? null,
						playback: item.playback,
						lang: langsData.languages.find((a) => a.cr_locale === item.audio_locale) ?? langsData.languages.find((a) => a.code === selection.dubLang[0]),
						isSubbed: item.is_subbed,
						isDubbed: item.is_dubbed,
						durationMs: item.duration_ms ?? 0,
						durationMediaId: item.id
					}
				],
				seriesTitle: item.series_title,
				seasonTitle: item.season_title,
				episodeNumber: item.episode,
				episodeTitle: item.title,
				seasonID: item.season_id,
				season: item.season_number,
				showID: id,
				e: selEpId,
				image: images[Math.floor(images.length / 2)].source
			};
			// Check for streams_link and update playback var if needed
			if (item.__links__?.streams?.href) {
				epMeta.data[0].playback = item.__links__.streams.href;
				if (!item.playback) {
					item.playback = item.__links__.streams.href;
				}
			}
			if (item.streams_link) {
				epMeta.data[0].playback = item.streams_link;
				if (!item.playback) {
					item.playback = item.streams_link;
				}
			}
			if (item.versions?.length) {
				const seen = new Set<string>();
				const entries = item.versions.flatMap((version) => {
					const lang = langsData.languages.find((candidate) => candidate.cr_locale === version.audio_locale);
					if (!lang || seen.has(lang.code)) return [];
					seen.add(lang.code);
					return [{ ...epMeta.data[0], mediaId: version.guid || item.id, lang }];
				});
				if (entries.length) epMeta.data = entries;
			}
			this.applyDubSelection(epMeta, selection.dubLang, selection.allDubs);
			// find episode numbers
			if (
				(but && item.playback && !doEpsFilter.isSelected([selEpId, item.id])) ||
				(all && item.playback) ||
				(!but && doEpsFilter.isSelected([selEpId, item.id]) && !item.isSelected && item.playback)
			) {
				selectedMedia.push(epMeta);
				item.isSelected = true;
			}
			// show ep
			item.seq_id = selEpId;
			this.logObject(item);
		});

		// display
		if (selectedMedia.length < 1) {
			console.info('\nEpisodes not selected!\n');
		}

		console.info('');
		return { isOk: true, value: selectedMedia };
	}

	private resolveSelectedVersion(item: CrunchyEpMeta['data'][number], options: CrunchyDownloadOptions): EpisodeVersion | undefined {
		const itemVersions = item.versions;
		if (!itemVersions) return undefined;
		const hasExplicitLanguage = !!item.lang || options.dubLang?.length === 1;
		const configuredLocale = item.lang
			? item.lang.cr_locale
			: options.dubLang?.length === 1
				? langsData.languages.find((lang) => lang.code === options.dubLang[0])?.cr_locale
				: undefined;
		const requestedVersion = configuredLocale ? itemVersions.find((version) => version.audio_locale === configuredLocale) : undefined;
		if (!options.noaudio) return requestedVersion || (!hasExplicitLanguage && itemVersions.length === 1 ? itemVersions[0] : undefined);
		if (requestedVersion?.guid && requestedVersion.media_guid) return requestedVersion;
		const mediaId = item.mediaId.includes(':') ? item.mediaId.split(':')[1] : item.mediaId;
		return (
			itemVersions.find((version) => version.guid === mediaId && version.media_guid) ||
			itemVersions.find((version) => version.original && version.guid && version.media_guid) ||
			itemVersions.find((version) => version.guid && version.media_guid)
		);
	}

	public async downloadEpisode(data: CrunchyEpMeta, options: CrunchyDownloadOptions, isSeries?: boolean): Promise<boolean> {
		return reqModule.requestPreview.run(!!options.dryRun, () => this.runEpisode(data, options, isSeries));
	}

	private async runEpisode(data: CrunchyEpMeta, options: CrunchyDownloadOptions, isSeries?: boolean): Promise<boolean> {
		options = { ...options };
		const state: PlaybackRecoveryState = {
			budget: options.queueRecovery ?? this.commandRecovery ?? { used: false },
			permitClear: !!options.tsd,
			preflightChecked: false,
			resetPerformed: false,
			noticeShown: false,
			ordinal: 0
		};
		options.queueRecovery = state.budget;
		options.recoveryState = state;
		if (options.offlineLic && options.qall && !options.qallLanguages?.length) {
			options.qall = false;
			if (!state.budget.offlineQallNoticeShown) {
				console.info('--qall is disabled with --offline-lic because full discovery makes too many requests. Scanning the selected dubs.');
				state.budget.offlineQallNoticeShown = true;
			}
		}
		const versions = data.data?.[0]?.versions;
		const requested = (data.data ?? []).map((item) => this.resolveSelectedVersion(item, options));
		const selectionTrace = options.qall ? '--qall' : '--dubLang';
		const debugSelection = (message: string) => {
			if (this.debug) console.debug(`${selectionTrace} ${message}`);
		};
		debugSelection(`start: ${versions?.length ?? 0} version records, ${requested.length} requested items, quality selection ${options.q === 0 ? 'automatic' : options.q}.`);
		if (!options.noaudio) {
			const items = data.data ?? [];
			const failedItems = items.filter((item, index) => item.versions != null && (!requested[index]?.guid || !requested[index]?.media_guid));
			const missingRequired = (data.requiredDubLang ?? []).filter((code) => {
				const index = items.findIndex((item) => item.lang?.code === code);
				return index < 0 || (items[index].versions != null && (!requested[index]?.guid || !requested[index]?.media_guid));
			});
			if (missingRequired.length || failedItems.length) {
				debugSelection(
					`requested audio validation failed: ${missingRequired.length} missing required language(s), ${failedItems.length} unresolved or incomplete requested item(s).`
				);
				const failedCodes = failedItems.map((item) => item.lang?.code ?? (options.dubLang.length === 1 ? options.dubLang[0] : 'unknown'));
				let missing = [...new Set(missingRequired.length ? missingRequired : failedCodes)];
				if (data.requiredDubLang) {
					missing = [...new Set([...data.requiredDubLang.filter((code) => missing.includes(code)), ...missing])];
				} else if (options.requestedDubLang && versions != null) {
					missing = [
						...new Set(
							options.requestedDubLang
								.filter((code) => {
									const locales = langsData.languages.filter((lang) => lang.code === code).map((lang) => lang.cr_locale);
									return !versions.some((version) => locales.includes(version.audio_locale) && version.guid && version.media_guid);
								})
								.concat(missing)
						)
					];
				}
				const names = [...new Set(missing.map((code) => langsData.languages.find((lang) => lang.code === code)?.name ?? code))];
				console.error(`Selected audio languages were not found: ${names.join(', ')}`);
				return false;
			}
		}

		const episode = data.data?.[0];
		if (episode) {
			const title = data.seasonTitle && data.episodeNumber && data.episodeTitle ? `${data.seasonTitle} - ${data.episodeNumber} - ${data.episodeTitle}` : '...';
			console.info(`Requesting: [${episode.mediaId}] ${title}`);
		}

		// Report the episode options before internal video and audio passes override them.
		if (episode && !options.dryRun) {
			if (options.novids) console.info(`Skipping video download... ${skipReason(options, 'novids')}`);
			if (options.noaudio) console.info(`Skipping audio download... ${skipReason(options, 'noaudio')}`);
			if (!options.skipsubs) {
				if (options.nosubs) {
					const message = options.dlsubsExplicit ? 'Subtitles will not be downloaded or muxed' : 'Subtitles downloading skipped!';
					console.info(`${message} ${skipReason(options, 'nosubs')}`);
				} else if (options.hslang && options.hslang !== 'none') {
					console.warn(`Subtitles downloading disabled for hardsubs streams. ${skipReason(options, 'hslang', options.hslang)}`);
				} else if (options.dlsubs?.includes('none') && !options.dlsubs.includes('all')) {
					console.info(`Subtitles downloading skipped! ${skipReason(options, 'dlsubs', 'none')}`);
				}
			}
		}

		const selectedLocales = new Set<string>(requested.filter((version): version is EpisodeVersion => !!version).map((version) => version.audio_locale));
		const allDubs = data.allDubs ?? options.allDubs;
		const requireSharedTiming = !allDubs && !options.noaudio && !options.bypasssync && selectedLocales.size > 1;
		const extraLanguages = options.qall ? options.qallLanguages : undefined;
		const extraLocales = extraLanguages?.length ? new Set(langsData.languages.filter((lang) => extraLanguages.includes(lang.code)).map((lang) => lang.cr_locale)) : undefined;
		const activeVersions = options.qall
			? extraLocales
				? versions?.filter((version) => selectedLocales.has(version.audio_locale) || extraLocales.has(version.audio_locale))
				: versions
			: requested.every(Boolean)
				? versions?.filter((version) => selectedLocales.has(version.audio_locale))
				: [];
		const perRequestDiscovery = !!options.qall || selectedLocales.size > 1;
		const discoveryPause = options.discoveryTimmer;
		const eligible =
			!options.novids && !(options as CrunchyMuxOptions).keepAllVideos && options.hslang === 'none' && !!versions?.length && data.data.every((item) => item.versions?.length);
		const unique = [...new Map((eligible ? (versions ?? []) : []).filter((version) => version.guid && version.media_guid).map((version) => [version.guid, version])).values()];
		const conflicting = versions?.some((version) =>
			unique.some((item) => item.guid === version.guid && (item.audio_locale !== version.audio_locale || item.media_guid !== version.media_guid))
		);
		const sameEpisode = !conflicting && requested.every((version) => version && unique.some((item) => item.guid === version.guid && item.media_guid === version.media_guid));
		const sources: VideoSource[] = unique
			.filter((version) => activeVersions?.some((active) => active.guid === version.guid))
			.map((version) => ({
				guid: version.guid,
				locale: version.audio_locale,
				languageCode: langsData.languages.find((lang) => lang.cr_locale === version.audio_locale)?.code || ''
			}));
		const validSources = sources.every((source) => source.guid && source.locale && source.languageCode);
		if (eligible && sameEpisode && validSources && extraLanguages?.length) {
			const missing = [...new Set(extraLanguages)].filter((code) => !sources.some((source) => source.languageCode === code));
			if (missing.length) console.info(`[Notice: skipping unavailable --qall language tags: ${missing.join(', ')}]`);
		}
		if (this.debug) {
			debugSelection(
				`scope: ${options.qall ? (extraLocales ? `selected languages plus ${extraLanguages?.join(', ')}` : 'full catalogue') : 'selected languages'}, ${selectedLocales.size} requested locale(s).`
			);
			debugSelection(
				`metadata: ${versions?.length ?? 0} catalogue entries, ${sources.length} candidates, ${requested.length} requested; eligible=${eligible}, sameEpisode=${sameEpisode}, validSources=${validSources}.`
			);
			if (!eligible) {
				const missingLists = data.data.flatMap((item, index) => (item.versions?.length ? [] : [index + 1]));
				debugSelection(
					`metadata eligibility: video enabled=${!options.novids}, single video selection=${!(options as CrunchyMuxOptions).keepAllVideos}, raw video=${options.hslang === 'none'}.`
				);
				debugSelection(
					`metadata: ${missingLists.length ? `missing version lists for requested item(s) ${missingLists.join(', ')}` : 'full discovery is not applicable to the selected options'}.`
				);
			} else {
				const localeLabel = (locale: unknown) =>
					typeof locale === 'string' && /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8}){0,3}$/i.test(locale) ? locale : locale ? '<invalid locale>' : '<missing locale>';
				for (const [index, version] of (versions ?? []).entries()) {
					const issues: string[] = [];
					if (!version.guid) issues.push('missing version ID');
					if (!version.media_guid) issues.push('missing media ID');
					if (!langsData.languages.some((lang) => lang.cr_locale === version.audio_locale)) issues.push('unrecognized language');
					const canonical = unique.find((item) => item.guid === version.guid);
					if (canonical && (canonical.audio_locale !== version.audio_locale || canonical.media_guid !== version.media_guid)) issues.push('conflicting version metadata');
					if (index < VIDEO_SELECTION_DEFAULTS.maxVersions || issues.length) {
						const outsideScope = (!options.qall || !!extraLocales) && !activeVersions?.some((active) => active.guid === version.guid);
						debugSelection(
							`metadata: catalogue entry ${index + 1} (${localeLabel(version.audio_locale)}): ${issues.length ? issues.join(', ') : 'valid'}${outsideScope ? ' (outside selected-language scope)' : ''}.`
						);
					}
				}
				if ((versions?.length ?? 0) > VIDEO_SELECTION_DEFAULTS.maxVersions)
					debugSelection(`metadata: valid row details after the first ${VIDEO_SELECTION_DEFAULTS.maxVersions} entries omitted; problematic rows retained.`);
				for (const [index, version] of requested.entries()) {
					const matches = !!version && unique.some((item) => item.guid === version.guid && item.media_guid === version.media_guid);
					debugSelection(`metadata: requested item ${index + 1}: ${matches ? 'matched' : version ? 'version not found in the catalogue' : 'no resolved version'}.`);
				}
				if (!sources.length) debugSelection('metadata: no eligible catalogue candidates.');
				if (sources.length > VIDEO_SELECTION_DEFAULTS.maxVersions)
					debugSelection(`metadata: candidate count exceeds the limit of ${VIDEO_SELECTION_DEFAULTS.maxVersions}.`);
				else debugSelection(`metadata: candidate count within the limit of ${VIDEO_SELECTION_DEFAULTS.maxVersions}.`);
			}
		}
		const offlineProbeCount = sources.length * OFFLINE_RESOLUTIONS.length;
		// Each lease may require the acquisition and three manifests. Cleanup counts only toward batch pacing.
		const offlinePacingMs = perRequestDiscovery
			? offlineProbeCount * 4 * (discoveryPause ?? VIDEO_SELECTION_DEFAULTS.qallDiscoveryGapMaxExclusiveMs - 1)
			: Math.max(0, Math.ceil((offlineProbeCount * 5) / VIDEO_SELECTION_DEFAULTS.discoveryBatchSize) - 1) * (discoveryPause ?? 0);
		const discoveryBudgetMs = perRequestDiscovery ? VIDEO_SELECTION_DEFAULTS.qallDiscoveryTimeoutMs : VIDEO_SELECTION_DEFAULTS.discoveryTimeoutMs;
		let offlineUnavailable: string | undefined;
		if (options.offlineLic) {
			if (options.hslang !== 'none') offlineUnavailable = 'hardsubs are unavailable';
			else if (options.novids || (options as CrunchyMuxOptions).keepAllVideos) offlineUnavailable = 'this request requires a different video selection mode';
			else if (!eligible || !sameEpisode || !validSources || !sources.length) offlineUnavailable = 'compatible episode version metadata is unavailable';
			else if (sources.length > VIDEO_SELECTION_DEFAULTS.maxVersions) offlineUnavailable = 'too many episode versions for the discovery limit';
			else if (offlinePacingMs >= discoveryBudgetMs) offlineUnavailable = 'the offline catalogue exceeds the discovery pacing budget';
			else if (!options.dryRun && cdm !== 'widevine') offlineUnavailable = 'a Widevine CDM is required';
		}
		const resolved = await this.resolveDownloadRouting(options, offlineUnavailable);
		if (!resolved) return false;
		// Share one episode identity and the selected quality across video, audio and mixed-manifest passes.
		const outputId = episode?.versions?.find((item) => item.original)?.guid || episode?.mediaId.split(':').pop() || data.e;
		const routing: PlaybackRouting = { ...resolved, output: { id: outputId, ccTag: filenameCaptionTag(options), dubs: data.data } };
		if (!routing.offline && !options.novids && !(options as CrunchyMuxOptions).keepAllVideos && options.hslang === 'none') {
			const selected = new Map<string, VideoSource>();
			if (!options.noaudio) {
				for (const [index, item] of data.data.entries()) {
					const version = requested[index];
					const locale = version?.audio_locale ?? item.lang?.cr_locale;
					const language = langsData.languages.find((lang) => lang.cr_locale === locale) ?? item.lang;
					const guid = version?.guid ?? item.mediaId.split(':').pop();
					if (guid && locale && language) selected.set(guid, { guid, locale, languageCode: language.code });
				}
			}
			// Legacy batches can have neither version metadata nor identified dub languages.
			if (selected.size || options.noaudio) routing.episode = { requested: selected, allDubs: !!allDubs, embedded: new Set(), owners: new Map() };
		}
		const offlineController = routing.offline?.controller;
		const offlineCli = !!offlineController && process.env.isGUI !== 'true';
		const onOfflineSignal = () => offlineController?.abort();
		const broadDiscoveryWarning = options.qall || !!allDubs || new Set(data.requiredDubLang ?? []).size > 2 || selectedLocales.size > 2;
		if (broadDiscoveryWarning && !state.budget.qallWarned) {
			console.warn(
				options.qall && !extraLanguages?.length
					? 'Full stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'
					: 'Multi-stream discovery scans more sources, is slower, and can trigger rate limits affecting normal viewing.'
			);
			state.budget.qallWarned = true;
		}
		if (offlineCli) {
			process.on('SIGINT', onOfflineSignal);
			process.on('SIGTERM', onOfflineSignal);
		}
		try {
			if (state.permitClear) {
				if (!(await this.refreshToken(true, true)) || offlineController?.signal.aborted) return false;
				const headers = this.playbackHeaders(routing.video);
				const controller = offlineController ?? new AbortController();
				const onSignal = () => controller.abort();
				const cli = process.env.isGUI !== 'true';
				const indicator = new WorkingIndicator(cli && !this.debug && !this.req.argv?.debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb');
				if (cli && !offlineCli) {
					process.on('SIGINT', onSignal);
					process.on('SIGTERM', onSignal);
				}
				indicator.start();
				let released = false;
				const release = () => {
					if (released) return;
					released = true;
					indicator.stop();
					if (cli && !offlineCli) {
						process.removeListener('SIGINT', onSignal);
						process.removeListener('SIGTERM', onSignal);
					}
				};
				const sourceCount = Math.max(1, new Set((activeVersions ?? []).map((version) => version.guid)).size);
				const maxCalls = routing.offline ? offlineProbeCount * 5 : sourceCount * (options.vstream === 'android' || options.vstream === 'androidtab' ? 7 : 5);
				const scheduler = new DiscoveryScheduler(
					maxCalls,
					undefined,
					controller.signal,
					(retry, ms, kind) => indicator.waiting(retry, ms, kind, state.ordinal, state.owned || state.resetPerformed ? 2 : 3),
					discoveryPause,
					undefined,
					perRequestDiscovery,
					() => indicator.extraTime()
				);
				state.initial = { scheduler, controller, indicator, release };
				state.preflightChecked = true;
				if (!(await this.resolvePlaybackCapacity(headers, scheduler, controller.signal, state, indicator))) return false;
			}

			let res: Awaited<ReturnType<Crunchy['downloadMediaList']>>;
			let muxOptions = options;
			let fallbackCause: string | undefined;
			let hlsPreview: ReturnedHlsPreview | undefined;
			const videoDashRoute = dashPlaybackRoute(routing.video);
			const requestedCode = data.data?.[0]?.lang?.code || (options.dubLang?.length === 1 ? options.dubLang[0] : undefined);
			const fallbackLanguage =
				langsData.languages.find((lang) => lang.code === requestedCode)?.code ||
				(versions?.length === 1 ? langsData.languages.find((lang) => lang.cr_locale === versions[0].audio_locale)?.code : undefined) ||
				'requested';
			if (eligible) {
				if (!sameEpisode || !validSources) fallbackCause = 'version metadata unavailable';
				if (sameEpisode && validSources) {
					debugSelection(`discovery starting: ${sources.length} candidates; timing checks ${options.noaudio || options.bypasssync ? 'not enforced' : 'enforced'}.`);
					if (!(await this.refreshToken(true, true)) || offlineController?.signal.aborted) return false;
					const headers = this.playbackHeaders(routing.video);
					const preferred = [...new Set(requested.map((version) => version!.guid))];
					const playbackBinding = accountBinding(playbackAccountId(routing.video));
					const observePlayback = (response: Response) => observePlaybackWait(this.rateLimitDirectory(), playbackBinding, response);
					const initial = state.initial;
					const controller = initial?.controller ?? offlineController ?? new AbortController();
					const onSignal = () => controller.abort();
					const cli = process.env.isGUI !== 'true';
					const indicator =
						initial?.indicator ??
						new WorkingIndicator(cli && !this.debug && !this.req.argv?.debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb');
					if (!initial && cli && !offlineCli) {
						process.on('SIGINT', onSignal);
						process.on('SIGTERM', onSignal);
					}
					indicator.start();
					let discovery: Awaited<ReturnType<typeof discoverVideoCandidates>>;
					let videoAuthRejected = false;
					let formatRejected = false;
					let protectedMaster: { body: string; url: string } | undefined;
					let playbackMetadata: CrunchyPlayStream | undefined;
					let activeOfflineResolution: number | undefined;
					const offlineHls: ReturnedHlsPreview[] = [];
					const compareHls = !routing.offline && !options.noaudio && preferred.length > 1;
					const streamingHls = new Map<string, Pick<CatalogVideo, 'height' | 'width' | 'bandwidth'> & { identity: string }>();
					const previewMasters = new Map<string, ReturnedHlsPreview>();
					try {
						const route = routing;
						const offlineLeases = new Map<string, OfflineLease>();
						discovery = await discoverVideoCandidates({
							signal: controller.signal,
							onWaiting: (retry, ms, kind, playbackRetry) =>
								indicator.waiting(retry, ms, kind, state.owned ? state.ordinal : playbackRetry, state.owned || state.resetPerformed ? 2 : 3),
							scheduler: initial?.scheduler,
							replayLimit: () => (state.resetPerformed ? 2 : 3),
							recoveryBudget: options.queueRecovery,
							recover: async (attempt, scheduler, signal, headers, refusedAt, refusedWall) => {
								state.ordinal = attempt;
								if (!state.noticeShown) {
									this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used);
									state.noticeShown = true;
								}
								const ok = await this.resolvePlaybackCapacity(
									this.playbackHeaders(route.video),
									scheduler,
									signal,
									state,
									indicator,
									{
										headers,
										track: 'video',
										ordinal: attempt,
										at: refusedAt,
										wall: refusedWall
									},
									attempt < 3
								);
								return ok;
							},
							fixedPauseMs: discoveryPause,
							qall: perRequestDiscovery,
							traceSelection: selectionTrace,
							onSlow: () => indicator.extraTime(),
							onAcquired: () => {
								state.owned = false;
								state.ownedOrdinal = 0;
								state.ordinal = 0;
							},
							req: this.req,
							headers,
							manifestHeaders: (url) => this.manifestHeaders(url, route.video),
							acceptCurrentManifest:
								videoDashRoute || compareHls
									? (source, body, url) => {
											const actual = manifestFormat(body);
											if (actual === 'DASH') return true;
											if (actual === 'HLS' && route.offline && playbackMetadata && activeOfflineResolution !== undefined) {
												offlineHls.push({
													guid: source.guid,
													owner: route.video,
													stream: playbackMetadata,
													body,
													offlineResolution: activeOfflineResolution
												});
												return 'skip-source';
											}
											if (!route.offline && !preferred.includes(source.guid)) return 'skip-source';
											if (actual === 'HLS' && !route.offline) {
												if (hasFairPlay(body)) protectedMaster = { body, url };
												else if (compareHls && playbackMetadata) {
													try {
														assertSupportedHlsEncryption(body);
														const master = hlsQualities(body, url, options.x);
														const variant = selectHlsQuality(master, options.q);
														if (!variant) throw new Error('No selected HLS video quality');
														streamingHls.set(source.guid, {
															identity: hlsVideoIdentity(variant),
															height: variant.RESOLUTION?.height ?? 0,
															width: variant.RESOLUTION?.width ?? 0,
															bandwidth: variant.bandwidth
														});
														if (options.dryRun)
															previewMasters.set(source.guid, { guid: source.guid, owner: route.video, stream: { ...playbackMetadata, url }, body });
														return 'skip-source';
													} catch (error) {
														console.error(`Cannot use HLS: ${String(error)}`);
														formatRejected = true;
													}
												} else if (options.dryRun && playbackMetadata)
													hlsPreview = { guid: source.guid, owner: route.video, stream: playbackMetadata, body };
											} else if (videoDashRoute) {
												acceptsPlaybackFormat(videoDashRoute, actual, 'Video', route.offline ? 'offline' : 'download');
												formatRejected = true;
											}
											return false;
										}
									: undefined,
							sources,
							resolutions: route.offline ? OFFLINE_RESOLUTIONS : undefined,
							requested: preferred,
							ordinal: options.x,
							noAudio: !!options.noaudio,
							ignoreTiming: !!options.noaudio || !!options.bypasssync,
							debug: this.debug || !!this.req.argv?.debug,
							authorize: async (signal) => {
								if (route.video.slot !== 'legacy' && !this.sessionIsCurrent(route.video.session)) {
									const verified = await this.verifyPlaybackOwner(route.video, 'Video', 1, signal);
									signal.throwIfAborted();
									if (!verified) {
										videoAuthRejected = true;
										throw new Error('Playback session could not be verified');
									}
								}
								if (!confirmEpisodeOwner(route.episode, route.video, 'Video')) {
									videoAuthRejected = true;
									throw new Error('Discovery owner changed');
								}
							},
							acquire: async (source, signal, resolution) => {
								if (route.offline) {
									if (resolution === undefined) throw new Error('Offline resolution unavailable');
									try {
										const lease = await route.offline.acquire(source.guid, resolution, signal);
										offlineLeases.set(JSON.stringify([source.guid, lease.token]), lease);
										activeOfflineResolution = resolution;
										playbackMetadata = { ...lease.stream, token: '' };
										return { token: lease.token, url: lease.manifestUrl };
									} catch (error) {
										if (error instanceof OfflineAcquisitionError && error.authRejected) {
											videoAuthRejected = true;
											playbackAuthError('Video', route.video.endpoint, 'playback-rejected', 'offline download');
										} else if (error instanceof OfflineAcquisitionError && error.status !== 429) {
											console.error(error.message);
										}
										throw error;
									}
								}
								const response = await this.req.getData(this.playbackURL(route.video, source.guid), {
									...this.playbackHeaders(route.video),
									debugMethodAndHeaders: true,
									traceHttp: true,
									signal,
									onResponse: observePlayback,
									...(options.queueRecovery ? { quietErrors: true, deferErrorBody: true } : {})
								});
								if (!response.ok || !response.res) {
									if (await playbackCredentialsRejected(response.res)) {
										videoAuthRejected = true;
										playbackAuthError('Video', route.video.endpoint, 'playback-rejected');
										if (!options.noaudio && route.video === route.audio) playbackAuthError('Audio', route.audio.endpoint, 'playback-rejected');
										throw new Error('Playback session rejected');
									}
									if (options.queueRecovery && !response.error && response.res?.status === 429 && isPlaybackRefusal(429, await readLimitedManifest(response.res)))
										throw new PlaybackRefusal(response.res.headers, 'video');
									throw new Error(response.res?.status === 429 ? 'playback HTTP 429' : 'Playback request failed');
								}
								const stream = (await response.res.json()) as CrunchyPlayStream;
								if ((videoDashRoute && options.dryRun) || compareHls) playbackMetadata = { ...stream, token: '' };
								return { token: stream.token, url: stream.url, legacyPlayback: this.legacyPlaybackManifest(route.video, source.guid, stream) };
							},
							prepareDownload:
								!route.offline && route.video.slot === 'legacy' && (options.vstream === 'android' || options.vstream === 'androidtab')
									? async (source, signal) => {
											const response = await this.req.getData(
												`https://cr-play-service.prd.crunchyrollsvc.com/v3/${source.guid}/${CrunchyVideoPlayStreams[options.vstream]}/download`,
												{
													...headers,
													signal,
													debugMethodAndHeaders: true,
													traceHttp: true,
													onResponse: observePlayback,
													...(options.queueRecovery ? { quietErrors: true, deferErrorBody: true } : {})
												}
											);
											const status = response.res?.status ?? response.error?.res?.status;
											if (!response.ok || !response.res) {
												if (await playbackCredentialsRejected(response.res))
													reportPlaybackAuthError(`Video endpoint "${route.video.endpoint}" rejected its saved session.`);
												if (!response.error && (status === 403 || status === 404)) return { status: 'unavailable' as const };
												if (
													options.queueRecovery &&
													!response.error &&
													status === 429 &&
													response.res &&
													isPlaybackRefusal(429, await readLimitedManifest(response.res))
												)
													throw new PlaybackRefusal(response.res.headers, 'video');
												throw new Error(status === 429 ? 'download HTTP 429' : 'download request outcome unknown');
											}
											const stream = (await response.res.json()) as CrunchyPlayStream;
											return { status: 'ok' as const, token: stream.token, url: stream.url };
										}
									: undefined,
							resolve: (_source, lease, downloadUrl) => this.convertDownloadToPlayback(downloadUrl, lease.url),
							close: async (source, token, signal) => {
								if (route.offline) {
									const lease = offlineLeases.get(JSON.stringify([source.guid, token]));
									return lease ? lease.close() : false;
								}
								const response = await this.req.getData(this.playbackTokenURL(route.video, source.guid, token), {
									...this.playbackHeaders(route.video),
									signal,
									debugMethodAndHeaders: true,
									method: 'DELETE'
								});
								return response.ok && (response.res?.status === 200 || response.res?.status === 204);
							}
						});
					} finally {
						if (initial) {
							initial.release();
							state.initial = undefined;
						} else {
							indicator.stop();
							if (cli && !offlineCli) {
								process.removeListener('SIGINT', onSignal);
								process.removeListener('SIGTERM', onSignal);
							}
						}
					}
					debugSelection(
						discovery.status === 'ok'
							? `discovery completed: ${discovery.entries.length} eligible video qualities, ${discovery.references.length} timing references.`
							: `discovery outcome: ${discovery.status}.`
					);
					if (videoAuthRejected || offlineController?.signal.aborted) return false;
					if (discovery.status === 'cancelled' || discovery.status === 'rate-limited') {
						console.error(discovery.status === 'cancelled' ? 'Video discovery cancelled' : `Video discovery stopped: ${discovery.reason}`);
						return false;
					}
					if (discovery.status === 'unsafe') {
						if (/(?:playback|offline) HTTP 429/.test(discovery.reason ?? '') && !state.noticeShown) {
							this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used);
							state.noticeShown = true;
						}
						console.error(`Unable to safely complete video discovery${discovery.reason ? `: ${discovery.reason}` : ''}`);
						return false;
					}
					if (formatRejected) return false;
					if (protectedMaster) {
						showHlsSelection(protectedMaster.body, protectedMaster.url, options.x, options.q);
						reportFairPlay('Video', protectedMaster.url);
						return false;
					}
					if (streamingHls.size && routing.episode) {
						if (requireSharedTiming) {
							console.error(
								'HLS video timing cannot be verified against all selected audio languages. Select a single dub with --dubLang or use --bypasssync to allow timing differences.'
							);
							return false;
						}
						const rows = discovery.status === 'fallback' ? discovery.requestedVideos : undefined;
						if (!rows || preferred.some((guid) => !streamingHls.has(guid) && !rows.some((row) => row.source.guid === guid))) {
							console.error('Could not safely resolve the requested video sources.');
							return false;
						}
						const winner = chooseRequestedVideo(preferred, streamingHls, rows, options.q);
						if (!winner) return false;
						routing.episode.requestedVideo = winner.guid;
						if (winner.format === 'DASH') {
							const reference = winner.rows.filter((item) => item.family === 'Current').pop();
							if (!reference) return false;
							// Keep the original requested-version acquisition and verify the exact winning DASH row.
							routing.episode.mixedDash = {
								kind: 'video',
								selected: winner.quality,
								rows: winner.rows,
								references: [reference],
								ignoreTiming: !!options.bypasssync
							};
						}
						routing.episode.hlsVariants = new Map([...streamingHls].map(([guid, item]) => [guid, item.identity]));
						if (options.dryRun) routing.episode.previews = previewMasters;
					}
					let offlineDashSelection: CatalogVideo | undefined;
					if (offlineHls.length) {
						if (preferred.length !== 1 || sources.some((source) => !selectedLocales.has(source.locale))) {
							console.error(
								preferred.length !== 1
									? 'Cannot safely compare offline HLS across multiple dubs.'
									: 'Cannot safely compare offline HLS across multiple video languages.'
							);
							return false;
						}
						if (discovery.status === 'fallback' && discovery.reason !== 'offline manifest unavailable for a video source') {
							console.error('Offline discovery did not finish safely.');
							return false;
						}
						const selectedSource = sources.find((source) => source.guid === preferred[0]);
						if (!selectedSource) return false;
						const hlsChoices = new Map<CatalogVideo, ReturnedHlsPreview>();
						try {
							for (const item of offlineHls) {
								for (const [ordinal, quality] of hlsQualities(item.body, item.stream.url, options.x).qualities.entries()) {
									if (
										!quality.RESOLUTION ||
										![quality.RESOLUTION.width, quality.RESOLUTION.height, quality.bandwidth].every((value) => Number.isFinite(value) && value > 0)
									)
										continue;
									const entry: CatalogVideo = {
										source: selectedSource,
										family: 'Current',
										offlineResolution: item.offlineResolution,
										representationId: `hls-${ordinal}`,
										representationKey: `hls-${item.offlineResolution}-${ordinal}`,
										baseUrlOrdinals: [0, 0, 0, 0],
										width: quality.RESOLUTION.width,
										height: quality.RESOLUTION.height,
										bandwidth: quality.bandwidth,
										codecs: quality.CODECS ?? '',
										server: quality.server,
										serverOrdinal: options.x,
										periodOrdinal: 1,
										adaptationOrdinal: 1,
										representationOrdinal: ordinal + 1
									};
									hlsChoices.set(entry, { ...item, previousQuality: { height: entry.height, bandwidth: entry.bandwidth } });
								}
							}
						} catch {
							console.error('The offline HLS catalogue is invalid.');
							return false;
						}
						const choices = rankVideoCandidates([...(discovery.status === 'ok' ? discovery.entries : []), ...hlsChoices.keys()], preferred);
						const selectedIndex = options.q === 0 ? choices.length - 1 : options.q - 1;
						const choice = choices[selectedIndex];
						if (!choice) {
							console.error('Requested offline quality is not available.');
							const protectedPlaylist = !choices.length && offlineHls.find((item) => item.guid === preferred[0] && hasFairPlay(item.body));
							if (protectedPlaylist) reportFairPlay('Video', protectedPlaylist.stream.url);
							return false;
						}
						console.info(
							`Available Video Qualities:\n${formatGroupedVideoQualities(
								choices.map((entry) => ({
									height: entry.height,
									text: `${formatVideoCandidate(entry)}${hlsChoices.has(entry) ? ' (HLS)' : ''}`,
									family: entry.family,
									bandwidth: entry.bandwidth
								})),
								selectedIndex,
								{ compact: !options.qall }
							)}`
						);
						const hlsChoice = hlsChoices.get(choice);
						if (hlsChoice) {
							if (hasFairPlay(hlsChoice.body)) {
								showHlsSelection(hlsChoice.body, hlsChoice.stream.url, options.x, options.q, hlsChoice.previousQuality);
								reportFairPlay('Video', hlsChoice.stream.url);
								return false;
							}
							res = await this.downloadMediaList(data, options, undefined, undefined, routing, hlsChoice);
							if (!res || res.error) return false;
						} else offlineDashSelection = choice;
					}
					const decision = discovery.status === 'ok' && !routing.offline ? chooseCatalogueVideo(discovery, options.q, !!allDubs, !!options.bypasssync) : undefined;
					if (decision?.status === 'strict') {
						console.error(strictTimingFailure(decision.best, videoSourceName));
						return false;
					}
					if (requireSharedTiming && discovery.status === 'ok' && !discovery.entries.length && discovery.timingFallbackReason) {
						const orderedReferences = preferred.map((guid) => discovery.references.find((reference) => reference.source.guid === guid));
						const primary = orderedReferences.find((reference) => reference?.timing);
						const unmatched = new Map<string, string>();
						for (const reference of orderedReferences) {
							if (!primary || !reference || reference.source.languageCode === primary.source.languageCode) continue;
							const timing = timingCompatible(primary, [reference]);
							if (timing.compatible) continue;
							const { languageCode, locale } = reference.source;
							const name = langsData.languages.find((lang) => lang.cr_locale === locale)?.name ?? languageCode;
							unmatched.set(languageCode, `${name} (${languageCode}, ${describeTimingMismatch(timing)})`);
						}
						const mismatch = unmatched.size ? `: ${[...unmatched.values()].join(', ')}` : ` (${discovery.timingFallbackReason})`;
						const remedy = unmatched.size ? `Remove ${[...unmatched.keys()].join(', ')} from --dubLang` : 'Select a single dub with --dubLang';
						console.error(`Selected audio languages could not be matched${mismatch}. ${remedy} or use --bypasssync to allow timing differences.`);
						return false;
					}
					if (discovery.status === 'fallback' && !hlsPreview && !res && !streamingHls.size) fallbackCause = discovery.reason;
					const choice = decision?.status === 'selected' ? decision : undefined;
					const entries = decision?.entries ?? (discovery.status === 'ok' ? discovery.entries : []);
					if (discovery.status === 'ok' && !entries.length)
						fallbackCause = discovery.timingFallbackReason ? (options.q === 0 ? discovery.timingFallbackReason : undefined) : 'metadata unavailable';
					if (!res && discovery.status === 'ok' && entries.length) {
						let selected = offlineDashSelection ?? choice?.selected;
						// Offline DASH retains its own catalogue and quality numbering.
						if (!decision && !selected) selected = entries[options.q === 0 ? entries.length - 1 : options.q - 1];
						if (!offlineDashSelection)
							console.info(
								`Available Video Qualities:\n${formatGroupedVideoQualities(
									entries.map((entry) => ({
										height: entry.height,
										text: formatVideoCandidate(entry),
										family: entry.family,
										bandwidth: entry.bandwidth
									})),
									selected ? entries.indexOf(selected) : undefined,
									{ compact: !options.qall }
								)}`
							);
						if (!selected) {
							console.error(`Requested quality ${options.q} is not available`);
							return false;
						}
						debugSelection(`initial selection: quality ${entries.indexOf(selected) + 1} of ${entries.length}.`);
						const requestedName = data.data[0]?.lang?.name || langsData.languages.find((lang) => lang.cr_locale === requested[0]?.audio_locale)?.name;
						const runVideo = async (candidate: CatalogVideo, byQuality: boolean, replacement?: { discarded: CatalogVideo; reason: string }) => {
							const lang = langsData.languages.find((item) => item.cr_locale === candidate.source.locale);
							const pass: GlobalVideoPass = {
								kind: 'video',
								selected: candidate,
								references: discovery.references,
								ignoreTiming: !!options.noaudio || !!options.bypasssync,
								allowTimingExceptions: choice?.allowTimingExceptions,
								score: choice?.score,
								requestedName,
								onSelectionConfirmed: (confirmed) => {
									const row = entries.indexOf(candidate) + 1;
									if (replacement) {
										const { discarded, reason } = replacement;
										console.info(formatVideoQualityRow(entries.indexOf(discarded) + 1, formatVideoCandidate(discarded), 'Discarded'));
										console.info(formatVideoQualityRow(row, formatVideoCandidate(confirmed), 'Re-selected'));
										console.info(`[Notice: falling back to ${confirmed.source.languageCode} video — ${reason}]`);
									} else if (options.q === 0 && discovery.timingFallbackReason && discovery.entries.length) {
										console.info(formatVideoQualityRow(row, formatVideoCandidate(confirmed), 'Re-selected'));
										console.info(`[Notice: falling back to ${confirmed.source.languageCode} video — ${discovery.timingFallbackReason}]`);
									}
									if (pass.score) {
										const report = timingNotices(pass.score, byQuality && pass.score.matches < 2, videoSourceName);
										if (report.noPair) console.warn(report.noPair);
										console.info(report.notice);
										for (const warning of report.warnings) console.warn(warning);
									}
								}
							};
							const videoData = { ...data, data: [{ ...data.data[0], lang }] };
							let videoResult: Awaited<ReturnType<Crunchy['downloadMediaList']>>;
							try {
								videoResult = await this.downloadMediaList(videoData, { ...options, noaudio: true, skipsubs: true, chapters: false }, pass, undefined, routing);
							} catch (error) {
								console.error(`Video pass failed: ${String(error)}`);
							}
							return { videoResult, pass };
						};
						let video = await runVideo(selected, !!choice?.byQuality);
						debugSelection(
							`selection verification: ${video.videoResult && !video.videoResult.error ? 'completed' : 'failed'}; selectionLost=${!!video.pass.selectionLost}, noRetry=${!!video.pass.noRetry}, cleanupFailed=${!!video.pass.cleanupFailed}.`
						);
						if (
							(!video.videoResult || video.videoResult.error) &&
							video.pass.selectionLost &&
							!video.pass.cleanupFailed &&
							!video.pass.noRetry &&
							!routing.episode?.main &&
							!controller.signal.aborted
						) {
							const reason = video.pass.replacementReason;
							const numbered = options.q > 0;
							const replacement = choice && (!numbered || reason) ? chooseVideoReplacement(choice, discovery, preferred) : undefined;
							const fallback =
								replacement?.selected ??
								(!choice && !numbered ? entries.filter((entry) => preferred.includes(entry.source.guid) && entry.family === 'Current').slice(-1)[0] : undefined);
							const original = `Quality ${entries.indexOf(selected) + 1} (${selected.height > 0 ? selected.height + 'p' : 'unknown height'})`;
							if (fallback) {
								debugSelection(`re-selection: quality ${entries.indexOf(fallback) + 1} of ${entries.length}.`);
								video = await runVideo(fallback, !!replacement?.byQuality, { discarded: selected, reason: numbered && reason ? reason : 'stream changed' });
								if (numbered && !routing.episode?.main && (!video.videoResult || video.videoResult.error || video.pass.returnedHls)) {
									console.error(`${original} was lost (${reason}). Its same-height replacement could not be verified.`);
									return false;
								}
							} else if (numbered && reason) {
								console.error(`${original} was lost (${reason}). No eligible same-height replacement is available.`);
								return false;
							}
						}
						if (video.pass.returnedHls) {
							if (video.pass.cleanupFailed) return false;
							const preview = video.pass.returnedHls;
							if (data.data.length === 1 && preferred.includes(preview.guid)) {
								res = await this.downloadMediaList(data, options, undefined, undefined, routing, preview);
								if (!res || res.error || (!options.dryRun && !res.data.some((item) => item.type === 'Video' && fs.existsSync(item.path)))) return false;
							} else if (requireSharedTiming) {
								console.error(
									'HLS video timing cannot be verified against all selected audio languages. Select a single dub with --dubLang or use --bypasssync to allow timing differences.'
								);
								return false;
							} else if (routing.episode && !options.noaudio && preferred.includes(preview.guid) && (options.bypasssync || options.q === 0)) {
								// A requested version can supply both the winning video and its own audio.
								// Never carry the previous DASH timing decision into this HLS selection.
								const master = hlsQualities(preview.body, preview.stream.url, options.x);
								const variant = selectHlsQuality(master, 0, options.q > 0 ? preview.previousQuality : undefined);
								if (!variant) {
									console.error('The returned HLS master cannot supply the selected video quality.');
									return false;
								}
								routing.episode.requestedVideo = preview.guid;
								routing.episode.hlsVariants ??= new Map();
								routing.episode.hlsVariants.set(preview.guid, hlsVideoIdentity(variant));
								console.warn('HLS video timing is unknown; audio and video may be out of sync.');
								res = await this.downloadMediaList(data, options, undefined, undefined, routing, preview);
								if (!res || res.error) return false;
							} else if (!options.noaudio && !options.bypasssync && options.q === 0) {
								console.info(`[Notice: falling back to ${fallbackLanguage} video — HLS timing is unknown]`);
								res = await this.downloadMediaList(data, options, undefined, undefined, routing);
								if (!res || res.error) return false;
							} else {
								if (!options.noaudio && !options.bypasssync) {
									console.error('HLS video timing cannot be verified against the requested audio. Use --bypasssync to continue.');
									return false;
								}
								if (!options.noaudio) console.warn('HLS video timing is unknown; audio and video may be out of sync.');
								const version = unique.find((item) => item.guid === preview.guid);
								if (!version) return false;
								const lang = langsData.languages.find((item) => item.cr_locale === version.audio_locale);
								const videoData = { ...data, data: [{ ...data.data[0], mediaId: version.guid, versions: [version], lang }] };
								const seen = await this.downloadMediaList(
									videoData,
									{ ...options, noaudio: true, skipsubs: options.noaudio ? options.skipsubs : true, chapters: options.noaudio ? options.chapters : false },
									undefined,
									undefined,
									routing,
									preview
								);
								if (!seen || seen.error || (!options.dryRun && !seen.data.some((item) => item.type === 'Video' && fs.existsSync(item.path)))) return false;
								if (options.noaudio) res = seen;
								else {
									const audioOptions = { ...options, novids: true, q: 0 };
									const audio = await this.downloadMediaList(data, audioOptions, undefined, undefined, { ...routing, video: routing.audio });
									if (
										!audio ||
										audio.error ||
										(!options.dryRun && audio.data.filter((item) => item.type === 'Audio' && fs.existsSync(item.path)).length < data.data.length)
									)
										return false;
									muxOptions = { ...options, subdlfailed: audioOptions.subdlfailed };
									res = { ...seen, previewFont: audio.previewFont, data: [...seen.data, ...audio.data] };
								}
							}
						}
						if (!video.pass.returnedHls) {
							if (!video.videoResult || video.videoResult.error || (!options.dryRun && !video.videoResult.data.some((item) => item.type === 'Video'))) return false;
							selected = video.pass.selected;
							const forceWarning = !!options.bypasssync && !options.noaudio && !timingCompatible(selected, discovery.references).compatible;
							if (forceWarning) console.warn('Forced video timing differs or is unknown; audio and video may be out of sync.');
							const audioPass: GlobalVideoPass = {
								kind: 'audio',
								selected,
								references: discovery.references,
								allowTimingExceptions: video.pass.allowTimingExceptions,
								score: video.pass.score,
								ignoreTiming: !!options.noaudio || !!options.bypasssync,
								bypassSync: !!options.bypasssync,
								forceWarning,
								requestedName
							};
							let audio: Awaited<ReturnType<Crunchy['downloadMediaList']>>;
							const audioOptions = { ...options, novids: true };
							try {
								audio = await this.downloadMediaList(data, audioOptions, audioPass, undefined, routing);
							} catch (error) {
								console.error(`Audio pass failed: ${String(error)}`);
								return false;
							}
							if (!audio || audio.error || (!routing.episode && !options.dryRun && !options.noaudio && !audio.data.some((item) => item.type === 'Audio')))
								return false;
							muxOptions = { ...options, subdlfailed: audioOptions.subdlfailed };
							res = { ...video.videoResult, previewFont: audio.previewFont, data: [...video.videoResult.data, ...audio.data] };
						}
					}
				}
			}
			if (!res) {
				debugSelection(fallbackCause ? `falling back: ${fallbackCause}.` : 'using requested-version selection.');
				if (offlineController?.signal.aborted) return false;
				if (options.offlineLic) {
					console.error(`Experimental Crunchyroll pipeline unavailable: ${fallbackCause ?? 'no eligible offline video qualities'}.`);
					return false;
				}
				if (fallbackCause) console.info(`[Notice: falling back to ${fallbackLanguage} video — ${fallbackCause}]`);
				res = await this.downloadMediaList(data, options, undefined, fallbackCause, routing, hlsPreview);
			}
			if (offlineController?.signal.aborted || res === undefined || res.error) {
				debugSelection('selection did not complete.');
				return false;
			} else {
				debugSelection('selection completed.');
				if (options.dryRun) {
					if (res.previewFont && !options.novids && !options.mp4 && !options.skipmux && !options.skipSubMux) await this.getFonts(true, [res.previewFont]);
					return true;
				}
				if (routing.episode?.requested.size && !completeEpisodeMedia(routing.episode, res.data)) return false;
				if (!options.skipmux) {
					if (
						!(await this.muxStreams(
							res.data,
							{
								...muxOptions,
								allDubs,
								muxAudioLanguages: data.data.flatMap((item) => (item.lang ? [item.lang] : [])),
								lockedVideo: routing.episode?.main ? res.data.find((item) => item.type === 'Video' && !item.embeddedAudio) : undefined,
								output: res.fileName
							},
							routing.offline?.controller.signal
						))
					)
						return false;
				} else {
					console.info(`Skipping mux ${skipReason(options, 'skipmux')}`);
				}
				if (offlineController?.signal.aborted) return false;
				if (!isSeries) {
					await downloaded(
						{
							service: 'crunchy',
							type: 's'
						},
						data.seasonID,
						[data.e]
					);
				} else {
					await downloaded(
						{
							service: 'crunchy',
							type: 'srz'
						},
						data.showID,
						[data.e]
					);
				}
			}
			return true;
		} finally {
			state.initial?.release();
			state.initial = undefined;
			if (offlineCli) {
				process.removeListener('SIGINT', onOfflineSignal);
				process.removeListener('SIGTERM', onOfflineSignal);
			}
		}
	}

	public async getObjectById(e?: string, earlyReturn?: boolean, external_id?: boolean): Promise<ObjectInfo | Partial<CrunchyEpMeta>[] | undefined> {
		if (!this.signedCms) {
			console.error('Authentication required!');
			return [];
		}

		let convertedObjects;
		if (external_id) {
			const epFilter = parseSelect(e as string);
			const objectIds = [];
			for (const ob of epFilter.values) {
				const extIdReqOpts = [
					api.cms_bucket,
					this.signedCms.bucket,
					'/channels/crunchyroll/objects',
					'?',
					new URLSearchParams({
						force_locale: '',
						preferred_audio_language: 'ja-JP',
						locale: this.locale,
						external_id: ob,
						Policy: this.signedCms.policy,
						Signature: this.signedCms.signature,
						'Key-Pair-Id': this.signedCms.key_pair_id
					})
				].join('');

				const extIdReq = await this.req.getData(extIdReqOpts, {
					headers: {
						'User-Agent': this.deviceHeaders()['User-Agent']
					}
				});
				if (!extIdReq.ok || !extIdReq.res) {
					console.error('Objects Request FAILED!');
					if (extIdReq.error && extIdReq.error.res && extIdReq.error.res.body) {
						console.info('[INFO] Body:', extIdReq.error.res.body);
					}
					continue;
				}

				const oldObjectInfo = (await extIdReq.res.json()) as Record<any, any>;
				for (const object of oldObjectInfo.items) {
					objectIds.push(object.id);
				}
			}
			convertedObjects = objectIds.join(',');
		}

		const doEpsFilter = parseSelect(convertedObjects ?? (e as string));

		if (doEpsFilter.values.length < 1) {
			console.info('\nObjects not selected!\n');
			return [];
		}

		// node index.js --service crunchy -e G6497Z43Y,GRZXCMN1W,G62PEZ2E6,G25FVGDEK,GZ7UVPVX5
		console.info('Requested object ID: %s', doEpsFilter.values.join(', '));

		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		// reqs
		let objectInfo: ObjectInfo = { total: 0, data: [], meta: {} };

		// Music Videos handling
		if (doEpsFilter.values.filter((e) => e.startsWith('MV')).length > 0) {
			const toFetch = doEpsFilter.values.filter((e) => e.startsWith('MV'));
			const AuthHeaders = {
				headers: {
					Authorization: `Bearer ${this.token.access_token}`,
					...this.deviceHeaders()
				}
			};

			const mvInfoReq = await this.req.getData(
				`${api.content_music}/music_videos/${toFetch.join(',')}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
				AuthHeaders
			);
			if (!mvInfoReq.ok || !mvInfoReq.res) {
				console.error('Music Video Request FAILED!');
				return [];
			}

			const mvInfo = (await mvInfoReq.res.json()) as { data: CrunchyMVObject[]; total: number };
			if (mvInfo.data.length === 0) return [];

			objectInfo = {
				total: objectInfo.total + mvInfo.total,
				data: [...objectInfo.data, ...mvInfo.data],
				meta: {}
			};

			doEpsFilter.values = doEpsFilter.values.filter((e) => !e.startsWith('MV'));
		}

		// Media ID handling
		if (doEpsFilter.values.length > 0) {
			const ids = doEpsFilter.values.map(encodeURIComponent).join(',');
			const query = new URLSearchParams({ force_locale: '', preferred_audio_language: 'ja-JP', locale: this.locale });
			const bearer = await this.req.getData(`${api.content_cms}/objects/${ids}?${query}`, {
				...AuthHeaders,
				redirect: 'manual',
				quietErrors: true,
				skipErrorBody: true
			});
			const status = bearer.res?.status ?? bearer.error?.res?.status;
			if (status === 401 || status === 403 || status === 429) {
				console.error(`Objects Request FAILED! HTTP ${status}`);
				return [];
			}

			const body: { data?: AndroidObject[]; total?: number } | undefined = bearer.ok ? await bearer.res?.json().catch(() => undefined) : undefined;
			const requested = new Set(doEpsFilter.values);
			const rows = body?.data;
			const complete =
				Array.isArray(rows) &&
				rows.length === requested.size &&
				rows.every((row) => {
					if (!row || typeof row.type !== 'string' || !requested.has(row.id)) return false;
					const link = row.streams_link || row.__links__?.streams?.href;
					if (row.type === 'episode') return !!row.episode_metadata && typeof link === 'string' && !!link;
					if (row.type === 'movie') return !!(row.movie_metadata || row.movie_listing_metadata) && typeof link === 'string' && !!link;
					return true;
				}) &&
				new Set(rows.map((row) => row.id)).size === requested.size;

			if (complete) {
				objectInfo.total += body?.total ?? rows.length;
				objectInfo.data.push(...rows);
			} else {
				// Retry the whole batch so the existing catalog controls ordering and missing IDs.
				if (this.debug) console.debug('Using signed objects fallback for an incomplete or unavailable bearer response.');
				query.set('Policy', this.signedCms.policy);
				query.set('Signature', this.signedCms.signature);
				query.set('Key-Pair-Id', this.signedCms.key_pair_id);
				const signed = await this.req.getData(`${api.cms_bucket}${this.signedCms.bucket}/objects/${ids}?${query}`, AuthHeaders);
				if (!signed.ok || !signed.res) {
					console.error('Objects Request FAILED!');
					if (signed.error?.res?.body) {
						const error = await signed.error.res.json();
						console.info('Body:', JSON.stringify(error, null, '\t'));
						error.error = true;
						return error;
					}
					return [];
				}
				const legacy = (await signed.res.json()) as CrunchyAndroidObject;
				objectInfo.total += legacy.total;
				objectInfo.data.push(...legacy.items);
			}
		}

		if (earlyReturn) {
			return objectInfo;
		}

		const selectedMedia: Partial<CrunchyEpMeta>[] = [];
		// Non MV handling
		for (const item of objectInfo.data.filter((i) => i.type !== 'musicVideo') as AndroidObject[]) {
			if (item.type != 'episode' && item.type != 'movie') {
				await this.logObject(item, 2, true, false);
				continue;
			}
			const epMeta: Partial<CrunchyEpMeta> = {};

			epMeta.data = [];
			if (item.episode_metadata) {
				item.s_num = 'S:' + item.episode_metadata.season_id;
				epMeta.data = [
					{
						mediaId: 'E:' + item.id,
						versions: item.episode_metadata.versions,
						isSubbed: item.episode_metadata.is_subbed,
						isDubbed: item.episode_metadata.is_dubbed,
						durationMs: item.episode_metadata.duration_ms ?? 0,
						durationMediaId: item.id
					}
				];
				epMeta.seriesTitle = item.episode_metadata.series_title;
				epMeta.seasonTitle = item.episode_metadata.season_title;
				epMeta.episodeNumber = item.episode_metadata.episode;
				epMeta.episodeTitle = item.title;
				epMeta.season = item.episode_metadata.season_number;
			} else if (item.movie_listing_metadata) {
				item.f_num = 'F:' + item.id;
				epMeta.data = [
					{
						mediaId: 'M:' + item.id,
						isSubbed: item.movie_listing_metadata.is_subbed,
						isDubbed: item.movie_listing_metadata.is_dubbed,
						durationMs: item.movie_listing_metadata.duration_ms ?? 0
					}
				];
				epMeta.seriesTitle = item.title;
				epMeta.seasonTitle = item.title;
				epMeta.episodeNumber = 'Movie';
				epMeta.episodeTitle = item.title;
			} else if (item.movie_metadata) {
				item.f_num = 'F:' + item.id;
				epMeta.data = [
					{
						mediaId: 'M:' + item.id,
						isSubbed: item.movie_metadata.is_subbed,
						isDubbed: item.movie_metadata.is_dubbed,
						durationMs: item.movie_metadata.duration_ms ?? 0
					}
				];
				epMeta.season = 0;
				epMeta.seriesTitle = item.title;
				epMeta.seasonTitle = item.title;
				epMeta.episodeNumber = 'Movie';
				epMeta.episodeTitle = item.title;
			}
			const streamLink = item.streams_link || item.__links__?.streams?.href;
			if (epMeta.data[0] && streamLink) {
				epMeta.data[0].playback = streamLink;
				if (!item.playback) item.playback = streamLink;
				selectedMedia.push(epMeta);
				item.isSelected = true;
			}
			await this.logObject(item, 2);
		}

		// MV handling
		for (const item of objectInfo.data.filter((i) => i.type === 'musicVideo') as CrunchyMVObject[]) {
			const epMeta: Partial<CrunchyEpMeta> = {};

			epMeta.data = [
				{
					mediaId: 'V:' + item.id,
					isSubbed: false,
					isDubbed: false,
					durationMs: item.durationMs ?? 0
				}
			];
			epMeta.season = 0;
			epMeta.seriesTitle = item.title;
			epMeta.seasonTitle = item.title;
			epMeta.episodeNumber = 'MV';
			epMeta.episodeTitle = item.title;

			if (item.streams_link) {
				epMeta.data[0].playback = item.streams_link;
				if (!item.playback) {
					item.playback = item.streams_link;
				}
				selectedMedia.push(epMeta);
				item.isSelected = true;
			}

			await this.logObject(item, 2);
		}
		console.info('');
		return selectedMedia;
	}

	private convertDownloadToPlayback(audioUrl: string, videoUrl: string): string {
		try {
			const url = new URL(audioUrl);
			const urla = new URL(videoUrl);
			url.pathname = url.pathname.replace('/manifest/download/', '/manifest/');
			url.searchParams.delete('downloadGuid');
			url.searchParams.set('playbackGuid', urla.searchParams.get('playbackGuid') as string);

			return url.toString();
		} catch {
			return audioUrl;
		}
	}

	public downloadMediaList(...args: Parameters<Crunchy['runMediaList']>) {
		return reqModule.requestPreview.run(!!args[1].dryRun, () => this.runMediaList(...args));
	}

	private async runMediaList(
		medias: CrunchyEpMeta,
		options: CrunchyDownloadOptions,
		globalPass?: GlobalVideoPass,
		selectionFallbackReason?: string,
		resolvedRouting?: PlaybackRouting,
		returnedHlsPreview?: ReturnedHlsPreview
	): Promise<
		| {
				data: EpisodeMedia[];
				fileName: string;
				error: boolean;
				previewFont?: Font;
		  }
		| undefined
	> {
		const state: PlaybackRecoveryState = options.recoveryState ?? {
			budget: options.queueRecovery ?? this.commandRecovery ?? { used: false },
			permitClear: !!options.tsd,
			preflightChecked: false,
			resetPerformed: false,
			noticeShown: false,
			ordinal: 0
		};
		const recoveryBudget = state.budget;
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}
		if (options.offlineLic && !resolvedRouting?.offline) {
			console.error('The experimental Crunchyroll pipeline requires an offline episode catalogue.');
			return;
		}
		const routing = resolvedRouting ?? (await this.resolvePlaybackRouting(options));
		if (!routing) return;
		const offlineSignal = routing.offline?.controller.signal;

		if (!options.dryRun && !this.cfg.bin.ffmpeg) this.cfg.bin = await yamlCfg.loadBinCfg();

		let fileName;
		const variables: Variable[] = globalPass
			? [
					{ name: 'height', type: 'number', replaceWith: globalPass.selected.height },
					{ name: 'width', type: 'number', replaceWith: globalPass.selected.width }
				]
			: [];

		const output = routing.output ?? { id: medias.data[0]?.mediaId.split(':').pop() || medias.e, ccTag: filenameCaptionTag(options), dubs: medias.data };
		const names = () =>
			(output.names ??= episodeFileName(options.fileName, variables, options.numbers, options.override, {
				id: output.id,
				dryRun: options.dryRun,
				ccTag: output.ccTag
			}));
		const trackName = (language: langsData.LanguageItem, name = language.name) => {
			const duplicate = output.dubs.filter((item) => item.lang?.name === name).length > 1;
			return names().track(name, duplicate ? language.cr_locale || language.locale : undefined);
		};

		const files: EpisodeMedia[] = [];
		const episode = routing.episode;
		let subtitleUserAgent: string | undefined;

		if (medias.data.every((a) => !a.playback)) {
			console.warn('Video not available!');
			return undefined;
		}

		let dlFailed = false;
		let queueCleanupFailed = false;
		let dlVideoOnce = false; // Variable to save if best selected video quality was downloaded
		const chapterDurations = new Map<string, number>();
		const previewedSubtitles: { locale: langsData.LanguageItem; isCC: boolean; isSigns: boolean }[] = [];
		let previewConvertedSubtitle = false;
		const wantsSubtitle = (locale: string) => options.dlsubs.includes('all') || (!options.dlsubs.includes('none') && options.dlsubs.includes(locale));
		const verifyOwner = async (owner: PlaybackAuth, role: PlaybackRole): Promise<boolean> => {
			const valid = (await this.verifyPlaybackOwner(owner, role, 3, offlineSignal)) && confirmEpisodeOwner(episode, owner, role);
			if (!valid && globalPass) globalPass.noRetry = true;
			return valid;
		};

		// Acquire the winner first. Defer only its sidecars until their original dub position.
		const winner =
			!globalPass && !options.novids && episode?.requestedVideo
				? medias.data.find((item) => this.resolveSelectedVersion(item, options)?.guid === episode.requestedVideo)
				: undefined;
		const mediaOrder = winner && winner !== medias.data[0] ? [winner, ...medias.data.filter((item) => item !== winner)] : medias.data;
		type Sidecars = {
			mMeta: CrunchyEpMeta['data'][number];
			compiledChapters: string[];
			chapterLanguage?: string;
			meta: PlaybackData['meta'];
			subtitleOwner: PlaybackAuth;
		};
		let deferred: Sidecars | undefined;
		for (const [mediaIndex, mMeta] of mediaOrder.entries()) {
			const firstOutput = files.length;
			if (queueCleanupFailed || offlineSignal?.aborted) return undefined;
			if (globalPass && (globalPass.cleanupFailed || globalPass.noRetry)) return undefined;

			// Make sure we have a media id without a : in it
			const currentMediaId = mMeta.mediaId.includes(':') ? mMeta.mediaId.split(':')[1] : mMeta.mediaId;

			const videoAuth = globalPass?.kind === 'audio' && routing.audio.slot !== 'legacy' ? routing.audio : routing.video;
			const audioAuth = routing.audio;
			const videoDashRoute = dashPlaybackRoute(videoAuth);
			const audioDashRoute = dashPlaybackRoute(audioAuth);
			const firstRole = globalPass?.kind === 'audio' || (options.novids && !options.noaudio) ? 'Audio' : options.novids ? 'Subtitle metadata' : 'Video';
			if (!(await verifyOwner(videoAuth, firstRole))) return undefined;
			if (!options.noaudio && globalPass?.kind !== 'video' && audioAuth !== videoAuth) {
				if (audioAuth.slot === videoAuth.slot) {
					audioAuth.session = videoAuth.session;
					audioAuth.verifiedAccountId = videoAuth.verifiedAccountId;
				} else if (!(await verifyOwner(audioAuth, 'Audio'))) return undefined;
			}
			if (!(await this.refreshToken(true, true))) return undefined;
			let currentVersion: EpisodeVersion | undefined;
			let isPrimary = mMeta.isSubbed;
			const AuthHeaders = this.playbackHeaders(videoAuth);
			const playbackBinding = accountBinding(playbackAccountId(videoAuth));
			const observePlayback = (response: Response) => observePlaybackWait(this.rateLimitDirectory(), playbackBinding, response);

			//Get Media GUID
			if (mMeta.versions) {
				if (globalPass?.kind === 'video') {
					currentVersion = mMeta.versions.find((version) => version.guid === globalPass.selected.source.guid);
				} else {
					currentVersion = this.resolveSelectedVersion(mMeta, options);
				}
				if (!currentVersion?.media_guid) {
					console.error('Selected language not found in versions.');
					continue;
				}
				isPrimary = currentVersion.original;
			}

			const sourceGuid = currentVersion?.guid ?? currentMediaId;
			const explicitDub = options.dubLangExplicit && !options.allDubs && options.dubLang.length === 1 ? options.dubLang[0] : undefined;
			const versionLanguage =
				(currentVersion ? langsData.languages.find((lang) => lang.cr_locale === currentVersion.audio_locale) : undefined) ??
				mMeta.lang ??
				(explicitDub ? langsData.languages.find((lang) => lang.code === explicitDub) : undefined);
			const cached = returnedHlsPreview?.guid === sourceGuid ? returnedHlsPreview : episode?.previews?.get(sourceGuid);
			const preview = options.dryRun && !globalPass && cached?.owner === videoAuth ? cached : undefined;
			const compiledChapters: string[] = [];
			if (options.chapters) {
				//Make Chapter Request
				const chapterRequest = await this.req.getData(`https://static.crunchyroll.com/skip-events/production/${currentMediaId}.json`, {
					headers: this.publicUserAgentHeaders(videoAuth.session),
					signal: offlineSignal,
					traceHttp: true
				});
				if (offlineSignal?.aborted) return undefined;
				if (!chapterRequest.ok || !chapterRequest.res) {
					//Old Chapter Request Fallback
					console.warn('Chapter request failed, attempting old API');
					const oldChapterRequest = await this.req.getData(`https://static.crunchyroll.com/datalab-intro-v2/${currentMediaId}.json`, {
						headers: this.publicUserAgentHeaders(videoAuth.session),
						signal: offlineSignal,
						traceHttp: true
					});
					if (offlineSignal?.aborted) return undefined;
					if (!oldChapterRequest.ok || !oldChapterRequest.res) {
						console.warn('Old Chapter API request failed');
					} else {
						console.info('Old Chapter request successful');
						const chapterData = (await oldChapterRequest.res.json()) as CrunchyOldChapter;

						//Generate Timestamps
						const startTime = new Date(0),
							endTime = new Date(0);
						startTime.setSeconds(chapterData.startTime);
						endTime.setSeconds(chapterData.endTime);
						const startTimeMS = String(chapterData.startTime).split('.')[1],
							endTimeMS = String(chapterData.endTime).split('.')[1];
						const startMS = startTimeMS ? startTimeMS : '00',
							endMS = endTimeMS ? endTimeMS : '00';
						const startFormatted = startTime.toISOString().substring(11, 19) + '.' + startMS;
						const endFormatted = endTime.toISOString().substring(11, 19) + '.' + endMS;

						//Push Generated Chapters
						if (chapterData.startTime > 1) {
							compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=00:00:00.00`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Prologue`);
						}
						compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=${startFormatted}`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Intro`);
						compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=${endFormatted}`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Episode`);
					}
				} else {
					//Chapter request succeeded, now let's parse them
					console.info('Chapter request successful');
					const chapterData = (await chapterRequest.res.json()) as CrunchyChapters;
					const chapters: CrunchyChapter[] = [];

					//Make a format more usable for the crunchy chapters
					for (const chapter in chapterData) {
						if (chapterData[chapter] && typeof chapterData[chapter] == 'object') {
							chapters.push(chapterData[chapter]);
						}
					}

					if (chapters.length > 0) {
						chapters.sort((a, b) => a.start - b.start);
						//Check if chapters has an intro
						//if (!(chapters.find(c => c.type === 'intro') || chapters.find(c => c.type === 'recap'))) {
						if (!chapters.find((c) => c.type === 'intro')) {
							compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=00:00:00.00`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Episode`);
						}

						const usableChapters = chapters.filter((chapter) => Number.isFinite(chapter.start) && Number.isFinite(chapter.end) && typeof chapter.type === 'string');
						if (usableChapters.length && !chapterDurations.has(currentMediaId)) {
							let durationMs = mMeta.durationMediaId === currentMediaId ? mMeta.durationMs : 0;
							if (!Number.isFinite(durationMs) || durationMs <= 0) {
								const epiMeta = await this.req.getData(
									`${api.content_cms}/objects/${currentMediaId}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
									{ ...AuthHeaders, signal: offlineSignal, traceHttp: true }
								);
								if (offlineSignal?.aborted) return undefined;
								if (epiMeta.ok && epiMeta.res) {
									const body: { data?: AndroidObject[] } | undefined = await epiMeta.res.json().catch(() => undefined);
									const record = Array.isArray(body?.data) ? body.data.find((item) => item?.id === currentMediaId) : undefined;
									durationMs = record?.episode_metadata?.duration_ms ?? 0;
								}
							} else if (this.debug) {
								console.debug(`Chapter duration for ${currentMediaId}: using catalog metadata.`);
							}
							chapterDurations.set(currentMediaId, Number.isFinite(durationMs) && durationMs > 0 ? Math.floor(durationMs / 1000 - 3) : 7200);
						}

						const epDuration = chapterDurations.get(currentMediaId) ?? 7200;
						const maxStart = Math.max(...chapters.map((chapter) => chapter.start).filter(Number.isFinite));
						for (const chapter of usableChapters) {
							//Generate timestamps
							const startTime = new Date(0),
								endTime = new Date(0);
							startTime.setSeconds(chapter.start);
							endTime.setSeconds(chapter.end);
							const startFormatted = startTime.toISOString().substring(11, 19) + '.00';
							const endFormatted = endTime.toISOString().substring(11, 19) + '.00';

							//Push generated chapters
							if (chapter.type == 'intro') {
								if (chapter.start > 0) {
									compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=00:00:00.00`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Episode`);
								}
								compiledChapters.push(
									`CHAPTER${compiledChapters.length / 2 + 1}=${startFormatted}`,
									`CHAPTER${compiledChapters.length / 2 + 1}NAME=${chapter.type.charAt(0).toUpperCase() + chapter.type.slice(1)}`
								);
								if (chapter.end < epDuration && chapter.end != maxStart) {
									compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=${endFormatted}`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Episode`);
								}
							} else {
								if (chapter.type !== 'recap') {
									compiledChapters.push(
										`CHAPTER${compiledChapters.length / 2 + 1}=${startFormatted}`,
										`CHAPTER${compiledChapters.length / 2 + 1}NAME=${chapter.type.charAt(0).toUpperCase() + chapter.type.slice(1)}`
									);
									if (chapter.end < epDuration && chapter.end != maxStart) {
										compiledChapters.push(`CHAPTER${compiledChapters.length / 2 + 1}=${endFormatted}`, `CHAPTER${compiledChapters.length / 2 + 1}NAME=Episode`);
									}
								}
							}
						}
					}
				}
			}

			const pbData = { total: 0, vpb: {}, apb: {}, meta: {} } as PlaybackData;

			let videoStream: CrunchyPlayStream | null = null;
			let audioStream: CrunchyPlayStream | null = null;
			let isDLVideoBypass = videoAuth.slot === 'legacy' && (options.vstream === 'android' || options.vstream === 'androidtab');
			let isDLAudioBypass = audioAuth.slot === 'legacy' && (options.astream === 'android' || options.astream === 'androidtab');
			let isDLBypassCapable: boolean = true;
			let offlineLease: OfflineLease | undefined;
			let previewVideoToken: string | undefined;
			let previewAudioToken: string | undefined;
			let previewDownloadToken: string | undefined;
			let terminalPlayback429 = false;
			const attemptedCloses = new Map<string, boolean>();
			const initial = state.initial;
			const acquisitionController = initial?.controller ?? routing.offline?.controller ?? new AbortController();
			let replay = 0;
			let acquisitionIndicator: WorkingIndicator | undefined;
			let acquisitionScheduler: DiscoveryScheduler | undefined;
			const releaseKey = (token: string, auth: PlaybackAuth) =>
				JSON.stringify([auth.origin, auth.slot, auth.session.device_id, currentVersion?.guid ?? currentMediaId, token]);
			const closeGlobalToken = async (token: string, auth = videoAuth): Promise<boolean> => {
				const key = releaseKey(token, auth);
				if (attemptedCloses.has(key)) return attemptedCloses.get(key)!;
				attemptedCloses.set(key, false);
				if (!(await this.refreshPlaybackOwner(auth))) return false;
				if (recoveryBudget) await acquisitionScheduler!.dispatch(true);
				const url = this.playbackTokenURL(auth, currentVersion?.guid ?? currentMediaId, token);
				const result = await boundedRequest((signal) => this.req.getData(url, { ...this.playbackHeaders(auth), signal, method: 'DELETE', debugMethodAndHeaders: true }));
				const closed = result.ok && (result.res?.status === 200 || result.res?.status === 204);
				attemptedCloses.set(key, closed);
				return closed;
			};

			const releaseGlobalSessions = async (): Promise<boolean> => {
				let allClosed = true;
				if (offlineLease) {
					if (!(await this.closeOwnedOfflineLease(offlineLease, previewVideoToken))) {
						console.warn('Failed to close offline session');
						if (globalPass) globalPass.cleanupFailed = true;
						allClosed = false;
					}
				}
				const leases = [
					[offlineLease ? undefined : previewVideoToken, videoAuth],
					[previewAudioToken, audioAuth],
					[previewDownloadToken, videoAuth]
				] as const;
				for (const [token, auth] of leases) {
					if (!token) continue;
					try {
						if (await closeGlobalToken(token, auth)) continue;
					} catch {
						/* The attempted close is terminal. */
					}
					console.warn('Failed to close playback session');
					if (globalPass) globalPass.cleanupFailed = true;
					allClosed = false;
				}
				return allClosed;
			};

			// prettier-ignore
			try {
			if (isDLVideoBypass || isDLAudioBypass) {
				const me = await this.req.getData(api.me, AuthHeaders);
				if (me.ok && me.res) {
					const data_me = await me.res.json();
					const benefits = await this.req.getData(api.subscription_benefits(data_me.external_id), AuthHeaders);
					if (benefits.ok && benefits.res) {
						const data_benefits = (await benefits.res.json()) as { items: { benefit: string }[] };
						const limit = concurrentStreamLimit(data_benefits);
						if (!me.error && !benefits.error && typeof data_me?.external_id === 'string' && data_me.external_id.trim() && limit !== undefined) {
							state.capacityCache = { binding: String((AuthHeaders.headers as Record<string, string>)?.Authorization ?? ''), limit };
						}
						if (data_benefits?.items && !data_benefits.items.find((i) => i.benefit === 'offline_viewing')) {
							isDLBypassCapable = false;
						}
					} else {
						isDLBypassCapable = false;
					}
				} else {
					isDLBypassCapable = false;
				}
			}

			if (isDLVideoBypass && !isDLBypassCapable) {
				isDLVideoBypass = false;
				options.vstream = 'androidtv';
				console.warn(
					'VBR video downloads are not available on your current Crunchyroll plan. Please upgrade to the "Mega Fan" plan to enable this feature. Falling back to CBR video stream.'
				);
			}

			if (isDLAudioBypass && !isDLBypassCapable) {
				isDLAudioBypass = false;
				options.astream = 'androidtv';
				console.warn(
					'192 kb/s audio downloads are not available on your current Crunchyroll plan. Please upgrade to the "Mega Fan" plan to enable this feature. Falling back to 128 kb/s CBR stream.'
				);
			}

			// Disable CBR bypass for Music Videos since it does not work
			if (!routing.offline && (currentVersion ? currentVersion.guid : currentMediaId).startsWith('MV')) {
				isDLVideoBypass = false;
				isDLAudioBypass = false;
				options.vstream = 'androidtv';
				options.astream = 'androidtv';
			}

			acquisitionIndicator = initial?.indicator ?? new WorkingIndicator(process.env.isGUI !== 'true' && !this.debug && !this.req.argv?.debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb');
			acquisitionScheduler = initial?.scheduler ?? new DiscoveryScheduler(7, undefined, acquisitionController.signal, (retry, ms, kind) => acquisitionIndicator!.waiting(retry, ms, kind, state.owned ? state.ordinal : replay + 1, state.owned || state.resetPerformed ? 2 : 3), 0);
			if (state.permitClear && !state.preflightChecked) {
				acquisitionIndicator.start();
				state.preflightChecked = true;
				const onPreflightSignal = () => acquisitionController.abort();
				const preflightCli = process.env.isGUI !== 'true';
				if (!initial && preflightCli) { process.on('SIGINT', onPreflightSignal); process.on('SIGTERM', onPreflightSignal); }
				let ready: boolean;
				try { ready = await this.resolvePlaybackCapacity(AuthHeaders, acquisitionScheduler, acquisitionController.signal, state, acquisitionIndicator); }
				finally { if (!initial && preflightCli) { process.removeListener('SIGINT', onPreflightSignal); process.removeListener('SIGTERM', onPreflightSignal); } }
				if (!ready) { if (initial) { initial.release(); state.initial = undefined; } else acquisitionIndicator.stop(); return undefined; }
			}
			const fetchPlayback = async (url: string, track: 'video' | 'audio' = 'video'): Promise<{ ok: boolean; status?: number; authRejected?: boolean; transportError?: boolean; res?: { json: () => Promise<any> } }> => {
				const auth = track === 'audio' ? audioAuth : videoAuth;
				const headers = { ...this.playbackHeaders(auth), traceHttp: true, debugMethodAndHeaders: true };
				if (!globalPass && !recoveryBudget) {
					const response = await this.req.getData(url, { ...headers, onResponse: observePlayback });
					return { ...response, status: response.res?.status ?? response.error?.res?.status, authRejected: !response.ok && await playbackCredentialsRejected(response.res) };
				}
				try {
					if (recoveryBudget) await acquisitionScheduler!.dispatch();
					return await boundedRequest(async (signal) => {
						const response = await this.req.getData(url, { ...headers, signal, onResponse: observePlayback, ...(recoveryBudget ? { quietErrors: true, deferErrorBody: true } : {}) });
						if (!response.ok || !response.res) {
							if (recoveryBudget && !response.error && response.res?.status === 429 && isPlaybackRefusal(429, await readLimitedManifest(response.res))) throw new PlaybackRefusal(response.res.headers, track);
							return {
								ok: false, status: response.res?.status ?? response.error?.res?.status, transportError: !!response.error,
								authRejected: await playbackCredentialsRejected(response.res)
							};
						}
						const body = await response.res.json();
						return { ok: true, res: { json: async () => body }, token: (body as CrunchyPlayStream)?.token };
					}, async (late) => {
						if ('token' in late && late.token && !(await closeGlobalToken(late.token, auth))) console.warn('Failed to close a late playback session');
					}, recoveryBudget ? acquisitionController.signal : undefined, recoveryBudget ? acquisitionScheduler!.remaining() : undefined);
				} catch (error) {
					if (error instanceof PlaybackRefusal) throw error;
					if (globalPass) globalPass.cleanupFailed = true;
					dlFailed = true;
					console.warn('Playback request ended before its session could be verified');
					if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Playback request failed: ${String(error)}`);
					return { ok: false };
				}
			};
			const onAcquisitionSignal = () => acquisitionController.abort();
			const acquisitionCli = process.env.isGUI !== 'true';
			if (!initial && acquisitionCli && !routing.offline) { process.on('SIGINT', onAcquisitionSignal); process.on('SIGTERM', onAcquisitionSignal); }
			try {
			for (;;) {
			try {
			const videoPlaybackReq: Awaited<ReturnType<typeof fetchPlayback>> = preview ? { ok: true, res: { json: async () => preview.stream } } : routing.offline
				? await (async () => {
					try {
						const resolution = globalPass?.kind === 'audio'
							? globalPass.references.find((reference) => reference.source.guid === currentVersion?.guid)?.offlineResolution
							: globalPass?.selected.offlineResolution ?? (returnedHlsPreview?.guid === (currentVersion?.guid ?? currentMediaId) ? returnedHlsPreview.offlineResolution : undefined);
						if (resolution === undefined) throw new OfflineAcquisitionError(undefined, false, 'Selected offline resolution unavailable');
						offlineLease = await routing.offline!.acquire(currentVersion?.guid ?? currentMediaId, resolution, acquisitionController.signal);
						return { ok: true, res: { json: async () => offlineLease!.stream } };
					} catch (error) {
						if (globalPass) globalPass.noRetry = true;
						dlFailed = true;
						if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Selected offline session request: ${String(error)}`);
						if (acquisitionController.signal.aborted) console.warn('Offline download session request cancelled.');
						else if (!(error instanceof OfflineAcquisitionError)) console.warn('Offline download session request did not complete.');
						else if (!error.authRejected) console.warn(error.message);
						return error instanceof OfflineAcquisitionError ? { ok: false, status: error.status, authRejected: error.authRejected } : { ok: false };
					}
				})()
				: await fetchPlayback(this.playbackURL(videoAuth, currentVersion?.guid ?? currentMediaId));
			if (!videoPlaybackReq.ok || !videoPlaybackReq.res) {
				if (videoPlaybackReq.authRejected) {
					const role = options.novids ? (options.noaudio ? 'Subtitle metadata' : 'Audio') : 'Video';
					const action = routing.offline ? 'offline download' : 'playback';
					playbackAuthError(role, videoAuth.endpoint, 'playback-rejected', action);
					if (role === 'Video' && !options.noaudio && videoAuth === audioAuth) playbackAuthError('Audio', audioAuth.endpoint, 'playback-rejected', action);
					if (globalPass) globalPass.noRetry = true;
					return undefined;
				}
				if (!routing.offline) console.warn(firstRole === 'Subtitle metadata' ? 'Request Subtitle Metadata FAILED!' : `Request ${firstRole} Stream URLs FAILED!`);
				const status = videoPlaybackReq.status;
				if (status === 429) { terminalPlayback429 = true; if (!state.noticeShown) { this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used); state.noticeShown = true; } return undefined; }
				if (globalPass || recoveryBudget) { if (globalPass) globalPass.noRetry = true; return undefined; }
			} else {
				videoStream = (await videoPlaybackReq.res.json()) as CrunchyPlayStream;
				if (routing.offline) videoStream.hardSubs ??= {};
				previewVideoToken = videoStream.token;
				if ((globalPass || recoveryBudget) && ((!videoStream.token && !preview) || !videoStream.url)) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
				if (videoStream.token && videoStream.url) console.info(`${firstRole} ${routing.offline ? 'offline download' : 'streaming playback'} session ready.`);
				const derivedPlaystreams = {} as CrunchyStreams;
				for (const hardsub in videoStream.hardSubs) {
					const stream = videoStream.hardSubs[hardsub];
					derivedPlaystreams[hardsub] = {
						url: stream.url,
						hardsub_locale: stream.hlang
					};
				}
				if (isDLVideoBypass && !preview && (!globalPass || globalPass.kind === 'video' || options.cstream || options.vstream === options.astream)) {
					const videoDLReq = await fetchPlayback(
						`https://cr-play-service.prd.crunchyrollsvc.com/v3/${currentVersion ? currentVersion.guid : currentMediaId}/${CrunchyVideoPlayStreams[options.vstream]}/download`
					);
					if (videoDLReq.ok && videoDLReq.res) {
						const data = (await videoDLReq.res.json()) as CrunchyPlayStream;
						previewDownloadToken = data.token;
						if (globalPass || recoveryBudget) {
							if (!previewDownloadToken) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
							if (previewDownloadToken !== videoStream.token) {
								if (!(await closeGlobalToken(previewDownloadToken))) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
								previewDownloadToken = undefined;
							}
							if (!data.url || !/^https?:\/\//i.test(data.url)) return undefined;
						}
						derivedPlaystreams[''] = {
							url: this.convertDownloadToPlayback(data.url, videoStream.url),
							hardsub_locale: ''
						};
					} else {
						if (videoDLReq.authRejected) reportPlaybackAuthError(`Video endpoint "${videoAuth.endpoint}" rejected its saved session.`);
						if (videoDLReq.status === 429) { terminalPlayback429 = true; if (!state.noticeShown) { this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used); state.noticeShown = true; } return undefined; }
						if ((globalPass || recoveryBudget) && (!('status' in videoDLReq) || (videoDLReq.status !== 403 && videoDLReq.status !== 404) || videoDLReq.transportError)) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
						derivedPlaystreams[''] = {
							url: videoStream.url,
							hardsub_locale: ''
						};
					}
				} else {
					derivedPlaystreams[''] = {
						url: videoStream.url,
						hardsub_locale: ''
					};
				}
				const selectedLocale = routing.offline ? (currentVersion?.audio_locale || mMeta.lang?.cr_locale) as CrunchyPlayStream['audioLocale'] | undefined : undefined;
				pbData.meta = this.playbackMetadata(videoStream, selectedLocale);
				pbData.vpb[`adaptive_${videoAuth.endpoint}_${videoStream.url.includes('m3u8') ? 'hls' : 'dash'}_drm`] = {
					...derivedPlaystreams
				};
			}

			if (globalPass?.kind !== 'video' && !options.noaudio && audioAuth !== videoAuth && videoStream) {
				const audioPlaybackReq = await fetchPlayback(
					isDLAudioBypass
						? `${domain.cr_playback}/v3/${currentVersion?.guid ?? currentMediaId}/${CrunchyAudioPlayStreams[audioAuth.endpoint]}/download`
						: this.playbackURL(audioAuth, currentVersion?.guid ?? currentMediaId, true),
					'audio'
				);
				if (!audioPlaybackReq.ok || !audioPlaybackReq.res) {
					if (audioPlaybackReq.authRejected) {
						playbackAuthError('Audio', audioAuth.endpoint, 'playback-rejected');
						if (globalPass) globalPass.noRetry = true;
						return undefined;
					}
					console.warn('Request Audio Stream URLs FAILED!');
					const status = audioPlaybackReq.status;
					if (status === 429) { terminalPlayback429 = true; if (!state.noticeShown) { this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used); state.noticeShown = true; } return undefined; }
					if (globalPass || recoveryBudget) {
						if (isDLAudioBypass && !audioPlaybackReq.transportError && 'status' in audioPlaybackReq && (audioPlaybackReq.status === 403 || audioPlaybackReq.status === 404)) pbData.apb = pbData.vpb;
						else { if (globalPass) globalPass.noRetry = true; return undefined; }
					}
				} else {
					audioStream = (await audioPlaybackReq.res.json()) as CrunchyPlayStream;
					previewAudioToken = audioStream.token;
					if ((globalPass || recoveryBudget) && (!audioStream.token || !audioStream.url)) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
					if (audioStream.token && audioStream.url) console.info('Audio streaming playback session ready.');
					const derivedPlaystreams = {} as CrunchyStreams;
					for (const hardsub in audioStream.hardSubs) {
						const stream = audioStream.hardSubs[hardsub];
						derivedPlaystreams[hardsub] = {
							url: stream.url,
							hardsub_locale: stream.hlang
						};
					}
					if (isDLAudioBypass) {
						if ((globalPass || recoveryBudget) && previewAudioToken && previewAudioToken !== videoStream.token) {
							if (!(await closeGlobalToken(previewAudioToken, audioAuth))) { if (globalPass) globalPass.cleanupFailed = true; return undefined; }
							previewAudioToken = undefined;
						}
						audioStream.token = videoStream.token;
						derivedPlaystreams[''] = {
							url: this.convertDownloadToPlayback(audioStream.url, videoStream.url),
							hardsub_locale: ''
						};
					} else {
						derivedPlaystreams[''] = {
							url: audioStream.url,
							hardsub_locale: ''
						};
					}
					pbData.meta = this.playbackMetadata(audioStream);
					pbData.apb[`adaptive_${audioAuth.endpoint}_${audioStream.url.includes('m3u8') ? 'hls' : 'dash'}_drm`] = {
						...derivedPlaystreams
					};
				}
			} else {
				pbData.apb = pbData.vpb;
			}

				state.owned = false; state.ownedOrdinal = 0; state.ordinal = 0;
				break;
			} catch (error) {
				if (!(error instanceof PlaybackRefusal)) { if (this.debug) console.debug(`[DEBUG] Playback acquisition failed: ${String(error)}`); return undefined; }
				if (replay >= (state.resetPerformed ? 2 : 3)) { terminalPlayback429 = true; if (!state.noticeShown) { this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used); state.noticeShown = true; } return undefined; }
				if (!state.noticeShown) { this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used); state.noticeShown = true; }
				const refusedAt = acquisitionScheduler!.clock.now();
				const refusedWall = acquisitionScheduler!.clock.wallNow();
				try { acquisitionScheduler!.reservePlaybackRetry(); } catch { terminalPlayback429 = true; return undefined; }
				if (!(await releaseGlobalSessions())) { terminalPlayback429 = true; return undefined; }
				previewVideoToken = undefined; previewAudioToken = undefined; previewDownloadToken = undefined;
				videoStream = null; audioStream = null; pbData.total = 0; pbData.vpb = {}; pbData.apb = {}; pbData.meta = {} as PlaybackData['meta'];
				attemptedCloses.clear();
				acquisitionIndicator!.start();
				state.ordinal = replay + 1;
				const recoveryHeaders = this.playbackHeaders(error.track === 'audio' ? audioAuth : videoAuth);
				if (!(await this.resolvePlaybackCapacity(recoveryHeaders, acquisitionScheduler!, acquisitionController.signal, state, acquisitionIndicator!, { headers: error.headers, ordinal: replay + 1, at: refusedAt, wall: refusedWall, track: error.track }, replay < 2))) return undefined;
				replay++;
			}
			}
			} finally {
				if (initial) { initial.release(); state.initial = undefined; }
				else { acquisitionIndicator!.stop(); if (acquisitionCli && !routing.offline) { process.removeListener('SIGINT', onAcquisitionSignal); process.removeListener('SIGTERM', onAcquisitionSignal); } }
			}

			variables.push(
				...(
					[
						['title', medias.episodeTitle, true],
						['episode', isNaN(parseFloat(medias.episodeNumber)) ? medias.episodeNumber : parseFloat(medias.episodeNumber), false],
						['service', 'CR', false],
						['seriesTitle', medias.seriesTitle, true],
						['showTitle', medias.seriesTitle ?? medias.seasonTitle, true],
						['season', medias.season, false]
					] as [AvailableFilenameVars, string | number, boolean][]
				).map((a): Variable => {
					return {
						name: a[0],
						replaceWith: a[1],
						type: typeof a[1],
						sanitize: a[2]
					} as Variable;
				})
			);

			let vstreams: any[] = [];
			let astreams: any[] = [];
			let hsLangs: string[] = [];
			const vpbStreams = pbData.vpb;
			const apbStreams = pbData.apb;

			for (const s of Object.keys(pbData.vpb)) {
				if ((s.match(/hls/) || s.match(/dash/)) && !s.match(/trailer/)) {
					const pb = Object.values(vpbStreams[s]).map((v) => {
						v.hardsub_lang = v.hardsub_locale ? langsData.fixAndFindCrLC(v.hardsub_locale).locale : v.hardsub_locale;
						if (v.hardsub_lang && hsLangs.indexOf(v.hardsub_lang) < 0) {
							hsLangs.push(v.hardsub_lang);
						}
						return {
							...v,
							...{ format: s }
						};
					});
					vstreams.push(...pb);
				}
			}

			for (const s of Object.keys(pbData.apb)) {
				if ((s.match(/hls/) || s.match(/dash/)) && !s.match(/trailer/)) {
					const pb = Object.values(apbStreams[s]).map((v) => {
						v.hardsub_lang = v.hardsub_locale ? langsData.fixAndFindCrLC(v.hardsub_locale).locale : v.hardsub_locale;
						if (v.hardsub_lang && hsLangs.indexOf(v.hardsub_lang) < 0) {
							hsLangs.push(v.hardsub_lang);
						}
						return {
							...v,
							...{ format: s }
						};
					});
					astreams.push(...pb);
				}
			}

			if (vstreams.length < 1) {
				console.warn('No full video streams found!');
				return undefined;
			}

			if (astreams.length < 1) {
				console.warn('No full audio streams found!');
				return undefined;
			}

			const audDub = langsData.findLang(langsData.fixLanguageTag(pbData.meta.audio_locale as string) || '').code;
			hsLangs = langsData.sortTags(hsLangs);

			vstreams = vstreams.map((s) => {
				s.audio_lang = audDub;
				s.hardsub_lang = s.hardsub_lang ? s.hardsub_lang : '-';
				s.type = `${s.format}/${s.audio_lang}/${s.hardsub_lang}`;
				return s;
			});

			vstreams = vstreams.sort((a, b) => {
				if (a.type < b.type) {
					return -1;
				}
				return 0;
			});

			astreams = astreams.map((s) => {
				s.audio_lang = audDub;
				s.hardsub_lang = s.hardsub_lang ? s.hardsub_lang : '-';
				s.type = `${s.format}/${s.audio_lang}/${s.hardsub_lang}`;
				return s;
			});

			astreams = astreams.sort((a, b) => {
				if (a.type < b.type) {
					return -1;
				}
				return 0;
			});

			if (options.hslang != 'none') {
				if (hsLangs.indexOf(options.hslang) > -1) {
					console.info('Selecting stream with %s hardsubs', langsData.locale2language(options.hslang).language);
					vstreams = vstreams.filter((s) => {
						if (s.hardsub_lang == '-') {
							return false;
						}
						return s.hardsub_lang == options.hslang;
					});
					const hardsubAudio = astreams.filter((s) => s.hardsub_lang === options.hslang);
					astreams = hardsubAudio.length ? hardsubAudio : astreams.filter((s) => s.hardsub_lang === '-');
					if (astreams.length < 1) {
						if (!options.noaudio && vstreams.length) console.warn('No audio streams found, using video audio streams instead');
						astreams = vstreams;
					}
					if (vstreams.length < 1) {
						console.error('Selected stream with %s hardsubs not available', langsData.locale2language(options.hslang).language);
						dlFailed = true;
					}
				} else {
					console.warn('Selected stream with %s hardsubs not available', langsData.locale2language(options.hslang).language);
					if (hsLangs.length > 0) {
						console.warn('Try other hardsubs stream:', hsLangs.join(', '));
					}
					dlFailed = true;
				}
			} else {
				vstreams = vstreams.filter((s) => {
					return s.hardsub_lang == '-';
				});
				astreams = astreams.filter((s) => {
					return s.hardsub_lang == '-';
				});
				if (astreams.length < 1) {
					if (!options.noaudio && vstreams.length) console.warn('No audio streams found, using video audio streams instead');
					astreams = vstreams;
				}
				if (vstreams.length < 1) {
					console.error('Raw video streams not available!');
					if (hsLangs.length > 0) {
						console.warn('Try hardsubs stream:', hsLangs.join(', '));
					}
					dlFailed = true;
				} else {
					console.info('Selecting raw stream');
				}
			}

			let vcurStream: undefined | (typeof vstreams)[0] = undefined;
			let acurStream: undefined | (typeof astreams)[0] = undefined;

			if (!dlFailed) {
				vcurStream = vstreams[0];
				acurStream = astreams[0];
			}

			let tsFile = undefined;

			if (options.novids && options.noaudio && !options.dryRun && !globalPass && !(await releaseGlobalSessions())) return undefined;

			const skipMain = !!episode?.main || (dlVideoOnce && options.dlVideoOnce);
			mediaSelection: if (!dlFailed && vcurStream && acurStream && vcurStream !== undefined && acurStream !== undefined && !(options.novids && options.noaudio)) {
				const mixedDash = !globalPass && !options.novids && !skipMain ? episode?.mixedDash : undefined;
				if (mixedDash && mixedDash.selected.source.guid !== sourceGuid) { console.error('The selected DASH version is no longer available.'); return undefined; }
				const videoCheck = globalPass?.kind === 'video' ? globalPass : mixedDash;
				const checkedPass = globalPass ?? mixedDash;
				let videoUrl = vcurStream.url as string;
				const legacyPlayback = videoStream ? this.legacyPlaybackManifest(videoAuth, currentVersion?.guid ?? currentMediaId, videoStream) : undefined;
				let legacyUnavailable = false;
				if (videoCheck && videoCheck.selected.family !== 'Current') {
					const legacy = legacyManifestCandidates(videoUrl, legacyPlayback).find((candidate) => candidate.family === videoCheck.selected.family);
					if (legacy) videoUrl = legacy.url;
					else if (!routing.offline && (videoDashRoute || (episode && episode.requested.size > 1))) legacyUnavailable = true;
					else { videoCheck.selectionLost = true; videoCheck.replacementReason = 'Legacy family no longer available'; return undefined; }
				}
				console.info('Downloading...');
				const audioManifestOwner = audioStream && astreams !== vstreams ? audioAuth : videoAuth;
				const fetchManifest = async (url: string, auth: PlaybackAuth, family: 'Current' | 'Audio' = 'Current') => {
					const headers = this.manifestHeaders(url, auth);
					if (preview && auth === preview.owner && url === preview.stream.url) return { ok: true, res: { text: async () => preview.body } };
					if (!checkedPass) {
						const debug = this.debug || !!this.req.argv?.debug;
						if (debug) console.debug(`[DEBUG] ${family} manifest request: ${url}`);
						const result = await this.req.getData(url, { ...headers, signal: routing.offline ? acquisitionController.signal : undefined });
						if (debug) console.debug(`[DEBUG] ${family} manifest status: ${result.res?.status ?? result.error?.res?.status ?? 'request failed'}`);
						return result;
					}
					try {
						if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Selected manifest request: ${url}`);
						return await boundedRequest(async (signal) => {
							const result = await this.req.getData(url, { ...headers, signal });
							if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Selected manifest status: ${result.res?.status ?? result.error?.res?.status ?? 'request failed'}`);
							if (!result.ok || !result.res) {
								if (checkedPass.kind === 'video' && checkedPass.selected.family !== 'Current' && !result.error && result.res?.status === 404)
									checkedPass.replacementReason = 'Legacy manifest no longer available';
								if ((result.res?.status ?? result.error?.res?.status) === 429) {
									checkedPass.noRetry = true;
									if (routing.offline && !state.noticeShown) {
										this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used);
										state.noticeShown = true;
									}
								}
								return { ok: false };
							}
							const body = await readLimitedManifest(result.res);
							return { ok: true, res: { text: async () => body } };
						}, undefined, routing.offline ? acquisitionController.signal : undefined);
					} catch (error) { if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Manifest request failed: ${String(error)}`); return { ok: false }; }
				};
				const vstreamPlaylistsReq = globalPass?.kind === 'audio' && vcurStream.url === acurStream.url ? undefined : await fetchManifest(videoUrl, videoAuth);
				const astreamPlaylistsReq = globalPass?.kind === 'video' ? undefined : globalPass?.kind === 'audio' || videoUrl !== acurStream.url || (audioStream && audioAuth !== videoAuth) ? await fetchManifest(acurStream.url, audioManifestOwner, 'Audio') : vstreamPlaylistsReq;
				const failedVideo = (globalPass?.kind !== 'audio' || !!vstreamPlaylistsReq) && (!vstreamPlaylistsReq?.ok || !vstreamPlaylistsReq.res);
				const failedAudio = globalPass?.kind !== 'video' && (!astreamPlaylistsReq?.ok || !astreamPlaylistsReq.res);
				if (failedVideo || failedAudio) {
					if (globalPass?.kind === 'video') globalPass.selectionLost = true;
					console.error(routing.offline ? 'Could not fetch the selected offline manifest.' : "CAN'T FETCH VIDEO PLAYLISTS!");
					dlFailed = true;
				} else {
					const vstreamPlaylistBody = vstreamPlaylistsReq?.res ? await vstreamPlaylistsReq.res.text() : '';
					const astreamPlaylistBody = astreamPlaylistsReq?.res ? (astreamPlaylistsReq === vstreamPlaylistsReq ? vstreamPlaylistBody : await astreamPlaylistsReq.res.text()) : '';
					const videoFormat = vstreamPlaylistsReq ? manifestFormat(vstreamPlaylistBody) : undefined;
					const sharedManifest = !!vstreamPlaylistsReq && astreamPlaylistsReq === vstreamPlaylistsReq;
					const audioFormat = sharedManifest ? videoFormat : manifestFormat(astreamPlaylistBody);
					const videoRole = sharedManifest && !options.novids && !options.noaudio ? 'Video + audio' : firstRole;
					const reportHlsPlaylistError = (role: string, error: unknown) => {
						console.error(`HLS ${role.toLowerCase()} playlist. ${String(error).replace(/^Error: /, '')}`);
						if (globalPass) globalPass.noRetry = true;
					};
					const previous = returnedHlsPreview?.guid === (currentVersion?.guid ?? currentMediaId)
						? returnedHlsPreview.previousQuality : videoCheck?.selected;
					const retainedQuality = options.q > 0 || routing.offline ? previous : undefined;
					const multiDub = !!episode && episode.requested.size > 1 && !options.noaudio;
					const audioLanguage = (multiDub && versionLanguage) || langsData.languages.find((item) => item.code === acurStream.audio_lang);
					const stopForFairPlay = (role: string, url: string, selectionShown = false) => {
						if (globalPass) globalPass.noRetry = true;
						try {
							if (!selectionShown && !options.novids) {
								if (videoFormat === 'HLS') showHlsSelection(vstreamPlaylistBody, videoUrl, options.x, options.q, retainedQuality);
								else if (videoFormat === 'DASH') {
									const source = { guid: currentVersion?.guid ?? currentMediaId, languageCode: vcurStream.audio_lang || 'und', locale: pbData.meta.audio_locale || 'und' };
									const choices = rankVideoCandidates(inspectVideoManifest(vstreamPlaylistBody, source, 'Current', videoUrl, options.x), [source.guid]);
									const selected = globalPass?.selected ?? choices[(options.q === 0 ? choices.length : Math.min(options.q, choices.length)) - 1];
									if (selected) console.info(`Selected quality: ${formatVideoCandidate(selected)}`);
								}
							}
							if (!selectionShown && !options.noaudio && audioFormat === 'HLS') console.info(previewHlsAudio(astreamPlaylistBody, acurStream.url, options.x, options.q, audioLanguage));
						} catch { /* The original playlist URL is still useful when rendition metadata is malformed. */ }
						reportFairPlay(role, url);
					};
					let hlsRole = videoRole;
					let hlsUrl = videoUrl;
					try {
						if (videoFormat === 'HLS') assertSupportedHlsEncryption(vstreamPlaylistBody);
						if (audioFormat === 'HLS' && !sharedManifest) {
							hlsRole = 'Audio';
							hlsUrl = acurStream.url;
							assertSupportedHlsEncryption(astreamPlaylistBody);
						}
					} catch (error) {
						if (error instanceof FairPlayError) stopForFairPlay(hlsRole, hlsUrl);
						else reportHlsPlaylistError(hlsRole, error);
						return undefined;
					}
					if (!routing.offline && options.q > 0 && returnedHlsPreview?.guid === sourceGuid && returnedHlsPreview.previousQuality && vstreamPlaylistsReq && videoFormat !== 'HLS') {
						console.error('The selected HLS manifest changed format before execution; the selected quality cannot be verified.');
						return undefined;
					}
					if (routing.offline && returnedHlsPreview?.offlineResolution && videoFormat !== 'HLS') {
						console.error('The selected offline HLS manifest changed format before execution.');
						return undefined;
					}
					const mode = routing.offline ? 'offline' : options.dryRun ? 'preview' : 'download';
					if (globalPass?.kind === 'video' && mode !== 'offline' && (videoDashRoute || (episode && episode.requested.size > 1)) && videoFormat === 'HLS' && videoStream) {
						// Drop the former DASH timing reference before handling HLS in the requested-version path.
						globalPass.returnedHls = { guid: globalPass.selected.source.guid, owner: videoAuth, stream: { ...videoStream, url: videoUrl, token: '' }, body: vstreamPlaylistBody, previousQuality: globalPass.selected };
						return undefined;
					}
					if (vstreamPlaylistsReq && videoDashRoute && !acceptsPlaybackFormat(videoDashRoute, videoFormat, videoRole, mode)) {
						if (globalPass) globalPass.noRetry = true;
						return undefined;
					}
					const selectedAudioDashRoute = audioManifestOwner === videoAuth ? videoDashRoute : audioDashRoute;
					if (astreamPlaylistsReq && !sharedManifest && selectedAudioDashRoute && !acceptsPlaybackFormat(selectedAudioDashRoute, audioFormat, 'Audio', mode)) {
						if (globalPass) globalPass.noRetry = true;
						return undefined;
					}
					if (legacyUnavailable && videoCheck && !(mixedDash && videoFormat === 'HLS')) { videoCheck.selectionLost = true; videoCheck.replacementReason = 'Legacy family no longer available'; return undefined; }
					if (mixedDash && videoFormat === 'HLS' && options.q > 0 && !options.bypasssync) {
						console.error('HLS video timing cannot be verified against the requested audio. Use --bypasssync to continue.');
						return undefined;
					}
					const label = (type: string, format?: ManifestFormat) => format ? type.replace(/_(hls|dash)_drm\//, `_${format.toLowerCase()}_drm/`) : type;
					if (!options.novids) console.info('Video Playlists URL: %s (%s)', videoUrl, label(vcurStream.type, videoFormat));
					if (!options.noaudio) console.info('Audio Playlists URL: %s (%s)', acurStream.url, label(acurStream.type, audioFormat));
					if (!options.dryRun && ((!options.novids && videoFormat === 'DASH') || (!options.noaudio && audioFormat === 'DASH'))) {
						if (!canDecrypt) {
							console.error('No valid Widevine or PlayReady CDM detected. Please ensure a supported and functional CDM is installed.');
							return undefined;
						}
						if (!this.cfg.bin.mp4decrypt && !this.cfg.bin.shaka) {
							console.error('Neither Shaka nor MP4Decrypt found. Please ensure at least one of them is installed.');
							return undefined;
						}
					}
					const hlsAudioPreview = options.dryRun && !options.noaudio && audioFormat === 'HLS';
					const protectionSystem = routing.offline ? 'widevine' : cdm;
					const needsDashAudio = !options.noaudio && audioFormat === 'DASH' && globalPass?.kind !== 'video';
					const dashAudioLanguage = needsDashAudio && versionLanguage?.code !== 'und' ? versionLanguage : undefined;
					const requestedDashAudio = globalPass ? undefined : dashAudioLanguage;
					const audioGuard = dashAudioLanguage && dashAudioLanguageGuard(dashAudioLanguage, langsData.languages, this.debug || !!this.req.argv?.debug);
					const audioTrace = needsDashAudio && (this.debug || this.req.argv?.debug)
						? dashAudioDebugTrace(routing.offline ? 'offline' : 'Play', versionLanguage?.code ?? acurStream.audio_lang)
						: undefined;
					const dashAudioParseOptions = { observeAudioCandidate: audioTrace?.manifest, requestedAudio: requestedDashAudio, acceptAudioUrl: audioGuard?.accepts };
					const readHlsPlaylist = async (track: HlsTransferTrack, selectionShown: boolean) => {
						if (!/^https?:$/.test(new URL(track.url).protocol)) { console.error('HLS playlist URL is not HTTP(S).'); return; }
						if (!(await verifyOwner(track.owner, track.kind === 'video' ? 'Video' : 'Audio'))) return;
						const response = await this.req.getData(track.url, { headers: this.publicUserAgentHeaders(track.owner.session), signal: offlineSignal });
						if (!response.ok || !response.res) { console.error(`Could not fetch the selected HLS ${track.kind} playlist.`); return; }
						try { return parseHlsTransferPlaylist(await response.res.text(), track.url); }
						catch (error) {
							if (error instanceof FairPlayError) stopForFairPlay(track.kind, track.url, selectionShown);
							else reportHlsPlaylistError(track.kind, error);
						}
					};
					const previewTracks: HlsTransferTrack[] = [];
					const needHlsVideo = !options.novids && !skipMain;
					const reuseMain = sharedManifest && needHlsVideo && videoFormat === 'HLS';
					const sharedMaster = videoFormat === 'HLS' ? hlsQualities(vstreamPlaylistBody, videoUrl, options.x) : undefined;
					const expectedHls = (needHlsVideo || (sharedManifest && videoFormat === 'HLS')) ? episode?.hlsVariants?.get(sourceGuid) : undefined;
					// A numbered DASH row can pin the returning video by height, but cannot index a
					// newly encountered audio master, even if it shares the selected version GUID.
					const fromDash = globalPass?.kind === 'audio' || !!returnedHlsPreview?.previousQuality ||
						((episode?.main?.format === 'DASH' || !!mixedDash) && !episode?.hlsVariants?.has(sourceGuid));
					const hlsAudioQuality = multiDub && fromDash ? 0 : options.q;
					const videoVariant = expectedHls ? sharedMaster?.qualities.find((item) => hlsVideoIdentity(item) === expectedHls)
						: sharedMaster && selectHlsQuality(sharedMaster, needHlsVideo ? options.q : hlsAudioQuality, retainedQuality);
					if ((needHlsVideo && episode?.requestedVideo && sourceGuid !== episode.requestedVideo) || (expectedHls && !videoVariant)) {
						console.error('The selected video version or HLS rendition changed before transfer.');
						return undefined;
					}
					const audioMaster = !options.noaudio && audioFormat === 'HLS'
						? (sharedManifest ? sharedMaster : hlsQualities(astreamPlaylistBody, acurStream.url, options.x)) : undefined;
					const audioVariant = sharedManifest ? videoVariant : audioMaster && selectHlsQuality(audioMaster, hlsAudioQuality);
					const location = audioMaster && hlsAudioLocation(audioMaster, audioVariant, acurStream.url, audioLanguage, multiDub ? reuseMain : undefined);
					const embeddedKey = location?.inBand && multiDub && location.url && audioVariant
						? JSON.stringify([sourceGuid, playbackOwnerIdentity(audioManifestOwner), hlsVideoIdentity(audioVariant), new URL(location.url).pathname]) : undefined;
					const reusedAudio = !!embeddedKey && episode?.embedded.has(embeddedKey);
					if (multiDub && location) {
						const requested = episode.requested.get(sourceGuid);
						const locale: string | undefined = pbData.meta.audio_locale;
						if (!requested || !audioLanguage || requested.locale !== audioLanguage.cr_locale ||
							(locale && locale !== 'und' && locale !== requested.locale) || (!location.selection.matches.length && locale !== requested.locale)) {
							console.error('The HLS audio does not match the selected dub.');
							return undefined;
						}
						if (!globalPass && !options.dryRun && !options.bypasssync && episode.main?.format === 'DASH' &&
							!episode.hlsVariants?.has(sourceGuid) && !(episode.allDubs && location.embeddedAudio) &&
							(episode.main.family !== 'Current' || episode.main.guid !== sourceGuid)) {
							console.error('HLS audio timing cannot be verified against the selected DASH video.');
							return undefined;
						}
						const verifyLegacyMain = reuseMain && videoAuth.slot === 'legacy' && !location.selection.groupId && !audioVariant?.CODECS;
						if (!audioVariant || (!location.url && !verifyLegacyMain)) {
							console.error(`The requested HLS audio language is unavailable: ${audioLanguage.name} (${audioLanguage.code}).`);
							return undefined;
						}
						if (!episode.allDubs && !options.bypasssync && !globalPass) {
							console.error('HLS video timing cannot be verified against all selected audio languages. Select a single dub with --dubLang or use --bypasssync to allow timing differences.');
							return undefined;
						}
					}
					const recordHlsInput = (track: HlsTransferTrack, playlist: ReturnType<typeof parseHlsTransferPlaylist>) => {
						if (!episode) return;
						const duration = playlist.segments.reduce((sum, segment) => sum + segment.duration, 0);
						if (track.kind === 'video' && episode.main) episode.main.duration = duration;
						if (embeddedKey && ((track.kind === 'video' && reuseMain && !location?.embeddedAudio) || track.embeddedAudio)) episode.embedded.add(embeddedKey);
						if (!track.embeddedAudio || !audioLanguage) return;
						const reference = episode.main?.duration;
						const difference = reference && duration ? Math.abs(reference - duration) : undefined;
						const reason = difference ? `declared durations differ by ${difference.toFixed(2)} s` : 'timing is unknown';
						console.warn(`[HLS] ${audioLanguage.name} (${audioLanguage.code}) ${reason}. The audio may be out of sync.`);
						console.info(embeddedAudioNotice(audioLanguage, !!options.dryRun));
					};
					const addHlsAudioPreview = () => {
						if (!location) return;
						console.info(location.description);
						if (location.url && !reusedAudio) previewTracks.push({
							kind: 'audio', url: location.url, owner: audioManifestOwner,
							combined: reuseMain && location.inBand && !location.embeddedAudio, embeddedAudio: location.embeddedAudio
						});
					};
					const previewMediaSegments = async (dashVideo?: readonly PreviewSegment[], dashAudio?: readonly PreviewSegment[]) => {
						const resolved: { track: HlsTransferTrack; playlist: ReturnType<typeof parseHlsTransferPlaylist> }[] = [];
						for (const track of previewTracks) {
							const role = track.kind === 'video' ? 'Video' : 'Audio';
							console.info(`${role} playlist URL:`, track.url);
							const prior = resolved.find((item) => item.track.owner === track.owner && item.track.url === track.url);
							const playlist = prior?.playlist ?? await readHlsPlaylist(track, true);
							if (!playlist) return false;
							resolved.push({ track, playlist });
						}
						if (dashVideo) previewSegmentDownload('video', dashVideo, options.partsize);
						for (const { track, playlist } of resolved) {
							recordHlsInput(track, playlist);
							previewSegmentDownload(track.kind, playlist.segments, options.partsize, track.combined);
						}
						if (dashAudio) previewSegmentDownload('audio', dashAudio, options.partsize);
						return true;
					};
					const strictDubAudio = globalPass?.kind === 'audio' && globalPass.references.length > 1 && !(medias.allDubs ?? options.allDubs);
					const timingRemedy = strictDubAudio && versionLanguage?.code
						? ` Remove ${versionLanguage.code} from --dubLang or use --bypasssync to allow timing differences.`
						: '';
					const hlsTransfer = !options.dryRun && (videoFormat === 'HLS' || audioFormat === 'HLS');
					if (globalPass?.kind === 'audio' && !globalPass.ignoreTiming && (hlsTransfer || (hlsAudioPreview && strictDubAudio))) {
						const sameCurrentVideo = globalPass.selected.family === 'Current' && globalPass.selected.source.guid === (currentVersion?.guid ?? currentMediaId);
						if (!sameCurrentVideo && !(episode?.allDubs && location?.embeddedAudio)) {
							console.error(`HLS audio timing cannot be verified against the selected DASH video.${timingRemedy}`);
							return undefined;
						}
					}
					if (hlsAudioPreview && globalPass?.kind === 'audio') {
						addHlsAudioPreview();
						if (!(await previewMediaSegments())) return undefined;
						console.info('The HLS audio preview does not verify timing against the selected video.');
						break mediaSelection;
					}
					if (hlsTransfer) {
						const needHlsAudio = !options.noaudio;
						const language = mMeta.lang ?? langsData.languages.find((item) => item.code === acurStream.audio_lang);
						if (globalPass?.kind === 'audio' && globalPass.bypassSync && !globalPass.forceWarning)
							console.warn('HLS audio timing is unknown; audio and video may be out of sync.');
						if (!language) { console.error('Unable to identify the selected HLS language.'); return undefined; }
						const videoMaster = sharedMaster;
						if (videoMaster && retainedQuality && !videoVariant) { console.error(`The returned HLS master has no ${retainedQuality.height}p quality.`); return undefined; }
						const hlsTracks: HlsTransferTrack[] = [];
						try {
							if (needHlsVideo && videoFormat === 'HLS') {
								if (!videoVariant) throw new Error('No selected HLS video quality');
								variables.push({ name: 'height', type: 'number', replaceWith: videoVariant.RESOLUTION?.height ?? 0 }, { name: 'width', type: 'number', replaceWith: videoVariant.RESOLUTION?.width ?? 0 });
								console.info(`Available qualities:\n${formatGroupedVideoQualities(videoMaster!.qualities.map((item) => ({ height: item.RESOLUTION?.height, text: `${item.str} [Current M] [V:${vcurStream.audio_lang || 'und'}]`, family: 'Current' as const, bandwidth: item.bandwidth })), videoMaster!.qualities.indexOf(videoVariant), { compact: !options.qall })}`);
								hlsTracks.push({ kind: 'video', url: videoVariant.uri, owner: videoAuth });
							}
							if (needHlsAudio && audioFormat === 'HLS') {
								if (!audioMaster || !audioVariant || !location) throw new Error('No selected HLS audio variant');
								console.info(location.description);
								if (location.selection.groupId && !location.selection.selected) throw new Error('The requested HLS audio language is unavailable');
								if (location.inBand && reuseMain && !location.embeddedAudio) hlsTracks[0].combined = true;
								else if (location.url) {
									if (!reusedAudio) hlsTracks.push({ kind: 'audio', url: location.url, owner: audioManifestOwner, embeddedAudio: location.embeddedAudio });
								}
								else if (sharedManifest && needHlsVideo && videoFormat === 'HLS' && videoAuth.slot === 'legacy' && !location.selection.groupId && !audioVariant.CODECS) {
									hlsTracks[0].combined = true;
									hlsTracks[0].verifyAudio = true;
								} else throw new Error('The HLS manifest does not identify the requested audio');
							}
						} catch (error) { console.error(`Cannot use HLS: ${String(error)}`); return undefined; }
						const hlsPlaylists: { track: HlsTransferTrack; playlist: ReturnType<typeof parseHlsTransferPlaylist> }[] = [];
						for (const track of hlsTracks) {
							const playlist = await readHlsPlaylist(track, !needHlsVideo || videoFormat === 'HLS');
							if (!playlist) return undefined;
							hlsPlaylists.push({ track, playlist });
						}
						if (!routing.offline && !(await releaseGlobalSessions())) return undefined;
						let selectedDashFileName: string | undefined;
						const downloadDashTrack = async (role: 'video' | 'audio') => {
							const owner = role === 'video' ? videoAuth : audioManifestOwner;
							const single = { ...medias, data: [mMeta] };
							const separateOptions = { ...options, novids: role === 'audio', noaudio: role === 'video', skipsubs: true, chapters: false, q: role === 'audio' ? 0 : options.q };
							const separate = await this.downloadMediaList(single, separateOptions, undefined, undefined, { ...routing, output, video: owner, audio: owner });
							if (!separate || separate.error || !separate.data.some((item) => item.type === (role === 'video' ? 'Video' : 'Audio'))) return false;
							files.push(...separate.data);
							if (role === 'video') selectedDashFileName = separate.fileName;
							return true;
						};
						if (needHlsVideo && videoFormat === 'DASH' && !(await downloadDashTrack('video'))) return undefined;
						if (needHlsVideo && videoVariant && !lockEpisodeVideo(episode, {
							guid: sourceGuid, format: 'HLS', family: 'Current', identity: hlsVideoIdentity(videoVariant), owner: playbackOwnerIdentity(videoAuth),
							height: videoVariant.RESOLUTION?.height ?? 0, bandwidth: videoVariant.bandwidth
						})) return undefined;
						fileName = selectedDashFileName ?? names().base;
						const outFile = trackName(language);
						tsFile = path.isAbsolute(outFile) ? outFile : path.join(this.cfg.dir.content, outFile);
						if (!fs.existsSync(path.dirname(tsFile))) fs.mkdirSync(path.dirname(tsFile), { recursive: true });
						for (const { track, playlist } of hlsPlaylists) {
							if (!(await verifyOwner(track.owner, track.kind === 'video' ? 'Video' : 'Audio'))) return undefined;
							if (offlineLease && (videoAuth.session.account_id !== offlineLease.accountId || videoAuth.session.device_id !== offlineLease.deviceId)) {
								console.error('Offline download session owner changed.');
								return undefined;
							}
							if (track.kind === 'video' && !startEpisodeVideo(episode, sourceGuid, track.owner)) return undefined;
							recordHlsInput(track, playlist);
							const suffix = playlist.segments[0].map ? 'm4s' : 'ts';
							const output = `${tsFile}.${track.kind}.${suffix}`;
							logStreamParts(track.kind, playlist.segments.length, options.partsize);
							const transfer = await new streamdl({ request: this.req,
								output, timeout: options.timeout, m3u8json: playlist, threads: options.partsize,
								aria2c: this.cfg.bin.aria2c, aria2Threads: options.threads, fsRetryTime: options.fsRetryTime * 1000,
								override: options.force, signal: offlineSignal, userAgent: this.mediaUserAgent(track.owner),
								callback: options.callbackMaker ? options.callbackMaker({ fileName: path.isAbsolute(outFile) ? outFile.slice(this.cfg.dir.content.length) : outFile, image: medias.image, parent: { title: medias.seasonTitle }, title: medias.episodeTitle, language }) : undefined
							}).download();
							if (!transfer.ok) { console.error(`HLS ${track.kind} transfer failed.`); return undefined; }
							if (track.verifyAudio) {
								const ffmpeg = this.cfg.bin.ffmpeg;
								const mkvmerge = this.cfg.bin.mkvmerge;
								let hasAudio = false;
								try {
									if (ffmpeg) {
										const probe = spawnSync(ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', output, '-map', '0:a:0', '-frames:a', '1', '-f', 'null', '-'], { timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
										hasAudio = !probe.error && probe.status === 0;
									} else if (mkvmerge) {
										const probe = spawnSync(mkvmerge, ['-J', output], { timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
										if (!probe.error && probe.status === 0) hasAudio = JSON.parse(probe.stdout).tracks?.some((item: { type?: string }) => item.type === 'audio') === true;
									}
								} catch { /* A failed local inspection cannot establish audio. */ }
								if (!hasAudio) { console.error('Cannot verify audio in the downloaded legacy HLS file.'); return undefined; }
							}
							if (track.kind === 'video') {
								files.push({ type: 'Video', layout: track.combined ? 'combined' : 'split', muxLang: language, path: output, lang: language, isPrimary });
								dlVideoOnce = true;
							} else files.push({ type: 'Audio', muxLang: language, path: output, lang: language, isPrimary, ...(track.embeddedAudio && { embeddedAudio: true }) });
						}
						if (needHlsAudio && audioFormat === 'DASH' && !(await downloadDashTrack('audio'))) return undefined;
						if (routing.offline && !(await releaseGlobalSessions())) return undefined;
					} else if ((globalPass?.kind === 'audio' || videoFormat === 'DASH') && (globalPass?.kind === 'video' || audioFormat === 'DASH' || hlsAudioPreview)) {
						let fresh: CatalogVideo | undefined;
						if (videoCheck) {
							const original = videoCheck.selected;
							const current = inspectVideoManifest(vstreamPlaylistBody, original.source, original.family, videoUrl, options.x);
							if (sourceGuid !== original.source.guid || currentVersion?.audio_locale !== original.source.locale ||
								current.some((entry) => entry.server !== original.server || entry.serverOrdinal !== original.serverOrdinal)) {
								console.error('The selected video source or server changed before transfer.');
								return undefined;
							}
							fresh = current.find((item) => item.representationKey === original.representationKey && item.height === original.height);
							if (!fresh) {
								videoCheck.selectionLost = true;
								if (current.length) videoCheck.replacementReason = 'the selected rendition disappeared or changed';
								else console.error('The refreshed video manifest contains no usable renditions.');
								return undefined;
							}
							videoCheck.selected = { ...fresh, offlineResolution: original.offlineResolution };
							if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] Selected manifest parsed and matched representation ${fresh.representationId}`);
						}
						if (globalPass?.kind === 'audio') {
							const locale = currentVersion?.audio_locale || mMeta.lang?.cr_locale || (pbData.meta.audio_locale as string);
							const source = { guid: currentVersion?.guid || currentMediaId, locale, languageCode: langsData.languages.find((lang) => lang.cr_locale === locale)?.code || '' };
							const anchors = rankVideoCandidates(inspectVideoManifest(vstreamPlaylistBody || astreamPlaylistBody, source, 'Current', videoUrl, options.x), [source.guid]);
							if (!anchors.length) { console.error('Requested current manifest has no usable video anchor'); return undefined; }
							const timing = timingCompatible(globalPass.selected, [anchors[anchors.length - 1]]);
							const { compatible } = timing;
							if (!compatible && !globalPass.ignoreTiming && !globalPass.allowTimingExceptions) {
								console.error(`Requested audio timing is no longer compatible with selected video. ${describeDubMismatch({ source, timing }, videoSourceName)}${timingRemedy}`);
								return undefined;
							}
							if (globalPass.allowTimingExceptions && globalPass.score) {
								const score = globalPass.score;
								const prior = score.results.find((result) => result.source.guid === source.guid && result.source.locale === source.locale);
								if (!prior) { console.error('The requested dub has no matching video timing reference.'); return undefined; }
								if (prior.timing.compatible !== compatible) {
									score.matches += compatible ? 1 : -1;
									console.info(`[Notice] Updated timing for ${source.languageCode}. ${score.matches}/${score.results.length} dubs within tolerance.`);
								}
								if (!compatible && (prior.timing.compatible || describeTimingMismatch(prior.timing) !== describeTimingMismatch(timing)))
									console.warn(`${describeDubMismatch({ source, timing }, videoSourceName)} Keeping the audio. It may be out of sync.`);
								prior.timing = timing;
							}
							if (!compatible && globalPass.bypassSync && !globalPass.forceWarning) { console.warn('Forced video timing differs or is unknown; audio and video may be out of sync.'); globalPass.forceWarning = true; }
						}
						const videoUserAgent = this.mediaUserAgent(videoAuth);
						const audioUserAgent = this.mediaUserAgent(audioManifestOwner);
						const parseLanguage = langsData.findLang(langsData.fixLanguageTag(pbData.meta.audio_locale as string) || '');
						const vstreamPlaylists = globalPass?.kind === 'audio' ? {} : fresh
							? await boundedRequest((signal) => parse(vstreamPlaylistBody, parseLanguage, videoUrl.match(/.*\.urlset\//)?.[0], { request: this.req, userAgent: videoUserAgent, preserveTrackProtection: true, selection: { kind: 'video', period: fresh!.periodOrdinal, adaptation: fresh!.adaptationOrdinal, representation: fresh!.representationOrdinal, baseUrlOrdinals: fresh!.baseUrlOrdinals, manifestUrl: videoUrl }, signal }), undefined, routing.offline ? acquisitionController.signal : undefined)
							: await parse(vstreamPlaylistBody, parseLanguage, videoUrl.match(/.*\.urlset\//)?.[0], { request: this.req, userAgent: videoUserAgent, manifestUrl: videoUrl, videoOnly: !sharedManifest || options.noaudio, preserveTrackProtection: true, ...(sharedManifest && dashAudioParseOptions) });
						const astreamPlaylists = globalPass?.kind === 'video' || hlsAudioPreview ? {} : globalPass?.kind === 'audio'
							? await boundedRequest((signal) => parse(astreamPlaylistBody, parseLanguage, acurStream.url.match(/.*\.urlset\//)?.[0], { request: this.req, userAgent: audioUserAgent, preserveTrackProtection: true, ...dashAudioParseOptions, selection: { kind: 'audio', language: mMeta.lang?.cr_locale || (pbData.meta.audio_locale as string), manifestUrl: acurStream.url, serverOrdinal: options.x }, signal }), undefined, routing.offline ? acquisitionController.signal : undefined)
							: mixedDash || astreamPlaylistsReq !== vstreamPlaylistsReq ? await parse(astreamPlaylistBody, parseLanguage, acurStream.url.match(/.*\.urlset\//)?.[0], { request: this.req, userAgent: audioUserAgent, manifestUrl: acurStream.url, audioOnly: true, preserveTrackProtection: true, ...dashAudioParseOptions }) : vstreamPlaylists;
						const dashAudio = dashAudioQualities(astreamPlaylists, options.x, globalPass || episode?.mixedDash ? 0 : options.q);
						audioTrace?.selection(dashAudio);
						const { audios, selected: chosenAudioQuality } = dashAudio;
						if (!audios.length && audioGuard?.reportConflict()) return undefined;
						if (requestedDashAudio && !audios.length) {
							console.error(`The selected DASH manifest has no ${requestedDashAudio.name} audio rendition.`);
							return undefined;
						}
						let extra: Awaited<ReturnType<typeof optionalManifests>> = [];
						if (!checkedPass && !options.novids && vcurStream.hardsub_lang === '-' && !skipMain) {
							try {
								extra = await optionalManifests(
									this.req,
									vcurStream.url,
									(url) => this.manifestHeaders(url, videoAuth),
									langsData.findLang(langsData.fixLanguageTag(pbData.meta.audio_locale as string) || ''),
									this.debug || !!this.req.argv?.debug,
									legacyPlayback
								);
							} catch (error) {
								if (!(error instanceof LegacyManifestRateLimit)) throw error;
								terminalPlayback429 = true;
								observePlayback(error.response);
								if (!state.noticeShown) {
									this.playbackRateNotice(state.resetPerformed, state.permitClear || state.budget.used);
									state.noticeShown = true;
								}
								return undefined;
							}
						}
						const videos = videoQualities(vstreamPlaylists, extra, checkedPass ? 1 : options.x, this.debug || !!this.req.argv?.debug, versionLanguage?.code ?? vcurStream.audio_lang);

						let chosenVideoQuality = checkedPass || options.q === 0 ? videos.length : options.q;
						if (chosenVideoQuality > videos.length) {
							console.warn(
								`The requested quality of ${options.q} is greater than the maximum ${videos.length}.\n[WARN] Therefor the maximum will be capped at ${videos.length}.`
							);
							chosenVideoQuality = videos.length;
						}
						chosenVideoQuality--;

						const chosenVideoSegments = videos[chosenVideoQuality] || (globalPass?.kind === 'audio' || options.novids ? { quality: { width: globalPass?.selected.width ?? 0, height: globalPass?.selected.height ?? 0 }, bandwidth: 0, segments: [], pssh_wvd: undefined, pssh_prd: undefined, resolutionText: '', server: '' } : undefined);
						const chosenAudioSegments = audios[chosenAudioQuality] || (globalPass?.kind === 'video' || hlsAudioPreview || options.noaudio ? { bandwidth: 0, segments: [], pssh_wvd: undefined, pssh_prd: undefined, resolutionText: '' } : undefined);
						if (!chosenVideoSegments || !chosenAudioSegments) { if (globalPass?.kind === 'video') globalPass.selectionLost = true; console.error('No usable selected tracks'); return undefined; }
						const needVideo = globalPass?.kind !== 'audio' && !options.novids && !skipMain;
						const needAudio = globalPass?.kind !== 'video' && !options.noaudio && !hlsAudioPreview;
						if (needVideo && !hasUsableDashProtection(chosenVideoSegments, protectionSystem)) {
							console.error('No compatible PSSH for the selected video.');
							return undefined;
						}
						if (needAudio && !hasUsableDashProtection(chosenAudioSegments, protectionSystem)) {
							console.error('No compatible PSSH for the selected audio.');
							return undefined;
						}
						if (fresh && (chosenVideoSegments.quality.height !== fresh.height ||
							chosenVideoSegments.quality.width !== fresh.width || chosenVideoSegments.bandwidth !== fresh.bandwidth)) {
							console.error('The selected DASH fragments do not match the confirmed video.');
							return undefined;
						}
						if (fresh && videoCheck) {
							const timing = timingCompatible(fresh, videoCheck.references);
							if (!timing.compatible && !videoCheck.ignoreTiming && !videoCheck.allowTimingExceptions) {
								videoCheck.selectionLost = true;
								videoCheck.replacementReason = describeTimingMismatch(timing);
								if (mixedDash) console.error('The chosen DASH video no longer matches its Current timing reference.');
								return undefined;
							}
							if (videoCheck.score) videoCheck.score = scoreVideoTiming(fresh, videoCheck.references);
						}
						if (needVideo && !confirmEpisodeOwner(episode, videoAuth, 'Video')) return undefined;
						if (needVideo && !lockEpisodeVideo(episode, {
							guid: sourceGuid, format: 'DASH', family: fresh?.family ?? ('family' in chosenVideoSegments ? chosenVideoSegments.family : 'Current'),
							identity: fresh?.representationKey ?? chosenVideoSegments.segments[0].uri, owner: playbackOwnerIdentity(videoAuth),
							height: chosenVideoSegments.quality.height, bandwidth: chosenVideoSegments.bandwidth, duration: fresh?.timing?.periodDuration
						})) return undefined;
						if (globalPass?.kind === 'video') globalPass.onSelectionConfirmed?.(globalPass.selected);

						if (mixedDash) {
							const rows = mixedDash.rows.map((row) => ({height: row.height, text: formatVideoCandidate(row), family: row.family, bandwidth: row.bandwidth}));
							const selectedIndex = mixedDash.rows.findIndex((row) => row.representationKey === mixedDash.selected.representationKey);
							console.info(`Available Video Qualities:\n${formatGroupedVideoQualities(rows, selectedIndex, { compact: !options.qall })}`);
						} else if (!globalPass) {
							const selectedIndex = !options.novids && !skipMain ? chosenVideoQuality : undefined;
							if (selectionFallbackReason) {
								if (selectedIndex !== undefined) console.info(formatVideoQualityRow(selectedIndex + 1, chosenVideoSegments.resolutionText, 'Re-selected'));
							} else {
								console.info(
									`Available Video Qualities:\n${formatGroupedVideoQualities(
										videos.map((a) => ({ height: a.quality.height, text: a.resolutionText, family: a.family, bandwidth: a.bandwidth })),
										selectedIndex,
										{ compact: !options.qall }
									)}`
								);
							}
						}
						if (hlsAudioPreview) addHlsAudioPreview();
						else if (globalPass?.kind !== 'video') console.info(formatDashAudioQualities(dashAudio, acurStream.audio_lang, !options.noaudio));

						variables.push(
							{
								name: 'height',
								type: 'number',
								replaceWith: chosenVideoSegments.quality.height
							},
							{
								name: 'width',
								type: 'number',
								replaceWith: chosenVideoSegments.quality.width
							}
						);

						const lang = (!globalPass ? versionLanguage : undefined) ?? langsData.languages.find((a) => a.code === acurStream?.audio_lang);
						if (!lang) {
							console.error(`Unable to find language for code ${acurStream.audio_lang}`);
							return;
						}
						if (videoCheck) console.info(`Selected video: ${formatVideoCandidate(videoCheck.selected)}\n\tVideo Server: ${chosenVideoSegments.server}`);
						else if (globalPass?.kind !== 'audio') console.info(`Selected quality: \n\tVideo: ${chosenVideoSegments.resolutionText}\n\tVideo Server: ${chosenVideoSegments.server}`);
						fileName = names().base;
						if (options.dryRun) {
							const video = needVideo ? chosenVideoSegments.segments : undefined;
							const audio = needAudio ? chosenAudioSegments.segments : undefined;
							if (!(await previewMediaSegments(video, audio))) return undefined;
							if (!options.novids) dlVideoOnce = true;
							break mediaSelection;
						}
						if (globalPass?.kind !== 'audio' && !options.novids) console.info('Stream URL:', chosenVideoSegments.segments[0].uri.split(',.urlset')[0]);
						const outFile = globalPass?.kind === 'video' ? trackName(lang, globalPass.requestedName || lang.name) : trackName(mMeta.lang ?? lang);
						const tempFile = parseFileName(`temp-${currentVersion ? currentVersion.guid : currentMediaId}`, variables, options.numbers, options.override).join(
							path.sep
						);
						const tempTsFile = path.isAbsolute(tempFile as string) ? tempFile : path.join(this.cfg.dir.content, tempFile);

						let encryptionKeysVideo: Awaited<ReturnType<typeof getKeysWVD>> | undefined;
						let encryptionKeysAudio: Awaited<ReturnType<typeof getKeysWVD>> | undefined;

						const videoPssh = cdm === 'widevine' ? chosenVideoSegments.pssh_wvd : chosenVideoSegments.pssh_prd;
						const audioPssh = cdm === 'widevine' ? chosenAudioSegments.pssh_wvd : chosenAudioSegments.pssh_prd;
						if ((needVideo && videoPssh) || (needAudio && audioPssh)) {
							const tokenForAudio = (audioStream ?? videoStream)!.token;
							const ownerForAudio = audioStream && !isDLAudioBypass ? audioAuth : videoAuth;
							const contentId = currentVersion?.guid ?? currentMediaId;
							if (routing.offline && (cdm !== 'widevine' || !offlineLease || offlineLease.contentId !== contentId ||
								videoAuth !== routing.offline.owner || videoAuth.session.account_id !== offlineLease.accountId ||
								videoAuth.session.device_id !== offlineLease.deviceId || videoStream?.token !== offlineLease.token ||
								(needAudio && (ownerForAudio !== videoAuth || tokenForAudio !== offlineLease.token)))) {
								console.error('Offline license session or Widevine owner is unavailable'); return undefined;
							}
							const leases = [[needVideo ? videoStream?.token : undefined, videoAuth], [needAudio ? tokenForAudio : undefined, ownerForAudio]] as const;
							const kept = new Set<string>();
							for (const [token, owner] of leases) {
								if (!token || kept.has(releaseKey(token, owner))) continue;
								kept.add(releaseKey(token, owner));
								if (owner.slot !== 'legacy' && !this.sessionIsCurrent(owner.session) && !(await verifyOwner(owner, owner === videoAuth ? 'Video' : 'Audio'))) return undefined;
								if (!routing.offline) await this.req.getData(`${this.playbackTokenURL(owner, contentId, token)}/keepAlive?playhead=1`, { ...this.playbackHeaders(owner), method: 'PATCH', debugMethodAndHeaders: true });
							}
							if (routing.offline && (videoAuth.session.account_id !== offlineLease!.accountId || videoAuth.session.device_id !== offlineLease!.deviceId)) {
								console.error('Offline license owner changed'); return undefined;
							}
							const streamingLicense = cdm === 'widevine' ? api.drm_widevine : api.drm_playready;
							const keyHeaders = (token: string, owner: PlaybackAuth) => ({
								...this.sessionHeaders(owner.session),
								Authorization: `Bearer ${owner.session.access_token}`,
								Pragma: 'no-cache',
								'Cache-Control': 'no-cache',
								'content-type': 'application/octet-stream',
								'x-cr-content-id': contentId,
								'x-cr-video-token': token
							});
							const getKeys = async (track: 'video' | 'audio', pssh: string, token: string, owner: PlaybackAuth) => {
								if (!token || !confirmEpisodeOwner(episode, owner, track === 'video' ? 'Video' : 'Audio')) return undefined;
								const backend = routing.offline ? 'Offline' : 'Streaming';
								if (routing.offline && (this.debug || this.req.argv?.debug)) console.debug(`${backend} ${track} license for ${contentId}`);
								let failure = 'the license contained no usable keys';
								const recordFailure = (reason: string) => { failure = reason; };
								const headers = keyHeaders(token, owner);
								try {
									const keys = routing.offline
										? await getOfflineKeysWVD(pssh, api.drm_widevine_offline, headers, offlineSignal, recordFailure, api.drm_widevine_offline_backup, this.req)
										: await (cdm === 'widevine' ? getKeysWVD : getKeysPRD)(pssh, streamingLicense, headers, recordFailure, this.req);
									const usable = keys.filter((key) => key?.kid && key.key);
									if (usable.length) {
										console.info(`${backend} ${track} license accepted (${cdm}).`);
										return usable;
									}
								} catch (error) {
									if (this.debug || this.req.argv?.debug) console.debug(`[DEBUG] ${backend} ${track} CDM: ${String(error)}`);
									failure = 'the CDM could not process the license';
								}
								console.error(`${backend} ${track} license failed: ${failure}.`);
							};
							if (needVideo && videoPssh) {
								encryptionKeysVideo = await getKeys('video', videoPssh, videoStream!.token, videoAuth);
								if (!encryptionKeysVideo) return undefined;
							}
							if (needAudio && audioPssh) {
								if (routing.offline && (videoAuth.session.account_id !== offlineLease!.accountId || videoAuth.session.device_id !== offlineLease!.deviceId)) { console.error('Offline license owner changed'); return undefined; }
								if (!routing.offline && !globalPass && needVideo && tokenForAudio === videoStream?.token && ownerForAudio === videoAuth && audioPssh === videoPssh) encryptionKeysAudio = encryptionKeysVideo;
								else encryptionKeysAudio = await getKeys('audio', audioPssh, tokenForAudio, ownerForAudio);
								if (!encryptionKeysAudio) return undefined;
							}
						}

						if (!routing.offline && !(await releaseGlobalSessions())) return undefined;
						if (routing.offline && acquisitionController.signal.aborted) return undefined;

						let [audioDownloaded, videoDownloaded] = [false, false];

						// When best selected video quality is already downloaded
						if (!options.novids && dlVideoOnce && options.dlVideoOnce) {
							console.info(`Already downloaded video, skipping video download... ${skipReason(options, 'dlVideoOnce')}`);
						} else if (needVideo) {
							//Download Video
							if (!(await verifyOwner(videoAuth, 'Video'))) return undefined;
							if (!startEpisodeVideo(episode, sourceGuid, videoAuth)) return undefined;
							logStreamParts('video', chosenVideoSegments.segments.length, options.partsize);
							tsFile = path.isAbsolute(outFile as string) ? outFile : path.join(this.cfg.dir.content, outFile);
							const dirName = path.dirname(tsFile);
							if (!fs.existsSync(dirName)) {
								fs.mkdirSync(dirName, { recursive: true });
							}
							const videoJson: M3U8Json = {
								segments: chosenVideoSegments.segments
							};
							const videoDownload = await new streamdl({
								request: this.req,
								mediaHttp1: true,
								signal: routing.offline ? acquisitionController.signal : undefined,
								output: chosenVideoSegments.pssh_wvd || chosenVideoSegments.pssh_prd ? `${tempTsFile}.video.enc.m4s` : `${tsFile}.video.m4s`,
								timeout: options.timeout,
								userAgent: videoUserAgent,
								m3u8json: videoJson,
								// baseurl: chunkPlaylist.baseUrl,
								threads: options.partsize,
								aria2c: this.cfg.bin.aria2c,
								aria2Threads: options.threads,
								fsRetryTime: options.fsRetryTime * 1000,
								override: options.force,
								callback: options.callbackMaker
									? options.callbackMaker({
											fileName: `${path.isAbsolute(outFile) ? outFile.slice(this.cfg.dir.content.length) : outFile}`,
											image: medias.image,
											parent: {
												title: medias.seasonTitle
											},
											title: medias.episodeTitle,
											language: lang
										})
									: undefined
							}).download();
							if (routing.offline && acquisitionController.signal.aborted) return undefined;
							if (!videoDownload.ok) {
								console.error(`DL Stats: ${JSON.stringify(videoDownload.parts)}\n`);
								dlFailed = true;
								if (routing.offline) return undefined;
							} else {
								dlVideoOnce = true;
								videoDownloaded = true;
							}
						}

						if (chosenAudioSegments && !options.noaudio) {
							//Download Audio (if available)
							if (!(await verifyOwner(audioStream ? audioAuth : videoAuth, 'Audio'))) return undefined;
							logStreamParts('audio', chosenAudioSegments.segments.length, options.partsize);
							tsFile = path.isAbsolute(outFile as string) ? outFile : path.join(this.cfg.dir.content, outFile);
							const dirName = path.dirname(tsFile);
							if (!fs.existsSync(dirName)) {
								fs.mkdirSync(dirName, { recursive: true });
							}
							const audioJson: M3U8Json = {
								segments: chosenAudioSegments.segments
							};
							const audioDownload = await new streamdl({
								request: this.req,
								mediaHttp1: true,
								signal: routing.offline ? acquisitionController.signal : undefined,
								output: chosenAudioSegments.pssh_wvd || chosenAudioSegments.pssh_prd ? `${tempTsFile}.audio.enc.m4s` : `${tsFile}.audio.m4s`,
								timeout: options.timeout,
								userAgent: audioUserAgent,
								m3u8json: audioJson,
								observeMediaRequest: audioTrace?.transfer,
								// baseurl: chunkPlaylist.baseUrl,
								threads: options.partsize,
								aria2c: this.cfg.bin.aria2c,
								aria2Threads: options.threads,
								fsRetryTime: options.fsRetryTime * 1000,
								override: options.force,
								callback: options.callbackMaker
									? options.callbackMaker({
											fileName: `${path.isAbsolute(outFile) ? outFile.slice(this.cfg.dir.content.length) : outFile}`,
											image: medias.image,
											parent: {
												title: medias.seasonTitle
											},
											title: medias.episodeTitle,
											language: lang
										})
									: undefined
							}).download();
							if (routing.offline && acquisitionController.signal.aborted) return undefined;
							if (!audioDownload.ok) {
								console.error(`DL Stats: ${JSON.stringify(audioDownload.parts)}\n`);
								dlFailed = true;
							} else {
								audioDownloaded = true;
							}
						}

						if (routing.offline && !(await releaseGlobalSessions())) return undefined;

						//Handle Decryption if needed
						if (
							((videoDownloaded && (chosenVideoSegments.pssh_wvd || chosenVideoSegments.pssh_prd)) || (audioDownloaded && (chosenAudioSegments.pssh_wvd || chosenAudioSegments.pssh_prd))) &&
							(videoDownloaded || audioDownloaded) &&
							!dlFailed
						) {
							console.info('Decryption Needed, attempting to decrypt');
							if (this.cfg.bin.mp4decrypt || this.cfg.bin.shaka) {
								let commandBaseVideo = `--show-progress ${encryptionKeysVideo?.map((kb) => `--key ${kb.kid}:${kb.key}`).join(' ')} `;
								let commandBaseAudio = `--show-progress ${encryptionKeysAudio?.map((kb) => `--key ${kb.kid}:${kb.key}`).join(' ')} `;
								let commandVideo = commandBaseVideo + `"${tempTsFile}.video.enc.m4s" "${tempTsFile}.video.m4s"`;
								let commandAudio = commandBaseAudio + `"${tempTsFile}.audio.enc.m4s" "${tempTsFile}.audio.m4s"`;

								if (this.cfg.bin.shaka) {
									commandBaseVideo = ` --enable_raw_key_decryption ${encryptionKeysVideo && encryptionKeysVideo.length > 0 ? `--keys "${encryptionKeysVideo.map((kb, i) => `label=KEY${i + 1}:key_id=${kb.kid}:key=${kb.key}`).join(',')}"` : ''}`;
									commandBaseAudio = ` --enable_raw_key_decryption ${encryptionKeysAudio && encryptionKeysAudio.length > 0 ? `--keys "${encryptionKeysAudio.map((kb, i) => `label=KEY${i + 1}:key_id=${kb.kid}:key=${kb.key}`).join(',')}"` : ''}`;
									commandVideo = `input="${tempTsFile}.video.enc.m4s",stream=video,output="${tempTsFile}.video.m4s"` + commandBaseVideo;
									commandAudio = `input="${tempTsFile}.audio.enc.m4s",stream=audio,output="${tempTsFile}.audio.m4s"` + commandBaseAudio;
								}

								if (videoDownloaded) {
									console.info('Started decrypting video,', this.cfg.bin.shaka ? 'using shaka' : 'using mp4decrypt');
									const decryptVideo = Helper.exec(
										this.cfg.bin.shaka ? 'shaka-packager' : 'mp4decrypt',
										this.cfg.bin.shaka ? `"${this.cfg.bin.shaka}"` : `"${this.cfg.bin.mp4decrypt}"`,
										commandVideo
									);
									if (!decryptVideo.isOk) {
										console.error(decryptVideo.err);
										console.error(`Decryption failed with exit code ${decryptVideo.err.code}`);
										if (this.cfg.bin.shaka) {
											console.error(
												`Downgrade to Shaka-Packager v2.6.1 (https://github.com/shaka-project/shaka-packager/releases/tag/v2.6.1) and try again`
											);
										}
										fs.renameSync(`${tempTsFile}.video.enc.m4s`, `${tsFile}.video.enc.m4s`);
										return undefined;
									} else {
										console.info('Decryption done for video');
										if (!options.nocleanup) {
											fs.unlinkSync(`${tempTsFile}.video.enc.m4s`);
										}
										fs.copyFileSync(`${tempTsFile}.video.m4s`, `${tsFile}.video.m4s`);
										fs.unlinkSync(`${tempTsFile}.video.m4s`);
										files.push({
											type: 'Video',
											layout: 'split',
											path: `${tsFile}.video.m4s`,
											lang: lang,
											isPrimary: isPrimary
										});
									}
								}

								if (audioDownloaded) {
									console.info('Started decrypting audio,', this.cfg.bin.shaka ? 'using shaka' : 'using mp4decrypt');
									const decryptAudio = Helper.exec(
										this.cfg.bin.shaka ? 'shaka-packager' : 'mp4decrypt',
										this.cfg.bin.shaka ? `"${this.cfg.bin.shaka}"` : `"${this.cfg.bin.mp4decrypt}"`,
										commandAudio
									);
									if (!decryptAudio.isOk) {
										console.error(decryptAudio.err);
										console.error(`Decryption failed with exit code ${decryptAudio.err.code}`);
										if (this.cfg.bin.shaka) {
											console.error(
												`Downgrade to Shaka-Packager v2.6.1 (https://github.com/shaka-project/shaka-packager/releases/tag/v2.6.1) and try again`
											);
										}
										fs.renameSync(`${tempTsFile}.audio.enc.m4s`, `${tsFile}.audio.enc.m4s`);
										return undefined;
									} else {
										if (!options.nocleanup) {
											fs.unlinkSync(`${tempTsFile}.audio.enc.m4s`);
										}
										fs.copyFileSync(`${tempTsFile}.audio.m4s`, `${tsFile}.audio.m4s`);
										fs.unlinkSync(`${tempTsFile}.audio.m4s`);
										files.push({
											type: 'Audio',
											muxLang: langsData.languages.find((item) => item.cr_locale === currentVersion?.audio_locale) ?? mMeta.lang,
											path: `${tsFile}.audio.m4s`,
											lang: lang,
											isPrimary: isPrimary
										});
										console.info('Decryption done for audio');
									}
								}
							} else {
								console.warn('mp4decrypt/shaka not found, files need decryption. Decryption Keys:', encryptionKeysVideo, encryptionKeysAudio);
							}
						} else if (dlFailed) {
							console.error('Download failed, skipping decryption');
						} else {
							if (videoDownloaded) {
								files.push({
									type: 'Video',
									layout: 'split',
									path: `${tsFile}.video.m4s`,
									lang: lang,
									isPrimary: isPrimary
								});
							}
							if (audioDownloaded) {
								files.push({
									type: 'Audio',
									muxLang: langsData.languages.find((item) => item.cr_locale === currentVersion?.audio_locale) ?? mMeta.lang,
									path: `${tsFile}.audio.m4s`,
									lang: lang,
									isPrimary: isPrimary
								});
							}
						}
					} else if (globalPass) {
						if (globalPass.kind === 'video') globalPass.selectionLost = true;
						return undefined;
					} else if (options.dryRun && videoFormat === 'HLS') {
						const master = sharedMaster!;
						const { servers: plServerList, server: plSelectedServer, qualities: plQuality } = master;
						const selectedQuality = videoVariant;
						if (retainedQuality && !selectedQuality) { console.error(`The returned HLS master has no ${retainedQuality.height}p quality.`); return undefined; }
						if (options.q > plQuality.length) console.warn(`The requested quality of ${options.q} is greater than the maximum ${plQuality.length}. Using the maximum.`);
						const quality = selectedQuality ? plQuality.indexOf(selectedQuality) + 1 : 0;
						const selectedQualityText = selectedQuality ? `${selectedQuality.str} [Current M] [V:${vcurStream.audio_lang || 'und'}]` : '';
						const selPlUrl = selectedQuality?.uri ?? '';
						console.info(`Servers available:\n\t${plServerList.join('\n\t')}`);
						const selectedIndex = selectedQuality && selPlUrl !== '' && !options.novids && !skipMain ? quality - 1 : undefined;
						if (selectionFallbackReason) {
							if (selectedIndex !== undefined) console.info(formatVideoQualityRow(quality, selectedQualityText, 'Re-selected'));
						} else {
							console.info(
								`Available qualities:\n${formatGroupedVideoQualities(
									plQuality.map((a) => ({ height: a.RESOLUTION?.height, text: `${a.str} [Current M] [V:${vcurStream.audio_lang || 'und'}]`, family: 'Current' as const, bandwidth: a.bandwidth })),
									selectedIndex,
									{ compact: !options.qall }
								)}`
							);
						}

						if (selectedQuality && selPlUrl) {
							if (needHlsVideo) variables.push(
								{
									name: 'height',
									type: 'number',
									replaceWith: selectedQuality.RESOLUTION?.height ?? 0
								},
								{
									name: 'width',
									type: 'number',
									replaceWith: selectedQuality.RESOLUTION?.width ?? 0
								}
							);
							const lang = langsData.languages.find((a) => a.code === vcurStream?.audio_lang);
							if (!lang) {
								console.error(`Unable to find language for code ${vcurStream.audio_lang}`);
								return;
							}
							if (selectedIndex !== undefined) {
								console.info(`Selected quality: ${selectedQuality.dim} [Current M] [V:${vcurStream.audio_lang || 'und'}] @ ${plSelectedServer}`);
								console.info('Stream URL:', selPlUrl);
								if (!lockEpisodeVideo(episode, {
									guid: sourceGuid, format: 'HLS', family: 'Current', identity: hlsVideoIdentity(selectedQuality), owner: playbackOwnerIdentity(videoAuth),
									height: selectedQuality.RESOLUTION?.height ?? 0, bandwidth: selectedQuality.bandwidth
								})) return undefined;
								previewTracks.push({ kind: 'video', url: selPlUrl, owner: videoAuth });
							}
							let dashAudioSegments: readonly PreviewSegment[] | undefined;
							if (!options.noaudio) {
								if (hlsAudioPreview) {
									addHlsAudioPreview();
								} else if (audioFormat === 'DASH') {
									const audioUserAgent = this.mediaUserAgent(audioManifestOwner);
									const playlists = await parse(astreamPlaylistBody, audioLanguage, acurStream.url.match(/.*\.urlset\//)?.[0], { request: this.req, audioOnly: true, manifestUrl: acurStream.url, userAgent: audioUserAgent, preserveTrackProtection: true, ...dashAudioParseOptions });
									const audio = dashAudioQualities(playlists, options.x, videoDashRoute || audioDashRoute ? 0 : options.q);
									audioTrace?.selection(audio);
									if (!audio.audios.length && audioGuard?.reportConflict()) return undefined;
									if (requestedDashAudio && !audio.audios.length) {
										console.error(`The selected DASH manifest has no ${requestedDashAudio.name} audio rendition.`);
										return undefined;
									}
									const selectedAudio = audio.audios[audio.selected];
									if (selectedAudio && !hasUsableDashProtection(selectedAudio, protectionSystem)) {
										console.error('No compatible PSSH for the selected audio.');
										return undefined;
									}
									dashAudioSegments = selectedAudio?.segments;
									console.info(audio.audios.length ? formatDashAudioQualities(audio, acurStream.audio_lang, true) : 'Audio: the selected DASH manifest contains no usable audio renditions.');
								} else {
									console.warn('Audio: unsupported manifest format.');
								}
							}
							if (!(await previewMediaSegments(undefined, dashAudioSegments))) return undefined;
							if (!options.novids) dlVideoOnce = true;
							break mediaSelection;
						} else {
							console.error('Quality not selected!\n');
							dlFailed = true;
						}
					} else {
						console.error('Unrecognized playback manifest for the selected tracks.');
						return undefined;
					}
				}
			}

			if (offlineSignal?.aborted || (episode && dlFailed)) return undefined;
			if (!dlFailed && (options.dryRun || (options.novids && options.noaudio))) fileName = names().base;
			if (!options.dryRun && globalPass && !(await releaseGlobalSessions())) return undefined;
			const sidecars: Sidecars = { mMeta, compiledChapters, chapterLanguage: vcurStream?.audio_lang, meta: pbData.meta, subtitleOwner: audioStream ? audioAuth : videoAuth };
			if (mediaOrder !== medias.data && mediaIndex === 0) {
				deferred = sidecars;
				continue;
			}
			// The winning input may be acquired early. Drain subtitles and chapters in the requested dub order.
			const ready = [sidecars];
			if (deferred && medias.data[mediaIndex] === winner) {
				ready.push(deferred);
				deferred = undefined;
			}
			for (const { mMeta, compiledChapters, chapterLanguage, meta, subtitleOwner } of ready) {
			if (options.dryRun) {
				if (!dlFailed && !options.nosubs && !options.skipsubs && options.hslang === 'none' && options.dlsubs?.length) {
					for (const track of this.subtitleTracks(meta, options.CC !== false)) {
						if (!track.url || !wantsSubtitle(track.locale.locale)) continue;
						if (previewedSubtitles.some((seen) => (seen.locale.cr_locale === track.locale.cr_locale || seen.locale.locale === track.locale.locale) && seen.isCC === track.isCC && seen.isSigns === track.isSigns)) continue;
						previewedSubtitles.push(track);
						const kind = subtitleKind(track.isCC, track.isSigns);
						console.info(`${kind} URL (${track.locale.locale}):`, track.url);
						logSubtitleDownload(kind, track.locale.locale);
						logDownloadSkipped();
						if (track.format === 'vtt' && !options.noASSConv) previewConvertedSubtitle = true;
					}
				}
				continue;
			}
			if (offlineSignal?.aborted) return undefined;

			if (compiledChapters.length > 0) {
				try {
					fileName ??= names().base;
					const outFile = mMeta.lang ? trackName(mMeta.lang) : names().track(String(mMeta.lang));
					tsFile = path.isAbsolute(outFile as string) ? outFile : path.join(this.cfg.dir.content, outFile);
					const dirName = path.dirname(tsFile);
					if (!fs.existsSync(dirName)) {
						fs.mkdirSync(dirName, { recursive: true });
					}
					const lang = langsData.languages.find((a) => a.code === chapterLanguage);
					if (!lang) {
						console.error(`Unable to find language for code ${chapterLanguage}`);
						return;
					}
					fs.writeFileSync(`${tsFile}.txt`, compiledChapters.join('\r\n'));
					files.push({
						path: `${tsFile}.txt`,
						lang: lang,
						type: 'Chapters'
					});
				} catch {
					console.error('Failed to write chapter file');
				}
			}

			if (options.dlsubs.indexOf('all') > -1) {
				options.dlsubs = ['all'];
			}

			if (options.hslang != 'none') {
				options.skipsubs = true;
			}

			if (options.nosubs) {
				options.skipsubs = true;
			}

				if (!options.skipsubs && options.dlsubs.indexOf('none') == -1) {
					let subtitleAuthChecked = false;
				if (
					(meta.subtitles && Object.values(meta.subtitles).length) ||
					(meta.closed_captions && Object.values(meta.closed_captions).length > 0)
				) {
					const subsArr = this.subtitleTracks(meta, options.CC !== false);
					for (const subsIndex in subsArr) {
						if (offlineSignal?.aborted) return undefined;
						const subsItem = subsArr[subsIndex];
						const langItem = subsItem.locale;
						const sxData: Partial<sxItem> = {};
						sxData.language = langItem;
						const isSigns = subsItem.isSigns;
						const isCC = subsItem.isCC;
						sxData.file = langsData.subsFile(fileName as string, subsIndex, langItem, isCC, options.ccTag, isSigns, subsItem.format);
						if (path.isAbsolute(sxData.file)) {
							sxData.path = sxData.file;
						} else {
							sxData.path = path.join(this.cfg.dir.content, sxData.file);
						}
						const dirName = path.dirname(sxData.path);
						if (!fs.existsSync(dirName)) {
							fs.mkdirSync(dirName, { recursive: true });
						}
						if (
							files.some(
								(a) =>
									a.type === 'Subtitle' &&
									(a.language.cr_locale == langItem.cr_locale || a.language.locale == langItem.locale) &&
									a.cc === isCC &&
									a.signs === isSigns
							)
						)
							continue;
						if (wantsSubtitle(langItem.locale) && subsItem?.url) {
							if (!subtitleAuthChecked || !this.sessionIsCurrent(subtitleOwner.session)) {
								if (!(await verifyOwner(subtitleOwner, 'Subtitle metadata'))) return undefined;
								subtitleAuthChecked = true;
							}
							logSubtitleDownload(subtitleKind(isCC, isSigns), langItem.locale);
							const subsAssReq = await this.req.getData(subsItem.url, {
								headers: { 'User-Agent': (subtitleUserAgent ??= this.subtitleUserAgent()) },
								signal: offlineSignal
							});
							if (offlineSignal?.aborted) return undefined;
							if (subsAssReq.ok && subsAssReq.res) {
								let sBody = await subsAssReq.res.text();
								if (offlineSignal?.aborted) return undefined;

								if (subsItem.format === 'vtt') {
									if (!options.noASSConv) {
										const chosenFontSize = options.originalFontSize ? undefined : options.fontSize;
										if (!options.originalFontSize) sBody = sBody.replace(/( font-size:.+?;)/g, '').replace(/(font-size:.+?;)/g, '');
										sBody = vtt2ass(undefined, chosenFontSize, sBody, '', undefined, options.fontName);
										sxData.file = sxData.file.replace(/\.vtt$/i, '.ass');
										sxData.path = sxData.path.replace(/\.vtt$/i, '.ass');
									} else {
										// Yeah, whatever
										sxData.fonts = [];
									}
								}

								if (!options.noASSConv || subsItem.format !== 'vtt') {
									// Extract PlayRes
									const mX = sBody.match(/^PlayResX:\s*(\d+)/m);
									const mY = sBody.match(/^PlayResY:\s*(\d+)/m);
									let playResX = Number(mX?.[1]);
									let playResY = Number(mY?.[1]);

									// Fix for Crunchyroll CCC SRT ASS
									if (sBody.includes('www.closedcaptionconverter.com') && options.srtAssFix && !options.noSubFix) {
										playResX = 640;
										playResY = 360;

										// Fix invalid Dialogue and remove PlayDepth
										sBody = sBody.replace(/,,,,25.00,,/g, ',,0,0,0,,').replace('PlayDepth: 0\n', '');

										// Fix fonts
										switch (langItem.cr_locale) {
											case 'de-DE':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Arial,23,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,${align},0,0,20,1`;
													}
												);
												break;
											case 'id-ID':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Arial,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H7F404040,-1,0,0,0,100,100,0,0,1,2,1,${align},0020,0020,0022,0`;
													}
												);
												break;
											case 'hi-IN':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Mangal,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,${align},0010,0010,0018,0`;
													}
												);
												break;
											case 'ta-IN':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Noto Sans Tamil,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,${align},0010,0010,0018,0`;
													}
												);
												break;
											case 'te-IN':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Noto Sans Telugu,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,${align},0010,0010,0018,0`;
													}
												);
												break;
											case 'vi-VN':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Arial Unicode MS,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H7F404040,-1,0,0,0,100,100,0,0,1,2,1,${align},0020,0020,0022,0`;
													}
												);
												break;
											case 'ms-MY':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Arial,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H7F404040,-1,0,0,0,100,100,0,0,1,2,1,${align},0020,0020,0022,0`;
													}
												);
												break;
											case 'th-TH':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Noto Sans Thai,30,&H00FFFFFF,&H0000FFFF,&H00000000,&H7F404040,-1,0,0,0,100,100,0,0,1,2,1,${align},0020,0020,0022,0`;
													}
												);
												break;
											case 'zh-CN':
											case 'zh-HK':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Arial Unicode MS,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H7F404040,-1,0,0,0,100,100,0,0,1,2,1,${align},0020,0020,0022,0`;
													}
												);
												break;
											case 'ru-RU':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Tahoma,22,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,2,1,${align},0010,0010,0025,204`;
													}
												);
												break;
											case 'it-IT':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Trebuchet MS,22,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,${align},0010,0010,0015,1`;
													}
												);
												break;
											case 'ar-SA':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Adobe Arabic,26,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,1,0,${align},0010,0010,0018,0`;
													}
												);
												break;
											case 'fr-FR':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Trebuchet MS,22,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,1,1,${align},0002,0002,0025,1`;
													}
												);
												break;
											case 'pt-BR':
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Trebuchet MS,22,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,1,${align},0040,0040,0015,0`;
													}
												);
												break;
											default:
												sBody = sBody.replace(
													/^Style:\s*([^,]+),[^,]+\s*,\s*[\d.]+(?:,[^,]+){15},(\d+)(?:,[^,]+){3},(\d+)$/gm,
													(match, name, align) => {
														return `Style: ${name},Trebuchet MS,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,${align},0010,0010,0018,0`;
													}
												);
												break;
										}

										const lines = sBody.split('\n');

										// Add PlayResX, PlayResY, Timer and WrapStyle
										const idx = lines.findIndex((l) => l.trim() === '[Script Info]');
										if (idx !== -1) {
											const hasPlayResX = lines.some((l) => l.match(/^PlayResX:/));
											const hasPlayResY = lines.some((l) => l.match(/^PlayResY:/));
											const hasTimer = lines.some((l) => l.match(/^Timer:/));
											const hasWrapStyle = lines.some((l) => l.match(/^WrapStyle:/));

											const toInsert = [`SubtitleLanguage: ${langItem.name}`];

											if (!hasPlayResX) toInsert.push(`PlayResX: ${playResX}`);
											if (!hasPlayResY) toInsert.push(`PlayResY: ${playResY}`);
											if (!hasTimer) toInsert.push('Timer: 0.0000');
											if (!hasWrapStyle) toInsert.push('WrapStyle: 0');

											lines.splice(idx + 3, 0, ...toInsert);
										}

										sBody = lines.join('\n');
									}

									if (!options.noSubFix) {
										// LayoutRes Fix
										if (options.layoutResFix && !sBody.includes('LayoutResX') && !sBody.includes('LayoutResY')) {
											sBody = sBody.replace(/^(PlayResY:\s*\d+)/m, `$1\nLayoutResX: ${playResX}\nLayoutResY: ${playResY}`);
										}

										// ScaleBorderAndShadow Fix (True and doesn't exist)
										if (options.scaledBorderAndShadowFix && !sBody.includes('ScaledBorderAndShadow')) {
											sBody = sBody.replace(/^(WrapStyle:.*)$/m, `$1\nScaledBorderAndShadow: ${options.scaledBorderAndShadow}`);
										}

										// ScaleBorderAndShadow Fix (True and exists)
										if (options.scaledBorderAndShadowFix && sBody.includes('ScaledBorderAndShadow')) {
											sBody = sBody.replace(/ScaledBorderAndShadow:\s*(yes|no)/, `ScaledBorderAndShadow: ${options.scaledBorderAndShadow}`);
										}

										// Fix VLC wrong parsing if URL not avaiable
										if (options.originalScriptFix) {
											sBody = sBody.replace(/^Original Script:.*$/gm, 'Original Script: Crunchyroll');
										}

										// Remove All Comments
										sBody = sBody.replace(/^[ \t]*;.*\r?\n?/gm, '');

										// Remove Aegisub Project Garbage
										sBody = sBody.replace(/\[Aegisub Project Garbage\][\s\S]*?(?:\r?\n(?=\[)|$)/, '');

										// Remove YCbCr
										sBody = sBody.replace(/^[ \t]*YCbCr Matrix:\s*.*\r?\n?/m, '');

										// Make sure no Dialogue timestamp goes over video length
										if (options.subtitleTimestampFix && mMeta?.durationMs && mMeta.durationMs > 15000) {
											const lines = sBody.split('\n');
											const newLines: string[] = [];
											const durationS = mMeta.durationMs / 1000;

											const toSec = (t: string) => {
												const [h, m, s] = t.replace(',', '.').split(/[:.]/).map(Number);
												return h * 3600 + m * 60 + s;
											};

											for (let line of lines) {
												if (line.startsWith('Dialogue:')) {
													const parts = line.split(',');
													const start = parts[1];
													const end = parts[2];

													const s = toSec(start);
													const e = toSec(end);

													// If start time is longer than durationS skip the subtitle line completely
													if (s > durationS) continue;

													// If only end time is longer than durationS short it down
													if (e > durationS) {
														const h = String(Math.floor(durationS / 3600));
														const m = String(Math.floor((durationS % 3600) / 60)).padStart(2, '0');
														const sec = (durationS % 60).toFixed(2).padStart(5, '0');
														parts[2] = `${h}:${m}:${sec}`;
														line = parts.join(',');
													}
												}

												newLines.push(line);
											}

											sBody = newLines.join('\n');
										}

										// Force outline thickness for ru-RU: if the 17th field (Outline) equals 2.6 → 2
										if (langItem.cr_locale === 'ru-RU') {
											sBody = sBody.replace(/^[ \t]*(Style:\s*[^,\n]*(?:,[^,\n]*){15}),\s*2(?:[.,]6(?:0+)?)?(\s*,)/gm, '$1,2$2');
										}
									}

									sxData.title = langItem.language;
									sxData.fonts = fontsData.assFonts(sBody) as Font[];
								}
								fs.writeFileSync(sxData.path, sBody);
								console.info(`Subtitle downloaded: ${sxData.file}`);
								files.push({
									type: 'Subtitle',
									...(sxData as sxItem),
									cc: isCC,
									signs: isSigns
								});
							} else {
								console.warn(`Failed to download subtitle: ${sxData.file}`);
								options.subdlfailed = true;
							}
						}
					}
				} else {
					console.warn("Can't find urls for subtitles!");
					options.subdlfailed = true;
				}
			}

			if (offlineSignal) {
				try { await defaultDiscoveryClock.sleep(options.waittime, offlineSignal); }
				catch { return undefined; }
			} else await this.sleep(options.waittime);
			}
			} finally {
				if (episode) {
					for (let i = firstOutput; i < files.length; i++) {
						const file = files[i];
						if (file.type === 'Video' || file.type === 'Audio') file.sourceGuid ??= sourceGuid;
					}
				}
				if ((routing.offline || recoveryBudget) && !(await releaseGlobalSessions())) { queueCleanupFailed = true; dlFailed = true; }
				if (!recoveryBudget && (options.dryRun || globalPass || terminalPlayback429)) {
					if (!(await releaseGlobalSessions())) dlFailed = true;
				}
			}
		}
		if (offlineSignal?.aborted) return undefined;
		const previewFont = options.dryRun && !dlFailed && previewConvertedSubtitle ? (options.fontName as Font | undefined) : undefined;
		if (previewFont) console.info('Selected subtitle font:', previewFont);
		return {
			error: dlFailed,
			...(previewFont ? { previewFont } : {}),
			data: files,
			fileName: fileName ? (path.isAbsolute(fileName) ? fileName : path.join(this.cfg.dir.content, fileName)) || './unknown' : './unknown'
		};
	}

	public async muxStreams(data: EpisodeMedia[], options: CrunchyMuxOptions & { lockedVideo?: EpisodeMedia }, signal?: AbortSignal): Promise<boolean> {
		this.cfg.bin = await yamlCfg.loadBinCfg();
		if (signal?.aborted) return false;
		if (options.novids || data.filter((a) => a.type === 'Video').length === 0) {
			if (options.novids && options.noaudio && !options.nocleanup && !options.dryRun && !options.skipmux && !options.subdlfailed) {
				for (const chapterPath of new Set(data.filter((item) => item.type === 'Chapters').map((item) => item.path))) {
					try {
						fs.unlinkSync(chapterPath);
					} catch {
						console.warn(`Failed to remove chapter file: ${chapterPath}`);
					}
				}
			}
			if (options.novids) console.info(`Skip muxing since no vids are downloaded ${skipReason(options, 'novids')}`);
			else console.warn('No downloaded video available for muxing.');
			return true;
		}
		if (options.subdlfailed && options.skipMuxOnSubFail) {
			console.info(`Skip muxing since some subtitles failed to download ${skipReason(options, 'skipMuxOnSubFail')}`);
			return true;
		}
		const bin = Merger.checkMerger(this.cfg.bin, options.mp4, options.forceMuxer);
		const muxerPath = bin.MKVmerge || bin.FFmpeg;
		if (!muxerPath) {
			console.error('Unable to mux files: no supported muxer is available.');
			return false;
		}
		const subtitles = data.filter((item) => item.type === 'Subtitle');
		if (!options.dryRun && options.skipSubMux && subtitles.length) {
			console.info(`Downloaded subtitles will not be muxed. They will stay as separate files. ${skipReason(options, 'skipSubMux')}`);
		}
		if (!options.dryRun && !options.skipmux && !options.skipSubMux && !options.mp4) {
			const requiredFonts = subtitles.flatMap((item) => item.fonts);
			if (requiredFonts.length) await this.getFonts(false, requiredFonts, signal);
		}
		if (signal?.aborted) return false;
		const hasAudioStreams = data.some((item) => item.type === 'Audio' && !item.embeddedAudio);
		const onlyVid: MergerInput[] = [],
			onlyAudio: MergerInput[] = [],
			videoAndAudio: MergerInput[] = [];
		let lockedVideo: MergerInput | undefined;
		for (const [sourceIndex, item] of data.entries()) {
			if (item.type !== 'Audio' && item.type !== 'Video') continue;
			const input: MergerInput = { lang: item.lang, orderLang: item.muxLang, path: item.path };
			if (item.type === 'Audio' && !item.embeddedAudio) {
				onlyAudio.push(input);
				continue;
			}
			input.sourceIndex = sourceIndex;
			if (item.type === 'Video' && item === options.lockedVideo && !item.embeddedAudio) lockedVideo = input;
			if (item.type === 'Video' && (item.layout === 'split' || (item.layout === undefined && hasAudioStreams))) onlyVid.push(input);
			else {
				if (options.lockedVideo) input.isPrimary = item.isPrimary;
				videoAndAudio.push(input);
			}
		}
		if (options.lockedVideo && !lockedVideo) {
			console.error('The selected video is missing from the mux inputs.');
			return false;
		}
		const merger = new Merger({
			onlyVid,
			onlyAudio,
			videoAndAudio,
			lockedVideo,
			skipSubMux: options.skipSubMux,
			output: `${options.output}.${options.mp4 ? 'mp4' : 'mkv'}`,
			subtitles: subtitles.map((a): SubtitleInput => {
				return {
					file: a.path,
					language: a.language,
					closedCaption: a.cc,
					signs: a.signs
				};
			}),
			simul: false,
			keepAllVideos: options.keepAllVideos,
			fonts: Merger.makeFontsList(this.cfg.dir.fonts, subtitles),
			trackOrder: { languages: options.muxAudioLanguages ?? [], allDubs: !!options.allDubs, noaudio: !!options.noaudio },
			chapters: data
				.filter((a) => a.type === 'Chapters')
				.map((a): MergerInput => {
					return {
						path: a.path,
						lang: a.lang
					};
				}),
			videoTitle: options.videoTitle,
			options: {
				ffmpeg: options.ffmpegOptions,
				mkvmerge: options.mkvmergeOptions
			},
			defaults: {
				audio: options.defaultAudio,
				sub: options.defaultSub
			},
			ccTag: options.ccTag
		});
		const mixedWithSeparateAudio = hasAudioStreams && videoAndAudio.length > 0;
		if (options.syncTiming && !mixedWithSeparateAudio) {
			await merger.createDelays();
		}
		if (signal?.aborted) return false;
		const merged = await merger.merge(bin.MKVmerge ? 'mkvmerge' : 'ffmpeg', muxerPath);
		// The muxer runs synchronously. Give pending cancellation handlers a turn before cleanup.
		if (signal) await new Promise<void>((resolve) => setImmediate(resolve));
		if (!merged || signal?.aborted) return false;
		if (!options.nocleanup) merger.cleanUp();
		return true;
	}

	private async readLanguageCatalogue<T>(path: string, auth: FetchParams): Promise<T[] | undefined> {
		const query = new URLSearchParams({ force_locale: '', preferred_audio_language: 'ja-JP', locale: this.locale });
		const result = await this.req.getData(`${api.content_cms}/${path}?${query}`, {
			...auth,
			quietDebug: true,
			redirect: 'manual',
			signal: AbortSignal.timeout(15_000)
		});
		const response = result.res ?? result.error?.res;
		if (!result.ok || !response?.ok) {
			console.error(`Crunchyroll catalogue request failed${response ? ` (HTTP ${response.status})` : ''}.`);
			return;
		}
		const page = (await response.json().catch(() => undefined)) as { data?: T[]; total?: number } | undefined;
		if (!Array.isArray(page?.data) || (typeof page.total === 'number' && page.total > page.data.length)) {
			console.error('Crunchyroll catalogue returned incomplete episode metadata.');
			return;
		}
		return page.data;
	}

	private async checkLanguages(options: ReturnType<typeof yargs.appArgv>): Promise<boolean> {
		const { s, series, e, all, but, offlineLic } = options;
		const selector = parseSelect(e ?? '');
		const validId = (value: string) => /^[0-9A-Z]{9,}$/.test(value);
		if ((s && !validId(s)) || (series && !validId(series)) || (!s && !series && (!selector.values.length || selector.values.some((value) => !validId(value))))) {
			console.error('Use --checklangs with -s SEASON_ID, --srz SERIES_ID or -e CONTENT_ID.');
			return false;
		}
		let auth: FetchParams;
		if (offlineLic) {
			const routing = await this.resolvePlaybackRouting({ ...options, novids: false, noaudio: false });
			if (!routing) return false;
			auth = this.playbackHeaders(routing.video);
		} else {
			if (!(await this.refreshToken(true, true))) return false;
			auth = { headers: { Authorization: `Bearer ${this.token.access_token}`, ...this.deviceHeaders() } };
		}
		const wanted = (keys: string[]) => all || !e || selector.isSelected(keys) !== !!but;
		let shown = 0;
		let complete = true;
		const print = (heading: string, items: CrunchyLanguageMetadata[]) => {
			const dubs = [
				...new Set(
					items
						.flatMap((item) => [item.audio_locale, ...(item.versions ?? []).map((version) => version.audio_locale)])
						.filter((locale): locale is string => Boolean(locale))
				)
			];
			const subs = [...new Set(items.flatMap((item) => item.subtitle_locales ?? []).filter(Boolean))];
			console.info(heading);
			if (offlineLic) {
				const count = items.filter((item) => item.available_offline === true).length;
				const availability = count > 0 ? 'Advertised' : items.every((item) => item.available_offline === false) ? 'Unavailable' : 'Unreported';
				console.info(`  Offline availability: ${availability}`);
			}
			const qualifier = offlineLic ? ' (catalogue)' : '';
			const subtitleStatus = items.every((item) => Array.isArray(item.subtitle_locales)) ? 'None advertised' : 'Unreported';
			console.info(`    - Versions${qualifier}: ${langsData.compactCrunchyDubTags(dubs) || 'Unreported'}`);
			console.info(`    - Subtitles${qualifier}: ${langsData.compactLanguageTags(subs) || subtitleStatus}`);
			shown++;
		};
		if (series) {
			const result = await this.listSeriesID(series, options, auth);
			if (result.incomplete) return false;
			for (const [key, { items }] of Object.entries(result.data)) {
				const first = items[0];
				const ordinal = key.startsWith('E') ? key.slice(1) : key;
				const number = options.absolute ? String(first.episode_number ?? first.episode ?? ordinal) : ordinal;
				if (wanted([number, ...items.flatMap((item) => [item.id, ...(item.versions ?? []).map((version) => version.guid)])]))
					print(`[${key}] [E:${first.id}] ${first.title}`, items);
			}
		} else if (s) {
			const episodes = await this.readLanguageCatalogue<CrunchyEpisode>(`seasons/${encodeURIComponent(s)}/episodes`, auth);
			if (!episodes) return false;
			const labels = { ep: [] as number[], sp: 0 };
			for (const item of episodes) {
				const number = nextSeasonSelector(item.episode, options.numbers, labels);
				if (wanted([number, item.id, ...(item.versions ?? []).map((version) => version.guid)])) print(`[${number}] [E:${item.id}] ${item.title}`, [item]);
			}
		} else {
			const ids = [...new Set(selector.values)];
			for (let i = 0; i < ids.length; i += 25) {
				const batch = ids.slice(i, i + 25);
				const objects = await this.readLanguageCatalogue<AndroidObject>(`objects/${batch.map(encodeURIComponent).join(',')}`, auth);
				if (!objects) return false;
				const byId = new Map(objects.map((item) => [item.id, item]));
				for (const id of batch) {
					const item = byId.get(id);
					const metadata = item?.episode_metadata ?? item?.movie_metadata ?? item?.movie_listing_metadata;
					if (!item || !metadata) {
						console.error(`Crunchyroll content ${id} did not return episode or movie metadata.`);
						complete = false;
						continue;
					}
					const kind = item.episode_metadata ? 'E' : item.movie_metadata ? 'M' : 'F';
					print(`[${kind}:${id}] ${item.title}`, [metadata]);
				}
			}
		}
		if (!shown) console.error('No Crunchyroll episodes or movies matched the selection.');
		return shown > 0 && complete;
	}

	public async listSeriesID(
		id: string,
		data?: CrunchyMultiDownload,
		catalogueAuth?: FetchParams
	): Promise<{
		list: Episode[];
		data: Record<
			string,
			{
				items: CrunchyEpisode[];
				langs: langsData.LanguageItem[];
			}
		>;
		incomplete?: boolean;
	}> {
		if (!catalogueAuth && !(await this.refreshToken(true, true))) return { data: {}, list: [] };
		let serieshasversions = true;
		const parsed = catalogueAuth ? undefined : await this.parseSeriesById(id);
		const seasons = catalogueAuth
			? await this.readLanguageCatalogue<SeriesSearchItem>(`series/${encodeURIComponent(id)}/seasons`, catalogueAuth)
			: parsed && Object.values(this.parseSeriesResult(parsed)).flatMap((group) => Object.values(group));
		if (!seasons) return { data: {}, list: [], incomplete: true };
		const episodes: Record<
			string,
			{
				items: CrunchyEpisode[];
				langs: langsData.LanguageItem[];
			}
		> = {};
		const checkedSeasons = new Set<string>();
		for (const s of seasons) {
			if (data?.s && s.id !== data.s) continue;
			if (catalogueAuth && checkedSeasons.has(s.id)) continue;
			checkedSeasons.add(s.id);
			const rows = catalogueAuth
				? await this.readLanguageCatalogue<CrunchyEpisode>(`seasons/${encodeURIComponent(s.id)}/episodes`, catalogueAuth)
				: (await this.getSeasonDataById(s))?.data;
			if (catalogueAuth && !rows) return { data: {}, list: [], incomplete: true };
			rows?.forEach((episode) => {
				//TODO: Make sure the below code is ok
				//Prepare the episode array
				let item;
				const seasonIdentifier = s.identifier ? s.identifier.split('|')[1] : `S${episode.season_number}`;
				if (!Object.prototype.hasOwnProperty.call(episodes, `${seasonIdentifier}E${episode.episode || episode.episode_number}`)) {
					item = episodes[`${seasonIdentifier}E${episode.episode || episode.episode_number}`] = {
						items: [] as CrunchyEpisode[],
						langs: [] as langsData.LanguageItem[]
					};
				} else {
					item = episodes[`${seasonIdentifier}E${episode.episode || episode.episode_number}`];
				}
				if (catalogueAuth) {
					item.items.push(episode);
					return;
				}

				if (episode.versions) {
					//Iterate over episode versions for audio languages
					for (const version of episode.versions) {
						//Make sure there is only one of the same language
						if (!item.langs.find((a) => a?.cr_locale == version.audio_locale)) {
							//Push to arrays if there is no duplicates of the same language.
							item.items.push(episode);
							item.langs.push(langsData.languages.find((a) => a.cr_locale == version.audio_locale) as langsData.LanguageItem);
						}
					}
					//Sort audio tracks according to the order of languages passed to the 'dubLang' option
					const argv = yargs.appArgv(this.cfg.cli, process.env.isGUI === 'true', 'crunchy');
					if (!argv.allDubs) {
						item.langs.sort((a, b) => argv.dubLang.indexOf(a.code) - argv.dubLang.indexOf(b.code));
					}
				} else {
					//Episode didn't have versions, mark it as such to be logged.
					serieshasversions = false;
					//Make sure there is only one of the same language
					if (!item.langs.find((a) => a?.cr_locale == episode.audio_locale)) {
						//Push to arrays if there is no duplicates of the same language.
						item.items.push(episode);
						item.langs.push(langsData.languages.find((a) => a.cr_locale == episode.audio_locale) as langsData.LanguageItem);
					}
				}
			});
		}

		const itemIndexes = {
			sp: 1,
			no: 1
		};

		for (const key of Object.keys(episodes)) {
			const item = episodes[key];
			const isSpecial = !item.items[0].episode.match(/^\d+$/);
			episodes[`${isSpecial ? 'S' : 'E'}${itemIndexes[isSpecial ? 'sp' : 'no']}`] = item;
			if (isSpecial) itemIndexes.sp++;
			else itemIndexes.no++;
			delete episodes[key];
		}

		// Sort episodes to have specials at the end
		const specials = Object.entries(episodes).filter((a) => a[0].startsWith('S')),
			normal = Object.entries(episodes).filter((a) => a[0].startsWith('E')),
			sortedEpisodes = Object.fromEntries([...normal, ...specials]);
		if (catalogueAuth) return { data: sortedEpisodes, list: [] };

		for (const key of Object.keys(sortedEpisodes)) {
			const item = sortedEpisodes[key];
			const epNum = key.startsWith('E') ? `E${data?.absolute ? item.items[0].episode_number?.toString() || item.items[0].episode : key.slice(1)}` : key;
			console.info(`[${data?.absolute ? epNum : key}] [${item.items[0].upload_date ? new Date(item.items[0].upload_date).toISOString().slice(0, 10) : '0000-00-00'}] ${
				item.items.find((a) => !a.season_title.match(/\(\w+ Dub\)/))?.season_title ?? item.items[0].season_title.replace(/\(\w+ Dub\)/g, '').trimEnd()
			} - Season ${item.items[0].season_number} - ${item.items[0].title}
            \r\t- Versions: ${item.items
				.map((a, index) => {
					const language = item.langs[index];
					return `${a.is_premium_only ? '☆ ' : ''}${language ? langsData.crunchyDubDisplayTag(language) : 'Unknown'}`;
				})
				.join(', ')}
            \r\t- Subtitles: ${[...new Set(item.items.flatMap((a) => a.subtitle_locales ?? 'None'))].join(', ')}`);
		}

		if (!serieshasversions) {
			console.warn("Couldn't find versions on some episodes, fell back to old method.");
		}

		return {
			data: sortedEpisodes,
			list: Object.entries(sortedEpisodes).map(([key, value]) => {
				const images = (value.items[0].images?.thumbnail ?? [[{ source: '/notFound.png' }]])[0];
				const seconds = Math.floor(value.items[0].duration_ms / 1000);
				let epNum;
				if (data?.absolute) {
					epNum =
						value.items[0].episode_number !== null && value.items[0].episode_number !== undefined
							? value.items[0].episode_number.toString()
							: value.items[0].episode !== null && value.items[0].episode !== undefined
								? value.items[0].episode
								: key.startsWith('E')
									? key.slice(1)
									: key;
				} else {
					epNum = key.startsWith('E') ? key.slice(1) : key;
				}
				return {
					e: epNum,
					lang: value.langs.map((a) => a?.code),
					name: value.items[0].title,
					season: value.items[0].season_number.toString(),
					seriesTitle: value.items[0].series_title.replace(/\(\w+ Dub\)/g, '').trimEnd(),
					seasonTitle: value.items[0].season_title.replace(/\(\w+ Dub\)/g, '').trimEnd(),
					episode: value.items[0].episode_number?.toString() ?? value.items[0].episode ?? '?',
					id: value.items[0].season_id,
					img: images[Math.floor(images.length / 2)].source,
					description: value.items[0].description,
					time: `${Math.floor(seconds / 60)}:${seconds % 60}`
				};
			})
		};
	}

	public async downloadFromSeriesID(id: string, data: CrunchyMultiDownload): Promise<ResponseBase<CrunchyEpMeta[]>> {
		const { data: episodes } = await this.listSeriesID(id, data);
		console.info('');
		console.info('-'.repeat(30));
		console.info('');
		const selected = this.itemSelectMultiDub(episodes, data.dubLang, data.but, data.all, data.e, data.absolute, data.allDubs);
		for (const key of Object.keys(selected)) {
			const item = selected[key];
			console.info(
				`[S${item.season}E${item.episodeNumber}] - ${item.episodeTitle} [${item.data
					.map((a) => {
						return `✓ ${a.lang?.name || 'Unknown Language'}`;
					})
					.join(', ')}]`
			);
		}
		const value = Object.values(selected);
		if (!value.length) {
			let message = 'No episodes matched the selection.';
			if (!Object.keys(episodes).length) message = 'No episodes were available for this Crunchyroll series.';
			else if (data.absolute) message += ' With --absolute, AniDL uses Crunchyroll’s episode numbers. Omit --absolute to use AniDL’s series-wide index.';
			return { isOk: false, reason: new Error(message) };
		}
		return { isOk: true, value };
	}

	public itemSelectMultiDub(
		eps: Record<
			string,
			{
				items: CrunchyEpisode[];
				langs: langsData.LanguageItem[];
			}
		>,
		dubLang: string[],
		but?: boolean,
		all?: boolean,
		e?: string,
		absolute?: boolean,
		allDubs?: boolean
	) {
		const doEpsFilter = parseSelect(e as string);

		const ret: Record<string, CrunchyEpMeta> = {};

		for (const key of Object.keys(eps)) {
			const itemE = eps[key];
			itemE.items.forEach((item, index) => {
				item.hide_season_title = true;
				if (item.season_title == '' && item.series_title != '') {
					item.season_title = item.series_title;
					item.hide_season_title = false;
					item.hide_season_number = true;
				}
				if (item.season_title == '' && item.series_title == '') {
					item.season_title = 'NO_TITLE';
					item.series_title = 'NO_TITLE';
				}

				let epNum;
				if (absolute) {
					epNum =
						item.episode_number !== null && item.episode_number !== undefined
							? item.episode_number.toString()
							: item.episode !== null && item.episode !== undefined
								? item.episode
								: key.startsWith('E')
									? key.slice(1)
									: key;
				} else {
					epNum = key.startsWith('E') ? key.slice(1) : key;
				}

				// set data
				const images = (item.images?.thumbnail ?? [[{ source: '/notFound.png' }]])[0];
				const epMeta: CrunchyEpMeta = {
					data: [
						{
							mediaId: item.id,
							playback: item.playback,
							versions: item.versions,
							isSubbed: item.is_subbed,
							isDubbed: item.is_dubbed,
							durationMs: item.duration_ms ?? 0,
							durationMediaId: item.id
						}
					],
					seriesTitle: itemE.items.find((a) => !a.series_title.match(/\(\w+ Dub\)/))?.series_title ?? itemE.items[0].series_title.replace(/\(\w+ Dub\)/g, '').trimEnd(),
					seasonTitle: itemE.items.find((a) => !a.season_title.match(/\(\w+ Dub\)/))?.season_title ?? itemE.items[0].season_title.replace(/\(\w+ Dub\)/g, '').trimEnd(),
					episodeNumber: epNum,
					episodeTitle: item.title,
					seasonID: item.season_id,
					season: item.season_number,
					showID: item.series_id,
					e: epNum,
					image: images[Math.floor(images.length / 2)].source
				};
				if (item.__links__?.streams?.href) {
					epMeta.data[0].playback = item.__links__.streams.href;
					if (!item.playback) {
						item.playback = item.__links__.streams.href;
					}
				}
				if (item.streams_link) {
					epMeta.data[0].playback = item.streams_link;
					if (!item.playback) {
						item.playback = item.streams_link;
					}
				}

				if (item.playback && ((but && !doEpsFilter.isSelected([epNum, item.id])) || all || (doEpsFilter.isSelected([epNum, item.id]) && !but))) {
					if (Object.prototype.hasOwnProperty.call(ret, key)) {
						const epMe = ret[key];
						epMe.data.push({
							lang: itemE.langs[index],
							...epMeta.data[0]
						});
					} else {
						epMeta.data[0].lang = itemE.langs[index];
						ret[key] = {
							...epMeta
						};
					}
				}
				// show ep
				item.seq_id = epNum;
			});
		}
		for (const item of Object.values(ret)) this.applyDubSelection(item, dubLang, allDubs);
		return ret;
	}

	private applyDubSelection(item: CrunchyEpMeta, dubLang: string[], allDubs?: boolean): void {
		const matching = item.data.filter((entry) => entry.lang && (allDubs || dubLang.includes(entry.lang.code)));
		if (!allDubs) matching.sort((a, b) => dubLang.indexOf(a.lang!.code) - dubLang.indexOf(b.lang!.code));
		item.data = matching.length ? matching : item.data.slice(0, 1);
		item.allDubs = !!allDubs;
		if (allDubs) delete item.requiredDubLang;
		else item.requiredDubLang = [...dubLang];
	}

	public parseSeriesResult(seasonsList: SeriesSearch): Record<number, Record<string, SeriesSearchItem>> {
		const ret: Record<number, Record<string, SeriesSearchItem>> = {};
		let i = 0;
		for (const item of seasonsList.data) {
			i++;
			for (const lang of langsData.languages) {
				//TODO: Make sure the below code is fine
				let season_number = item.season_number;
				if (item.versions) {
					season_number = i;
				}
				if (!Object.prototype.hasOwnProperty.call(ret, season_number)) ret[season_number] = {};
				if (item.title.includes(`(${lang.name} Dub)`) || item.title.includes(`(${lang.name})`)) {
					ret[season_number][lang.code] = item;
				} else if (item.is_subbed && !item.is_dubbed && lang.code == 'jpn') {
					ret[season_number][lang.code] = item;
				} else if (
					item.is_dubbed &&
					lang.code === 'eng' &&
					!langsData.languages.some((a) => item.title.includes(`(${a.name})`) || item.title.includes(`(${a.name} Dub)`))
				) {
					// Dubbed with no more infos will be treated as eng dubs
					ret[season_number][lang.code] = item;
					//TODO: look into if below is stable
				} else if (item.audio_locale == lang.cr_locale) {
					ret[season_number][lang.code] = item;
				}
			}
		}
		return ret;
	}

	public async parseSeriesById(id: string) {
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}

		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		// seasons list
		const seriesSeasonListReq = await this.req.getData(
			`${api.content_cms}/series/${id}/seasons?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`,
			AuthHeaders
		);
		if (!seriesSeasonListReq.ok || !seriesSeasonListReq.res) {
			console.error('Series Request FAILED!');
			return;
		}
		// parse data
		const seasonsList = (await seriesSeasonListReq.res.json()) as SeriesSearch;
		if (seasonsList.total < 1) {
			console.info('Series is empty!');
			return;
		}
		return seasonsList;
	}

	public async getSeasonDataById(item: SeriesSearchItem, log = false) {
		if (!this.signedCms) {
			console.error('Authentication required!');
			return;
		}

		const AuthHeaders = {
			headers: {
				Authorization: `Bearer ${this.token.access_token}`,
				...this.deviceHeaders()
			}
		};

		//get show info
		const showInfoReq = await this.req.getData(`${api.content_cms}/seasons/${item.id}?force_locale=&preferred_audio_language=ja-JP&locale=${this.locale}`, AuthHeaders);
		if (!showInfoReq.ok || !showInfoReq.res) {
			console.error('Show Request FAILED!');
			return;
		}
		const showInfo = await showInfoReq.res.json();
		if (log) await this.logObject(showInfo, 0);

		let episodeList = { total: 0, data: [], meta: {} } as CrunchyEpisodeList;
		//get episode info
		for (const s of showInfo.data) {
			const id = s.id;

			//get episode info CMS
			const reqEpsCMSListOpts = [
				api.cms_bucket,
				this.signedCms.bucket,
				'/episodes?',
				new URLSearchParams({
					force_locale: '',
					preferred_audio_language: 'ja-JP',
					locale: this.locale,
					season_id: id,
					Policy: this.signedCms.policy,
					Signature: this.signedCms.signature,
					'Key-Pair-Id': this.signedCms.key_pair_id
				})
			].join('');
			const reqEpsCMSList = await this.req.getData(reqEpsCMSListOpts, AuthHeaders);
			if (!reqEpsCMSList.ok || !reqEpsCMSList.res) {
				console.error('Episode List Request FAILED!');
				return;
			}
			//CrunchyEpisodeList
			const episodeListAndroid = (await reqEpsCMSList.res.json()) as CrunchyAndroidEpisodes;

			//get episode info API
			const reqEpsListOpts = [
				api.content_cms + '/seasons/',
				id,
				'/episodes?',
				new URLSearchParams({
					force_locale: '',
					preferred_audio_language: 'ja-JP',
					locale: this.locale
				})
			].join('');
			const reqEpsList = await this.req.getData(reqEpsListOpts, AuthHeaders);
			if (!reqEpsList.ok || !reqEpsList.res) {
				console.error('Episode List Request FAILED!');
				return;
			}
			//CrunchyEpisodeList
			const episodeListAPI = (await reqEpsList.res.json()) as CrunchyEpisodeList;

			// if API has more items than CMS use API episodes
			if (episodeListAPI.total > episodeListAndroid.total) {
				episodeList = {
					total: episodeList.total + episodeListAPI.total,
					data: [...episodeList.data, ...episodeListAPI.data],
					meta: {}
				};
			} else {
				episodeList = {
					total: episodeList.total + episodeListAndroid.total,
					data: [...episodeList.data, ...episodeListAndroid.items],
					meta: {}
				};
			}
		}

		if (episodeList.total < 1) {
			console.info('  Season is empty!');
			return;
		}
		return episodeList;
	}
}
