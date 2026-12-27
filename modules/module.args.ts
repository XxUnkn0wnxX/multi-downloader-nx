import packageJson from '../package.json';
import { forkReleaseUrl } from './module.fork-display';
import { dubLanguageCodes, languages, searchLocales, subtitleLanguagesFilter } from './module.langsData';
import { CrunchyVideoPlayStreams, CrunchyAudioPlayStreams } from '../@types/enums';

// Keep ADN registered for existing profiles and internal provider fixtures.
export const cliServices = ['crunchy', 'hidive', 'adn'];
export const availableCliServices = cliServices.filter((name) => name !== 'adn');
export const adnMaintenanceNotice = 'ADN is disabled until maintenance can be completed.';
const crunchyDubLanguageCodes = [...new Set(languages.filter((language) => language.cr_locale).map((language) => language.code))];

const groups = {
	auth: 'Authentication:',
	fonts: 'Fonts:',
	search: 'Search:',
	dl: 'Downloading:',
	mux: 'Muxing:',
	fileName: 'Filename Template:',
	debug: 'Debug:',
	util: 'Utilities:',
	help: 'Help:',
	gui: 'GUI:'
};

export type AvailableFilenameVars = 'title' | 'episode' | 'showTitle' | 'seriesTitle' | 'season' | 'width' | 'height' | 'service';

const availableFilenameVars: AvailableFilenameVars[] = ['title', 'episode', 'showTitle', 'seriesTitle', 'season', 'width', 'height', 'service'];

export type AvailableMuxer = 'ffmpeg' | 'mkvmerge';
export const muxer: AvailableMuxer[] = ['ffmpeg', 'mkvmerge'];

export type TAppArg<T extends boolean | string | number | unknown[], K = any> = {
	name: string;
	group: keyof typeof groups;
	type: 'boolean' | 'string' | 'number' | 'array';
	choices?: T[];
	alias?: string;
	describe: string;
	sharedHelp?: string;
	serviceDocs?: Partial<Record<'crunchy' | 'hidive' | 'adn', { usage: string; description: string; choices?: string[]; default?: string }>>;
	providerConfig?: boolean;
	docDescribe: true | string; // true means use describe for the docs
	docType?: string; // Reader-facing type when it differs from the parser type
	defaultLabel?: string;
	default?:
		| T
		| {
				default: T | undefined;
				name?: string;
		  };
	service: Array<'crunchy' | 'hidive' | 'adn' | 'all'>;
	// Accepted for an existing redirect or saved command, but hidden from this service’s help.
	compatibilityServices?: Array<'crunchy' | 'hidive' | 'adn'>;
	usage: string; // -(-)${name} will be added for each command,
	demandOption?: true;
	transformer?: (value: T) => K;
};

