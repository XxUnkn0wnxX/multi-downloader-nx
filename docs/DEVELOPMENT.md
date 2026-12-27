# 🛠️ AniDL developer guide

Use this guide to build the CLI from source, check a change on `develop`, or publish the tested `main` revision. For the differences from upstream and why they matter, see [Fork changes](fork-changes.md). For a packaged CLI, start with [Getting started](GET-STARTED.md).

## Provider maintenance scope

Current fork maintenance covers Crunchyroll and HIDIVE. Preserve existing Animation Digital Network (ADN) behavior when changing shared code. ADN-specific fixes, enhancements and tuning are outside the current scope.

## Build from source

- **Guided setup (recommended)** — Use the [build script for your system](#build-or-rebuild-the-cli). It checks for missing tools, asks before installing them and builds a package for your computer.
- **Manual setup** — If you manage your own tools and updates, [build a package manually](#build-manually-without-pulling) or [run the CLI with Node.js](#run-from-source-or-compile-locally). Both options use your current files without pulling updates.

All source builds require [Node.js](https://nodejs.org/) 22.19.0 or newer and [pnpm](https://pnpm.io/installation) 10 or newer.

### Get the source

If you already have the source, open a terminal in the folder containing `pnpm-lock.yaml`. Otherwise, choose one of these options.

- **Without Git** — Open the [develop branch](https://github.com/XxUnkn0wnxX/multi-downloader-nx/tree/develop), select **Code → Download ZIP** and extract it. Open a terminal in the extracted folder containing `pnpm-lock.yaml`.
- **With Git** — Run one of the HTTPS or SSH commands below, then run `cd multi-downloader-nx`. A clone lets the build script check for updates.

To work on your own fork, replace `YOURNAME` with its GitHub owner. When creating your fork on GitHub, leave **Copy the main branch only** unchecked so it includes `develop`.

<details>
<summary>Clone using HTTPS</summary>

Clone this fork:

```sh
git clone --branch develop https://github.com/XxUnkn0wnxX/multi-downloader-nx.git
```

Or clone your own fork:

```sh
git clone --branch develop https://github.com/YOURNAME/multi-downloader-nx.git
```

</details>

<details>
<summary>Clone using SSH</summary>

Use an SSH key configured for GitHub. [SSH setup guide](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/about-ssh)

Clone this fork:

```sh
git clone --branch develop git@github.com:XxUnkn0wnxX/multi-downloader-nx.git
```

Or clone your own fork:

```sh
git clone --branch develop git@github.com:YOURNAME/multi-downloader-nx.git
```

</details>

### Build or rebuild the CLI

Run the command for your system from the [source folder](#get-the-source). Choose **Build a package** for a standalone copy of AniDL or **Compile only** to run the CLI with Node.js. On Windows you can also double-click `dev-build-windows.cmd` to build a package in Command Prompt. No PowerShell policy change is needed.

**Both modes can update a Git clone.** If your branch tracks a remote branch and you have no local changes, the script tries to update it before building. A ZIP build uses the files you extracted. To build a clone without pulling updates, use [manual setup](#build-manually-without-pulling).

**Rebuilding?** Close any programs running from `lib/` before repeating the same command. Each run replaces generated files and previous packages in that checkout, keeping `lib/.AniDL/`. Move anything else you want to keep out of `lib/` first.

| System | Build a package | Compile only (no 7-Zip) |
| --- | --- | --- |
| Windows | `.\dev-build-windows.cmd` | `.\dev-build-windows.cmd --local` |
| macOS | `zsh dev-build-macos.zsh` | `zsh dev-build-macos.zsh --local` |
| Linux | `sh dev-build-linux.sh` | `sh dev-build-linux.sh --local` |

**When the script asks to install a tool**

Read the tool name or command shown. Choose **Yes** to let the script install that tool. Choose **No** if you’re unsure or want to install it yourself. Answer each prompt separately.

| System and prompt | Yes, install | No, skip |
| --- | --- | --- |
| Windows `[Y,N]?` | Press **Y** once. | Press **N** once. |
| macOS or Linux `[y/N]` | Type **y** and press **Enter**. | Type **n** and press **Enter**, or just press **Enter**. |

On Windows, the script accepts your choice immediately. You don’t need to press **Enter**.

If you choose **No** or the script can’t install a tool, follow the guidance for that tool.

- **Git** — The build continues with your local files and skips updates.
- **Node.js or pnpm** — The build stops. Install the [required version](#build-from-source) and rerun the same command.
- **7-Zip** — Packaging stops. Install [7-Zip](https://www.7-zip.org/download.html) and try again, or use `--local` to compile without packaging.

**After the build**

- **Package** — The default command (also `--package`) creates an unpacked folder, a `.7z` archive and a `.7z.sha256` checksum in `lib/_builds/` for x64 or ARM64. Open the unpacked folder and start at [step 3 of Open AniDL](GET-STARTED.md#open-anidl). Keep the executable with its companion files.
- **Compile only** — After `--local`, run `node --version` in your terminal, then `node lib/index.js --version`. The launcher's PATH changes end when it exits. If Node is missing or older than 22.19.0, reopen the terminal or use the full path to the supported Node executable. With Homebrew's `node@22`, run `"$(brew --prefix node@22)/bin/node" lib/index.js --version`.

<details>
<summary>How the scripts update the source and install tools</summary>

Both `--package` and `--local` try a fast-forward pull from the current branch’s upstream before installing locked dependencies. The scripts skip the pull for a source ZIP, local changes, missing Git, a detached HEAD or a branch without an upstream. A failed pull stops the build. The scripts never switch branches, reset or stash.

The scripts can use WinGet, Homebrew or a supported Linux package manager. They can install pnpm with npm under `.tmp/build-tools/`. CI and redirected runs skip prompts. The scripts leave your shell settings alone. Use `--help` to see the options without building.

</details>

#### Build manually without pulling

Start in the [source folder](#get-the-source) with the [required Node.js and pnpm versions](#build-from-source). If you only need to compile, follow the [local compilation steps](#run-from-source-or-compile-locally) instead.

Packaging also requires [7-Zip](https://www.7-zip.org/download.html). Windows checks PATH and standard installation folders for `7z.exe`. On macOS and Linux, put `7z` or `7zz` on PATH. Install it before unattended builds, which cannot prompt.

Run these commands from the source root for Windows x64. Substitute your target, such as `build-windows-arm64-cli`, `build-macos-arm64-cli`, `build-linux-x64-cli` or `build-alpine-x64-cli`. Packaging already runs its own prebuild.

```sh
pnpm install --frozen-lockfile
pnpm run build-windows-x64-cli
```

After the build, open the unpacked folder in `lib/_builds/` and continue with [step 3 of Open AniDL](GET-STARTED.md#open-anidl).

<details>
<summary>Troubleshoot setup, compilation or packaging</summary>

- **No update or failed pull.** Check `git status` and `git branch -vv`. Install [Git](https://git-scm.com/) if needed. Resolve any divergence yourself or use the manual build above.
- **Missing or old tools.** Check `node --version` and `pnpm --version` in a new terminal. If PowerShell blocks a `.ps1` script, use Command Prompt or the installed `.cmd` shims throughout, including `pnpm.cmd install --frozen-lockfile` and `pnpm.cmd exec tsc --version`. To install pnpm only in this checkout from PowerShell, run the commands below.

  ```powershell
  npm.cmd install --prefix .tmp\build-tools --no-save --no-package-lock --no-fund --no-audit pnpm@12.31.0
  $env:Path = "$PWD\.tmp\build-tools\node_modules\.bin;$env:Path"
  pnpm.cmd --version
  ```

- **`MODULE_NOT_FOUND` for `@typescript\native\bin\tsc`.** Check `pnpm exec tsc --version`. If that fails, reinstall locked dependencies including dev dependencies. If only `npx tsc` fails on an older checkout, update it or change `exec('npx tsc')` in `tsc.ts` to `exec('pnpm exec tsc')`. There is no need to downgrade npm.
- **Missing 7-Zip or `spawnSync 7z ENOENT`.** The packaging prebuild checks before cleaning `lib/`. On macOS or Linux, put `7z` or `7zz` on PATH. On Windows it also checks standard install folders. Use the [7-Zip installer](https://www.7-zip.org/download.html) or `winget install --id 7zip.7zip --exact --source winget --no-upgrade`. For an older checkout or custom installation, adjust the folder below and retry from the same PowerShell window.

  ```powershell
  $env:Path = "$env:ProgramFiles\7-Zip;$env:Path"
  7z.exe i
  pnpm.cmd run build-windows-x64-cli
  ```

- **Files still in use.** Close AniDL and any terminals or file managers using the output folder, then retry. The build already retries cleanup if desktop metadata reappears.
- **First sign-in fails during extraction from PowerShell 7.** Rebuild with the current source. Older builds can load an incompatible archive module. For those builds, open Command Prompt from Start and launch AniDL there. Leave the execution policy unchanged.

</details>

### Run from source or compile locally

Check the [Node.js and pnpm requirements](#build-from-source), then install dependencies from the [source folder](#get-the-source). Both options below use the files on disk without pulling updates or requiring 7-Zip.

```sh
pnpm install --frozen-lockfile
```

<details>
<summary>Run directly from source and open CLI help</summary>

```sh
pnpm exec tsx index.ts --help
```

</details>

To compile and run the CLI locally, start from the repository root. `pnpm run prebuild-cli` replaces the generated files in `lib/` and preserves `lib/.AniDL/`. Before rebuilding an older checkout, copy any settings, downloads or [device files](../widevine/README.md) still stored elsewhere under `lib/` into the matching folders in your data root.

<details>
<summary>Compile and run the CLI</summary>

```sh
pnpm run prebuild-cli
node lib/index.js --help
```

</details>

The CLI build copies the public guides from `docs/` into `lib/docs/`. The TypeScript compiler used by the pre-commit hook only emits code. If you changed CLI options, [regenerate the CLI reference](#update-the-cli-docs) before rebuilding.

On supported platforms, `pnpm run prebuild-cli` stages the verified Crunchyroll Electron ZIP directly in `lib/`. Local builds reuse verified downloads from `.tmp/electron-archives/` in the checkout. Set `ANIDL_CRUNCHY_ARCHIVE_CACHE` to an absolute path to share that build cache. The `build-*-cli` scripts stage the target ZIP directly in the package destination; the ZIP is separate from the extracted runtime in `electron-runtime/`. Alpine packages have no desktop sign-in archive.

For first-time sign-in on Windows, we use the built-in ZIP support in Windows PowerShell 5.0 or newer (`Expand-Archive`). macOS uses `/usr/bin/ditto`, and glibc Linux uses `unzip` from `PATH`.

### AniDL data layout

The CLI checks `--home`, then `ANIDL_HOME`, then legacy `contentDirectory`. The GUI and the CLI’s version and home queries start with `ANIDL_HOME`. With no override, the data root depends on how you launch AniDL. [Choose a home or migrate existing files](GET-STARTED.md#configuration-folder)

| Launch | Default data root |
| --- | --- |
| Packaged release | `~/.AniDL/` on macOS and Linux, or `%APPDATA%\AniDL\` on Windows |
| `pnpm exec tsx index.ts` | `.AniDL/` beside `index.ts` |
| `node lib/index.js` | `lib/.AniDL/` beside the compiled entry point |

<details>
<summary>Show the release, developer build and persistent folder trees</summary>

```text
Extracted release/
├── aniDL or aniDL.exe
├── anidl-data.zip              # Starter configuration, fonts and folder structure
├── electron-v*.zip             # Desktop sign-in runtime on supported platforms
├── electron-runtime/           # Created on first real desktop sign-in
├── crunchyroll-phone-signin.cjs
├── hidive-api-signin.cjs
├── hidive-web-signin.cjs
├── open-powershell-here.bat    # Windows PowerShell
├── open-here-macos.command     # Opens Terminal from Finder
├── open-here-linux.sh          # Shared Linux and macOS shell launcher
├── docs/
├── fonts/                      # Font guide and licenses
└── widevine/                   # CDM setup guide

Developer lib/
├── index.js
├── modules/
├── node_modules/
├── config-defaults/            # YAML and bundled font templates
├── electron-v*.zip             # On supported local CLI builds
├── electron-runtime/           # Created on first real desktop sign-in
├── *-signin.cjs
├── open-powershell-here.bat    # Windows PowerShell
├── open-here-macos.command     # Opens Terminal from Finder
├── open-here-linux.sh          # Shared Linux and macOS shell launcher
├── docs/                       # Public guides and CLI reference
└── .AniDL/                     # Local developer data, initialized at startup

AniDL data root/                # Launch-specific default or override
├── config/                     # Defaults, sign-ins, cache and archive
│   ├── cli-defaults.yml
│   ├── bin-path.yml
│   ├── dir-path.yml
│   └── gui.yml
├── widevine/                   # Your Widevine device files
├── playready/                  # Your PlayReady device files
├── fonts/                      # Bundled and additional subtitle fonts
├── videos/                     # Default download destination
├── logs/
├── instances/                  # One active CLI process per service in this root
└── bin/                        # Optional executable tools
```

</details>

Every valid CLI command prepares the data root. Use `--show-home` to print its absolute path or `--open-home` to open it. Version and home queries accept only a named `--service <name>` prefix and one `--debug`, both optional. These queries honor `ANIDL_HOME` and run without taking a service lock or loading CLI defaults. Setup notices and debug output go to stderr so scripts can read the result from stdout.

All three launch modes restore missing starter settings and bundled fonts while preserving existing files. The packaged executable reads the adjacent `anidl-data.zip`. A compiled checkout uses `lib/config-defaults/`. Direct TypeScript uses `config-defaults/config/` and `fonts/` in the checkout. Those checkout templates also work after a plain `pnpm exec tsc`. A compiled GUI uses its staged frontend first and can also serve the checkout’s existing `gui/react/build/`.

The packager stores starter ZIP entries without compression. AniDL reads those directly and validates each requested file’s size and CRC before publishing starter files. For compressed starter entries it warns and calls Windows PowerShell or system `unzip` on macOS and Linux.

If an older compiled build linked its default to the OS data folder, its first launch with the new layout replaces that link with a local directory. Existing settings and sign-ins stay in the OS profile. To use that profile for the CLI and GUI, set `ANIDL_HOME` to its path. For a single service command or help page, you can pass `--home <path>` instead.

AniDL checks both `cli-defaults.yml` and `cli-defaults.user.yml` in the active root’s `config/` folder when you open general or service help, run a service command or use `--update`. AniDL backs up each valid, nonempty flat file before migrating its settings into provider groups. It saves an exact copy beside the resolved file with the suffix `.legacy.bak`. If that name is taken, it tries `.legacy.1.bak`, `.legacy.2.bak` and so on.

To test migration in isolation, put a copy of the flat file in `<test-folder>/config/` and run `pnpm exec tsx index.ts --home "<test-folder>" --help` from the source folder. Replace `<test-folder>` with the path to your test folder. [Config and migration guide](GET-STARTED.md#set-defaults-and-output-paths)

Use `pnpm exec tsx index.ts` or `node lib/index.js` in place of `aniDL.exe` or `./aniDL` in the user guides. Keep the same service and options. Platform-specific packaging commands are listed in [package.json](../package.json).

## Check a change

The fork’s release target is the CLI. When a shared change touches GUI code, run focused compatibility fixtures for the affected call paths. Full desktop GUI testing is outside this fork’s release scope.

For build changes, run `node tests/archive-staging.mjs` and `node tests/build-tools.mjs`. Exercise the launchers with `node tests/windows-build.mjs` on Windows or `node tests/unix-build.mjs` on macOS and Linux. These tests simulate Git and pnpm commands.

Run the test that covers the behavior you changed. The Crunchyroll maintenance notes cover the Android callback, TV approval, web sign-in window and cookie imports. For aria2c selection, segment ordering and resume checks, run `node tests/aria2-download.mjs`. [Sign-in maintenance notes](CRUNCHYROLL-AUTH.md) · [aria2c tests](../tests/aria2-download.mjs)

For [Crunchyroll quality selection](QOL.md#how-anidl-chooses-crunchyroll-video-quality), run the [video catalogue](../tests/crunchy-video-catalog.mjs) and [global video](../tests/crunchy-global-video.mjs) fixtures. Check the selected row, timing warnings and track ownership in both preview and download. For changes to muxing, run the [merger fixture](../tests/merger-result.mjs) with FFmpeg, ffprobe and MKVmerge on `PATH`. It checks the output packets and subtitle cues with `--syncTiming` off and on. Missing tools produce an explicit skip.

For HIDIVE playback changes, run `node tests/dry-run.mjs`. It covers V5 streaming, same-session V4 fallback, mixed video and audio sessions, and Android phone offline preview and transfer. Session recovery and Crunchyroll offline licensing have separate fixtures. [Provider playback tests](../tests/dry-run.mjs) · [HIDIVE session recovery tests](../tests/hidive-key-diagnostics.mjs) · [Crunchyroll offline license tests](../tests/crunchy-offline-license.mjs)

To check types, lint and formatting locally, run the same commands as CI.

<details>
<summary>Run local type, lint and formatting checks</summary>

```sh
pnpm exec tsc --noEmit
pnpm run eslint
pnpm run prettier
```

</details>

On pushes and pull requests targeting `develop` or `main`, the [Tests workflow](../.github/workflows/test.yml) runs every tracked `tests/*.mjs` suite on Linux with Node 22 and Node 24, including data recovery. The Node 24 job shares one dependency installation for types, source tests, the generated CLI reference, lint and formatting.

On Windows, both Node versions test the launcher, 7-Zip discovery and archive staging, then compile the CLI and run `--version`. These checks skip the Electron download and full packaging.

The workflow skips changes confined to Markdown, `docs/` or standalone maintenance tools. Changes to either build helper in `tools/` still trigger Tests. Run tests for standalone maintenance utilities locally.

If GitHub prompts you on a new fork, enable workflows in its **Actions** tab first. To run the workflows below from a terminal, install the [GitHub CLI (`gh`)](https://cli.github.com/) and sign in with `gh auth login`. Replace `YOURNAME` in the commands with the GitHub user or organization that owns your fork.

For additional checks, open **Actions → Developer tests → Run workflow** in your fork and select `develop`. This manual workflow tests data recovery on macOS (Node 22) and Windows (Node 24). It also runs all Linux source tests and the focused Windows build checks on Node 26. These optional checks do not count as release proof. [Developer tests workflow](../.github/workflows/developer-tests.yml)

<details>
<summary>Run Developer tests using GitHub CLI</summary>

```sh
gh workflow run developer-tests.yml --repo YOURNAME/multi-downloader-nx --ref develop
```

</details>

For a control build, open **Actions → Tests → Run workflow** in your fork, select the branch, and pick one **Optional CLI package**. All package targets are available on `develop` and `main`; on other branches, only `windows-x64` is available. After the tests pass, download the ZIP under **Artifacts** within 14 days. Extract the ZIP, then the `.7z` inside.

For Windows x64, the archive is available as soon as the build uploads it. Check the following **Test packaged Windows sign-in** job for the result on Windows. It opens the Android and web sign-in windows on an exFAT volume with synthetic inputs and checks first-use extraction and runtime reuse. Account sign-in and a full episode download require separate verification.

GitHub requires sign-in to download an Actions artifact. For a public run, testers can replace `github.com` in the run URL with `nightly.link` to download it without an account. [GitHub artifact access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts) · [nightly.link](https://nightly.link/)

Leave **Optional CLI package** at `none` for tests only. A passing ordinary run on `main` can trigger [Nightly publication](#publish-a-nightly-release).

To request a CLI package for your current branch, push the commit you want to test, then replace `TARGET` with a supported package target.

<details>
<summary>Show the generic GitHub CLI command</summary>

```sh
gh workflow run test.yml --repo YOURNAME/multi-downloader-nx --ref "$(git branch --show-current)" -f cli_target=TARGET
```

</details>

Package targets: `windows-x64`, `windows-arm64`, `macos-x64`, `macos-arm64`, `linux-x64`, `linux-arm64`, `alpine-x64`, `alpine-arm64`.

<details>
<summary>Example for this fork (Windows x64)</summary>

```sh
gh workflow run test.yml --repo XxUnkn0wnxX/multi-downloader-nx --ref "$(git branch --show-current)" -f cli_target=windows-x64
```

</details>

### Bundled sign-in settings

Match the setting named in the warning to the sign-in method.

| Sign-in method | Setting named in the warning |
| --- | --- |
| Crunchyroll Android phone | `phone_client_id` and `phone_client_secret` |
| Crunchyroll Android TV or native client | `basic_auth_token` |
| Crunchyroll browser cookie | `web_basic_auth_token` |
| HIDIVE API or Web | `hd_new_apiKey` |
| HIDIVE Android phone | `hd_android_apiKey` |
| HIDIVE Android TV | `hd_androidtv_apiKey` |

Crunchyroll reports `invalid_client` for a rejected app client. HIDIVE can report `invalid_api_key`. A plain HTTP 401 can also mean an expired login. Report the service, setting names and stage that failed. Keep the values private. [Crunchyroll sign-in maintenance notes](CRUNCHYROLL-AUTH.md)

HIDIVE API bases, app keys, versions and native User-Agents are defined in the [provider settings](../modules/module.api-urls.ts). The [HIDIVE provider](../hidive.ts) appends the request paths. API, phone and TV renew at `POST /api/v2/token/refresh` on their configured host. Web uses `GET /api/v1/init/`. The TV approval page and notification host are defined in the [TV activation client](../modules/module.hidive-tv-auth.ts).

### Provider endpoint research

The fork guide documents the active Crunchyroll origins and transport rules. The alternative endpoint reference lists routes under consideration. [Crunchyroll API origins](fork-changes.md#crunchyroll-api-origins-and-browse) · [Alternative provider endpoints](ALTERNATIVE-ENDPOINTS.md)

For each new Crunchyroll playback route or browser profile, verify which formats it returns for video and audio. DASH is a preference on the current routes. When the response contains supported HLS, use the returned playlist and keep the track bound to its original session. The fallback itself needs no second format probe. A normal download can still reacquire its own playback lease and fetch the selected media playlists. [DASH preference and HLS fallback](fork-changes.md#dash-preference-and-hls-fallback)

Pair a dry run with a normal-download fixture using the same quality and audio settings. Check the selected segment URLs at the downloader, track order at muxing, and cleanup on failure. Exercise both mixed directions when a route can supply either track. The native transfer fixture also checks the bytes written for identity AES-128. [Manifest and mixed-track fixtures](../tests/crunchy-manifests.mjs) · [Global selection and offline fixtures](../tests/crunchy-global-video.mjs) · [Segment downloader fixtures](../tests/aria2-download.mjs)

For the external decryption step, run `node --test tests/crunchy-decrypt-tools.mjs` with FFmpeg, Shaka Packager and Bento4’s `mp4decrypt` on PATH. The test generates one second of synthetic video and audio, encrypts each track with a fixture key, and compares the decoded SHA-256 hashes from both decrypters with the clear tracks. Missing tools are reported as skips. [Decrypter fixture](../tests/crunchy-decrypt-tools.mjs)

## Update the CLI docs

Edit the README, getting-started guide and sign-in guide directly. Link cropped CLI screenshots from `imgs/cli/` relative to the guide. Use relative links for repository files and keep upstream issue and commit links pointed at upstream.

The CLI reference is generated. Edit the option definitions or generator, then regenerate the reference from the repository root. [CLI options](../modules/module.args.ts) · [Documentation generator](../modules/build-docs.ts)

<details>
<summary>Regenerate the CLI reference</summary>

```sh
pnpm run docs
```

</details>

Review and stage the updated [CLI reference](ARGUMENTS.md) with its inputs. Run the generator again and check that the second run produces no further changes.

<details>
<summary>Verify repeated generation</summary>

```sh
pnpm run docs
git diff --exit-code -- docs/ARGUMENTS.md
```

</details>

## Branches and upstream changes

| Branch on the fork | What belongs there |
| --- | --- |
| `develop` | Fork development, reviewed upstream adaptations and local test builds. |
| `main` | Stable default branch. Fast-forward it to a reviewed `develop` revision after Tests passes. |
| `master-upstream` | Exact mirror of `upstream/master`. Sync it independently and push it to `origin/master-upstream`. |

Each local branch tracks its namesake on `origin`. Keep these three branches on the fork. Other upstream branches can stay on the upstream remote. Syncing the exact mirror is a separate operation and needs no integration plan. The [fork changes](fork-changes.md) record is tracked on `develop` and `main`.

Use these steps when bringing upstream work into the fork.

1. Record the fork baseline and upstream target commits before the review. Compare the incoming changes with the active [fork changes](fork-changes.md), including dependency resolution and shared files.
2. Plan which changes to adopt, which need adaptation, and which to leave out until conflicts are resolved. Include affected providers, CLI and GUI paths, Big Sur compatibility, validation, docs, rollback and decisions that need review.
3. Check the final diff and record what was adopted, adapted, excluded or retired. When upstream replaces a fork change, verify equivalent behavior and dependency versions, then record the upstream commit and evidence before removing redundant fork code. Keep unresolved changes listed as active.

## Verify a downloaded archive

Download the CLI archive and its matching `.sha256` file from the release you want to verify (for example, [this fork’s Nightly Fork release](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork)) into the same folder. Open a terminal in that folder. Replace `FILE.7z` with the exact archive filename in the commands below.

Compare the calculated SHA-256 hash with the first value in the matching `.sha256` file. Rev10 packages and newer also include the archive filename in the checksum file, allowing the automatic checks on macOS and Linux below. If the values do not match or an automatic check fails, do not use the archive; download it again.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
Get-FileHash -Algorithm SHA256 ".\FILE.7z"
```

Compare the displayed `Hash` value with the checksum file.

</details>

<details>
<summary>🍎 macOS — Terminal</summary>

```sh
shasum -a 256 "FILE.7z"
```

For Rev10 or newer, you can verify the match automatically instead:

```sh
shasum -a 256 -c "FILE.7z.sha256"
```

</details>

<details>
<summary>🐧 Linux — Terminal</summary>

```sh
sha256sum "FILE.7z"
```

For Rev10 or newer, you can verify the match automatically instead:

```sh
sha256sum -c "FILE.7z.sha256"
```

</details>

## Publish a Nightly release

Set `fork.revision` in the root manifest for the next fork revision. Keep that number through fixes and rebuilds on `develop` until it is promoted. Regenerate the CLI reference after changing the revision. A manifest change requires fresh Tests. [Revision metadata](fork-changes.md#nightly-revision-metadata)

Once an ordinary **Tests** run passes on the current `main` revision, **Nightly Fork** builds and publishes that revision automatically. To start a release manually in a fork you maintain, open **Actions → Nightly Fork → Run workflow**, choose `main`, then select **Run workflow**. [Nightly Fork workflow](../.github/workflows/release-matrix.yml)

**Which Tests run counts?** The workflow accepts successful **Tests** runs from pushes to `main` and ordinary manual runs on `main` in the same repository. Runs named **Control build** are excluded from both automatic publication and release verification. A manual release can reuse a passing ancestor when the entire diff is limited to documentation, the release controller or its focused test. Validate controller changes locally first. Application code, dependencies, workflows, build tooling and other tests require fresh passing Tests. A newer applicable failure or unfinished run blocks release. [Release controller](../.github/scripts/fork-release.mjs) · [Release tests](../tests/fork-release.mjs)

**How do I verify the release?** Follow the x64 and arm64 build jobs, then the publisher. In your repository, open the **Latest** release at the fixed `nightly-fork` tag. Check the revision in the title, the built and tested commits in the notes, and the eight CLI archives with matching SHA-256 files under **Assets**. GitHub also supplies source archives. [Example: this fork’s Nightly Fork release](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork)

<details>
<summary>Build provenance, caching and publication recovery</summary>

- **Source selection.** The controller comes from the default branch. Each build checks out the exact target commit, including its docs. The workflow checks that it is still current before preparation and publication, and records both commits, the Tests run ID and attempt, and each host’s build attempt. It rejects incomplete comparison data or ambiguous ancestry and checks for newer applicable Tests before publishing. Only the gate and publisher need Actions read access for these lookups.
- **Build hosts.** Ubuntu builds x64 and macOS builds arm64. Each installs the frozen lockfile and prepares the CLI once, then packages Windows, macOS, Linux static and Alpine sequentially. Each Windows, macOS and Linux static release archive includes one Electron ZIP for its target at the package root; extraction places its executable in the neighboring `electron-runtime/` folder. Both Mac packages use the Big Sur-compatible Electron pin. The macOS CLI uses Node 22 for Big Sur and the other targets use Node 24. Local macOS x64 startup and help were verified on Big Sur. Other targets need their own runtime checks. [Pinned runtimes](../modules/crunchyroll-signin-runtimes.json)
- **Caches.** Workflows share pnpm's lockfile-keyed download cache where GitHub's branch and platform scope permits. Control builds save verified target-specific `pkg` runtimes on a cache miss and can reuse the compatible full release runtime cache; release builds can seed their full cache from a matching target cache. Electron ZIPs use the pinned runtime manifest and architecture: control builds keep smaller target-specific caches, and release builds can use compatible target caches to seed their full cache. Each Electron ZIP is SHA-256-verified before use. Builds still install from the frozen lockfile and validate outputs on both cache hits and misses.
- **Publication.** The publisher validates the target manifest, provenance and all sixteen asset files before replacing the previous release with a fresh draft. After upload it rechecks Tests and current `main`, advances the fixed tag and marks the release **Latest**. The title uses the target’s fork revision. Notes link to the changelog at that commit and identify the tested source separately.
- **Failed publication.** Replacing the release page is a multi-step operation. If upload fails after the previous page was removed, the new draft stays unpublished. Rerun the workflow while the source is still current. The retry replaces the draft and can reuse retained build artifacts from a successful host. If GitHub rejects a tag update because workflow definitions differ from the default branch, review those definitions and the reported permissions before retrying.

</details>

<details>
<summary>⭐ TODO: Maintenance tools</summary>

The planned maintenance tool in [`tools/`](../tools/) is the fork’s own dedicated Python-based APK decompiler for Crunchyroll and HIDIVE. It will inspect official app builds and automatically identify changes to bundled authentication and app-key settings in [module.api-urls.ts](../modules/module.api-urls.ts). Its scope is client settings, not API endpoint URLs.

| Service and client | Settings | Comparison source |
| --- | --- | --- |
| Crunchyroll native / Android TV | `basic_auth_token` | Android TV client |
| Crunchyroll Android phone | `phone_client_id`, `phone_client_secret` | Android phone client |
| Crunchyroll Web | `web_basic_auth_token` | Web client |
| HIDIVE legacy | `hd_apikey` | Historical client, when available |
| HIDIVE API/Web | `hd_new_apiKey` | HIDIVE web client |
| HIDIVE Android phone | `hd_android_apiKey` | Android phone app |
| HIDIVE Android TV | `hd_androidtv_apiKey`, `hd_androidtv_subscribeKey` | Android TV app |

Track each setting against its own client. The HIDIVE subscription key is separate from its API keys. Web-only and legacy settings may require separate source evidence.

- Optionally download the latest available official APK with `--dl`, or reuse a cached APK for the selected client.
- Report candidate client-setting changes for review, retaining an append-only local comparison history by app version/build without duplicate entries. Keep work folders ignored and exclude account/session tokens and DRM decryption material.
- Provide `--help`, a shared Python environment, dedicated docs and local-only tests.

The folder, ignore rules and separation from application checks/builds are prepared; the scripts are not implemented yet.

</details>

<details>
<summary>⭐ TODO: Code cleanup and shared CLI options</summary>

See the [draft cleanup outline](../todo/CODE-CLEANUP.md) for ideas on splitting up the download flow, sharing options across services and retiring redundant flags.

</details>

<details>
<summary>⭐ TODO: Desktop GUI rework (very low priority)</summary>

See the [rough GUI rework outline](../todo/GUI-REWORK.md) for the deferred desktop launch, packaging and shared data-root ideas. This is not part of the current CLI release scope.

</details>

[Back to the project README](README.md#build-from-source) · [Fork changes](fork-changes.md) · [Changelog](CHANGELOG.md)
