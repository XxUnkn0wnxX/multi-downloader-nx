# 🛠️ Crunchyroll sign-in maintenance notes

AniDL keeps separate Crunchyroll sessions for Android phone, Android TV and browser sign-in. If a login stops working, use the checkpoints below to find which step failed and when AniDL can replace the saved session.

For the terminal walkthrough, see the [🔑 Crunchyroll sign-in guide](AUTHENTICATION.md#crunchyroll). The implementation links on this page point into the source checkout. To follow them from a downloaded CLI, [open the maintenance notes on GitHub](https://github.com/XxUnkn0wnxX/multi-downloader-nx/blob/develop/docs/CRUNCHYROLL-AUTH.md).

Run `--service crunchy --check-auth` to check Crunchyroll. If Crunchyroll is your [saved service](GET-STARTED.md#cli-defaults), `--check-auth` and `--service --check-auth` also work. Run `--service crunchy --help` to see the Crunchyroll options, or add `--device` or `--token` **(Crunchyroll only)** after the service to open its sign-in help.

| CLI option **(Crunchyroll only)** | Input to check first | Required before saving |
| --- | --- | --- |
| `--device android` | Email and password in the Crunchyroll sign-in window | Matching callback and browser device ID, usable tokens, profile lookup and CMS authorization |
| `--device androidtv` | User code entered on the TV activation page | Provider approval, usable tokens, profile lookup and fresh CMS authorization |
| `--device web` with optional `firefox` or `chrome` | Sign-in completed in the Crunchyroll window | Web session cookie and device ID from the same login, successful exchange, profile lookup and fresh CMS authorization |
| `--token` | Browser cookie value or cookies file | Successful web-cookie exchange, profile lookup and fresh CMS authorization |

Device sign-in previews **(Crunchyroll only)** show the terminal prompts and then cancel automatically.

<details>
<summary>Show device sign-in preview commands</summary>

```sh
aniDL --service crunchy --device android --dry-run
aniDL --service crunchy --device androidtv --dry-run
aniDL --service crunchy --device web --dry-run
```

</details>

Phone and web previews cancel before preparing the window runtime. TV preview requests a real device code and reports its initial expiry, then cancels before opening the activation page or polling for approval. All three previews leave the saved sessions untouched.

## Android phone callback

The following example shows the URL shape. Both values are placeholders.

<details>
<summary>Show an example Android callback URL</summary>

```text
https://sso.crunchyroll.com/android/oauth-callback?code=EXAMPLE_CODE&state=ENCODED_STATE
```

</details>

- **Address.** AniDL expects the HTTPS origin `https://sso.crunchyroll.com` and the exact path `/android/oauth-callback`. It rejects embedded usernames or passwords, a fragment, and an OAuth `error` parameter.
- **Query.** There must be exactly one `code` and one `state`. The decoded code must contain 1–2,048 printable ASCII characters, excluding spaces. The callback is limited to 8,192 bytes.
- **State.** The URL-decoded value must match the state issued for this attempt. AniDL generates it in the form `{"flow":"SIGN_IN","flowRoot":"EXAMPLE_UUID"}`, with a fresh UUID each time. Query order and unrelated extra fields are allowed.
- **Device ID.** The window verifies that the authorize redirect used the `device_id` cookie from that attempt’s password response. AniDL uses the same ID in the exchange and names the device `Pixel 7 (Android 16)`.
- **Exchange.** AniDL sends the code and verifier from the same attempt, validates the returned tokens and account, and checks profile and CMS access before saving. A failed sign-in leaves the saved session intact.

- If the **window does not start**, check the [desktop requirements and ZIP location](AUTHENTICATION.md#android-phone-or-tablet). AniDL verifies the ZIP before extraction and downloads a verified replacement if the ZIP is missing or corrupt.
- **Runtime override.** Set `ANIDL_CRUNCHY_PHONE_WEBVIEW` in your shell to use a compatible Electron executable by its absolute path. Use the version pinned for that platform in the [runtime manifest](../modules/crunchyroll-signin-runtimes.json). The macOS packages use Electron 37 for Big Sur compatibility. Electron 37 no longer receives updates. [Electron support schedule](https://releases.electronjs.org/schedule)
- If the **callback or device ID could not be verified**, start a fresh phone sign-in. [Callback parser](../modules/module.crunchy-phone-auth.ts)
- For an **app settings warning**, check `phone_client_id` and `phone_client_secret` for missing or malformed values, or an explicit `invalid_client` response during sign-in or refresh. Report only the setting names and the stage that failed. [Bundled sign-in settings](DEVELOPMENT.md#bundled-sign-in-settings)

## Android TV approval

1. AniDL requests a code from the device-code endpoint on `www.crunchyroll.com`. The response includes a `user_code` to display and a separate `device_code` for polling. The CLI opens and prints `https://crunchyroll.com/activate`. The user enters the displayed code there.
2. AniDL polls the same host with the device name `SHIELD Android TV (Android 12)`. It reads `expires_in` in **seconds** and `interval` in **milliseconds**. HTTP 204 means approval is pending.
3. After approval, AniDL checks the returned tokens, fetches the profile and requests fresh CMS authorization. Only then does it save the TV session. An expired code needs a new activation attempt. A profile or CMS failure after approval points to a later stage.

If the activation page opens but approval never completes, compare the two code fields, the polling issuer, the time units and the provider’s pending response. [Device-code flow](../modules/module.crunchy-device-auth.ts) · [Provider validation and save](../crunchy.ts)

Saved TV sessions refresh through `www.crunchyroll.com`. A successful refresh records the `www` issuer for sessions that were originally issued by the beta host and keeps the saved device identity.

## Browser cookie inputs

Both `--device web [firefox|chrome]` and `--token` **(Crunchyroll only)** use `web_basic_auth_token` and save to the same portable web session selected by `--vstream web` and `--astream web`. `--device web` defaults to the platform-specific Firefox profile. `--device web firefox` selects it explicitly. `--device web chrome` and cookie imports use the Chrome profile. Refresh retains the saved web identity. A saved Safari session remains readable for account requests and its User-Agent can be used for subtitle requests. Sign in with Firefox or Chrome to use web playback. The phone client ID and secret apply only to Android phone sign-in and refresh. For a window sign-in failure, check whether the window supplied the cookies, then whether exchange, profile and CMS checks passed. For an import failure, check the input format below. [User walkthrough](AUTHENTICATION.md#browser-cookie)

| Input passed to `--token` **(Crunchyroll only)** | Accepted format |
| --- | --- |
| Cookie value | The `etp_rt` value, optionally prefixed with `etp_rt=`. The UUID-shaped value has hexadecimal groups of 8–4–4–4–12 characters. |
| Plain text file | A readable file containing that same value. Surrounding whitespace is allowed. |
| Netscape cookies file | Seven tab-separated fields per cookie row. AniDL looks for `etp_rt` on `crunchyroll.com` or one of its subdomains and recognizes `#HttpOnly_` rows. |

A file can have any name or extension. Quote paths with spaces. For a filename starting with a dash, an explicit path such as `./-cookies.txt` also works. Matching rows with the same cookie value count once. Conflicting valid values stop the import. If no valid matching value is present, the parser reports a missing or malformed cookie and stops before contacting the provider.

After parsing, AniDL exchanges the cookie with Crunchyroll and requires both profile and CMS authorization before saving the web session. For a well-formed cookie that fails to sign in, identify which of those three requests failed. [Cookie input parser](../modules/module.crunchy-token.ts) · [Web sign-in and save](../crunchy.ts)

## A sign-in or save stays busy

If the CLI says another AniDL instance is using `crunchy`, wait for that command to finish or press Ctrl-C in its terminal. On the next run AniDL checks the recorded PID and reclaims the service lock if that process has exited.

Device sign-in, refresh and session-file writes record the owning process ID. A later operation clears a lock when its owner has exited. A lock can also stay busy if the config folder is unwritable or an older AniDL version left a plain `.lock` file without an owner ID. In that case, close every AniDL process using that config, check folder permissions, and remove only the confirmed leftover lock. Keep `cr_token.yml`, which holds the saved sessions.

## Checking a provider change

Compare the first failing stage with the corresponding implementation above. For a changed redirect, record the scheme, host, path and query **names** from a fresh official phone sign-in. Use placeholders for all values. For an activation change, record the field names, time units and response status. For a cookie-format change, reproduce it with a synthetic cookie or export.

Run these checks from the repository root after installing its dependencies.

<details>
<summary>Show sign-in regression test commands</summary>

```sh
node tests/crunchy-token-input.mjs
node tests/crunchy-signin-lock.mjs
node tests/service-instance.mjs
node tests/crunchy-oauth-errors.mjs
node tests/crunchy-qall-args.mjs
node tests/crunchy-status-import.mjs
```

</details>

The offline fixtures cover callback parsing, provider rejection, TV approval and expiry, cookie imports, and preservation of saved sessions. A fresh sign-in with the affected client confirms current provider behavior. [Auth fixtures](../tests/crunchy-token-input.mjs) · [CLI parser tests](../tests/crunchy-qall-args.mjs) · [Entry-point tests](../tests/crunchy-status-import.mjs) · [Saved session format](../modules/module.crunchy-session-store.ts)

[Back to the developer guide](DEVELOPMENT.md#check-a-change) · [Fork changes](fork-changes.md)