const args: TAppArg<boolean | number | string | unknown[]>[] = [
	{
		name: 'absolute',
		describe: 'Use absolute numbers for the episode',
		docDescribe: 'Use absolute numbers for the episode. If not set, it will use the default index numbers',
		group: 'dl',
		service: ['crunchy'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'auth',
		sharedHelp: 'Sign in to HIDIVE with your username or email and password',
		describe: 'Sign in (Crunchyroll CLI: use --device or --token)',
		type: 'boolean',
		group: 'auth',
		service: ['all'],
		docDescribe:
			'Use `--service hidive --auth` to sign in with a username or email and password. On HIDIVE, `--auth` prompts in the terminal. Use `--device api` for the same API login in a window. Both replace the API sign-in only. On Crunchyroll, `--auth` shows a reminder. Use `--device android` for phone sign-in, `--device androidtv` for TV activation, `--device web [firefox|chrome]` for browser sign-in, or `--token` to import a cookie. [Service sign-in guide](AUTHENTICATION.md).',
		usage: ''
	},
	{
		name: 'device',
		sharedHelp:
			'HIDIVE --auth prompts in the terminal. --device api opens a window for the same API login as --auth. Use --device android for phone sign-in, --device androidtv for TV activation, or --device web for website sign-in. Add --dry-run to preview.',
		serviceDocs: {
			hidive: {
				usage: '[api|android|androidtv|web] [browser]',
				description:
					'Use `--service hidive --device api` to open the AniDL window for the same API login as `--auth` in the terminal. Use `--device web` or `--device web firefox` to sign in on the HIDIVE website with the Firefox browser identity. Use `--device web chrome` for Chrome. Both browsers share one Web slot. Use `--device android` for the Android phone login in the AniDL window. Use `--device androidtv` to request a TV PIN and open the HIDIVE approval page. API, Android phone, Android TV and Web each have a saved slot. The password and Web windows close after AniDL verifies and saves the sign-in. `--dry-run` previews the window routes offline. The Android TV preview requests a PIN and skips browser launch and approval. Add `--nosess` for a temporary sign-in or `--skipUpdate` to skip the startup update check. [HIDIVE sign-in guide](AUTHENTICATION.md#hidive-android-phone-sign-in).'
			}
		},
		describe: 'Crunchyroll sign-in: --device androidtv, --device android or --device web. Use --dry-run to preview.',
		type: 'string',
		group: 'auth',
		service: ['crunchy', 'hidive'],
		docDescribe:
			'Use `--device androidtv` for TV activation, `--device android` for phone sign-in, or `--device web` to sign in through the Crunchyroll window with Firefox. Use `--device web firefox` to select Firefox explicitly or `--device web chrome` to select Chrome. Put the browser name immediately after `web`. Each successful web sign-in replaces the same portable web session. The saved browser profile is used for subsequent web playback requests. `--dry-run` previews without opening a window or exchanging tokens. Android TV still requests a real activation code. [Sign-in guide](AUTHENTICATION.md#crunchyroll).',
		usage: '[type] [browser]'
	},
	{
		name: 'dlFonts',
		group: 'fonts',
		describe: 'Download all required fonts for mkv muxing',
		docDescribe:
			'Download the full Crunchyroll subtitle font catalog into the configured fonts directory. AniDL also fetches missing catalog fonts on demand when muxing a Crunchyroll MKV.',
		service: ['crunchy'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'search',
		group: 'search',
		alias: 'f',
		describe: 'Search of an anime by the given string',
		type: 'string',
		docDescribe: true,
		service: ['all'],
		usage: '${search}'
	},
	{
		name: 'search-type',
		describe: 'Search by type',
		sharedHelp: 'Filter HIDIVE search (all, series, video, playlist or live_event).',
		docDescribe: 'Search only the selected Crunchyroll category. Set the default in the crunchyroll block of the CLI config.',
		group: 'search',
		service: ['crunchy', 'hidive'],
		providerConfig: true,
		serviceDocs: {
			hidive: {
				usage: '${type}',
				choices: ['all', 'series', 'video', 'playlist', 'live_event'],
				default: 'all',
				description:
					'Filter HIDIVE search to series, videos (episodes and movies), playlists or live events. Use all to search the four categories. Set the default in the hidive block of the CLI config.'
			}
		},
		type: 'string',
		usage: '${type}',
		choices: ['', 'top_results', 'series', 'movie_listing', 'episode'],
		default: {
			default: ''
		}
	},
	{
		name: 'page',
		alias: 'p',
		describe: 'Set the page number for search results',
		docDescribe: 'Select a page of search results. The first page is 1 on Crunchyroll and HIDIVE, or 0 on ADN.',
		group: 'search',
		service: ['all'],
		type: 'number',
		usage: '${page}'
	},
	{
		name: 'locale',
		describe: 'Set the service locale',
		docDescribe: 'Set the locale for API requests.',
		group: 'search',
		choices: [...searchLocales.filter((a) => a !== undefined)] as string[],
		default: {
			default: 'en-US'
		},
		type: 'string',
		service: ['crunchy', 'adn'],
		usage: '${locale}'
	},
	{
		group: 'search',
		name: 'new',
		describe: 'Get last updated series list',
		docDescribe:
			'List up to 50 recently updated series per request. Consecutive `--page` values start 25 items apart, so their results may overlap. Use `--search-type` to choose another content type.',
		service: ['crunchy'],
		compatibilityServices: ['hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		group: 'dl',
		alias: 'flm',
		name: 'movie-listing',
		describe: 'Get video list by Movie Listing ID',
		docDescribe: true,
		service: ['crunchy'],
		type: 'string',
		usage: '${ID}'
	},
	{
		group: 'dl',
		alias: 'sraw',
		name: 'show-raw',
		describe: 'Get Raw Show data',
		docDescribe: true,
		service: ['crunchy'],
		type: 'string',
		usage: '${ID}'
	},
	{
		group: 'dl',
		alias: 'seraw',
		name: 'season-raw',
		describe: 'Get Raw Season data',
		docDescribe: true,
		service: ['crunchy'],
		type: 'string',
		usage: '${ID}'
	},
	{
		group: 'dl',
		alias: 'slraw',
		name: 'show-list-raw',
		describe: 'Get Raw Show list data',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'series',
		group: 'dl',
		alias: 'srz',
		describe: 'Get season list by series ID',
		docDescribe:
			'Use the numeric series ID for HIDIVE. On Crunchyroll, use the series ID. This supports multiple --dubLang languages and --allDubs. Add -s to select one Crunchyroll season.',
		service: ['crunchy', 'hidive'],
		type: 'string',
		usage: '${ID}'
	},
	{
		name: 's',
		group: 'dl',
		type: 'string',
		describe: 'Select a season on Crunchyroll or HIDIVE',
		docDescribe:
			'Select a season ID on Crunchyroll or HIDIVE, or a show ID on ADN. On Crunchyroll, combine -s with --srz to select one season of a series, or use --dubLang or --allDubs to select audio languages.',
		service: ['all'],
		usage: '${ID}'
	},
	{
		name: 'e',
		group: 'dl',
		describe: 'Set the episode(s) to download from any given show',
		docDescribe:
			'Set the episode(s) to download from any given show.' +
			'\nFor multiple selection: 1-4 OR 1,2,3,4 ' +
			'\nFor special episodes: S1-4 OR S1,S2,S3,S4 where S is the special letter.' +
			'\nOn Crunchyroll and HIDIVE, use whole episode numbers. Spaces around commas and hyphens are optional. With a season or series selector, examples include `-e 1 - 10` and `-e 1, 4, 6-10`. Invalid selectors stop the command. A direct HIDIVE download takes one numeric content ID.',
		service: ['all'],
		type: 'string',
		usage: '${selection}',
		alias: 'episode'
	},
	{
		name: 'extid',
		group: 'dl',
		describe: 'Set the external id to lookup/download',
		docDescribe: 'Look up or download a title by its legacy Crunchyroll ID.',
		service: ['crunchy'],
		type: 'string',
		usage: '${selection}',
		alias: 'externalid'
	},
	{
		name: 'q',
		group: 'dl',
		describe: 'Select a listed quality number. Use 0 for automatic selection.',
		default: {
			default: 0
		},
		docDescribe:
			'Choose a listed quality number or use `-q 0` (default) for automatic selection. Save `q` under `global` or a provider group and override it with `-q` for one run. For shared Crunchyroll DASH streams, automatic selection considers dub timing, then resolution and advertised bitrate. A valid numbered choice keeps its row. If a numbered streaming DASH row disappears before transfer, AniDL can try one eligible replacement at the same height. The list marks the old and new rows `Discarded` and `Re-selected`. Compact lists show up to four Current and four Legacy entries in each of the top three resolution groups. Hidden rows leave gaps. Use `--qall` to show all eligible entries. Tags such as `[V:jpn]` and `[A:eng]` identify video and audio separately. Global DASH picks the highest Current audio independently and shows the selected audio server. HLS shows its selected variant and uses its audio group. HIDIVE streaming uses the qualities advertised in the selected DASH manifest. HIDIVE Android offline downloads use LOW, MEDIUM and HIGH tiers. `-q 0` selects HIGH.',
		service: ['all'],
		type: 'number',
		usage: '${qualityLevel}'
	},
	{
		name: 'qall',
		group: 'dl',
		docType: 'boolean or language list',
		describe:
			'Show all eligible video qualities. --qall alone scans all languages in streaming mode (slower, may trigger rate limits). To add video languages to the selected dubs, use the same codes as --dubLang, e.g. --qall jpn,deu or --qall jpn deu.',
		docDescribe:
			'With no language list, scan all languages and show every eligible Crunchyroll video quality in streaming mode. Optional Crunchyroll language tags (the same as the Crunchyroll `--dubLang` choices, separated by commas or spaces) limit the video catalogue to the episode’s selected dubs plus those tags. For example, `--dubLang eng,jpn --qall deu` compares English, Japanese and German video while retaining English and Japanese audio. Under `global:` or `crunchyroll:`, set `qall: false` (default), `qall: true` or a list such as `qall: [deu, jpn]`. Only Crunchyroll uses this preference; its provider setting overrides the global value. HIDIVE and ADN ignore it. A comma- or space-separated string of tags also works. A CLI flag replaces the saved scope; `--qall=false` disables it for one run. In the CLI, saved `qall` is applied and validated only for downloads, previews with selected episodes and archive replay, not searching, listing-only commands, `--checklangs` or standalone diagnostics. Previews and downloads use the same selection. Extra video sources never add audio, change subtitle choices or increase the dub count in timing results. Unavailable extra language tags are skipped with a notice. Experimental `--offline-lic` supports explicit language lists within its existing discovery and timing limits, but ignores bare `--qall` or configured `qall: true` with a notice. Offline HLS remains limited to one selected dub without extra video locales. Default pacing samples 700–1100 ms before each discovery request; an explicit discovery timer replaces it. Active discovery work is limited to 180 seconds, with an extra-time message on the existing status row after 90 seconds. Scanning additional languages sends more requests and may trigger rate limits affecting normal viewing. Quality numbers remain stable within the active catalogue; changing its language scope can change them.',
		default: { default: false },
		choices: crunchyDubLanguageCodes,
		service: ['crunchy'],
		type: 'boolean',
		usage: '[language tags]'
	},
	{
		name: 'discovery-timmer',
		alias: 'disctmr',
		group: 'dl',
		service: ['crunchy'],
		type: 'number',
		describe: 'Discovery pause in ms: automatic per batch, or per request for multi-dub/--qall; set an exact pause or 0.',
		defaultLabel: 'automatic',
		docDescribe:
			'Set an exact pause in milliseconds between normal eight-request discovery batches, or before each request for multi-dub or --qall discovery. Unset uses automatic 250–400 ms batch gaps with response-time credit and a six-second added-wait budget, or 700–1100 ms per request for multi-dub or --qall. Zero disables normal pacing. Fixed pauses are not capped at six seconds; discovery and request deadlines and 429 recovery still apply.',
		default: { default: undefined },
		usage: '${milliseconds}',
		transformer: (value) => {
			if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !/^\d+$/.test(value)))
				throw new Error('--discovery-timmer requires a nonnegative safe integer in milliseconds');
			const result = Number(value);
			if (!Number.isSafeInteger(result) || result < 0) throw new Error('--discovery-timmer requires a nonnegative safe integer in milliseconds');
			return result;
		}
	},
	{
		name: 'dlVideoOnce',
		describe: 'Request the selected video once when downloading multiple dubs.',
		type: 'boolean',
		group: 'dl',
		service: ['crunchy', 'adn'],
		docDescribe:
			'On ADN, request the best selected video quality once and use the lowest video quality for later dubs. On Crunchyroll this option applies to per-language DASH downloads. Shared DASH already uses one video with either setting. When HLS carries a required dub only inside another video, AniDL announces that extra transfer and uses its audio in the single-video mux. `--keepAllVideos` requests multiple video tracks.',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'chapters',
		describe: 'Will fetch the chapters and add them into the final video',
		type: 'boolean',
		group: 'dl',
		service: ['crunchy', 'adn'],
		docDescribe: 'Will fetch the chapters and add them into the final video.',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'removeBumpers',
		describe: 'Remove bumpers from final video',
		type: 'boolean',
		group: 'dl',
		service: [],
		compatibilityServices: ['hidive'],
		docDescribe:
			'If selected, it will remove the bumpers such as the hidive intro from the final file.' +
			'\nCurrently disabling this sometimes results in bugs such as video/audio desync',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'originalFontSize',
		describe: 'Keep original font size',
		type: 'boolean',
		group: 'dl',
		service: ['crunchy', 'hidive'],
		docDescribe: 'If selected, it will prefer to keep the original Font Size defined by the service.',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'x',
		group: 'dl',
		describe: 'Select the server to use',
		choices: [1, 2, 3, 4],
		default: {
			default: 1
		},
		type: 'number',
		alias: 'server',
		docDescribe: true,
		service: ['all'],
		usage: '${server}'
	},
	{
		name: 'cstream',
		group: 'dl',
		alias: 'cs',
		service: ['crunchy'],
		type: 'string',
		describe: '(Please use --vstream and --astream instead, this will deprecate soon)',
		choices: [...Object.keys(CrunchyVideoPlayStreams), 'none'],
		docDescribe: true,
		usage: '${device}'
	},
	{
		name: 'vstream',
		providerConfig: true,
		group: 'dl',
		alias: 'vs',
		service: ['crunchy', 'hidive'],
		sharedHelp: 'Select the HIDIVE video sign-in (api, android, androidtv or web).',
		serviceDocs: {
			hidive: {
				usage: '${type}',
				choices: ['web', 'api', 'android', 'androidtv'],
				default: 'api',
				description:
					'Use the selected saved HIDIVE sign-in for video. Each type tries V5 first and uses V4 if the playback route or DASH source is unavailable. The default is `api`. For example, `--vstream web --astream api` selects web video and API audio. Mixed selection requires both saved sessions to identify the same account.'
			}
		},
		type: 'string',
		describe:
			'Select a specific Crunchyroll video playback endpoint by device. Use web for the browser profile saved at sign-in. Availability and quality depend on the service.',
		docDescribe:
			'Select the video endpoint. Set `vstream` under `crunchyroll` in the CLI config. Use `web` for the Firefox or Chrome profile saved at sign-in. See [stream endpoint sign-in requirements](GET-STARTED.md#crunchyroll-streams-and-quality).',
		choices: [...Object.keys(CrunchyVideoPlayStreams), 'none'],
		default: {
			default: 'androidtv'
		},
		usage: '${device}'
	},
	{
		name: 'astream',
		providerConfig: true,
		group: 'dl',
		alias: 'as',
		service: ['crunchy', 'hidive'],
		sharedHelp: 'Select the HIDIVE audio sign-in (api, android, androidtv or web).',
		serviceDocs: {
			hidive: {
				usage: '${type}',
				choices: ['web', 'api', 'android', 'androidtv'],
				default: 'api',
				description:
					'Use the selected saved HIDIVE sign-in for audio. Each type tries V5 first and uses V4 if the playback route or DASH source is unavailable. The default is `api`. For example, `--vstream web --astream api` selects web video and API audio. Mixed selection requires both saved sessions to identify the same account.'
			}
		},
		type: 'string',
		describe:
			'Select a specific Crunchyroll audio playback endpoint by device. Use web for the browser profile saved at sign-in. Available renditions and bitrate depend on the service, account, and episode.',
		docDescribe:
			'Select the audio endpoint independently of the video endpoint. Set `astream` under `crunchyroll` in the CLI config. Use `web` for the Firefox or Chrome profile saved at sign-in. A single Crunchyroll command can use multiple saved sessions from the same account. For example, `--vstream androidtv --astream android` uses the Android TV session for video and the Android phone session for audio. See [stream endpoint sign-in requirements](GET-STARTED.md#crunchyroll-streams-and-quality).',
		choices: [...Object.keys(CrunchyAudioPlayStreams), 'none'],
		default: {
			default: 'android'
		},
		usage: '${device}'
	},
	{
		name: 'tsd',
		group: 'dl',
		describe: 'Check playback capacity before episodes; explicitly reset sessions with standalone --tsd.',
		docDescribe:
			'Before each episode, check account capacity with the selected video session, or the audio session for audio-only work. Clear the validated session list only when full and the command clear allowance is available. Finish all planned deletions and fresh verification before resuming below the API-derived account limit. Explicit standalone --tsd uses the active login to clear listed sessions and requires verified zero. After a qualifying playback refusal, capacity checks, any permitted reset and verification use the login and user agent of the refused request. With --debug, TSD traces requests and reports the capacity decision. Actual TSD intervention uses bounded recovery instead of ordinary retry tiers for that unresolved acquisition group; otherwise ordinary recovery remains available. This does not log out and may not clear a rate limit. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md).',
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'hslang',
		group: 'dl',
		describe: 'Download video with specific hardsubs',
		choices: subtitleLanguagesFilter.slice(1),
		default: {
			default: 'none'
		},
		type: 'string',
		usage: '${hslang}',
		docDescribe: true,
		service: ['crunchy']
	},
	{
		name: 'dlsubs',
		sharedHelp: 'Choose subtitle languages by tag, separated by spaces. Use all for every available language or none to skip subtitles.',
		group: 'dl',
		describe:
			'Download subtitles by language tag (space-separated)' +
			`\nCrunchy Only: ${languages
				.filter((a) => a.cr_locale)
				.map((a) => a.locale)
				.join(', ')}`,
		docDescribe: true,
		service: ['all'],
		type: 'array',
		choices: subtitleLanguagesFilter,
		default: {
			default: ['all']
		},
		usage: '${sub1} ${sub2}'
	},
	{
		name: 'skipMuxOnSubFail',
		group: 'dl',
		describe: 'Skips muxing when a subtitle download fails.',
		docDescribe: true,
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'noASSConv',
		group: 'dl',
		describe: 'Disables VTT conversion to ASS.',
		docDescribe: true,
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'noSubFix',
		group: 'dl',
		describe: 'Disables all subtitle fixes and downloads raw subtitles.',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'srtAssFix',
		group: 'dl',
		describe: 'Fixes the recently changed Crunchyroll subtitles provided by Closed Caption Converter.',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'layoutResFix',
		group: 'dl',
		describe: 'Applies the LayoutRes Fix to all ASS subtitles.',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'scaledBorderAndShadowFix',
		group: 'dl',
		describe: 'Applies the ScaledBorderAndShadow Fix to all ASS subtitles.',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'scaledBorderAndShadow',
		group: 'dl',
		service: ['crunchy'],
		type: 'string',
		describe: 'Select if ScaledBorderAndShadow should be set to "yes" or "no".',
		choices: ['yes', 'no'],
		default: {
			default: 'yes'
		},
		docDescribe: true,
		usage: '${yes/no}'
	},
	{
		name: 'originalScriptFix',
		group: 'dl',
		describe: 'Removes the URL in the Original Script line of the ASS subtitles, it prevents from bricking the subs in VLC (Fonts not loading when url not returning 200).',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: true
		}
	},
	{
		name: 'subtitleTimestampFix',
		group: 'dl',
		describe:
			'Fixes subtitle dialogues that go over the video length (deletes dialogues where start is over video length and updates the end timestamp when end is over video length).',
		docDescribe: true,
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'bypasssync',
		group: 'dl',
		service: ['crunchy'],
		type: 'boolean',
		describe: 'Skip selection timing checks. Audio can drift out of sync.',
		docDescribe:
			'Skip timing checks when selecting Crunchyroll streams, including `--qall` comparisons. Audio may drift. This leaves language, availability and protection checks in place. `--noaudio` already skips checks that require audio. Subtitle cues do not affect selection. The mux option `--syncTiming` works independently.',
		default: { default: false },
		usage: ''
	},
	{
		name: 'checklangs',
		group: 'dl',
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		describe: 'List episode audio and subtitle languages.',
		docDescribe:
			'CLI-only. List advertised audio and subtitle languages for a season (-s), series (--srz) or episode and movie IDs (-e). Separate direct content IDs with commas, or combine a series or season with -e to filter episodes. With `--offline-lic` or configured `offline-lic: true`, use the Android phone sign-in and report offline availability from catalogue metadata. Pass `--offline-lic=false` to request a streaming report. This mode stops before quality selection or offline acquisition.',
		default: false,
		usage: ''
	},
	{
		name: 'offline-lic',
		group: 'dl',
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		describe: 'Use experimental Android phone downloads.',
		serviceDocs: {
			hidive: {
				usage: '',
				description:
					'Use the saved HIDIVE Android phone sign-in for both tracks, overriding `--vstream`, `--astream` and their configured defaults. Set `offline-lic: true` under `hidive:` or `global:` to enable it by default for CLI downloads and `--checklangs`; the built-in default is false. Saved values must be YAML booleans (`true` or `false`), not blank or quoted strings. Invalid effective values are rejected when the command uses offline mode selection and are ignored for unrelated commands. Use `--offline-lic=false` to disable it for one command. The episode must allow offline viewing. Select LOW with `-q 1`, MEDIUM with `-q 2`, or HIGH with `-q 3` or `-q 0`. The preview checks eligibility, quality tier and languages before acquisition. Explicit dubs keep their requested order. `--allDubs` uses the offline language list. Combining dubs with video requires compatible video across the selected dubs. Use regular streaming for subtitles alone. HIDIVE season and series listings also use the phone session when this preference is enabled. [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads).'
			}
		},
		docDescribe:
			'Use the saved Crunchyroll Android phone sign-in for both tracks on accounts with offline viewing. Overrides `--vstream`, `--astream`, `--cstream` and their configured defaults. Set `offline-lic: true` under `crunchyroll:` or `global:` to enable it by default for CLI downloads and `--checklangs`; the built-in default is false. Saved values must be YAML booleans (`true` or `false`), not blank or quoted strings. Invalid effective values are rejected when the command uses offline mode selection and are ignored for unrelated commands. Use `--offline-lic=false` to disable it for one command. Scans the selected dubs with the compact quality list by default. An explicit or configured `qall` language list adds video sources within the existing discovery and timing limits; bare `--qall` or configured `qall: true` is ignored. Offline HLS remains limited to one selected dub without extra video locales. [Crunchyroll offline downloads](GET-STARTED.md#experimental-android-phone-downloads).',
		default: { default: false },
		usage: ''
	},
	{
		name: 'dry-run',
		alias: 'dryRun',
		group: 'dl',
		service: ['all'],
		type: 'boolean',
		describe: 'Print available qualities and stream URLs without downloading files.',
		docDescribe:
			'Streaming previews show available qualities and selected stream URLs. With HIDIVE `--offline-lic`, the preview reports eligibility, quality tier and selected languages, then stops before acquisition or media URL lookup. For streaming, Crunchyroll and HIDIVE also print the initialization and first media segment URLs when available, selected subtitle URLs and the configured font for VTT conversion. For each selected download, these two providers print the usual download message followed by [Dry-Run] Download Skipped. Crunchyroll includes selected captions and signs, and reads selected HLS media playlists. No segments, subtitle files, fonts or licenses are fetched. Decryption, muxing and completed-download archive writes are skipped. Download simulations can still authenticate and refresh saved sessions. Sign-in previews apply to Crunchyroll and HIDIVE CLI device commands. This option is CLI or programmatic only and cannot be enabled through cli-defaults.',
		default: false,
		usage: ''
	},
	{
		name: 'novids',
		group: 'dl',
		describe: 'Skip downloading videos',
		docDescribe: true,
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'noaudio',
		group: 'dl',
		describe: 'Skip downloading audio',
		docDescribe: true,
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'CC',
		describe: 'Include Crunchyroll closed captions (true or false)',
		docDescribe:
			'Include tracks identified as closed captions by Crunchyroll. Use --CC false or CC: false to skip captions while keeping selected regular subtitles and signs. Use --CC true to include captions for one command. The default is true; ccTag only controls the caption label.',
		group: 'dl',
		service: ['crunchy'],
		type: 'boolean',
		usage: '${boolean}',
		default: { default: true }
	},
	{
		name: 'nosubs',
		group: 'dl',
		describe: 'Skip subtitle downloads, including languages selected with --dlsubs',
		docDescribe: true,
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'dubLang',
		sharedHelp: 'Choose audio languages by tag. Separate tags with spaces or commas, for example --dubLang jpn,fra.',
		describe:
			'Set the language to download: ' +
			`\nCrunchy Only: ${crunchyDubLanguageCodes.join(', ')}\nSeparate language tags with spaces, commas or a mixture, for example --dubLang eng,jpn hin. Invalid tags are listed and rejected before provider requests. Crunchyroll: both -s and --srz support multiple languages. Direct episode-ID and --extid requests use only the first dub. Every requested dub must be available. Shared DASH selection stops by default if no video matches the timing of every requested dub. --allDubs selects the available dubs. --noaudio skips the audio requirement. Selecting more than two Crunchyroll dubs prints a multi-stream discovery warning. HIDIVE: the selected audio manifest must contain all requested dubs. Use --allDubs for every advertised dub or --noaudio to skip audio selection.`,
		docDescribe: true,
		group: 'dl',
		choices: dubLanguageCodes,
		default: {
			default: [dubLanguageCodes.slice(-1)[0]]
		},
		service: ['all'],
		type: 'array',
		usage: '${dub1} ${dub2}'
	},
	{
		name: 'all',
		describe: 'Used to download all episodes from the show',
		docDescribe: true,
		group: 'dl',
		service: ['all'],
		default: {
			default: false
		},
		type: 'boolean',
		usage: ''
	},
	{
		name: 'fontSize',
		describe: 'Used to set the fontsize of the subtitles',
		default: {
			default: 55
		},
		docDescribe:
			'Set the ASS subtitle font size. On Crunchyroll and HIDIVE, set `originalFontSize: false` in the CLI defaults to use your chosen size when converting WebVTT. ADN uses the size directly.',
		group: 'dl',
		service: ['all'],
		type: 'number',
		usage: '${fontSize}'
	},
	{
		name: 'combineLines',
		describe: 'Merge adjacent lines with same style and text',
		docDescribe: 'If selected, will prevent a line from shifting downwards',
		group: 'dl',
		service: ['hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'allDubs',
		describe: 'Download the dubs available for each episode.',
		docDescribe:
			'Download every dub available for the episode, even if a configured language is missing. For multiple dubs in a shared Crunchyroll DASH stream, automatic selection prefers the video matching the most dubs. If none matches two, AniDL chooses by quality alone. A numbered choice keeps its own timing result. AniDL warns about possible drift and keeps every selected audio track. A missing required track still stops completion. The default list stays compact. Crunchyroll prints one multi-stream discovery warning per command, even for one available dub. Bare `--qall` uses the full-stream warning. HIDIVE orders the available dubs with English first, then Japanese and the other languages alphabetically.',
		group: 'dl',
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'timeout',
		group: 'dl',
		type: 'number',
		describe: 'Set the timeout of all download reqests. Set in millisecods',
		docDescribe: true,
		service: [],
		compatibilityServices: ['crunchy', 'hidive', 'adn'],
		usage: '${timeout}',
		default: {
			default: 15 * 1000
		}
	},
	{
		name: 'waittime',
		group: 'dl',
		type: 'number',
		describe: 'Set the wait between downloads in milliseconds',
		docDescribe: true,
		service: ['crunchy', 'adn'],
		usage: '${waittime}',
		default: {
			default: 0 * 1000
		}
	},
	{
		name: 'simul',
		group: 'dl',
		describe: 'Force downloading simulcast version instead of uncut version (if available).',
		docDescribe: true,
		service: [],
		compatibilityServices: ['hidive'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'mp4',
		group: 'mux',
		describe: 'Mux video into mp4',
		docDescribe: 'If selected, the output file will be an mp4 file (not recommended tho)',
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'keepAllVideos',
		group: 'mux',
		describe: 'Include all downloaded video tracks in the mux.',
		docDescribe:
			'Include all downloaded video tracks in the final file. On Crunchyroll this opts out of shared single-video selection. Use `--nocleanup` to retain separate input files after muxing.',
		service: ['crunchy', 'adn'],
		compatibilityServices: ['hidive'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'syncTiming',
		group: 'mux',
		describe: 'Adjust eligible audio and subtitle timing during muxing (experimental).',
		docDescribe:
			'Experimental duration-based adjustment for combined video and audio inputs. With a locked Crunchyroll video, both FFmpeg and MKVmerge keep it as the reference. Shorter inputs move later, longer inputs move earlier and equal durations stay unchanged. Eligible subtitles and captions follow the audio adjustment. Split DASH tracks and mixed inputs with separate audio keep their timing. This option works independently of `--bypasssync` and cannot guarantee lip sync.',
		service: ['crunchy', 'adn'],
		compatibilityServices: ['hidive'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'skipmux',
		describe: 'Skip muxing video, audio and subtitles',
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'fileName',
		group: 'fileName',
		describe: `Set the filename template. Insert variables with \${variable_name} and use path separators to create folders.\nAvailable variables include ${availableFilenameVars
			.map((a) => `'${a}'`)
			.join(
				', '
			)}.\nIf the filename is too long, AniDL first omits \${title} and its separator. If needed, it uses the service, episode ID and available resolution. The template and metadata stay unchanged.`,
		docDescribe: true,
		service: ['all'],
		type: 'string',
		usage: '${fileName}',
		default: {
			default: '[${service}] ${showTitle} - S${season}E${episode} - ${title} [WEB-DL ${height}p]'
		}
	},
	{
		name: 'numbers',
		group: 'fileName',
		describe: `Set how long a number in the title should be at least.\n${[
			[3, 5, '005'],
			[2, 1, '01'],
			[1, 20, '20']
		]
			.map((val) => `Set in config: ${val[0]}; Episode number: ${val[1]}; Output: ${val[2]}`)
			.join('\n')}`,
		type: 'number',
		default: {
			default: 2
		},
		docDescribe: true,
		service: ['all'],
		usage: '${number}'
	},
	{
		name: 'nosess',
		group: 'debug',
		describe: 'Diagnose without reading or changing saved sign-ins',
		docDescribe:
			'CLI-only diagnostic option. Ignore saved sign-ins for this invocation, including for `--check-auth` and `--check-status`. An explicit sign-in can validate a temporary login, which is discarded when the command exits. Commands that support anonymous access can still run. Playback that requires a saved sign-in reports the missing session.',
		service: ['crunchy', 'hidive'],
		compatibilityServices: ['adn'],
		type: 'boolean',
		usage: '',
		default: false
	},
	{
		name: 'debug',
		group: 'debug',
		describe: 'Show local version and platform details, alone or with --help. Add --debug to a service command for detailed output (which may include tokens).',
		docDescribe:
			'Show local version and platform details, alone or with --help. Add --debug to a service command for detailed output. In console and file logs, saved Crunchyroll and HIDIVE user access and refresh tokens show only their last four characters after `****`. Tokens of four characters or fewer show only `****`. Other request details and URLs can still contain sensitive information.',
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'nocleanup',
		describe: 'Keep downloaded media, subtitles and chapters after muxing',
		docDescribe:
			'Retain mux input tracks, subtitles, chapters and encrypted download inputs where applicable. Decryption and muxing still run. Internal temporary duplicates and completed-download resume markers may still be removed. Failed muxes retain their inputs even without this flag.',
		group: 'mux',
		service: ['all'],
		type: 'boolean',
		default: {
			default: false
		},
		usage: ''
	},
	{
		name: 'help',
		alias: 'h',
		describe: 'Show the help output',
		docDescribe: true,
		group: 'help',
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'check-auth',
		describe: 'Refresh and check the saved sign-ins for this service',
		docDescribe:
			'Standalone CLI action. Use `--service crunchy --check-auth` for Android TV, Android phone and web sign-ins, or `--service hidive --check-auth` to check API, Web, Android phone and Android TV sign-ins. Both accept `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Each saved login renews with its own credentials and must pass a profile check. When available, the country reflects the current connection for that login. Missing or invalid slots include the sign-in command. A live HTTP 429 stops further online checks. Exit status is 0 when all slots for the selected service pass and 1 otherwise.',
		group: 'util',
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'check-status',
		describe: 'Check Crunchyroll playback or HIDIVE catalog status (optional --debug)',
		docDescribe:
			'Standalone CLI action. Select Crunchyroll or HIDIVE with `--service`; optional modifiers are `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Crunchyroll reports playback capacity and its last observed playback wait. Both services show a live HTTP 429 retry time when available, otherwise the saved observation for the same account and route. HIDIVE checks the most recently signed-in type and reports saved access-token expiry and the result of one catalog series request with a 15-second deadline. An expired HIDIVE access token is renewed once before the catalog check. A matching recorded Retry-After defers the request. Neither service starts playback.',
		group: 'util',
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'service',
		describe: `Choose one service (${availableCliServices.join(' or ')}). A leading --service <name> overrides global.service for one command. For service commands, omit --service or leave out the name to use the saved choice. General --help, --debug and --update work without a service. For --version, --show-home or --open-home, only --service <name> and --debug are optional. ${adnMaintenanceNotice}`,
		docDescribe: `Start with \`--service <name>\` to override [\`global.service\`](GET-STARTED.md#cli-defaults) for one command. For service commands, omit \`--service\` or leave out the name to use the saved choice. For example, \`aniDL --service --help\` shows the saved service’s options. General \`--help\`, \`--debug\`, \`--version\`, \`--update\`, \`--show-home\` and \`--open-home\` work without a service. ${adnMaintenanceNotice}`,
		group: 'util',
		service: ['all'],
		type: 'string',
		choices: cliServices,
		usage: '${service}',
		default: {
			default: ''
		},
		demandOption: true
	},
	{
		name: 'update',
		group: 'util',
		describe: `Force a Nightly check with or without --service. Supports --debug. Updates disabled on this fork. Download updates: ${forkReleaseUrl(packageJson.fork)}`,
		docDescribe: `Use \`--update\` on its own or put \`--service crunchy\` or \`--service hidive\` first. AniDL checks for a new Nightly release immediately, even if it checked recently or you turned off automatic checks. Do not combine it with another action or download options. Optional modifiers are \`--debug\`, \`--nosess\`, \`--skipUpdate\`, \`--home\`, \`--proxy\` and \`--proxyAll\`. AniDL prints the [Nightly download link](${forkReleaseUrl(packageJson.fork)}) and exits with status 1 because installation is disabled.`,
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'fontName',
		group: 'fonts',
		describe: 'Set the font to use in subtiles',
		docDescribe: true,
		service: ['all'],
		type: 'string',
		usage: '${fontName}'
	},
	{
		name: 'but',
		describe: 'Download everything but the -e selection',
		docDescribe: true,
		group: 'dl',
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'downloadArchive',
		describe: 'Replay saved archive entries for the selected service',
		group: 'dl',
		docDescribe:
			'Check saved collections for the selected service and skip episodes already marked complete. If there are no entries for this service, AniDL tells you and exits. Older HIDIVE or ADN entries saved under an episode ID may still need correction.',
		service: ['all'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'addArchive',
		sharedHelp: 'Add the selection from -s to the download archive.',
		describe: 'Add a season with -s or a series with --srz to the download archive.',
		group: 'dl',
		docDescribe: 'Crunchyroll accepts either -s for a season or --srz for a series. HIDIVE accepts -s for a season.',
		service: ['crunchy', 'hidive'],
		type: 'boolean',
		usage: ''
	},
	{
		name: 'skipSubMux',
		describe: 'Keep downloaded subtitles as separate files when muxing video and audio',
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'partsize',
		describe: 'Set the number of media segments to download at once',
		docDescribe: 'Set the number of segments per batch in the built-in downloader or the maximum number of concurrent segment downloads with aria2c.',
		group: 'dl',
		service: ['all'],
		type: 'number',
		usage: '${amount}',
		default: {
			default: 10
		}
	},
	{
		name: 'threads',
		describe: 'Set the aria2c connection limit per media segment (1–16)',
		docDescribe:
			'Set the maximum aria2c connections per segment from 1 to 16 for Crunchyroll and HIDIVE. Short segments can use fewer connections. `--partsize` controls how many segments download at once. Set `aria2c: ""` in the active `bin-path.yml` or `bin-path.user.yml` to use the built-in downloader. [Install aria2c](GET-STARTED.md#download-tools).',
		group: 'dl',
		service: ['crunchy', 'hidive'],
		type: 'number',
		usage: '${amount}',
		default: { default: 4 },
		transformer: (value) => {
			if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !/^\d+$/.test(value)))
				throw new Error('--threads requires an integer from 1 to 16');
			const count = Number(value);
			if (!Number.isInteger(count) || count < 1 || count > 16) throw new Error('--threads requires an integer from 1 to 16');
			return count;
		}
	},
	{
		name: 'username',
		sharedHelp: 'Set the username for authentication',
		describe: 'Set the username for authentication (Crunchyroll CLI: use --device or --token)',
		docDescribe: 'Set the username to use for authentication. For Crunchyroll CLI, use --device or --token.',
		group: 'auth',
		service: ['hidive', 'adn'],
		compatibilityServices: ['crunchy'],
		type: 'string',
		usage: '${username}',
		default: {
			default: undefined
		}
	},
	{
		name: 'password',
		sharedHelp: 'Set the password for authentication',
		describe: 'Set the password for authentication (Crunchyroll CLI: use --device or --token)',
		docDescribe:
			'Set the password to use for authentication. With HIDIVE `--auth`, omit this option to enter the password at a masked prompt. For Crunchyroll CLI, use --device or --token.',
		group: 'auth',
		service: ['hidive', 'adn'],
		compatibilityServices: ['crunchy'],
		type: 'string',
		usage: '${password}',
		default: {
			default: undefined
		}
	},
	{
		name: 'silentAuth',
		describe: 'Crunchyroll CLI sign-in uses --device or --token.',
		docDescribe: 'For Crunchyroll CLI, use --device or --token.',
		group: 'auth',
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'token',
		describe: 'Crunchyroll browser-cookie sign-in; omit value for instructions',
		docDescribe:
			'Start with `--service crunchy`. Use `--service crunchy --token` for input examples. Supply the UUID-shaped etp_rt cookie value (optionally prefixed with etp_rt=), or the path to a file containing the raw token or a Netscape cookies export. The file may have any name or extension. The resulting web session is saved alongside any TV and phone sessions. [Browser cookie steps](AUTHENTICATION.md#browser-cookie).',
		group: 'auth',
		service: ['crunchy'],
		type: 'string',
		usage: '[cookie-or-file]',
		default: {
			default: undefined
		}
	},
	{
		name: 'forceMuxer',
		describe: "Force the program to use said muxer or don't mux if the given muxer is not present",
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'string',
		usage: '${muxer}',
		choices: muxer,
		default: {
			default: undefined
		}
	},
	{
		name: 'fsRetryTime',
		describe: 'Set the time the downloader waits before retrying if an error while writing the file occurs',
		docDescribe: 'Wait this many seconds before retrying a failed media-file write. The built-in and aria2c downloaders retry only when the last saved batch is intact.',
		group: 'dl',
		service: ['all'],
		type: 'number',
		usage: '${time in seconds}',
		default: {
			default: 5
		}
	},
	{
		name: 'override',
		describe: 'Override a template variable',
		docDescribe: true,
		group: 'fileName',
		service: ['all'],
		type: 'array',
		usage: '"${toOverride}=\'${value}\'"',
		default: {
			default: []
		}
	},
	{
		name: 'videoTitle',
		describe: 'Set the video track name of the merged file',
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'string',
		usage: '${title}'
	},
	{
		name: 'home',
		describe: 'Set the AniDL data root for this command. Use ANIDL_HOME for version and home queries.',
		docDescribe:
			'Select the root that contains config/, widevine/, playready/, fonts/, videos/, logs/, instances/ and bin/. The CLI option overrides the ANIDL_HOME environment variable for this command. For `--version`, `-v`, `--show-home` or `--open-home`, set `ANIDL_HOME` instead. Relative paths start from the current directory. Quote paths with spaces. Environment references such as $HOME and %APPDATA% are accepted. See [the AniDL data layout](DEVELOPMENT.md#anidl-data-layout).',
		group: 'util',
		service: ['all'],
		type: 'string',
		usage: '${folder}'
	},
	{
		name: 'skipUpdate',
		describe: "Skip AniDL's startup update check",
		docDescribe: true,
		group: 'util',
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'raw',
		describe: 'Print the raw API response for --new',
		docDescribe: 'Print the V2 browse response for `--new`. The results are in `data`, and `total` is the catalog count for the query.',
		group: 'util',
		service: ['crunchy'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	},
	{
		name: 'rawoutput',
		describe: 'Save the raw response from --new --raw to this file',
		docDescribe: true,
		group: 'util',
		service: ['crunchy'],
		type: 'string',
		usage: '${path}',
		default: {
			default: ''
		}
	},
	{
		name: 'force',
		describe: "Set the default option for the 'alredy exists' prompt",
		docDescribe: 'If a file already exists, the tool will ask you how to proceed. With this, you can answer in advance.',
		group: 'dl',
		service: ['all'],
		type: 'string',
		usage: '${option}',
		choices: ['y', 'Y', 'n', 'N', 'c', 'C']
	},
	{
		name: 'mkvmergeOptions',
		describe: 'Set the options given to mkvmerge',
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'array',
		usage: '${args}',
		default: {
			default: ['--no-date', '--disable-track-statistics-tags', '--engage no_variable_data']
		}
	},
	{
		name: 'ffmpegOptions',
		describe: 'Set the options given to ffmpeg',
		docDescribe: true,
		group: 'mux',
		service: ['all'],
		type: 'array',
		usage: '${args}',
		default: {
			default: []
		}
	},
	{
		name: 'defaultAudio',
		sharedHelp: `Set the default audio language\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		describe: `Set the default audio language for other providers; Crunchyroll marks all included tracks Default=yes\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		docDescribe: `Set the default audio track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		group: 'mux',
		service: ['hidive', 'adn'],
		compatibilityServices: ['crunchy'],
		type: 'string',
		usage: '${args}',
		default: {
			default: 'eng'
		},
		transformer: (val) => {
			const item = languages.find((a) => a.code === val);
			if (!item) {
				throw new Error(`Unable to find language code ${val}!`);
			}
			return item;
		}
	},
	{
		name: 'defaultSub',
		sharedHelp: `Set the default subtitle language\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		describe: `Set the default subtitle language for other providers; Crunchyroll marks all included tracks Default=yes\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		docDescribe: `Set the default subtitle track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.\nPossible Values: ${dubLanguageCodes.join(', ')}`,
		group: 'mux',
		service: ['hidive', 'adn'],
		compatibilityServices: ['crunchy'],
		type: 'string',
		usage: '${args}',
		default: {
			default: 'eng'
		},
		transformer: (val) => {
			const item = languages.find((a) => a.code === val);
			if (!item) {
				throw new Error(`Unable to find language code ${val}!`);
			}
			return item;
		}
	},
	{
		name: 'ccTag',
		describe: 'Set the label appended to closed-caption tracks and filenames; this does not select signs or control caption downloads.',
		docDescribe: true,
		group: 'fileName',
		service: ['crunchy'],
		type: 'string',
		usage: '${tag}',
		default: {
			default: 'cc'
		}
	},
	{
		name: 'proxy',
		describe: 'Uses Proxy on geo-restricted or geo-defining endpoints (e.g. https://127.0.0.1:1080 or http://127.0.0.1:1080)',
		docDescribe: 'Uses Proxy on geo-restricted or geo-defining endpoints (e.g. `https://127.0.0.1:1080` or `http://127.0.0.1:1080`)',
		group: 'util',
		service: ['all'],
		type: 'string',
		usage: '${proxy_url}',
		default: {
			default: ''
		}
	},
	{
		name: 'proxyAll',
		describe: 'Proxies everything, not recommended. Proxy needs to be defined.',
		docDescribe: true,
		group: 'util',
		service: ['all'],
		type: 'boolean',
		usage: '',
		default: {
			default: false
		}
	}
];

export const optionAppliesToService = (option: Pick<(typeof args)[number], 'service'>, service?: string) =>
	option.service.includes('all') || option.service.some((name) => name === service);

const providerGroups = { crunchy: 'crunchyroll', hidive: 'hidive', adn: 'adn' } as const;

export const configGroupName = (service: string) =>
	Object.prototype.hasOwnProperty.call(providerGroups, service) ? providerGroups[service as keyof typeof providerGroups] : undefined;

const groupValue = (block: unknown, key: string) =>
	block && typeof block === 'object' && !Array.isArray(block) && Object.prototype.hasOwnProperty.call(block, key) ? (block as Record<string, unknown>)[key] : undefined;

// Service selection happens before provider defaults, logging and the instance lock.
export function savedCliService(cfg: Record<string, unknown>): string | undefined {
	const value = groupValue(cfg.global, 'service');
	if (value === undefined) return;
	const service = Array.isArray(value) && value.length === 1 ? value[0] : value;
	if (typeof service !== 'string' || !cliServices.includes(service)) throw new Error(`Set global.service to exactly one service (${availableCliServices.join(' or ')}).`);
	return service;
}

const acceptsConfigOption = (option: Pick<TAppArg<boolean | number | string | unknown[]>, 'service' | 'compatibilityServices'>, service: string) =>
	optionAppliesToService(option, service) || option.compatibilityServices?.some((name) => name === service);

export const sharedConfigOption = (option: Pick<TAppArg<boolean | number | string | unknown[]>, 'service' | 'compatibilityServices'>) =>
	Object.keys(providerGroups).every((name) => acceptsConfigOption(option, name));

export const configCanSet = (option: (typeof args)[number]) => (typeof option.default === 'object' && !Array.isArray(option.default)) || option.name === 'cstream';

export const preferredConfigKey = (option: (typeof args)[number]) => {
	const defaults = typeof option.default === 'object' && !Array.isArray(option.default) ? option.default : undefined;
	return defaults?.name ?? (option.name.length === 1 && option.alias && option.alias.length > 1 ? option.alias : option.name);
};

const configuredGroupValue = (group: unknown, option: (typeof args)[number]) => {
	for (const key of [preferredConfigKey(option), option.name, option.alias]) {
		const value = key && groupValue(group, key);
		if (value !== undefined) return value;
	}
};

const configOptionForKey = (key: string) => args.find((option) => configCanSet(option) && [preferredConfigKey(option), option.name, option.alias].includes(key));

export function legacyConfigDestination(key: string): { group: 'crunchyroll' | 'hidive' | 'adn' | 'global'; key: string; providerPrefixed?: boolean } | undefined {
	const prefixed = /^(cr|hd)-(vstream|astream|search-type)$/.exec(key);
	if (prefixed) return { group: prefixed[1] === 'cr' ? 'crunchyroll' : 'hidive', key: prefixed[2], providerPrefixed: true };
	const option = configOptionForKey(key);
	if (!option) return;
	for (const provider of ['crunchy', 'hidive', 'adn'] as const) {
		if (acceptsConfigOption(option, provider)) return { group: providerGroups[provider], key: preferredConfigKey(option) };
	}
}

const applicableGlobalDefault = (option: (typeof args)[number], cfg: Record<string, unknown>, provider?: string) => {
	if (!(provider ? acceptsConfigOption(option, provider) : sharedConfigOption(option))) return undefined;
	const value = normalizeLegacyStream(option.name, configuredGroupValue(cfg.global, option));
	// qall accepts booleans or language lists; validate only the effective scope.
	if (option.name === 'qall') return value;
	// A blank offline preference is invalid, not an omitted setting. Validate it only if effective.
	if (option.name === 'offline-lic' && value === null) return value;
	const choices = provider === 'hidive' ? (option.serviceDocs?.hidive?.choices ?? option.choices) : option.choices;
	// Language lists are normalized by their existing parser after choosing the effective default.
	return value != null && (option.type === 'array' || !choices || choices.some((choice) => choice === value)) ? value : undefined;
};

export const groupedDefaultConflicts = (cfg: Record<string, unknown>) =>
	args
		.filter((option) => option.name !== 'service' && configCanSet(option))
		.flatMap((option) =>
			Object.entries(providerGroups)
				.filter(([provider, group]) => applicableGlobalDefault(option, cfg, provider) !== undefined && configuredGroupValue(cfg[group], option) !== undefined)
				.map(([, group]) => `${group}.${preferredConfigKey(option)}`)
		);

// Keep the source alongside the value for help, even if a saved setting matches the built-in default.
export const resolveOptionDefault = (option: (typeof args)[number], cfg: Record<string, unknown>, service?: string) => {
	const defaults = typeof option.default === 'object' && !Array.isArray(option.default) ? option.default : undefined;
	if (!configCanSet(option)) return { value: option.default, fromConfig: false };
	const provider = service ?? (option.providerConfig ? 'crunchy' : undefined);
	const group = provider && configGroupName(provider);
	if (group && provider && acceptsConfigOption(option, provider)) {
		const nested = configuredGroupValue(cfg[group], option);
		if (nested !== undefined) return { value: normalizeLegacyStream(option.name, nested), fromConfig: true };
	}
	const globalValue = applicableGlobalDefault(option, cfg, provider);
	if (globalValue !== undefined) return { value: globalValue, fromConfig: true };
	const value = option.providerConfig && provider === 'hidive' ? option.serviceDocs?.hidive?.default : defaults?.default;
	return { value, fromConfig: false };
};

const configuredDefault = (option: (typeof args)[number], cfg: Record<string, unknown>, service?: string): unknown => resolveOptionDefault(option, cfg, service).value;

export const normalizeLegacyStream = (name: string, value: unknown): unknown =>
	['cstream', 'vstream', 'astream'].includes(name) && (value === 'chrome' || value === 'firefox') ? 'web' : value;

const getDefault = <T extends boolean | string | number | unknown[]>(name: string, cfg: Record<string, T>, service?: string): T => {
	const option = args.find((item) => item.name === name || item.alias === name);
	if (!option) throw new Error(`Unable to find option ${name}`);
	if (option.default === undefined) throw new Error(`Option ${name} has no default`);
	return configuredDefault(option, cfg, service) as T;
};

const buildDefault = () => {
	const data: Record<string, Record<string, unknown>> = { global: {}, crunchyroll: {}, hidive: {}, adn: {} };
	for (const item of args.filter((option) => option.default && option.name !== 'service')) {
		if (sharedConfigOption(item)) data.global[preferredConfigKey(item)] = configuredDefault(item, {});
		else {
			for (const [provider, group] of Object.entries(providerGroups)) {
				if (optionAppliesToService(item, provider)) data[group][preferredConfigKey(item)] = configuredDefault(item, {}, provider);
			}
		}
	}
	return data;
};

export { getDefault, configuredDefault, buildDefault, args, groups, availableFilenameVars };
