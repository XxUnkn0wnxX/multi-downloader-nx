# 🔑 Sign in to a service

[🚀 Getting started](GET-STARTED.md) · [📺 Crunchyroll](#crunchyroll) · [🔐 HIDIVE and ADN](#hidive-and-adn)

Open a terminal in your extracted AniDL folder. Windows examples use PowerShell; the `.\aniDL.exe` command also works in Command Prompt. Choose **Linux and macOS** for Terminal.

## Crunchyroll

🔄 **Previously used `--auth` for Crunchyroll phone sign-in?** Use `--service crunchy --device android`. HIDIVE and ADN use `--auth`.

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

On `endpoints-update`, `--device web` and `--device web firefox` sign in with Firefox. Use `--device web chrome` to sign in with Chrome. Cookie imports through `--token` also use Chrome. Each successful sign-in or import replaces the same saved web session. You can copy it to another host and select it for either track with `--vstream web` or `--astream web`. If your saved session uses Safari, sign in again with Firefox or Chrome for web playback. AniDL cannot download FairPlay HLS.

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

*Example with a test cookies file and a simulated sign-in. A successful import ends with “Session saved.”*

If AniDL cannot read the file, check the quoted path. If Crunchyroll rejects the cookie, sign in to Crunchyroll again and use a fresh cookie. Keep the cookie and the file private.

[Continue to your first Crunchyroll download](GET-STARTED.md#find-and-download-one-episode).

### Check your saved Crunchyroll sign-ins

Run `--service crunchy --check-auth` by itself to refresh and verify your saved Android TV, Android phone and web sessions. Refreshing can update `config/cr_token.yml`. AniDL makes up to three refresh attempts per saved session after temporary failures, with a one-second pause between attempts. It reports an unverified session after temporary failures and gives the sign-in command for missing or rejected sessions.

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

HIDIVE and ADN still use `--auth`. Run the command for **one** service. AniDL will ask for your username or email, then your password. On HIDIVE, `--auth` (terminal) and `--device api` (AniDL window) use the same API login. Choose either one. Both save to the API slot, and the window closes after a successful save.

<details>
<summary>🪟 Windows — PowerShell</summary>

**HIDIVE**

```powershell
.\aniDL.exe --service hidive --auth
```

**ADN**

```powershell
.\aniDL.exe --service adn --auth
```

</details>

<details>
<summary>💻 Linux and macOS — Terminal</summary>

**HIDIVE**

```sh
./aniDL --service hidive --auth
```

**ADN**

```sh
./aniDL --service adn --auth
```

</details>

Enter your username or email at `[Q] LOGIN/EMAIL:` and your password at `[Q] PASSWORD:`. Press **Enter** after each.

### HIDIVE Web sign-in

Run one of these commands to sign in on the HIDIVE website in an AniDL window.

| Browser identity | Command |
| --- | --- |
| Firefox (default) | `anidl --service hidive --device web` |
| Firefox (explicit) | `anidl --service hidive --device web firefox` |
| Chrome | `anidl --service hidive --device web chrome` |

Select a viewing profile if HIDIVE asks. The window closes automatically once AniDL verifies and saves the Web session, including when HIDIVE takes you straight to home. Both browsers use the same Web slot. A successful Web sign-in activates it and preserves the other slots. Cancelling or failing to sign in preserves all saved sessions and the active selection.

### HIDIVE Android phone sign-in

Run `anidl --service hidive --device android` to open the AniDL sign-in window. Enter your HIDIVE email and password, then choose a viewing profile if prompted. Enter the profile PIN if HIDIVE requires one. AniDL closes the window after verifying and saving the Android session. The phone session retains its selected viewing profile and any device ID HIDIVE returns. It renews at `POST https://hidive.api.onvesper.com/api/v2/token/refresh` with the phone app key.

Use `--vstream android` for video or `--astream android` for audio. For example, preview series 3926, episode 13 with the English dub, then download it with the same track selections.

```sh
anidl --service hidive --srz 3926 -e 13 --dubLang eng --vstream android --astream android --dry-run
anidl --service hidive --srz 3926 -e 13 --dubLang eng --vstream android --astream android
```

### HIDIVE Android TV activation

Run `anidl --service hidive --device androidtv` to display a TV PIN and open the HIDIVE approval page. If the browser does not open, use the link printed in the terminal. Enter the displayed PIN while the countdown is active. When HIDIVE asks, choose a viewing profile in the terminal. A successful activation replaces the saved TV login and makes it active for status. The TV session renews at `POST https://tv.api.onvesper.com/api/v2/token/refresh` with the TV app key. [HIDIVE TV approval page](https://www.hidive.com/tv-login)

`--device androidtv --dry-run` requests and displays a PIN. It skips the browser launch and approval. To preview and then download with the TV session for both tracks, use the same selectors in both commands.

```sh
anidl --service hidive --srz 3926 -e 13 --dubLang eng --vstream androidtv --astream androidtv --dry-run
anidl --service hidive --srz 3926 -e 13 --dubLang eng --vstream androidtv --astream androidtv
```

### Check your saved HIDIVE sign-in

In an `endpoints-update` build, run `--service hidive --check-auth` to check your saved sessions. Add `--nosess` to see how the command behaves with empty slots. AniDL checks API, Web, Android phone and Android TV. Each saved sign-in renews with its own credentials and must pass an account profile request. Missing slots report `Not present`, and missing or invalid slots include the command to sign in. The check exits 0 when all four pass and 1 otherwise. A live HTTP 429 stops further online checks.

HIDIVE keeps one API, one Web, one Android phone and one Android TV slot. The most recent successful sign-in replaces its own slot and selects it for status. Checking the saved slots preserves that choice. For media, use `--vstream` and `--astream` to choose `api`, `web`, `android` or `androidtv` independently. Each omitted flag uses its HIDIVE config setting (`hd-vstream` or `hd-astream`), defaulting to `api`. If you used `hidiveVstream` or `hidiveAstream` in an earlier build, rename those keys to `hd-vstream` and `hd-astream`. A preview or download needs the sign-ins for its selected tracks. If one is missing or invalid, AniDL stops and gives the sign-in command. With only a Web, phone or TV login, select that type for both tracks. Mixed selections require matching account identities in the two saved sessions. Existing token files migrate on the next successful save.

Each selected sign-in tries V5 for episode playback and uses V4 as a fallback when the V5 route or DASH source is unavailable. The same saved sign-in owns both attempts.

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
