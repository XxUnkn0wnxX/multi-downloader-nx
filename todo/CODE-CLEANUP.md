# 🧹 Code cleanup and shared CLI options

**Draft TODO.** Simplify the download code and aim for one set of CLI options across Crunchyroll, HIDIVE and ADN wherever they support the same features. The syntax ideas below are proposals only.

## Untangle the download flow

- [ ] Start with `downloadEpisode` and `downloadMediaList` in [crunchy.ts](../crunchy.ts). Separate track selection, transfer and session cleanup into smaller steps. Keep preview and download on the same selection path and each track tied to its owning session.
- [ ] Look for repeated work such as ordering tracks or checking output files. Share the implementation where the rules match and keep exceptions in the relevant provider.
- [ ] Resolve options once per command or archive entry. Pass the result to providers and the HTTP client so they no longer rely on mutable CLI state.

## Simplify the CLI

- [ ] Compare the [existing options](../docs/ARGUMENTS.md) across services, including accepted values and defaults. Use one flag for each shared task and list any service-specific limits in help.
- [ ] Let an existing flag take an optional value when that removes a second flag. For Crunchyroll’s `--new`, keep `--raw` for printing and consider `--raw FILE` in place of `--raw --rawoutput FILE` to also save a copy.
- [ ] Group related actions under one new option when no existing flag fits. For example, `--check auth` and `--check status` could replace `--check-auth` and `--check-status`.
- [ ] Retire duplicate or obsolete features once scripts, saved settings and archive entries have a migration path. Keep old flags as aliases during the transition where practical.

## Keep existing setups working

Use the [grouped defaults](../docs/GET-STARTED.md#cli-defaults) to share settings under `global:` and override them under `crunchyroll:`, `hidive:` or `adn:`. Explicit CLI values still win. A shared flag can have different defaults. For example, `--vstream` defaults to `androidtv` on Crunchyroll and `api` on HIDIVE.

Check each change against existing commands, saved defaults and archive replay. Compare previews with completed downloads, preserve current ADN behavior and [update the CLI reference](../docs/DEVELOPMENT.md#update-the-cli-docs) when options change.

[Back to the developer guide](../docs/DEVELOPMENT.md)
