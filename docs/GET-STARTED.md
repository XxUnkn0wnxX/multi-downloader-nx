# 🚀 Getting started with the AniDL CLI

[🏠 README](README.md) · [🔑 Sign in to a service](AUTHENTICATION.md) · [CLI reference](ARGUMENTS.md)

[Open AniDL in a terminal](#open-anidl) and follow the [sign-in guide](AUTHENTICATION.md) for your service. Then return here for [Crunchyroll](#find-and-download-one-episode), [HIDIVE streaming](#hidive-streaming) or [HIDIVE offline downloads](#hidive-offline-downloads). Both services let you preview a selection with `--dry-run`.

[💻 Open AniDL](#open-anidl) · [🧰 Download tools](#download-tools) · [🔑 Choose your sign-in](#choose-your-sign-in) · [📥 Find and download an episode](#find-and-download-one-episode) · [🛠️ Troubleshooting](#troubleshooting)

## Open AniDL

1. Download the **CLI** archive for your computer from the [Nightly Fork release](https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork). Look for a filename ending in `-cli.7z`.

   - **Windows** — Choose `windows-x64` for Intel or AMD, or `windows-arm64` for an ARM-based PC.
   - **Linux** — Choose `linux-x64` or `linux-arm64` to match your processor. For Alpine Linux, choose the matching `alpine` archive.
   - **macOS** — Choose `macos-arm64` for Apple silicon or `macos-x64` for Intel. You can check under **Apple menu → About This Mac**.

   The `.7z` archive is the file you need to install AniDL. The matching `.sha256` file is for checking the download. [Optional download verification](DEVELOPMENT.md#verify-a-downloaded-archive)

2. Extract the archive into a folder you can find again. Keep the executable and accompanying files together. Releases that include `anidl-data.zip` use the persistent data layout described below. If you have existing settings or sign-ins, follow the [upgrade steps](#upgrade-an-existing-installation).
3. Open a terminal in the extracted folder using the launcher for your system.

   - **Windows** — Double-click `open-powershell-here.bat`, or run `.\open-powershell-here.bat` from PowerShell. Older archives used `powershell-here.bat` or `cmd-here.bat`.
   - **macOS** — Double-click `open-here-macos.command` in Finder, or run `./open-here-macos.command` from Terminal. The wrapper uses the same shell script as Linux.
   - **Linux** — Run `./open-here-linux.sh` from a terminal in the extracted folder. You can also launch it from a file manager that supports running scripts.

   If your archive has no launcher for your system, open a terminal and use `cd` to enter the extracted folder.
4. Choose the command for your computer. Windows PowerShell uses `.\aniDL.exe` (the same command works in Command Prompt). On Linux and macOS, `./aniDL` runs the executable in the current folder. The command below lists the Crunchyroll options.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --help
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --help
```

</details>

Use `--help` for shared options, `--version` or `-v` for the version, release channel and fork revision, and `--debug` for Node.js and platform details. Add `--debug` to `--version` to send those details to stderr. These commands, `--update` and the [home commands](#configuration-folder) work without a service. To see the options for one service, run `--service crunchy --help` or `--service hidive --help`.

Keep this terminal open for the commands below. Each data root allows one CLI command per service at a time. For example, you can use HIDIVE while a Crunchyroll download is running. If AniDL says the service is already in use, wait for its command to finish or press Ctrl-C in that terminal.

If the command cannot be found, check that the terminal is in the folder containing the executable. If Linux or macOS reports “Permission denied” for `aniDL`, run `chmod +x ./aniDL`. For the launcher, run `chmod +x ./open-here-linux.sh` on Linux or `chmod +x ./open-here-macos.command ./open-here-linux.sh` on macOS, then try again.

These examples use the standalone CLI. If you run AniDL from a checkout, follow the [developer guide's build and run steps](DEVELOPMENT.md#build-from-source) and pass the same service and options.

## Download tools

Before downloading your first video, choose the tools you need:

- **MP4 or MKV files:** FFmpeg combines video and audio into either format. MKVToolNix (`mkvmerge`) is another option for MKV.
- **Widevine or PlayReady streams:** You’ll also need your own [CDM device files](../widevine/README.md) and **either Shaka Packager or Bento4's `mp4decrypt`**. You do not need both.
- **Optional aria2c:** Enables multithreaded downloads for eligible Crunchyroll and HIDIVE tracks. `--threads` sets connections per segment. When aria2c is unavailable or a track is ineligible, AniDL uses its built-in downloader. [Connection options](ARGUMENTS.md#--threads)

Open the instructions for your operating system. The [direct download links](#direct-downloads) are listed below.

<details>
<summary>🪟 Windows</summary>

Choose **WinGet** or **Chocolatey** and run only the commands for the tools you need. You can also [download the tools manually](#direct-downloads).

<details>
<summary>WinGet</summary>

Open PowerShell and run `winget --version` to check that [WinGet](https://learn.microsoft.com/en-us/windows/package-manager/winget/) is available. Windows may ask for administrator approval during installation.

FFmpeg (MP4 or MKV)

```powershell
winget install --id Gyan.FFmpeg --exact --source winget
```

MKVToolNix (MKV)

```powershell
winget install --id MoritzBunkus.MKVToolNix --exact --source winget
```

aria2c (optional)

```powershell
winget install --id aria2.aria2 --exact --source winget
```

</details>

<details>
<summary>Chocolatey</summary>

Follow the [Chocolatey installation guide](https://docs.chocolatey.org/en-us/choco/setup/) if you don't already have it, then open PowerShell using **Run as administrator**.

[FFmpeg (MP4 or MKV)](https://community.chocolatey.org/packages/ffmpeg)

```powershell
choco install ffmpeg
```

[MKVToolNix (MKV)](https://community.chocolatey.org/packages/mkvtoolnix)

```powershell
choco install mkvtoolnix
```

[aria2c (optional)](https://community.chocolatey.org/packages/aria2)

```powershell
choco install aria2
```

</details>

After installation, close PowerShell and reopen it normally in your AniDL folder to pick up the updated `PATH`. To check a tool, run `Get-Command ffmpeg`, `Get-Command mkvmerge` or `Get-Command aria2c`. If PowerShell can't find an installed tool, set its full path in [`bin-path.yml`](#direct-downloads).

**Manual downloads**

Use the [direct downloads](#direct-downloads) for your chosen Shaka Packager or Bento4 tool, or for any other tool you prefer to install manually. Choose Windows files for your processor. For Shaka Packager, select the `win` asset and rename it to `packager.exe` or `shaka-packager.exe`. Use the executable names listed below with the `.exe` extension.

Put manually downloaded binaries in `%APPDATA%\AniDL\bin` for the packaged release (paste the path into File Explorer's address bar). If you set `ANIDL_HOME` in PowerShell, use `$env:ANIDL_HOME\bin` instead.

</details>

<details>
<summary>🍎 macOS</summary>

**Homebrew or MacPorts (recommended)**

Choose one package manager and run the commands for the tools you need. Package availability depends on your macOS version; use compatible direct downloads if a package is not available for your system.

**Homebrew** ([installation guide](https://docs.brew.sh/Installation))

FFmpeg (MP4 or MKV):

```sh
brew install ffmpeg
```

MKVToolNix (MKV):

```sh
brew install mkvtoolnix
```

aria2c (optional):

```sh
brew install aria2
```

**MacPorts** ([installation guide](https://guide.macports.org/chunked/installing.macports.html))

FFmpeg (MP4 or MKV):

```sh
sudo port install ffmpeg
```

MKVToolNix (MKV):

```sh
sudo port install mkvtoolnix
```

aria2c (optional):

```sh
sudo port install aria2
```

**Manual downloads**

Use the [direct downloads](#direct-downloads) for your chosen Shaka Packager or Bento4 tool, or for any other tool you prefer to install manually. Choose macOS files for your processor (Apple silicon `arm64` or Intel `x64`). For Shaka Packager, select the `osx` asset and rename it to `packager` or `shaka-packager`. Use the executable names listed below without a file extension.

Put manually downloaded binaries in `~/.AniDL/bin/` for the packaged release, or `$ANIDL_HOME/bin/` if you set `ANIDL_HOME`. If a downloaded binary needs permission to run, use `chmod +x packager` in its folder as an example, substituting its filename.

</details>

<details>
<summary>🐧 Linux</summary>

**Package managers (recommended)**

Choose your Linux distribution and run the commands for the tools you need.

**Debian or Ubuntu** ([APT guide](https://ubuntu.com/server/docs/how-to/software/package-management/))

FFmpeg (MP4 or MKV):

```sh
sudo apt install ffmpeg
```

MKVToolNix (MKV):

```sh
sudo apt install mkvtoolnix
```

aria2c (optional):

```sh
sudo apt install aria2
```

**Fedora** ([DNF guide](https://dnf5.readthedocs.io/en/latest/commands/install.8.html))

FFmpeg (MP4 or MKV):

```sh
sudo dnf install ffmpeg-free
```

Fedora's [FFmpeg package](https://packages.fedoraproject.org/pkgs/ffmpeg/ffmpeg-free/) has limited codec support. Use a compatible full FFmpeg build from the direct downloads if you need additional codecs.

MKVToolNix (MKV):

```sh
sudo dnf install mkvtoolnix
```

aria2c (optional):

```sh
sudo dnf install aria2
```

**Alpine** ([APK guide](https://docs.alpinelinux.org/user-handbook/0.1a/Working/apk.html))

Run these commands as root with the community repository available.

FFmpeg (MP4 or MKV):

```sh
apk add ffmpeg
```

MKVToolNix (MKV):

```sh
apk add mkvtoolnix
```

aria2c (optional):

```sh
apk add aria2
```

**Manual downloads**

Use the [direct downloads](#direct-downloads) for your chosen Shaka Packager or Bento4 tool, or for any other tool you prefer to install manually. Choose files for your Linux distribution and processor. For Shaka Packager, select the `linux` asset and rename it to `packager` or `shaka-packager`. Use the executable names listed below without a file extension.

Put manually downloaded binaries in `~/.AniDL/bin/` for the packaged release, or `$ANIDL_HOME/bin/` if you set `ANIDL_HOME`. If a downloaded binary needs permission to run, use `chmod +x packager` in its folder as an example, substituting its filename.

</details>

### Direct downloads

| Tool | Executable name | What to download |
| --- | --- | --- |
| [FFmpeg](https://ffmpeg.org/download.html) | `ffmpeg` | Under **Get packages & executable files**, choose your platform. |
| [MKVToolNix](https://mkvtoolnix.download/downloads.html) | `mkvmerge` | Choose your platform or Linux distribution. |
| [Shaka Packager](https://github.com/stratumadev/shaka-packager/releases) | `packager` or `shaka-packager` | The release files are named `packager-...`. Open **Assets**, choose your platform and processor (`x64` or `arm64`), and rename the file as shown in your OS section for automatic detection. |
| [Bento4](https://www.bento4.com/downloads/) | `mp4decrypt` | Alternative to Shaka Packager. Choose the download for your platform and use its `mp4decrypt` executable. |
| [aria2c](https://github.com/aria2/aria2/releases) (optional) | `aria2c` | On Windows, extract `aria2c.exe` from the Windows ZIP. On macOS or Linux, use the package-manager command in your OS section above. |

**Where do the tools go?** Manual downloads belong in `bin/` under your active [AniDL data root](#configuration-folder). If you use `--home`, use the `bin/` folder under that location instead. Developer builds default to `.AniDL/bin/` beside the source entry point or `lib/.AniDL/bin/` for the compiled checkout. [Developer data layout](DEVELOPMENT.md#anidl-data-layout)

By default, AniDL checks your system’s `PATH` first, then the AniDL home's `bin/` folder, then beside the executable. There is no need to copy tools already available on `PATH`. All binary paths in the shipped `bin-path.yml` are commented out so automatic detection works out of the box. Keep FFmpeg and MKVToolNix with any DLLs or other libraries they require.

<details>
<summary>My tools are in another folder or have different names</summary>

Open `bin-path.yml` in your [configuration folder](#configuration-folder). Change the entry for the tool you want to use. Give the path to its **executable file**, including the filename. A relative path starts from the data root. Here are two common examples.

| Example | Entry in `bin-path.yml` |
| --- | --- |
| Windows, MKVToolNix installed in Program Files | `mkvmerge: 'C:\Program Files\MKVToolNix\mkvmerge.exe'` |
| Linux, Shaka kept under its download name | `shaka: "tools/packager-linux-x64"` |

Use the path on your computer. For a full Windows path, keep the backslashes and single quotes shown above. If you already have `bin-path.user.yml`, edit that file instead. AniDL reads it in place of `bin-path.yml`.

The config keys for Bento4 and aria2c are `mp4decrypt` and `aria2c`, respectively. To keep using the built-in downloader, set `aria2c: ""` with both quotes.

</details>

## Choose your sign-in

Follow the [full sign-in guide](AUTHENTICATION.md) and run the commands on your computer.

- **Crunchyroll** — [Android TV, Android phone and web sign-in](AUTHENTICATION.md#crunchyroll)
- **HIDIVE** — [Streaming sign-in](AUTHENTICATION.md#hidive-and-adn) or [Android phone sign-in for offline downloads](AUTHENTICATION.md#hidive-android-phone-sign-in)
- **ADN** is temporarily disabled for maintenance.

If Windows Firewall asks about Electron, see [what to check before choosing Allow](AUTHENTICATION.md#windows-firewall-prompt).

### Crunchyroll sign-in options

**Using the default settings?** Sign in with both Android TV and Android phone, using the same Crunchyroll account. AniDL uses the TV session for video and the phone session for audio. On Alpine or headless Linux, choose **Android TV only** or **Web only** below. You can enter a TV activation code on another device or import an existing web cookie.

| Your setup | Sign in | Crunchyroll video and audio options |
| --- | --- | --- |
| Default video and audio | [Android TV](AUTHENTICATION.md#android-tv) and [Android phone](AUTHENTICATION.md#android-phone-or-tablet) | No extra options needed |
| Android TV only | [Android TV](AUTHENTICATION.md#android-tv) | `--vstream androidtv --astream androidtv` |
| Android phone only | [Android phone](AUTHENTICATION.md#android-phone-or-tablet) | `--vstream android --astream android` |
| Web only | [Browser sign-in or cookie import](AUTHENTICATION.md#browser-cookie) | `--vstream web --astream web` |

The phone session also supports `androidtab`. Use `web` as the value for `--vstream` or `--astream` with either browser. AniDL uses the browser profile you saved with `--device web firefox` or `--device web chrome`. Bare `--device web` defaults to Firefox. Available quality depends on the episode, account and service response.

🔄 **Already signed in with an older version?** Copy `cr_token.yml` from the old installation’s `config/` folder into your [configuration folder](#configuration-folder) to reuse your login. AniDL can read the older file and updates its layout the next time it saves a login. A saved Firefox or Chrome login can use the `web` stream route on another operating system. If your saved session uses Safari, sign in with Firefox or Chrome before selecting `web` for either track. If AniDL asks for an Android TV or Android phone login, follow the matching sign-in guide. A browser cookie or cookies file goes with `--token` **(Crunchyroll only)**.

Once you’ve signed in to Crunchyroll, continue below. For HIDIVE, go to [streaming](#hidive-streaming) or [offline downloads](#hidive-offline-downloads).

## Find and download one episode

The following examples use Crunchyroll. Run each command separately and wait for its result.

### Find the series

Search for a title. Replace `Spy x Family` with the series you want.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --search "Spy x Family"
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --search "Spy x Family"
```

</details>

Find the series in the results. AniDL shows the series ID after `Z:` and lists its seasons beneath it. Copy the ID after `S:` for the season you want.

### List the episodes

Replace `SEASON_ID` with the season ID you copied. AniDL lists the episodes in that season.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy -s SEASON_ID
```

</details>

AniDL prints “Episodes not selected!” after the list because this command only lists episodes. Note the episode selection number shown in the list. Replace `SEASON_ID` and `1` in the following commands with your own season ID and episode selection number.

### Download the episode

If you signed in with **both Android TV and Android phone**, use the commands below. Check the [download tools](#download-tools) and [CDM setup](../widevine/README.md) first. If you used one sign-in method, use the [single-login commands](#if-you-signed-in-with-one-method).

Run the download command for your platform. To inspect the episode and stream choices first, run the optional command ending in `--dry-run`.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --dry-run
.\aniDL.exe --service crunchy -s SEASON_ID -e 1
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1
```

</details>

By default, AniDL writes downloads to the `videos/` folder inside its [data root](#configuration-folder). To choose dubs, subtitles and quality, see [Crunchyroll streams and quality](#crunchyroll-streams-and-quality) and the [CLI reference](ARGUMENTS.md).

### If you signed in with one method

These Crunchyroll examples use `--vstream` and `--astream`. Choose the method you signed in with, replace `SEASON_ID` and the episode number, and run **Download** after checking the [download tools](#download-tools). Use **Preview** if you want to inspect the episode and stream choices first. The download goes to `videos/` by default.

<details>
<summary>🪟 Windows — PowerShell</summary>

**Android TV only** · Preview

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream androidtv --astream androidtv --dry-run
```

Download

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream androidtv --astream androidtv
```

**Android phone only** · Preview

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream android --astream android --dry-run
```

Download

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream android --astream android
```

**Web sign-in or cookie import** · Preview

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream web --astream web --dry-run
```

Download

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --vstream web --astream web
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

**Android TV only** · Preview

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream androidtv --astream androidtv --dry-run
```

Download

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream androidtv --astream androidtv
```

**Android phone only** · Preview

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream android --astream android --dry-run
```

Download

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream android --astream android
```

**Web sign-in or cookie import** · Preview

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream web --astream web --dry-run
```

Download

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --vstream web --astream web
```

</details>

### Troubleshooting

- **AniDL asks for an Android TV or Android phone login.** Follow the named method in the [sign-in guide](AUTHENTICATION.md), using the same account for both default streams. Then repeat your original command.
- **The Android TV code expired.** Run the Android TV command again and use the new code.
- **The browser cookie file cannot be read.** Check the filename and path, then follow [Browser cookie](AUTHENTICATION.md#browser-cookie) to provide the file or cookie value again.
- **Your selected dub is unavailable.** Choose an available audio language using `--dubLang` or use `--allDubs` for the dubs available for each episode. Both options apply to Crunchyroll selections.
- **Crunchyroll reports a rate limit (HTTP 429).** If the message gives a wait in seconds or a local retry time, wait until it expires before repeating the command. [Playback retry limits](CRUNCHYROLL-RECOVERY.md#retry-and-time-limits)

A valid saved login is reused across episodes and dubs. For playback capacity and retry information, see [Crunchyroll playback recovery](CRUNCHYROLL-RECOVERY.md).

## CDM files

For Widevine or PlayReady streams, place your device files in `widevine/` or `playready/` under the [AniDL data root](#configuration-folder). The [CDM setup guide](../widevine/README.md) lists the accepted formats and filenames. In the extracted archive, open [`widevine/README.md`](../widevine/README.md).

## Set defaults and output paths

### Configuration folder

Use `--show-home` to print the active data folder or `--open-home` to open it in your file manager. Both prepare the folder if needed. Set `ANIDL_HOME` to choose a different folder. Your saved service won’t change the path.

| Platform | Show the path | Open the folder |
| --- | --- | --- |
| Windows (PowerShell) | `.\aniDL.exe --show-home` | `.\aniDL.exe --open-home` |
| macOS and Linux | `./aniDL --show-home` | `./aniDL --open-home` |

Run one home or version command at a time. You can put `--service <name>` first and add `--debug` once before or after the command. Other arguments, including bare `--service` and `--home`, are rejected. A shortcut that adds `--service adn` also works for these local commands. ADN service commands remain disabled.

AniDL reserves `--show-home`, `--open-home`, `--version` and `-v` as separate arguments, even after `--`. To use one as a literal filename, attach it with `=`, for example `--fileName=--open-home`.

Add `--debug` to either home command to see how AniDL chose the folder. With `--open-home`, you’ll also see the command AniDL used to open it. These details go to stderr.

Packaged releases use `~/.AniDL/` on macOS and Linux or `%APPDATA%\AniDL\` on Windows. If you run from source or a compiled checkout, the default is `.AniDL/` beside that entry point. The **AniDL data root** holds settings, sign-ins and the download archive in `config/`, plus device files, fonts, logs and downloads. [Folder trees](DEVELOPMENT.md#anidl-data-layout)

<details>
<summary>Open the default release folder manually</summary>

If the file manager doesn’t open, copy the path from `--show-home` or use the command for your system below. Replace the default path if you use a custom folder.

**Windows (PowerShell)**

```powershell
explorer.exe "$env:APPDATA\AniDL"
```

**macOS (Finder)**

```sh
open "$HOME/.AniDL"
```

**Linux (desktop file manager)**

```sh
xdg-open "$HOME/.AniDL"
```

</details>

On startup, a packaged release uses the adjacent `anidl-data.zip` to fill a new data root or restore missing starter settings and bundled fonts. Existing files and links are preserved. To restore a damaged starter file, move it aside and restart AniDL. Keep the ZIP beside the executable for future repairs. If the ZIP is unavailable or damaged, an existing profile can still start with its saved files and built-in settings. If first-run setup was interrupted, retry the same command to finish it.

AniDL announces first-run setup and lists the exact files and folders restored during partial recovery. A complete profile needs no repair message. If AniDL switches to the system ZIP extractor for compressed starter entries, it prints a warning.

Set `ANIDL_HOME` for the CLI and GUI sessions you start from your shell. To override it for one CLI command, such as `--help` or `--update`, use `--home <path>`. If you specify a service, put `--home <path>` before or after `--service <name>`. For version and home commands, use `ANIDL_HOME` instead.

Both settings point to the folder that contains `config/`. Relative paths start in the current directory. Quote paths that contain spaces.

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service hidive --home "$HOME/streaming-profiles/hidive" --help
export ANIDL_HOME="$HOME/streaming-profiles/hidive"
```

</details>

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --home "$env:APPDATA\My Anime Profile" --help
$env:ANIDL_HOME = "$env:APPDATA\My Anime Profile"
```

</details>

### Upgrade an existing installation

1. Keep the old installation and back up the existing settings and sign-ins. Unpack the new release into its own folder. Keep the new executable, helpers, docs, and starter ZIP together. [Release and data folder trees](DEVELOPMENT.md#anidl-data-layout)
2. Run the new CLI with `--help` to prepare the default data root, or add `--home "PATH_TO_DATA_ROOT"` for a custom root.
3. Copy what you want to keep into the folders below. Older installations kept settings in `config/` beside the executable, in `lib/config/`, or directly in a per-user AniDL folder. You can also use a directory link for `config/` pointing to your existing settings.

   | Existing material | Destination |
   | --- | --- |
   | `cli-defaults.yml`, `bin-path.yml`, `dir-path.yml`, their `.user.yml` overrides, and `gui.yml` | `config/` |
   | Saved sign-ins, viewing profiles, `archive.json`, and GUI state | `config/` |
   | Widevine device file or key pair | `widevine/` |
   | PlayReady device file or key pair | `playready/` |
   | Additional subtitle fonts | `fonts/` or the configured fonts path |
   | FFmpeg, MKVToolNix, Shaka Packager, Bento4, and aria2c | System `PATH`, `bin/`, or the paths in `config/bin-path.yml` |
   | Downloads | `videos/` or the configured `content` path |

4. Check any relative paths in `bin-path.yml` and `dir-path.yml`. They now start at the data root. Run `--service crunchy --help` or `--service hidive --help` to see your saved CLI defaults. For a custom root, set `ANIDL_HOME` so the same aliases work for service, version and home commands. For later updates, replace the installation and keep the data root.

### CLI defaults

Save your settings in `cli-defaults.yml` in the configuration folder, or use `cli-defaults.user.yml` for a personal copy. When the personal file exists, it supplies all saved defaults for that run. Use `global:` to share settings and `crunchyroll:`, `hidive:` or `adn:` for provider defaults. Each provider supplies its built-in defaults for settings omitted from the file.

**Optional default service.** Under `global:` only, uncomment `service: crunchy` or set `service: hidive`. Choose one name. A one-item list such as `service: [crunchy]` also works. Leave it commented out to keep choosing a service on each command.

With Crunchyroll saved, the first two commands check Crunchyroll. The third checks HIDIVE once and leaves your saved choice unchanged. Run these commands from the extracted folder.

| Command | Windows (PowerShell) | macOS and Linux |
| --- | --- | --- |
| Check the saved service | `.\aniDL.exe --check-auth` | `./aniDL --check-auth` |
| Check the saved service with bare `--service` | `.\aniDL.exe --service --check-auth` | `./aniDL --service --check-auth` |
| Check HIDIVE once | `.\aniDL.exe --service hidive --check-auth` | `./aniDL --service hidive --check-auth` |
| General help | `.\aniDL.exe --help` | `./aniDL --help` |
| Saved-service options | `.\aniDL.exe --service --help` | `./aniDL --service --help` |

<details>
<summary>Show an example CLI defaults file</summary>

```yaml
global:
  # service: crunchy
  q: 0
  dubLang: [jpn, eng]
  offline-lic: false
  qall: false

crunchyroll:
  vstream: androidtv
  astream: android

hidive:
  vstream: web
  astream: api
  search-type: series
```

</details>

This example requests the highest quality. Crunchyroll uses Android TV video and phone audio. HIDIVE uses Web video, API audio and searches for series. With no stream settings, HIDIVE uses API for both tracks. A `web` selection uses the Firefox or Chrome profile saved at sign-in.

A CLI flag wins for that command. Otherwise, AniDL checks the provider group, then applicable settings in `global:`, then the built-in default. For example, `vstream: api` under `global:` applies to HIDIVE. Crunchyroll skips that value. When a provider overrides an applicable global setting, one startup warning lists the overlapping keys.

- `offline-lic` is a boolean for Crunchyroll and HIDIVE CLI downloads and language checks (`--checklangs`). Set it under `global:` to share the preference, or under `crunchyroll:` or `hidive:` to override it for that provider. It also uses the phone session for HIDIVE season and series listings, even when no episodes are selected. It defaults to `false` and has no effect on ADN or the GUI. Use an actual YAML boolean, `true` or `false`; blank, quoted or other invalid effective values are rejected when the command uses offline mode selection, such as downloads, language checks and HIDIVE listings. Unrelated commands ignore malformed values. Pass `--offline-lic=false` to use regular streaming for one command.
- `qall` is a Crunchyroll-only preference that may be saved under `global:` or `crunchyroll:`. The Crunchyroll group overrides global; HIDIVE and ADN ignore the setting. Use `false` (default) for selected dubs, `true` for all video languages, or a list such as `[deu, jpn]` to add specific video languages. In the CLI, saved values are applied and validated only for selected downloads, previews and archive replay. They do not affect searching, listing-only commands or `--checklangs`. A CLI `--qall` option replaces the saved scope. In offline mode, `true` is ignored but language lists work within the existing offline limits.

Standalone `--check-auth` and `--check-status` ignore saved download preferences. Both require the selected service and accept the usual data-root and diagnostic modifiers, including configured proxy settings. [Diagnostic options](AUTHENTICATION.md#check-your-saved-crunchyroll-sign-ins)

### Move existing flat settings

Standalone `--version`, `-v`, `--show-home` and `--open-home` prepare the data folder without reading or migrating CLI defaults, even with a service prefix. General help, service help, service commands and `--update` check both defaults files separately. AniDL migrates each valid, nonempty flat file once and reports the backup name. For example, the original `cli-defaults.yml` is kept byte for byte as `cli-defaults.yml.legacy.bak` beside the file. If you later restore a flat file, AniDL uses the next available numbered backup, such as `cli-defaults.yml.legacy.1.bak`.

Existing shared settings such as `q` and `dubLang` migrate to `crunchyroll:` by default. Copy them to `hidive:` or `adn:` to use the same values for those services, or move them to `global:` to share them. The migration maps interim `cr-` and `hd-` keys for `vstream`, `astream` and `search-type` to the corresponding provider without the prefix. For example, `hd-vstream: web` becomes `vstream: web` under `hidive:`.

If you already put `qall` under `global:`, no relocation is needed: Crunchyroll accepts it there.

A file with any of the four groups already defined as a YAML mapping is treated as grouped. AniDL leaves it in place and reads only settings inside the groups. Move any remaining top-level settings into their groups yourself, dropping interim prefixes. Use `hidive: {}` for an empty group. An empty selected file uses built-in defaults. If AniDL reports that a file needs review, correct its YAML, group structure or filesystem permissions and run the command again. AniDL preserves the file on that error. [Config paths in the argument reference](ARGUMENTS.md#legend)

### Set output paths

To change where AniDL writes downloads, edit `content` in `dir-path.yml` in the configuration folder. If you already use `dir-path.user.yml`, edit that file instead. The default is `videos/` under the data root. Forward slashes work in Windows paths.

<details>
<summary>Show example output paths</summary>

```yaml
content: D:/Plex/Anime/
fonts: ./fonts/
```

</details>

If you configured a separate fonts folder, copy the bundled fonts and licenses from your data root’s `fonts/` folder, keeping your existing files. [Bundled fonts and licenses](../fonts/README.md)

**(Crunchyroll only)** When saving an MKV, AniDL checks which fonts your selected subtitles use and tries to download any missing fonts it recognizes. If a font is unavailable, AniDL names it and continues. To fetch the full catalog in advance, use [`--dlFonts`](ARGUMENTS.md#--dlfonts).

Set `skipUpdate: true` under `global:` or pass `--skipUpdate` to disable the [startup update notice check](README.md#fork-update-notices). Save changes before running AniDL again.

## Check audio and subtitle languages

Use `--checklangs` on Crunchyroll or HIDIVE to see which audio and subtitle languages a title offers. Choose a season with `-s` or a series with `--srz`. Add `-e 1-3` to inspect just those episodes. For individual episodes or movies, pass their content IDs directly to `-e`, separated by commas.

<details>
<summary>Show language-check commands</summary>

```sh
./aniDL --service crunchy --checklangs -s SEASON_ID -e 1-3
./aniDL --service hidive --checklangs --srz SERIES_ID
./aniDL --service hidive --checklangs -e EPISODE_ID,MOVIE_ID
./aniDL --service hidive --checklangs --offline-lic -e EPISODE_ID
```

</details>

Crunchyroll reports catalogue languages. Streaming HIDIVE reads subtitle languages from the playback response and audio languages from one DASH manifest per episode. This mode stops before quality selection and transfer. Add `--offline-lic` or save `offline-lic: true` in the [CLI defaults](#cli-defaults) to check offline catalogue information with the saved Android phone sign-in. HIDIVE does not advertise offline subtitle languages in that catalogue. If offline mode is enabled in the defaults, pass `--offline-lic=false` for a streaming language report.

## HIDIVE streaming

Before your first download, check your [download tools](#download-tools) and [sign in to HIDIVE](AUTHENTICATION.md#hidive-and-adn). In Rev10, `--service hidive --auth` saves the default API session. If you signed in with Web, Android phone or Android TV instead, select that session for both tracks. For example, add `--vstream web --astream web` to the preview and download commands below.

Search by title and copy the number after `S.` for the season you want. For example, `[S.18884]` gives you `-s 18884`. Replace `SEASON_ID` with that number. These examples use episode 1 and the English dub. In PowerShell, use `.\aniDL.exe` in place of `./aniDL`.

<details>
<summary>Show search, preview and download commands</summary>

```sh
./aniDL --service hidive --search "SHOW TITLE"
./aniDL --service hidive -s SEASON_ID -e 1 --dubLang eng --dry-run
./aniDL --service hidive -s SEASON_ID -e 1 --dubLang eng
```

</details>

In both the preview and the download, the quality lists mark the chosen video and each requested dub’s audio rendition with `<-- Selected`.

Use `--srz` with the series ID marked `Z.` to list the series. Use `-e` with the numeric ID from an `E.` result to select the episode directly. If HIDIVE can only verify part of a season list, the search marks it as incomplete and keeps the original result.

To narrow a search, pass `--search-type series` for shows and their seasons or `--search-type video` for episodes and movies. HIDIVE also accepts `playlist` and `live_event`. The default is `all`. Set `search-type` under `hidive:` to save a preference, or pass `--search-type all` to search every category once.

## HIDIVE offline downloads

Check your [download tools](#download-tools) before your first offline download. In Rev10, complete [Android phone sign-in](AUTHENTICATION.md#hidive-android-phone-sign-in) once with `--service hidive --device android`. Downloads require Widevine. [CDM setup](../widevine/README.md)

Add `--offline-lic` to an eligible episode download. AniDL uses that sign-in for both video and audio and overrides `--vstream` and `--astream` for that command. Replace `EPISODE_ID` below with the number from an `E.` result in a [HIDIVE search](#hidive-streaming). In PowerShell, use `.\aniDL.exe` in place of `./aniDL`.

<details>
<summary>Show offline preview and download commands</summary>

```sh
./aniDL --service hidive -e EPISODE_ID --offline-lic --dubLang eng --dry-run
./aniDL --service hidive -e EPISODE_ID --offline-lic --dubLang eng
```

</details>

The preview checks offline eligibility and requested languages before any acquisition. Use `-q 1` for LOW, `-q 2` for MEDIUM, and `-q 3` or `-q 0` for HIGH. AniDL preserves `--dubLang` order and uses the episode’s offline languages for `--allDubs`. Each dub has its own acquisition and license. If AniDL cannot verify that the requested dubs share compatible video, choose one dub or use the regular HIDIVE download.

To use this mode by default, set `offline-lic: true` under `hidive:` or `global:` in the [CLI defaults](#cli-defaults). Pass `--offline-lic=false` to use regular streaming for one command.

## Crunchyroll CLI

Follow the [sign-in guide](AUTHENTICATION.md#crunchyroll), then use the [episode download commands](#download-the-episode) with the stream or language options below.

## Crunchyroll streams and quality

AniDL chooses video and audio connections separately. With the defaults, it uses **Android TV for video** and **Android phone for audio**. Sign in with both methods on the same account, or use the [single-login commands](#if-you-signed-in-with-one-method).

On Crunchyroll, `--vstream` and `--astream` choose those connections. Choose the login that matches the connection you want to use.

| Connection | Crunchyroll sign-in command |
| --- | --- |
| `androidtv` | [`--device androidtv`](AUTHENTICATION.md#android-tv) |
| `android` or `androidtab` | [`--device android`](AUTHENTICATION.md#android-phone-or-tablet) |
| `web` | [Browser sign-in or cookie import](AUTHENTICATION.md#browser-cookie) |

If AniDL reports a missing login for video or audio, follow the named sign-in method and retry the command. Available quality depends on the episode, account and Crunchyroll's response.

### Experimental Android phone downloads

`--offline-lic` uses the saved Android phone sign-in for both video and audio. Enable it on the CLI or set `offline-lic: true` under `crunchyroll:` or `global:` in the [CLI defaults](#cli-defaults). It overrides `--vstream`, `--astream` and `--cstream`. The account needs the offline viewing benefit, and the episode needs compatible raw video. Use soft subtitles with this mode. Use regular streaming for `--novids` or `--keepAllVideos`. [Android phone sign-in](AUTHENTICATION.md#android-phone-or-tablet)

Replace `SEASON_ID` and the episode number, then run the download command. The optional `--dry-run` command stops after stream selection and session cleanup, before licensing or transfer.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --offline-lic --dry-run
.\aniDL.exe --service crunchy -s SEASON_ID -e 1 --offline-lic
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1 --offline-lic
```

</details>

Use `--dubLang jpn,eng` to select Japanese then English audio. Offline discovery checks the selected dubs and uses the compact quality list by default. An explicit list such as `--dubLang eng --qall deu,jpn`, or the corresponding saved `qall: [deu, jpn]`, adds German and Japanese video candidates while keeping only English audio, subject to the offline discovery and timing limits. The comparison applies to previews and downloads. Bare `--qall` or configured `qall: true` still prints a notice and continues with the selected dubs because the all-language scan makes too many requests.

A download with `--offline-lic` requires a Widevine CDM. When the phone download route falls back to supported HLS, select one dub without additional video locales; offline HLS comparisons across languages stop before transfer. Clear HLS and supported AES-128 HLS transfer without a Widevine license request. Leave offline mode disabled in the defaults, or pass `--offline-lic=false`, to use the regular streaming flow. [CDM setup](../widevine/README.md) · [Episode capacity checks](CRUNCHYROLL-RECOVERY.md#episode-capacity-checks)

### Choose audio and quality

The defaults are Japanese audio and automatic quality (`-q 0`). Add these options to your [download command](#download-the-episode) to change the selection.

- `--dubLang jpn,eng` requires both dubs in that order. AniDL stops if the shared DASH list has no video that fits both.
- `--allDubs` keeps the available dubs for each episode. If no video fits them all, check the timing warnings for possible drift.
- `--qall` expands the Crunchyroll video list. Add tags such as `--qall deu` to compare just those extra languages. Audio and subtitle choices stay the same. Larger searches take longer and can trigger rate limits.
- `-q 5` selects row 5 if listed. `[V:jpn]` identifies Japanese video and `[A:jpn]` identifies Japanese audio. `[Current M]` and `[Legacy M]` identify the video source family.

See [how AniDL chooses Crunchyroll video quality](QOL.md#how-anidl-chooses-crunchyroll-video-quality) for timing counts, row replacements and embedded HLS audio.

<details>
<summary>More about audio selection and quality lists</summary>

`-s SEASON_ID` and `--srz SERIES_ID` both support several requested dubs on Crunchyroll. Separate language tags with spaces or commas. Invalid tags are reported before provider requests. A command-line dub list overrides the configured list.

Direct episode-ID and `--extid` **(Crunchyroll only)** selections use the first selected dub. `--noaudio` allows video without the selected audio; subtitle choices remain separate.

The compact quality list shows up to four Current and four Legacy entries in each of its three highest resolution groups. Hidden rows leave gaps in the numbers, and the selected entry stays visible. Switching to the all-language list can change those numbers.

Pass extra language tags after `--qall`, separated by commas or spaces. For example, `--dubLang eng,jpn --qall deu` compares English, Japanese and German video and keeps English and Japanese audio in that order. Overlapping tags do not duplicate sources. AniDL skips unavailable extra tags with a notice.

In streaming mode, bare `--qall` (also `-qall`) compares all available languages. Set `qall: true` under `global:` or `crunchyroll:` to use that scope by default, or save a language list such as `qall: [deu, jpn]` (a comma- or space-separated string also works). Only Crunchyroll reads the setting, and its provider group overrides global. Use `--qall=false` for one run, or set `qall: false` to restore the compact list by default. See [experimental Android phone downloads](#experimental-android-phone-downloads) for offline limits.

Video quality uses resolution, then advertised bandwidth in decimal `kb/s`. A file’s average bitrate can differ. Set `q: 2` under `crunchyroll:` to save a Crunchyroll choice or under `global:` to share it with other providers. Pass `-q 0` to return to automatic selection for one run. [CLI options](ARGUMENTS.md#--qall)

</details>

### Discovery speed and limits

Looking for video in more languages takes longer. AniDL spaces out its requests to Crunchyroll.

| Selection | Default pacing | Active-work allowance |
| --- | --- | --- |
| One selected dub | Batches of eight requests with a short pause between batches. | 90 seconds |
| Multiple selected dubs or `--qall` **(Crunchyroll only)** | A fresh 700–1100 ms pause before each discovery request. | 180 seconds |

If a larger search is still running after 90 seconds of active work, AniDL may display “Discovering all qualities is taking extra time.” Let it finish. If Crunchyroll asks you to wait, follow the [playback recovery guide](CRUNCHYROLL-RECOVERY.md#retry-and-time-limits).

<details>
<summary>Adjust discovery pacing and timing checks</summary>

The automatic pause for one dub is 250–400 ms between batches, with response-time credit and a six-second cap on added waiting. Larger searches use the per-request pause shown in the table.

Use `--discovery-timmer` (also `--disctmr` or `-disctmr`) **(Crunchyroll only)** for a fixed pause in milliseconds. Its matching config keys are `discovery-timmer` and `disctmr`. Zero turns off the normal pause. Request deadlines and rate-limit waits still apply. The separate `partsize` setting controls media segment downloads. See [discovery pacing and recovery](fork-changes.md#discover-available-crunchyroll-legacy-qualities).

Use `--bypasssync` **(Crunchyroll only)** or set `bypasssync: true` to skip selection timing checks. Audio may drift. Set `bypasssync: false` to restore the checks. Experimental `--syncTiming` is a separate mux option for combined video and audio inputs. [Timing options](ARGUMENTS.md#--bypasssync)

</details>

### Subtitles and captions

On Crunchyroll, `--dubLang jpn` selects Japanese audio. Subtitle languages are selected separately with `--dlsubs` and default to `all`. Use `--nosubs` to skip subtitle downloads, even when your config selects languages. Use `--skipSubMux` to download the selected subtitles and keep them as separate files alongside the muxed video.

AniDL prints the episode title once before quality discovery. During a two-pass download, it collects selected subtitles, including signs, after processing the audio. A skip notice names the option that caused it, such as `(--nosubs)` for a command-line flag or `(config: dlsubs=none)` for a saved setting.

Crunchyroll includes matching closed captions by default. To skip identified captions while keeping your selected regular subtitles and signs, use `--CC false` **(Crunchyroll only)**. Set `CC: false` in the defaults for later commands. Use `--CC true` to include captions for one run.

<details>
<summary>Subtitle formats and signs</summary>

The equals forms `--CC=false` and `--CC=true` **(Crunchyroll only)** also work. The `ccTag` setting changes the caption label. It does not select signs or decide which captions to download. Signs classification keeps regional subtitle locales separate from the selected audio locale.

For subtitles only, use `--novids --noaudio`. AniDL normally converts VTT subtitles to ASS. Use `--noASSConv` to keep VTT. Completed subtitle files remain after a successful subtitle-only run, while temporary chapter files are cleaned up unless you use `--nocleanup`. See [subtitle roles and output](fork-changes.md#crunchyroll-subtitle-roles-and-subtitle-only-output).

</details>

### Muxed track flags and order

When AniDL combines a Crunchyroll download, it marks included video, audio and subtitle tracks as default. Signs subtitles are marked forced. Your player's language preferences still determine what plays.

<details>
<summary>Track order and player flags</summary>

Audio follows the `--dubLang` order. With `--allDubs`, available English tracks come first, Japanese second, then other languages by name. Subtitles follow the audio language order, with signs, full subtitles and closed captions grouped in that order for each language. Other subtitle languages follow.

Crunchyroll's automatic default flags take precedence over `defaultAudio` and `defaultSub`. The policy applies to MKV and MP4 output. See [mux flags and track order](fork-changes.md#crunchyroll-and-hidive-mux-flags-and-track-order) for the full behavior.

</details>

### Keeping source files and retrying failures

When running different services at the same time, give their outputs distinct filenames if you customize the filename template.

If combining the tracks into the final file fails, AniDL keeps its input files and leaves the download unmarked. Use `--nocleanup` to keep the separate tracks after a successful mux too. `--keepAllVideos` puts multiple video tracks in the final file. Use `--skipSubMux` to keep subtitles as separate files.

<details>
<summary>Cleanup, retries and existing files</summary>

- **After a download failure**, if AniDL says the track is complete but it couldn’t remove its `.resume` file, check that the file can be deleted and retry the same command. AniDL reuses the completed track while its matching checkpoint is less than 24 hours old.
- **When a source file already exists**, `--force y` chooses overwrite and `--force n` chooses stop. `--force c` chooses continue when AniDL offers it. A checkpoint from a different track or an older format requires an explicit overwrite to start again.
- **When combining tracks**, MKVToolNix replaces an existing final MKV. FFmpeg normally prompts unless its options include `-y` (overwrite) or `-n` (refuse). The muxer must succeed and produce a new or updated, nonempty output. A warning from MKVToolNix is accepted if it produces that output.
- **To keep separate tracks**, use `--skipmux` to skip combining them, or set `nocleanup: true` to keep the inputs after muxing. This includes subtitles, chapters and any encrypted inputs. AniDL can still remove temporary duplicates and completed checkpoints.

</details>

## Check Crunchyroll playback status

Use `--service crunchy --check-status` to see the current Crunchyroll capacity and the latest recorded wait. Choose your platform below. Add `--debug` if you need more detail.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --check-status
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --check-status
```

</details>

Sign in first. The check can refresh your saved login, but it won’t start playback or close anyone’s streams. Look for the available slot count and any suggested retry time. If a value shows **unknown**, AniDL couldn’t verify it. [How to read the status and retry times](CRUNCHYROLL-RECOVERY.md#read-only-playback-status)

See the [CLI reference](ARGUMENTS.md) for all options.

[Back to the setup overview](README.md#setup)
