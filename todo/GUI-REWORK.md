# 🖥️ TODO: Desktop GUI rework

> [!NOTE]
> **Very low priority — deferred.** This is a rough idea for future work, not an active implementation plan. The CLI remains the fork’s primary focus.

## Rough direction

- Keep the existing AniDL CLI executable and TypeScript engine. Add an optional desktop launch mode, such as `aniDL --gui`, without changing existing CLI commands.
- Use Electron for the desktop interface, potentially retaining the existing React GUI. Reuse the packaged Electron runtime where practical rather than bundling it twice.
- Replace the current browser-based Express/WebSocket server with local IPC between the desktop interface and the AniDL engine. No listening port or persistent web daemon.
- Keep one implementation of provider operations, queue handling and download processing. The GUI should use structured requests and progress events, not parse human-readable CLI output.
- Preserve headless CLI operation without loading desktop libraries. The exact GUI design and supported features can be decided when work starts.

## Packaging

The desktop package would bundle the full CLI executable, Electron, GUI assets and required installation resources. The same installed CLI could still be called from a terminal; a desktop icon would launch the GUI.

| Platform | Possible desktop package |
| --- | --- |
| macOS x64 / ARM64 | `.app` / `.dmg` containing both the CLI and Electron |
| Windows x64 / ARM64 | Installer (e.g. `Program Files\AniDL`) and optional portable folder |
| Linux x64 / ARM64 | AppImage / native packages (e.g. `.deb`) |
| Alpine and headless targets | Keep the existing CLI-only packages |

Stage the desktop runtime at build time so the program does not need to unpack Electron into a protected installation directory or modify a signed macOS bundle at runtime. Keep the existing CLI-only release archives available.

## Shared AniDL home

- GUI and CLI use the same data root: `~/.AniDL/` on macOS/Linux or `%APPDATA%\AniDL\` on Windows.
- Preserve `ANIDL_HOME` and existing CLI `--home` behaviour.
- Share configuration, saved logins, archives, fonts, external tools, downloads and logs. Keep the installation separate from writable data and preserve the existing instance locks and session ownership.

## Build and release

- Use native GitHub Actions jobs for the relevant operating systems and architectures; reuse the existing tested AniDL source, pinned dependency/runtime caches and release checks.
- Keep the current CLI build and publication gates unchanged until desktop packaging has its own validation.
- Preserve Big Sur compatibility. The current macOS CLI uses Node 22, and the sign-in runtime uses Electron 37.10.3. Re-evaluate the appropriate compatible and maintained runtime when this work starts.
- Validate CLI invocation, desktop launch, shared data recovery, progress/cancellation, signing and package installation before considering a desktop release.

No implementation or packaging changes have been made.

[Back to the developer guide](../docs/DEVELOPMENT.md)
