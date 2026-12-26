@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
set "mode=package"
if "%~1"=="" goto argumentsValid
if not "%~2"=="" goto invalidArguments
if /i "%~1"=="--install-7zip" goto argumentsValid
if /i "%~1"=="--package" goto argumentsValid
if /i "%~1"=="--local" (
    set "mode=local"
    goto argumentsValid
)
if /i "%~1"=="-h" goto showUsage
if /i "%~1"=="--help" goto showUsage
goto invalidArguments

:showUsage
echo Usage: dev-build-windows.cmd [--package^|--local^|-h^|--help]
exit /b 0

:invalidArguments
>&2 echo Usage: dev-build-windows.cmd [--package^|--local^|-h^|--help]
exit /b 2

:argumentsValid
pushd "%~dp0" || exit /b 1
if not exist "pnpm-lock.yaml" (
    echo [AniDL] Extract the full source folder before running this launcher.
    popd
    exit /b 1
)
set "interactive="
if /i "%CI%"=="false" set "CI="
if defined CI goto toolsReady
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { exit 1 }"
if not errorlevel 1 set "interactive=yes"

:toolsReady
if /i "%~1"=="--install-7zip" goto install7Zip

:update
if not exist ".git" (
    echo [AniDL] Source snapshot. Building the files in this folder.
    goto start
)
call git --version >nul 2>&1 || goto locateGit
call git symbolic-ref --quiet --short HEAD || (
    echo [AniDL] No current branch. Building local files without updating.
    goto start
)
call git rev-parse --abbrev-ref --symbolic-full-name "@{upstream}" 2>nul || (
    echo [AniDL] No upstream configured. Building local files without updating.
    goto start
)
rem Explicitly include untracked files even when status.showUntrackedFiles is disabled.
set "statusOK="
set "dirty="
for /f "tokens=1" %%S in ('git status --porcelain --untracked-files^=normal ^&^& echo OK') do (
    if "%%S"=="OK" (set "statusOK=yes") else (set "dirty=yes")
)
if not defined statusOK goto gitFailed
if defined dirty (
    echo [AniDL] Local changes found. Building local files without updating.
    goto start
)
echo [AniDL] Checking the current branch for updates...
rem Parse this block before pulling, since the update can replace this launcher.
(
    call git pull --ff-only --no-rebase --no-autostash --no-recurse-submodules || goto gitFailed
    goto start
)

:locateGit
if exist "%ProgramFiles%\Git\cmd\git.exe" set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
call git --version >nul 2>&1 && goto update
if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "PATH=%LOCALAPPDATA%\Programs\Git\cmd;%PATH%"
call git --version >nul 2>&1 && goto update
if not defined interactive goto gitHelp
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" --version >nul 2>&1 || goto gitHelp
"%SystemRoot%\System32\choice.exe" /C YN /M "Install Git with WinGet"
if not "%errorlevel%"=="1" goto gitHelp
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" install --id Git.Git --exact --source winget || goto gitHelp
if exist "%ProgramFiles%\Git\cmd\git.exe" set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "PATH=%LOCALAPPDATA%\Programs\Git\cmd;%PATH%"
call git --version >nul 2>&1 && goto update

:gitHelp
echo [AniDL] Git is unavailable. Install Git for Windows from https://git-scm.com/download/win and reopen the launcher.
echo [AniDL] Building local files without updating.
goto start

:gitFailed
echo [AniDL] Git could not safely update this checkout. Resolve the error above and try again.
if defined interactive pause
popd
exit /b 1

:start
call :build
set "result=%errorlevel%"
if not "%result%"=="0" echo [AniDL] Build stopped. See the message above and docs\DEVELOPMENT.md.
popd
if defined interactive pause
exit /b %result%

:build
set "target=x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "target=arm64"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "target=arm64"
if /i "%mode%"=="local" goto localBuild
if exist "lib\" (
    echo [AniDL] Rebuilding the Windows %target% CLI. The prebuild replaces generated files and keeps lib\.AniDL.
) else (
    echo [AniDL] Building the Windows %target% CLI.
)
set "ready=lib\_builds\multi-downloader-nx-windows-%target%-cli.7z"
set "target=build-windows-%target%-cli"
goto buildTools

:localBuild
echo [AniDL] Building the local CLI without packaging.
set "target=prebuild-cli"
set "ready=lib\index.js"

:buildTools
set "PATH=%PATH%;%ProgramFiles%\nodejs;%APPDATA%\npm;%LOCALAPPDATA%\pnpm"
call :checkNode && goto pnpm
set "PATH=%ProgramFiles%\nodejs;%PATH%"
call :checkNode && goto pnpm
echo [AniDL] Node.js 22.19.0 or newer is required.
if not defined interactive goto nodeHelp
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" --version >nul 2>&1 || goto nodeHelp
"%SystemRoot%\System32\choice.exe" /C YN /M "Install or update Node.js LTS with WinGet"
if not "%errorlevel%"=="1" goto nodeHelp
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" install --id OpenJS.NodeJS.LTS --exact --source winget || goto nodeHelp
call :checkNode || goto nodeHelp

:pnpm
node.exe --version
call :checkPnpm && goto dependencies
set "PATH=%CD%\.tmp\build-tools\node_modules\.bin;%PATH%"
call :checkPnpm && goto dependencies
echo [AniDL] pnpm 10 or newer is required.
if not defined interactive goto pnpmHelp
"%SystemRoot%\System32\choice.exe" /C YN /M "Install pnpm 12.31.0 with npm in this checkout only"
if not "%errorlevel%"=="1" goto pnpmHelp
call npm.cmd install --prefix .tmp\build-tools --no-save --no-package-lock --no-fund --no-audit pnpm@12.31.0 || goto pnpmHelp
call :checkPnpm || goto pnpmHelp

:dependencies
echo [AniDL] Installing the locked dependencies...
call pnpm install --frozen-lockfile || exit /b 1
echo [AniDL] Building the CLI...
call pnpm run %target% || exit /b 1
echo [AniDL] Ready in %ready%
exit /b 0

:checkNode
node.exe -e "const [major,minor]=process.versions.node.split('.').map(Number); process.exit(major>22 || (major===22 && minor>=19) ? 0 : 1)" >nul 2>&1
exit /b %errorlevel%

:checkPnpm
call pnpm --version 2>nul | node.exe -e "const version=require('node:fs').readFileSync(0,'utf8').trim(); process.exit(parseInt(version,10)>=10 ? 0 : 1)"
exit /b %errorlevel%

:nodeHelp
echo [AniDL] Install Node.js LTS from https://nodejs.org/ and reopen the launcher.
exit /b 1

:pnpmHelp
echo [AniDL] Install pnpm from https://pnpm.io/installation and reopen the launcher.
exit /b 1

rem Called only by the shared packaging preflight. Do not update or start a second build.
:install7Zip
popd
if not defined interactive exit /b 1
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" --version >nul 2>&1 || exit /b 1
"%SystemRoot%\System32\choice.exe" /C YN /M "Install 7-Zip with WinGet"
if not "%errorlevel%"=="1" exit /b 1
"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" install --id 7zip.7zip --exact --source winget --no-upgrade
exit /b %errorlevel%
