// build-in
import path from 'path';
import fs from 'fs';
import { setTimeout as delay } from 'node:timers/promises';
import { DOMParser } from '@xmldom/xmldom';
import { Parser as HlsParser } from 'm3u8-parser';
import { parse as inspectDash } from 'mpd-parser';

// package program
import packageJson from './package.json';
import { displayVersion } from './modules/module.fork-display';
import { printAccountDetails } from './modules/module.account-display';

// plugins
import { console, setOutputClearHook } from './modules/log';
import { WorkingIndicator } from './modules/module.working-indicator';
import { hidiveRateScopes, hidiveRateScope, savedRateWait, remainingRateWait, readRateLimit, observeRateLimit } from './modules/module.account-rate-limits';
import { rateLimitNotice } from './modules/module.http-rate-limit';
import streamdl, { M3U8Json } from './modules/hls-download';
import { logDownloadSkipped, logStreamParts, logSubtitleDownload } from './modules/module.download-log';
import { FairPlayError, hasFairPlay, selectHlsAudio } from './modules/module.crunchy-manifests';
import type { offlineHidiveTier } from './modules/module.hidive-offline';

// custom modules
import * as fontsData from './modules/module.fontsData';
import * as langsData from './modules/module.langsData';
import * as yamlCfg from './modules/module.cfg-loader';
import * as yargs from './modules/module.app-args';
import Merger, { Font, MergerInput, SubtitleInput } from './modules/module.merger';
import vtt2ass from './modules/module.vtt2ass';
import Helper from './modules/module.helper';

// load req
import { api } from './modules/module.api-urls';
import * as reqModule from './modules/module.fetch';
import { DownloadedMedia } from './@types/hidiveTypes';
import parseFileName, { episodeFileName, Variable } from './modules/module.filename';
import { downloaded } from './modules/module.downloadArchive';
import parseSelect from './modules/module.parseSelect';
import { AvailableFilenameVars } from './modules/module.args';
import type { HidiveWebCredentials } from './modules/module.hidive-web-signin';
import type { HidivePasswordSignInResult } from './modules/module.hidive-api-signin';
import type { WebAuthProfile } from './modules/module.web-profile';
import { AuthData, AuthResponse, SearchData, SearchResponse, SearchResponseItem } from './@types/messageHandler';
import { ServiceClass } from './@types/serviceClassInterface';
import { sxItem } from './crunchy';
import { Hit, NewHidiveSearch } from './@types/newHidiveSearch';
import { NewHidiveSeries } from './@types/newHidiveSeries';
import { Episode, NewHidiveEpisodeExtra, NewHidiveSeason, NewHidiveSeriesExtra } from './@types/newHidiveSeason';
import { NewHidiveEpisode } from './@types/newHidiveEpisode';
import { Format, NewHidivePlayback, Subtitle } from './@types/newHidivePlayback';
import { MPDParsed, parse, PlaylistItem } from './modules/module.transform-mpd';
import { canDecrypt, getKeysWVD, cdm, getKeysPRD, getOfflineKeysWVD } from './modules/cdm';
import { FetchParams } from './modules/module.fetch';
import { KeyContainer } from 'widevine';

function compactHidiveLanguageTags(tags: readonly string[], displayDub = true): string {
	const find = (tag: string) => {
		const raw = tag.toLowerCase();
		return (
			langsData.languages.find(({ code, new_hd_locale }) => code.toLowerCase() === raw || new_hd_locale?.toLowerCase() === raw) ??
			langsData.languages.find(({ cr_locale }) => cr_locale?.toLowerCase() === raw) ??
			langsData.languages.find(({ locale }) => locale?.toLowerCase() === raw)
		);
	};
	return langsData.compactLanguageTags(tags, find, displayDub ? langsData.hidiveDubDisplayTag : undefined);
}

async function recordArchivedEpisode(episode: NewHidiveEpisodeExtra) {
	const seasonId = episode.episodeInformation?.season;
	if (Number.isSafeInteger(seasonId) && seasonId > 0) {
		await downloaded({ service: 'hidive', type: 's' }, String(seasonId), [String(episode.episodeInformation.episodeNumber)]);
	}
}

type HidiveApiResult = Awaited<ReturnType<reqModule.Req['getData']>> & { appKeyInvalid?: boolean };
type HidiveAuthType = 'refresh' | 'auth' | 'both' | 'other' | 'none';
type RenewalScope = 'refresh' | 'recovery';
type MediaSessions = { primary: Hidive; primaryOwner: HidiveClient; audio: Hidive; audioOwner: HidiveClient };
type MediaPass = { role: 'video' | 'audio'; names?: ReturnType<typeof episodeFileName>; skipSubtitles?: boolean };
type HidiveClient = Readonly<{ userAgent?: string }>;
type PlaybackEpisode = { episode: NewHidiveEpisode; inline?: Pick<NewHidivePlayback, 'dash' | 'hls'> };
type PlaybackManifest = { dash: Format; body: string; v5: boolean; owner: HidiveClient; episode: NewHidiveEpisode };
type PlaybackOptions = { dryRun?: boolean; novids?: boolean; noaudio?: boolean; q?: number; x?: number; dubLang?: string[]; allDubs?: boolean; offlineLic?: boolean };
type SearchSeasons = { seasons: NewHidiveSeries['seasons']; complete: boolean };
type HidiveLanguageEpisode = Pick<Episode, 'id' | 'title'> & Partial<Pick<Episode, 'episodeInformation' | 'contentDownload' | 'offlinePlaybackLanguages'>>;
type HidiveOfflineLicense = { url: string; keyIds: string[] };
type HidiveOfflineSource = {
	streams: MPDParsed;
	subtitles: Subtitle[];
	ticket: string;
	dub: string;
	license: HidiveOfflineLicense;
	downloadId: string;
	sessionId: string;
};
type TrackRole = MediaPass['role'] | 'video + audio';
// Match the direct API sign-in transport, including when aria2c transfers its media.
const apiUserAgent = 'undici';
const v5ManifestPrefix = '/v5/manifest/video/';
const hidiveV5Media = { protocols: ['HLS', 'DASH'], audioCodecs: ['aac', 'mp3'], videoCodecs: ['h264', 'vp8', 'vp9', 'hevc', 'av1'] };
const hidiveV5Body = {
	macros: {},
	mediaCapabilities: [hidiveV5Media, { ...hidiveV5Media, keySystem: 'WIDEVINE', robustness: 'software', encryptionMode: ['CBC', 'CTR'] }]
};
const accountProfilePath = '/v2/user/profile';
const callerCountryPath = '/v3/i18n/country-codes';
const androidInitPath = '/v1/init?menuTargetPlatform=MOBILE';
const androidTvInitPath = '/v1/init/?menuTargetPlatform=TV';
const tvPinIssuePath = '/v3/token/alt/pin';
const tvPinRedeemPath = '/v2/token/alt/pin';
const hidiveLicenseUrl = 'https://shield-drm.imggaming.com/api/v2/license';
const hidiveAdvertisedLicenseUrl = 'https://shield-drm.onvesper.com/api/v2/license';
const playbackDiscoveryTimeoutMs = 15_000;
let offlineNoticeShown = false;
type RecoveryResult = 'success' | 'retry' | 'failed' | 'invalid-api-key' | 'sign-in-required';

const hidiveSignIns = {
	api: 'API',
	web: 'Web',
	android: 'Android',
	androidtv: 'Android TV'
} satisfies Record<yamlCfg.HidiveSessionSlot, string>;
type HidiveAuthCheck = { message: string; valid?: boolean; invalid?: boolean; rateLimited?: boolean };

function hidiveSignInCommand(slot: yamlCfg.HidiveSessionSlot): string {
	return `anidl --service hidive --device ${slot}`;
}

