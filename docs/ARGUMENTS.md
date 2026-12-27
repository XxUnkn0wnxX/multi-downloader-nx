# multi-downloader-nx v5.8.8 (Nightly) [Rev10]

[🚀 Getting started](GET-STARTED.md) · [🔑 Sign in to a service](AUTHENTICATION.md) · [Report an issue](https://github.com/XxUnkn0wnxX/multi-downloader-nx/issues)

Choose `crunchy` or `hidive` with `aniDL --service <name> <options>`, or [save a default service](GET-STARTED.md#cli-defaults). ADN is disabled until maintenance can be completed.

For general help, run `aniDL --help`. For service-specific help, use `aniDL --service crunchy --help` or `aniDL --service hidive --help`. [Crunchyroll options](#crunchyroll-only-commands-and-options) · [HIDIVE options](#hidive-commands-and-options) · [ADN options](#adn-commands-and-options)

## Legal Warning

This application is not endorsed by or affiliated with *Crunchyroll*, *HIDIVE* or *AnimationDigitalNetwork*.
This application enables you to download videos for offline viewing which may be forbidden by law in your country.
The usage of this application may also cause a violation of the *Terms of Service* between you and the stream provider.
This tool is not responsible for your actions; please make an informed decision before using this application.

## CLI Options

### Legend

- `${someText}` shows that you should replace this text with your own.
  - For example: `--username ${someText}` → `--username Izuco`.

The **Config defaults** column shows dotted YAML paths, such as `global.q`. Use nested mapping keys in the file. Shared settings other than `global.service` can also be set in a provider group. For example, `crunchyroll.q` overrides `global.q` for Crunchyroll. A CLI flag overrides both. See [CLI defaults and migration](GET-STARTED.md#set-defaults-and-output-paths).

Quality-list rates use decimal `kb/s` (1 kb/s = 1,000 bits/s). `KiB/s` measures 1,024 bytes/s. Manifest bandwidth is an advertised rate and may differ from a file's measured average.

## Global options

These options apply across services. Start the command with the service selector when required, for example `aniDL --service hidive --auth`.

Run one of `--version` (`-v`), `--show-home` or `--open-home` at a time. You can start with `--service <name>` and add `--debug` once before or after the action. No other arguments are accepted, including bare `--service` and `--home`. These commands prepare the data folder without reading or migrating CLI defaults. Set `ANIDL_HOME` to select a different folder.

AniDL reserves `--show-home`, `--open-home`, `--version` and `-v` as separate arguments, even after `--`. To use one as a literal filename, attach it with `=`, for example `--fileName=--open-home`.

#### `-v, --version`

Run `aniDL --version` or `aniDL -v` to print the version, release channel and fork revision (`5.8.8 (Nightly) [Rev10]`). Add `--debug` to print the Node.js version, platform and architecture on stderr. Only the AniDL version line goes to stdout.

#### `--show-home`

Run `aniDL --show-home` to print the absolute path of the active [AniDL data folder](GET-STARTED.md#configuration-folder). CLI only. Add `--debug` to see which setting selected the folder. Diagnostics go to stderr so stdout contains only the path. For example, `aniDL --service crunchy --show-home` prints the same path as `aniDL --show-home`.

#### `--open-home`

Run `aniDL --open-home` to open the active data folder in your file manager. CLI only. Add `--debug` to trace folder selection and the file manager launch on stderr.


### Authentication
#### `--auth`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--auth` | `boolean` | `No` | `—` | `—` |

Use `--service hidive --auth` to sign in with a username or email and password. On HIDIVE, `--auth` prompts in the terminal. Use `--device api` for the same API login in a window. Both replace the API sign-in only. On Crunchyroll, `--auth` shows a reminder. Use `--device android` for phone sign-in, `--device androidtv` for TV activation, `--device web [firefox|chrome]` for browser sign-in, or `--token` to import a cookie. [Service sign-in guide](AUTHENTICATION.md).

### Fonts
#### `--fontName`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--fontName ${fontName}` | `string` | `No` | `—` | `—` |

Set the font to use in subtiles

### Search
#### `--search`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--search ${search}` | `string` | `No` | `-f` | `—` |

Search of an anime by the given string
#### `--page`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--page ${page}` | `number` | `No` | `-p` | `—` |

Select a page of search results. The first page is 1 on Crunchyroll and HIDIVE, or 0 on ADN.

### Downloading
#### `-s`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `-s ${ID}` | `string` | `No` | `—` | `—` |

Select a season ID on Crunchyroll or HIDIVE, or a show ID on ADN. On Crunchyroll, combine -s with --srz to select one season of a series, or use --dubLang or --allDubs to select audio languages.
#### `-e`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `-e ${selection}` | `string` | `No` | `--episode` | `—` |

Set the episode(s) to download from any given show.
For multiple selection: 1-4 OR 1,2,3,4 
For special episodes: S1-4 OR S1,S2,S3,S4 where S is the special letter.
On Crunchyroll and HIDIVE, use whole episode numbers. Spaces around commas and hyphens are optional. With a season or series selector, examples include `-e 1 - 10` and `-e 1, 4, 6-10`. Invalid selectors stop the command. A direct HIDIVE download takes one numeric content ID.
#### `-q`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `-q ${qualityLevel}` | `number` | `No` | `—` | `0` | `global.q` |

Choose a listed quality number or use `-q 0` (default) for automatic selection. Save `q` under `global` or a provider group and override it with `-q` for one run. For shared Crunchyroll DASH streams, automatic selection considers dub timing, then resolution and advertised bitrate. A valid numbered choice keeps its row. If a numbered streaming DASH row disappears before transfer, AniDL can try one eligible replacement at the same height. The list marks the old and new rows `Discarded` and `Re-selected`. Compact lists show up to four Current and four Legacy entries in each of the top three resolution groups. Hidden rows leave gaps. Use `--qall` to show all eligible entries. Tags such as `[V:jpn]` and `[A:eng]` identify video and audio separately. Global DASH picks the highest Current audio independently and shows the selected audio server. HLS shows its selected variant and uses its audio group. HIDIVE streaming uses the qualities advertised in the selected DASH manifest. HIDIVE Android offline downloads use LOW, MEDIUM and HIGH tiers. `-q 0` selects HIGH.
#### `-x`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All services | `-x ${server}` | `number` | `No` | `--server` | [`1`, `2`, `3`, `4`] | `1` | `global.server` |

Select the server to use
#### `--dlsubs`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All services | `--dlsubs ${sub1} ${sub2}` | `array` | `No` | `—` | [`all`, `none`, `un`, `en`, `en-IN`, `es-419`, `es-ES`, `pt-BR`, `pt-PT`, `fr`, `de`, `ar`, `it`, `ru`, `tr`, `hi`, `zh-CN`, `zh-TW`, `zh-HK`, `ko`, `ca-ES`, `pl-PL`, `th-TH`, `ta-IN`, `ms-MY`, `vi-VN`, `id-ID`, `te-IN`, `tl-PH`, `ja`] | `all` | `global.dlsubs` |

Download subtitles by language tag (space-separated)
Crunchy Only: un, en, en-IN, es-419, es-419, es-ES, pt-BR, pt-PT, fr, de, ar, ar, it, ru, tr, hi, zh-CN, zh-TW, zh-HK, ko, ca-ES, pl-PL, th-TH, ta-IN, ms-MY, vi-VN, id-ID, te-IN, tl-PH, ja
#### `--skipMuxOnSubFail`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--skipMuxOnSubFail` | `boolean` | `No` | `—` | `false` | `global.skipMuxOnSubFail` |

Skips muxing when a subtitle download fails.
#### `--dry-run`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--dry-run` | `boolean` | `No` | `--dryRun` | `false` | `—` |

Streaming previews show available qualities and selected stream URLs. With HIDIVE `--offline-lic`, the preview reports eligibility, quality tier and selected languages, then stops before acquisition or media URL lookup. For streaming, Crunchyroll and HIDIVE also print the initialization and first media segment URLs when available, selected subtitle URLs and the configured font for VTT conversion. For each selected download, these two providers print the usual download message followed by [Dry-Run] Download Skipped. Crunchyroll includes selected captions and signs, and reads selected HLS media playlists. No segments, subtitle files, fonts or licenses are fetched. Decryption, muxing and completed-download archive writes are skipped. Download simulations can still authenticate and refresh saved sessions. Sign-in previews apply to Crunchyroll and HIDIVE CLI device commands. This option is CLI or programmatic only and cannot be enabled through cli-defaults.
#### `--novids`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--novids` | `boolean` | `No` | `—` | `—` |

Skip downloading videos
#### `--nosubs`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--nosubs` | `boolean` | `No` | `—` | `—` |

Skip subtitle downloads, including languages selected with --dlsubs
#### `--dubLang`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All services | `--dubLang ${dub1} ${dub2}` | `array` | `No` | `—` | [`und`, `eng`, `spa`, `spa-419`, `spa-ES`, `por`, `fra`, `deu`, `ara-ME`, `ara`, `ita`, `rus`, `tur`, `hin`, `zho`, `chi`, `zh-HK`, `kor`, `cat`, `pol`, `tha`, `tam`, `may`, `vie`, `ind`, `tel`, `tgl`, `jpn`] | `jpn` | `global.dubLang` |

Set the language to download: 
Crunchy Only: und, eng, spa, spa-419, spa-ES, por, fra, deu, ara-ME, ara, ita, rus, tur, hin, zho, chi, zh-HK, kor, cat, pol, tha, tam, may, vie, ind, tel, tgl, jpn
Separate language tags with spaces, commas or a mixture, for example --dubLang eng,jpn hin. Invalid tags are listed and rejected before provider requests. Crunchyroll: both -s and --srz support multiple languages. Direct episode-ID and --extid requests use only the first dub. Every requested dub must be available. Shared DASH selection stops by default if no video matches the timing of every requested dub. --allDubs selects the available dubs. --noaudio skips the audio requirement. Selecting more than two Crunchyroll dubs prints a multi-stream discovery warning. HIDIVE: the selected audio manifest must contain all requested dubs. Use --allDubs for every advertised dub or --noaudio to skip audio selection.
#### `--all`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--all` | `boolean` | `No` | `—` | `false` | `global.all` |

Used to download all episodes from the show
#### `--fontSize`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--fontSize ${fontSize}` | `number` | `No` | `—` | `55` | `global.fontSize` |

Set the ASS subtitle font size. On Crunchyroll and HIDIVE, set `originalFontSize: false` in the CLI defaults to use your chosen size when converting WebVTT. ADN uses the size directly.
#### `--allDubs`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--allDubs` | `boolean` | `No` | `—` | `—` |

Download every dub available for the episode, even if a configured language is missing. For multiple dubs in a shared Crunchyroll DASH stream, automatic selection prefers the video matching the most dubs. If none matches two, AniDL chooses by quality alone. A numbered choice keeps its own timing result. AniDL warns about possible drift and keeps every selected audio track. A missing required track still stops completion. The default list stays compact. Crunchyroll prints one multi-stream discovery warning per command, even for one available dub. Bare `--qall` uses the full-stream warning. HIDIVE orders the available dubs with English first, then Japanese and the other languages alphabetically.
#### `--but`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--but` | `boolean` | `No` | `—` | `—` |

Download everything but the -e selection
#### `--downloadArchive`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--downloadArchive` | `boolean` | `No` | `—` | `—` |

Check saved collections for the selected service and skip episodes already marked complete. If there are no entries for this service, AniDL tells you and exits. Older HIDIVE or ADN entries saved under an episode ID may still need correction.
#### `--partsize`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--partsize ${amount}` | `number` | `No` | `—` | `10` | `global.partsize` |

Set the number of segments per batch in the built-in downloader or the maximum number of concurrent segment downloads with aria2c.
#### `--fsRetryTime`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--fsRetryTime ${time in seconds}` | `number` | `No` | `—` | `5` | `global.fsRetryTime` |

Wait this many seconds before retrying a failed media-file write. The built-in and aria2c downloaders retry only when the last saved batch is intact.
#### `--force`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--force ${option}` | `string` | `No` | `—` | [`y`, `Y`, `n`, `N`, `c`, `C`] | `—` |

If a file already exists, the tool will ask you how to proceed. With this, you can answer in advance.

### Muxing
#### `--mp4`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--mp4` | `boolean` | `No` | `—` | `false` | `global.mp4` |

If selected, the output file will be an mp4 file (not recommended tho)
#### `--skipmux`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--skipmux` | `boolean` | `No` | `—` | `—` |

Skip muxing video, audio and subtitles
#### `--nocleanup`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--nocleanup` | `boolean` | `No` | `—` | `false` | `global.nocleanup` |

Retain mux input tracks, subtitles, chapters and encrypted download inputs where applicable. Decryption and muxing still run. Internal temporary duplicates and completed-download resume markers may still be removed. Failed muxes retain their inputs even without this flag.
#### `--skipSubMux`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--skipSubMux` | `boolean` | `No` | `—` | `false` | `global.skipSubMux` |

Keep downloaded subtitles as separate files when muxing video and audio
#### `--forceMuxer`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All services | `--forceMuxer ${muxer}` | `string` | `No` | `—` | [`ffmpeg`, `mkvmerge`] | `undefined` | `global.forceMuxer` |

Force the program to use said muxer or don't mux if the given muxer is not present
#### `--videoTitle`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--videoTitle ${title}` | `string` | `No` | `—` | `—` |

Set the video track name of the merged file
#### `--mkvmergeOptions`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--mkvmergeOptions ${args}` | `array` | `No` | `—` | `--no-date,--disable-track-statistics-tags,--engage no_variable_data` | `global.mkvmergeOptions` |

Set the options given to mkvmerge
#### `--ffmpegOptions`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--ffmpegOptions ${args}` | `array` | `No` | `—` | `` | `global.ffmpegOptions` |

Set the options given to ffmpeg

### Filename Template
#### `--fileName`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--fileName ${fileName}` | `string` | `No` | `—` | `[${service}] ${showTitle} - S${season}E${episode} - ${title} [WEB-DL ${height}p]` | `global.fileName` |

Set the filename template. Insert variables with ${variable_name} and use path separators to create folders.
Available variables include 'title', 'episode', 'showTitle', 'seriesTitle', 'season', 'width', 'height', 'service'.
If the filename is too long, AniDL first omits ${title} and its separator. If needed, it uses the service, episode ID and available resolution. The template and metadata stay unchanged.
#### `--numbers`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--numbers ${number}` | `number` | `No` | `—` | `2` | `global.numbers` |

Set how long a number in the title should be at least.
Set in config: 3; Episode number: 5; Output: 005
Set in config: 2; Episode number: 1; Output: 01
Set in config: 1; Episode number: 20; Output: 20
#### `--override`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--override "${toOverride}='${value}'"` | `array` | `No` | `—` | `` | `global.override` |

Override a template variable

### Debug
#### `--debug`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--debug` | `boolean` | `No` | `—` | `false` | `global.debug` |

Show local version and platform details, alone or with --help. Add --debug to a service command for detailed output. In console and file logs, saved Crunchyroll and HIDIVE user access and refresh tokens show only their last four characters after `****`. Tokens of four characters or fewer show only `****`. Other request details and URLs can still contain sensitive information.

### Utilities
#### `--service`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--service ${service}` | `string` | `For service commands unless saved` | `—` | [`crunchy`, `hidive`] | `global.service` |

Start with `--service <name>` to override [`global.service`](GET-STARTED.md#cli-defaults) for one command. For service commands, omit `--service` or leave out the name to use the saved choice. For example, `aniDL --service --help` shows the saved service’s options. General `--help`, `--debug`, `--version`, `--update`, `--show-home` and `--open-home` work without a service. ADN is disabled until maintenance can be completed.
#### `--update`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--update` | `boolean` | `No` | `—` | `—` |

Use `--update` on its own or put `--service crunchy` or `--service hidive` first. AniDL checks for a new Nightly release immediately, even if it checked recently or you turned off automatic checks. Do not combine it with another action or download options. Optional modifiers are `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. AniDL prints the [Nightly download link](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork) and exits with status 1 because installation is disabled.
#### `--home`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--home ${folder}` | `string` | `No` | `—` | `—` |

Select the root that contains config/, widevine/, playready/, fonts/, videos/, logs/, instances/ and bin/. The CLI option overrides the ANIDL_HOME environment variable for this command. For `--version`, `-v`, `--show-home` or `--open-home`, set `ANIDL_HOME` instead. Relative paths start from the current directory. Quote paths with spaces. Environment references such as $HOME and %APPDATA% are accepted. See [the AniDL data layout](DEVELOPMENT.md#anidl-data-layout).
#### `--skipUpdate`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--skipUpdate` | `boolean` | `No` | `—` | `false` | `global.skipUpdate` |

Skip AniDL's startup update check
#### `--proxy`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--proxy ${proxy_url}` | `string` | `No` | `—` | `` | `global.proxy` |

Uses Proxy on geo-restricted or geo-defining endpoints (e.g. `https://127.0.0.1:1080` or `http://127.0.0.1:1080`)
#### `--proxyAll`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| All services | `--proxyAll` | `boolean` | `No` | `—` | `false` | `global.proxyAll` |

Proxies everything, not recommended. Proxy needs to be defined.

### Help
#### `--help`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| All services | `--help` | `boolean` | `No` | `-h` | `—` |

Show the help output

<a id="crunchyroll-only-commands-and-options"></a>

## Crunchyroll options

<details>
<summary>Show options for <code>--service crunchy</code> (Crunchyroll)</summary>

Use `--service crunchy` unless `crunchy` is your saved service. For the full help on your computer, run `aniDL --service crunchy --help`.

[🔑 Crunchyroll sign-in walkthroughs](AUTHENTICATION.md#crunchyroll) · [How AniDL chooses video quality](QOL.md#how-anidl-chooses-crunchyroll-video-quality)



### Authentication
#### `--device`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --device [type] [browser]` | `string` | `No` | `—` | `—` |

Use `--device androidtv` for TV activation, `--device android` for phone sign-in, or `--device web` to sign in through the Crunchyroll window with Firefox. Use `--device web firefox` to select Firefox explicitly or `--device web chrome` to select Chrome. Put the browser name immediately after `web`. Each successful web sign-in replaces the same portable web session. The saved browser profile is used for subsequent web playback requests. `--dry-run` previews without opening a window or exchanging tokens. Android TV still requests a real activation code. [Sign-in guide](AUTHENTICATION.md#crunchyroll).
#### `--silentAuth`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --silentAuth` | `boolean` | `No` | `—` | `false` | `crunchyroll.silentAuth` or `global.silentAuth` |

For Crunchyroll CLI, use --device or --token.
#### `--token`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --token [cookie-or-file]` | `string` | `No` | `—` | `undefined` | `crunchyroll.token` or `global.token` |

Start with `--service crunchy`. Use `--service crunchy --token` for input examples. Supply the UUID-shaped etp_rt cookie value (optionally prefixed with etp_rt=), or the path to a file containing the raw token or a Netscape cookies export. The file may have any name or extension. The resulting web session is saved alongside any TV and phone sessions. [Browser cookie steps](AUTHENTICATION.md#browser-cookie).

### Fonts
#### `--dlFonts`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --dlFonts` | `boolean` | `No` | `—` | `—` |

Download the full Crunchyroll subtitle font catalog into the configured fonts directory. AniDL also fetches missing catalog fonts on demand when muxing a Crunchyroll MKV.

### Search
#### `--search-type`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --search-type ${type}` | `string` | `No` | `—` | [`''`, `top_results`, `series`, `movie_listing`, `episode`] | `` | `crunchyroll.search-type` or `global.search-type` |

Search only the selected Crunchyroll category. Set the default in the crunchyroll block of the CLI config.
#### `--locale`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --locale ${locale}` | `string` | `No` | `—` | [`''`, `und`, `en-US`, `en-IN`, `es-LA`, `es-419`, `es-ES`, `pt-BR`, `pt-PT`, `fr-FR`, `de-DE`, `ar-ME`, `ar-SA`, `it-IT`, `ru-RU`, `tr-TR`, `hi-IN`, `zh-CN`, `zh-TW`, `zh-HK`, `ko-KR`, `ca-ES`, `pl-PL`, `th-TH`, `ta-IN`, `ms-MY`, `vi-VN`, `id-ID`, `te-IN`, `tl-PH`, `und`, `fr`, `de`, `pl`] | `en-US` | `crunchyroll.locale` or `global.locale` |

Set the locale for API requests.
#### `--new`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --new` | `boolean` | `No` | `—` | `—` |

List up to 50 recently updated series per request. Consecutive `--page` values start 25 items apart, so their results may overlap. Use `--search-type` to choose another content type.

### Downloading
#### `--absolute`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --absolute` | `boolean` | `No` | `—` | `—` |

Use absolute numbers for the episode. If not set, it will use the default index numbers
#### `--movie-listing`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --movie-listing ${ID}` | `string` | `No` | `--flm` | `—` |

Get video list by Movie Listing ID
#### `--show-raw`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --show-raw ${ID}` | `string` | `No` | `--sraw` | `—` |

Get Raw Show data
#### `--season-raw`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --season-raw ${ID}` | `string` | `No` | `--seraw` | `—` |

Get Raw Season data
#### `--show-list-raw`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --show-list-raw` | `boolean` | `No` | `--slraw` | `—` |

Get Raw Show list data
#### `--series`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --series ${ID}` | `string` | `No` | `--srz` | `—` |

Use the numeric series ID for HIDIVE. On Crunchyroll, use the series ID. This supports multiple --dubLang languages and --allDubs. Add -s to select one Crunchyroll season.
#### `--extid`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --extid ${selection}` | `string` | `No` | `--externalid` | `—` |

Look up or download a title by its legacy Crunchyroll ID.
#### `--qall`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --qall [language tags]` | `boolean or language list` | `No` | `—` | [`und`, `eng`, `spa`, `spa-419`, `spa-ES`, `por`, `fra`, `deu`, `ara-ME`, `ara`, `ita`, `rus`, `tur`, `hin`, `zho`, `chi`, `zh-HK`, `kor`, `cat`, `pol`, `tha`, `tam`, `may`, `vie`, `ind`, `tel`, `tgl`, `jpn`] | `false` | `crunchyroll.qall` or `global.qall` |

With no language list, scan all languages and show every eligible Crunchyroll video quality in streaming mode. Optional Crunchyroll language tags (the same as the Crunchyroll `--dubLang` choices, separated by commas or spaces) limit the video catalogue to the episode’s selected dubs plus those tags. For example, `--dubLang eng,jpn --qall deu` compares English, Japanese and German video while retaining English and Japanese audio. Under `global:` or `crunchyroll:`, set `qall: false` (default), `qall: true` or a list such as `qall: [deu, jpn]`. Only Crunchyroll uses this preference; its provider setting overrides the global value. HIDIVE and ADN ignore it. A comma- or space-separated string of tags also works. A CLI flag replaces the saved scope; `--qall=false` disables it for one run. In the CLI, saved `qall` is applied and validated only for downloads, previews with selected episodes and archive replay, not searching, listing-only commands, `--checklangs` or standalone diagnostics. Previews and downloads use the same selection. Extra video sources never add audio, change subtitle choices or increase the dub count in timing results. Unavailable extra language tags are skipped with a notice. Experimental `--offline-lic` supports explicit language lists within its existing discovery and timing limits, but ignores bare `--qall` or configured `qall: true` with a notice. Offline HLS remains limited to one selected dub without extra video locales. Default pacing samples 700–1100 ms before each discovery request; an explicit discovery timer replaces it. Active discovery work is limited to 180 seconds, with an extra-time message on the existing status row after 90 seconds. Scanning additional languages sends more requests and may trigger rate limits affecting normal viewing. Quality numbers remain stable within the active catalogue; changing its language scope can change them.
#### `--discovery-timmer`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --discovery-timmer ${milliseconds}` | `number` | `No` | `--disctmr` | `automatic` | `crunchyroll.discovery-timmer` or `global.discovery-timmer` |

Set an exact pause in milliseconds between normal eight-request discovery batches, or before each request for multi-dub or --qall discovery. Unset uses automatic 250–400 ms batch gaps with response-time credit and a six-second added-wait budget, or 700–1100 ms per request for multi-dub or --qall. Zero disables normal pacing. Fixed pauses are not capped at six seconds; discovery and request deadlines and 429 recovery still apply.
#### `--dlVideoOnce`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --dlVideoOnce` | `boolean` | `No` | `—` | `false` | `crunchyroll.dlVideoOnce` or `global.dlVideoOnce` |

On ADN, request the best selected video quality once and use the lowest video quality for later dubs. On Crunchyroll this option applies to per-language DASH downloads. Shared DASH already uses one video with either setting. When HLS carries a required dub only inside another video, AniDL announces that extra transfer and uses its audio in the single-video mux. `--keepAllVideos` requests multiple video tracks.
#### `--chapters`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --chapters` | `boolean` | `No` | `—` | `true` | `crunchyroll.chapters` or `global.chapters` |

Will fetch the chapters and add them into the final video.
#### `--originalFontSize`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --originalFontSize` | `boolean` | `No` | `—` | `true` | `crunchyroll.originalFontSize` or `global.originalFontSize` |

If selected, it will prefer to keep the original Font Size defined by the service.
#### `--cstream`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --cstream ${device}` | `string` | `No` | `--cs` | [`androidtv`, `android`, `androidtab`, `web`, `none`] | `crunchyroll.cstream` or `global.cstream` |

(Please use --vstream and --astream instead, this will deprecate soon)
#### `--vstream`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --vstream ${device}` | `string` | `No` | `--vs` | [`androidtv`, `android`, `androidtab`, `web`, `none`] | `androidtv` | `crunchyroll.vstream` or `global.vstream` |

Select the video endpoint. Set `vstream` under `crunchyroll` in the CLI config. Use `web` for the Firefox or Chrome profile saved at sign-in. See [stream endpoint sign-in requirements](GET-STARTED.md#crunchyroll-streams-and-quality).
#### `--astream`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --astream ${device}` | `string` | `No` | `--as` | [`androidtv`, `android`, `androidtab`, `web`, `none`] | `android` | `crunchyroll.astream` or `global.astream` |

Select the audio endpoint independently of the video endpoint. Set `astream` under `crunchyroll` in the CLI config. Use `web` for the Firefox or Chrome profile saved at sign-in. A single Crunchyroll command can use multiple saved sessions from the same account. For example, `--vstream androidtv --astream android` uses the Android TV session for video and the Android phone session for audio. See [stream endpoint sign-in requirements](GET-STARTED.md#crunchyroll-streams-and-quality).
#### `--tsd`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --tsd` | `boolean` | `No` | `—` | `false` | `crunchyroll.tsd` or `global.tsd` |

Before each episode, check account capacity with the selected video session, or the audio session for audio-only work. Clear the validated session list only when full and the command clear allowance is available. Finish all planned deletions and fresh verification before resuming below the API-derived account limit. Explicit standalone --tsd uses the active login to clear listed sessions and requires verified zero. After a qualifying playback refusal, capacity checks, any permitted reset and verification use the login and user agent of the refused request. With --debug, TSD traces requests and reports the capacity decision. Actual TSD intervention uses bounded recovery instead of ordinary retry tiers for that unresolved acquisition group; otherwise ordinary recovery remains available. This does not log out and may not clear a rate limit. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md).
#### `--hslang`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --hslang ${hslang}` | `string` | `No` | `—` | [`none`, `un`, `en`, `en-IN`, `es-419`, `es-ES`, `pt-BR`, `pt-PT`, `fr`, `de`, `ar`, `it`, `ru`, `tr`, `hi`, `zh-CN`, `zh-TW`, `zh-HK`, `ko`, `ca-ES`, `pl-PL`, `th-TH`, `ta-IN`, `ms-MY`, `vi-VN`, `id-ID`, `te-IN`, `tl-PH`, `ja`] | `none` | `crunchyroll.hslang` or `global.hslang` |

Download video with specific hardsubs
#### `--noASSConv`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --noASSConv` | `boolean` | `No` | `—` | `false` | `crunchyroll.noASSConv` or `global.noASSConv` |

Disables VTT conversion to ASS.
#### `--noSubFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --noSubFix` | `boolean` | `No` | `—` | `false` | `crunchyroll.noSubFix` or `global.noSubFix` |

Disables all subtitle fixes and downloads raw subtitles.
#### `--srtAssFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --srtAssFix` | `boolean` | `No` | `—` | `true` | `crunchyroll.srtAssFix` or `global.srtAssFix` |

Fixes the recently changed Crunchyroll subtitles provided by Closed Caption Converter.
#### `--layoutResFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --layoutResFix` | `boolean` | `No` | `—` | `true` | `crunchyroll.layoutResFix` or `global.layoutResFix` |

Applies the LayoutRes Fix to all ASS subtitles.
#### `--scaledBorderAndShadowFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --scaledBorderAndShadowFix` | `boolean` | `No` | `—` | `true` | `crunchyroll.scaledBorderAndShadowFix` or `global.scaledBorderAndShadowFix` |

Applies the ScaledBorderAndShadow Fix to all ASS subtitles.
#### `--scaledBorderAndShadow`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --scaledBorderAndShadow ${yes/no}` | `string` | `No` | `—` | [`yes`, `no`] | `yes` | `crunchyroll.scaledBorderAndShadow` or `global.scaledBorderAndShadow` |

Select if ScaledBorderAndShadow should be set to "yes" or "no".
#### `--originalScriptFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --originalScriptFix` | `boolean` | `No` | `—` | `true` | `crunchyroll.originalScriptFix` or `global.originalScriptFix` |

Removes the URL in the Original Script line of the ASS subtitles, it prevents from bricking the subs in VLC (Fonts not loading when url not returning 200).
#### `--subtitleTimestampFix`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --subtitleTimestampFix` | `boolean` | `No` | `—` | `false` | `crunchyroll.subtitleTimestampFix` or `global.subtitleTimestampFix` |

Fixes subtitle dialogues that go over the video length (deletes dialogues where start is over video length and updates the end timestamp when end is over video length).
#### `--bypasssync`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --bypasssync` | `boolean` | `No` | `—` | `false` | `crunchyroll.bypasssync` or `global.bypasssync` |

Skip timing checks when selecting Crunchyroll streams, including `--qall` comparisons. Audio may drift. This leaves language, availability and protection checks in place. `--noaudio` already skips checks that require audio. Subtitle cues do not affect selection. The mux option `--syncTiming` works independently.
#### `--checklangs`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --checklangs` | `boolean` | `No` | `—` | `false` | `—` |

CLI-only. List advertised audio and subtitle languages for a season (-s), series (--srz) or episode and movie IDs (-e). Separate direct content IDs with commas, or combine a series or season with -e to filter episodes. With `--offline-lic` or configured `offline-lic: true`, use the Android phone sign-in and report offline availability from catalogue metadata. Pass `--offline-lic=false` to request a streaming report. This mode stops before quality selection or offline acquisition.
#### `--offline-lic`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --offline-lic` | `boolean` | `No` | `—` | `false` | `crunchyroll.offline-lic` or `global.offline-lic` |

Use the saved Crunchyroll Android phone sign-in for both tracks on accounts with offline viewing. Overrides `--vstream`, `--astream`, `--cstream` and their configured defaults. Set `offline-lic: true` under `crunchyroll:` or `global:` to enable it by default for CLI downloads and `--checklangs`; the built-in default is false. Saved values must be YAML booleans (`true` or `false`), not blank or quoted strings. Invalid effective values are rejected when the command uses offline mode selection and are ignored for unrelated commands. Use `--offline-lic=false` to disable it for one command. Scans the selected dubs with the compact quality list by default. An explicit or configured `qall` language list adds video sources within the existing discovery and timing limits; bare `--qall` or configured `qall: true` is ignored. Offline HLS remains limited to one selected dub without extra video locales. [Crunchyroll offline downloads](GET-STARTED.md#experimental-android-phone-downloads).
#### `--noaudio`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --noaudio` | `boolean` | `No` | `—` | `—` |

Skip downloading audio
#### `--CC`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --CC ${boolean}` | `boolean` | `No` | `—` | `true` | `crunchyroll.CC` or `global.CC` |

Include tracks identified as closed captions by Crunchyroll. Use --CC false or CC: false to skip captions while keeping selected regular subtitles and signs. Use --CC true to include captions for one command. The default is true; ccTag only controls the caption label.
#### `--waittime`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --waittime ${waittime}` | `number` | `No` | `—` | `0` | `crunchyroll.waittime` or `global.waittime` |

Set the wait between downloads in milliseconds
#### `--addArchive`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --addArchive` | `boolean` | `No` | `—` | `—` |

Crunchyroll accepts either -s for a season or --srz for a series. HIDIVE accepts -s for a season.
#### `--threads`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --threads ${amount}` | `number` | `No` | `—` | `4` | `crunchyroll.threads` or `global.threads` |

Set the maximum aria2c connections per segment from 1 to 16 for Crunchyroll and HIDIVE. Short segments can use fewer connections. `--partsize` controls how many segments download at once. Set `aria2c: ""` in the active `bin-path.yml` or `bin-path.user.yml` to use the built-in downloader. [Install aria2c](GET-STARTED.md#download-tools).

### Muxing
#### `--keepAllVideos`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --keepAllVideos` | `boolean` | `No` | `—` | `false` | `crunchyroll.keepAllVideos` or `global.keepAllVideos` |

Include all downloaded video tracks in the final file. On Crunchyroll this opts out of shared single-video selection. Use `--nocleanup` to retain separate input files after muxing.
#### `--syncTiming`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service crunchy --syncTiming` | `boolean` | `No` | `—` | `false` | `crunchyroll.syncTiming` or `global.syncTiming` |

Experimental duration-based adjustment for combined video and audio inputs. With a locked Crunchyroll video, both FFmpeg and MKVmerge keep it as the reference. Shorter inputs move later, longer inputs move earlier and equal durations stay unchanged. Eligible subtitles and captions follow the audio adjustment. Split DASH tracks and mixed inputs with separate audio keep their timing. This option works independently of `--bypasssync` and cannot guarantee lip sync.

### Filename Template
#### `--ccTag`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --ccTag ${tag}` | `string` | `No` | `—` | `cc` | `crunchyroll.ccTag` or `global.ccTag` |

Set the label appended to closed-caption tracks and filenames; this does not select signs or control caption downloads.

### Debug
#### `--nosess`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --nosess` | `boolean` | `No` | `—` | `false` | `—` |

CLI-only diagnostic option. Ignore saved sign-ins for this invocation, including for `--check-auth` and `--check-status`. An explicit sign-in can validate a temporary login, which is discarded when the command exits. Commands that support anonymous access can still run. Playback that requires a saved sign-in reports the missing session.

### Utilities
#### `--check-auth`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --check-auth` | `boolean` | `No` | `—` | `—` |

Standalone CLI action. Use `--service crunchy --check-auth` for Android TV, Android phone and web sign-ins, or `--service hidive --check-auth` to check API, Web, Android phone and Android TV sign-ins. Both accept `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Each saved login renews with its own credentials and must pass a profile check. When available, the country reflects the current connection for that login. Missing or invalid slots include the sign-in command. A live HTTP 429 stops further online checks. Exit status is 0 when all slots for the selected service pass and 1 otherwise.
#### `--check-status`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service crunchy --check-status` | `boolean` | `No` | `—` | `—` |

Standalone CLI action. Select Crunchyroll or HIDIVE with `--service`; optional modifiers are `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Crunchyroll reports playback capacity and its last observed playback wait. Both services show a live HTTP 429 retry time when available, otherwise the saved observation for the same account and route. HIDIVE checks the most recently signed-in type and reports saved access-token expiry and the result of one catalog series request with a 15-second deadline. An expired HIDIVE access token is renewed once before the catalog check. A matching recorded Retry-After defers the request. Neither service starts playback.
#### `--raw`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --raw` | `boolean` | `No` | `—` | `false` | `crunchyroll.raw` or `global.raw` |

Print the V2 browse response for `--new`. The results are in `data`, and `total` is the catalog count for the query.
#### `--rawoutput`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll | `--service crunchy --rawoutput ${path}` | `string` | `No` | `—` | `` | `crunchyroll.rawoutput` or `global.rawoutput` |

Save the raw response from --new --raw to this file

</details>

<a id="hidive-commands-and-options"></a>

## HIDIVE options

<details>
<summary>Show options for <code>--service hidive</code> (HIDIVE)</summary>

Use `--service hidive` unless `hidive` is your saved service. For the full help on your computer, run `aniDL --service hidive --help`.

[HIDIVE sign-in](AUTHENTICATION.md#hidive-and-adn) · [HIDIVE search and streaming](GET-STARTED.md#hidive-streaming)



### Authentication
#### `--device`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --device [api\|android\|androidtv\|web] [browser]` | `string` | `No` | `—` | `—` |

Use `--service hidive --device api` to open the AniDL window for the same API login as `--auth` in the terminal. Use `--device web` or `--device web firefox` to sign in on the HIDIVE website with the Firefox browser identity. Use `--device web chrome` for Chrome. Both browsers share one Web slot. Use `--device android` for the Android phone login in the AniDL window. Use `--device androidtv` to request a TV PIN and open the HIDIVE approval page. API, Android phone, Android TV and Web each have a saved slot. The password and Web windows close after AniDL verifies and saves the sign-in. `--dry-run` previews the window routes offline. The Android TV preview requests a PIN and skips browser launch and approval. Add `--nosess` for a temporary sign-in or `--skipUpdate` to skip the startup update check. [HIDIVE sign-in guide](AUTHENTICATION.md#hidive-android-phone-sign-in).
#### `--username`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service hidive --username ${username}` | `string` | `No` | `—` | `undefined` | `hidive.username` or `global.username` |

Set the username to use for authentication. For Crunchyroll CLI, use --device or --token.
#### `--password`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service hidive --password ${password}` | `string` | `No` | `—` | `undefined` | `hidive.password` or `global.password` |

Set the password to use for authentication. With HIDIVE `--auth`, omit this option to enter the password at a masked prompt. For Crunchyroll CLI, use --device or --token.

### Search
#### `--search-type`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --search-type ${type}` | `string` | `No` | `—` | [`all`, `series`, `video`, `playlist`, `live_event`] | `all` | `hidive.search-type` or `global.search-type` |

Filter HIDIVE search to series, videos (episodes and movies), playlists or live events. Use all to search the four categories. Set the default in the hidive block of the CLI config.

### Downloading
#### `--series`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --series ${ID}` | `string` | `No` | `--srz` | `—` |

Use the numeric series ID for HIDIVE. On Crunchyroll, use the series ID. This supports multiple --dubLang languages and --allDubs. Add -s to select one Crunchyroll season.
#### `--originalFontSize`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --originalFontSize` | `boolean` | `No` | `—` | `true` | `hidive.originalFontSize` or `global.originalFontSize` |

If selected, it will prefer to keep the original Font Size defined by the service.
#### `--vstream`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --vstream ${type}` | `string` | `No` | `--vs` | [`web`, `api`, `android`, `androidtv`] | `api` | `hidive.vstream` or `global.vstream` |

Use the selected saved HIDIVE sign-in for video. Each type tries V5 first and uses V4 if the playback route or DASH source is unavailable. The default is `api`. For example, `--vstream web --astream api` selects web video and API audio. Mixed selection requires both saved sessions to identify the same account.
#### `--astream`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --astream ${type}` | `string` | `No` | `--as` | [`web`, `api`, `android`, `androidtv`] | `api` | `hidive.astream` or `global.astream` |

Use the selected saved HIDIVE sign-in for audio. Each type tries V5 first and uses V4 if the playback route or DASH source is unavailable. The default is `api`. For example, `--vstream web --astream api` selects web video and API audio. Mixed selection requires both saved sessions to identify the same account.
#### `--noASSConv`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --noASSConv` | `boolean` | `No` | `—` | `false` | `hidive.noASSConv` or `global.noASSConv` |

Disables VTT conversion to ASS.
#### `--checklangs`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --checklangs` | `boolean` | `No` | `—` | `false` | `—` |

CLI-only. List advertised audio and subtitle languages for a season (-s), series (--srz) or episode and movie IDs (-e). Separate direct content IDs with commas, or combine a series or season with -e to filter episodes. With `--offline-lic` or configured `offline-lic: true`, use the Android phone sign-in and report offline availability from catalogue metadata. Pass `--offline-lic=false` to request a streaming report. This mode stops before quality selection or offline acquisition.
#### `--offline-lic`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --offline-lic` | `boolean` | `No` | `—` | `false` | `hidive.offline-lic` or `global.offline-lic` |

Use the saved HIDIVE Android phone sign-in for both tracks, overriding `--vstream`, `--astream` and their configured defaults. Set `offline-lic: true` under `hidive:` or `global:` to enable it by default for CLI downloads and `--checklangs`; the built-in default is false. Saved values must be YAML booleans (`true` or `false`), not blank or quoted strings. Invalid effective values are rejected when the command uses offline mode selection and are ignored for unrelated commands. Use `--offline-lic=false` to disable it for one command. The episode must allow offline viewing. Select LOW with `-q 1`, MEDIUM with `-q 2`, or HIGH with `-q 3` or `-q 0`. The preview checks eligibility, quality tier and languages before acquisition. Explicit dubs keep their requested order. `--allDubs` uses the offline language list. Combining dubs with video requires compatible video across the selected dubs. Use regular streaming for subtitles alone. HIDIVE season and series listings also use the phone session when this preference is enabled. [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads).
#### `--noaudio`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --noaudio` | `boolean` | `No` | `—` | `—` |

Skip downloading audio
#### `--combineLines`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| HIDIVE | `--service hidive --combineLines` | `boolean` | `No` | `—` | `—` |

If selected, will prevent a line from shifting downwards
#### `--addArchive`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --addArchive` | `boolean` | `No` | `—` | `—` |

Crunchyroll accepts either -s for a season or --srz for a series. HIDIVE accepts -s for a season.
#### `--threads`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --threads ${amount}` | `number` | `No` | `—` | `4` | `hidive.threads` or `global.threads` |

Set the maximum aria2c connections per segment from 1 to 16 for Crunchyroll and HIDIVE. Short segments can use fewer connections. `--partsize` controls how many segments download at once. Set `aria2c: ""` in the active `bin-path.yml` or `bin-path.user.yml` to use the built-in downloader. [Install aria2c](GET-STARTED.md#download-tools).

### Muxing
#### `--defaultAudio`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service hidive --defaultAudio ${args}` | `string` | `No` | `—` | `eng` | `hidive.defaultAudio` or `global.defaultAudio` |

Set the default audio track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.
Possible Values: und, eng, spa, spa-419, spa-ES, por, fra, deu, ara-ME, ara, ita, rus, tur, hin, zho, chi, zh-HK, kor, cat, pol, tha, tam, may, vie, ind, tel, tgl, jpn
#### `--defaultSub`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service hidive --defaultSub ${args}` | `string` | `No` | `—` | `eng` | `hidive.defaultSub` or `global.defaultSub` |

Set the default subtitle track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.
Possible Values: und, eng, spa, spa-419, spa-ES, por, fra, deu, ara-ME, ara, ita, rus, tur, hin, zho, chi, zh-HK, kor, cat, pol, tha, tam, may, vie, ind, tel, tgl, jpn

### Debug
#### `--nosess`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --nosess` | `boolean` | `No` | `—` | `false` | `—` |

CLI-only diagnostic option. Ignore saved sign-ins for this invocation, including for `--check-auth` and `--check-status`. An explicit sign-in can validate a temporary login, which is discarded when the command exits. Commands that support anonymous access can still run. Playback that requires a saved sign-in reports the missing session.

### Utilities
#### `--check-auth`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --check-auth` | `boolean` | `No` | `—` | `—` |

Standalone CLI action. Use `--service crunchy --check-auth` for Android TV, Android phone and web sign-ins, or `--service hidive --check-auth` to check API, Web, Android phone and Android TV sign-ins. Both accept `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Each saved login renews with its own credentials and must pass a profile check. When available, the country reflects the current connection for that login. Missing or invalid slots include the sign-in command. A live HTTP 429 stops further online checks. Exit status is 0 when all slots for the selected service pass and 1 otherwise.
#### `--check-status`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Config defaults** |
| --- | --- | --- | --- | --- | --- |
| Crunchyroll, HIDIVE | `--service hidive --check-status` | `boolean` | `No` | `—` | `—` |

Standalone CLI action. Select Crunchyroll or HIDIVE with `--service`; optional modifiers are `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. `ANIDL_HOME` is also supported. Saved download preferences are ignored, but configured proxy settings still apply. Do not combine with another action or download option. Crunchyroll reports playback capacity and its last observed playback wait. Both services show a live HTTP 429 retry time when available, otherwise the saved observation for the same account and route. HIDIVE checks the most recently signed-in type and reports saved access-token expiry and the result of one catalog series request with a 15-second deadline. An expired HIDIVE access token is renewed once before the catalog check. A matching recorded Retry-After defers the request. Neither service starts playback.

</details>

<a id="adn-commands-and-options"></a>

## ADN options

<details>
<summary>Show options for <code>--service adn</code> (ADN)</summary>

ADN is disabled until maintenance can be completed.



### Authentication
#### `--username`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service adn --username ${username}` | `string` | `No` | `—` | `undefined` | `adn.username` or `global.username` |

Set the username to use for authentication. For Crunchyroll CLI, use --device or --token.
#### `--password`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service adn --password ${password}` | `string` | `No` | `—` | `undefined` | `adn.password` or `global.password` |

Set the password to use for authentication. With HIDIVE `--auth`, omit this option to enter the password at a masked prompt. For Crunchyroll CLI, use --device or --token.

### Search
#### `--locale`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Choices** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --locale ${locale}` | `string` | `No` | `—` | [`''`, `und`, `en-US`, `en-IN`, `es-LA`, `es-419`, `es-ES`, `pt-BR`, `pt-PT`, `fr-FR`, `de-DE`, `ar-ME`, `ar-SA`, `it-IT`, `ru-RU`, `tr-TR`, `hi-IN`, `zh-CN`, `zh-TW`, `zh-HK`, `ko-KR`, `ca-ES`, `pl-PL`, `th-TH`, `ta-IN`, `ms-MY`, `vi-VN`, `id-ID`, `te-IN`, `tl-PH`, `und`, `fr`, `de`, `pl`] | `en-US` | `adn.locale` or `global.locale` |

Set the locale for API requests.

### Downloading
#### `--dlVideoOnce`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --dlVideoOnce` | `boolean` | `No` | `—` | `false` | `adn.dlVideoOnce` or `global.dlVideoOnce` |

On ADN, request the best selected video quality once and use the lowest video quality for later dubs. On Crunchyroll this option applies to per-language DASH downloads. Shared DASH already uses one video with either setting. When HLS carries a required dub only inside another video, AniDL announces that extra transfer and uses its audio in the single-video mux. `--keepAllVideos` requests multiple video tracks.
#### `--chapters`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --chapters` | `boolean` | `No` | `—` | `true` | `adn.chapters` or `global.chapters` |

Will fetch the chapters and add them into the final video.
#### `--waittime`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --waittime ${waittime}` | `number` | `No` | `—` | `0` | `adn.waittime` or `global.waittime` |

Set the wait between downloads in milliseconds

### Muxing
#### `--keepAllVideos`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --keepAllVideos` | `boolean` | `No` | `—` | `false` | `adn.keepAllVideos` or `global.keepAllVideos` |

Include all downloaded video tracks in the final file. On Crunchyroll this opts out of shared single-video selection. Use `--nocleanup` to retain separate input files after muxing.
#### `--syncTiming`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| Crunchyroll, ADN | `--service adn --syncTiming` | `boolean` | `No` | `—` | `false` | `adn.syncTiming` or `global.syncTiming` |

Experimental duration-based adjustment for combined video and audio inputs. With a locked Crunchyroll video, both FFmpeg and MKVmerge keep it as the reference. Shorter inputs move later, longer inputs move earlier and equal durations stay unchanged. Eligible subtitles and captions follow the audio adjustment. Split DASH tracks and mixed inputs with separate audio keep their timing. This option works independently of `--bypasssync` and cannot guarantee lip sync.
#### `--defaultAudio`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service adn --defaultAudio ${args}` | `string` | `No` | `—` | `eng` | `adn.defaultAudio` or `global.defaultAudio` |

Set the default audio track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.
Possible Values: und, eng, spa, spa-419, spa-ES, por, fra, deu, ara-ME, ara, ita, rus, tur, hin, zho, chi, zh-HK, kor, cat, pol, tha, tam, may, vie, ind, tel, tgl, jpn
#### `--defaultSub`

| **Service** | **Usage** | **Type** | **Required** | **Alias** | **Default** | **Config defaults** |
| --- | --- | --- | --- | --- | --- | --- |
| HIDIVE, ADN | `--service adn --defaultSub ${args}` | `string` | `No` | `—` | `eng` | `adn.defaultSub` or `global.defaultSub` |

Set the default subtitle track by language code for other providers. Crunchyroll accepts this setting but marks all included tracks Default=yes; audio order follows dubLang, or English then Japanese then other languages by English name with allDubs.
Possible Values: und, eng, spa, spa-419, spa-ES, por, fra, deu, ara-ME, ara, ita, rus, tur, hin, zho, chi, zh-HK, kor, cat, pol, tha, tam, may, vie, ind, tel, tgl, jpn

</details>

[Back to the CLI walkthrough](GET-STARTED.md)
