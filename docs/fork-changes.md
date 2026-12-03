# Fork changes

This page records the differences maintained by this fork and the changes already incorporated upstream. The endpoint experiment applies to `endpoints-update` builds. [Upstream project](https://github.com/anidl/multi-downloader-nx) · [🛠️ Developer guide](DEVELOPMENT.md) · [Changelog](CHANGELOG.md)

## Active changes

### Nightly revision metadata

The root manifest stores the base version in `version`, the release channel in `fork.channel` and the revision number in `fork.revision`. The `fork.repository` and `fork.releaseTag` fields identify the release used for update checks. [package.json](../package.json)

The shared formatter combines those values as `<version> (<channel>) [Rev<number>]` for provider banners, GUI startup/version responses and the generated CLI reference. A service-qualified `--version` prints the base version. Fork update notices compare base versions first and use the revision number when those versions are equal. The build copies this metadata into `lib` and the release archives. [Shared formatter](../modules/module.fork-display.ts)

The fork revision is set manually. CI reads it from the target manifest. The publisher reads the manifest at the immutable target source SHA, validates it before any release mutation, and uses one `Nightly Fork (RevN)` title for draft creation and final publication. Never use the workflow-controller checkout’s metadata for a different target. Preserve the fixed `nightly-fork` tag/URL and asset names. A package metadata change requires fresh Tests and is outside the documentation/controller-only proof-reuse exception.

### Disable manual update requests on the fork

Keep `--update` recognized after a leading service so a manual request receives the fork-specific release location instead of invoking the upstream updater. The CLI exits with a nonzero status and prints this plain-text notice before authentication, provider, archive, or download actions:

```text
Updates disabled on this fork. Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork
```

This applies with `--dry-run` too. Derive the manual notice, CLI help and automatic notice destination from the same `fork.repository` and `fork.releaseTag` metadata. Preserve the existing refusal and nonzero exit.

### Fork update notices

Both source and packaged CLI startup use the [fork notifier](../modules/module.fork-update.ts) before archive or episode processing. Keep the existing `--skipUpdate`, `skipUpdate: true`, dry-run and status guards; the code default for `skipUpdate` remains `false`. One batch invokes the check once. Preserve upstream’s updater implementation in [module.updater.ts](../modules/module.updater.ts), but route on the presence of fork metadata before its packaged-build guard. Invalid fork metadata or a failed check must never fall through to upstream’s updater.

Query the configured published rolling release, require its immutable source commit and eight uploaded CLI archive/checksum pairs, then read `package.json` at that commit. The main-only release workflow publishes after successful builds; neither mutable `main` metadata nor the release title determines the available version. The installed CLI already carries its version and revision; an embedded local commit is unnecessary. A newer base version qualifies even if its revision is lower. At equal semantic version precedence, only a higher revision qualifies; an older base version never wins through a higher revision. Same-version, same-revision rebuilds do not create an update notice.

Print one two-line notice with one tab before `Download updates:` and the configured Nightly link. Fetch only public release/package metadata: never download update payloads, install changes or replace application files. Successful checks use a 24-hour cache in the `fork` entry of `config/updates.json`, bound to installed version/revision and repository/tag; preserve unrelated legacy cache fields. A cached newer result may print once at the next startup without an HTTP request. Use one five-second deadline across both metadata requests and body reads. Lookup and cache-persistence failures are nonfatal, with diagnostics restricted to debug mode; a cache write failure must not suppress a validated notice. Replace the cache atomically and exclude `updates.json.*.tmp` from Git and build copies.

### Ignore local files and generated output

Preserve the categorized `##` sections in [.gitignore](../.gitignore) and its coverage of dependency/build directories, local configuration and credentials, runtime state, downloaded media, Android analysis artifacts, `.tmp/`, and `tmp/`. Local audit records and downloaded APK/DEX files must remain untracked. Keep root `.tmp/` excluded in ESLint too: its flat configuration does not automatically apply `.gitignore`.

Keep the intended exceptions for environment examples, the tracked GUI `.env` defaults, and `.gitkeep` placeholders. Ordinary source files and shared configuration defaults must remain visible to Git.

An upstream replacement must retain these exclusions and intended exceptions; verify representative private/build paths and source/default paths with `git check-ignore --no-index` before removing overlapping rules.

### Apply .gitignore during the build copy

[tsc.ts](../tsc.ts) applies its existing build-specific exclusions first, then the repository root `.gitignore` when collecting files for `lib`.

- Keep both filters. A `.gitignore` exception must not override an existing build exclusion; overlapping rules do not need a separate de-duplication pass.
- Use the `ignore` parser, declared as a development dependency in [package.json](../package.json) and resolved in [pnpm-lock.yaml](../pnpm-lock.yaml). It handles comments, including `##` headers, wildcards, and `!` exceptions.
- Match normalized repository-relative paths and mark directories with a trailing slash so directory-only rules work.
- Exclude the complete root `tools/` tree from the application copy, including tracked maintenance source and its local work. Preserve similarly named application paths outside that directory.
- Ship the guides and screenshots under `docs/`. The packaged `widevine/` folder includes the [CDM setup guide](../widevine/README.md) and any other public Markdown guides directly inside that folder. Hidden files, subfolders and symbolic links in `widevine/` are skipped. CLI release archives exclude `.wvd`, `.cert` and `.pem` files, including mixed-case extensions. The packaged `playready/` folder is empty.
- Stage the [bundled subtitle fonts and license notices](../fonts/README.md) in `lib/fonts/` and ship the same set in the archive's `fonts/` folder. Keep the normal build copy exclusion and use the explicit bundled list to exclude additional local files. The muxer uses the configured fonts directory and attaches the available fonts referenced by the selected subtitles.
- Preserve the explicit GUI bundle copy. Keep required runtime defaults and the root package/workspace configuration available to the generated application.

The current filter reads the root `.gitignore`; it does not load nested ignore files, global Git excludes, or `.git/info/exclude`. Private build exclusions must therefore be covered by the root file or the existing build filter.

Before accepting an upstream replacement, check headers, directory rules, wildcards, negated examples, retained defaults, and the precedence of existing build exclusions. Git ignoring a file does not by itself prevent a builder from copying it.

### Keep transitive esbuild compatible with macOS Big Sur

Upstream already pins the direct root `esbuild` dependency to `0.26.0`. The fork also enforces that version through both workspace overrides:

- [pnpm-workspace.yaml](../pnpm-workspace.yaml)
- [gui/react/pnpm-workspace.yaml](../gui/react/pnpm-workspace.yaml)

```yaml
overrides:
    esbuild: 0.26.0
```

Keep the corresponding [root lockfile](../pnpm-lock.yaml) and [GUI lockfile](../gui/react/pnpm-lock.yaml) consistent. This covers transitive copies used by `tsx` and `@yao-pkg/pkg`, as applicable. The builder copies the root manifest and workspace configuration into `lib` before installing its dependencies; preserve that propagation.

Newer transitive esbuild binaries caused `_SecTrustCopyCertificateChain` loader failures on Big Sur despite the direct pin. See upstream [issue #1303](https://github.com/anidl/multi-downloader-nx/issues/1303). Do not remove the overrides merely because the direct dependency is pinned.

Keep `esbuild` at `0.26.0` throughout this fork, including root, GUI, and generated `lib` dependencies. Do not replace or advance this pin during upstream merges or dependency updates. Check both lockfiles, resolved transitive versions, and native esbuild/tsx execution on Big Sur. The fork's initial checks passed for frozen lockfiles and native esbuild/tsx smoke tests; a full GUI build was not validated at that time.

### Pin patched proxy and shell quoting dependencies

The root and GUI workspace overrides pin transitive `proxy-addr` to `2.0.8` for [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h). The GUI override also pins `shell-quote` to `1.11.0` for [GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv). Express and `launch-editor` already allow these patched versions, so their direct dependency versions remain unchanged. Keep both lockfiles consistent with the overrides. Remove an override only after verifying that the relevant dependency chain resolves to a patched version without it.

### HIDIVE session recovery

HIDIVE sign-in, session renewal, and series, season and episode lookups use the API origin selected by the HIDIVE website, `https://hidive.api.onvesper.com/api`. The previous host is recorded beside the active setting for manual rollback. Search uses Algolia, and playback follows the link returned in the episode metadata. [Provider API settings](../modules/module.api-urls.ts)

HIDIVE keeps one account per sign-in type. API and web can hold different accounts. Signing in replaces that type and makes it active for subsequent commands. Checking or renewing an inactive session preserves the active selection. Flat token files remain readable and migrate on the next successful save.

HIDIVE chooses the renewal route from the saved sign-in type. The AniDL window opened by `--device api` uses the same password sign-in as `--auth` and closes after saving the API session. Closing the window before submitting leaves the saved account intact. Terminal sign-in with `--auth` saves the type `api` and masks typed or pasted passwords with stars at the terminal prompt. Older untagged logins use the same `POST /api/v2/token/refresh` route. A session marked `web` with a saved browser User-Agent uses `GET /api/v1/init/` and retains its refresh token when the response omits it. This applies to `--check-auth`, renewal of expired tokens in `--check-status`, and automatic recovery during episode requests.

`--device web` and `--device web firefox` open the hosted HIDIVE sign-in with the Firefox identity. `--device web chrome` selects Chrome. The isolated window waits for home to settle and any visible viewing-profile picker to clear. AniDL verifies the renewable account and any selected viewing-profile ID through initialization before atomically saving and closing. The saved Web session retains its browser identity and viewing profile during renewal. Cancelling or failing sign-in preserves both saved slots and the active choice. [HIDIVE Web sign-in](AUTHENTICATION.md#hidive-web-sign-in)

HIDIVE accepts `web` or `api` for each of `--vstream` and `--astream`. HIDIVE reads `hd-vstream` and `hd-astream` from config. Each defaults to `api`. Crunchyroll reads `cr-vstream` and `cr-astream` first, with the unprefixed settings as legacy fallbacks. Explicit CLI selectors override the corresponding saved defaults. Both types use the same backend. Matching selections share one playback lookup for the selected episode. Mixed selections verify a matching account identity and use independent episode lookups and manifests. Subtitles follow the audio source in a mixed download. The episode is muxed and archived once after the selected transfers succeed.

A HIDIVE download keeps the User-Agent of the session that acquired its playback link through callback retries, manifest and quality reads, video and audio transfers with the built-in downloader or aria2c, license requests, and subtitles. API sessions use their sign-in transport’s `undici` User-Agent. Web sessions use their saved browser User-Agent. Signed media URLs receive the User-Agent only. The license request uses the episode’s playback ticket. Local decryption uses the result belonging to that download. A replacement login prevents an older renewal from overwriting it.

Renew an expired HIDIVE access token before an authenticated request. An HTTP 401 also triggers renewal and replay. If renewal or replay returns another 401, wait one second and try once more. An explicit app-key rejection stops immediately. Keep account recovery tied to the saved account. The anonymous bootstrap is used during explicit sign-in, and a missing or rejected account session requires a fresh sign-in. [Sign-in settings](DEVELOPMENT.md#bundled-sign-in-settings)

Manual and automatic HIDIVE renewal save any HTTP 429 retry time for the account that sent the request. This includes expired tokens and HTTP 401 recovery during series, season and episode lookup. Signed media requests use the playback URLs supplied for that episode.

The standalone `--service hidive --check-auth` command checks the API and Web slots in order, with a separate result for each. Missing slots report `Not present` and cause exit 1. A live HTTP 429 stops subsequent online slot checks. Each saved sign-in uses its own renewal route and User-Agent and requires a successful account profile read. HIDIVE and Crunchyroll share the account display. HIDIVE reports the account after sign-in and during auth checks, status, signed-in search, listings and playback. A media command reports it once. HIDIVE uses its account email as the username. It reads the current connection country from `callerCountryCode` on `/api/v3/i18n/country-codes` through the checked session's route. A missing country does not invalidate a verified login. It omits unavailable fields. The ordinary account output consists of email and country. Sign-in type and saved web profile are available under `--debug`. If an episode's playback callback returns 401, wait one second, fetch a fresh link for that episode, and retry it once. [HIDIVE sign-in check](AUTHENTICATION.md#check-your-saved-hidive-sign-in) · [HIDIVE implementation](../hidive.ts)

Run `anidl --service hidive --check-status` with optional `--debug` to see the saved access-token expiry, previous HTTP 429 responses for the active sign-in and a live catalog check. AniDL reads series `3926` with a 15-second deadline and renews an expired token once first. A recorded future `Retry-After` on a required route defers the check. Success exits with status 0. A deferred or unsuccessful check exits with status 1. A catalog response verifies access to that series. HIDIVE playback capacity and active sessions are unverified.

HIDIVE guest and password sign-in and Crunchyroll web, phone and TV authentication report HTTP 429 at the request that received it. A valid `Retry-After` supplies the server’s suggested wait. A missing or malformed header produces a possible-rate-limit notice. An earlier wait for the same account and route is labeled as saved. If neither response supplied a usable time, the notice says `Retry-After unknown`. These notices use the original response and make no additional request.

### Accept Crunchyroll cookies exports for `--token`

The CLI opens global help with no arguments or with `--help` alone. Use `--debug` alone or with global `--help` to show the local version and platform. For service commands, put `--service crunchy`, `--service hidive` or `--service adn` first and specify the service only once. Global help lists options common to all three services. Service help adds the options available on the selected service, including options shared with one other service. Unsupported explicit options fail before dispatch. Shared configuration files and previously accepted compatibility options retain their existing handling. Crunchyroll device and cookie sign-in appear in `--service crunchy --help`. Once Crunchyroll is selected, its sign-in notices show which options to replace in the current command. Complete examples use `anidl` for source runs and from outside the executable’s folder. On HIDIVE and ADN, `--auth` still prompts for a username or email and password.

On Crunchyroll, `--auth` redirects the user to device or cookie sign-in. Bare `--device` and `--token` **(Crunchyroll only)** after the service show their own help. Keep these notices ahead of provider startup and session writes. A second service marker or an invalid token setting must fail before an archive or download action. An explicitly selected login method takes precedence over a saved token default. [User sign-in guide](AUTHENTICATION.md#crunchyroll)

`--token` **(Crunchyroll only)** accepts the Crunchyroll `etp_rt` UUID value directly or a path to a file containing that value or a Netscape cookies export. File names and extensions are unrestricted. Only the existing Crunchyroll web-token request is used; authentication reports failure unless both the profile and CMS token requests succeed. Keep the existing cookie-based authentication and refresh behavior. See the [browser cookie input formats](CRUNCHYROLL-AUTH.md#browser-cookie-inputs).

In Crunchyroll, `--device web [firefox|chrome]` signs in through the Crunchyroll window. The optional browser name must immediately follow `web`. Bare `web` defaults to the platform-specific Firefox profile. An existing Safari profile is still readable for account requests and subtitle User-Agent selection. Web playback requires a Firefox or Chrome session. Use the browser session cookie and device ID from the same authorization for one web-token exchange. Cookie imports through `--token` use the Chrome profile. All web sign-ins and imports save to the portable web slot, and refresh preserves its identity. Verify profile and CMS access before saving to the web slot shared with `--token`. Translate saved `chrome` and `firefox` stream settings to `web`, while rejecting those retired names when explicitly passed to stream options. [Browser sign-in](AUTHENTICATION.md#browser-cookie)

### Log in to Crunchyroll with a device code

`--device androidtv` **(Crunchyroll only)** opens the activation page in the browser, prints the same link and the user code, waits for approval, and saves an Android TV session after profile/CMS validation. With `--dry-run`, it requests a device code and reports its initial expiry, then cancels automatically before opening the browser or polling for approval. It does not exchange a token or change the saved session; code validity after cancellation is not checked. New logins use `SHIELD Android TV (Android 12)`. Preserve that UUID, name, `auth_type: device` and User-Agent across refreshes. Failed login must retain the previous session; transient refresh failures must keep saved credentials and stop affected work. See the [TV approval and validation steps](CRUNCHYROLL-AUTH.md#android-tv-approval).

Use `www.crunchyroll.com` for device-code initiation, polling and refresh. On successful refresh, migrate saved beta-issued sessions to the `www` issuer while retaining their device identity. Preserve configured proxy routing. Keep credential-bearing device and token requests private under `--debug`. For device-code errors, show the HTTP status and recognized OAuth messages. On a confirmed app-client rejection, name the affected bundled setting so a maintainer can update it. [App-setting warnings](DEVELOPMENT.md#bundled-sign-in-settings)

`--device android` **(Crunchyroll only)** opens the official sign-in page in a dedicated window and handles the callback automatically. Verify the HTTPS origin, callback, state and browser-issued device ID before one code exchange. Reuse that ID for the `Pixel 7 (Android 16)` entry and subsequent refreshes. Ship the helper with the CLI. The standalone CLI prebuild stages the host’s verified Electron archive. Platform-specific builds stage only the target’s archive on supported desktop platforms. Use the same Big Sur-compatible Electron version on both Mac architectures. Verify the selected archive before extraction and download a verified copy when it is missing or corrupt. On first real phone or web sign-in, extract the verified runtime into `electron-runtime` beside the CLI, or `lib/electron-runtime` for source builds, then reuse it on later sign-ins. `--dry-run` cancels before runtime preparation. Phone sign-in and refresh use the bundled phone client. Preserve the existing GUI flows, other services' auth and browser-cookie `--token` inputs. Device login does not guarantee CBR or an 8,000 kb/s video. [Android phone callback](CRUNCHYROLL-AUTH.md#android-phone-callback)

Store Android TV, Android phone and web sessions in separate blocks in `config/cr_token.yml`. Migrate flat files when saving, preserving the previous login. Write owner-only files atomically and serialize refreshes per session type. A refresh preserves the slot’s account and retries a busy local save with the same token. A fresh `--device` or `--token` sign-in can change the account. The `--vstream` and `--astream` options **(Crunchyroll only)** select the session used for each endpoint through discovery and final playback. Require the same account for mixed requests and keep each playback token bound to its original session and content ID.

The CLI allows one running command per service for the current OS user, including commands launched from different install or output folders. Acquire the service lock before loading logs or provider configuration. A second command for that service exits with an error. Other services can run concurrently and rotate their own `logs/<service>/latest.log`. The next command can reclaim its service lock after the owner exits.

A real `--device` sign-in **(Crunchyroll only)** also excludes token refreshes using the same config. Keep the sign-in lock through save or cancellation, and recover it on the next Crunchyroll operation if its owner process has exited. Local help and dry-run previews do not acquire the sign-in lock.

`--service crunchy --check-auth` refreshes each saved Android TV, Android phone and web session and verifies the profile. Run it by itself. Preview and download check the selected sessions before quality discovery and playback, including subtitles and multi-dub passes. Both paths allow up to three refresh requests per saved session with a one-second wait between temporary failures. Stop on rate limits or confirmed rejection and keep the tighter discovery budget for `--qall`. On cancellation, save a completed refresh when its owner is confirmed and stop before starting playback. See [checking saved Crunchyroll sign-ins](AUTHENTICATION.md#check-your-saved-crunchyroll-sign-ins).

### Crunchyroll API origins and browse

Use `www.crunchyroll.com` for account, subscription benefits, catalog, search, browse and music requests. Use the `cms_web` policy from that origin's `/index/v2` for signed `/cms/v2` requests. Bearer catalog lookups use `/content/v2/cms`. Keep streaming and chapter requests on their designated provider hosts and use the manifest and CDN URLs returned by playback. [Provider URLs](../modules/module.api-urls.ts) · [Crunchyroll implementation](../crunchy.ts)

`Your Country` for Crunchyroll comes from the verified `cms_web` bucket for the current session and connection. Reuse the catalog policy obtained during that invocation. During `--check-auth` or legacy password sign-in, country lookup is optional. Report country for each verified session when available and stop subsequent online auth checks after HTTP 429.

Standalone episode and movie IDs use the bearer `/content/v2/cms/objects/{ids}` lookup. A batch with missing or unusable records falls back to one signed lookup for the entire batch. External IDs still resolve through the signed catalog before fetching their object records. Music videos, season lists, and movie listings each keep their dedicated routes.

`--new` uses V2 discover browse. It retains the 50-item request limit and advances by 25 items per page. Use the requested offset to label the page. `--raw` prints the provider's `data` and `total` fields. Add `--rawoutput FILE` to save that response. The total and result order come from the V2 catalog. [CLI options](ARGUMENTS.md#--new)

### Prefer HTTP/2 for provider requests

AniDL requires HTTP/2 for Crunchyroll account requests, including device sign-in, token exchange and renewal, `--check-auth`, and profile and CMS validation. If the destination cannot negotiate HTTP/2, the request stops before sending credentials. This also applies through a configured HTTP or HTTPS proxy. Electron handles the interactive sign-in page in its own network stack.

HIDIVE account refresh and reinitialization also require HTTPS with HTTP/2. The built-in downloader uses HTTP/1.1 for Crunchyroll and HIDIVE DASH video and audio initialization and media segments, including byte-range requests. Regular playback, manifests and other provider requests retain their HTTP/2 preference. A transfer retry uses the same protocol. [Shared request client](../modules/module.fetch.ts)

### Experimental Crunchyroll offline downloads

Require an explicit CLI `--offline-lic`. Both tracks use the same saved Android phone identity. Confirm the offline viewing benefit and compatible raw video before starting. A real download requires a Widevine CDM at startup. Use the download route for manifest discovery within the selected dubs. Ignore `--qall` and print one notice per command when it was enabled. Preserve the compact quality list, multi-dub pacing, audio order and subtitle selection. Keep the manifest, download token, content ID and owner together through licensing and cleanup. Close the sessions created by that operation. [Android phone download commands](GET-STARTED.md#experimental-android-phone-downloads) · [Crunchyroll implementation](../crunchy.ts)

For each offline license, try the `www.crunchyroll.com` Widevine gateway over HTTP/2 first. An HTTP 502, 503 or 504 response without `Retry-After` or a challenge marker permits one request to the direct download-license proxy with a fresh Widevine challenge and the same content and session binding. Both requests share a 15-second deadline and honor cancellation. [License helper](../modules/cdm.ts) · [License contract tests](../tests/crunchy-offline-license.mjs)

### Optional aria2c media transfers

Crunchyroll and HIDIVE use a compatible `aria2c` from `bin-path.yml` or `PATH` for eligible media tracks. aria2c uses its own HTTP/1.1 client. Keep one backend per track and use the built-in downloader for byte ranges, HLS keys, local files and proxy-all traffic. `--partsize` sets the number of parallel segment downloads. `--threads` sets aria2c’s per-segment connection limit from 1 to 16 and defaults to 4. Stage aria2c batches beside the output. After a partial write, both backends restore the last committed byte count before retrying. A later run resumes the same rendition from that checkpoint. Choose overwrite to restart a track with an incompatible or older checkpoint. [CLI options](ARGUMENTS.md#--threads)

### Crunchyroll subtitle roles and subtitle-only output

Fetch soft subtitles and captions from the URLs supplied by the selected playback or offline download session. Use the saved web profile's User-Agent for those file requests, with Firefox as the default. Subtitle GETs carry no account bearer token or cookie. The profile choice affects only the file request header.

Keep Crunchyroll's caption collection separate from normal subtitles. The `--CC` option **(Crunchyroll only)** defaults to true; accept `--CC true`, `--CC false`, their equals forms, and bare `--CC` as true, with effective CLI/config/archive precedence. False filters provider-identified captions before fetching subtitle URLs while retaining requested regular subtitles and signs. `ccTag` only controls caption labels and filenames. Do not infer caption identity from a custom label or subtitle text.

Compare known normalized provider audio/subtitle locales when classifying signs; a shared short language code alone is insufficient, such as US and India English both using `eng`. Preserve requested-audio subtitle context independently of selected video, and preserve role-aware deduplication. Exact locale matching retains the existing same-locale signs convention; it is not proof of subtitle content where the provider supplies no verified role metadata.

When VTT is converted to ASS, update both the displayed filename and actual filesystem path before writing. `noASSConv` retains VTT as the final output. Successful normal `novids` plus `noaudio` runs clean only recorded chapter intermediates unless `nocleanup`; retain finished subtitles, unrelated files and explicit skipmux/failure behavior. Never run general merger cleanup on subtitle-only output or delete files by extension globs.

### Discover available Crunchyroll legacy qualities

Before quality discovery or playback-session work, validate every selected audio version against the episode version metadata. Selected item languages take precedence over stale configured defaults, including GUI selections. Crunchyroll season `-s`, series `--srz` and GUI selections share multi-audio language filtering. Retain the original explicit `dubLang` list and require every requested language before starting that episode; `--allDubs` selects the dubs actually available for each episode and limits video comparison to that found audio-language pool, independently for every episode in a batch. It does not require missing configured or expected languages. Missing-dub diagnostics list every unavailable requested language by full name in one line, omitting available languages and duplicates. Season `-s` expands the available episode versions without changing episode/special numbering, filters, archive identity or unrelated-season requests. Preserve original explicit CLI input for complete diagnostics when direct episode-ID or `--extid` **(Crunchyroll only)** selections fail, while retaining those modes’ first-dub behavior. Keep HIDIVE selection and downloads unchanged. Normalize `dubLang` space/comma/mixed separators and validate the effective CLI/config/archive tag list before provider requests; list all invalid tags together, retain canonical codes, and preserve valid CLI override precedence. A missing selected version or unusable version identifier must fail before any video download; apply this to every dub and to previews and audio-only requests. Preserve the legacy path when version metadata is absent. With `--noaudio`, allow an available video version and retain subtitle/chapter processing without reporting a missing-audio error.

By default, discover current and usable legacy video for exactly the audio languages selected for the episode. Adding a selected language adds its video sources; English-only selection uses English video sources without automatically adding Japanese. Retain every distinct variant within the active scope. `--qall` **(Crunchyroll only)** expands the catalogue to all available languages. `-q 0` selects the highest compatible candidate in the active catalogue, ranked by resolution and then advertised bandwidth; explicit numbers select entries from that catalogue. Preserve each entry's segments, initialization and DRM metadata, its own playback context, and independent CDN selection. Keep requested audio/subtitle/sign metadata separate; global DASH selection takes the highest current audio independently of the video number. Requested-version DASH uses its audio list, and HLS uses the audio group of the selected variant. Legacy availability depends on the episode, dub, and stream; retain current qualities when optional manifests are absent or unusable.

Mark the selected quality row. A catalogue re-selection marks the previous selection as `<-- Discarded`, when present, and its confirmed replacement as `<-- Re-selected`, retaining their catalogue numbers. An HLS download shows the quality table for its returned master.

The default compact view uses this limited language catalogue and shows its three highest resolution groups, up to four Current and four Legacy entries per group, ranked by advertised bandwidth across legacy families. Keep distinct source entries even when their bandwidths match, using catalogue order as the deterministic tie-break. Keep the selected entry visible even outside those groups or below the four displayed choices; retain unknown-height entries. Display the original numbers from the active catalogue, allowing compact-view gaps without renumbering. `--qall` (also `-qall`) or `qall: true` in `config/cli-defaults.yml` switches to all available languages and shows every eligible entry; the default is `false`. Because this changes the catalogue, quality numbers may differ between modes. Apply both catalogue scopes to global discovery and requested-version DASH/HLS lists. Display filtering does not reduce discovery requests.

Use decimal `kb/s` (1,000 bits/s) for quality-list bitrates, replacing the old `KiB/s` label and binary divisor. `KiB/s` means 1,024 bytes/s; transfer-speed statistics retain their own byte-based units. Keep advertised manifest bandwidth distinct from measured file-average bitrate.

The [manifest helper](../modules/module.crunchy-manifests.ts) checks only the recognized clean-video paths, keeps the original origin and query, and limits optional requests. Missing legacy manifests stay silent normally; `--debug` retains full candidate/request diagnostics. Keep normal fallback notices short, naming the video language and timing drift, unknown timing, or other concise cause; do not print one for each rejected candidate. Keep hardsub selection intact and skip unnecessary probes when video is not needed. The GUI accepts listed Crunchyroll quality numbers without an artificial 99-entry limit.

Compact lists omit the hidden-quality count and its `--qall` footer: default discovery cannot count additional qualities in unqueried languages.

The [catalog and timing defaults](../modules/module.crunchy-video-catalog.ts) keep discovery limits and timing tolerances together with explicit units. Compare declared video timelines within the active language scope, not subtitle cues; `--qall` enables the broader language comparison. Matching declarations do not prove decoded synchronization or identical edits. Keep required audio languages separate from optional video-source languages, so Japanese video cannot substitute for missing English audio. Multi-dub uses the same discovery/pacing logic as `--qall` with its selected-language pool; it retains the compact display unless `--qall` is enabled. Single-dub selection uses normal batch pacing. Global selection is limited to supported raw DASH for streaming. Single-dub offline discovery also ranks HLS beside DASH. Preserve requested-version behavior for hardsubs, keep-all-video mode and unsupported metadata. Reacquire the chosen representation before execution, retain its own lease, and aggregate the independent video/audio passes before muxing or recording completion.

The [discovery scheduler](../modules/module.crunchy-discovery-scheduler.ts) retains normal single-dub batches of eight application requests, random nominal 250–400 ms gaps, response-time credit, and scaling to cap deliberate automatic waiting at six seconds. Multi-dub discovery and `--qall` instead sample a fresh integer 700–1100 ms pause before every non-cleanup discovery request, including the first, without response-time credit or that six-second cap. Keep both sets of maintainer defaults centralized in the [catalog defaults](../modules/module.crunchy-video-catalog.ts). The all-language scan remains slower and sends more requests that can trigger limits affecting normal viewing.

An explicit timer set with `--discovery-timmer`, `-disctmr` or `--disctmr` **(Crunchyroll only)**, or with the `discovery-timmer` or `disctmr` config key, replaces automatic pacing exactly, including zero: per batch for a single dub and per request for multi-dub or `--qall` discovery. Canonical config keys take precedence over aliases, including false or zero. Cleanup of owned sessions bypasses pacing, and overlapping recovery/pacing requirements use the longer wait without double-counting admitted recovery sleep. Other auth, media, license, subtitle, status and standalone flows are not globally throttled.

Single-dub active work remains bounded to 90 seconds; multi-dub and `--qall` get 180 seconds, preserving the same scheduler window through preflight and replay. Separately credited playback-recovery sleeps retain their own bounds. HTTP 429 manifests retain the nominal 1/5/20-second cooldown schedule, smaller batches of 4/2/1, retry gaps and the 45-second rate-wait budget. Playback and manifest recovery share the retry counter and escalation. Each request, including its body, retains its 15-second bound. A deadline or required wait that cannot fit is terminal after owned cleanup, even if some time remains; never escape through a fresh fallback scheduler. These client settings do not establish a provider rate limit or guarantee avoidance of 429 responses.

Playback/download session acquisitions remain single-attempt except for the exact bounded playback-recovery case described below; never replay an uncertain acquisition or cleanup. Release owned sessions promptly, including late-returned tokens. Cancellation, exhausted recovery and uncertain cleanup stop execution. Keep built-in segment concurrency (`partsize`), retries and subtitle fetching independent of playback recovery.

The CLI uses one transient discovery row. After 90 seconds of multi-dub or `--qall` active work, a safe scheduler checkpoint changes the discovery label to `Discovering all qualities is taking extra time`. Keep that state through temporary retry, clearing and slot-wait messages, without replacing an active recovery phase or adding a second timer/row. Plain/debug output receives at most one extra-time notice; suppress animation for debug, GUI and non-interactive terminals. Clear the row before output and restore the cursor on completion or cancellation. Warn once per command for `--qall`, `--allDubs` (regardless of available language count), or more than two explicitly selected dub languages. Use "Full stream discovery" for `--qall` and "Multi-stream discovery" for the other cases; combined options use the full-stream warning only. Preserve conditional TSD notices without duplication.

The `--bypasssync` flag **(Crunchyroll only)** and `bypasssync` config key are the timing overrides for selected-language multi-dub and `--qall` selection; `false` disables the override. They bypass video/audio timing checks and may cause desynchronization. `--noaudio` still makes checks that require audio unnecessary. Keep authorization, stream availability, recovery and cleanup guards intact; the override changes timing eligibility only. Normal `--force` file-exists behavior is separate. Preserve original timing without automatic trimming, stretching or guessed offsets.

The manifest transformation was identified in [Yurasubs' pinned implementation](https://github.com/Yurasubs/multi-downloader-nx/blob/ea46829974f78a8bcb8b5b5e07a3185ab6fb4916/crunchy.ts#L1558) and corroborated by [erolus77's implementation](https://github.com/erolus77/multi-downloader-nx-dots/blob/f35bebe26af0494dc679c5f66821f33b507a7304/crunchy.ts#L1551). Additional playback research included [Croptix](https://github.com/stratumadev/croptix/issues/13) and [pcela's legacy-endpoint fallback](https://github.com/pcela/multi-downloader-nx/blob/ca99d707cd013d06eb426234c79deadb0d0be952/crunchy.ts#L1762); those approaches are not copied into this implementation. Preserve this provenance when adapting upstream changes.

### Explicit Crunchyroll playback-session reset

With episode selection, `--tsd` **(Crunchyroll only)** or `tsd: true` assesses capacity before every episode, including a single episode and previews; without it, do not make proactive session checks. Clear only a validated full session snapshot when the shared command-wide allowance remains unused. Await every planned DELETE and confirmed success, then obtain a fresh complete count before any acquisition. Episode recovery accepts `active < API-derived account limit`, including nonzero counts and account limits other than four. Failed/uncertain deletion or unknown/still-full final verification stops; no early continuation while clearing and no new post-clear polling loop. Standalone explicit CLI `--tsd` still force-clears the listed sessions and requires verified zero, including with `--dry-run` or `--debug`; config alone never triggers it.

Exact fully received HTTP 429/provider 4294 acquisition refusals permit bounded recovery after owned-session cleanup. Keep the refused request’s login and user agent for account-capacity reads, any allowed reset and its verification, including separate audio requests on mixed routes. Preserve TSD-off behavior and ordinary 10/30/60-second retries when enabled TSD has not intervened. An actual clear/verification or full-capacity slot recovery owns only its complete related acquisition group; the same unresolved problem must not fall back to ordinary tiers or escape through another acquisition path. TSD preflight ownership prepares only the next group. Use at most two TSD retries within remaining cumulative/shared/post-reset limits, and require a newly verified recovery event or admissible explicit `Retry-After` for each replay. Free/unknown snapshots alone grant no replay. Complete-group success releases ownership and resets local display numbering, without replenishing any allowance; later independent downstream work keeps its existing policy.

Keep one account-wide clear per command, five-second polling under one 60-second slot deadline, the 120-second playback-sleep allowance, request bounds, and active-work windows of 90 seconds normally or 180 seconds with qall. TSD-owned preflight polling must stop if available capacity cannot be verified. Check impossible server waits after owned cleanup but before TSD clearing/polling, and recheck before replay using the original refusal timestamp. Manifest recovery retains its own wait policy/budget and the shared retry counter. Do not present available capacity as a reservation or a guaranteed rate-limit bypass. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md) for operator behavior and limits.

### Read-only Crunchyroll playback status

`aniDL --service crunchy --check-status` is a CLI-only read action that accepts optional `--debug`. It requires an existing saved login and performs the normal token refresh first; the subsequent capacity snapshot has a 15-second deadline. It does not acquire playback or delete sessions. Report known allowance, active sessions and calculated available slots, preserving partial known values when another lookup fails; incomplete data is unknown, not zero. Return failure after a partial snapshot if a lookup fails. Save status HTTP 429 observations per account for the account, benefits and sessions endpoints. Save token refresh, profile verification and CMS authorization observations for the web, phone, TV or legacy login that sent the request, including automatic renewal during downloads. Status reads those records first, reports a live retry time when available and otherwise displays the saved observation. The playback wait record continues to describe playback acquisition. That local informational record is best effort and does not control recovery. Neither available capacity nor an elapsed historical wait proves playback is currently allowed. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md).

Crunchyroll and HIDIVE mask saved user access and refresh tokens in console and file logs. A token appears as `****` plus its final four characters, or just `****` if it is four characters or shorter. The original URL, query and other request details remain visible around a masked value. Crunchyroll TSD and HIDIVE API debug traces include the method, full URL, HTTP status and elapsed time.

### Stream discovery and download previews

In normal downloads, Crunchyroll, HIDIVE and ADN discover and select streams, request any required licenses, transfer media, and produce the requested output. The optional `--dry-run` flag simulates stream selection and shows available and selected qualities. Crunchyroll and HIDIVE show the selected manifests, initialization and first media segment URLs when available, and requested subtitle URLs. Each selected transfer prints its usual part count or download message followed by `[Dry-Run] Download Skipped`. An HLS stream carrying both video and audio counts as one transfer. Crunchyroll distinguishes captions and signs when the playback metadata identifies them. Both providers show the configured font for selected VTT-to-ASS conversion. Crunchyroll also lists matching catalog font URLs for an MKV and marks downloads it would need for missing font files. Fonts declared inside subtitle files can only be identified after fetching the files.

On Linux or macOS, replace `SEASON_ID` and run the download command. The first command is an optional simulation.

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1
```

To use the experimental Android phone download route, include `--offline-lic` in both commands:

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic
```

#### DASH preference and HLS fallback

AniDL expects DASH on the Chrome, Firefox, Android phone, tablet and Android TV playback routes. The preference applies independently to `--vstream` and `--astream`. With `--cstream`, a shared manifest supplies both tracks. If a route returns supported HLS, AniDL prints a short notice and uses the returned playlist without probing for another format. Dry runs show the selection. Normal downloads pass the chosen video and audio segments to the downloader and continue through subtitle collection and muxing, including when one track uses DASH and the other HLS.

The HLS downloader accepts clear and identity AES-128 media segments. Both dry runs and downloads inspect the master and the selected media playlists. A dry run can resolve initialization and segment URLs from these playlists without fetching those files. When a selected playlist advertises FairPlay, AniDL shows the available selection and the affected playlist URL, then stops. The diagnostic is visible without `--debug`. Other unsupported encryption, including non-FairPlay SAMPLE-AES, session-level keys and encrypted initialization segments, keeps its own validation error. If a shared legacy HLS master omits both codecs and its audio group, AniDL uses the configured FFmpeg or MKVToolNix to verify that the downloaded file contains audio before muxing or recording completion. If the initialization file or its byte range changes mid-track, AniDL stops before writing an incomplete track. In a two-pass download, HLS audio discovered later can use the selected Current DASH video from the same episode version. Other selections require an explicit timing override to continue.

With `--offline-lic`, the Android phone download route can fall back to HLS for one selected dub, including when its catalogue contains both DASH and HLS. An offline catalogue with HLS and multiple selected dubs stops before media transfer. Clear and supported AES-128 HLS skip Widevine license acquisition.

Each Crunchyroll track uses its saved session’s User-Agent for manifest requests, DASH size checks and segment transfer, including initialization data and native HLS key requests. The native downloader and aria2c receive the selected track’s User-Agent. Public media transfers and manifests on external CDNs omit the account bearer. The Android phone and tablet routes share the phone login. Android TV uses its TV login. Both automatic refresh and `--check-auth` preserve the saved User-Agent for each login. Older phone logins without that field use the Android phone default. Refreshing a web session can rotate its tokens while preserving its browser. If another sign-in replaces that browser during a transfer, the old session cannot adopt the replacement during refresh. Older untyped sessions retain their existing media defaults.

For an encrypted DASH track, the license request uses the owning session’s User-Agent and bearer, the selected content ID, and the matching playback or offline download token. With `--offline-lic`, both tracks use the Android phone session. After its segments finish downloading, Shaka Packager or Bento4’s `mp4decrypt` decrypts the local file before it is passed to the muxer. Identity AES-128 HLS uses the segment downloader’s built-in decryption.

For HLS, `-q 0` picks the highest resolution and then the highest advertised bitrate on the selected server. A positive `-q` selects the displayed number, including when equal-resolution variants arrive out of bitrate order. For Crunchyroll, DASH audio lists the advertised bitrates. HLS lists renditions from the selected variant’s audio group, identifies audio carried in the variant when the codecs declare it, or reports when the playlist gives no audio information.

`--dry-run` is a CLI or programmatic action and is not enabled by configuration. The simulation stops before license requests, media/subtitle/font downloads, chapter output, decryption, muxing and completed-download archive writes. Keep outer provider completion guards and cleanup of the preview's own playback sessions. The explicit `--tsd` **(Crunchyroll only)** and configured `tsd: true` capacity-based reset can still affect account sessions during an episode preview; standalone CLI `--tsd` retains its explicit force-clear behavior. The standalone font command lists planned URLs in preview mode.

Dry runs skip automatic update checks and reject archive-add actions. An explicit `--update` request prints the fork notice above and exits. Existing authentication/refresh, metadata requests and HEAD checks, logging and GUI queue progression can still occur; `--debug` remains available. Normal download behavior and prerequisites must be preserved.

### Crunchyroll subtitle font downloads

Before muxing a Crunchyroll MKV, fetch missing catalog files referenced by the selected ASS subtitles and cache them in the configured fonts folder. One 15-second timeout covers automatic requests for that mux. Report unavailable fonts by name and continue with the available attachments. The standalone `--dlFonts` **(Crunchyroll only)** checks the full catalog. HIDIVE and ADN use local fonts. Previews, MP4 output, a missing muxer, and disabled muxing or subtitle muxing skip automatic requests.

### Crunchyroll mux flags and track order

Apply the Crunchyroll policy in the shared merger only when explicitly supplied by Crunchyroll. Set Default=yes on every included video, audio and subtitle track. Force only Signs; closed captions take precedence over an overlapping signs marker and must never be forced. Explicitly clear inherited Forced flags on other tracks. Support both MKVToolNix MKV and FFmpeg MKV/MP4 output. Keep `defaultAudio` and `defaultSub` accepted but superseded by this policy for Crunchyroll; preserve their existing behavior for other providers.

Use the actual selected episode languages, including GUI selections, for explicit `dubLang` audio order. For `allDubs`, order available English, Japanese, then the other languages alphabetically by `LanguageItem.name` (English names), with normalized locale and original position as stable ties. Preserve distinct regional locales even when they share an ISO code. Retain existing source filenames and timing identity separately from mux ordering identity.

Build the final output map after existing timing analysis, independently of acquisition/input order: retained video(s), all ordered audio, then subtitle language groups in audio order, each Signs → full → CC. Put additional subtitle-only languages afterward in deterministic language/locale order. Preserve selected video, calculated delays, `keepAllVideos`, `skipSubMux` sidecars and chapter/font handling. Carry split-versus-combined input layout so a DASH video-only download does not require a nonexistent audio stream. Combined HLS inputs use the same final mux policy; their download/decryption/resume and timing stages remain unchanged.

### Download archive

Archive replay checks only the selected service and exits with a short notice if it has no entries. Completed episodes are stored under the Crunchyroll season or series, the HIDIVE season, or the ADN show. All services share `config/archive.json` and take turns updating it. Each writer stages its own lock candidate beside the common lock, so one finishing command can safely clean up while another service starts. Replaying the collection skips its recorded episodes. Older HIDIVE or ADN entries can contain an episode ID in place of a collection ID. AniDL leaves those entries available for manual review. [CLI reference](ARGUMENTS.md#--downloadarchive)

### Preserve inputs when muxing fails

The shared merger reports whether its command succeeded and produced a new or updated nonempty output; MKVToolNix exit 1 remains success with warnings when that output exists. Crunchyroll, HIDIVE and ADN must propagate hard failure before cleaning mux inputs or recording completed downloads. A missing muxer, interrupted execution, fatal exit, missing/empty output or unchanged stale output must retain those inputs. Keep intentional `skipmux`, no-video/subtitle-only and `skipMuxOnSubFail` outcomes separate from hard failures, and retain unmuxed `skipSubMux` subtitle sidecars.

Preserve `nocleanup` for successful operations too, including existing retention of encrypted download inputs. This does not change download/decryption sequencing, HLS processing, partial-download resume state, overwrite handling or removal of internal temporary duplicates. Do not describe failure retention as a new automatic recovery system.

### Use undetermined language for video tracks

Both MKVToolNix and FFmpeg set video-track language metadata to `und`. Preserve descriptive video titles, including source-language names and `[Simulcast]` / `[Uncut]` labels. Audio and subtitle tracks retain their own language tags.

### Fork CI and Nightly builds

The fork uses two workflows. Tests checks the CLI on Node 22 and 24, validates the generated CLI reference and skips pushes or pull requests limited to Markdown, `docs/` or `tools/`. A manual Tests run can package one CLI target from `develop` or `main` as a downloadable artifact after all checks pass. Such runs are excluded from Nightly release verification. The upstream Docker and automatic documentation publishing workflows were removed. [Tests workflow](../.github/workflows/test.yml)

Nightly Fork publishes eight CLI archives with SHA-256 files at the fixed `nightly-fork` tag. Publication requires a current `main` target and passing Tests for its source inputs. Release notes distinguish the built commit from the tested commit when an eligible manual run reuses a passing ancestor. The macOS CLI packages use Node 22 for Big Sur. [Nightly Fork workflow](../.github/workflows/release-matrix.yml) · [Release and verification steps](DEVELOPMENT.md#publish-a-nightly-release)

### CLI documentation

The [documentation generator](../modules/build-docs.ts) writes only the [CLI reference](ARGUMENTS.md). It lists options shared by all three services first. Each service has an expandable section for its other options. An option shared by two services appears in both sections, and each example starts with the matching service. The hand-written guides use relative links and package their CLI screenshots under `docs/imgs/cli/` for offline viewing. [Updating the docs](DEVELOPMENT.md#update-the-cli-docs)

## Already incorporated upstream

The Android TV client and User-Agent update from fork commit 78ea053 matched upstream at the time of the merge. Later fork changes assigned separate clients to TV, phone and web sign-in. When integrating a provider update, verify the client for each affected sign-in method and retain its maintainer warning. [Upstream TV update](https://github.com/anidl/multi-downloader-nx/commit/8599faab539a878bcfb57a6fc07eac27dab1f873)

[Back to the developer guide](DEVELOPMENT.md#branches-and-upstream-changes)
