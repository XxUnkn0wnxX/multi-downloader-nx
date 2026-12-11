# 🎬 Anime Downloader NX

**AniDL** is a command-line downloader for Crunchyroll, HIDIVE and Animation Digital Network (ADN). You can search for a show, choose episodes, audio and subtitles, and save the result as MKV or MP4. Available titles and tracks depend on the service, region and account.

**[🚀 Get started with the CLI](GET-STARTED.md)** · [🔑 Sign in to a service](AUTHENTICATION.md)

**Browse** · [Setup](#setup) · [Services](#services) · [CLI options](ARGUMENTS.md) · [Changelog](CHANGELOG.md) · [Releases](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases) · [Issues](https://github.com/XxUnkn0wnxX/multi-downloader-nx/issues)

This fork follows [anidl/multi-downloader-nx](https://github.com/anidl/multi-downloader-nx). `main` is the stable branch. Changes on `develop` are available for testing before release. [Fork changes](fork-changes.md) · [🛠️ Developer guide](DEVELOPMENT.md)

[![Tests main](https://img.shields.io/github/actions/workflow/status/XxUnkn0wnxX/multi-downloader-nx/test.yml?branch=main&label=Tests%20main&style=flat-square)](https://github.com/XxUnkn0wnxX/multi-downloader-nx/actions/workflows/test.yml?query=branch%3Amain)
[![Tests develop](https://img.shields.io/github/actions/workflow/status/XxUnkn0wnxX/multi-downloader-nx/test.yml?branch=develop&label=Tests%20develop&style=flat-square)](https://github.com/XxUnkn0wnxX/multi-downloader-nx/actions/workflows/test.yml?query=branch%3Adevelop)
[![Discord](https://img.shields.io/discord/884479461997805568?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/qEpbWen5vq)

## Setup

Download the **Nightly Fork** CLI archive (ending in `-cli.7z`) for your operating system and processor, then extract the whole archive. Builds target Windows, macOS, Linux and Alpine on x64 and arm64. Each includes its Node.js runtime, so you do not need to install Node.js separately. The macOS package uses Node 22 for Big Sur compatibility, and the other packages use Node 24. [Download the Nightly CLI](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork)

Start with **Getting Started** to open a terminal, sign in and download a Crunchyroll episode. The guide covers the tools and commands for Windows, Linux and macOS. [Open the first-download walkthrough](GET-STARTED.md)

**Upgrading to a build with `anidl-data.zip`?** Move or link your existing settings, sign-ins, fonts and device files into a persistent data folder. Keep that folder across future updates. [Upgrade an existing installation](GET-STARTED.md#upgrade-an-existing-installation)

## Services

### Crunchyroll

Use `--service crunchy --device {type}` to sign in to Crunchyroll. Replace `{type}` with `androidtv` for Android TV, `android` for a phone or tablet, or `web` for browser sign-in. In Rev10, `--device web` and `--device web firefox` sign in with Firefox. Use `--device web chrome` to sign in with Chrome. For browser playback, use `--vstream web --astream web` with either saved profile. The phone and web sign-in windows are available from Rev9 and require a supported desktop session. Search for a show and choose episodes from a season. [Crunchyroll sign-in](AUTHENTICATION.md#crunchyroll) · [Stream selection](GET-STARTED.md#crunchyroll-streams-and-quality)

<details>
<summary><strong>Bitrate Q&amp;A</strong></summary>

| Series | Episode tested | Date checked (UTC) |
| --- | --- | --- |
| Sasaki and Peeps | [Season 2, episode 6 — Feast and Bonds](https://www.crunchyroll.com/watch/GE00328103ENUS/feast-and-bonds) | 25 November 2026 |

**Does the sign-in method change audio bitrate?** On this episode’s current stream, the browser cookie, Android phone and Android TV sign-ins all advertised the same audio bitrate for each dub. English and Japanese differed slightly.

**Can video bitrate differ?** Yes. Video bitrate can vary by dub and endpoint. On that episode, the Japanese dub offered a higher-bitrate video option than the tested English dub.

**Can I keep English audio and look for better video?** **(Crunchyroll only)** Yes. `--dubLang eng` keeps English audio, `--qall` checks video across all available dubs, and `-q 0` picks the best compatible stream it finds. To limit the comparison, pass extra languages, such as `--qall deu,jpn`, without adding audio tracks. This works for previews and downloads. Use `--qall` sparingly. The extra requests can trigger rate limits that interrupt normal viewing.

Replace `SEASON_ID` with your season ID to download episode 6 with English audio. Run the optional `--dry-run` command first if you want to inspect the choice.

**Windows (PowerShell; also works in Command Prompt)**

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 6 --dubLang eng --qall -q 0 --dry-run
.\aniDL.exe --service crunchy -s SEASON_ID -e 6 --dubLang eng --qall -q 0
```

**Linux and macOS**

```sh
./aniDL --service crunchy -s SEASON_ID -e 6 --dubLang eng --qall -q 0 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 6 --dubLang eng --qall -q 0
```

</details>

### HIDIVE

Use `--service hidive --auth` to sign in at the terminal. In Rev10, you can also sign in through an API window, a Web window (Firefox or Chrome), Android phone or Android TV. Streaming uses the API sign-in for both tracks by default. Android phone sign-in also supports offline downloads for eligible episodes. [HIDIVE sign-in](AUTHENTICATION.md#hidive-and-adn) · [Find and download a HIDIVE episode](GET-STARTED.md#hidive-streaming) · [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads)

### AnimationDigitalNetwork (ADN)

Use `--service adn --auth` and enter your username or email and password when prompted. Search the French catalog by default, or choose German (`--locale de`) or Polish (`--locale pl`). Select episodes by show ID. [ADN sign-in](AUTHENTICATION.md#hidive-and-adn)

## Find and download an episode

Search by title and use a season ID to select episodes. On HIDIVE, copy the number from an `[S.…]` result into `-s`. Use `--checklangs` on Crunchyroll or HIDIVE to inspect the available languages before choosing a dub or subtitle. [Crunchyroll walkthrough](GET-STARTED.md#find-and-download-one-episode) · [HIDIVE walkthrough](GET-STARTED.md#hidive-streaming) · [Check languages](GET-STARTED.md#check-audio-and-subtitle-languages)

The optional `--dry-run` flag shows the stream selection on all three services. It can contact the service for metadata and refresh your login. It stops before downloading media, subtitles or fonts, muxing the output or marking an episode as downloaded.

## CLI defaults

CLI flags can override settings saved for a service or shared across services. AniDL backs up and migrates flat defaults files on startup. Use `--home` or `ANIDL_HOME` to select a different data root. [Configure CLI defaults](GET-STARTED.md#set-defaults-and-output-paths)

## Build from source

For developers and advanced users, the [developer guide](DEVELOPMENT.md#build-from-source) explains how to run AniDL from a checkout and build the CLI locally.

## Fork builds and releases

Each CLI archive under **Assets** on the [Nightly Fork release](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork) has a matching `.sha256` file if you want to check the download. [Optional download verification](DEVELOPMENT.md#verify-a-downloaded-archive)

The release title shows the fork revision. To check your installed revision, look for the number after `Rev` in the AniDL startup banner. [Fork changelog](CHANGELOG.md)

## Fork update notices

Source and packaged CLI runs check for a newer published Nightly version at startup. The check reads GitHub release/package metadata and prints a download link; it does not install updates or download update packages. Successful lookups are cached for 24 hours, and a batch checks once before processing its episodes.

Use `--skipUpdate` or set `skipUpdate: true` under `global:` in the CLI defaults to disable the check. The code default is `false`. Dry runs and playback-status commands also skip it. A service command with `--update` prints the Nightly link and exits instead of installing anything. [CLI defaults and migration](GET-STARTED.md#set-defaults-and-output-paths)

For example, an installed Rev3 detecting published Rev4 prints:

<details>
<summary>Show an example update notice</summary>

```text
Fork update available: 5.8.8 (Nightly) [Rev3] -> 5.8.8 (Nightly) [Rev4]
	Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork
```

</details>

A newer base version takes precedence; Rev is compared only when the base version is equal. The check follows the completed release built from `main`, so an in-progress build does not create an early notice. [Fork update behavior](fork-changes.md#fork-update-notices)

## Legal warning

This application is not endorsed by or affiliated with _Crunchyroll_, _HIDIVE_ or _AnimationDigitalNetwork_. This application enables you to download videos for offline viewing which may be forbidden by law in your country. The usage of this application may also cause a violation of the _Terms of Service_ between you and the stream provider. This tool is not responsible for your actions; please make an informed decision before using this application.

Released under the [MIT license](https://github.com/XxUnkn0wnxX/multi-downloader-nx/blob/main/LICENSE.md). For an offline copy, open `docs/LICENSE.md` in the extracted archive.
