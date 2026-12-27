# 📝 Fork changelog

Changes specific to this fork are grouped below with their implementation commits. See [Fork changes](fork-changes.md) for current differences, the [developer guide](DEVELOPMENT.md) for maintenance, or the [README](README.md) for usage.

## Unreleased

### Nightly Rev10 — provider sign-in, streaming and offline downloads

These changes are available for beta testing on `develop`.

- [Save a default service](GET-STARTED.md#cli-defaults) under `global:`. A leading `--service crunchy` or `--service hidive` overrides it for one command.
- [Find the active data folder](GET-STARTED.md#configuration-folder) with `--show-home` or open it with `--open-home`. Every valid CLI command prepares that folder, including `--version`.
- `--version` and `-v` now show the release channel and fork revision alongside the version, with or without a service. Version and home queries now work even when the selected service is busy. Add `--debug` for diagnostics on stderr.
- Fixed a Windows issue that could prevent the first Crunchyroll or HIDIVE sign-in window from opening when AniDL was launched from PowerShell 7.
- ADN is disabled until maintenance can be completed.
- Default filenames now include the episode title and a quality label such as `[WEB-DL 1080p]`. Existing `fileName` settings stay unchanged.
- Crunchyroll, HIDIVE and ADN shorten [oversized episode filenames](fork-changes.md#long-episode-filenames) automatically. The warning shows the chosen name and the episode keeps its full title in metadata.
- **(Crunchyroll only)** `--device android` handles the return from sign-in automatically. `--device web [firefox|chrome]` signs in through the included desktop window, defaults to Firefox, and saves a portable session for the `web` stream route. Existing `chrome` and `firefox` stream settings in saved defaults resolve to `web`. [Sign-in guide](AUTHENTICATION.md#crunchyroll)
- `--token` cookie imports use the Chrome profile; `--device web` uses its selected profile. New phone and TV sign-ins use `Pixel 7 (Android 16)` and `SHIELD Android TV (Android 12)`. [Sign-in details](CRUNCHYROLL-AUTH.md#browser-cookie-inputs)
- `--check-auth` refreshes saved sign-ins for Crunchyroll and HIDIVE. HIDIVE renews expired sessions before account requests and asks for a fresh sign-in when recovery is exhausted. [Crunchyroll sign-in checks](AUTHENTICATION.md#check-your-saved-crunchyroll-sign-ins) · [HIDIVE sign-in check](AUTHENTICATION.md#check-your-saved-hidive-sign-in)
- Crunchyroll account and catalog requests move to `www.crunchyroll.com`. `--new` now uses V2 browse and keeps its 50-item request size and existing page step. [API origins and browse](fork-changes.md#crunchyroll-api-origins-and-browse)
- HIDIVE search prints `[S.<id>]` season IDs for use with `-s`, alongside series and episode IDs. `--search-type` filters the results, and partial season lists retain the original search hits. [HIDIVE search and selection](GET-STARTED.md#hidive-streaming)
- On Crunchyroll and HIDIVE, `--checklangs` lists audio and subtitle languages for a series, season or selected episodes and movies. [Language checks](GET-STARTED.md#check-audio-and-subtitle-languages)
- CLI defaults use `global:`, `crunchyroll:`, `hidive:` and `adn:`. Startup migrates each valid flat defaults file with a byte-for-byte backup. Shared legacy settings go to Crunchyroll by default. Interim `cr-` and `hd-` stream and search keys go to their provider. [Config examples and migration](GET-STARTED.md#set-defaults-and-output-paths)
- Settings, sign-ins, tools, fonts and device files share an AniDL data root. `--home` or `ANIDL_HOME` selects a different root. Packaged releases use `anidl-data.zip` for first-run setup and to restore missing starter settings and fonts. The desktop sign-in runtime stays beside the executable. [Data layout](DEVELOPMENT.md#anidl-data-layout)
- Automatic tool discovery accepts Shaka Packager's native `packager` name alongside `shaka-packager`, without changing configured paths or existing search order. [Download tools](GET-STARTED.md#download-tools)
- HIDIVE streaming tries V5 first for API, Web, Android phone and Android TV. When V5 discovery is unavailable, the same sign-in can retry on V4. The matched episode retained the same DASH qualities and skipped the extra V4 callback. [HIDIVE playback](fork-changes.md#hidive-session-recovery)
- HIDIVE `--offline-lic` uses the saved Android phone sign-in. Preview checks episode eligibility, dub and quality before acquisition. [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads)
- On Crunchyroll, `--offline-lic` opts into experimental Android phone downloads. For Widevine licensing, the `www` gateway is primary, with one backup request for eligible gateway failures. [Android phone download commands](GET-STARTED.md#experimental-android-phone-downloads)
- Crunchyroll `--qall [language tags]` adds only those video languages to the selected dubs, without duplicating sources or changing audio tracks. The same catalogue applies to previews and downloads, including filtered offline discovery within its existing limits. Language lists use the "Multi-stream discovery" warning. Bare `--qall` retains its streaming behavior and full-stream warning and remains disabled offline.
- Save Crunchyroll-only `qall` as a boolean or language list under `global:` or `crunchyroll:`. Save `offline-lic` as a boolean under `global:`, `crunchyroll:` or `hidive:`; ADN ignores it. Both default to false, and explicit CLI values override saved settings. Existing offline discovery limits and download behavior are unchanged. [CLI defaults](GET-STARTED.md#cli-defaults)
- Validate saved `qall` only on CLI download paths and reject invalid effective `offline-lic` values only when the command uses that preference. Standalone `--check-auth` and `--check-status` ignore saved download settings and accept common diagnostic and data-root modifiers. [Diagnostic options](AUTHENTICATION.md#check-your-saved-crunchyroll-sign-ins)
- Validate `--qall` against the Crunchyroll dub choices. Remove the unmapped legacy Funimation Mandarin tag (`cmn`); retain the mapped Chinese languages, including `zho` for mainland Chinese. Update older `dubLang`, `defaultAudio` or `defaultSub` settings that use `cmn`, and `hslang` or `dlsubs` settings that use `zh`, to the appropriate supported tag or locale.
- Release archives and local CLI builds include terminal launchers for Windows, macOS and Linux. [Open AniDL](GET-STARTED.md#open-anidl)
- The CLI runs one command per service at a time within each data root. A second command for the same service and root exits immediately. Different services can run together, and a new command can reclaim the lock after a crash.
- The built-in downloader uses HTTP/1.1 for Crunchyroll and HIDIVE DASH segments. Crunchyroll account requests and HIDIVE session renewal require HTTP/2. [Provider transport](fork-changes.md#prefer-http2-for-provider-requests)
- Crunchyroll and HIDIVE can use aria2c for eligible media downloads. `--threads` sets the connection limit per segment and defaults to four. [Install aria2c](GET-STARTED.md#download-tools) · [Connection settings](ARGUMENTS.md#--threads)
- Crunchyroll reports the playlist used by each track and scopes skip notices to disabled tracks or the relevant pass.
- Crunchyroll downloads clear and identity AES-128 HLS video and audio, including separate renditions, mixed HLS/DASH playback, and single-dub offline fallback. Safari web playback has been retired. If a selected playlist advertises FairPlay, AniDL shows its URL and stops before segment transfer. HLS automatic quality selection uses advertised bitrate to break resolution ties. `--dry-run` optionally simulates stream selection. [Stream discovery and downloads](fork-changes.md#stream-discovery-and-download-previews)

## 2026-11-28

### Nightly Rev8 — Sign-in and subtitle fonts

- Android phone sign-in and refresh now use bundled settings. The command is still `--service crunchy --device android` **(Crunchyroll only)**. [Phone settings change](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/35786611e712c0ecb1cf30dcea648abe268bcba7)
- If Crunchyroll or HIDIVE explicitly rejects a bundled app setting, AniDL names the setting a maintainer needs to update and keeps the saved login. [Warning guide](DEVELOPMENT.md#bundled-sign-in-settings) · [Sign-in diagnostics](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/ca1b2057285eb280f37f07c9045d005d06ba0470)
- HIDIVE now stops after two session recovery attempts if the service keeps returning HTTP 401. [Retry behavior](fork-changes.md#hidive-session-recovery)
- The CLI now ships 31 subtitle fonts and their licenses in `fonts/`, replacing the loose `NotoSans-Regular.ttf`. For Crunchyroll MKVs, AniDL fetches missing catalog fonts used by selected ASS subtitles, lists any unavailable fonts and continues. [Bundled fonts](../fonts/README.md) · [Font packaging change](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/dd108d5a77123aea17352b3e42e0a1adc8d845b3)

### Nightly Rev7 — Crunchyroll CLI sign-in

| Previous Crunchyroll command | Command from Rev7 onward **(Crunchyroll only)** |
| --- | --- |
| `--service crunchy --device` for Android TV | `--service crunchy --device androidtv` |
| `--service crunchy --auth` for Android phone | `--service crunchy --device android` |
| `--service crunchy --token` with a cookie value or file | Keep using the same command and input. |

- Start each service command with one `--service` and its name. Bare `--help` opens general help. Bare `--device` and `--token` **(Crunchyroll only)** show examples after the service. HIDIVE and ADN still use `--auth` for username or email and password. [CLI routing](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/497e32af4bca05a08d919fd74b9199dbe49a9583)
- Add `--dry-run` to either Crunchyroll device sign-in to see the prompt. AniDL skips the browser and cancels automatically. Android TV requests a real code before cancelling. [Device sign-in previews](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/ec91cd8ec223e36ffbc4b53af3da99ecb2beb944)
- Reject a repeated service, an invalid saved Crunchyroll token setting, or a dry-run archive addition before taking action. [Validation changes](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/1198ac44bce0721c31ed0c5055365fb2659148c5)
- Follow the Windows, Linux or macOS walkthrough from sign-in through a first episode. [Getting started](GET-STARTED.md) · [Service sign-in guide](AUTHENTICATION.md)

### Download archive

HIDIVE now records completed episodes under their season and ADN under their show. Archive replay skips those episodes on the next run and prints a notice if the selected service has no entries. [Archive behavior](fork-changes.md#download-archive) · [Archive fix](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/590e954e45218603b2e2ce0c4b3e3455a906399c)

## 2026-11-26

### Nightly Rev6 — Crunchyroll phone sign-in and stream routing

Implemented in [54f0114](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/54f011470e4077ceabdee49ce0968817de301711) and [3ba3f15](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/3ba3f15f33465f3f4bbccde96aa7e85480b8387b).

- Re-enable `--auth` for Android phone browser sign-in. The CLI opens the sign-in page, prints the same link for manual use, and accepts the callback URL in a hidden prompt. [Rev6 phone sign-in instructions](https://github.com/XxUnkn0wnxX/multi-downloader-nx/blob/2e54450743e6d2c2c2f0477e9f1750ab67dffb4c/docs/GET-STARTED.md#crunchyroll-cli)
- Open the Android TV activation page automatically with `--device` **(Crunchyroll only)** and print the same link and activation code for manual use.
- Save phone, Android TV, and web sessions in separate blocks in `cr_token.yml`. Existing files migrate on save, and each refresh updates its own block. Keep `--device` activation and `--token` cookie input **(Crunchyroll only)** available.
- Use the saved session for the endpoint chosen by `--vstream` or `--astream` **(Crunchyroll only)**. Mixed video and audio routes require sessions from the same account. Discovery, manifests, and playback cleanup use the session that owns the request.
- Report which video or audio endpoint needs sign-in and show its matching command when the saved session is missing or rejected. [b0e6777](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/b0e6777f4b3e12c52700c638cf40b7ea6e43e081)
- Prefer HTTP/2 for direct and proxied provider requests after repeated HTTP/1.1 Cloudflare challenges on the Android phone playback gateway. Destinations can still negotiate HTTP/1.1. [e37f2b0](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/e37f2b08f7b67e9c2b225a1c12310e6b32fe4217)
- Restore segment downloads and combined video/audio muxing in the Crunchyroll HLS fallback after releasing the playback session. [90340f1](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/90340f19e35252fa272b6f5372afd11beff5b53b)

## 2026-11-17

### Nightly Rev5: audio selection, muxing and subtitle handling

- Set Default=yes on all included Crunchyroll video, audio and subtitle tracks, with Forced=yes only for Signs. Full subtitles and closed captions are never forced; other providers retain their existing track metadata policy.
- Order Crunchyroll audio by explicit `--dubLang` selection, or English → Japanese → other languages by English name with `--allDubs`. Place retained video first, all audio next, then each language's Signs → full subtitles → CC. Preserve regional variants and the selected video independently of audio order.
- Preserve mux inputs after failures or interrupted execution across Crunchyroll, HIDIVE and ADN, and prevent failed muxes from being recorded as completed downloads. Accept MKVToolNix warning exits only when a new or updated nonempty output exists.
- Preserve existing intentional skip behavior and `--nocleanup` retention. Keep download, decryption and legacy HLS processing order unchanged.
- Reject missing selected audio versions before quality discovery or video download, for every dub, including previews and audio-only requests. Keep the GUI-selected language authoritative and preserve the legacy path when version metadata is absent.
- Support multiple `--dubLang` selections and `--allDubs` with Crunchyroll `-s`, using the same per-episode multi-audio flow as `--srz` while preserving season episode selection. HIDIVE selection remains unchanged.
- Add `--CC true/false` **(Crunchyroll only)** and `CC` config control for captions, enabled by default; clarify that `ccTag` changes their label. Keep regional English subtitle locales distinct when classifying signs.
- Save VTT-to-ASS conversions with the correct `.ass` filesystem path. Clean recorded chapter intermediates after successful subtitle-only downloads unless `--nocleanup`, preserving final subtitle files and explicit skip/failure behavior.
- Report missing requested dubs together by full language name. Accept spaces, commas and mixed separators in `--dubLang`; reject invalid CLI/config language tags together before provider requests.
- Require every explicitly requested `--dubLang` language before starting a multi-audio episode; let `--allDubs` download whatever dubs are available without failing for missing configured or expected languages. Preserve that distinction through CLI/config and GUI selection.
- Warn once for more than two explicitly selected dubs or any `--allDubs` request, using "Multi-stream discovery" wording. Keep the "Full stream discovery" warning for `--qall` **(Crunchyroll only)**, without duplication.
- Reuse the all-language discovery scheduler for multi-dub requests, including 700–1100 ms per-request pacing and explicit timer overrides, while retaining compact output and the selected-language source pool.
- Allow video-only downloads with `--noaudio` when the selected dub is unavailable, retaining subtitle and chapter processing without a misleading missing-language error.
- Build video comparison from exactly the selected audio languages, or from each episode’s available dubs with `--allDubs`; `--qall` **(Crunchyroll only)** overrides that scope to search all available languages. Keep requested audio independent of video selection and preserve timing checks, quality ranking and stable catalogue numbers.

## 2026-11-16

### Nightly Rev4: fork update notices

Implementation: [901f783](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/901f783802beeb057132d98c6d167f25576cc3c8).

- Notify source and packaged CLI users when the published Nightly release has a newer base version, or a higher revision at the same base version. Read the release’s immutable source metadata and preserve the fixed release URL.
- Honor `skipUpdate` and existing dry-run/status guards, check once before batches, and retain the daily successful-check cache. Fetch metadata only; preserve upstream’s updater code while preventing this fork from entering its installation path.
- Keep lookup failures nonfatal with a shared five-second request budget, and print the download link on a separate line indented by one tab.
- Remove the misleading hidden-quality footer from compact lists ([7259f2c](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/7259f2c0cf7f87e57ef6b732c50dc5752677a5d0)); preserve quality rows, selection markers and numbering.
- Focus the GitHub About description on CLI support while retaining the README’s GUI support statement.

### Nightly Rev3: discovery pacing and TSD recovery

Implementation: [f997444](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/f9974441993ea46106a1ec1329432c33967c6cbb).

- Pace every all-language discovery request with a fresh 600–999 ms delay. Keep normal selected-language batch pacing and exact fixed timer overrides, including zero, in both modes.
- Allow 180 seconds of active work for `--qall` **(Crunchyroll only)** discovery and update the existing status row after 90 seconds. Stop after cleanup when discovery or its next required wait cannot fit the budget.
- Keep recovery with `--tsd` **(Crunchyroll only)** within the affected complete acquisition group, without ordinary retry-tier delays for the same unresolved problem or replenished shared limits. Finish the whole clear and fresh verification before resuming; episode recovery accepts capacity below the account’s API-derived limit, while standalone reset still requires zero.
- Store the Nightly revision alongside the base version in package metadata. Show it in provider/GUI displays and use the exact released source’s revision for the rolling release title. Keep raw CLI version output, the release tag, URLs and assets compatible.
- Update the recovery and getting-started guides, fork maintenance notes, CLI help and regenerated reference.

## 2026-11-15

### Normal Nightly release and visible build targets

Commit: [8d33e89](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/8d33e89abf389c4bc3442136e8f513022c4b3f6a).

- Keep the same Nightly Fork page and tag as a normal Latest release while replacing its CLI assets.
- Name each architecture job with its Windows, macOS, Linux, and Alpine targets, and expose four packaging steps while retaining shared setup and caching.

### Service overview and manual Nightly releases

Commits: [df5309f](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/df5309f182abaed4844db025f1426f7f1e92886d), [347250e](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/347250e4fde96e9d59d8eff60756002e60aba8aa).

- Reorganize the README around Crunchyroll, HIDIVE, and ADN, with shared setup, compact service details, and fewer command blocks.
- Add main-only manual Nightly builds that can reuse passing source tests across documentation-only descendants while publishing the current commit. Changed source, build, workflow, test, or dependency inputs still need fresh Tests.
- Keep built and tested revisions distinct in artifact provenance. Block newer failed or pending attempts, detect reruns during proof selection, and recheck source proof and main before final publication.

### Fork CLI builds and rolling release

Commit: [26657a9](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/26657a9ee8e24d160fadbf3118d949c4ff0e08e1).

- Separate Tests from packaging, covering develop/main pushes, pull requests, and manual runs. Run all tracked source suites on Node 22 and 24, with shared type, documentation, and style checks. Documentation-only pushes and pull requests are skipped.
- Build eight CLI archives on two hosts after the exact current main revision passes Tests, reusing each host's preparation and verified runtime cache. GUI packaging is excluded.
- Replace one Nightly Fork release, validating all archives, checksums, and build provenance. Preserve interrupted drafts for retry and finish uploads before advancing the final tag and notes.
- Use Node 22 in macOS CLI packages for the Big Sur baseline; keep Node 24 for other targets and GUI packaging. The macOS x64 executable passed a clean-environment help check on Big Sur; hosted builds and other platforms remain to be verified.

### Crunchyroll video discovery and download previews

Commit: [1f915c4](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/1f915c446ed74b5e7681aa61012350bb7a369bf8).

- Discover available legacy video renditions alongside current manifests, including compatible same-episode language versions. Keep requested current audio, subtitles, and signs independent of the video choice.
- Check declared video timing before cross-language selection, with concise fallback notices and a timing-only override, subsequently named `--bypasssync` **(Crunchyroll only)**. Matching manifest timing does not guarantee identical edits or decoded synchronization.
- Add `--dry-run` previews for Crunchyroll, HIDIVE, and ADN, stopping before licenses, downloaded output, decryption, muxing, and completed-download history writes.
- Preserve bounded playback-session ownership and cleanup, full debug diagnostics, generated CLI documentation, and focused offline coverage. Legacy availability remains dependent on provider manifest families; this is not a guaranteed higher-bitrate fix.

Manifest research credits: [Yurasubs](https://github.com/Yurasubs/multi-downloader-nx/blob/ea46829974f78a8bcb8b5b5e07a3185ab6fb4916/crunchy.ts#L1558), [erolus77](https://github.com/erolus77/multi-downloader-nx-dots/blob/f35bebe26af0494dc679c5f66821f33b507a7304/crunchy.ts#L1551), [Croptix](https://github.com/stratumadev/croptix/issues/13), and [pcela](https://github.com/pcela/multi-downloader-nx/blob/ca99d707cd013d06eb426234c79deadb0d0be952/crunchy.ts#L1762).

### Crunchyroll quality display

Commits: [c262a81](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/c262a81b836ff94fe61458f0ab337739ab89ef60), [88554c8](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/88554c875b651566c1e179b896849e94ecc0679d), [8ac989e](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/8ac989ed797fa7b416f3da85192494a4b1a41109), [d752790](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/d7527906e893699bfdf1461d15c80ac04fa048b7), [69b3099](https://github.com/XxUnkn0wnxX/multi-downloader-nx/commit/69b3099042d8c938aa151fbcaa709b124830e4fd).

- Group video choices by resolution, ordered by dimensions and advertised bitrate, with continuous numbering and compact indentation. Use decimal `kb/s` (1,000 bits/s), `[Current M]` / `[Legacy M]`, and `[V:lang]` video-source labels.
- Mark the actual selection; fallback prints only discarded and re-selected rows with their original numbers and a short reason.
- Give audio its own `[A:lang]` labels, selection marker, and nested server line, removing the duplicate selected-audio summary. Audio selection remains independent of video.

[Back to fork builds and releases](README.md#fork-builds-and-releases)