function hasCredential(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isNativeHidive(type: unknown): type is 'android' | 'androidtv' {
	return type === 'android' || type === 'androidtv';
}

function isHidiveHeaderCredential(value: unknown): value is string {
	return typeof value === 'string' && /^[!-~]{1,16384}$/.test(value);
}

function clientHeaders(client: HidiveClient): Record<string, string> {
	return client.userAgent ? { 'User-Agent': client.userAgent } : {};
}

function tokenClaims(token: string): { sub?: unknown; exp?: unknown; gue?: unknown; pro?: { id?: unknown } | null } | undefined {
	const parts = token.split('.');
	if (parts.length !== 3) return;
	try {
		return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
	} catch {
		return undefined;
	}
}

function accountTokenIdentity(token: unknown) {
	if (!isHidiveHeaderCredential(token)) return;
	const claims = tokenClaims(token);
	if (
		!hasCredential(claims?.sub) ||
		(claims.gue !== undefined && claims.gue !== false) ||
		typeof claims.exp !== 'number' ||
		!Number.isFinite(claims.exp) ||
		claims.exp <= Date.now() / 1000
	)
		return;
	const profileId = claims.pro?.id;
	if (claims.pro != null && !hasCredential(profileId) && !Number.isSafeInteger(profileId)) return;
	return { subject: claims.sub, profileId: profileId == null ? null : String(profileId) };
}

function accessTokenExpired(token: string): boolean {
	const expiry = tokenClaims(token)?.exp;
	return typeof expiry === 'number' && Number.isFinite(expiry) && expiry <= Date.now() / 1000;
}

const seriesPath = (id: number, lastSeen?: number) => `/v4/series/${id}?rpp=20${lastSeen === undefined ? '' : `&lastSeen=${lastSeen}`}`;

function isUnauthorized(result: HidiveApiResult): boolean {
	return (result.res ?? result.error?.res)?.status === 401;
}

function playbackVersionUnavailable(status?: number) {
	return status !== undefined && [405, 408, 410, 500, 501, 502, 503, 504].includes(status);
}

function playbackFallbackBlocked(response?: Response) {
	return response?.headers?.has('retry-after') || response?.headers?.has('cf-mitigated');
}

function canRecoverAccountPlayback(result: HidiveApiResult) {
	return isUnauthorized(result) && !playbackFallbackBlocked(result.res ?? result.error?.res);
}

function retryablePlaybackTransport(error: unknown) {
	const failure = error as { name?: string; code?: string; cause?: { code?: string } } | undefined;
	const code = failure?.cause?.code ?? failure?.code ?? '';
	return (
		failure?.name === 'TimeoutError' ||
		['ETIMEDOUT', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)
	);
}

async function v5RouteUnavailable(response?: Response, error?: unknown) {
	if (!response) return retryablePlaybackTransport(error);
	if (playbackFallbackBlocked(response)) return false;
	if (playbackVersionUnavailable(response.status)) return true;
	if (response.status !== 404 || typeof response.clone !== 'function') return false;
	// An episode can also be hidden behind a 404. Require an explicit route error before trying V4.
	const body = await response
		.clone()
		.json()
		.catch(() => undefined);
	const code = body?.error?.code ?? body?.code ?? body?.error;
	return code === 'route_not_found' || code === 'endpoint_not_found';
}

function usableV5Mpd(body: string, ticket?: string) {
	if (!body.trimStart().startsWith('<') || /<!DOCTYPE|<!ENTITY/i.test(body)) return false;
	let invalid = false;
	const markInvalid = () => {
		invalid = true;
	};
	const parser = new DOMParser({ errorHandler: { warning: markInvalid, error: markInvalid, fatalError: markInvalid } });
	const mpd = parser.parseFromString(body, 'application/xml')?.documentElement;
	return (
		!invalid &&
		mpd?.localName === 'MPD' &&
		mpd.getElementsByTagNameNS('*', 'Representation').length > 0 &&
		(!!ticket || mpd.getElementsByTagNameNS('*', 'ContentProtection').length === 0)
	);
}

function httpsMediaUrl(value: unknown, base?: string) {
	const url = typeof value === 'string' && value ? URL.parse(value, base) : null;
	return url?.protocol === 'https:' && !url.username && !url.password ? url : null;
}

function fairPlayDescriptor(format?: Format) {
	return Array.isArray(format?.drm?.keySystems) && format.drm.keySystems.some((system) => typeof system === 'string' && system.toUpperCase() === 'FAIRPLAY');
}

function supportedHidiveV5Dash(format: Format) {
	const { drm } = format;
	return (
		!drm ||
		((drm.url === hidiveLicenseUrl || drm.url === hidiveAdvertisedLicenseUrl) &&
			isHidiveHeaderCredential(drm.jwtToken) &&
			Array.isArray(drm.keySystems) &&
			drm.keySystems.some((system) => system === 'WIDEVINE' || system === 'PLAYREADY'))
	);
}

function hidiveStreamServer(servers: string[], choice?: number) {
	return choice && choice > 0 && choice <= servers.length ? servers[choice - 1] : servers[0];
}

function pickHidiveDubs<T extends MPDParsed[string]['audio'][number]>(tracks: T[], options: PlaybackOptions) {
	const identity = (lang: langsData.LanguageItem) => (lang.cr_locale || lang.locale || lang.code).toLowerCase();
	const byLocale = new Map<string, T[]>();
	for (const track of tracks) {
		if (!track.segments.length) continue;
		const locale = identity(track.language);
		const group = byLocale.get(locale);
		if (group) group.push(track);
		else byLocale.set(locale, [track]);
	}
	const groups = [...byLocale.values()];
	const codes = new Set(groups.map(([track]) => track.language.code));
	const requested = [...new Set(options.dubLang ?? [])];
	const missing = options.allDubs ? [] : requested.filter((code) => !codes.has(code));
	if (missing.length) {
		const names = [...new Set(missing.map((code) => langsData.languages.find((lang) => lang.code === code)?.name ?? code))];
		console.error(`Selected audio languages were not found: ${names.join(', ')}`);
		return;
	}
	const priority = (lang: langsData.LanguageItem) => (lang.code === 'eng' ? 0 : lang.code === 'jpn' ? 1 : 2);
	const ordered = options.allDubs
		? groups.sort(
				([a], [b]) =>
					priority(a.language) - priority(b.language) ||
					a.language.name.localeCompare(b.language.name, 'en') ||
					identity(a.language).localeCompare(identity(b.language), 'en')
			)
		: requested.flatMap((code) => groups.filter(([track]) => track.language.code === code));
	if (!ordered.length) {
		console.error('No audio dubs were found for the selected HIDIVE stream.');
		return;
	}
	return ordered.map((group) => {
		group.sort((a, b) => a.bandwidth - b.bandwidth);
		return group[options.q && options.q > 0 ? Math.min(options.q, group.length) - 1 : group.length - 1];
	});
}

async function isExplicitApiKeyRejection(response?: Response): Promise<boolean> {
	if (!response || ![400, 401, 403].includes(response.status)) return false;
	try {
		const data: unknown = await response.clone().json();
		if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
		const fields = data as Record<string, unknown>;
		if (fields.code === 'invalid_api_key' || fields.error === 'invalid_api_key') return true;
		return !!fields.error && typeof fields.error === 'object' && !Array.isArray(fields.error) && (fields.error as Record<string, unknown>).code === 'invalid_api_key';
	} catch {
		return false;
	}
}

export default class Hidive implements ServiceClass {
	public cfg: yamlCfg.ConfigObject;
	private token: Record<string, any>;
	private accountClient: HidiveClient;
	private req: reqModule.Req;
	private accountReport?: { owner: HidiveClient; result: Promise<boolean> };

	constructor(
		private debug = false,
		readOnly = false,
		savedToken?: Record<string, any>
	) {
		this.cfg = yamlCfg.loadCfg(readOnly);
		this.token = savedToken ?? yamlCfg.loadNewHDToken();
		const type = this.token.auth_type;
		const userAgent = isNativeHidive(type) ? api[`hd_${type}_userAgent`] : type === 'web' ? this.token.web_auth_profile?.userAgent : apiUserAgent;
		this.accountClient = Object.freeze({ userAgent });
		this.req = new reqModule.Req(readOnly, 'hidive');
	}

	public async cli() {
		console.info(`\n=== Multi Downloader NX ${displayVersion(packageJson)} ===\n`);
		const argv = yargs.appArgv(this.cfg.cli);
		if (argv.debug) this.debug = true;
		if (argv.checkAuth) return this.checkSavedSignIns();
		if (argv.checkStatus) return this.checkStatus();
		if (argv.checklangs) return this.checkLanguages(argv);
		if (argv.nosess && !argv.dryRun && (argv.auth || argv.crunchyAuthExplicit)) console.info('This HIDIVE sign-in is temporary and ends when the command exits.');
		if (argv.crunchyAuthExplicit && argv.device === 'androidtv') return this.signInAndroidTv(!!argv.dryRun);
		if (argv.crunchyAuthExplicit && argv.device === 'web') {
			try {
				const { webAuthProfile } = await import('./modules/module.web-profile');
				const profile = webAuthProfile(argv.webProfile);
				if (argv.dryRun) {
					console.info(`[Dry-Run] HIDIVE Web sign-in window skipped (${profile.deviceType}).`);
					return true;
				}
				const { openHidiveWebSignIn } = await import('./modules/module.hidive-web-signin');
				console.info(`Sign in on the HIDIVE website in the window (${profile.deviceType}).`);
				const saved = await openHidiveWebSignIn(profile, (credentials, signal) => this.validateWebSignIn(credentials, profile, signal));
				if (saved) await this.showAccount(this.accountClient);
				else console.info('HIDIVE Web sign-in ended without saving.');
				return saved;
			} catch (error) {
				console.error(error instanceof Error ? error.message : 'Unable to open HIDIVE Web sign-in.');
				return false;
			}
		}
		if (argv.crunchyAuthExplicit && (argv.device === 'api' || argv.device === 'android')) {
			const mode = argv.device === 'android' ? 'Android' : 'API';
			if (argv.dryRun) {
				console.info(`[Dry-Run] HIDIVE ${mode} sign-in window skipped.`);
				return true;
			}
			const { openHidiveApiSignIn } = await import('./modules/module.hidive-api-signin');
			console.info(`Sign in through the AniDL window${argv.nosess ? '.' : ` to save your HIDIVE ${mode} session.`}`);
			try {
				const saved = await openHidiveApiSignIn(
					async (data, signal) => (mode === 'Android' ? this.prepareAndroidSignIn(data, signal) : (await this.doAuth(data, signal)).isOk),
					mode,
					argv.nosess
				);
				if (saved) await this.showAccount(this.accountClient);
				else console.info(`HIDIVE ${mode} sign-in ended without saving.`);
				return saved;
			} catch (error) {
				console.error(error instanceof Error ? error.message : 'Unable to open HIDIVE sign-in.');
				return false;
			}
		}

		//below is for quickly testing API calls
		/*const apiTest = await this.apiReq('/v4/season/18871', '', 'auth', 'GET');
      if(!apiTest.ok || !apiTest.res){return;}
      console.info(apiTest.res.body);
      fs.writeFileSync('apitest.json', JSON.stringify(JSON.parse(apiTest.res.body), null, 2));
      return console.info('test done');*/

		// load binaries
		if (!argv.dryRun) this.cfg.bin = await yamlCfg.loadBinCfg();
		if (argv.auth) {
			const username = argv.username ?? (await Helper.question('[Q] LOGIN/EMAIL: '));
			const password = argv.password ?? (await Helper.password('[Q] PASSWORD: '));
			if (password === undefined) return false;
			return (await this.signIn({ username, password })).isOk;
		} else if (argv.search && argv.search.length > 2) {
			return (await this.doSearch({ ...argv, search: argv.search as string }, true)).isOk;
		} else if (argv.s && !isNaN(parseInt(argv.s, 10)) && parseInt(argv.s, 10) > 0) {
			const sessions = this.mediaSessions(argv);
			if (!sessions) return false;
			const selected = await sessions.primary.selectSeason(parseInt(argv.s), argv.e, argv.but, argv.all, sessions);
			if (!selected.isOk) return false;
			if (selected.showData) {
				for (const select of selected.value) {
					//download episode
					if (!(await this.downloadEpisode(select, { ...argv }, sessions)).isOk) {
						console.error(`Unable to download selected episode ${select.episodeInformation.episodeNumber}`);
						return false;
					}
				}
			}
			return true;
		} else if (argv.srz && !isNaN(parseInt(argv.srz, 10)) && parseInt(argv.srz, 10) > 0) {
			const sessions = this.mediaSessions(argv);
			if (!sessions) return false;
			const selected = await sessions.primary.selectSeries(parseInt(argv.srz), argv.e, argv.but, argv.all, sessions);
			if (!selected.isOk) return false;
			if (selected.showData) {
				for (const select of selected.value) {
					//download episode
					if (!(await this.downloadEpisode(select, { ...argv }, sessions)).isOk) {
						console.error(`Unable to download selected episode ${select.episodeInformation.episodeNumber}`);
						return false;
					}
				}
			}
		} else if (argv.new) {
			console.error('--new is not yet implemented in the new API');
		} else if (argv.e) {
			if (!(await this.downloadSingleEpisode(parseInt(argv.e), { ...argv })).isOk) {
				console.error(`Unable to download selected episode ${argv.e}`);
				return false;
			}
		} else {
			console.info('No option selected or invalid value entered. Try --help.');
		}
	}

	public async apiReq(
		endpoint: string,
		body: string | object = '',
		authType: HidiveAuthType = 'none',
		method: 'GET' | 'POST' = 'POST',
		authHeader?: string,
		owner = this.accountClient
	): Promise<HidiveApiResult> {
		const requiresAccount = authType === 'auth' || authType === 'refresh' || authType === 'both';
		if (requiresAccount && owner !== this.accountClient) return { ok: false };
		if (requiresAccount && !this.hasAccountSession()) {
			console.error(this.signInRequired);
			return { ok: false };
		}
		const request = () => this.apiReqOnce(endpoint, body, authType, method, authHeader);
		let result: HidiveApiResult = { ok: false };
		if (!requiresAccount || !accessTokenExpired(this.token.authorisationToken)) {
			result = await request();
			if (requiresAccount && owner !== this.accountClient) return { ok: false };
			if (!requiresAccount || result.ok || result.appKeyInvalid || !canRecoverAccountPlayback(result)) return result;
		}
		const sessionType = this.token.auth_type;
		const slot: keyof typeof hidiveSignIns = isNativeHidive(sessionType) ? sessionType : sessionType === 'web' ? 'web' : 'api';
		console.info(`Refreshing HIDIVE ${hidiveSignIns[slot]} session...`);
		const recovery = await this.runRecovery(async () => {
			const recovered = await this.recoverSession();
			if (owner !== this.accountClient) return 'failed';
			if (recovered !== 'success') {
				if (recovered === 'failed') console.error('Failed to refresh token...');
				return recovered;
			}
			result = await request();
			if (owner !== this.accountClient) return 'failed';
			if (result.appKeyInvalid) return 'invalid-api-key';
			if (result.ok) return 'success';
			return canRecoverAccountPlayback(result) ? 'retry' : 'failed';
		}, owner);
		if (owner !== this.accountClient) return { ok: false };
		if (recovery === 'sign-in-required') console.error(this.signInRequired);
		return recovery === 'invalid-api-key' ? { ...result, appKeyInvalid: true } : result;
	}

	private async runRecovery(attempt: () => Promise<RecoveryResult>, owner = this.accountClient): Promise<RecoveryResult> {
		for (let index = 0; index < 2; index++) {
			if (index > 0) {
				console.warn('Retrying HIDIVE session recovery in 1 second.');
				await delay(1000);
			}
			if (owner !== this.accountClient) return 'failed';
			const result = await attempt();
			if (result !== 'retry') return result;
		}
		console.warn('HIDIVE still returned 401 after two recovery attempts. Stopping.');
		return 'sign-in-required';
	}

	private async apiReqOnce(
		endpoint: string,
		body: string | object,
		authType: HidiveAuthType,
		method: 'GET' | 'POST',
		authHeader?: string,
		signal?: AbortSignal,
		{ recordRateLimit = true, optionalNotFound = false }: { recordRateLimit?: boolean; optionalNotFound?: boolean } = {}
	): Promise<HidiveApiResult> {
		const type = this.token.auth_type;
		const native = isNativeHidive(type) ? type : undefined;
		const keyName = native ? (`hd_${native}_apiKey` as const) : 'hd_new_apiKey';
		const appKey = api[keyName];
		if (!hasCredential(appKey)) {
			console.error(`An AniDL maintainer needs to update ${keyName}.`);
			return { ok: false, appKeyInvalid: true };
		}
		const options = {
			headers: {
				'X-Api-Key': appKey,
				'X-App-Var': native ? api[`hd_${native}_version`] : api.hd_new_version,
				realm: 'dce.hidive',
				...(native ? { app: 'dice' } : { Referer: 'https://www.hidive.com/', Origin: 'https://www.hidive.com' })
			} as Record<string, unknown>,
			method: method as 'GET' | 'POST',
			url: (native ? api[`hd_${native}_api`] : api.hd_new_api) + endpoint,
			body: body,
			useProxy: native === 'androidtv'
		};
		// get request type
		const isGet = method == 'GET';
		if (native || (!authHeader && (authType === 'auth' || authType === 'both' || authType === 'refresh'))) Object.assign(options.headers, clientHeaders(this.accountClient));
		else options.headers['User-Agent'] = apiUserAgent;
		if (!isGet) {
			options.body = body == '' ? body : JSON.stringify(body);
			options.headers['Content-Type'] = 'application/json';
		}
		if (authType == 'other') {
			options.headers['Authorization'] = authHeader;
		} else if (authType == 'auth') {
			options.headers['Authorization'] = authHeader ?? `Bearer ${this.token.authorisationToken}`;
			options.useProxy = true;
		} else if (authType == 'refresh') {
			options.headers['Authorization'] = `Bearer ${this.token.refreshToken}`;
			options.useProxy = true;
		} else if (authType == 'both') {
			options.headers['Authorization'] = `Mixed ${this.token.authorisationToken} ${this.token.refreshToken}`;
			options.useProxy = !!native;
		}
		const offline = native === 'android' && authType === 'auth' && !authHeader && endpoint.startsWith('/v2/download/');
		if (offline) {
			delete options.headers['X-App-Var'];
			options.headers['X-Device-Id'] = api.hd_android_offlineBoard;
		} else if (native && !authHeader && (authType === 'auth' || authType === 'both') && isHidiveHeaderCredential(this.token.android_device_id))
			options.headers['x-device-id'] = this.token.android_device_id;
		if (this.debug) {
			console.debug('[DEBUG] HIDIVE API request:', options.method);
		}
		const renewsSession = endpoint === '/v2/token/refresh' || endpoint === '/v1/init/' || endpoint === androidInitPath || endpoint === androidTvInitPath;
		const isV5Lookup = endpoint.startsWith(v5ManifestPrefix);
		const apiReqOpts: FetchParams = {
			method: options.method,
			headers: options.headers as Record<string, string>,
			body: options.body as string,
			useProxy: options.useProxy,
			// The request headers, body and provider error text can contain credentials.
			quietDebug: true,
			traceHttp: true,
			signal: signal ?? (renewsSession || isV5Lookup || offline ? AbortSignal.timeout(playbackDiscoveryTimeoutMs) : undefined),
			...(renewsSession || offline || endpoint === tvPinIssuePath || endpoint === tvPinRedeemPath ? { requireHttp2: true } : {}),
			...((native === 'androidtv' || isV5Lookup || offline) && { redirect: 'manual' as const })
		};
		const requestToken = this.token;
		const apiReq = await this.req.getData(options.url, apiReqOpts);
		if (!apiReq.ok || !apiReq.res) {
			const response = apiReq.res ?? apiReq.error?.res;
			if (optionalNotFound && response?.status === 404) return { ok: false, res: apiReq.res, error: apiReq.error };
			if ((endpoint === accountProfilePath || endpoint === callerCountryPath) && response?.status !== 429) return { ok: false, res: apiReq.res, error: apiReq.error };
			if (response?.status === 429) {
				const scope = recordRateLimit && !authHeader && this.hasAccountSession(requestToken) ? hidiveRateScope(endpoint) : undefined;
				const record = scope
					? observeRateLimit(yamlCfg.cfgDir, this.statusIdentity(requestToken), { provider: 'hd', scope, slot: requestToken.auth_type ?? 'api' }, response)
					: undefined;
				const stage = scope ?? (endpoint === '/v2/login' ? 'password sign-in' : endpoint === '/v2/login/guest/checkin' ? 'guest sign-in' : 'API');
				console.warn(rateLimitNotice(`HIDIVE ${stage}`, response.headers.get('retry-after'), response.headers.get('date'), savedRateWait(record)));
				return { ok: false, res: apiReq.res, error: apiReq.error };
			}
			const appKeyInvalid = await isExplicitApiKeyRejection(response);
			if (!appKeyInvalid && isV5Lookup && (await v5RouteUnavailable(response, apiReq.error))) return { ok: false, res: apiReq.res, error: apiReq.error };
			if (appKeyInvalid) console.error(`An AniDL maintainer needs to update ${keyName}.`);
			if (apiReq.error?.name === 'AuthHttp2RequiredError')
				console.error(`HIDIVE ${native === 'androidtv' ? 'Android TV sign-in and renewal require' : 'session renewal requires'} HTTPS with HTTP/2.`);
			if (typeof response?.status === 'number' && Number.isInteger(response.status)) console.error(`HTTP status: ${response.status}`);
			if (appKeyInvalid || response?.status !== 401 || playbackFallbackBlocked(response)) console.error('API Request Failed!');
			return { ok: false, res: apiReq.res, error: apiReq.error, appKeyInvalid };
		}
		return { ok: true, res: apiReq.res };
	}

	public async signIn(data: AuthData): Promise<AuthResponse> {
		const result = await this.doAuth(data);
		if (result.isOk) await this.showAccount(this.accountClient);
		return result;
	}

	private async validateWebSignIn(credentials: HidiveWebCredentials, profile: WebAuthProfile, signal: AbortSignal) {
		const captured = accountTokenIdentity(credentials.authorisationToken);
		if (!captured || !isHidiveHeaderCredential(credentials.refreshToken) || signal.aborted) return;
		const session = { ...credentials, auth_type: 'web', guest: false, web_auth_profile: profile };
		const candidate = new Hidive(this.debug, true, session);
		const result = await candidate.requestRenewal('recovery', signal, false);
		if (!result.ok || !result.res || signal.aborted) return;
		const tokens = (await result.res.json().catch(() => undefined))?.authentication;
		const verified = accountTokenIdentity(tokens?.authorisationToken);
		if (!verified || tokens.guest === true || verified.subject !== captured.subject || (captured.profileId !== null && verified.profileId !== captured.profileId)) return;
		const refreshToken = tokens.refreshToken === undefined ? credentials.refreshToken : tokens.refreshToken;
		if (!isHidiveHeaderCredential(refreshToken) || signal.aborted) return;
		const { randomUUID } = await import('node:crypto');
		const next = {
			...session,
			authorisationToken: tokens.authorisationToken,
			refreshToken,
			viewing_profile_id: verified.profileId,
			web_sign_in_id: randomUUID()
		};
		return () => {
			if (!yamlCfg.saveNewHDToken(next)) return false;
			this.token = next;
			this.accountClient = Object.freeze({ userAgent: profile.userAgent });
			console.info('Auth complete!');
			return true;
		};
	}

	private async passwordTokens(data: AuthData, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
		// Keep the anonymous bearer local to this explicit sign-in.
		let bearer: string | undefined;
		const bootstrapped = await this.runRecovery(async () => {
			if (signal?.aborted) return 'failed';
			const result = await this.apiReqOnce('/v2/login/guest/checkin', '', 'none', 'POST', undefined, signal);
			if (result.appKeyInvalid) return 'invalid-api-key';
			if (!result.ok || !result.res) return isUnauthorized(result) ? 'retry' : 'failed';
			const anonymous = await result.res.json().catch(() => undefined);
			if (!isHidiveHeaderCredential(anonymous?.authorisationToken)) return 'failed';
			bearer = anonymous.authorisationToken;
			return 'success';
		});
		if (signal?.aborted || bootstrapped !== 'success' || !bearer) return;
		const authReq = await this.apiReqOnce(
			'/v2/login',
			{
				id: data.username,
				secret: data.password
			},
			'auth',
			'POST',
			`Bearer ${bearer}`,
			signal
		);
		if (!authReq.ok || !authReq.res) {
			console.error('Authentication failed!');
			return;
		}
		return authReq.res.json().catch(() => undefined);
	}

	public async doAuth(data: AuthData, signal?: AbortSignal): Promise<AuthResponse> {
		const apiClient = isNativeHidive(this.token.auth_type) ? new Hidive(this.debug, true, {}) : this;
		const tokens = await apiClient.passwordTokens(data, signal);
		if (signal?.aborted) return { isOk: false, reason: new Error('Sign-in cancelled') };
		if (!tokens) return { isOk: false, reason: new Error('Authentication failed') };
		if (!hasCredential(tokens?.refreshToken) || !this.saveSession(tokens, false)) {
			console.error('Unable to save the HIDIVE account session.');
			return { isOk: false, reason: new Error('Authentication failed') };
		}
		console.info('Auth complete!');
		return { isOk: true, value: undefined };
	}

	private async prepareAndroidSignIn(data: AuthData, signal: AbortSignal): Promise<HidivePasswordSignInResult> {
		const candidate = new Hidive(this.debug, true, { auth_type: 'android' });
		return this.prepareNativeSignIn(candidate, await candidate.passwordTokens(data, signal), signal);
	}

	private async signInAndroidTv(dryRun: boolean) {
		const { requestHidiveTvPin } = await import('./modules/module.hidive-tv-auth');
		const candidate = new Hidive(this.debug, true, { auth_type: 'androidtv' });
		const controller = new AbortController();
		const { signal } = controller;
		const cancel = () => controller.abort();
		const inPlace = !!process.stdout.isTTY && process.env.TERM !== 'dumb';
		let countdownVisible = false;
		const clearCountdown = () => {
			if (!countdownVisible) return;
			process.stdout.write('\r\x1b[2K');
			countdownVisible = false;
		};
		if (inPlace) setOutputClearHook(clearCountdown);
		process.once('SIGINT', cancel);
		process.once('SIGTERM', cancel);
		try {
			const result = await requestHidiveTvPin({
				issue: (signal) =>
					candidate.apiReqOnce(
						tvPinIssuePath,
						{ meta: { referrer: 'android_tv', onDeviceRegistration: 'false', onDeviceSubscription: 'false' } },
						'none',
						'POST',
						undefined,
						signal
					),
				receive: (url, options) => candidate.req.getData(url, options),
				redeem: (pin, anchor, signal) => candidate.apiReqOnce(tvPinRedeemPath, { anchor, pin }, 'none', 'POST', undefined, signal),
				subscribeKey: api.hd_androidtv_subscribeKey,
				log: (message) => console.info(message),
				write: (message) => {
					countdownVisible = inPlace && message.startsWith('\r');
					process.stdout.write(message);
				},
				open: (url) => Helper.openBrowser(url, signal),
				inPlace,
				signal,
				dryRun
			});
			if (result === 'dry-run') return true;
			if (!result || signal.aborted) return false;
			const validation = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
			const prepared = await this.prepareNativeSignIn(candidate, result, validation);
			const saved = typeof prepared === 'boolean' ? prepared : await this.chooseTvViewingProfile(prepared, signal);
			if (saved) await this.showAccount(this.accountClient, signal);
			return saved;
		} catch {
			console.error(signal.aborted ? 'HIDIVE Android TV sign-in cancelled.' : 'HIDIVE Android TV sign-in could not be completed.');
			return false;
		} finally {
			if (inPlace) setOutputClearHook(undefined);
			clearCountdown();
			process.off('SIGINT', cancel);
			process.off('SIGTERM', cancel);
		}
	}

	private async chooseTvViewingProfile(prepared: Exclude<HidivePasswordSignInResult, boolean>, signal: AbortSignal) {
		console.info('Choose a HIDIVE viewing profile.');
		for (const [index, profile] of prepared.profiles.entries()) {
			console.info(`[${index + 1}] ${profile.name.replace(/[\p{C}]/gu, '').slice(0, 100)}${profile.selected ? ' (current)' : ''}`);
		}
		while (!signal.aborted) {
			const answer = (await Helper.question('Profile number (press Enter to cancel): ', signal)).trim();
			if (!answer) return false;
			const profile = /^\d+$/.test(answer) ? prepared.profiles[Number(answer) - 1] : undefined;
			if (profile) {
				const pin = profile.selected ? '' : await Helper.password('Profile PIN (press Enter to skip): ', process.stdin, process.stdout, signal);
				if (pin === undefined || signal.aborted) return false;
				const validation = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
				if (await prepared.choose(profile.id, pin, validation)) return true;
			}
			console.warn('Unable to verify this profile. Check the profile and PIN before trying again.');
		}
		return false;
	}

	private async prepareNativeSignIn(candidate: Hidive, response: unknown, signal: AbortSignal): Promise<HidivePasswordSignInResult> {
		const device = candidate.token.auth_type === 'androidtv' ? 'Android TV' : 'Android';
		const stage = device === 'Android TV' ? 'TV initialization' : 'phone initialization';
		const fail = (stage: string) => {
			if (!signal.aborted) console.error(`HIDIVE ${device} sign-in could not verify ${stage}.`);
			return false;
		};
		const login = candidate.nativeCredentials(response, null);
		const identity = accountTokenIdentity(login?.authorisationToken);
		if (!login || !identity || signal.aborted) return fail('the account login');
		candidate.token = login;

		const init = await candidate.requestRenewal('recovery', signal, false);
		if (!init.ok || !init.res || signal.aborted) return fail(stage);
		const initBody = await init.res.json().catch(() => undefined);
		const initTokens = initBody?.authentication ?? initBody;
		const preferences = initBody?.preferences;
		const hasInitData = Array.isArray(initBody?.userProfiles?.items) || (preferences && typeof preferences === 'object' && !Array.isArray(preferences));
		if (initBody?.error != null || initTokens?.error != null) return fail(stage);
		// The phone keeps its login token when init returns account data without rotating it.
		const initialized = candidate.nativeCredentials(
			initTokens?.authorisationToken === undefined && hasInitData ? { ...initTokens, authorisationToken: login.authorisationToken } : initBody,
			identity.subject
		);
		if (!initialized || signal.aborted) return fail(`the account credentials returned by ${stage}`);
		if (identity.profileId !== null && initialized.viewing_profile_id !== identity.profileId) return fail(`the viewing profile returned by ${stage}`);
		candidate.token = initialized;

		let list = initBody?.userProfiles;
		if (!Array.isArray(list?.items)) {
			const result = await candidate.apiReqOnce('/v1/profile', '', 'auth', 'GET', undefined, signal, { recordRateLimit: false });
			list = result.ok && (await result.res?.json().catch(() => undefined));
		}
		if (!Array.isArray(list?.items) || signal.aborted) return fail('the viewing profiles');
		const profiles: { id: string; name: string; selected: boolean }[] = [];
		const ids = new Set<string>();
		for (const item of list.items) {
			const value = item?.profileId;
			if (!hasCredential(value) && !Number.isSafeInteger(value)) return fail('a viewing-profile ID');
			const id = String(value);
			// HIDIVE profile IDs can contain pipes and dots. The switch endpoint uses the ID as a path component.
			if (!/^[\w.|-]{1,128}$/.test(id) || id === '.' || id === '..') return fail('a viewing-profile ID');
			if (ids.has(id)) return fail('distinct viewing-profile IDs');
			ids.add(id);
			const name = item.name ?? item.profileName;
			profiles.push({ id, name: hasCredential(name) ? name : id, selected: id === initialized.viewing_profile_id });
		}
		if (!profiles.length || (profiles.length === 1 && profiles[0].selected)) return this.saveNativeSignIn(candidate, signal);
		return {
			profiles,
			choose: async (id, pin, selectionSignal) => {
				if (!ids.has(id) || selectionSignal.aborted) return false;
				if (id !== candidate.token.viewing_profile_id) {
					const result = await candidate.apiReqOnce(
						'/v1/profile/' + encodeURIComponent(id),
						{ 'profile-id': id, ...(pin && { pin }) },
						'auth',
						'POST',
						undefined,
						selectionSignal,
						{ recordRateLimit: false }
					);
					const body = result.ok && (await result.res?.json().catch(() => undefined));
					const chosen = candidate.nativeCredentials(body, identity.subject, 'authToken');
					if (!chosen || chosen.viewing_profile_id !== id || selectionSignal.aborted) return false;
					candidate.token = chosen;
				}
				return this.saveNativeSignIn(candidate, selectionSignal);
			}
		};
	}

	private nativeCredentials(response: any, subject: string | null, accessKey = 'authorisationToken') {
		const tokens = response?.authentication ?? response;
		const access = tokens?.[accessKey];
		const identity = accountTokenIdentity(access);
		if (!identity || tokens.guest === true || (subject !== null && subject !== identity.subject)) return;
		const refresh = tokens.refreshToken === undefined ? this.token.refreshToken : tokens.refreshToken;
		const device = tokens.deviceId ?? this.token.android_device_id;
		if (!isHidiveHeaderCredential(refresh)) return;
		if (device !== undefined && (!isHidiveHeaderCredential(device) || (this.token.android_device_id !== undefined && this.token.android_device_id !== device))) return;
		return {
			auth_type: this.token.auth_type,
			authorisationToken: access,
			refreshToken: refresh,
			android_device_id: device,
			viewing_profile_id: identity.profileId,
			guest: false
		};
	}

	private async saveNativeSignIn(candidate: Hidive, signal: AbortSignal) {
		const profile = await candidate.readAccountProfile(signal, false);
		if (!profile.valid || signal.aborted) {
			if (!signal.aborted) console.error(`HIDIVE ${candidate.token.auth_type === 'androidtv' ? 'Android TV' : 'Android'} sign-in could not verify the account profile.`);
			return false;
		}
		const { randomUUID } = await import('node:crypto');
		const next = {
			...candidate.token,
			android_sign_in_id: randomUUID(),
			...(profile.email && { account_info: { email: profile.email } })
		};
		if (signal.aborted || !yamlCfg.saveNewHDToken(next)) return false;
		this.token = next;
		this.accountClient = candidate.accountClient;
		console.info('Auth complete!');
		return true;
	}

	private get signInRequired(): string {
		const slot: unknown = this.token.auth_type;
		if (slot === 'web' || isNativeHidive(slot)) {
			return `HIDIVE ${hidiveSignIns[slot]} sign-in required. Run ${hidiveSignInCommand(slot)}.`;
		}
		return 'HIDIVE account sign-in required. Run anidl --service hidive --auth.';
	}

	private hasAccountSession(token = this.token): boolean {
		if (isNativeHidive(token.auth_type))
			return (
				token.guest !== true &&
				isHidiveHeaderCredential(token.authorisationToken) &&
				isHidiveHeaderCredential(token.refreshToken) &&
				(token.android_device_id === undefined || isHidiveHeaderCredential(token.android_device_id)) &&
				typeof token.android_sign_in_id === 'string' &&
				(token.viewing_profile_id === null || typeof token.viewing_profile_id === 'string')
			);
		const supported = token.auth_type === undefined || token.auth_type === 'api' || (token.auth_type === 'web' && hasCredential(token.web_auth_profile?.userAgent));
		return supported && token.guest !== true && hasCredential(token.authorisationToken) && hasCredential(token.refreshToken);
	}

	private saveSession(tokens: Record<string, unknown> | undefined, retainPrevious = true): boolean {
		if (!hasCredential(tokens?.authorisationToken) || tokens.guest === true || ('refreshToken' in tokens && !hasCredential(tokens.refreshToken))) return false;
		const previous = retainPrevious ? this.token : undefined;
		if (previous) {
			const priorSubject = tokenClaims(previous.authorisationToken)?.sub;
			const nextSubject = tokenClaims(tokens.authorisationToken)?.sub;
			if (priorSubject && nextSubject && priorSubject !== nextSubject) return false;
		}
		const next: Record<string, unknown> = { ...previous, ...tokens, auth_type: previous?.auth_type ?? 'api', guest: false };
		// Acquisition and browser identity are local session metadata, independent of the API response.
		if (previous?.account_info) next.account_info = previous.account_info;
		else delete next.account_info;
		if (previous?.web_auth_profile && next.auth_type === 'web') next.web_auth_profile = previous.web_auth_profile;
		else delete next.web_auth_profile;
		for (const [key, retain] of [
			['viewing_profile_id', next.auth_type === 'web' || isNativeHidive(next.auth_type)],
			['web_sign_in_id', next.auth_type === 'web'],
			['android_sign_in_id', isNativeHidive(next.auth_type)]
		] as const) {
			if (previous && key in previous && retain) next[key] = previous[key];
			else delete next[key];
		}
		if (!isNativeHidive(next.auth_type)) delete next.android_device_id;
		if (!yamlCfg.saveNewHDToken(next, previous)) return false;
		this.token = next;
		if (!retainPrevious) this.accountClient = Object.freeze({ userAgent: apiUserAgent });
		return true;
	}

	private get renewalScope(): RenewalScope {
		return this.token.auth_type === 'web' ? 'recovery' : 'refresh';
	}

	private requestRenewal(scope: RenewalScope, signal?: AbortSignal, recordRateLimit = true) {
		if (scope === 'recovery') {
			const endpoint = this.token.auth_type === 'androidtv' ? androidTvInitPath : this.token.auth_type === 'android' ? androidInitPath : '/v1/init/';
			return this.apiReqOnce(endpoint, '', 'both', 'GET', undefined, signal, { recordRateLimit });
		}
		return this.apiReqOnce('/v2/token/refresh', { refreshToken: this.token.refreshToken }, 'auth', 'POST', undefined, signal);
	}

	private async saveRenewal(scope: RenewalScope, response: Response, owner: typeof this.token) {
		const data = await response.json().catch(() => undefined);
		if (this.token !== owner) return false;
		if (isNativeHidive(owner.auth_type)) {
			const subject = tokenClaims(owner.authorisationToken)?.sub;
			if (!hasCredential(subject)) return false;
			const next = this.nativeCredentials(data, subject);
			return !!next && next.viewing_profile_id === owner.viewing_profile_id && this.saveSession(next);
		}
		const tokens = scope === 'recovery' ? data?.authentication : data;
		if (!hasCredential(tokens?.authorisationToken) || accessTokenExpired(tokens.authorisationToken)) return false;
		if (owner.auth_type === 'web' && owner.viewing_profile_id !== undefined) {
			const next = accountTokenIdentity(tokens.authorisationToken);
			if (!next || next.subject !== tokenClaims(owner.authorisationToken)?.sub || next.profileId !== owner.viewing_profile_id) return false;
			if (tokens.refreshToken !== undefined && !isHidiveHeaderCredential(tokens.refreshToken)) return false;
		}
		return this.saveSession(tokens);
	}

	private statusIdentity(token = this.token): string {
		const subject = tokenClaims(token.authorisationToken)?.sub;
		return typeof subject === 'string' && subject ? subject : token.authorisationToken;
	}

	private async checkStatus(): Promise<boolean> {
		if (!this.hasAccountSession()) {
			console.error(this.signInRequired);
			return false;
		}
		const expired = accessTokenExpired(this.token.authorisationToken);
		const expiry = tokenClaims(this.token.authorisationToken)?.exp;
		const expiresAt = typeof expiry === 'number' ? new Date(expiry * 1000) : undefined;
		console.info(
			expiresAt && Number.isFinite(expiresAt.getTime())
				? `Saved access token ${expired ? 'expired' : 'expires'}: ${expiresAt.toLocaleString()} (local).`
				: 'Saved access token expiry: unknown.'
		);

		const directory = yamlCfg.cfgDir;
		const identity = this.statusIdentity();
		const saved = new Map(hidiveRateScopes.map((scope) => [scope, readRateLimit(directory, identity, { provider: 'hd', scope, slot: this.token.auth_type ?? 'api' })]));
		let liveLimit = false;
		const reportSaved = () => {
			let observed = liveLimit;
			for (const [scope, record] of saved) {
				if (!record) continue;
				observed = true;
				console.info(`Last ${scope} HTTP 429: ${new Date(record.observed).toLocaleString()} (local), ${savedRateWait(record) ?? 'Retry-After unknown'}.`);
			}
			if (!observed) console.info('No recorded HIDIVE account API HTTP 429 responses.');
		};
		const renewalScope = this.renewalScope;
		const owner = this.accountClient;
		const wait = Math.max(remainingRateWait(saved.get('series')), expired ? remainingRateWait(saved.get(renewalScope)) : 0);
		if (wait > 0) {
			if (this.token.account_info) this.printAccount();
			reportSaved();
			console.warn(`Catalog check deferred for ${Math.ceil(wait / 1000)}s (saved wait).`);
			return false;
		}

		const indicator = new WorkingIndicator(
			!this.debug && !!process.stdout.isTTY && !!process.env.TERM && process.env.TERM !== 'dumb',
			undefined,
			'Checking HIDIVE catalog status'
		);
		const controller = new AbortController();
		const cancel = () => controller.abort();
		const deadline = () => AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
		let accountShown = false;
		process.once('SIGINT', cancel);
		process.once('SIGTERM', cancel);
		indicator.start();
		try {
			if (expired) {
				const renewal = await this.checkAccountRefresh(deadline());
				if (!renewal.ok) {
					if ((renewal.res ?? renewal.error?.res)?.status === 429) {
						saved.delete(renewalScope);
						liveLimit = true;
					}
					return false;
				}
			}
			// Use a known series to check catalog access without creating a playback session.
			if (owner !== this.accountClient) return false;
			const id = 3926;
			const catalogDeadline = deadline();
			const result = await this.apiReqOnce(seriesPath(id), '', 'auth', 'GET', undefined, catalogDeadline);
			if (!result.ok || !result.res) {
				if ((result.res ?? result.error?.res)?.status === 429) {
					saved.delete('series');
					liveLimit = true;
				}
				console.error('HIDIVE catalog access could not be verified.');
				return false;
			}
			const series = await result.res.json().catch(() => undefined);
			if (series?.id !== id || !Array.isArray(series.seasons)) {
				console.error('HIDIVE catalog returned unexpected series data.');
				return false;
			}
			accountShown = await this.showAccount(owner, catalogDeadline);
			if (!accountShown) return false;
			console.info(`HIDIVE catalog access confirmed (HTTP ${result.res.status}).`);
			return true;
		} finally {
			process.off('SIGINT', cancel);
			process.off('SIGTERM', cancel);
			indicator.stop();
			if (!accountShown && this.accountClient === owner && this.token.account_info?.email) this.printAccount();
			reportSaved();
		}
	}

	private printAccount(country?: string) {
		const display = (value: unknown) =>
			typeof value === 'string'
				? value
						.replace(/[\p{C}]/gu, '')
						.trim()
						.slice(0, 254)
				: '';
		const info = this.token.account_info;
		const email = display(info?.email);
		if (this.debug) {
			const profile = this.token.web_auth_profile;
			const type =
				this.token.auth_type === 'web' ? ['web', display(profile?.deviceType) || display(profile?.browser)].filter(Boolean).join(' · ') : (this.token.auth_type ?? 'api');
			console.debug(`[DEBUG] HIDIVE session: ${type}`);
			if (this.token.viewing_profile_id !== undefined) console.debug(`[DEBUG] HIDIVE viewing profile: ${display(this.token.viewing_profile_id) || 'account default'}`);
		}
		printAccountDetails(console, { ...(email && { user: email }), ...(country && { country }) });
	}

	private async readAccountProfile(signal: AbortSignal, saveEmail = true): Promise<{ valid: boolean; email?: string; status?: number }> {
		const previous = this.token;
		if (signal.aborted) return { valid: false };
		const result = await this.apiReqOnce(accountProfilePath, '', 'auth', 'GET', undefined, signal).catch((): HidiveApiResult => ({ ok: false }));
		if (!result.ok || !result.res?.ok) return { valid: false, status: (result.res ?? result.error?.res)?.status };
		const profile = await result.res.json().catch(() => undefined);
		if (previous !== this.token || signal.aborted) return { valid: false };
		if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return { valid: false, status: result.res.status };
		const email = hasCredential(profile.contactEmail) ? profile.contactEmail.trim() : undefined;
		if (profile.error != null || (!email && !hasCredential(profile.name?.fullName))) return { valid: false, status: result.res.status };
		if (saveEmail && email && previous.account_info?.email !== email) {
			const account_info = { ...previous.account_info, email };
			// Preserve saved address metadata and the credential generation during a metadata update.
			if (yamlCfg.saveNewHDToken({ ...previous, account_info }, previous)) previous.account_info = account_info;
		}
		return { valid: true, email };
	}

	private async readCallerCountry(signal: AbortSignal): Promise<{ country?: string; rateLimited?: boolean }> {
		if (signal.aborted) return {};
		const result = await this.apiReqOnce(callerCountryPath, '', 'auth', 'GET', undefined, signal).catch((): HidiveApiResult => ({ ok: false }));
		if ((result.res ?? result.error?.res)?.status === 429) return { rateLimited: true };
		if (!result.ok || !result.res?.ok) return {};
		const data = await result.res.json().catch(() => undefined);
		const code = data?.callerCountryCode;
		return !signal.aborted && typeof code === 'string' && /^[A-Z]{2}$/i.test(code) ? { country: code.toUpperCase() } : {};
	}

	private async showAccount(owner: HidiveClient, parentSignal?: AbortSignal) {
		if (owner !== this.accountClient) return false;
		if (this.accountReport?.owner !== owner) {
			const result = (async () => {
				const timeout = AbortSignal.timeout(10_000);
				const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
				const profile = this.token.account_info?.email ? undefined : await this.readAccountProfile(signal);
				if (owner !== this.accountClient) return false;
				const location = profile?.status === 429 ? {} : await this.readCallerCountry(signal);
				if (owner !== this.accountClient) return false;
				this.printAccount(location.country);
				return true;
			})();
			this.accountReport = { owner, result };
		}
		return this.accountReport.result;
	}

	private async checkSavedSignIns(): Promise<boolean> {
		const slots = Object.keys(hidiveSignIns) as yamlCfg.HidiveSessionSlot[];
		let saved: ReturnType<typeof yamlCfg.loadNewHDSessions>;
		try {
			saved = yamlCfg.loadNewHDSessions(true);
		} catch {
			for (const slot of slots) console.info(`${hidiveSignIns[slot]}: Unverified (cannot read saved sign-ins)`);
			return false;
		}
		let valid = true;
		let online = true;
		for (const [index, slot] of slots.entries()) {
			if (index > 0) console.info('');
			const token = saved.sessions[slot];
			const label = hidiveSignIns[slot];
			const status: HidiveAuthCheck = token ? await new Hidive(this.debug, true, token).verifySavedAuth(label, online) : { message: 'Not present', invalid: true };
			const signIn = status.invalid ? `. Sign in${token ? ' again' : ''} with \`${hidiveSignInCommand(slot)}\`.` : '';
			console.info(`${label}: ${status.message}${signIn}`);
			valid &&= !!status.valid;
			online &&= !status.rateLimited;
		}
		return valid;
	}

	private async verifySavedAuth(label: string, online: boolean): Promise<HidiveAuthCheck> {
		if (!this.hasAccountSession()) return { message: 'Invalid saved sign-in', invalid: true };
		if (!online) return { message: 'Unverified (skipped after HTTP 429)' };
		const previous = this.token.authorisationToken;
		console.info(`Refreshing HIDIVE ${label} session...`);
		const result = await this.renewForCheck();
		if (!result.ok) {
			const status = (result.res ?? result.error?.res)?.status;
			if (result.appKeyInvalid) return { message: 'Unverified (app key rejected)' };
			if (status === 401) return { message: 'Invalid saved sign-in (refresh rejected)', invalid: true };
			if (result.res?.ok) return { message: 'Unverified (refreshed session could not be saved)' };
			return { message: status ? `Unverified (refresh returned HTTP ${status})` : 'Unverified (refresh failed)', rateLimited: status === 429 };
		}

		const profile = await this.readAccountProfile(AbortSignal.timeout(10_000));
		if (!profile.valid) {
			const status = profile.status;
			const reason = status === undefined ? 'profile request unavailable' : status >= 200 && status < 300 ? 'unexpected profile response' : `profile returned HTTP ${status}`;
			return { message: `Unverified (${reason})`, rateLimited: status === 429 };
		}
		const location = await this.readCallerCountry(AbortSignal.timeout(5_000));
		this.printAccount(location.country);
		return { message: this.token.authorisationToken === previous ? 'Valid' : 'Valid (refreshed)', valid: true, rateLimited: location.rateLimited };
	}

	public async checkAuth(signal?: AbortSignal): Promise<boolean> {
		return (await this.checkAccountRefresh(signal)).ok;
	}

	private async renewForCheck(signal?: AbortSignal): Promise<HidiveApiResult> {
		const owner = this.token;
		const scope = this.renewalScope;
		const result = await this.requestRenewal(scope, signal);
		if (!result.ok || !result.res) return { ...result, ok: false };
		return { ...result, ok: await this.saveRenewal(scope, result.res, owner) };
	}

	private async checkAccountRefresh(signal?: AbortSignal): Promise<HidiveApiResult> {
		if (!this.hasAccountSession()) {
			console.error(this.signInRequired);
			return { ok: false };
		}
		const previous = this.token.authorisationToken;
		const result = await this.renewForCheck(signal);
		if (result.ok) console.info(this.token.authorisationToken === previous ? 'HIDIVE account session is valid.' : 'HIDIVE account session is valid. Refreshed sign-in saved.');
		else if (result.res?.ok) console.error('HIDIVE account session could not be verified because the refreshed session could not be saved.');
		else if (isUnauthorized(result) && !result.appKeyInvalid) console.error(this.signInRequired);
		else if (!result.appKeyInvalid) console.error('HIDIVE account session could not be verified. Try again later.');
		return result;
	}

	private async recoverSession(scope = this.renewalScope): Promise<RecoveryResult> {
		if (!this.hasAccountSession()) return 'sign-in-required';
		const owner = this.token;
		const authReq = await this.requestRenewal(scope);
		if (owner !== this.token) return 'failed';
		if (!authReq.ok || !authReq.res) {
			if (authReq.appKeyInvalid) return 'invalid-api-key';
			if (scope === 'recovery') {
				console.error('Failed to initialize session.');
				return isUnauthorized(authReq) ? 'retry' : 'failed';
			}
			if (isUnauthorized(authReq)) return 'retry';
			if (authReq.error?.name === 'AuthHttp2RequiredError' || (authReq.res ?? authReq.error?.res)?.status === 429) return 'failed';
			console.error('Token refresh failed, reinitializing session...');
			return this.recoverSession('recovery');
		}
		return (await this.saveRenewal(scope, authReq.res, owner)) ? 'success' : 'failed';
	}

	public async refreshToken(): Promise<boolean | 'invalid-api-key'> {
		const result = await this.runRecovery(() => this.recoverSession());
		if (result === 'sign-in-required') console.error(this.signInRequired);
		return result === 'invalid-api-key' ? result : result === 'success';
	}

	public async initSession(): Promise<boolean> {
		const result = await this.runRecovery(() => this.recoverSession('recovery'));
		if (result === 'sign-in-required') console.error(this.signInRequired);
		return result === 'success';
	}

	public async doSearch(data: SearchData, showSeasonIds = false): Promise<SearchResponse> {
		const categories = { live_event: 'LIVE_EVENT', video: 'VOD_VIDEO', playlist: 'VOD_PLAYLIST', series: 'VOD_SERIES' };
		const type = showSeasonIds ? (data['search-type'] ?? 'all') : 'all';
		const selected = Object.entries(categories).filter(([key]) => type === 'all' || key === type);
		if (!selected.length) {
			console.error('HIDIVE --search-type accepts all, series, video, playlist or live_event.');
			return { isOk: false, reason: new Error('Invalid HIDIVE search type') };
		}
		const owner = this.accountClient;
		if (this.hasAccountSession() && !(await this.showAccount(owner))) return { isOk: false, reason: new Error('HIDIVE sign-in changed') };
		const searchReq = await this.req.getData(
			'https://h99xldr8mj-dsn.algolia.net/1/indexes/*/queries?x-algolia-agent=Algolia%20for%20JavaScript%20(3.35.1)%3B%20Browser&x-algolia-application-id=H99XLDR8MJ&x-algolia-api-key=e55ccb3db0399eabe2bfc37a0314c346',
			{
				method: 'POST',
				headers: clientHeaders(this.accountClient),
				body: JSON.stringify({
					requests: selected.map(([, facet]) => ({
						indexName: 'prod-dce.hidive-livestreaming-events',
						params: new URLSearchParams({
							query: data.search,
							facetFilters: JSON.stringify([`type:${facet}`]),
							hitsPerPage: '25',
							...(data.page ? { page: String(data.page - 1) } : {})
						}).toString()
					}))
				})
			}
		);
		if (!searchReq.ok || !searchReq.res) {
			console.error('Search FAILED!');
			return { isOk: false, reason: new Error('Search failed. No more information provided') };
		}
		const searchData = JSON.parse(await searchReq.res.text()) as NewHidiveSearch;
		const searchItems = searchData.results.flatMap((category) => category.hits);
		const seasonLists = showSeasonIds ? await this.searchSeasonIds(searchItems) : undefined;
		console.info('Search Results:');
		for (const hit of searchItems) {
			const fullType = hit.type === 'VOD_SERIES' ? `Z.${hit.id}` : hit.type === 'VOD_VIDEO' ? `E.${hit.id}` : `${hit.type} #${hit.id}`;
			const seasonLabel = hit.seasonsCount === 1 ? 'Season' : 'Seasons';
			console.log(`[${fullType}] ${hit.name} ${hit.seasonsCount ? `(${hit.seasonsCount} ${seasonLabel})` : ''}`);
			if (seasonLists && hit.type === 'VOD_SERIES') {
				const list = seasonLists.get(hit.id);
				for (const season of list?.seasons ?? []) {
					const title = season.title || (Number.isSafeInteger(season.seasonNumber) ? `Season ${season.seasonNumber}` : 'Season');
					console.log(`  [S.${season.id}] ${title}`);
				}
				if (!list?.complete) console.info(`  ${list?.seasons.length ? 'Season list incomplete' : 'Season IDs unavailable'}.`);
				else if (list.seasons.length < hit.seasonsCount)
					console.info(`  HIDIVE returned ${list.seasons.length} of ${hit.seasonsCount} advertised ${seasonLabel.toLowerCase()}.`);
				else if (!list.seasons.length) console.info('  No seasons found.');
			}
		}
		return {
			isOk: true,
			value: searchItems
				.filter((a) => a.type == 'VOD_SERIES')
				.flatMap((a): SearchResponseItem => {
					return {
						id: a.id + '',
						image: a.coverUrl ?? '/notFound.png',
						name: a.name,
						rating: -1,
						desc: a.description
					};
				})
		};
	}

	private async searchSeasonIds(hits: Hit[]) {
		const ids = new Set(hits.filter((hit) => hit.type === 'VOD_SERIES' && Number.isSafeInteger(hit.id) && hit.id > 0).map((hit) => hit.id));
		const lists = new Map<number, SearchSeasons>();
		if (!ids.size) return lists;
		// Use one catalogue guest token for this search page without changing the saved sign-in.
		const catalogue = new Hidive(this.debug, true, {});
		const deadline = AbortSignal.timeout(25_000);
		const requestSignal = () => AbortSignal.any([deadline, AbortSignal.timeout(6_000)]);
		const guest = await catalogue.apiReqOnce('/v2/login/guest/checkin', '', 'none', 'POST', undefined, requestSignal());
		if (!guest.ok || !guest.res) return lists;
		const token = (await guest.res.json().catch(() => undefined))?.authorisationToken;
		if (!isHidiveHeaderCredential(token)) return lists;
		for (const id of ids) {
			const list: SearchSeasons = { seasons: [], complete: false };
			lists.set(id, list);
			const knownSeasons = new Set<number>();
			const seenCursors = new Set<number>();
			let lastSeen: number | undefined;
			let everySeasonHasAnId = true;
			while (!deadline.aborted) {
				// Match the search and guest request's proxy mode for every catalogue page.
				const result = await catalogue.apiReqOnce(seriesPath(id, lastSeen), '', 'other', 'GET', `Bearer ${token}`, requestSignal(), { optionalNotFound: true });
				const response = result.res ?? result.error?.res;
				if (!result.ok || !response?.ok) {
					await response?.body?.cancel().catch(() => {});
					if (!response || result.appKeyInvalid || response.status === 401 || response.status === 429 || response.status >= 500 || playbackFallbackBlocked(response))
						return lists;
					break;
				}
				const page = (await response.json().catch(() => undefined)) as NewHidiveSeries | undefined;
				if (page?.id !== id || !Array.isArray(page.seasons)) break;
				for (const season of page.seasons) {
					if (!season || !Number.isSafeInteger(season.id) || season.id <= 0) everySeasonHasAnId = false;
					else if (!knownSeasons.has(season.id)) {
						knownSeasons.add(season.id);
						list.seasons.push(season);
					}
				}
				if (page.paging?.moreDataAvailable === false) {
					list.complete = everySeasonHasAnId;
					break;
				}
				const cursor = page.paging?.lastSeen;
				if (!page.paging?.moreDataAvailable || !Number.isSafeInteger(cursor) || cursor <= 0 || seenCursors.has(cursor)) break;
				seenCursors.add(cursor);
				lastSeen = cursor;
			}
			if (deadline.aborted) return lists;
		}
		return lists;
	}

	public async getSeries(id: number, owner = this.accountClient, lastSeen?: number) {
		const getSeriesData = await this.apiReq(seriesPath(id, lastSeen), '', 'auth', 'GET', undefined, owner);
		if (!getSeriesData.ok || !getSeriesData.res) {
			console.error('Failed to get Series Data');
			return { isOk: false };
		}
		const seriesData = JSON.parse(await getSeriesData.res.text()) as NewHidiveSeries;
		return { isOk: true, value: seriesData };
	}

	/**
	 * Function to get the season data from the API
	 * @param id ID of the season
	 * @param lastSeen Last episode ID seen, used for paging
	 * @returns
	 */
	public async getSeason(id: number, lastSeen?: number, owner = this.accountClient) {
		const getSeasonData = await this.apiReq(`/v4/season/${id}?rpp=20${lastSeen ? '&lastSeen=' + lastSeen : ''}`, '', 'auth', 'GET', undefined, owner);
		if (!getSeasonData.ok || !getSeasonData.res) {
			console.error('Failed to get Season Data');
			return { isOk: false };
		}
		const seasonData = JSON.parse(await getSeasonData.res.text()) as NewHidiveSeason;
		return { isOk: true, value: seasonData };
	}

	private async getEpisodeData(id: number, owner = this.accountClient, includePlayback = true): Promise<NewHidiveEpisode | undefined> {
		const result = await this.apiReq(`/v4/vod/${id}${includePlayback ? '?includePlaybackDetails=URL' : ''}`, '', 'auth', 'GET', undefined, owner);
		if (result.ok && result.res) {
			try {
				return JSON.parse(await result.res.text()) as NewHidiveEpisode;
			} catch {
				console.error('HIDIVE V4 episode metadata could not be read.');
			}
		}
	}

	private async getEpisodePlayback(episode: NewHidiveEpisode, owner = this.accountClient): Promise<NewHidivePlayback | undefined> {
		if (!episode.playerUrlCallback || owner !== this.accountClient) return;
		const options = { headers: clientHeaders(owner), quietDebug: true, traceHttp: true };
		let result = await this.req.getData(episode.playerUrlCallback, options);
		if (canRecoverAccountPlayback(result)) {
			console.warn('HIDIVE playback authorization expired. Requesting a fresh playback link in 1 second.');
			await delay(1000);
			const renewed = await this.getEpisodeData(episode.id, owner);
			if (renewed?.id !== episode.id || !renewed.playerUrlCallback) return;
			result = await this.req.getData(renewed.playerUrlCallback, options);
		}
		if (result.ok && result.res) {
			try {
				return JSON.parse(await result.res.text()) as NewHidivePlayback;
			} catch {
				console.error('HIDIVE V4 playback details could not be read.');
			}
		}
	}

	private async getV4PlaybackEpisode(id: number, owner: HidiveClient, includePlayback = true): Promise<PlaybackEpisode | undefined> {
		const episode = await this.getEpisodeData(id, owner, includePlayback);
		return episode?.id === id ? { episode } : undefined;
	}

	private async getPlaybackEpisode(id: number, owner: HidiveClient): Promise<PlaybackEpisode | undefined> {
		const result = await this.apiReq(`${v5ManifestPrefix}${id}?includePlaybackDetails=URL&displayGeoblocked=HIDE`, hidiveV5Body, 'auth', 'POST', undefined, owner);
		if (owner !== this.accountClient || result.appKeyInvalid) return;
		const response = result.res ?? result.error?.res;
		if (!result.ok && !(await v5RouteUnavailable(response, result.error))) return;
		if (result.ok && result.res) {
			const data = (await result.res.json().catch(() => undefined)) as (NewHidiveEpisode & { error?: unknown; streams?: (Format & { protocol?: string })[] }) | undefined;
			if (data?.error) {
				console.error('HIDIVE V5 playback was rejected.');
				return;
			}
			if (data?.id !== undefined && data.id !== id) {
				console.error('HIDIVE V5 playback returned a different episode ID.');
				return;
			}
			if (data?.id === id && typeof data.title === 'string' && Array.isArray(data.streams)) {
				const dash = data.streams.filter(
					(stream) => stream?.protocol === 'DASH' && httpsMediaUrl(stream.url) && (fairPlayDescriptor(stream) || supportedHidiveV5Dash(stream))
				);
				const hls = data.streams.filter((stream) => stream?.protocol === 'HLS' && httpsMediaUrl(stream.url));
				if (dash.length || hls.some(fairPlayDescriptor)) return { episode: data, inline: { dash, hls } };
			}
		}
		if (playbackFallbackBlocked(response)) return;
		console.warn('HIDIVE V5 playback unavailable. Trying V4 playback.');
		return this.getV4PlaybackEpisode(id, owner);
	}

	private async languageCataloguePages<T extends { id: number; paging?: { moreDataAvailable: boolean; lastSeen: number } }>(
		id: number,
		read: (id: number, lastSeen?: number) => Promise<{ isOk: boolean; value?: T }>
	) {
		const pages: T[] = [];
		const cursors = new Set<number>();
		let cursor: number | undefined;
		while (true) {
			const result = await read(id, cursor);
			const page = result.isOk ? result.value : undefined;
			if (page?.id !== id) return;
			pages.push(page);
			if (!page.paging?.moreDataAvailable) return pages;
			cursor = page.paging.lastSeen;
			if (!Number.isSafeInteger(cursor) || cursor <= 0 || cursors.has(cursor)) return;
			cursors.add(cursor);
		}
	}

	private async checkLanguages(options: ReturnType<typeof yargs.appArgv>): Promise<boolean> {
		const parent = options.s ?? options.srz;
		const targets = parent
			? [parent]
			: (options.e ?? '')
					.trim()
					.split(/[,\s]+/)
					.filter(Boolean);
		if (!targets.length || targets.some((target) => !/^\d+$/.test(target) || !Number.isSafeInteger(Number(target)) || Number(target) <= 0)) {
			console.error('Use --checklangs with -s SEASON_ID, --srz SERIES_ID or -e CONTENT_ID.');
			return false;
		}
		const [id] = targets.map(Number);
		const sessions = this.mediaSessions({ ...options, novids: true, noaudio: false });
		if (!sessions) return false;
		const service = sessions.audio;
		const owner = sessions.audioOwner;
		let episodes: HidiveLanguageEpisode[];
		if (options.s || options.srz) {
			const ids = new Set<number>();
			if (options.s) ids.add(id);
			else {
				const series = await service.languageCataloguePages(id, (seriesId, cursor) => service.getSeries(seriesId, owner, cursor));
				if (!series || series.some((page) => !Array.isArray(page.seasons))) {
					console.error('HIDIVE series catalogue could not be read completely.');
					return false;
				}
				for (const page of series) {
					for (const season of page.seasons) {
						if (!Number.isSafeInteger(season?.id) || season.id <= 0) {
							console.error('HIDIVE series returned an invalid season ID.');
							return false;
						}
						ids.add(season.id);
					}
				}
			}
			const selected = parseSelect(options.e ?? '');
			const byId = new Map<number, HidiveLanguageEpisode>();
			for (const seasonId of ids) {
				const pages = await service.languageCataloguePages(seasonId, (season, cursor) => service.getSeason(season, cursor, owner));
				if (!pages || pages.some((page) => !Array.isArray(page.episodes))) {
					console.error(`HIDIVE season ${seasonId} catalogue could not be read completely.`);
					return false;
				}
				for (const { episodes: rows } of pages) {
					for (const row of rows) {
						if (!Number.isSafeInteger(row?.id) || row.id <= 0 || typeof row.title !== 'string') continue;
						if (row.duration === 10 || /\d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2} UTC/.test(row.title)) continue;
						const number = row.title.includes(' - ') ? parseFloat(row.title.split(' - ')[0].replace('E', '')) : row.episodeInformation?.episodeNumber;
						if (options.all || !options.e || selected.isSelected([String(number), String(row.id)]) !== !!options.but) byId.set(row.id, row);
					}
				}
			}
			episodes = [...byId.values()];
		} else episodes = [...new Set(targets.map(Number))].map((contentId) => ({ id: contentId, title: `Content ${contentId}` }));
		if (!episodes.length) {
			console.error('No HIDIVE episodes matched the selection.');
			return false;
		}
		for (const row of episodes) {
			if (options.offlineLic) {
				const episode = row.contentDownload?.permission && Array.isArray(row.offlinePlaybackLanguages) ? row : await service.getEpisodeData(row.id, owner, false);
				if (episode?.id !== row.id) {
					console.error(`HIDIVE content ${row.id} did not return offline catalogue metadata.`);
					return false;
				}
				console.info(`[E.${episode.id}] ${episode.title}`);
				console.info(`  Offline availability: ${episode.contentDownload?.permission === 'ALLOWED' ? 'Allowed' : (episode.contentDownload?.permission ?? 'Unreported')}`);
				const audio = Array.isArray(episode.offlinePlaybackLanguages) ? compactHidiveLanguageTags(episode.offlinePlaybackLanguages) : '';
				console.info(`    - Versions (catalogue): ${audio || 'Unreported'}`);
				console.info('    - Subtitles (catalogue): Unreported');
				continue;
			}
			const lookup = await service.getPlaybackEpisode(row.id, owner);
			if (!lookup) {
				console.error(`HIDIVE content ${row.id} did not return playback language metadata.`);
				return false;
			}
			const playback = lookup.inline ?? (httpsMediaUrl(lookup.episode.playerUrlCallback) && (await service.getEpisodePlayback(lookup.episode, owner)));
			const dash = playback && (Array.isArray(playback.dash) ? playback.dash : []).find((stream) => httpsMediaUrl(stream?.url) && !fairPlayDescriptor(stream));
			if (!dash || owner !== service.accountClient) {
				console.error(`HIDIVE episode ${row.id} did not offer a supported DASH manifest for language inspection.`);
				return false;
			}
			const result = await service.req.getData(dash.url, {
				headers: clientHeaders(owner),
				quietDebug: true,
				redirect: 'manual',
				signal: AbortSignal.timeout(playbackDiscoveryTimeoutMs)
			});
			const body = result.ok && result.res ? await result.res.text().catch(() => undefined) : undefined;
			if (!body || !usableV5Mpd(body, dash.drm?.jwtToken)) {
				console.error(`HIDIVE episode ${row.id} returned an unreadable DASH manifest for language inspection.`);
				return false;
			}
			try {
				const read = inspectDash as unknown as (xml: string, opts: { manifestUri: string }) => ReturnType<typeof inspectDash>;
				const audio = Object.values(read(body, { manifestUri: dash.url }).mediaGroups?.AUDIO?.audio ?? {}).flatMap((track) =>
					typeof track.language === 'string' && track.language ? [track.language] : []
				);
				const subs = Array.isArray(dash.subtitles)
					? dash.subtitles.flatMap((sub) => (sub?.format === 'vtt' && sub.language && httpsMediaUrl(sub.url) ? [sub.language] : []))
					: [];
				console.info(`[E.${lookup.episode.id}] ${lookup.episode.title}`);
				console.info(`    - Versions: ${compactHidiveLanguageTags(audio) || 'Unreported'}`);
				console.info(`    - Subtitles: ${compactHidiveLanguageTags(subs, false) || (Array.isArray(dash.subtitles) ? 'None advertised' : 'Unreported')}`);
			} catch {
				console.error(`HIDIVE episode ${row.id} language tracks could not be read.`);
				return false;
			}
		}
		return true;
	}

	private async sampleSeasonSubtitles(season: NewHidiveSeason, owner: HidiveClient): Promise<string[]> {
		const sample = season.episodes[0];
		if (!sample) return [];
		const episode = await this.getEpisodeData(sample.id, owner);
		const playback = episode?.id === sample.id && (await this.getEpisodePlayback(episode, owner));
		if (!playback) {
			console.warn(`Failed to sample subtitles for season ${season.id}`);
			return [];
		}
		const locales = (playback.dash?.[0]?.subtitles ?? [])
			.filter((sub) => sub.format === 'vtt')
			.map((sub) => langsData.languages.find((lang) => lang.new_hd_locale === sub.language)?.hd_locale)
			.filter((locale): locale is string => typeof locale === 'string');
		return [...new Set(locales)];
	}

	public async listSeries(id: number, sessions?: MediaSessions) {
		const owner = sessions?.primaryOwner ?? this.accountClient;
		const subtitleSession = sessions?.audio ?? this;
		const subtitleOwner = sessions?.audioOwner ?? owner;
		const series = await this.getSeries(id, owner);
		if (!series.isOk || !series.value) {
			console.error('Failed to list series data: Failed to get series');
			return { isOk: false };
		}
		if (!(await this.showAccount(owner))) return { isOk: false };
		console.info(`[Z.${series.value.id}] ${series.value.title} (${series.value.seasons.length} Seasons)`);
		if (series.value.seasons.length === 0) {
			console.info('  No Seasons found!');
			return { isOk: false };
		}
		const episodes: Episode[] = [];
		for (const seasonData of series.value.seasons) {
			const season = await this.getSeason(seasonData.id, undefined, owner);
			if (!season.isOk || !season.value) {
				console.error('Failed to list series data: Failed to get season ' + seasonData.id);
				return { isOk: false };
			}
			console.info(`  [S.${season.value.id}] ${season.value.title} (${season.value.episodeCount} Episodes)`);
			while (season.value.paging.moreDataAvailable) {
				const seasonPage = await this.getSeason(seasonData.id, season.value.paging.lastSeen, owner);
				if (!seasonPage.isOk || !seasonPage.value) break;
				season.value.episodes = season.value.episodes.concat(seasonPage.value.episodes);
				season.value.paging.lastSeen = seasonPage.value.paging.lastSeen;
				season.value.paging.moreDataAvailable = seasonPage.value.paging.moreDataAvailable;
			}
			const subLocales = await subtitleSession.sampleSeasonSubtitles(season.value, subtitleOwner);
			for (const episode of season.value.episodes) {
				const datePattern = /\d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2} UTC/;
				if (episode.title.includes(' - ')) {
					episode.episodeInformation.episodeNumber = parseFloat(episode.title.split(' - ')[0].replace('E', ''));
					episode.title = episode.title.split(' - ')[1];
				}
				//S${episode.episodeInformation.seasonNumber}E${episode.episodeInformation.episodeNumber} -
				if (!datePattern.test(episode.title) && episode.duration !== 10) {
					episodes.push(episode);
				}
				console.info(`    [E.${episode.id}] ${episode.title}`);
				const audioLocales = compactHidiveLanguageTags(episode.offlinePlaybackLanguages ?? []);
				if (audioLocales) {
					console.info(`      - Versions: ${audioLocales}`);
				}
				if (subLocales.length > 0) {
					console.info(`      - Subtitles: ${subLocales.join(', ')}`);
				}
			}
		}
		return { isOk: true, value: episodes, series: series.value };
	}

	public async listSeason(id: number, sessions?: MediaSessions) {
		const owner = sessions?.primaryOwner ?? this.accountClient;
		const subtitleSession = sessions?.audio ?? this;
		const subtitleOwner = sessions?.audioOwner ?? owner;
		const season = await this.getSeason(id, undefined, owner);
		if (!season.isOk || !season.value) {
			console.error('Failed to list series data: Failed to get season ' + id);
			return { isOk: false };
		}
		if (!(await this.showAccount(owner))) return { isOk: false };
		console.info(`  [S.${season.value.id}] ${season.value.title} (${season.value.episodeCount} Episodes)`);
		while (season.value.paging.moreDataAvailable) {
			const seasonPage = await this.getSeason(id, season.value.paging.lastSeen, owner);
			if (!seasonPage.isOk || !seasonPage.value) break;
			season.value.episodes = season.value.episodes.concat(seasonPage.value.episodes);
			season.value.paging.lastSeen = seasonPage.value.paging.lastSeen;
			season.value.paging.moreDataAvailable = seasonPage.value.paging.moreDataAvailable;
		}
		const subLocales = await subtitleSession.sampleSeasonSubtitles(season.value, subtitleOwner);
		const episodes: Episode[] = [];
		for (const episode of season.value.episodes) {
			const datePattern = /\d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2} UTC/;
			if (episode.title.includes(' - ')) {
				episode.episodeInformation.episodeNumber = parseFloat(episode.title.split(' - ')[0].replace('E', ''));
				episode.title = episode.title.split(' - ')[1];
			}
			//S${episode.episodeInformation.seasonNumber}E${episode.episodeInformation.episodeNumber} -
			if (!datePattern.test(episode.title) && episode.duration !== 10) {
				episodes.push(episode);
			}
			console.info(`    [E.${episode.id}] ${episode.title}`);
			const audioLocales = compactHidiveLanguageTags(episode.offlinePlaybackLanguages ?? []);
			if (audioLocales) {
				console.info(`      - Versions: ${audioLocales}`);
			}
			if (subLocales.length > 0) {
				console.info(`      - Subtitles: ${subLocales.join(', ')}`);
			}
		}
		const series: NewHidiveSeriesExtra = { ...season.value.series, season: season.value };
		return { isOk: true, value: episodes, series: series };
	}

	/**
	 * Lists the requested series, and returns the selected episodes
	 * @param id Series ID
	 * @param e Selector
	 * @param but Download all but selected videos
	 * @param all Whether to download all available videos
	 * @returns
	 */
	public async selectSeries(id: number, e: string | undefined, but: boolean, all: boolean, sessions?: MediaSessions) {
		const getShowData = await this.listSeries(id, sessions);
		if (!getShowData.isOk || !getShowData.value) {
			return { isOk: false, value: [] };
		}
		const showData = getShowData.value;
		const doEpsFilter = parseSelect(e as string);
		// build selected episodes
		const selEpsArr: NewHidiveEpisodeExtra[] = [];
		let ovaSeq = 1;
		let movieSeq = 1;
		for (let i = 0; i < showData.length; i++) {
			const titleId = showData[i].id;
			const seriesTitle = getShowData.series.title;
			const seasonTitle = getShowData.series.seasons[showData[i].episodeInformation.seasonNumber - 1]?.title ?? seriesTitle;
			let nameLong = showData[i].title;
			if (nameLong.match(/OVA/i)) {
				nameLong = 'ova' + ('0' + ovaSeq).slice(-2);
				ovaSeq++;
			} else if (nameLong.match(/Theatrical/i)) {
				nameLong = 'movie' + ('0' + movieSeq).slice(-2);
				movieSeq++;
			}
			let selMark = '';
			if (
				all ||
				(but && !doEpsFilter.isSelected([parseFloat(showData[i].episodeInformation.episodeNumber + '') + '', showData[i].id + ''])) ||
				(!but && doEpsFilter.isSelected([parseFloat(showData[i].episodeInformation.episodeNumber + '') + '', showData[i].id + '']))
			) {
				selEpsArr.push({ isSelected: true, titleId, nameLong, seasonTitle, seriesTitle, ...showData[i] });
				selMark = '✓ ';
			}
			console.info(
				'%s[%s] [%s] %s',
				selMark,
				'S' + parseFloat(showData[i].episodeInformation.seasonNumber + '') + 'E' + parseFloat(showData[i].episodeInformation.episodeNumber + ''),
				'E.' + (showData[i].id ?? 0),
				showData[i].title
			);
		}
		return { isOk: true, value: selEpsArr, showData: getShowData.series };
	}

	/**
	 * Lists the requested season, and returns the selected episodes
	 * @param id Season ID
	 * @param e Selector
	 * @param but Download all but selected videos
	 * @param all Whether to download all available videos
	 * @returns
	 */
	public async selectSeason(id: number, e: string | undefined, but: boolean, all: boolean, sessions?: MediaSessions) {
		const getShowData = await this.listSeason(id, sessions);
		if (!getShowData.isOk || !getShowData.value) {
			return { isOk: false, value: [] };
		}
		const showData = getShowData.value;
		const doEpsFilter = parseSelect(e as string);
		// build selected episodes
		const selEpsArr: NewHidiveEpisodeExtra[] = [];
		let ovaSeq = 1;
		let movieSeq = 1;
		for (let i = 0; i < showData.length; i++) {
			const titleId = showData[i].id;
			const seriesTitle = getShowData.series.title;
			const seasonTitle = getShowData.series.season.title;
			let nameLong = showData[i].title;
			if (nameLong.match(/OVA/i)) {
				nameLong = 'ova' + ('0' + ovaSeq).slice(-2);
				ovaSeq++;
			} else if (nameLong.match(/Theatrical/i)) {
				nameLong = 'movie' + ('0' + movieSeq).slice(-2);
				movieSeq++;
			}
			let selMark = '';
			if (
				all ||
				(but && !doEpsFilter.isSelected([parseFloat(showData[i].episodeInformation.episodeNumber + '') + '', showData[i].id + ''])) ||
				(!but && doEpsFilter.isSelected([parseFloat(showData[i].episodeInformation.episodeNumber + '') + '', showData[i].id + '']))
			) {
				selEpsArr.push({ isSelected: true, titleId, nameLong, seasonTitle, seriesTitle, ...showData[i] });
				selMark = '✓ ';
			}
			console.info(
				'%s[%s] %s',
				selMark,
				'S' + parseFloat(showData[i].episodeInformation.seasonNumber + '') + 'E' + parseFloat(showData[i].episodeInformation.episodeNumber + ''),
				showData[i].title
			);
		}
		return { isOk: true, value: selEpsArr, showData: getShowData.series };
	}

	public mediaSessions(options: Record<string, any>): MediaSessions | undefined {
		if (options.offlineLic && !offlineNoticeShown) {
			console.info('Offline route pipeline enabled (--offline-lic). Both vstream & astream tracks use the saved Android phone login.');
			offlineNoticeShown = true;
		}
		const active = this.token.auth_type ?? 'api';
		const video = options.offlineLic ? 'android' : (options.vstream ?? 'api');
		const audio = options.offlineLic ? 'android' : (options.astream ?? 'api');
		const audioOnly = options.novids && !options.noaudio;
		const primary = audioOnly ? audio : video;
		const audioSlot = options.noaudio ? video : audio;
		const tracks: [role: 'Video' | 'Audio', slot: unknown][] = [];
		if (!audioOnly) tracks.push(['Video', video]);
		if (!options.noaudio) tracks.push(['Audio', audio]);
		const sessions = new Map<string, Hidive>([[active, this]]);
		let valid = true;
		for (const [role, slot] of tracks) {
			if (slot !== 'api' && slot !== 'web' && !isNativeHidive(slot)) {
				console.error('HIDIVE stream selection requires api, android, androidtv or web.');
				return;
			}
			const session = sessions.get(slot) ?? new Hidive(this.debug, true, yamlCfg.loadNewHDToken(slot));
			sessions.set(slot, session);
			if (!session.hasAccountSession() || (session.token.auth_type ?? 'api') !== slot) {
				if (options.offlineLic) {
					console.error(`HIDIVE --offline-lic requires a valid saved Android phone sign-in. Run ${hidiveSignInCommand('android')}.`);
					return;
				}
				const missing = Object.keys(session.token).length === 0;
				const problem = missing ? 'has no saved sign-in. Sign in first.' : 'has an invalid saved sign-in. Sign in again.';
				console.error(`${role} endpoint "${slot}" ${problem}\nRun ${hidiveSignInCommand(slot)} and retry your download.\nCheck your saved sign-ins with --check-auth.`);
				valid = false;
			}
		}
		if (!valid) return;
		const first = sessions.get(primary)!;
		const second = sessions.get(audioSlot)!;
		if (first !== second) {
			const firstAccount = tokenClaims(first.token.authorisationToken ?? '')?.sub;
			const secondAccount = tokenClaims(second.token.authorisationToken ?? '')?.sub;
			if (!hasCredential(firstAccount) || firstAccount !== secondAccount) {
				console.error('Mixed HIDIVE streams require two sign-ins for the same account.');
				return;
			}
		}
		return { primary: first, primaryOwner: first.accountClient, audio: second, audioOwner: second.accountClient };
	}

	public async downloadEpisode(selected: NewHidiveEpisodeExtra, options: Record<string, any>, sessions = this.mediaSessions(options)) {
		return reqModule.requestPreview.run(!!options.dryRun, () => this.runEpisode(selected, options, sessions));
	}

	private async runEpisode(selected: NewHidiveEpisodeExtra, options: Record<string, any>, sessions: MediaSessions | undefined) {
		if (!sessions) return { isOk: false };
		const service = sessions.primary;
		const owner = sessions.primaryOwner;
		const playback = await (options.offlineLic ? service.getV4PlaybackEpisode(selected.id, owner, false) : service.getPlaybackEpisode(selected.id, owner));
		if (!playback) {
			console.error('Failed to get episode data');
			return { isOk: false, reason: new Error('Failed to get episode data') };
		}
		return service.downloadSelectedEpisode(playback, selected, options, sessions);
	}

	public async downloadSingleEpisode(id: number, options: Record<string, any>, sessions = this.mediaSessions(options)) {
		return reqModule.requestPreview.run(!!options.dryRun, () => this.runSingleEpisode(id, options, sessions));
	}

	private async runSingleEpisode(id: number, options: Record<string, any>, sessions: MediaSessions | undefined) {
		if (!sessions) return { isOk: false };
		const service = sessions.primary;
		const owner = sessions.primaryOwner;
		const playback = await (options.offlineLic ? service.getV4PlaybackEpisode(id, owner, false) : service.getPlaybackEpisode(id, owner));
		if (!playback) {
			console.error('Failed to get episode data');
			return { isOk: false, reason: new Error('Failed to get episode data') };
		}
		const { episode } = playback;
		if (!options.offlineLic && !playback.inline && !episode.playerUrlCallback) {
			console.error('Failed to download episode: You do not have access to this');
			return { isOk: false, reason: new Error('You do not have access to this') };
		}
		if (episode.title.includes(' - ') && episode.episodeInformation) {
			episode.episodeInformation.episodeNumber = parseFloat(episode.title.split(' - ')[0].replace('E', ''));
			episode.title = episode.title.split(' - ')[1];
		}
		let season: NewHidiveSeason | undefined;
		if (episode.episodeInformation) {
			const result = await service.getSeason(episode.episodeInformation.season, undefined, owner);
			if (!result.isOk || !result.value) {
				console.error('Failed to get season data');
				return { isOk: false, reason: new Error('Failed to get season data') };
			}
			season = result.value;
		} else {
			episode.episodeInformation = { season: 0, seasonNumber: 0, episodeNumber: 0 };
		}
		const selected = {
			...episode,
			nameLong: episode.title,
			titleId: id,
			seasonTitle: season?.title ?? episode.title,
			seriesTitle: season?.series.title ?? episode.title,
			isSelected: true
		};
		return service.downloadSelectedEpisode(playback, selected, options, sessions);
	}

	private async checkHlsFairPlay(body: string, url: string, owner: HidiveClient, options: PlaybackOptions, role: TrackRole, declared: boolean, video?: PlaybackManifest) {
		const parser = new HlsParser();
		const report = (playlist: string, affected: TrackRole, quality?: string) => {
			if (!quality && video) {
				try {
					const visit = inspectDash as unknown as (body: string, options: { manifestUri: string }) => ReturnType<typeof inspectDash>;
					const variants = visit(video.body, { manifestUri: video.dash.url }).playlists;
					const servers = [...new Set(variants.map((item) => new URL(item.resolvedUri).host))];
					const server = servers[(options.x ?? 1) - 1] ?? servers[0];
					const choices = variants
						.filter((item) => new URL(item.resolvedUri).host === server)
						.sort((a, b) => (a.attributes.RESOLUTION?.width ?? 0) - (b.attributes.RESOLUTION?.width ?? 0) || a.attributes.BANDWIDTH - b.attributes.BANDWIDTH);
					const selected = choices[options.q ? Math.min(options.q, choices.length) - 1 : choices.length - 1];
					const dimensions = selected?.attributes.RESOLUTION;
					if (dimensions) quality = `${dimensions.width}x${dimensions.height} (${Math.round(selected.attributes.BANDWIDTH / 1000)} kb/s)`;
				} catch {
					// The protected playlist URL is still useful when the other track has malformed rendition metadata.
				}
			}
			if (quality) console.info('Selected quality:', quality);
			// Keep the playlist URL available for local diagnostics after selection and stop before licensing or segment downloads.
			console.info('Playlist URL:', playlist);
			console.error(`HLS ${affected} playlist. ${new FairPlayError().message}`);
		};
		try {
			parser.push(body);
			parser.end();
		} catch {
			if (declared || hasFairPlay(body)) report(url, role);
			return false;
		}
		const variants = (parser.manifest.playlists ?? []).flatMap((variant) => {
			const target = httpsMediaUrl(variant.uri, url);
			return target ? [{ variant, target }] : [];
		});
		const servers = [...new Set(variants.map(({ target }) => target.host))];
		const server = servers[(options.x ?? 1) - 1] ?? servers[0];
		const choices = variants
			.filter(({ target }) => target.host === server)
			.sort((a, b) => {
				return (
					(a.variant.attributes.RESOLUTION?.width ?? 0) - (b.variant.attributes.RESOLUTION?.width ?? 0) ||
					(a.variant.attributes.BANDWIDTH ?? 0) - (b.variant.attributes.BANDWIDTH ?? 0)
				);
			});
		const selected = choices[options.q ? Math.min(options.q, choices.length) - 1 : choices.length - 1];
		const dimensions = selected?.variant.attributes.RESOLUTION;
		const quality =
			role !== 'audio' && dimensions ? `${dimensions.width}x${dimensions.height} (${Math.round((selected.variant.attributes.BANDWIDTH ?? 0) / 1000)} kb/s)` : undefined;
		if (declared || hasFairPlay(body)) {
			report(url, role, quality);
			return false;
		}
		const renditions = (options.dubLang ?? []).map((code) => {
			const language = langsData.languages.find((item) => item.code === code);
			const audio = selectHlsAudio(parser.manifest, selected?.variant, language).selected?.[1];
			return httpsMediaUrl(audio?.uri, url);
		});
		const checked = new Set([url]);
		const hasInBandAudio = role === 'audio' && !!selected && !selected.variant.attributes.AUDIO;
		const videoRole: TrackRole = hasInBandAudio ? 'audio' : 'video';
		const candidates = [
			...(role !== 'audio' || hasInBandAudio ? [{ target: selected?.target, role: videoRole }] : []),
			...(role !== 'video' ? renditions.map((target) => ({ target, role: 'audio' as const })) : [])
		];
		for (const child of candidates) {
			if (!child.target || checked.has(child.target.href)) continue;
			checked.add(child.target.href);
			const response = await this.req.getData(child.target.href, { headers: clientHeaders(owner), quietDebug: true });
			if (!response.ok || !response.res) {
				console.error(`HIDIVE could not read the selected HLS ${child.role} playlist.`);
				return false;
			}
			if (hasFairPlay(await response.res.text())) {
				report(child.target.href, child.role, quality);
				return false;
			}
		}
		return true;
	}

	private async episodeSource(
		lookup: PlaybackEpisode,
		owner: HidiveClient,
		options: PlaybackOptions,
		role?: 'video' | 'audio',
		video?: PlaybackManifest
	): Promise<PlaybackManifest | undefined> {
		const { episode, inline } = lookup;
		if (!inline && !episode.playerUrlCallback) {
			console.error('Failed to download episode: You do not have access to this');
			return;
		}
		const playback = inline ?? (await this.getEpisodePlayback(episode, owner));
		if (owner !== this.accountClient) return;
		const dashStreams = Array.isArray(playback?.dash) ? playback.dash : [];
		const hlsStreams = Array.isArray(playback?.hls) ? playback.hls : [];
		const dash = dashStreams.find((stream) => stream?.url && !fairPlayDescriptor(stream));
		const affected = role ?? (options.novids ? 'audio' : options.noaudio ? 'video' : 'video + audio');
		const protectedStream = !dash && [...dashStreams, ...hlsStreams].find(fairPlayDescriptor);
		if (protectedStream) {
			const url = httpsMediaUrl(protectedStream.url);
			const response = url && (await this.req.getData(url.href, { headers: clientHeaders(owner), quietDebug: true }));
			await this.checkHlsFairPlay(response && response.ok && response.res ? await response.res.text() : '', protectedStream.url, owner, options, affected, true, video);
			return;
		}
		if (!dash?.url) {
			const name = this.token.auth_type === 'androidtv' ? 'Android TV' : 'Android';
			console.error(playback && isNativeHidive(this.token.auth_type) ? `HIDIVE ${name} V4 playback did not return a DASH manifest.` : 'Playback Request Failed');
			return;
		}
		if (role !== 'audio' && !(await this.showAccount(owner))) return;
		if (role && this.debug) console.debug('[DEBUG] HIDIVE ' + role + ' source:', this.token.auth_type ?? 'api', owner.userAgent);
		const response = await this.req.getData(dash.url, {
			headers: clientHeaders(owner),
			...(inline && { quietDebug: true, signal: AbortSignal.timeout(playbackDiscoveryTimeoutMs) })
		});
		const body = response.ok && response.res ? await response.res.text().catch(() => undefined) : undefined;
		const hls = body?.trimStart().startsWith('#EXTM3U');
		if (body && hls && !(await this.checkHlsFairPlay(body, dash.url, owner, options, affected, false, video))) return;
		// Both tracks must finish manifest preflight before the parser can issue SIDX requests.
		if (body !== undefined && !hls && (!inline || usableV5Mpd(body, dash.drm?.jwtToken))) {
			if (options.dryRun) console.info(role ? 'DASH ' + role + ' manifest URL:' : 'DASH manifest URL:', dash.url);
			return { episode, dash, body, owner, v5: !!inline };
		}
		const manifestResponse = response.res ?? response.error?.res;
		const status = manifestResponse?.status;
		if (
			inline &&
			!playbackFallbackBlocked(manifestResponse) &&
			(response.ok || status === 404 || playbackVersionUnavailable(status) || (!manifestResponse && retryablePlaybackTransport(response.error)))
		) {
			console.warn('HIDIVE V5 DASH manifest unavailable. Trying V4 playback.');
			const fallback = await this.getV4PlaybackEpisode(episode.id, owner);
			return fallback && this.episodeSource(fallback, owner, options, role, video);
		}
		console.error(hls ? 'HIDIVE DASH playback returned an HLS playlist.' : 'MPD Request Failed');
	}

	private async parsePlaybackManifest(
		source: PlaybackManifest,
		options: PlaybackOptions,
		role?: 'video' | 'audio',
		video?: PlaybackManifest
	): Promise<{ streams: MPDParsed; subtitles: NonNullable<Format['subtitles']>; ticket?: string; owner: HidiveClient } | undefined> {
		const { dash, body, owner, v5 } = source;
		try {
			const streams = await parse(body, undefined, v5 ? undefined : dash.url.split('master')[0], {
				request: this.req,
				userAgent: owner.userAgent,
				preserveTrackProtection: true,
				...(v5 && { manifestUrl: dash.url })
			});
			const servers = Object.keys(streams);
			const selected = streams[hidiveStreamServer(servers, options.x)];
			if (selected && (role === 'audio' || options.novids || selected.video.some((track) => track.segments.length))) {
				// HIDIVE supplies language and format without a subtitle role or audio association.
				const subtitles = Array.isArray(dash.subtitles) ? dash.subtitles.filter((sub) => sub?.format === 'vtt' && (!v5 || httpsMediaUrl(sub.url))) : [];
				return { streams, subtitles, ticket: dash.drm?.jwtToken, owner };
			}
		} catch {
			// A successful response can still contain an unusable DASH catalogue.
		}
		if (owner !== this.accountClient) return;
		if (v5) {
			console.warn('HIDIVE V5 DASH manifest unavailable. Trying V4 playback.');
			const fallback = await this.getV4PlaybackEpisode(source.episode.id, owner);
			const manifest = fallback && (await this.episodeSource(fallback, owner, options, role, video));
			return manifest && this.parsePlaybackManifest(manifest, options, role, video);
		}
		console.error('HIDIVE DASH manifest could not be parsed.');
	}

	private async acquireOfflineSource(
		id: number,
		tier: ReturnType<typeof offlineHidiveTier>,
		dub: string,
		owner: HidiveClient,
		options: PlaybackOptions
	): Promise<HidiveOfflineSource | undefined> {
		if (owner !== this.accountClient || this.token.auth_type !== 'android') return;
		const { hidiveOfflineKeyIds, hidiveOfflineUrl } = await import('./modules/module.hidive-offline');
		const activeWait = remainingRateWait(readRateLimit(yamlCfg.cfgDir, this.statusIdentity(), { provider: 'hd', scope: 'episode', slot: 'android' }));
		if (activeWait > 0) {
			console.warn(`HIDIVE offline acquisition is rate limited. Retry in ${Math.ceil(activeWait / 1000)} seconds.`);
			return;
		}
		const sessionId = crypto.randomUUID();
		// The GET allocates an offline download. A lost response cannot safely be replayed.
		const result = await this.apiReqOnce(`/v2/download/vod/${id}/${tier}/${dub}?sessionId=${sessionId}`, '', 'auth', 'GET');
		if (!result.ok || !result.res || owner !== this.accountClient) return;
		const acquisition = await result.res.json().catch(() => undefined);
		const downloadId = acquisition?.downloadId;
		const callback = hidiveOfflineUrl(acquisition?.playerUrlCallback, 'vod-api.onvesper.com', `/video/${id}/download`);
		if (!callback || typeof downloadId !== 'string' || !/^[\w-]{1,128}$/.test(downloadId) || (acquisition?.videoId != null && String(acquisition.videoId) !== String(id)))
			return;
		const playback = await this.req.getData(callback.href, {
			headers: { ...clientHeaders(owner), 'X-Api-Key': api.hd_android_apiKey, realm: 'dce.hidive', app: 'dice', Authorization: `Bearer ${this.token.authorisationToken}` },
			quietDebug: true,
			traceHttp: true,
			redirect: 'manual',
			signal: AbortSignal.timeout(playbackDiscoveryTimeoutMs)
		});
		const details = playback.ok ? ((await playback.res?.json().catch(() => undefined)) as NewHidivePlayback | undefined) : undefined;
		const candidate = Array.isArray(details?.dash) ? details.dash[0] : details?.dash;
		const dash = fairPlayDescriptor(candidate) ? undefined : candidate;
		const media = hidiveOfflineUrl(dash?.url, 'dve-streams.akamaized.net');
		const license = dash?.drm?.url;
		const ticket = dash?.drm?.jwtToken;
		const protectedStream = !media && [candidate, ...(Array.isArray(details?.hls) ? details.hls : [])].find(fairPlayDescriptor);
		if (protectedStream) {
			await this.checkHlsFairPlay('', protectedStream.url, owner, options, options.novids ? 'audio' : options.noaudio ? 'video' : 'video + audio', true);
			return;
		}
		if (!dash || !media || !isHidiveHeaderCredential(ticket) || (license !== hidiveAdvertisedLicenseUrl && license !== hidiveLicenseUrl)) return;
		const manifest = await this.req.getData(media.href, {
			headers: clientHeaders(owner),
			quietDebug: true,
			redirect: 'manual',
			signal: AbortSignal.timeout(playbackDiscoveryTimeoutMs)
		});
		if (!manifest.ok || !manifest.res || owner !== this.accountClient) return;
		const body = await manifest.res.text().catch(() => '');
		if (body.trimStart().startsWith('#EXTM3U')) {
			await this.checkHlsFairPlay(body, media.href, owner, options, options.novids ? 'audio' : options.noaudio ? 'video' : 'video + audio', false);
			return;
		}
		if (!usableV5Mpd(body, ticket)) return;
		try {
			const parsed = await parse(body, undefined, undefined, { request: this.req, userAgent: owner.userAgent, manifestUrl: media.href, preserveTrackProtection: true });
			const server = hidiveStreamServer(Object.keys(parsed), options.x);
			const selected = parsed[server];
			if (!selected) return;
			const video = selected.video.filter((track) => track.segments.length);
			const audio = selected.audio.filter((track) => track.language.code === dub && track.segments.length);
			if ((!options.novids && !video.length) || (!options.noaudio && !audio.length)) return;
			const keyIds = hidiveOfflineKeyIds(body);
			return {
				streams: { [server]: { video, audio } },
				subtitles: dash.subtitles?.filter((sub) => sub?.format === 'vtt' && !!httpsMediaUrl(sub.url)) ?? [],
				ticket,
				dub,
				license: { url: license, keyIds },
				downloadId,
				sessionId
			};
		} catch {
			return;
		}
	}

	private async finishOfflineSource(source: HidiveOfflineSource, owner: HidiveClient) {
		const endpoint = `/v2/download/track/${source.downloadId}`;
		const completed = await this.apiReq(endpoint, { action: 'DOWNLOADED', sessionId: source.sessionId }, 'auth', 'POST', undefined, owner);
		await completed.res?.body?.cancel().catch(() => {});
		if (!completed.ok) return false;
		const removed = await this.apiReq(endpoint, { action: 'DELETED', sessionId: crypto.randomUUID() }, 'auth', 'POST', undefined, owner);
		await removed.res?.body?.cancel().catch(() => {});
		return removed.ok;
	}

	private async downloadOfflineEpisode(episode: NewHidiveEpisode, selected: NewHidiveEpisodeExtra, options: Record<string, any>, owner: HidiveClient) {
		const { offlineHidiveTier, sameHidiveOfflineVideo } = await import('./modules/module.hidive-offline');
		if (options.novids && options.noaudio) {
			console.error('HIDIVE --offline-lic requires video or audio. Use regular streaming to select only subtitles.');
			return { isOk: false };
		}
		if (episode.contentDownload?.permission !== 'ALLOWED') {
			console.error('This episode is not available for offline viewing with the saved HIDIVE Android phone login.');
			return { isOk: false };
		}
		const advertised = [...new Set((Array.isArray(episode.offlinePlaybackLanguages) ? episode.offlinePlaybackLanguages : []).filter((dub) => /^[a-z]{3}$/.test(dub)))];
		const languageName = (dub: string) => langsData.languages.find((language) => language.code === dub)?.name ?? dub;
		const otherDubs = advertised
			.filter((dub) => dub !== 'eng' && dub !== 'jpn')
			.sort((a, b) => languageName(a).localeCompare(languageName(b), 'en') || a.localeCompare(b, 'en'));
		const ordered = ['eng', 'jpn', ...otherDubs].filter((dub) => advertised.includes(dub));
		const requested: string[] = [...new Set<string>(options.dubLang ?? [])];
		const missing = options.noaudio || options.allDubs ? [] : requested.filter((dub) => !advertised.includes(dub));
		if (missing.length) {
			console.error(`Selected audio languages were not found: ${missing.map(languageName).join(', ')}`);
			return { isOk: false };
		}
		const dubs = options.noaudio ? [requested.find((dub) => advertised.includes(dub)) ?? ordered[0]].filter(Boolean) : options.allDubs ? ordered : requested;
		if (!dubs.length) {
			console.error('No audio dubs were found for the selected HIDIVE offline episode.');
			return { isOk: false };
		}
		const tier = offlineHidiveTier(options.q);
		console.info(`HIDIVE offline quality: ${tier}. Selected dub(s): ${dubs.join(', ')}.`);
		if (options.dryRun) {
			console.info('[Dry-Run] Offline eligibility checked. Offline acquisition skipped.');
			return { isOk: true, dryRun: true };
		}
		if (cdm !== 'widevine' || !canDecrypt) {
			console.error('HIDIVE --offline-lic requires a valid Widevine CDM.');
			return { isOk: false };
		}
		if (!this.cfg.bin.mp4decrypt && !this.cfg.bin.shaka) this.cfg.bin = await yamlCfg.loadBinCfg();
		if (!this.cfg.bin.mp4decrypt && !this.cfg.bin.shaka) {
			console.error('Neither Shaka nor MP4Decrypt found. Please ensure at least one of them is installed.');
			return { isOk: false };
		}
		const sources: HidiveOfflineSource[] = [];
		for (const dub of dubs) {
			const source = await this.acquireOfflineSource(episode.id, tier, dub, owner, options);
			if (!source) {
				console.error(`HIDIVE offline acquisition or manifest failed for ${dub}. Any interrupted acquisition was left pending.`);
				return { isOk: false };
			}
			sources.push(source);
		}
		const video = (source: HidiveOfflineSource) =>
			Object.values(source.streams)[0].video.reduce<MPDParsed[string]['video'][number] | undefined>(
				(best, track) =>
					!best || track.quality.width > best.quality.width || (track.quality.width === best.quality.width && track.bandwidth >= best.bandwidth) ? track : best,
				undefined
			);
		if (!options.novids && sources.length > 1) {
			const first = video(sources[0]);
			if (
				!first ||
				sources.slice(1).some((source) => {
					const candidate = video(source);
					return !candidate || !sameHidiveOfflineVideo(first, candidate);
				})
			) {
				console.error(`HIDIVE could not verify a shared offline video for ${dubs.join(', ')}. Select one dub at a time or use streaming.`);
				return { isOk: false };
			}
		}
		const media: DownloadedMedia[] = [];
		let first: Awaited<ReturnType<Hidive['downloadMPD']>>;
		for (const [index, source] of sources.entries()) {
			const pass = index === 0 ? undefined : { role: 'audio' as const, names: first?.names, skipSubtitles: true };
			const result = await this.downloadMPD(
				source.streams,
				source.subtitles,
				{ ...selected, jwtToken: source.ticket },
				{ ...options, q: 0, dubLang: [source.dub], allDubs: false },
				owner,
				pass,
				source.license
			);
			if (
				!result ||
				result.error ||
				(!options.noaudio && !result.data.some((file) => file.type === 'Audio')) ||
				(!options.novids && !pass && !result.data.some((file) => file.type === 'Video'))
			) {
				console.error(`HIDIVE offline transfer failed for ${source.dub}. The unfinished acquisition was left pending.`);
				return { isOk: false };
			}
			first ??= result;
			media.push(...result.data);
		}
		const output = first?.fileName;
		if (!options.skipmux) {
			if (!(await this.muxStreams(media, { ...options, output }, false))) return { isOk: false, reason: new Error('Muxing failed') };
		} else console.info('Skipping mux');
		if (!options.noaudio && !options.novids && !(await this.finishOfflineSource(sources[0], owner))) {
			console.error('HIDIVE could not confirm removal of the completed offline acquisition. The local output is available.');
			return { isOk: false };
		}
		if (options.novids || options.noaudio || sources.length > 1) console.warn('HIDIVE leaves partial offline acquisitions pending.');
		await recordArchivedEpisode(selected);
		return { isOk: { error: false, data: media, fileName: output }, value: undefined };
	}

	private async downloadSelectedEpisode(playback: PlaybackEpisode, selected: NewHidiveEpisodeExtra, options: Record<string, any>, sessions: MediaSessions) {
		const { primaryOwner: owner, audio: audioService, audioOwner } = sessions;
		if (options.offlineLic) return this.downloadOfflineEpisode(playback.episode, selected, options, owner);
		const mixed = audioService !== this;
		const videoManifest = await this.episodeSource(playback, owner, options, mixed ? 'video' : undefined);
		if (!videoManifest) return { isOk: false };
		let audioManifest = videoManifest;
		if (mixed) {
			const other = await audioService.getPlaybackEpisode(playback.episode.id, audioOwner);
			if (!other) {
				console.error('Failed to get HIDIVE audio episode data.');
				return { isOk: false };
			}
			const source = await audioService.episodeSource(other, audioOwner, options, 'audio', videoManifest);
			if (!source) return { isOk: false };
			audioManifest = source;
		}
		const video = await this.parsePlaybackManifest(videoManifest, options, mixed ? 'video' : undefined);
		if (!video) return { isOk: false };
		const audio = mixed ? await audioService.parsePlaybackManifest(audioManifest, options, 'audio', videoManifest) : video;
		if (!audio) return { isOk: false };
		if (!options.noaudio) {
			const server = hidiveStreamServer(Object.keys(audio.streams), options.x);
			const dubs = pickHidiveDubs(audio.streams[server]?.audio ?? [], options);
			if (!dubs) return { isOk: false };
			// The audio owner's catalogue controls both passes and each episode gets its own selection.
			options = { ...options, dubLang: [...new Set(dubs.map((dub) => dub.language.code))], allDubs: false };
		}
		console.info('[INFO] ' + selected.seriesTitle + ' S' + selected.episodeInformation.seasonNumber + ' - ' + selected.episodeInformation.episodeNumber);
		console.info('[INFO] Available dubs and subtitles:');
		const audioServer = hidiveStreamServer(Object.keys(audio.streams), options.x);
		const advertisedDubs = new Set(audio.streams[audioServer]?.audio.map((track) => track.language.name));
		console.info('\tAudios: ' + [...advertisedDubs].join('\n\t\t'));
		console.info('\tSubs  : ' + audio.subtitles.map((a) => langsData.languages.find((b) => b.new_hd_locale == a.language)?.name).join('\n\t\t'));
		if (!options.noaudio) console.info('[INFO] Selected dub(s): ' + options.dubLang.join(', '));
		// Each pass consumes only its own authorized episode, manifest and session. Finish the episode once.
		const result = await this.downloadMPD(
			video.streams,
			mixed ? [] : video.subtitles,
			{ ...selected, jwtToken: video.ticket },
			options,
			video.owner,
			mixed ? { role: 'video' } : undefined
		);
		if (!result || result.error) {
			console.error('Failed to download media list');
			return { isOk: false };
		}
		const media: DownloadedMedia[] = [...result.data];
		if (mixed) {
			if (!result.dryRun && !media.some((file) => file.type === 'Video')) {
				console.error('HIDIVE video transfer did not produce a video track.');
				return { isOk: false };
			}
			const second = await audioService.downloadMPD(audio.streams, audio.subtitles, { ...selected, jwtToken: audio.ticket }, options, audio.owner, {
				role: 'audio',
				names: result.names
			});
			if (!second || second.error) {
				console.error('Failed to download audio media list');
				return { isOk: false };
			}
			if (!second.dryRun && !second.data.some((file) => file.type === 'Audio')) {
				console.error('HIDIVE audio transfer did not produce an audio track.');
				return { isOk: false };
			}
			media.push(...second.data);
		}
		if (result.dryRun) return { isOk: true, dryRun: true };
		if (!options.skipmux) {
			if (!(await this.muxStreams(media, { ...options, output: result.fileName }, false))) return { isOk: false, reason: new Error('Muxing failed') };
		} else console.info('Skipping mux');
		await recordArchivedEpisode(selected);
		return { isOk: { error: result.error, data: media, fileName: result.fileName }, value: undefined };
	}

	public downloadMPD(...args: Parameters<Hidive['runMPD']>) {
		return reqModule.requestPreview.run(!!args[3].dryRun, () => this.runMPD(...args));
	}

	private async runMPD(
		streamPlaylists: MPDParsed,
		subs: Subtitle[],
		selectedEpisode: NewHidiveEpisodeExtra,
		options: Record<any, any>,
		owner = this.accountClient,
		pass?: MediaPass,
		offline?: HidiveOfflineLicense
	) {
		const videoEnabled = !options.novids && pass?.role !== 'audio';
		const audioEnabled = !options.noaudio && pass?.role !== 'video';
		const files: DownloadedMedia[] = [];
		const variables: Variable[] = [];
		let dlFailed = false;
		const subsMargin = 0;
		const chosenFontSize = options.originalFontSize ? undefined : options.fontSize;
		if (!options.dryRun && !canDecrypt && (!options.novids || !options.noaudio)) {
			console.error('No valid Widevine or PlayReady CDM detected. Please ensure a supported and functional CDM is installed.');
			return undefined;
		}

		if (!options.dryRun && (videoEnabled || audioEnabled) && !this.cfg.bin.ffmpeg) this.cfg.bin = await yamlCfg.loadBinCfg();

		if (!options.dryRun && !this.cfg.bin.mp4decrypt && !this.cfg.bin.shaka && (!options.novids || !options.noaudio)) {
			console.error('Neither Shaka nor MP4Decrypt found. Please ensure at least one of them is installed.');
			return undefined;
		}

		variables.push(
			...(
				[
					['title', selectedEpisode.title, true],
					['episode', selectedEpisode.episodeInformation.episodeNumber, false],
					['service', 'HD', false],
					['seriesTitle', selectedEpisode.seasonTitle, true],
					['showTitle', selectedEpisode.seriesTitle, true],
					['season', selectedEpisode.episodeInformation.seasonNumber, false]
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

		//Get name of CDNs/Servers
		const streamServers = Object.keys(streamPlaylists);
		if (streamServers.length === 0) {
			console.error('No stream servers available.');
			return undefined;
		}

		const selectedServer = hidiveStreamServer(streamServers, options.x);
		const selectedList = streamPlaylists[selectedServer];
		if (!selectedList || (!options.novids && pass?.role !== 'audio' && !selectedList.video?.length)) {
			console.error('No video qualities available.');
			return undefined;
		}

		//set Video Qualities
		const videos = (selectedList.video ?? []).map((item) => {
			return {
				...item,
				resolutionText: `${item.quality.width}x${item.quality.height} (${Math.round(item.bandwidth / 1000)} kb/s)`
			};
		});

		const audios = (selectedList.audio ?? []).map((item) => {
			return {
				...item,
				resolutionText: `${Math.round(item.bandwidth / 1000)} kb/s`
			};
		});

		videos.sort((a, b) => {
			return a.bandwidth - b.bandwidth;
		});

		videos.sort((a, b) => {
			return a.quality.width - b.quality.width;
		});

		audios.sort((a, b) => {
			return a.bandwidth - b.bandwidth;
		});

		let chosenVideoQuality = options.q === 0 ? videos.length : options.q;
		if (chosenVideoQuality > videos.length) {
			if (videoEnabled) console.warn(`The requested quality of ${options.q} is greater than the maximum ${videos.length}. Using the maximum.`);
			chosenVideoQuality = videos.length;
		}
		chosenVideoQuality--;

		const chosenVideoSegments = videos[chosenVideoQuality];

		console.info(`Servers available:\n\t${streamServers.join('\n\t')}`);
		if (chosenVideoSegments)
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

		const chosenAudios = audioEnabled ? pickHidiveDubs(audios, options) : [];
		if (pass?.role !== 'audio')
			console.info(
				`Available Video Qualities:\n\t${videos
					.map((a, ind) => `[${ind + 1}] ${a.resolutionText}${videoEnabled && chosenAudios && a === chosenVideoSegments ? ' <-- Selected' : ''}`)
					.join('\n\t')}`
			);
		if (pass?.role !== 'video')
			console.info(
				`Available Audio Qualities:\n\t${audios.map((a, ind) => `[${ind + 1}] ${a.resolutionText}${chosenAudios?.includes(a) ? ' <-- Selected' : ''}`).join('\n\t')}`
			);
		if (!chosenAudios) return undefined;
		const requestedLanguage = langsData.languages.find((lang) => lang.code === options.dubLang?.[0]);
		const videoLanguage = chosenAudios[0]?.language ?? requestedLanguage ?? audios[0]?.language ?? langsData.findLang('und');
		const qualityLines = [];
		if (videoEnabled && chosenVideoSegments) qualityLines.push(`Video: ${chosenVideoSegments.resolutionText}`);
		if (pass?.role !== 'video' && chosenAudios.length) qualityLines.push(`Audio: ${chosenAudios[0].resolutionText}`);
		console.info(`Selected quality: \n\t${qualityLines.join('\n\t')}\n\tServer: ${selectedServer}`);
		if (pass?.role !== 'video') console.info(`Selected (Available) Audio Languages: ${chosenAudios.map((a) => a.language.name).join(', ')}`);
		const requestedSubs = (options.dlsubs ?? []) as string[];
		const allSubs = requestedSubs.includes('all');
		const wantsSubtitle = (locale: string) => allSubs || (!requestedSubs.includes('none') && requestedSubs.includes(locale));
		const names =
			pass?.names ??
			episodeFileName(options.fileName, variables, options.numbers, options.override, {
				id: selectedEpisode.id,
				dryRun: options.dryRun
			});
		const fileName = names.base;
		if (options.dryRun) {
			if (videoEnabled) {
				const first = chosenVideoSegments.segments[0];
				if (first?.map?.uri) console.info('Video Stream URL:', first.map.uri);
				if (first?.uri) console.info('Video first media segment URL:', first.uri);
				logStreamParts('video', chosenVideoSegments.segments.length, options.partsize);
				logDownloadSkipped();
			}
			if (audioEnabled) {
				for (const audio of chosenAudios) {
					const first = audio.segments[0];
					if (first?.map?.uri) console.info(`Audio Stream URL (${audio.language.name}):`, first.map.uri);
					if (first?.uri) console.info(`Audio first media segment URL (${audio.language.name}):`, first.uri);
					logStreamParts('audio', audio.segments.length, options.partsize);
					logDownloadSkipped();
				}
			}
			if (pass?.role !== 'video' && !options.nosubs && !options.skipsubs) {
				let selectedVtt = false;
				for (const sub of subs) {
					const lang = langsData.languages.find((item) => item.new_hd_locale === sub.language);
					if (!lang || !sub.url || !wantsSubtitle(lang.locale)) continue;
					console.info(`Subtitle URL (${lang.locale}):`, sub.url);
					logSubtitleDownload('Subtitle', lang.locale);
					logDownloadSkipped();
					if (sub.format === 'vtt') {
						selectedVtt = true;
					}
				}
				if (selectedVtt && !options.noASSConv && options.fontName) console.info('Selected subtitle font:', options.fontName);
			}
			return { dryRun: true, error: false, data: [], fileName: '', names };
		}
		if (videoEnabled && !offline) console.info('Stream URL:', chosenVideoSegments.segments[0].map.uri.split('/init.mp4')[0]);

		const hasProtection = (track: PlaylistItem) => track.protected || track.pssh_wvd || track.pssh_prd;
		const trackInit = (track: PlaylistItem) => (offline || cdm === 'widevine' ? track.pssh_wvd : track.pssh_prd);
		const licenses = new Map<string, KeyContainer[]>();
		const selectedTracks = [...(videoEnabled ? [chosenVideoSegments] : []), ...(audioEnabled ? chosenAudios : [])];
		for (const track of selectedTracks.filter(hasProtection)) {
			const pssh = trackInit(track);
			if (!pssh || !isHidiveHeaderCredential(selectedEpisode.jwtToken)) {
				console.error('HIDIVE license failed: the selected track is missing compatible license metadata.');
				return undefined;
			}
			// Reuse a license only within this owner's playback response and for identical initialization data.
			if (licenses.has(pssh)) continue;
			const headers = {
				...clientHeaders(owner),
				Authorization: `Bearer ${selectedEpisode.jwtToken}`,
				'X-Drm-Info': offline
					? Buffer.from(JSON.stringify({ system: 'com.widevine.alpha', key_ids: offline.keyIds })).toString('base64')
					: cdm === 'widevine'
						? 'eyJzeXN0ZW0iOiJjb20ud2lkZXZpbmUuYWxwaGEifQ=='
						: 'eyJzeXN0ZW0iOiJjb20ubWljcm9zb2Z0LnBsYXlyZWFkeSJ9'
			};
			let failure = 'the license contained no usable keys';
			let encryptionKeys: KeyContainer[] = [];
			try {
				const reportFailure = (reason: string) => {
					failure = reason;
				};
				const keys = offline
					? await getOfflineKeysWVD(pssh, offline.url, { ...headers, app: 'dice' }, undefined, reportFailure, undefined, this.req)
					: await (cdm === 'widevine' ? getKeysWVD : getKeysPRD)(pssh, hidiveLicenseUrl, headers, reportFailure, this.req);
				encryptionKeys = keys.filter((key) => key?.kid && key.key);
			} catch {
				failure = 'the CDM could not process the license';
			}
			if (!encryptionKeys.length) {
				console.error(`HIDIVE license failed: ${failure}.`);
				return undefined;
			}
			licenses.set(pssh, encryptionKeys);
		}

		if (videoEnabled) {
			//Download Video
			logStreamParts('video', chosenVideoSegments.segments.length, options.partsize);
			const tsFile = path.isAbsolute(names.media) ? names.media : path.join(this.cfg.dir.content, names.media);
			const tempFile = parseFileName(`temp-${selectedEpisode.id}`, variables, options.numbers, options.override).join(path.sep);
			const tempTsFile = path.isAbsolute(tempFile as string) ? tempFile : path.join(this.cfg.dir.content, tempFile);
			const dirName = path.dirname(tsFile);
			if (!fs.existsSync(dirName)) {
				fs.mkdirSync(dirName, { recursive: true });
			}
			const videoJson: M3U8Json = {
				segments: chosenVideoSegments.segments
			};
			const videoDownload = await new streamdl({
				request: this.req,
				userAgent: owner.userAgent,
				mediaHttp1: true,
				output: `${tempTsFile}.video.enc.m4s`,
				timeout: options.timeout,
				m3u8json: videoJson,
				// baseurl: chunkPlaylist.baseUrl,
				threads: options.partsize,
				aria2c: this.cfg.bin.aria2c,
				aria2Threads: options.threads,
				fsRetryTime: options.fsRetryTime * 1000,
				override: options.force,
				callback: options.callbackMaker
					? options.callbackMaker({
							fileName: `${path.isAbsolute(fileName) ? fileName.slice(this.cfg.dir.content.length) : fileName}`,
							image: selectedEpisode.thumbnailUrl,
							parent: {
								title: selectedEpisode.seriesTitle
							},
							title: selectedEpisode.title,
							language: videoLanguage!
						})
					: undefined
			}).download();
			if (!videoDownload.ok) {
				console.error(`DL Stats: ${JSON.stringify(videoDownload.parts)}\n`);
				dlFailed = true;
			} else {
				if (hasProtection(chosenVideoSegments)) {
					const encryptionKeys = licenses.get(trackInit(chosenVideoSegments)!)!;
					console.info('Decryption Needed, attempting to decrypt');
					if (this.cfg.bin.mp4decrypt || this.cfg.bin.shaka) {
						let commandBase = `--show-progress ${encryptionKeys.map((kb) => `--key ${kb.kid}:${kb.key}`).join(' ')} `;
						let commandVideo = commandBase + `"${tempTsFile}.video.enc.m4s" "${tempTsFile}.video.m4s"`;

						if (this.cfg.bin.shaka) {
							commandBase = ` --enable_raw_key_decryption ${encryptionKeys && encryptionKeys.length > 0 ? `--keys "${encryptionKeys.map((kb, i) => `label=KEY${i + 1}:key_id=${kb.kid}:key=${kb.key}`).join(',')}"` : ''}`;
							commandVideo = `input="${tempTsFile}.video.enc.m4s",stream=video,output="${tempTsFile}.video.m4s"` + commandBase;
						}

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
								console.error(`Downgrade to Shaka-Packager v2.6.1 (https://github.com/shaka-project/shaka-packager/releases/tag/v2.6.1) and try again`);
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
								path: `${tsFile}.video.m4s`,
								lang: videoLanguage!,
								isPrimary: true
							});
						}
					} else {
						console.error('mp4decrypt/shaka not found, files need decryption.');
						return undefined;
					}
				} else {
					fs.renameSync(`${tempTsFile}.video.enc.m4s`, `${tsFile}.video.m4s`);
					files.push({ type: 'Video', path: `${tsFile}.video.m4s`, lang: videoLanguage!, isPrimary: true });
				}
			}
		} else if (!pass) {
			console.info('Skipping Video');
		}

		if (audioEnabled) {
			for (const chosenAudioSegments of chosenAudios) {
				const language = chosenAudioSegments.language;
				const audioName = chosenAudios.some((other) => other !== chosenAudioSegments && other.language.name === language.name)
					? `${language.name}.${language.cr_locale || language.locale}`
					: language.name;
				//Download Audio (if available)
				logStreamParts('audio', chosenAudioSegments.segments.length, options.partsize);
				const tempFile = parseFileName(`temp-${selectedEpisode.id}.${audioName}`, variables, options.numbers, options.override).join(path.sep);
				const tempTsFile = path.isAbsolute(tempFile as string) ? tempFile : path.join(this.cfg.dir.content, tempFile);
				const outFile = pass?.names ? names.media + '.' + audioName : names.track(audioName);
				const tsFile = path.isAbsolute(outFile as string) ? outFile : path.join(this.cfg.dir.content, outFile);
				const dirName = path.dirname(tsFile);
				if (!fs.existsSync(dirName)) {
					fs.mkdirSync(dirName, { recursive: true });
				}
				const audioJson: M3U8Json = {
					segments: chosenAudioSegments.segments
				};
				const audioDownload = await new streamdl({
					request: this.req,
					userAgent: owner.userAgent,
					mediaHttp1: true,
					output: `${tempTsFile}.audio.enc.m4s`,
					timeout: options.timeout,
					m3u8json: audioJson,
					// baseurl: chunkPlaylist.baseUrl,
					threads: options.partsize,
					aria2c: this.cfg.bin.aria2c,
					aria2Threads: options.threads,
					fsRetryTime: options.fsRetryTime * 1000,
					override: options.force,
					callback: options.callbackMaker
						? options.callbackMaker({
								fileName: `${path.isAbsolute(outFile) ? outFile.slice(this.cfg.dir.content.length) : outFile}`,
								image: selectedEpisode.thumbnailUrl,
								parent: {
									title: selectedEpisode.seriesTitle
								},
								title: selectedEpisode.title,
								language: chosenAudioSegments.language
							})
						: undefined
				}).download();
				if (!audioDownload.ok) {
					console.error(`DL Stats: ${JSON.stringify(audioDownload.parts)}\n`);
					dlFailed = true;
					continue;
				}
				if (hasProtection(chosenAudioSegments)) {
					const encryptionKeys = licenses.get(trackInit(chosenAudioSegments)!)!;
					console.info('Decryption Needed, attempting to decrypt');
					if (this.cfg.bin.mp4decrypt || this.cfg.bin.shaka) {
						let commandBase = `--show-progress ${encryptionKeys.map((kb) => `--key ${kb.kid}:${kb.key}`).join(' ')} `;
						let commandAudio = commandBase + `"${tempTsFile}.audio.enc.m4s" "${tempTsFile}.audio.m4s"`;

						if (this.cfg.bin.shaka) {
							commandBase = ` --enable_raw_key_decryption ${encryptionKeys && encryptionKeys.length > 0 ? `--keys "${encryptionKeys.map((kb, i) => `label=KEY${i + 1}:key_id=${kb.kid}:key=${kb.key}`).join(',')}"` : ''}`;
							commandAudio = `input="${tempTsFile}.audio.enc.m4s",stream=audio,output="${tempTsFile}.audio.m4s"` + commandBase;
						}

						console.info('Started decrypting audio');
						const decryptAudio = Helper.exec(
							this.cfg.bin.shaka ? 'shaka-packager' : 'mp4decrypt',
							this.cfg.bin.shaka ? `"${this.cfg.bin.shaka}"` : `"${this.cfg.bin.mp4decrypt}"`,
							commandAudio
						);
						if (!decryptAudio.isOk) {
							console.error(decryptAudio.err);
							console.error(`Decryption failed with exit code ${decryptAudio.err.code}`);
							if (this.cfg.bin.shaka) {
								console.error(`Downgrade to Shaka-Packager v2.6.1 (https://github.com/shaka-project/shaka-packager/releases/tag/v2.6.1) and try again`);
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
								path: `${tsFile}.audio.m4s`,
								lang: chosenAudioSegments.language,
								isPrimary: chosenAudioSegments.default
							});
							console.info('Decryption done for audio');
						}
					} else {
						console.error('mp4decrypt/shaka not found, files need decryption.');
						return undefined;
					}
				} else {
					fs.renameSync(`${tempTsFile}.audio.enc.m4s`, `${tsFile}.audio.m4s`);
					files.push({ type: 'Audio', path: `${tsFile}.audio.m4s`, lang: chosenAudioSegments.language, isPrimary: chosenAudioSegments.default });
				}
			}
		} else if (!pass) {
			console.info('Skipping Audio');
		}

		if (options.dlsubs.indexOf('all') > -1) {
			options.dlsubs = ['all'];
		}

		if (pass?.role !== 'video' && options.nosubs) {
			console.info('Subtitles downloading disabled from nosubs flag.');
			options.skipsubs = true;
		}

		if (pass?.role !== 'video' && !pass?.skipSubtitles && !options.skipsubs && options.dlsubs.indexOf('none') == -1) {
			if (subs.length > 0) {
				let subIndex = 0;
				for (const sub of subs) {
					const subLang = langsData.languages.find((a) => a.new_hd_locale === sub.language);
					if (!subLang) {
						console.warn(`Language not found for subtitle language: ${sub.language}, Skipping`);
						continue;
					}
					const sxData: Partial<sxItem> = {};
					sxData.file = langsData.subsFile(fileName as string, subIndex + '', subLang, false, options.ccTag, false, options.noASSConv ? 'vtt' : 'ass');
					if (path.isAbsolute(sxData.file)) {
						sxData.path = sxData.file;
					} else {
						sxData.path = path.join(this.cfg.dir.content, sxData.file);
					}
					const dirName = path.dirname(sxData.path);
					if (!fs.existsSync(dirName)) {
						fs.mkdirSync(dirName, { recursive: true });
					}
					sxData.language = subLang;
					if (wantsSubtitle(subLang.locale)) {
						logSubtitleDownload('Subtitle', subLang.locale);
						const getVttContent = await this.req.getData(sub.url, { headers: clientHeaders(owner) });
						if (getVttContent.ok && getVttContent.res) {
							let sBody = await getVttContent.res.text();

							console.info(`Subtitle Downloaded: ${sub.url}`);

							if (!options.noASSConv) {
								sBody = vtt2ass(undefined, chosenFontSize, sBody, '', subsMargin, options.fontName, options.combineLines);
								sxData.title = `${subLang.language} / ${sxData.title}`;
								sxData.fonts = fontsData.assFonts(sBody) as Font[];
								console.info(`Subtitle converted: ${sxData.file}`);
							} else {
								// Yeah, whatever
								sxData.fonts = [];
							}

							fs.writeFileSync(sxData.path, sBody);
							files.push({
								type: 'Subtitle',
								...(sxData as sxItem),
								cc: false
							});
						} else {
							console.warn(`Failed to download subtitle: ${sxData.file}`);
							options.subdlfailed = true;
						}
					}
					subIndex++;
				}
			} else {
				console.warn("Can't find urls for subtitles!");
				options.subdlfailed = true;
			}
		} else if (pass?.role !== 'video') {
			console.info('Subtitles downloading skipped!');
		}

		return {
			error: dlFailed,
			data: files,
			names,
			fileName: fileName ? (path.isAbsolute(fileName) ? fileName : path.join(this.cfg.dir.content, fileName)) || './unknown' : './unknown'
		};
	}

	public async muxStreams(data: DownloadedMedia[], options: Record<any, any>, inverseTrackOrder: boolean = true): Promise<boolean> {
		const videoTracks = data.filter((item) => item.type === 'Video');
		if (options.novids || !videoTracks.length) {
			console.info('Skip muxing since no vids are downloaded');
			return true;
		}
		if (options.subdlfailed && options.skipMuxOnSubFail) {
			console.info('Skip muxing since some subtitles failed to download');
			return true;
		}
		this.cfg.bin = await yamlCfg.loadBinCfg();
		const audioTracks = data.filter((item) => item.type === 'Audio');
		const subtitleTracks = options.skipSubMux ? [] : data.filter((item) => item.type === 'Subtitle');
		const merger = new Merger({
			onlyVid: videoTracks.map((track): MergerInput => ({ lang: track.lang, path: track.path })),
			skipSubMux: options.skipSubMux,
			inverseTrackOrder: inverseTrackOrder,
			keepAllVideos: options.keepAllVideos,
			onlyAudio: audioTracks.map((track): MergerInput => ({ lang: track.lang, path: track.path })),
			output: `${options.output}.${options.mp4 ? 'mp4' : 'mkv'}`,
			subtitles: subtitleTracks.map((track): SubtitleInput => ({ file: track.path, language: track.language, closedCaption: track.cc })),
			simul: !videoTracks[0].uncut,
			fonts: !options.mp4 && subtitleTracks.length ? Merger.makeFontsList(this.cfg.dir.fonts, subtitleTracks as sxItem[]) : [],
			videoAndAudio: [],
			trackOrder: { languages: audioTracks.map((track) => track.lang), allDubs: false, noaudio: !!options.noaudio },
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
		const bin = Merger.checkMerger(this.cfg.bin, options.mp4, options.forceMuxer);
		// collect fonts info
		// mergers
		if (options.syncTiming) {
			await merger.createDelays();
		}
		let merged: boolean;
		if (bin.MKVmerge) {
			merged = await merger.merge('mkvmerge', bin.MKVmerge);
		} else if (bin.FFmpeg) {
			merged = await merger.merge('ffmpeg', bin.FFmpeg);
		} else {
			console.error('Unable to mux files: no supported muxer is available.');
			return false;
		}
		if (!merged) return false;
		if (!options.nocleanup) merger.cleanUp();
		return true;
	}

	public sleep(ms: number) {
		return new Promise((resolve) => {
			setTimeout(resolve, ms);
		});
	}
}
