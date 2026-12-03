// api domains
const domain = {
	cr_www: 'https://www.crunchyroll.com',
	// cr_api: 'https://beta-api.crunchyroll.com',
	cr_playback: 'https://cr-play-service.prd.crunchyrollsvc.com',
	cr_license: 'https://cr-license-proxy.prd.crunchyrollsvc.com',
	hd_www: 'https://www.hidive.com',
	hd_api: 'https://api.hidive.com',
	// hd_new: 'https://dce-frontoffice.imggaming.com'
	hd_new: 'https://hidive.api.onvesper.com'
};

export type APIType = {
	// ## Crunchyroll

	// Android TV and native client
	basic_auth_token: string;

	// Android phone OAuth client (--device android)
	phone_client_id: string;
	phone_client_secret: string;

	// Account and sign-in endpoints
	auth: string;
	me: string;
	profile: string;
	subscription_benefits: (externalId: string) => string;

	// Catalog, playback and license endpoints
	search: string;
	content_cms: string;
	content_music: string;
	browse_all_series: string;
	streaming_sessions: string;
	drm_widevine: string;
	drm_widevine_offline: string;
	drm_widevine_offline_backup: string;
	drm_playready: string;

	// CMS bucket and authorization
	cms_bucket: string;
	cms_auth: string;

	// Native request headers
	crunchyDefUserAgent: string;
	crunchyDefHeader: Record<string, any>;
	crunchyAuthHeader: Record<string, string>;
	crunchyAuthRefreshHeader: Record<string, string>;

	// Browser-cookie client (etp_rt login with --token)
	web_basic_auth_token: string;
	crunchyWebAuthHeader: Record<string, string>;

	// ## HIDIVE

	// Legacy API and client identifiers
	hd_apikey: string;
	hd_devName: string;
	hd_appId: string;
	hd_clientWeb: string;
	hd_clientExo: string;
	hd_api: string;

	// Current API
	hd_new_api: string;
	hd_new_apiKey: string;
	hd_android_api: string;
	hd_android_apiKey: string;
	hd_android_version: string;
	hd_android_userAgent: string;
	hd_android_offlineBoard: string;
	hd_androidtv_api: string;
	hd_androidtv_apiKey: string;
	hd_androidtv_version: string;
	hd_androidtv_userAgent: string;
	hd_androidtv_subscribeKey: string;
	hd_new_version: string;
};

const api: APIType = {
	// ## Crunchyroll

	// Android TV and native client
	basic_auth_token: 'ZXI5bmdnMmtvNW9oaXJsYTUxaTI6VmwxVDBQbjhRWko2d3o0NnhYRGxIekRGUDV0Wlgxb3E=',

	// Android phone OAuth client (--device android)
	phone_client_id: 'cwokfwxiwyeonhvkkwoq',
	phone_client_secret: '66nlgSSvu44gXrAlDMo7EX__zJsl8VXO',

	// Account and sign-in endpoints
	auth: `${domain.cr_www}/auth/v1/token`,
	me: `${domain.cr_www}/accounts/v1/me`,
	profile: `${domain.cr_www}/accounts/v1/me/profile`,
	subscription_benefits: (externalId) => `${domain.cr_www}/subs/v1/subscriptions/${encodeURIComponent(externalId)}/benefits`,

	// Catalog, playback and license endpoints
	search: `${domain.cr_www}/content/v2/discover/search`,
	content_cms: `${domain.cr_www}/content/v2/cms`,
	content_music: `${domain.cr_www}/content/v2/music`,
	browse_all_series: `${domain.cr_www}/content/v2/discover/browse`,
	streaming_sessions: `${domain.cr_playback}/v1/sessions/streaming`,
	drm_widevine: `https://cr-license-proxy.prd.crunchyrollsvc.com/v1/license/widevine`,
	drm_widevine_offline: `${domain.cr_www}/license/v1/download/license/widevine?specConform=true`,
	drm_widevine_offline_backup: `https://cr-license-proxy.prd.crunchyrollsvc.com/v1/download/license/widevine?specConform=true`,
	drm_playready: `https://cr-license-proxy.prd.crunchyrollsvc.com/v1/license/playReady`,

	// CMS bucket and authorization
	cms_bucket: `${domain.cr_www}/cms/v2`,
	cms_auth: `${domain.cr_www}/index/v2`,

	// Native request headers
	crunchyDefUserAgent: 'Crunchyroll/ANDROIDTV/3.81.0_22375 (Android 12; en-US; SHIELD Android TV Build/SR1A.220624.014)',
	crunchyDefHeader: {},
	crunchyAuthHeader: {},
	crunchyAuthRefreshHeader: {},

	// Browser-cookie client (etp_rt login with --token)
	web_basic_auth_token: 'bm9haWhkZXZtXzZpeWcwYThsMHE6',
	crunchyWebAuthHeader: {},

	// ## HIDIVE

	// Legacy API and client identifiers
	hd_apikey: '508efd7b42d546e19cc24f4d0b414e57e351ca73',
	hd_devName: 'Android',
	hd_appId: '24i-Android',
	hd_clientWeb: 'okhttp/3.4.1',
	hd_clientExo: 'smartexoplayer/1.6.0.R (Linux;Android 6.0) ExoPlayerLib/2.6.0',
	hd_api: `${domain.hd_api}/api/v1`,

	// Current API
	hd_new_api: `${domain.hd_new}/api`,
	hd_new_apiKey: '857a1e5d-e35e-4fdf-805b-a87b6f8364bf',
	// HIDIVE Android phone 12.6.0, build 2000870. Platform-specific app key and OkHttp identity.
	hd_android_api: 'https://hidive.api.onvesper.com/api',
	hd_android_apiKey: '4dc1e8df-5869-41ea-95c2-6f04c67459ed',
	hd_android_version: '12.6.0',
	hd_android_userAgent: 'okhttp/4.12.0',
	// Shield uses Android Build.BOARD for offline download requests.
	hd_android_offlineBoard: 'goldfish_arm64',
	// HIDIVE Android TV 4.0.0, build 3001720.
	hd_androidtv_api: 'https://tv.api.onvesper.com/api',
	hd_androidtv_apiKey: 'eca673f3-11cb-4716-8c75-1d1bd024aee2',
	hd_androidtv_version: '4.0.0 (c86c0ef)',
	hd_androidtv_userAgent: 'okhttp/4.12.0',
	hd_androidtv_subscribeKey: 'sub-c-c2377c2e-1753-11ea-9234-a6989f9d21fe',
	hd_new_version: '6.60.0.2ec815d'
};

api.crunchyDefHeader = {
	'User-Agent': api.crunchyDefUserAgent,
	'Accept-Encoding': 'gzip',
	Connection: 'Keep-Alive',
	Host: 'www.crunchyroll.com'
};

// set header
api.crunchyAuthHeader = {
	Accept: 'application/json',
	'Accept-Charset': 'UTF-8',
	'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
	'Request-Type': 'SignIn',
	...api.crunchyDefHeader
};

// set header
api.crunchyAuthRefreshHeader = {
	Accept: 'application/json',
	'Accept-Charset': 'UTF-8',
	'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
	...api.crunchyDefHeader
};

// set header (web client, etp_rt_cookie grant)
api.crunchyWebAuthHeader = {
	Authorization: `Basic ${api.web_basic_auth_token}`,
	Accept: 'application/json',
	'Accept-Charset': 'UTF-8',
	'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
	Origin: domain.cr_www,
	Referer: `${domain.cr_www}/`
};

export { domain, api };
