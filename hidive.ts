// build-in
import path from 'path';
import fs from 'fs';
import { setTimeout as delay } from 'node:timers/promises';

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
import parseFileName, { Variable } from './modules/module.filename';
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
import { NewHidivePlayback, Subtitle } from './@types/newHidivePlayback';
import { MPDParsed, parse } from './modules/module.transform-mpd';
import { canDecrypt, getKeysWVD, cdm, getKeysPRD } from './modules/cdm';
import { FetchParams } from './modules/module.fetch';
import { KeyContainer } from 'widevine';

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
type MediaPass = { role: 'video' | 'audio'; fileName?: string };
type HidiveClient = Readonly<{ userAgent?: string }>;
// Match the direct API sign-in transport, including when aria2c transfers its media.
const apiUserAgent = 'undici';
const accountProfilePath = '/v2/user/profile';
const callerCountryPath = '/v3/i18n/country-codes';
const androidInitPath = '/v1/init?menuTargetPlatform=MOBILE';
const androidTvInitPath = '/v1/init/?menuTargetPlatform=TV';
const tvPinIssuePath = '/v3/token/alt/pin';
const tvPinRedeemPath = '/v2/token/alt/pin';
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

const seriesPath = (id: number) => `/v4/series/${id}?rpp=20`;

function isUnauthorized(result: HidiveApiResult): boolean {
	return (result.res ?? result.error?.res)?.status === 401;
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
		this.req = new reqModule.Req(readOnly);
	}

	public async cli() {
		console.info(`\n=== Multi Downloader NX ${displayVersion(packageJson)} ===\n`);
		const argv = yargs.appArgv(this.cfg.cli);
		if (argv.debug) this.debug = true;
		if (argv.checkAuth) return this.checkSavedSignIns();
		if (argv.checkStatus) return this.checkStatus();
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
		if (argv.allDubs) {
			argv.dubLang = langsData.dubLanguageCodes;
		}
		if (argv.auth) {
			const username = argv.username ?? (await Helper.question('[Q] LOGIN/EMAIL: '));
			const password = argv.password ?? (await Helper.password('[Q] PASSWORD: '));
			if (password === undefined) return false;
			return (await this.signIn({ username, password })).isOk;
		} else if (argv.search && argv.search.length > 2) {
			await this.doSearch({ ...argv, search: argv.search as string });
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
			if (!requiresAccount || result.ok || result.appKeyInvalid || !isUnauthorized(result)) return result;
		}
		console.warn('Refreshing the HIDIVE account session.');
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
			return isUnauthorized(result) ? 'retry' : 'failed';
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
		recordRateLimit = true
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
		if (native && !authHeader && (authType === 'auth' || authType === 'both') && isHidiveHeaderCredential(this.token.android_device_id))
			options.headers['x-device-id'] = this.token.android_device_id;
		if (this.debug) {
			console.debug('[DEBUG] HIDIVE API request:', options.method);
		}
		const renewsSession = endpoint === '/v2/token/refresh' || endpoint === '/v1/init/' || endpoint === androidInitPath || endpoint === androidTvInitPath;
		const apiReqOpts: FetchParams = {
			method: options.method,
			headers: options.headers as Record<string, string>,
			body: options.body as string,
			useProxy: options.useProxy,
			// The request headers, body and provider error text can contain credentials.
			quietDebug: true,
			traceHttp: true,
			signal: signal ?? (renewsSession ? AbortSignal.timeout(15_000) : undefined),
			...(renewsSession || endpoint === tvPinIssuePath || endpoint === tvPinRedeemPath ? { requireHttp2: true } : {}),
			...(native === 'androidtv' && { redirect: 'manual' as const })
		};
		const requestToken = this.token;
		const apiReq = await this.req.getData(options.url, apiReqOpts);
		if (!apiReq.ok || !apiReq.res) {
			const response = apiReq.res ?? apiReq.error?.res;
			if ((endpoint === accountProfilePath || endpoint === callerCountryPath) && response?.status !== 429) return { ok: false, res: apiReq.res, error: apiReq.error };
			if (response?.status === 429) {
				const scope = recordRateLimit && !authHeader && this.hasAccountSession(requestToken) ? hidiveRateScope(endpoint) : undefined;
				const record =
					scope && yamlCfg.workingDir
						? observeRateLimit(
								path.join(yamlCfg.workingDir, 'config'),
								this.statusIdentity(requestToken),
								{ provider: 'hd', scope, slot: requestToken.auth_type ?? 'api' },
								response
							)
						: undefined;
				const stage = scope ?? (endpoint === '/v2/login' ? 'password sign-in' : endpoint === '/v2/login/guest/checkin' ? 'guest sign-in' : 'API');
				console.warn(rateLimitNotice(`HIDIVE ${stage}`, response.headers.get('retry-after'), response.headers.get('date'), savedRateWait(record)));
				return { ok: false, res: apiReq.res, error: apiReq.error };
			}
			const appKeyInvalid = await isExplicitApiKeyRejection(response);
			if (appKeyInvalid) console.error(`An AniDL maintainer needs to update ${keyName}.`);
			if (apiReq.error?.name === 'AuthHttp2RequiredError')
				console.error(`HIDIVE ${native === 'androidtv' ? 'Android TV sign-in and renewal require' : 'session renewal requires'} HTTPS with HTTP/2.`);
			if (typeof response?.status === 'number' && Number.isInteger(response.status)) console.error(`HTTP status: ${response.status}`);
			if (appKeyInvalid || response?.status !== 401) console.error('API Request Failed!');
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
			const result = await candidate.apiReqOnce('/v1/profile', '', 'auth', 'GET', undefined, signal, false);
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
						false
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
			return this.apiReqOnce(endpoint, '', 'both', 'GET', undefined, signal, recordRateLimit);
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

		const directory = path.join(yamlCfg.workingDir, 'config');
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

	public async doSearch(data: SearchData): Promise<SearchResponse> {
		const owner = this.accountClient;
		if (this.hasAccountSession() && !(await this.showAccount(owner))) return { isOk: false, reason: new Error('HIDIVE sign-in changed') };
		const searchReq = await this.req.getData(
			'https://h99xldr8mj-dsn.algolia.net/1/indexes/*/queries?x-algolia-agent=Algolia%20for%20JavaScript%20(3.35.1)%3B%20Browser&x-algolia-application-id=H99XLDR8MJ&x-algolia-api-key=e55ccb3db0399eabe2bfc37a0314c346',
			{
				method: 'POST',
				headers: clientHeaders(this.accountClient),
				body: JSON.stringify({
					requests: [
						{
							indexName: 'prod-dce.hidive-livestreaming-events',
							params:
								'query=' +
								encodeURIComponent(data.search) +
								'&facetFilters=%5B%22type%3ALIVE_EVENT%22%5D&hitsPerPage=25' +
								(data.page ? '&page=' + (data.page - 1) : '')
						},
						{
							indexName: 'prod-dce.hidive-livestreaming-events',
							params:
								'query=' +
								encodeURIComponent(data.search) +
								'&facetFilters=%5B%22type%3AVOD_VIDEO%22%5D&hitsPerPage=25' +
								(data.page ? '&page=' + (data.page - 1) : '')
						},
						{
							indexName: 'prod-dce.hidive-livestreaming-events',
							params:
								'query=' +
								encodeURIComponent(data.search) +
								'&facetFilters=%5B%22type%3AVOD_PLAYLIST%22%5D&hitsPerPage=25' +
								(data.page ? '&page=' + (data.page - 1) : '')
						},
						{
							indexName: 'prod-dce.hidive-livestreaming-events',
							params:
								'query=' +
								encodeURIComponent(data.search) +
								'&facetFilters=%5B%22type%3AVOD_SERIES%22%5D&hitsPerPage=25' +
								(data.page ? '&page=' + (data.page - 1) : '')
						}
					]
				})
			}
		);
		if (!searchReq.ok || !searchReq.res) {
			console.error('Search FAILED!');
			return { isOk: false, reason: new Error('Search failed. No more information provided') };
		}
		const searchData = JSON.parse(await searchReq.res.text()) as NewHidiveSearch;
		const searchItems: Hit[] = [];
		console.info('Search Results:');
		for (const category of searchData.results) {
			for (const hit of category.hits) {
				searchItems.push(hit);
				let fullType: string;
				if (hit.type == 'VOD_SERIES') {
					fullType = `Z.${hit.id}`;
				} else if (hit.type == 'VOD_VIDEO') {
					fullType = `E.${hit.id}`;
				} else {
					fullType = `${hit.type} #${hit.id}`;
				}
				console.log(`[${fullType}] ${hit.name} ${hit.seasonsCount ? '(' + hit.seasonsCount + ' Seasons)' : ''}`);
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

	public async getSeries(id: number, owner = this.accountClient) {
		const getSeriesData = await this.apiReq(seriesPath(id), '', 'auth', 'GET', undefined, owner);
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

	private async getEpisodeData(id: number, owner = this.accountClient): Promise<NewHidiveEpisode | undefined> {
		const result = await this.apiReq(`/v4/vod/${id}?includePlaybackDetails=URL`, '', 'auth', 'GET', undefined, owner);
		if (result.ok && result.res) return JSON.parse(await result.res.text()) as NewHidiveEpisode;
	}

	private async getEpisodePlayback(episode: NewHidiveEpisode, owner = this.accountClient): Promise<NewHidivePlayback | undefined> {
		if (!episode.playerUrlCallback || owner !== this.accountClient) return;
		const options = { headers: clientHeaders(owner), quietDebug: true, traceHttp: true };
		let result = await this.req.getData(episode.playerUrlCallback, options);
		if (isUnauthorized(result)) {
			console.warn('HIDIVE playback authorization expired. Requesting a fresh playback link in 1 second.');
			await delay(1000);
			const renewed = await this.getEpisodeData(episode.id, owner);
			if (renewed?.id !== episode.id || !renewed.playerUrlCallback) return;
			result = await this.req.getData(renewed.playerUrlCallback, options);
		}
		if (result.ok && result.res) return JSON.parse(await result.res.text()) as NewHidivePlayback;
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
				const audioLocales = (episode.offlinePlaybackLanguages ?? [])
					.map((c) => langsData.languages.find((l) => l.code == c)?.hd_locale)
					.filter((l): l is string => typeof l === 'string');
				if (audioLocales.length > 0) {
					console.info(`      - Versions: ${audioLocales.join(', ')}`);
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
			const audioLocales = (episode.offlinePlaybackLanguages ?? [])
				.map((c) => langsData.languages.find((l) => l.code == c)?.hd_locale)
				.filter((l): l is string => typeof l === 'string');
			if (audioLocales.length > 0) {
				console.info(`      - Versions: ${audioLocales.join(', ')}`);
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
		const active = this.token.auth_type ?? 'api';
		const video = options.vstream ?? 'api';
		const audio = options.astream ?? 'api';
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
		if (!sessions) return { isOk: false };
		const service = sessions.primary;
		const owner = sessions.primaryOwner;
		const episode = await service.getEpisodeData(selected.id, owner);
		if (episode?.id !== selected.id) {
			console.error('Failed to get episode data');
			return { isOk: false, reason: new Error('Failed to get episode data') };
		}
		return service.downloadSelectedEpisode(episode, selected, options, sessions);
	}

	public async downloadSingleEpisode(id: number, options: Record<string, any>, sessions = this.mediaSessions(options)) {
		if (!sessions) return { isOk: false };
		const service = sessions.primary;
		const owner = sessions.primaryOwner;
		const episode = await service.getEpisodeData(id, owner);
		if (episode?.id !== id) {
			console.error('Failed to get episode data');
			return { isOk: false, reason: new Error('Failed to get episode data') };
		}
		if (!episode.playerUrlCallback) {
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
		return service.downloadSelectedEpisode(episode, selected, options, sessions);
	}

	private async episodeSource(episode: NewHidiveEpisode, owner: HidiveClient, dryRun: boolean, role?: 'video' | 'audio') {
		if (!episode.playerUrlCallback) {
			console.error('Failed to download episode: You do not have access to this');
			return;
		}
		const playback = await this.getEpisodePlayback(episode, owner);
		const dash = playback?.dash?.[0];
		if (!dash?.url) {
			const name = this.token.auth_type === 'androidtv' ? 'Android TV' : 'Android';
			console.error(playback && isNativeHidive(this.token.auth_type) ? `HIDIVE ${name} V4 playback did not return a DASH manifest.` : 'Playback Request Failed');
			return;
		}
		if (owner !== this.accountClient) return;
		if (role !== 'audio' && !(await this.showAccount(owner))) return;
		if (role && this.debug) console.debug('[DEBUG] HIDIVE ' + role + ' source:', this.token.auth_type ?? 'api', owner.userAgent);
		if (dryRun) console.info(role ? 'DASH ' + role + ' manifest URL:' : 'DASH manifest URL:', dash.url);
		const response = await this.req.getData(dash.url, { headers: clientHeaders(owner) });
		if (!response.ok || !response.res) {
			console.error('MPD Request Failed');
			return;
		}
		const streams = await parse(await response.res.text(), undefined, dash.url.split('master')[0], { userAgent: owner.userAgent });
		return { streams, subtitles: dash.subtitles.filter((sub) => sub.format === 'vtt'), ticket: dash.drm?.jwtToken, owner };
	}

	private async downloadSelectedEpisode(episode: NewHidiveEpisode, selected: NewHidiveEpisodeExtra, options: Record<string, any>, sessions: MediaSessions) {
		const { primaryOwner: owner, audio: audioService, audioOwner } = sessions;
		const mixed = audioService !== this;
		const video = await this.episodeSource(episode, owner, options.dryRun, mixed ? 'video' : undefined);
		if (!video) return { isOk: false };
		let audio = video;
		let audioEpisode = episode;
		if (mixed) {
			const other = await audioService.getEpisodeData(episode.id, audioOwner);
			if (other?.id !== episode.id) {
				console.error('Failed to get HIDIVE audio episode data.');
				return { isOk: false };
			}
			const source = await audioService.episodeSource(other, audioOwner, options.dryRun, 'audio');
			if (!source) return { isOk: false };
			audio = source;
			audioEpisode = other;
		}
		console.info('[INFO] ' + selected.seriesTitle + ' S' + selected.episodeInformation.seasonNumber + ' - ' + selected.episodeInformation.episodeNumber);
		console.info('[INFO] Available dubs and subtitles:');
		console.info('\tAudios: ' + audioEpisode.offlinePlaybackLanguages.map((a) => langsData.languages.find((b) => b.code == a)?.name).join('\n\t\t'));
		console.info('\tSubs  : ' + audio.subtitles.map((a) => langsData.languages.find((b) => b.new_hd_locale == a.language)?.name).join('\n\t\t'));
		console.info('[INFO] Selected dub(s): ' + options.dubLang.join(', '));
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
				fileName: result.fileName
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
		return { isOk: { ...result, data: media }, value: undefined };
	}

	public async downloadMPD(
		streamPlaylists: MPDParsed,
		subs: Subtitle[],
		selectedEpisode: NewHidiveEpisodeExtra,
		options: Record<any, any>,
		owner = this.accountClient,
		pass?: MediaPass
	) {
		const videoEnabled = !options.novids && pass?.role !== 'audio';
		const audioEnabled = !options.noaudio && pass?.role !== 'video';
		const files: DownloadedMedia[] = [];
		const variables: Variable[] = [];
		let dlFailed = false;
		const subsMargin = 0;
		const chosenFontSize = options.originalFontSize ? undefined : options.fontSize;
		let encryptionKeys: KeyContainer[] = [];
		if (!options.dryRun && !canDecrypt && (!options.novids || !options.noaudio)) {
			console.error('No valid Widevine or PlayReady CDM detected. Please ensure a supported and functional CDM is installed.');
			return undefined;
		}

		if (!options.dryRun && !this.cfg.bin.ffmpeg) this.cfg.bin = await yamlCfg.loadBinCfg();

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

		const serverIndex = options.x > 0 && options.x <= streamServers.length ? options.x - 1 : 0;
		const selectedServer = streamServers[serverIndex];
		const selectedList = streamPlaylists[selectedServer];
		if (!selectedList || (pass?.role !== 'audio' && !selectedList.video?.length)) {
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
			if (pass?.role !== 'audio')
				console.warn(
					`The requested quality of ${options.q} is greater than the maximum ${videos.length}.\n[WARN] Therefor the maximum will be capped at ${videos.length}.`
				);
			chosenVideoQuality = videos.length;
		}
		chosenVideoQuality--;

		const chosenVideoSegments = videos[chosenVideoQuality];

		console.info(`Servers available:\n\t${streamServers.join('\n\t')}`);
		if (pass?.role !== 'audio') console.info(`Available Video Qualities:\n\t${videos.map((a, ind) => `[${ind + 1}] ${a.resolutionText}`).join('\n\t')}`);
		if (pass?.role !== 'video') console.info(`Available Audio Qualities:\n\t${audios.map((a, ind) => `[${ind + 1}] ${a.resolutionText}`).join('\n\t')}`);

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

		const chosenAudios: (typeof audios)[0][] = [];
		const audioByLanguage: Record<string, (typeof audios)[0][]> = {};
		for (const audio of audios) {
			if (!audioByLanguage[audio.language.code]) audioByLanguage[audio.language.code] = [];
			audioByLanguage[audio.language.code].push(audio);
		}
		for (const dubLang of options.dubLang as string[]) {
			if (audioByLanguage[dubLang]) {
				let chosenAudioQuality = options.q === 0 ? audios.length : options.q;
				if (chosenAudioQuality > audioByLanguage[dubLang].length) {
					chosenAudioQuality = audioByLanguage[dubLang].length;
				}
				chosenAudioQuality--;
				chosenAudios.push(audioByLanguage[dubLang][chosenAudioQuality]);
			}
		}
		if (chosenAudios.length === 0 && audioEnabled) {
			console.error(`Chosen audio language(s) does not exist for episode ${selectedEpisode.episodeInformation.episodeNumber}`);
			return undefined;
		}

		const videoLanguage = chosenAudios[0]?.language ?? audios[0]?.language ?? langsData.languages.find((lang) => lang.code === options.dubLang[0]);
		if (videoEnabled && !options.dryRun && !videoLanguage) {
			console.error('No language for selected video.');
			return undefined;
		}
		const qualityLines = [];
		if (pass?.role !== 'audio') qualityLines.push(`Video: ${chosenVideoSegments.resolutionText}`);
		if (pass?.role !== 'video' && chosenAudios.length) qualityLines.push(`Audio: ${chosenAudios[0].resolutionText}`);
		console.info(`Selected quality: \n\t${qualityLines.join('\n\t')}\n\tServer: ${selectedServer}`);
		if (pass?.role !== 'video') console.info(`Selected (Available) Audio Languages: ${chosenAudios.map((a) => a.language.name).join(', ')}`);
		const requestedSubs = (options.dlsubs ?? []) as string[];
		const allSubs = requestedSubs.includes('all');
		const wantsSubtitle = (locale: string) => allSubs || (!requestedSubs.includes('none') && requestedSubs.includes(locale));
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
			return { dryRun: true, error: false, data: [], fileName: '' };
		}
		if (videoEnabled) console.info('Stream URL:', chosenVideoSegments.segments[0].map.uri.split('/init.mp4')[0]);

		const fileName = pass?.fileName || parseFileName(options.fileName, variables, options.numbers, options.override).join(path.sep);

		const videoProtection = videoEnabled ? chosenVideoSegments : undefined;
		const audioProtection = audioEnabled ? chosenAudios[0] : undefined;
		const widevineInit = videoProtection?.pssh_wvd ?? audioProtection?.pssh_wvd;
		const playreadyInit = videoProtection?.pssh_prd ?? audioProtection?.pssh_prd;
		if (widevineInit && cdm === 'widevine') {
			encryptionKeys = await getKeysWVD(widevineInit, 'https://shield-drm.imggaming.com/api/v2/license', {
				...clientHeaders(owner),
				Authorization: `Bearer ${selectedEpisode.jwtToken}`,
				'X-Drm-Info': 'eyJzeXN0ZW0iOiJjb20ud2lkZXZpbmUuYWxwaGEifQ=='
			});
		}

		if (playreadyInit && cdm === 'playready') {
			encryptionKeys = await getKeysPRD(playreadyInit, 'https://shield-drm.imggaming.com/api/v2/license', {
				...clientHeaders(owner),
				Authorization: `Bearer ${selectedEpisode.jwtToken}`,
				'X-Drm-Info': 'eyJzeXN0ZW0iOiJjb20ubWljcm9zb2Z0LnBsYXlyZWFkeSJ9'
			});
		}

		if (videoEnabled) {
			//Download Video
			logStreamParts('video', chosenVideoSegments.segments.length, options.partsize);
			const tsFile = path.isAbsolute(fileName) ? fileName : path.join(this.cfg.dir.content, fileName);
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
				if (chosenVideoSegments.pssh_wvd || chosenVideoSegments.pssh_prd) {
					console.info('Decryption Needed, attempting to decrypt');
					if (encryptionKeys.length == 0) {
						console.error('Failed to get encryption keys');
						return undefined;
					}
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
						console.warn('mp4decrypt/shaka not found, files need decryption. Decryption Keys:', encryptionKeys);
					}
				}
			}
		} else if (!pass) {
			console.info('Skipping Video');
		}

		if (audioEnabled) {
			for (const audio of chosenAudios) {
				const chosenAudioSegments = audio;
				//Download Audio (if available)
				logStreamParts('audio', chosenAudioSegments.segments.length, options.partsize);
				const tempFile = parseFileName(`temp-${selectedEpisode.id}.${chosenAudioSegments.language.name}`, variables, options.numbers, options.override).join(path.sep);
				const tempTsFile = path.isAbsolute(tempFile as string) ? tempFile : path.join(this.cfg.dir.content, tempFile);
				const outFile = pass?.fileName
					? fileName + '.' + chosenAudioSegments.language.name
					: parseFileName(options.fileName + '.' + chosenAudioSegments.language.name, variables, options.numbers, options.override).join(path.sep);
				const tsFile = path.isAbsolute(outFile as string) ? outFile : path.join(this.cfg.dir.content, outFile);
				const dirName = path.dirname(tsFile);
				if (!fs.existsSync(dirName)) {
					fs.mkdirSync(dirName, { recursive: true });
				}
				const audioJson: M3U8Json = {
					segments: chosenAudioSegments.segments
				};
				const audioDownload = await new streamdl({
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
				if (chosenAudioSegments.pssh_wvd || chosenAudioSegments.pssh_prd) {
					console.info('Decryption Needed, attempting to decrypt');
					if (encryptionKeys.length == 0) {
						console.error('Failed to get encryption keys');
						return undefined;
					}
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
						console.warn('mp4decrypt not found, files need decryption. Decryption Keys:', encryptionKeys);
					}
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

		if (pass?.role !== 'video' && !options.skipsubs && options.dlsubs.indexOf('none') == -1) {
			if (subs.length > 0) {
				let subIndex = 0;
				for (const sub of subs) {
					const subLang = langsData.languages.find((a) => a.new_hd_locale === sub.language);
					if (!subLang) {
						console.warn(`Language not found for subtitle language: ${sub.language}, Skipping`);
						continue;
					}
					const sxData: Partial<sxItem> = {};
					sxData.file = langsData.subsFile(fileName as string, subIndex + '', subLang, false, options.ccTag);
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
			fileName: fileName ? (path.isAbsolute(fileName) ? fileName : path.join(this.cfg.dir.content, fileName)) || './unknown' : './unknown'
		};
	}

	public async muxStreams(data: DownloadedMedia[], options: Record<any, any>, inverseTrackOrder: boolean = true): Promise<boolean> {
		this.cfg.bin = await yamlCfg.loadBinCfg();
		let hasAudioStreams = false;
		if (options.novids || data.filter((a) => a.type === 'Video').length === 0) {
			console.info('Skip muxing since no vids are downloaded');
			return true;
		}
		if (options.subdlfailed && options.skipMuxOnSubFail) {
			console.info('Skip muxing since some subtitles failed to download');
			return true;
		}
		if (data.some((a) => a.type === 'Audio')) {
			hasAudioStreams = true;
		}
		const merger = new Merger({
			onlyVid: hasAudioStreams
				? data
						.filter((a) => a.type === 'Video')
						.map((a): MergerInput => {
							if (a.type === 'Subtitle') throw new Error('Never');
							return {
								lang: a.lang,
								path: a.path
							};
						})
				: [],
			skipSubMux: options.skipSubMux,
			inverseTrackOrder: inverseTrackOrder,
			keepAllVideos: options.keepAllVideos,
			onlyAudio: hasAudioStreams
				? data
						.filter((a) => a.type === 'Audio')
						.map((a): MergerInput => {
							if (a.type === 'Subtitle') throw new Error('Never');
							return {
								lang: a.lang,
								path: a.path
							};
						})
				: [],
			output: `${options.output}.${options.mp4 ? 'mp4' : 'mkv'}`,
			subtitles: data
				.filter((a) => a.type === 'Subtitle')
				.map((a): SubtitleInput => {
					if (a.type === 'Video') throw new Error('Never');
					if (a.type === 'Audio') throw new Error('Never');
					return {
						file: a.path,
						language: a.language,
						closedCaption: a.cc
					};
				}),
			simul: data
				.filter((a) => a.type === 'Video')
				.map((a): boolean => {
					if (a.type === 'Subtitle') throw new Error('Never');
					return !a.uncut as boolean;
				})[0],
			fonts: Merger.makeFontsList(this.cfg.dir.fonts, data.filter((a) => a.type === 'Subtitle') as sxItem[]),
			videoAndAudio: hasAudioStreams
				? []
				: data
						.filter((a) => a.type === 'Video')
						.map((a): MergerInput => {
							if (a.type === 'Subtitle') throw new Error('Never');
							return {
								lang: a.lang,
								path: a.path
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
