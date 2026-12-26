# 🔑 Sign in to a service

[🚀 Getting started](GET-STARTED.md) · [📺 Crunchyroll](#crunchyroll) · [🔐 HIDIVE and ADN](#hidive-and-adn)

Open a terminal in your extracted AniDL folder. Windows examples use PowerShell; the `.\aniDL.exe` command also works in Command Prompt. Choose **Linux and macOS** for Terminal.

<a id="windows-firewall-prompt"></a>

<details>
<summary>🪟 Why is Windows Firewall asking about Electron?</summary>

The first time you open a Crunchyroll or HIDIVE sign-in window, AniDL unpacks Electron into the `electron-runtime` folder beside `aniDL.exe`. Windows Firewall may ask whether to allow access.

Select **Show more** and check that the path points to `electron-runtime\electron.exe` inside your AniDL folder. Choose **Allow** only if you started sign-in, trust that copy of Electron and want to grant access on the networks shown.

If you didn't start sign-in or can't verify the app, choose **Cancel**. Windows may keep blocking incoming connections to that copy of Electron without asking again.

<img src="imgs/cli/windows-electron-firewall.png" width="520" alt="Windows Security prompt for Electron with the Allow button outlined in gold at the bottom left.">

If sign-in fails after you choose **Cancel**, see [Microsoft's guide to Windows Firewall rules](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/rules) to check for a rule blocking AniDL's copy of `electron.exe`.

</details>

## Crunchyroll

🔄 **Previously used `--auth` for Crunchyroll phone sign-in?** Use `--service crunchy --device android`. HIDIVE uses `--auth`.

With the default settings, complete [Android TV sign-in](#android-tv) for video and [Android phone sign-in](#android-phone-or-tablet) for audio. Use the **same Crunchyroll account** both times. Both commands run on your computer.

Already have a [browser cookie](#browser-cookie), or prefer to use only one device login? Pick that method here, then use its matching video and audio options in [Getting Started](GET-STARTED.md#choose-your-sign-in).

**Sign in one device at a time.** Let any running Crunchyroll CLI command finish before starting sign-in. Finish sign-in or press Ctrl-C in its terminal before starting your download. If AniDL crashes, the next Crunchyroll command can reclaim the lock once the owning process has exited.

### Android TV

For Crunchyroll Android TV video or audio, use `--service crunchy --device androidtv`. Leave the terminal open while you enter the activation code in your browser.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --device androidtv
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --device androidtv
```

</details>

[![AniDL displays the activation link, an example code and the time left to enter it](imgs/cli/cr-login-androidtv.png)](imgs/cli/cr-login-androidtv.png)

*Example with test data. Enter the code from your own terminal on the activation page.*

1. Sign in to Crunchyroll in the browser page that opens. If it does not open, visit the activation link printed in the terminal.
2. Enter the code displayed in that terminal and approve sign-in.
3. Return to the terminal and wait for “Signed in with Android TV. Session saved.” If the code expires, run the command again to get a new one.

### Android phone or tablet

For Crunchyroll phone or tablet streams, use `--service crunchy --device android`. From Rev9 onward, supported Windows, macOS and glibc Linux desktop builds include the sign-in window. On Alpine or headless Linux, use [Android TV](#android-tv) or [import a browser cookie](#browser-cookie).

Keep the versioned Electron ZIP beside AniDL (in `lib/` for a source build). Leave it zipped. The first phone or web sign-in unpacks it into `electron-runtime/` in the same folder. AniDL needs write access for setup and reuses the runtime on later sign-ins.

On Windows, this setup requires Windows PowerShell 5.0 or newer, which comes with Windows 10 and 11. On Linux, install `unzip` if it is missing.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --device android
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --device android
```

</details>

1. Enter your Crunchyroll email and password in the sign-in window. AniDL handles the return from Crunchyroll automatically.
2. Wait for your account details and “Signed in with Android phone. Session saved.”

**Phone settings warning?** Check for a newer build. If you report the warning, share only the setting names. To continue with [Android TV](#android-tv) or [a browser cookie](#browser-cookie), use the [single-login commands](GET-STARTED.md#if-you-signed-in-with-one-method).

<a id="browser-cookie"></a>

### Browser sign-in or cookie import

From Rev9 onward, use `--service crunchy --device web` to sign in through the Crunchyroll window and save a web session. A successful sign-in shows your account and ends with “Session saved.”

In Rev10, `--device web` and `--device web firefox` sign in with Firefox. Use `--device web chrome` to sign in with Chrome. Cookie imports through `--token` also use Chrome. Each successful sign-in or import replaces the same saved web session. You can copy it to another host and select it for either track with `--vstream web` or `--astream web`. If your saved session uses Safari, sign in again with Firefox or Chrome for web playback. AniDL cannot download FairPlay HLS.

On Rev7, Rev8, Alpine or headless Linux, use the cookie import steps below for a web session.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --device web
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --device web
```

</details>

To import an existing session, use `--token` **(Crunchyroll only)** with **one** command below. Using a file keeps your private cookie value out of the command and your shell history.

- **Have a file?** Put `cookies.txt` in the folder where the terminal is open, or use its full path in quotes. AniDL accepts a Netscape cookies export or a plain text file containing your Crunchyroll `etp_rt` cookie value.
- **Have the value itself?** Replace `YOUR_COOKIE_VALUE` with your own `etp_rt` value.

<details>
<summary>🪟 Windows — PowerShell</summary>

**Cookies file**

```powershell
.\aniDL.exe --service crunchy --token "cookies.txt"
```

**Cookie value**

```powershell
.\aniDL.exe --service crunchy --token "YOUR_COOKIE_VALUE"
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

**Cookies file**

```sh
./aniDL --service crunchy --token "cookies.txt"
```

**Cookie value**

```sh
./aniDL --service crunchy --token "YOUR_COOKIE_VALUE"
```

</details>

[![AniDL confirms that it saved the browser session after reading cookies.txt](imgs/cli/cr-login-token.png)](imgs/cli/cr-login-token.png)

*Illustrative sign-in using a test cookies file. A successful import ends with “Session saved.”*

If AniDL cannot read the file, check the quoted path. If Crunchyroll rejects the cookie, sign in to Crunchyroll again and use a fresh cookie. Keep the cookie and the file private.

[Continue to your first Crunchyroll download](GET-STARTED.md#find-and-download-one-episode).

### Check your saved Crunchyroll sign-ins

Run `--service crunchy --check-auth` as a standalone action to refresh and verify your saved Android TV, Android phone and web sessions. Refreshing can update `config/cr_token.yml` under the active AniDL data root. AniDL makes up to three refresh attempts per saved session after temporary failures, with a one-second pause between attempts. It reports an unverified session after temporary failures and gives the sign-in command for missing or rejected sessions. [Choose a data root](GET-STARTED.md#configuration-folder)

For `--check-auth` and `--check-status`, choose Crunchyroll or HIDIVE with `--service` or use your [saved service](GET-STARTED.md#cli-defaults). They accept `--debug`, `--nosess`, `--skipUpdate`, `--home <path>`, `--proxy <url>` and `--proxyAll`, plus the `ANIDL_HOME` environment variable. Saved download preferences are ignored. Configured proxy settings still apply. Do not combine either diagnostic with another action, a search, a listing or a download option.

When available, `Your Country` shows the current region Crunchyroll reports in the CMS response for the session being checked. Country lookup is optional. An HTTP 429 stops subsequent online checks.

For diagnostics on Crunchyroll or HIDIVE, add `--nosess` to ignore saved sign-ins for that command. For example, `anidl --service crunchy --check-auth --nosess` reports missing slots even when saved logins exist. Public commands can still use anonymous access. An explicit sign-in with `--nosess` validates the login and discards it when AniDL exits. Your saved logins stay in place for later commands.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service crunchy --check-auth
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service crunchy --check-auth
```

</details>

Previews and downloads check the sign-ins needed for the selected streams, including subtitles and multi-dub downloads.

Exit status 0 means all three sessions passed. Status 1 means at least one is missing, rejected or unverified. If you only use Android TV, for example, its row can say **Valid** while the overall command exits with status 1.

## HIDIVE and ADN

ADN is disabled until maintenance can be completed.

Use `--auth` to sign in to HIDIVE from the terminal. This saves the API sign-in used for both streaming tracks by default. Rev10 also lets you enter the same credentials in an AniDL window with `--service hidive --device api`, or save a separate Web, Android phone or Android TV sign-in. [Web](#hidive-web-sign-in) · [Android phone](#hidive-android-phone-sign-in) · [Android TV](#hidive-android-tv-activation)

<details>
<summary>🪟 Windows — PowerShell</summary>

**HIDIVE**

```powershell
.\aniDL.exe --service hidive --auth
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

**HIDIVE**

```sh
./aniDL --service hidive --auth
```

</details>

Enter your username or email at `[Q] LOGIN/EMAIL:` and your password at `[Q] PASSWORD:`. Press **Enter** after each. Once you’ve signed in, continue to [HIDIVE streaming](GET-STARTED.md#hidive-streaming).

### HIDIVE Web sign-in

Run one of these commands from the extracted folder to open the HIDIVE website in an AniDL window. On Windows, replace `./aniDL` with `.\aniDL.exe`.

| Browser identity | Command |
| --- | --- |
| Firefox (default) | `./aniDL --service hidive --device web` |
| Firefox (explicit) | `./aniDL --service hidive --device web firefox` |
| Chrome | `./aniDL --service hidive --device web chrome` |

Select a viewing profile if HIDIVE asks. The window closes automatically once AniDL verifies and saves the Web session, including when HIDIVE takes you straight to home. Both browsers use the same Web slot. A successful Web sign-in activates it and preserves the other slots. Cancelling or failing to sign in preserves all saved sessions and the active selection.

### HIDIVE Android phone sign-in

Open the sign-in window from your extracted AniDL folder.

| Terminal | Sign-in command |
| --- | --- |
| Windows PowerShell | `.\aniDL.exe --service hidive --device android` |
| Linux or macOS | `./aniDL --service hidive --device android` |

Enter your HIDIVE email and password. Choose a viewing profile and enter its PIN if prompted. AniDL closes the window after verifying and saving the Android session.

**For offline viewing**, continue to [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads).

**For streaming**, use `--vstream android` for video or `--astream android` for audio. The example below previews series 3926, episode 13 with the English dub, then downloads it with the same track selections.

<details>
<summary>Show Android phone streaming commands</summary>

On Windows, replace `./aniDL` with `.\aniDL.exe`.

```sh
./aniDL --service hidive --srz 3926 -e 13 --dubLang eng --vstream android --astream android --dry-run
./aniDL --service hidive --srz 3926 -e 13 --dubLang eng --vstream android --astream android
```

</details>

The phone session retains its selected viewing profile and any device ID HIDIVE returns. It renews at `POST https://hidive.api.onvesper.com/api/v2/token/refresh` with the phone app key.

### HIDIVE Android TV activation

Run `./aniDL --service hidive --device androidtv` to display a TV PIN and open the [HIDIVE approval page](https://www.hidive.com/tv-login). On Windows, replace `./aniDL` with `.\aniDL.exe` here and in the examples below.

If the browser does not open, use the link printed in the terminal. Enter the displayed PIN while the countdown is active. When HIDIVE asks, choose a viewing profile in the terminal. A successful activation replaces the saved TV login and makes it active for status. The TV session renews at `POST https://tv.api.onvesper.com/api/v2/token/refresh` with the TV app key.

`--device androidtv --dry-run` requests and displays a PIN. It skips the browser launch and approval. To preview and then download with the TV session for both tracks, use the same selectors in both commands.

<details>
<summary>Show Android TV preview and download commands</summary>

```sh
./aniDL --service hidive --srz 3926 -e 13 --dubLang eng --vstream androidtv --astream androidtv --dry-run
./aniDL --service hidive --srz 3926 -e 13 --dubLang eng --vstream androidtv --astream androidtv
```

</details>

### Check your saved HIDIVE sign-in

Run `--service hidive --check-auth` to check all four sign-ins. AniDL renews each saved session with its own credentials and verifies the account profile. Missing sessions show `Not present`. A missing or invalid session lists its sign-in command. The check exits 0 when all four pass and 1 otherwise. You can still stream using only the sessions your selected tracks require. An HTTP 429 stops further online checks. Add `--nosess` to treat the sign-in slots as empty for this check while keeping your saved sessions.

The most recent successful sign-in becomes active for status and replaces only its own slot. Checking the slots preserves that choice. AniDL migrates older saved sessions on the next successful save.

| Streaming track | CLI option | Setting in `cli-defaults.yml` | Default |
| --- | --- | --- | --- |
| Video | `--vstream` | `vstream` under `hidive:` | `api` |
| Audio | `--astream` | `astream` under `hidive:` | `api` |

Each track accepts `api`, `web`, `android` or `androidtv`. If you have only one sign-in, select it for both tracks. If you mix two sign-ins, both must belong to the same account. A missing or invalid selection stops the preview or download and prints the sign-in command. Flat defaults migrate older `hd-vstream` and `hd-astream` keys to `hidive:`. If your file already has a group, move any remaining top-level settings into `hidive:` yourself. [HIDIVE streaming examples](GET-STARTED.md#hidive-streaming) · [CLI defaults and migration](GET-STARTED.md#set-defaults-and-output-paths)

For streaming, each selected sign-in tries V5 first and uses V4 as a fallback when the V5 route or DASH source is unavailable. The same saved sign-in owns both attempts. With `--offline-lic`, AniDL uses the saved Android phone sign-in for both tracks regardless of your stream settings. [HIDIVE offline downloads](GET-STARTED.md#hidive-offline-downloads)

The account line shows the account email, for example `USER: viewer@example.com`. When available, `Your Country` shows the country HIDIVE reports for the current connection. A country lookup failure leaves this line out and does not invalidate a verified sign-in. Use `--debug` on status or playback to see the saved sign-in type, Web browser or saved viewing profile where available. Status can reuse cached email. After a successful catalog check on an older login, it can fetch missing account details within the catalog request deadline. If email is unavailable, AniDL omits the `USER` line.

<details>
<summary>🪟 Windows — PowerShell</summary>

```powershell
.\aniDL.exe --service hidive --check-auth
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

```sh
./aniDL --service hidive --check-auth
```

</details>

[Back to the service overview](README.md#services)
