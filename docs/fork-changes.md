# Fork changes

This page records the differences maintained by this fork and the changes already incorporated upstream. The endpoint changes are part of Rev10. [Upstream project](https://github.com/anidl/multi-downloader-nx) · [🛠️ Developer guide](DEVELOPMENT.md) · [Changelog](CHANGELOG.md)

## Active changes

### Nightly revision metadata

The root manifest stores the base version in `version`, the release channel in `fork.channel` and the revision number in `fork.revision`. The `fork.repository` and `fork.releaseTag` fields identify the release used for update checks. [package.json](../package.json)

The shared formatter combines those values as `<version> (<channel>) [Rev<number>]` for provider banners, GUI startup/version responses and the generated CLI reference. The CLI uses the same format for `--version` and `-v`, with or without a service. Standalone version queries prepare the data root and skip loading CLI defaults. Keep setup notices on stderr. With `--debug`, also print the Node.js version, platform and architecture there. Fork update notices compare base versions first and use the revision number when those versions are equal. The build copies this metadata into `lib` and the release archives. [Shared formatter](../modules/module.fork-display.ts)

The fork revision is set manually. CI reads it from the target manifest. The publisher reads the manifest at the immutable target source SHA, validates it before any release mutation, and uses one `Nightly Fork (RevN)` title for draft creation and final publication. Never use the workflow-controller checkout’s metadata for a different target. Preserve the fixed `nightly-fork` tag/URL and asset names. A package metadata change requires fresh Tests and is outside the documentation/controller-only proof-reuse exception.

### AniDL data roots and starter files

Packaged CLI and GUI builds default to `~/.AniDL/` on macOS and Linux or `%APPDATA%\AniDL\` on Windows. Developer runs use `.AniDL/` beside their source or compiled entry point. The build preserves that directory. Check `ANIDL_HOME` before legacy `contentDirectory`. The CLI’s `--home` takes precedence on commands that accept it. The CLI-only actions `--show-home` and `--open-home` print the resolved path or open it in the file manager. Neither can be saved in YAML. With `--debug`, report the path source, resolved folder and any file manager launch on stderr. On startup, AniDL recreates missing directories and fills missing starter settings and bundled fonts while preserving existing files and links. Developer runs read loose templates. Packaged runs read the adjacent `anidl-data.zip` and can continue with an existing profile if the ZIP is unavailable or damaged. GUI assets and Electron sign-in files resolve from the installation. [AniDL data layout](DEVELOPMENT.md#anidl-data-layout)

When a binary path is not configured, search `PATH`, the active data root's `bin/`, then beside the executable. Recognize both `shaka-packager` and `packager` (with `.exe` on Windows), preferring the existing `shaka-packager` name within each location. Explicit paths and empty-string disable settings retain their precedence. [Download tools](GET-STARTED.md#download-tools)

### Standalone CLI queries

Run one of `--version` (`-v`), `--show-home` or `--open-home` at a time. Allow one optional `--service <name>` prefix and one optional `--debug` before or after the action. Valid queries prepare the folder without loading defaults, taking a service lock or starting a provider. Use `ANIDL_HOME` to choose the folder.

Reject all other combinations, including bare `--service` and explicit `--home`, before preparing the folder. Reserve each query flag when it appears as a separate argument, even after an option that expects a value or after `--`. Keep attached values such as `--fileName=--open-home` literal.

Use the shared rules in `module.cli-options.ts` to distinguish grouped flags from values. Reject `-hv` as a group of options because it includes `-v`. In `--fileName -hv`, treat `-hv` as the filename.

### CLI help and service selection

With no arguments or with `--help` alone, show global help. Use `--debug` alone or with global `--help` to show the local version and platform. Keep `--update` available without a service.

For service commands, a leading `--service crunchy` or `--service hidive` overrides the saved choice. With no selector or a bare leading `--service`, read one name or a one-item list from `global.service` in the active defaults file. Resolve it before locking and logging. Keep general commands independent of the saved service and reject invalid, misplaced or repeated selectors.

Global help lists options common to all three services. Service help adds the options available on the selected service, including options shared with one other service. Reject unsupported explicit options before dispatch. Preserve the existing handling of shared configuration files and compatibility options.

### CLI defaults and account checks

CLI defaults use `global:`, `crunchyroll:`, `hidive:` and `adn:`. An explicit CLI flag wins over a provider setting, which wins over an applicable global value. Warn about keys set at both levels. Only `global.service` selects a service. Provider groups cannot override it.

General and service help, service commands and `--update` check both defaults files separately. Back up each valid, nonempty flat file byte for byte before migrating it. Shared legacy settings go to Crunchyroll by default. If a file already contains a recognized group, read settings only from its groups. Version and home queries skip migration. [Configuration and migration](GET-STARTED.md#set-defaults-and-output-paths)

`--check-auth` and `--check-status` each require a selected service. Both ignore saved download preferences and retain configured proxy defaults. Allow `--debug`, `--nosess`, `--skipUpdate`, `--home`, `--proxy` and `--proxyAll`. Apply the usual `ANIDL_HOME` rules. Reject other actions and download flags.

Crunchyroll and HIDIVE accept the diagnostic `--nosess` option on the command line only. The invocation skips saved sign-in files and account-file locks. Anonymous access and explicit temporary sign-ins keep credentials in memory and preserve the saved stores. The CLI service-instance lock still applies.

### ADN CLI maintenance

ADN is disabled until maintenance can be completed. Stop ADN service actions at [CLI startup](../index.ts) before opening the data root or taking a service lock. A local home or version query with an ADN prefix never invokes ADN. Keep saved settings, archive entries and the provider available to internal regression fixtures.

### Manual fork update checks

Run `anidl --update` with no service or select `crunchy` or `hidive` first. Allow the [diagnostic modifiers](ARGUMENTS.md#--update) and reject other actions, download options and positional arguments before making a request. A manual check calls the existing fork notifier with `force=true`, bypassing the 24-hour cache and the automatic check preference. It runs before provider, authentication, archive or download work.

After the check, print the following notice even if the lookup failed. Keep exit status 1 because the fork disables installation.

<details>
<summary>Show the manual update notice</summary>

```text
Updates disabled on this fork. Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork
```

</details>

Derive the manual notice, CLI help and automatic notice destination from the same `fork.repository` and `fork.releaseTag` metadata. Never enter the upstream installer.

### Fork update notices

Both source and packaged CLI startup use the [fork notifier](../modules/module.fork-update.ts) before archive or episode processing. Keep the existing `--skipUpdate`, `skipUpdate: true`, dry-run and status guards; the code default for `skipUpdate` remains `false`. One batch invokes the check once. Preserve upstream’s updater implementation in [module.updater.ts](../modules/module.updater.ts), but route on the presence of fork metadata before its packaged-build guard. Invalid fork metadata or a failed check must never fall through to upstream’s updater.

Query the configured published rolling release, require its immutable source commit and eight uploaded CLI archive/checksum pairs, then read `package.json` at that commit. The main-only release workflow publishes after successful builds; neither mutable `main` metadata nor the release title determines the available version. The installed CLI already carries its version and revision; an embedded local commit is unnecessary. A newer base version qualifies even if its revision is lower. At equal semantic version precedence, only a higher revision qualifies; an older base version never wins through a higher revision. Same-version, same-revision rebuilds do not create an update notice.

Print one two-line notice with one tab before `Download updates:` and the configured Nightly link. Fetch only public release and package metadata. Never download update payloads, install changes or replace application files. Use one five-second deadline across both metadata requests and body reads.

The `fork` entry in the configuration folder’s `updates.json` caches a successful check for 24 hours, keyed by installed version, revision, repository and release tag. A cached newer result may print once at the next startup without an HTTP request. Save only the package names (`name` and `short_name` when present), `version` and the fork’s channel, revision, repository and release tag under `fork.latest`. Older entries containing the full package manifest remain readable. The next successful refresh replaces them and preserves unrelated top-level fields such as `lastCheck` and `nextCheck`.

Lookup and cache-persistence failures are nonfatal. Restrict diagnostics to debug mode and show a validated notice even if the cache write fails. Replace the cache atomically and exclude `updates.json.*.tmp` from Git and build copies.

### Ignore local files and generated output

Preserve the categorized `##` sections in [.gitignore](../.gitignore) and its coverage of dependency/build directories, local configuration and credentials, runtime state, downloaded media, Android analysis artifacts, `.tmp/`, and `tmp/`. Local audit records and downloaded APK/DEX files must remain untracked. Keep root `.tmp/` excluded in ESLint too: its flat configuration does not automatically apply `.gitignore`.

Keep the intended exceptions for environment examples, the tracked GUI `.env` defaults, and `.gitkeep` placeholders. Ordinary source files and shared configuration defaults must remain visible to Git.

An upstream replacement must retain these exclusions and intended exceptions; verify representative private/build paths and source/default paths with `git check-ignore --no-index` before removing overlapping rules.

### Source builds and rebuilds

The three developer launchers fast-forward only a clean branch from its configured upstream. They offer setup for missing tools, install locked dependencies and build a native package by default. Use `--local` for compilation alone. Keep developer setup files out of the application. [Build and recovery steps](DEVELOPMENT.md#build-or-rebuild-the-cli)

The shared prebuild runs `pnpm exec tsc` to avoid Windows `npx` quoting failures. Before cleaning generated files for packaging, find a runnable `7z.exe` on PATH or in standard Windows folders, or `7z` or `7zz` on Unix. For a missing tool, invoke only the platform installer with interactive confirmation and recheck the result. Both archives use the same executable. Keep plain compilation independent of 7-Zip. [Tool detection](../modules/module.build-7zip.ts) · [Packaging](../modules/build.ts)

Ignore desktop metadata from Finder, Explorer and Linux file managers regardless of capitalisation when checking for local changes, copying files and writing both archives. Keep normal files such as `Thumbs.db.txt`. If a directory fills up again during cleanup, rescan that generated output once. Keep `lib/.AniDL/` outside cleanup and surface persistent errors. [Build file handling](../modules/module.build-files.ts)

### Apply .gitignore during the build copy

[tsc.ts](../tsc.ts) applies its existing build-specific exclusions first, then the repository root `.gitignore` when collecting files for `lib`.

- Keep both filters. A `.gitignore` exception must not override an existing build exclusion; overlapping rules do not need a separate de-duplication pass.
- Use the `ignore` parser, declared as a development dependency in [package.json](../package.json) and resolved in [pnpm-lock.yaml](../pnpm-lock.yaml). It handles comments, including `##` headers, wildcards, and `!` exceptions.
- Match normalized repository-relative paths and mark directories with a trailing slash so directory-only rules work.
- Exclude the complete root `tools/` tree from the application copy, including tracked maintenance source and its local work. Preserve similarly named application paths outside that directory.
- Ship the guides and screenshots under `docs/`. The packaged `widevine/` folder includes the [CDM setup guide](../widevine/README.md) and any other public Markdown guides directly inside that folder. Hidden files, subfolders and symbolic links in `widevine/` are skipped. CLI release archives exclude `.wvd`, `.cert` and `.pem` files, including mixed-case extensions. The starter ZIP provides an empty `playready/` directory in the data root.
- Stage the [bundled subtitle fonts and license notices](../fonts/README.md) in `lib/config-defaults/fonts/` and ship the same assets inside `anidl-data.zip`. Keep the public font guide beside the executable. Use the explicit bundled list to exclude additional local files. The muxer uses the active data root’s `fonts/` or the configured override.
- Stage all three terminal launchers beside the executable in CLI and GUI packages and beside `lib/index.js` in developer builds. The macOS `.command` invokes the shared Unix `.sh`. [Open AniDL](GET-STARTED.md#open-anidl)
- Preserve the explicit GUI bundle copy. Keep required runtime defaults and the root package/workspace configuration available to the generated application.

The current filter reads the root `.gitignore`; it does not load nested ignore files, global Git excludes, or `.git/info/exclude`. Private build exclusions must therefore be covered by the root file or the existing build filter.

Before accepting an upstream replacement, check headers, directory rules, wildcards, negated examples, retained defaults, and the precedence of existing build exclusions. Git ignoring a file does not by itself prevent a builder from copying it.

### Keep transitive esbuild compatible with macOS Big Sur

Upstream already pins the direct root `esbuild` dependency to `0.26.0`. The fork also enforces that version through both workspace overrides:

- [pnpm-workspace.yaml](../pnpm-workspace.yaml)
- [gui/react/pnpm-workspace.yaml](../gui/react/pnpm-workspace.yaml)

<details>
<summary>Show the workspace override</summary>

```yaml
overrides:
    esbuild: 0.26.0
```

</details>

Keep the corresponding [root lockfile](../pnpm-lock.yaml) and [GUI lockfile](../gui/react/pnpm-lock.yaml) consistent. This covers transitive copies used by `tsx` and `@yao-pkg/pkg`, as applicable. The builder copies the root manifest and workspace configuration into `lib` before installing its dependencies; preserve that propagation.

Newer transitive esbuild binaries caused `_SecTrustCopyCertificateChain` loader failures on Big Sur despite the direct pin. See upstream [issue #1303](https://github.com/anidl/multi-downloader-nx/issues/1303). Do not remove the overrides merely because the direct dependency is pinned.

Keep `esbuild` at `0.26.0` throughout this fork, including root, GUI, and generated `lib` dependencies. Do not replace or advance this pin during upstream merges or dependency updates. Check both lockfiles, resolved transitive versions, and native esbuild/tsx execution on Big Sur. The fork's initial checks passed for frozen lockfiles and native esbuild/tsx smoke tests; a full GUI build was not validated at that time.

### Pin patched proxy and shell quoting dependencies

The root and GUI workspace overrides pin transitive `proxy-addr` to `2.0.8` for [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h). The GUI override also pins `shell-quote` to `1.11.0` for [GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv). Express and `launch-editor` already allow these patched versions, so their direct dependency versions remain unchanged. Keep both lockfiles consistent with the overrides. Remove an override only after verifying that the relevant dependency chain resolves to a patched version without it.

### HIDIVE session recovery

The API, Web and Android phone clients use `https://hidive.api.onvesper.com/api`. The Android TV client uses `https://tv.api.onvesper.com/api` for PIN issuance, redemption and subsequent account and streaming playback requests. The previous host is recorded beside the active setting for manual rollback. Search uses Algolia. V5 returns playback sources directly. The V4 fallback follows the callback from the episode metadata. [Provider API settings](../modules/module.api-urls.ts)

HIDIVE CLI search keeps the Algolia results and numeric page selection. It uses one temporary guest credential to read the matching series’ catalogue pages and prints `[S.<season-id>]` for each verified season. The numeric ID works with `-s`. If the complete catalogue lists fewer seasons than the search result advertises, the CLI reports both counts. An interrupted or invalid lookup leaves the search hit visible and reports `Season list incomplete.` when some IDs were verified or `Season IDs unavailable.` when none were verified. `--srz` and the GUI continue to use series IDs. Search requests stop at series catalogue metadata.

Use `--checklangs` for language inspection in the Crunchyroll or HIDIVE CLI. It accepts the existing catalogue selectors and direct episode or movie batches. Crunchyroll uses catalogue responses. Streaming HIDIVE takes subtitle languages from its chosen playback response and inspects one DASH manifest for audio, using the selected audio sign-in. With `--offline-lic`, both providers read catalogue information under the saved Android phone sign-in. This mode stops before quality scans or offline acquisition.

HIDIVE keeps one account per sign-in type. API, Web, Android phone and Android TV can hold different accounts. Signing in replaces that type and makes it active for subsequent commands. Checking or renewing an inactive session preserves the active selection. Flat token files remain readable and migrate on the next successful save.

HIDIVE chooses the renewal route from the saved sign-in type. The AniDL window opened by `--device api` uses the same password sign-in as `--auth` and closes after saving the API session. Closing the window before submitting leaves the saved account intact. In the terminal, `--auth` prompts for a username or email and a password. It masks typed or pasted passwords with stars and saves the sign-in as `api`. Older untagged logins use the same `POST /api/v2/token/refresh` route. A session marked `web` with a saved browser User-Agent uses `GET /api/v1/init/` and retains its refresh token when the response omits it. This applies to `--check-auth`, renewal of expired tokens in `--check-status`, and automatic recovery during episode requests.

`--device web` and `--device web firefox` open the hosted HIDIVE sign-in with the Firefox identity. `--device web chrome` selects Chrome. The isolated window waits for home to settle and any visible viewing-profile picker to clear. AniDL verifies the renewable account and any selected viewing-profile ID through initialization before atomically saving and closing. The saved Web session retains its browser identity and viewing profile during renewal. Cancelling or failing sign-in preserves the saved slots and the active choice. [HIDIVE Web sign-in](AUTHENTICATION.md#hidive-web-sign-in)

HIDIVE `--device android` reuses the AniDL password window with the HIDIVE phone app identity. It verifies the returned account and any selected viewing profile before saving only the Android slot. When HIDIVE returns a device ID, Android stores it and uses it for authenticated requests to the HIDIVE API origin. The ID and account credentials stay off external media requests. Android renews through `POST /api/v2/token/refresh`, retaining the account, viewing profile and device ID. [HIDIVE Android sign-in](AUTHENTICATION.md#hidive-android-phone-sign-in)

HIDIVE `--device androidtv` requests a PIN and shows the same terminal countdown, browser launch and manual link as Crunchyroll device activation. It listens for approval on the issued Vesper PIN channel, then redeems once. Account and viewing-profile validation gate the save. Android TV uses its own app credentials and keeps its issued device ID when provided. [HIDIVE Android TV activation](AUTHENTICATION.md#hidive-android-tv-activation)

HIDIVE accepts `api`, `web`, `android` or `androidtv` for each of `--vstream` and `--astream`. Each defaults to `api`. Set both stream defaults under their provider group, or use `global:` for a value both providers accept. Flat-file migration puts unprefixed stream keys under Crunchyroll and routes the interim `hd-` and `cr-` keys to their own providers. A preview or download needs the sign-ins for the selected tracks. AniDL stops and reports the matching sign-in command for a missing or invalid session. Matching selections share one playback lookup for the selected episode. Mixed selections verify a matching account identity and use independent episode lookups and manifests. Subtitles follow the audio source in a mixed download. The episode is muxed and archived once after the selected transfers succeed.

All four HIDIVE sign-in types try V5 first for streaming playback. V5 returns the DASH manifest, subtitles and playback ticket without a separate callback. If V5 is unavailable or discovery supplies an unusable DASH source, AniDL tries the V4 episode and callback path once using the same saved sign-in. A V4 failure ends playback. Account rejection, an instructed wait, challenge responses and selected FairPlay stop playback. Catalog subtitle sampling still uses V4. A valid DASH selection can proceed when playback also advertises an unused FairPlay alternate. If FairPlay is selected, AniDL reports the affected playlist before licensing or media transfer. An unusable streaming license stops the affected track before transfer. [HIDIVE playback implementation](../hidive.ts)

Both playback versions require every explicitly requested `--dubLang` from the selected audio source. AniDL reports all missing requested languages together before transfer. Requested order carries through to the mux. `--allDubs` uses the episode's actual audio catalogue and orders English, Japanese, then the other languages alphabetically. `--noaudio` skips the audio check. GUI queue items use their selected dubs.

HIDIVE uses the provider's WebVTT language and URL. The verified responses leave Signs, captions and dub association unspecified. HIDIVE skips alternate SRT and SCC payloads, leaves subtitles unforced and ignores shared caption settings. `--noASSConv` keeps a `.vtt` sidecar. Conversion writes `.ass` and can attach matching local fonts to MKV. Remote font downloads are available for Crunchyroll.

A HIDIVE download keeps the User-Agent of the session that acquired its playback link through callback retries, manifest and quality reads, video and audio transfers with the built-in downloader or aria2c, license requests, and subtitles. API sessions use their sign-in transport’s `undici` User-Agent. Web sessions use their saved browser User-Agent. Android phone and TV sessions use their respective app User-Agents. Signed media URLs receive the User-Agent only. The license request uses the episode’s playback ticket. Local decryption uses the result belonging to that download. A replacement login prevents an older renewal from overwriting it.

Renew an expired HIDIVE access token before an authenticated request. An HTTP 401 also triggers renewal and replay. If renewal or replay returns another 401, wait one second and try once more. An explicit app-key rejection stops immediately. Keep account recovery tied to the saved account. The anonymous bootstrap is used during explicit sign-in, and a missing or rejected account session requires a fresh sign-in. [Sign-in settings](DEVELOPMENT.md#bundled-sign-in-settings)

Manual and automatic HIDIVE renewal save any HTTP 429 retry time for the account that sent the request. This includes expired tokens and HTTP 401 recovery during series, season and episode lookup. Signed media requests use the playback URLs supplied for that episode.

The standalone `--service hidive --check-auth` command checks API, Web, Android phone and Android TV in order. Missing slots report `Not present`. Missing and invalid slots include the matching sign-in command. The check exits 0 when all four pass and 1 otherwise. A live HTTP 429 stops subsequent online slot checks. Each saved sign-in uses its own renewal route and User-Agent and requires a successful account profile read. HIDIVE and Crunchyroll share the account display. HIDIVE reports the account after sign-in and during auth checks, status, signed-in search, listings and playback. A media command reports it once. HIDIVE uses its account email as the username. It reads the current connection country from `callerCountryCode` on `/api/v3/i18n/country-codes` through the checked session's route. A missing country does not invalidate a verified login. It omits unavailable fields. The ordinary account output consists of email and country. Sign-in type, the Web browser and the saved viewing profile are available under `--debug`. If an episode's playback callback returns 401, wait one second, fetch a fresh link for that episode, and retry it once. [HIDIVE sign-in check](AUTHENTICATION.md#check-your-saved-hidive-sign-in) · [HIDIVE implementation](../hidive.ts)

Run `anidl --service hidive --check-status` with optional `--debug` to see the saved access-token expiry, previous HTTP 429 responses for the active sign-in and a live catalog check. AniDL reads series `3926` with a 15-second deadline and renews an expired token once first. A recorded future `Retry-After` on a required route defers the check. Success exits with status 0. A deferred or unsuccessful check exits with status 1. A catalog response verifies access to that series. HIDIVE playback capacity and active sessions are unverified.

HIDIVE guest and password sign-in and Crunchyroll web, phone and TV authentication report HTTP 429 at the request that received it. A valid `Retry-After` supplies the server’s suggested wait. A missing or malformed header produces a possible-rate-limit notice. An earlier wait for the same account and route is labeled as saved. If neither response supplied a usable time, the notice says `Retry-After unknown`. These notices use the original response and make no additional request.

### Experimental HIDIVE offline downloads

The CLI `--offline-lic` or configured `offline-lic: true` under `hidive:` or `global:` uses the saved Android phone session for both tracks and checks the episode's offline policy before allocating anything. The same session selection applies to ordinary HIDIVE season and series listings. The preview reports the chosen tier and offline languages without allocating a download. The offline acquisition sets the Android board name from the provider client constants. The response supplies the signed callback and the offline Widevine request uses the ticket and key IDs from its own manifest. Keep account authorization on the verified provider hosts and send only the playback ticket to the license server. [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads)

Each dub requires a separate acquisition. Confirm compatible video paths and segment timing before transferring a multi-dub selection. Audio-only acquisitions do not share video. Report completion and removal only for a completed acquisition, using its original session ID for completion and a fresh operation ID for removal. Leave an interrupted or track-only acquisition pending, and stop without replaying an acquisition if its outcome is uncertain.

<a id="accept-crunchyroll-cookies-exports-for---token"></a>

### Accept Crunchyroll cookie exports for `--token`

`--service crunchy --help` lists both device and cookie sign-in. When Crunchyroll is selected, its sign-in notices show which options to replace in the current command. Full examples use `anidl` when running from source or outside the executable’s folder.

On Crunchyroll, `--auth` redirects the user to device or cookie sign-in. Bare `--device` and `--token` **(Crunchyroll only)** after the service show their own help. Keep these notices ahead of provider startup and session writes. A second service marker or an invalid token setting must fail before an archive or download action. An explicitly selected login method takes precedence over a saved token default. [User sign-in guide](AUTHENTICATION.md#crunchyroll)

`--token` **(Crunchyroll only)** accepts the Crunchyroll `etp_rt` UUID value directly or a path to a file containing that value or a Netscape cookies export. File names and extensions are unrestricted. Only the existing Crunchyroll web-token request is used; authentication reports failure unless both the profile and CMS token requests succeed. Keep the existing cookie-based authentication and refresh behavior. See the [browser cookie input formats](CRUNCHYROLL-AUTH.md#browser-cookie-inputs).

In Crunchyroll, `--device web [firefox|chrome]` signs in through the Crunchyroll window. The optional browser name must immediately follow `web`. Bare `web` defaults to the platform-specific Firefox profile. An existing Safari profile is still readable for account requests and subtitle User-Agent selection. Web playback requires a Firefox or Chrome session. Use the browser session cookie and device ID from the same authorization for one web-token exchange. Cookie imports through `--token` use the Chrome profile. All web sign-ins and imports save to the portable web slot, and refresh preserves its identity. Verify profile and CMS access before saving to the web slot shared with `--token`. Translate saved `chrome` and `firefox` stream settings to `web`, while rejecting those retired names when explicitly passed to stream options. [Browser sign-in](AUTHENTICATION.md#browser-cookie)

### Log in to Crunchyroll with a device code

On Crunchyroll, `--device androidtv` opens the activation page in the browser, prints the same link and the user code, waits for approval, and saves an Android TV session after profile/CMS validation. With `--dry-run`, it requests a device code and reports its initial expiry, then cancels automatically before opening the browser or polling for approval. It does not exchange a token or change the saved session; code validity after cancellation is not checked. New logins use `SHIELD Android TV (Android 12)`. Preserve that UUID, name, `auth_type: device` and User-Agent across refreshes. Failed login must retain the previous session; transient refresh failures must keep saved credentials and stop affected work. See the [TV approval and validation steps](CRUNCHYROLL-AUTH.md#android-tv-approval).

Use `www.crunchyroll.com` for device-code initiation, polling and refresh. On successful refresh, migrate saved beta-issued sessions to the `www` issuer while retaining their device identity. Preserve configured proxy routing. Keep credential-bearing device and token requests private under `--debug`. For device-code errors, show the HTTP status and recognized OAuth messages. On a confirmed app-client rejection, name the affected bundled setting so a maintainer can update it. [App-setting warnings](DEVELOPMENT.md#bundled-sign-in-settings)

On Crunchyroll, `--device android` opens the official sign-in page in a dedicated window and handles the callback automatically. Verify the HTTPS origin, callback, state and browser-issued device ID before one code exchange. Reuse that ID for the `Pixel 7 (Android 16)` entry and subsequent refreshes. Ship the helper with the CLI. The standalone CLI prebuild stages the host’s verified Electron archive. Platform-specific builds stage only the target’s archive on supported desktop platforms. Use the same Big Sur-compatible Electron version on both Mac architectures. Verify the selected archive before extraction and download a verified copy when it is missing or corrupt. On first real phone or web sign-in, extract the verified runtime into `electron-runtime` beside the CLI, or `lib/electron-runtime` for source builds, then reuse it on later sign-ins. On Windows, extract with the built-in Windows PowerShell archive module even when the caller uses PowerShell 7. Limit module lookup to the extractor process and keep the execution policy intact. `--dry-run` cancels before runtime preparation. Phone sign-in and refresh use the bundled phone client. Preserve the existing GUI flows, other services' auth and browser-cookie `--token` inputs. Device login does not guarantee CBR or an 8,000 kb/s video. [Android phone callback](CRUNCHYROLL-AUTH.md#android-phone-callback)

Store Android TV, Android phone and web sessions in separate blocks in `cr_token.yml` in the configuration folder. Migrate flat files when saving, preserving the previous login. Write owner-only files atomically and serialize refreshes per session type. A refresh preserves the slot’s account and retries a busy local save with the same token. A fresh `--device` or `--token` sign-in can change the account. On Crunchyroll, `--vstream` and `--astream` select the session used for each endpoint through discovery and final playback. Require the same account for mixed requests and keep each playback token bound to its original session and content ID.

The CLI allows one running command per service for the current OS user, including commands launched from different install or output folders. Acquire the service lock before loading logs or provider configuration. A second command for that service exits with an error. Other services can run concurrently and rotate their own `logs/<service>/latest.log`. The next command can reclaim its service lock after the owner exits.

A real `--device` sign-in **(Crunchyroll only)** also excludes token refreshes using the same config. Keep the sign-in lock through save or cancellation, and recover it on the next Crunchyroll operation if its owner process has exited. Local help and dry-run previews do not acquire the sign-in lock.

`--service crunchy --check-auth` refreshes each saved Android TV, Android phone and web session and verifies the profile. Use it as a standalone action. Preview and download check the selected sessions before quality discovery and playback, including subtitles and multi-dub passes. Both paths allow up to three refresh requests per saved session with a one-second wait between temporary failures. Stop on rate limits or confirmed rejection and keep the tighter discovery budget for `--qall`. On cancellation, save a completed refresh when its owner is confirmed and stop before starting playback. See [checking saved Crunchyroll sign-ins](AUTHENTICATION.md#check-your-saved-crunchyroll-sign-ins).

### Crunchyroll API origins and browse

Use `www.crunchyroll.com` for account, subscription benefits, catalog, search, browse and music requests. Use the `cms_web` policy from that origin's `/index/v2` for signed `/cms/v2` requests. Bearer catalog lookups use `/content/v2/cms`. Keep streaming and chapter requests on their designated provider hosts and use the manifest and CDN URLs returned by playback. [Provider URLs](../modules/module.api-urls.ts) · [Crunchyroll implementation](../crunchy.ts)

`Your Country` for Crunchyroll comes from the verified `cms_web` bucket for the current session and connection. Reuse the catalog policy obtained during that invocation. During `--check-auth` or legacy password sign-in, country lookup is optional. Report country for each verified session when available and stop subsequent online auth checks after HTTP 429.

Standalone episode and movie IDs use the bearer `/content/v2/cms/objects/{ids}` lookup. A batch with missing or unusable records falls back to one signed lookup for the entire batch. External IDs still resolve through the signed catalog before fetching their object records. Music videos, season lists, and movie listings each keep their dedicated routes.

`--new` uses V2 discover browse. It retains the 50-item request limit and advances by 25 items per page. Use the requested offset to label the page. `--raw` prints the provider's `data` and `total` fields. Add `--rawoutput FILE` to save that response. The total and result order come from the V2 catalog. [CLI options](ARGUMENTS.md#--new)

### Prefer HTTP/2 for provider requests

AniDL requires HTTP/2 for Crunchyroll account requests, including device sign-in, token exchange and renewal, `--check-auth`, and profile and CMS validation. If the destination cannot negotiate HTTP/2, the request stops before sending credentials. This also applies through a configured HTTP or HTTPS proxy. Electron handles the interactive sign-in page in its own network stack.

HIDIVE account refresh and reinitialization also require HTTPS with HTTP/2. The built-in downloader uses HTTP/1.1 for Crunchyroll and HIDIVE DASH video and audio initialization and media segments, including byte-range requests. Regular playback, manifests and other provider requests retain their HTTP/2 preference. A transfer retry uses the same protocol. [Shared request client](../modules/module.fetch.ts)

### Experimental Crunchyroll offline downloads

Enable offline mode with CLI `--offline-lic` or `offline-lic: true` under `crunchyroll:` or `global:`. The boolean defaults to false; provider settings take precedence over global, and `--offline-lic=false` overrides saved settings for one run. Reject an effective blank or non-boolean YAML value when the command uses offline mode selection rather than silently disabling offline mode; ignore malformed values on unrelated search, sign-in and other non-applicable actions. ADN, GUI and standalone account diagnostics remain unaffected. A saved offline preference is not an explicit action selector. Both tracks use the same saved Android phone identity. Confirm the offline viewing benefit and compatible raw video before starting. A real download requires a Widevine CDM at startup. Use the download route for manifest discovery within the selected dubs, plus any CLI or configured `qall` language tags for video comparison only. Ignore bare `--qall` or configured `qall: true` and print one notice per command when enabled. Keep the existing discovery budget and timing checks, compact quality list by default, audio order and subtitle selection. Use the same scoped catalogue for preview and download. Keep the manifest, download token, content ID and owner together through licensing and cleanup. Close the sessions created by that operation. [Android phone download commands](GET-STARTED.md#experimental-android-phone-downloads) · [Crunchyroll implementation](../crunchy.ts)

For each offline license, try the `www.crunchyroll.com` Widevine gateway over HTTP/2 first. An HTTP 502, 503 or 504 response without `Retry-After` or a challenge marker permits one request to the direct download-license proxy with a fresh Widevine challenge and the same content and session binding. Both requests share a 15-second deadline and honor cancellation. [License helper](../modules/cdm.ts) · [License contract tests](../tests/crunchy-offline-license.mjs)

### Optional aria2c media transfers

Crunchyroll and HIDIVE use a compatible `aria2c` from `bin-path.yml` or `PATH` for eligible media tracks. aria2c uses its own HTTP/1.1 client. Keep one backend per track and use the built-in downloader for byte ranges, HLS keys, local files and proxy-all traffic. `--partsize` sets the number of parallel segment downloads. `--threads` sets aria2c’s per-segment connection limit from 1 to 16 and defaults to 4. Stage aria2c batches beside the output. After a partial write, both backends restore the last committed byte count before retrying. A later run resumes the same rendition from that checkpoint. Choose overwrite to restart a track with an incompatible or older checkpoint. [CLI options](ARGUMENTS.md#--threads)

### Long episode filenames

The default filename includes the episode title and quality, for example `[CR] Example Show - S01E11 - The Return [WEB-DL 1080p].mkv`. New profiles use this format. Existing profiles keep their saved `fileName` setting. If you omit it, AniDL uses the built-in default.

Crunchyroll, HIDIVE and ADN check the final component of the [filename template](ARGUMENTS.md#--filename) after quality selection and before writing files. This applies to the default, saved settings and `--fileName`. AniDL budgets 255 UTF-8 bytes, including 48 bytes for track, subtitle and checkpoint suffixes and any extra space a longer caption tag needs. Folder names, the saved template and episode metadata stay unchanged.

If the name exceeds that budget, AniDL first omits `${title}` and its separator. It keeps the episode number and the remaining template fields. If the remaining template omits the show or series name, omits the episode number or still needs too much space, AniDL uses the service, episode ID and available resolution. A warning shows the chosen name once per episode. Previews prefix it with `[Dry-Run]`.

Keep existing ID-based transfer paths. When omitting a title, add the service and episode ID to intermediate media names so separate downloads can keep their own `.resume` files. Distinguish duplicate dub names by locale. Muxed files and external subtitles keep the display name, so include the season in the template when different seasons share episode numbers. If a checkpoint's temporary filename alone exceeds 255 bytes, use a short, unique name in the same folder for the atomic save. Preserve the saved checkpoint path, playlist validation and retry rules.

### Crunchyroll subtitle roles and subtitle-only output

Fetch soft subtitles and captions from the URLs supplied by the selected playback or offline download session. Use the saved web profile's User-Agent for those file requests, with Firefox as the default. Subtitle GETs carry no account bearer token or cookie. The profile choice affects only the file request header.

Keep Crunchyroll's caption collection separate from normal subtitles. The `--CC` option **(Crunchyroll only)** defaults to true; accept `--CC true`, `--CC false`, their equals forms, and bare `--CC` as true, with effective CLI/config/archive precedence. False filters provider-identified captions before fetching subtitle URLs while retaining requested regular subtitles and signs. `ccTag` only controls caption labels and filenames. Do not infer caption identity from a custom label or subtitle text.

Compare known normalized provider audio/subtitle locales when classifying signs; a shared short language code alone is insufficient, such as US and India English both using `eng`. Preserve requested-audio subtitle context independently of selected video, and preserve role-aware deduplication. Exact locale matching retains the existing same-locale signs convention; it is not proof of subtitle content where the provider supplies no verified role metadata.

When VTT is converted to ASS, update both the displayed filename and actual filesystem path before writing. `noASSConv` retains VTT as the final output. Successful normal `novids` plus `noaudio` runs clean only recorded chapter intermediates unless `nocleanup`; retain finished subtitles, unrelated files and explicit skipmux/failure behavior. Never run general merger cleanup on subtitle-only output or delete files by extension globs.

### Discover available Crunchyroll legacy qualities

[How AniDL chooses Crunchyroll video quality](QOL.md#how-anidl-chooses-crunchyroll-video-quality) explains the user-visible decisions. Preserve these rules in previews and downloads.

- Validate the selected episode versions first. Compare Current and available Legacy video for the selected dubs. Extra `--qall` languages contribute video only. Keep each audio, subtitle, Signs, CC and chapter source tied to the requested playback.
- For shared streaming DASH, [score each video](../modules/module.crunchy-video-catalog.ts) against each distinct selected dub’s Current video. Allow 1.4 frames each for start, end, duration and cumulative frame-rate drift. Report the actual match count and identify exceptions. Missing references or protection data must never become timing exceptions.
- [Select a full match](../modules/module.crunchy-video-selection.ts) when available. Otherwise explicit dubs stop by default. Automatic `--allDubs` maximizes matches, then quality, or uses quality alone if no video matches two dubs. Keep all selected audio and report any later timing changes. Preserve the selected row and its own score for numbered choices.
- In single- and multi-dub streaming DASH, allow one safe replacement for a lost numbered row before transfer, at the original height only. Keep automatic recovery separate. Verify the fresh representation, owner, timing, protection and ordered fragments before licensing or transfer. Stop on unsafe cleanup, timeout or failed replacement.
- [Lock the main video](../crunchy.ts) across fallback paths, retries and resume. Preserve independent session ownership, decryption and [embedded HLS audio](#dash-preference-and-hls-fallback). Check every required output before [muxing](#crunchyroll-and-hidive-mux-flags-and-track-order) and archive completion. Keep explicit `--keepAllVideos` outside single-video selection.

<details>
<summary>Episode versions, language scope and quality numbers</summary>

Before quality discovery or playback-session work, validate every selected audio version against the episode version metadata. Selected item languages take precedence over stale configured defaults, including GUI selections. Crunchyroll season `-s`, series `--srz` and GUI selections share multi-audio language filtering. Retain the original explicit `dubLang` list and require every requested language before starting that episode; `--allDubs` selects the dubs actually available for each episode and limits video comparison to that found audio-language pool, independently for every episode in a batch. It does not require missing configured or expected languages. Missing-dub diagnostics list every unavailable requested language by full name in one line, omitting available languages and duplicates. Season `-s` expands the available episode versions without changing episode/special numbering, filters, archive identity or unrelated-season requests. Preserve original explicit CLI input for complete diagnostics when direct episode-ID or `--extid` **(Crunchyroll only)** selections fail, while retaining those modes’ first-dub behavior. Normalize `dubLang` space/comma/mixed separators and validate the effective CLI/config/archive tag list before provider requests; list all invalid tags together, retain canonical codes, and preserve valid CLI override precedence. A missing selected version or unusable version identifier must fail before any video download; apply this to every dub and to previews and audio-only requests. Preserve the legacy path when version metadata is absent. With `--noaudio`, allow an available video version and retain subtitle/chapter processing without reporting a missing-audio error.

The legacy Funimation Mandarin entry (`cmn`, generic locale `zh`) has been retired from the shared registry because it has no current provider locale mapping. Keep the existing Crunchyroll mainland Chinese (`zho`, `zh-CN`), Taiwan (`chi`, `zh-TW`) and Hong Kong (`zh-HK`) mappings. Validate extra `--qall` tags against the Crunchyroll-specific dub choices; shared `--dubLang` validation continues to use the shared registry.

For streaming, bare `--qall` or `-qall` includes all available languages. A tag list adds every matching registry locale to the selected dubs. Deduplicate by episode-version GUID and skip unavailable extras with a notice. Keep variants distinct even at equal bandwidth. Accept `qall` under `crunchyroll:` or `global:` as a boolean, tag list or comma- or space-separated string. The provider group overrides global, the CLI replaces saved scope and the default is false. Only Crunchyroll reads this setting. Resolve and validate the saved value only for selected downloads, previews and archive replay. Retain the [offline limits](#experimental-crunchyroll-offline-downloads).

Preserve the compatible list when it exists. Otherwise a continuing `--allDubs` request uses the original usable catalogue. Keep stable numbers within the active scope, even for hidden rows. A scope change can change the numbers. The compact view shows the three highest resolution groups, up to four Current and four Legacy rows each by advertised bandwidth, with catalogue order breaking ties. Include the selected row and unknown heights. Omit hidden counts and the extra footer. `--qall` shows all eligible rows. Mark the selected row, or use `<-- Discarded` and `<-- Re-selected` on the original numbers after recovery. Keep the returned HLS master’s own quality table.

Rank quality by dimensions, advertised bandwidth and stable catalogue ties. Keep decimal `kb/s` for manifest rates and byte-based units for transfer speeds. Advertised rates can differ from file averages. Global DASH picks the highest Current audio independently. Requested-version DASH uses its audio list. HLS follows the selected variant’s audio group. A DASH number must never index a new HLS audio master. Retain the chosen track’s own CDN, initialization, media segments, protection data and playback session through reacquisition. Validate protection in both preview and download.

The [catalogue defaults](../modules/module.crunchy-video-catalog.ts) keep timing and discovery limits in explicit units. Unknown timing contributes no match. Subtitle cues never determine eligibility. Matching declarations cannot establish identical edits or decoded sync. Suggest removing identified outliers only when that leaves a matching set. The Crunchyroll-only `--bypasssync` flag and `bypasssync` config key override timing eligibility, with possible drift. False restores checks. `--noaudio` removes audio-dependent checks. Preserve authorization, availability, recovery, cleanup and normal `--force` behavior. Never trim or stretch media automatically. Keep the requested-version paths for hardsubs, explicit multi-video mode and unsupported catalogue metadata.

</details>

<details>
<summary>Legacy manifests, verified account identity and provenance</summary>

The [manifest helper](../modules/module.crunchy-manifests.ts) preserves the origin and query on recognized static clean-video paths, including Android phone download manifests. For a signed `playlist/v1` DASH URL returned by streaming playback, use the returned asset ID and the current content ID to check the static Legacy paths on the playback origin with the active `playbackGuid` and matching `accountid`. Discovery and download reacquisition use the same resolver, so a selected Legacy track is requested with its own fresh session. Keep optional requests bounded. Missing legacy manifests stay silent normally, while `--debug` retains candidate and request diagnostics. Keep normal fallback notices short, naming the video language and timing drift, unknown timing, or other concise cause. Keep hardsub selection intact and skip unnecessary probes when video is not needed. The GUI accepts listed Crunchyroll quality numbers without an artificial 99-entry limit.

Older sign-ins without a stored account ID can use the account ID confirmed by that owner's authenticated profile. Keep this identity tied to the verified playback owner and verify a replacement credential before using it for that owner's requests. Requested-version Legacy checks share a 15-second deadline. A received HTTP 429 cancels those checks, records a valid `Retry-After` for that account, and stops the episode after owned-session cleanup. Optional missing or unusable manifests still allow Current. `--debug` shows Current, separate audio and Legacy manifest requests and statuses on this path.

A usable untyped legacy sign-in without a saved account ID can confirm its profile when resolving raw video playback. AniDL uses the selected bearer for that check and can reuse a confirmed account for the same current bearer and device. The CLI performs the check during download routing after catalogue preflight.

The manifest transformation was identified in [Yurasubs' pinned implementation](https://github.com/Yurasubs/multi-downloader-nx/blob/ea46829974f78a8bcb8b5b5e07a3185ab6fb4916/crunchy.ts#L1558) and corroborated by [erolus77's implementation](https://github.com/erolus77/multi-downloader-nx-dots/blob/f35bebe26af0494dc679c5f66821f33b507a7304/crunchy.ts#L1551). Additional playback research included [Croptix](https://github.com/stratumadev/croptix/issues/13) and [pcela's legacy-endpoint fallback](https://github.com/pcela/multi-downloader-nx/blob/ca99d707cd013d06eb426234c79deadb0d0be952/crunchy.ts#L1762); those approaches are not copied into this implementation. Preserve this provenance when adapting upstream changes.

</details>

<details>
<summary>Discovery pacing, deadlines and recovery</summary>

The [discovery scheduler](../modules/module.crunchy-discovery-scheduler.ts) retains normal single-dub batches of eight application requests, random nominal 250–400 ms gaps, response-time credit, and scaling to cap deliberate automatic waiting at six seconds. Multi-dub discovery and `--qall` instead sample a fresh integer 700–1100 ms pause before every non-cleanup discovery request, including the first, without response-time credit or that six-second cap. Keep both sets of maintainer defaults centralized in the [catalog defaults](../modules/module.crunchy-video-catalog.ts). The all-language scan remains slower and sends more requests that can trigger limits affecting normal viewing.

An explicit timer set with `--discovery-timmer`, `-disctmr` or `--disctmr` **(Crunchyroll only)**, or with the `discovery-timmer` or `disctmr` config key, replaces automatic pacing exactly, including zero: per batch for a single dub and per request for multi-dub or `--qall` discovery. Canonical config keys take precedence over aliases, including false or zero. Cleanup of owned sessions bypasses pacing, and overlapping recovery/pacing requirements use the longer wait without double-counting admitted recovery sleep. Other auth, media, license, subtitle, status and standalone flows are not globally throttled.

Single-dub active work remains bounded to 90 seconds; multi-dub and `--qall` get 180 seconds, preserving the same scheduler window through preflight and replay. Separately credited playback-recovery sleeps retain their own bounds. HTTP 429 manifests retain the nominal 1/5/20-second cooldown schedule, smaller batches of 4/2/1, retry gaps and the 45-second rate-wait budget. Playback and manifest recovery share the retry counter and escalation. Each request, including its body, retains its 15-second bound. A deadline or required wait that cannot fit is terminal after owned cleanup, even if some time remains; never escape through a fresh fallback scheduler. These client settings do not establish a provider rate limit or guarantee avoidance of 429 responses.

Playback/download session acquisitions remain single-attempt except for the exact bounded playback-recovery case described below; never replay an uncertain acquisition or cleanup. Release owned sessions promptly, including late-returned tokens. Cancellation, exhausted recovery and uncertain cleanup stop execution. Keep built-in segment concurrency (`partsize`), retries and subtitle fetching independent of playback recovery.

The CLI uses one transient discovery row. After 90 seconds of multi-dub or `--qall` active work, a safe scheduler checkpoint changes the discovery label to `Discovering all qualities is taking extra time`. Keep that state through temporary retry, clearing and slot-wait messages, without replacing an active recovery phase or adding a second timer/row. Plain/debug output receives at most one extra-time notice; suppress animation for debug, GUI and non-interactive terminals. Clear the row before output and restore the cursor on completion or cancellation. Warn once per command for `--qall`, `--allDubs` (regardless of available language count), or more than two explicitly selected dub languages. Use "Full stream discovery" only for enabled `--qall` without language tags, including when combined with other options; use "Multi-stream discovery" for `--qall` language lists and the other cases. Preserve conditional TSD notices without duplication.

</details>

### Explicit Crunchyroll playback-session reset

With episode selection, `--tsd` **(Crunchyroll only)** or `tsd: true` under `crunchyroll:` assesses capacity before every episode, including a single episode and previews; without it, do not make proactive session checks. Clear only a validated full session snapshot when the shared command-wide allowance remains unused. Await every planned DELETE and confirmed success, then obtain a fresh complete count before any acquisition. Episode recovery accepts `active < API-derived account limit`, including nonzero counts and account limits other than four. Failed/uncertain deletion or unknown/still-full final verification stops; no early continuation while clearing and no new post-clear polling loop. Standalone explicit CLI `--tsd` still force-clears the listed sessions and requires verified zero, including with `--dry-run` or `--debug`; config alone never triggers it.

Exact fully received HTTP 429/provider 4294 acquisition refusals permit bounded recovery after owned-session cleanup. Keep the refused request’s login and user agent for account-capacity reads, any allowed reset and its verification, including separate audio requests on mixed routes. Preserve TSD-off behavior and ordinary 10/30/60-second retries when enabled TSD has not intervened. An actual clear/verification or full-capacity slot recovery owns only its complete related acquisition group; the same unresolved problem must not fall back to ordinary tiers or escape through another acquisition path. TSD preflight ownership prepares only the next group. Use at most two TSD retries within remaining cumulative/shared/post-reset limits, and require a newly verified recovery event or admissible explicit `Retry-After` for each replay. Free/unknown snapshots alone grant no replay. Complete-group success releases ownership and resets local display numbering, without replenishing any allowance; later independent downstream work keeps its existing policy.

Keep one account-wide clear per command, five-second polling under one 60-second slot deadline, the 120-second playback-sleep allowance, request bounds, and active-work windows of 90 seconds normally or 180 seconds with qall. TSD-owned preflight polling must stop if available capacity cannot be verified. Check impossible server waits after owned cleanup but before TSD clearing/polling, and recheck before replay using the original refusal timestamp. Manifest recovery retains its own wait policy/budget and the shared retry counter. Do not present available capacity as a reservation or a guaranteed rate-limit bypass. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md) for operator behavior and limits.

### Read-only Crunchyroll playback status

When the active sign-in has no saved account ID, look up the authenticated profile within the existing status deadline and use that identity for saved waits. An unconfirmed account produces an unavailable-history notice. A verified account with no record produces the empty-history notice.

`aniDL --service crunchy --check-status` is a CLI-only read action that accepts optional `--debug`. It requires an existing saved login and performs the normal token refresh first; the subsequent capacity snapshot has a 15-second deadline. It does not acquire playback or delete sessions. Report known allowance, active sessions and calculated available slots, preserving partial known values when another lookup fails; incomplete data is unknown, not zero. Return failure after a partial snapshot if a lookup fails. Save status HTTP 429 observations per account for the account, benefits and sessions endpoints. Save token refresh, profile verification and CMS authorization observations for the web, phone, TV or legacy login that sent the request, including automatic renewal during downloads. Status reads those records first, reports a live retry time when available and otherwise displays the saved observation. The playback wait record continues to describe playback acquisition. That local informational record is best effort and does not control recovery. Neither available capacity nor an elapsed historical wait proves playback is currently allowed. See [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md).

Crunchyroll and HIDIVE mask saved user access and refresh tokens in console and file logs. A token appears as `****` plus its final four characters, or just `****` if it is four characters or shorter. The original URL, query and other request details remain visible around a masked value.

With `--debug`, Crunchyroll and HIDIVE show the method, full URL, HTTP status and elapsed time for streaming playback and license requests. Crunchyroll TSD and HIDIVE API requests also use these traces. Crunchyroll also shows the method and headers for streaming playback, keep-alive requests and routine session cleanup. Cleanup uses `DELETE` in both streaming and offline mode. Crunchyroll offline debug keeps targeted HTTP traces, progress and error diagnostics without printing an extra numbered trace for every routine media segment.

Crunchyroll reports the system that accepted each license, for example `Streaming audio license accepted (widevine).` or `Streaming video license accepted (playready).` CLI and programmatic previews label HTTP traces and fetch options with `[Dry-Run]`. A preview can open and close playback sessions, but it never requests a license or reports one as accepted.

On Play and `--offline-lic`, DASH selection checks the resolved initialization and media paths for recognized Crunchyroll audio locales. A conflicting locale excludes that rendition before audio licensing and transfer. The highest eligible rendition still wins on automatic audio quality. If no matching rendition remains, both preview and download report the requested dub and the conflicting locales. Paths without a recognized locale still use the manifest's language metadata. The path check also applies with `--bypasssync`.

On Play and `--offline-lic`, `--debug` traces DASH audio from the requested dub and MPD language through candidate selection to transfer. Look for `DASH audio` lines with the selected initialization and media URLs or the URL that caused a language rejection. A download also logs the first request for each kind of audio part and changes to its source or destination. Native transfer reports the HTTP status and final response URL, including redirects. For aria2c, the diagnostic identifies the URLs submitted to the process. The saved-login masking above applies to these URLs.

### Stream discovery and download previews

In normal downloads, Crunchyroll, HIDIVE and ADN discover and select streams, request any required licenses, transfer media, and produce the requested output. The optional `--dry-run` flag simulates stream selection and shows available and selected qualities. Crunchyroll and HIDIVE show the selected manifests, initialization and first media segment URLs when available, and requested subtitle URLs. Each selected transfer prints its usual part count or download message followed by `[Dry-Run] Download Skipped`. An HLS stream carrying both video and audio counts as one transfer. Crunchyroll distinguishes captions and signs when the playback metadata identifies them. Both providers show the configured font for selected VTT-to-ASS conversion. Crunchyroll also lists matching catalog font URLs for an MKV and marks downloads it would need for missing font files. Fonts declared inside subtitle files can only be identified after fetching the files.

On Linux or macOS, replace `SEASON_ID` and run the download command. The first command is an optional simulation.

<details>
<summary>Show regular preview and download commands</summary>

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1
```

</details>

To use the experimental Android phone download route, include `--offline-lic` in both commands:

<details>
<summary>Show offline preview and download commands</summary>

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic
```

</details>

#### DASH preference and HLS fallback

AniDL expects DASH on the Chrome, Firefox, Android phone, tablet and Android TV playback routes. The preference applies independently to `--vstream` and `--astream`. With `--cstream`, a shared manifest supplies both tracks. If a route returns supported HLS, AniDL prints a short notice and uses the returned playlist without probing for another format. Dry runs show the selection. Normal downloads pass the chosen video and audio segments to the downloader and continue through subtitle collection and muxing, including when one track uses DASH and the other HLS.

The HLS downloader accepts clear and identity AES-128 media segments. Both dry runs and downloads inspect the master and the selected media playlists. A dry run can resolve initialization and segment URLs from these playlists without fetching those files. When a selected playlist advertises FairPlay, AniDL shows the available selection and the affected playlist URL, then stops. The diagnostic is visible without `--debug`. Other unsupported encryption, including non-FairPlay SAMPLE-AES, session-level keys and encrypted initialization segments, keeps its own validation error. If a shared legacy HLS master omits both codecs and its audio group, AniDL uses the configured FFmpeg or MKVToolNix to verify that the downloaded file contains audio before muxing or recording completion. If the initialization file or its byte range changes mid-track, AniDL stops before writing an incomplete track. In a two-pass download, later HLS audio can use the selected Current DASH video from the same version. Preserve the timing guard for other versions unless an explicit override or the limited embedded-audio case below applies.

For multi-dub streaming, reuse audio carried by the chosen video and prefer a separate rendition for other dubs. If a requested dub exists only inside another video, transfer that distinct input once for its audio. Keep the chosen main video in one mux. Print one `[Notice] [HLS]` line per additional input before transfer, naming the language and explaining the extra bandwidth. A preview prefixes the identical line with `[Dry-Run]` and prints the separate skipped-transfer line. For this embedded audio only, `--allDubs` may continue with a timing warning. Preserve explicit-dub checks and stop on unsupported protection, a missing track or an ownership or language mismatch.

With `--offline-lic`, the Android phone download route can fall back to HLS for one selected dub, including when its catalogue contains both DASH and HLS. An offline catalogue with HLS and multiple selected dubs or additional video locales from a tagged `--qall` stops before media transfer. Clear and supported AES-128 HLS skip Widevine license acquisition.

Each Crunchyroll track uses its saved session’s User-Agent for manifest requests, DASH size checks and segment transfer, including initialization data and native HLS key requests. The native downloader and aria2c receive the selected track’s User-Agent. Public media transfers and manifests on external CDNs omit the account bearer. The Android phone and tablet routes share the phone login. Android TV uses its TV login. Both automatic refresh and `--check-auth` preserve the saved User-Agent for each login. Older phone logins without that field use the Android phone default. Refreshing a web session can rotate its tokens while preserving its browser. If another sign-in replaces that browser during a transfer, the old session cannot adopt the replacement during refresh. Older untyped sessions retain their existing media defaults.

For an encrypted DASH track, the license request uses the owning session’s User-Agent and bearer, the selected content ID, and the matching playback or offline download token. With `--offline-lic`, both tracks use the Android phone session. After its segments finish downloading, Shaka Packager or Bento4’s `mp4decrypt` decrypts the local file before it is passed to the muxer. Identity AES-128 HLS uses the segment downloader’s built-in decryption.

For HLS, `-q 0` picks the highest resolution and then the highest advertised bitrate on the selected server. A positive `-q` selects the displayed number, including when equal-resolution variants arrive out of bitrate order. For Crunchyroll, DASH audio lists the advertised bitrates. HLS lists renditions from the selected variant’s audio group, identifies audio carried in the variant when the codecs declare it, or reports when the playlist gives no audio information.

`--dry-run` is a CLI or programmatic action and is not enabled by configuration. The simulation stops before license requests, media/subtitle/font downloads, chapter output, decryption, muxing and completed-download archive writes. Keep outer provider completion guards and cleanup of the preview's own playback sessions. The explicit `--tsd` **(Crunchyroll only)** and configured `tsd: true` capacity-based reset can still affect account sessions during an episode preview; standalone CLI `--tsd` retains its explicit force-clear behavior. The standalone font command lists planned URLs in preview mode.

Dry runs skip automatic update checks and reject `--update` and archive-add actions. Existing authentication/refresh, metadata requests and HEAD checks, logging and GUI queue progression can still occur. `--debug` remains available. Normal download behavior and prerequisites must be preserved.

### Crunchyroll subtitle font downloads

Before muxing a Crunchyroll MKV, fetch missing catalog files referenced by the selected ASS subtitles and cache them in the configured fonts folder. One 15-second timeout covers automatic requests for that mux. Report unavailable fonts by name and continue with the available attachments. The standalone `--dlFonts` **(Crunchyroll only)** checks the full catalog. HIDIVE and ADN use local fonts. Previews, MP4 output, a missing muxer, and disabled muxing or subtitle muxing skip automatic requests.

### Crunchyroll and HIDIVE mux flags and track order

The shared merger sets video language to `und` and Default=yes on every included video, audio and subtitle track for Crunchyroll and HIDIVE. For Crunchyroll, force only Signs. Closed captions take precedence over an overlapping signs marker. Explicitly clear inherited Forced flags on other tracks, including current HIDIVE subtitles. Apply the same settings to MKVToolNix MKV and FFmpeg MKV/MP4 output. The ordered policy takes precedence over `defaultAudio` and `defaultSub` for Crunchyroll and HIDIVE. ADN retains its existing default-track behavior.

Use the actual selected episode languages, including GUI selections, for explicit `dubLang` audio order. For `allDubs`, order available English, Japanese, then the other languages alphabetically by `LanguageItem.name` (English names), with normalized locale and original position as stable ties. Preserve distinct regional locales even when they share an ISO code. Retain existing source filenames and timing identity separately from mux ordering identity.

Build the [final track map](../modules/module.merger.ts) after timing analysis. Put retained video first, then ordered audio and subtitle language groups in audio order, each Signs → full → CC. Follow with subtitle-only languages in stable language and locale order. Keep split DASH video separate from combined HLS inputs, including video files acquired for embedded audio. Preserve chapter and font handling, `--keepAllVideos` and `--skipSubMux` sidecars.

For a locked Crunchyroll selection, retain that video whether `--syncTiming` is off or on. For eligible combined inputs, measure durations against the selected video. Shorter inputs move later, longer ones earlier and equal durations stay at zero. Keep millisecond rounding and signed offsets in FFmpeg and MKVmerge, including the first input. Preserve primary-language subtitle and CC eligibility, CC-only handling for other dubs, separate-audio guards and existing behavior for unlocked callers. Selection timing and `--bypasssync` are independent of mux timing.

### Download archive

Archive replay checks only the selected service and exits with a short notice if it has no entries. Completed episodes are stored under the Crunchyroll season or series, the HIDIVE season, or the ADN show. All services share `archive.json` in the configuration folder and take turns updating it. Each writer stages its own lock candidate beside the common lock, so one finishing command can safely clean up while another service starts. Replaying the collection skips its recorded episodes. Older HIDIVE or ADN entries can contain an episode ID in place of a collection ID. AniDL leaves those entries available for manual review. [CLI reference](ARGUMENTS.md#--downloadarchive)

### Preserve inputs when muxing fails

The shared merger reports whether its command succeeded and produced a new or updated nonempty output; MKVToolNix exit 1 remains success with warnings when that output exists. Crunchyroll, HIDIVE and ADN must propagate hard failure before cleaning mux inputs or recording completed downloads. A missing muxer, interrupted execution, fatal exit, missing/empty output or unchanged stale output must retain those inputs. Keep intentional `skipmux`, no-video/subtitle-only and `skipMuxOnSubFail` outcomes separate from hard failures, and retain unmuxed `skipSubMux` subtitle sidecars.

Preserve `nocleanup` for successful operations too, including existing retention of encrypted download inputs. This does not change download/decryption sequencing, HLS processing, partial-download resume state, overwrite handling or removal of internal temporary duplicates. Do not describe failure retention as a new automatic recovery system.

### Use undetermined language for video tracks

Both MKVToolNix and FFmpeg set video-track language metadata to `und`. Preserve descriptive video titles, including source-language names and `[Simulcast]` / `[Uncut]` labels. Audio and subtitle tracks retain their own language tags.

### Fork CI and Nightly builds

The fork uses three workflows. Tests runs every tracked source test on Linux with Node 22 and 24. The Node 24 job shares one dependency setup for types, generated CLI reference, lint and formatting. On Windows, both versions run the launcher, build tool and archive staging fixtures, then prebuild the CLI and check `--version`. Automatic Tests skips Markdown, `docs/` and standalone maintenance tools. Changes to either build helper in `tools/` still trigger Tests. A manual Tests run can package Windows x64 from any branch, or another CLI target from `develop` or `main`, as a downloadable artifact after all required checks pass. Such control builds are excluded from Nightly release verification. [Tests workflow](../.github/workflows/test.yml)

Developer tests is optional, manual-only and restricted to `develop`. It exercises data recovery on macOS and Windows. It also runs the Linux source suite and the same Windows build checks on Node 26. These jobs do not block automatic Tests or qualify as release proof. Keep the Linux recovery fixture in the normal tracked source tests. The upstream Docker and automatic documentation publishing workflows were removed. [Developer tests workflow](../.github/workflows/developer-tests.yml)

Nightly Fork publishes eight CLI archives with SHA-256 files at the fixed `nightly-fork` tag. Publication requires a current `main` target and passing Tests for its source inputs, followed by validation of both architecture bundles before replacing the old release. Recognize legacy one-space and standard two-space checksum separators while requiring the exact archive name and recomputed digest. Release notes distinguish the built commit from the tested commit when an eligible manual run reuses a passing ancestor. The macOS CLI packages use Node 22 for Big Sur. [Nightly Fork workflow](../.github/workflows/release-matrix.yml) · [Release and verification steps](DEVELOPMENT.md#publish-a-nightly-release)

### CLI documentation

The [documentation generator](../modules/build-docs.ts) writes only the [CLI reference](ARGUMENTS.md). It lists options shared by all three services first. Each service has an expandable section for its other options. An option shared by two services appears in both sections, and each example starts with the matching service. The hand-written guides use relative links and package their CLI screenshots under `docs/imgs/cli/` for offline viewing. [Updating the docs](DEVELOPMENT.md#update-the-cli-docs)

## Already incorporated upstream

The Android TV client and User-Agent update from fork commit 78ea053 matched upstream at the time of the merge. Later fork changes assigned separate clients to TV, phone and web sign-in. When integrating a provider update, verify the client for each affected sign-in method and retain its maintainer warning. [Upstream TV update](https://github.com/anidl/multi-downloader-nx/commit/8599faab539a878bcfb57a6fc07eac27dab1f873)

[Back to the developer guide](DEVELOPMENT.md#branches-and-upstream-changes)
