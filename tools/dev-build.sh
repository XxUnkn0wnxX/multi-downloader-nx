#!/bin/sh
# The two Unix launchers start this script from the source root.
set -eu

fail() {
    printf '[AniDL] %s\n' "$1" >&2
    exit 1
}

update_checkout() {
    if [ ! -e .git ]; then
        echo '[AniDL] Source snapshot. Building the files in this folder.'
        return
    fi
    if ! git --version >/dev/null 2>&1; then
        sh tools/install-build-tool.sh git || :
        if ! git --version >/dev/null 2>&1; then
            echo '[AniDL] Building local files without updating. Install Git from https://git-scm.com/ to enable updates.'
            return
        fi
    fi
    if ! git symbolic-ref --quiet HEAD >/dev/null ||
       ! git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' >/dev/null 2>&1; then
        echo '[AniDL] No tracked branch available. Building local files.'
        return
    fi
    changes=$(git status --porcelain --untracked-files=normal) || fail 'Cannot check local changes.'
    if [ -n "$changes" ]; then
        echo '[AniDL] Local changes found. Building local files without updating.'
        return
    fi
    echo '[AniDL] Checking the current branch for updates...'
    git pull --ff-only --no-rebase --no-autostash --no-recurse-submodules || fail 'Git update failed. Resolve the error before rebuilding.'
}

check_node() {
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)' 2>/dev/null
}

check_pnpm() {
    version=$(pnpm --version 2>/dev/null) && [ "${version%%.*}" -ge 10 ] 2>/dev/null
}

setup_tools() {
    if ! check_node; then
        # Homebrew's versioned Node formula can be installed without being on PATH.
        if command -v brew >/dev/null 2>&1 && prefix=$(brew --prefix node@22 2>/dev/null); then
            export PATH="$prefix/bin:$PATH"
        fi
        check_node || { sh tools/install-build-tool.sh node && check_node; } ||
            fail 'Install Node.js 22.19.0 or newer from https://nodejs.org/ and retry.'
    fi
    if ! check_pnpm; then
        export PATH="$PWD/.tmp/build-tools/node_modules/.bin:$PATH"
        check_pnpm || { sh tools/install-build-tool.sh pnpm && check_pnpm; } ||
            fail 'Install pnpm 10 or newer from https://pnpm.io/installation and retry.'
    fi
}

main() {
    platform=$1
    shift
    case "$platform" in
        macos) usage='Usage: ./dev-build-macos.zsh [--package | --local]' ;;
        linux) usage='Usage: ./dev-build-linux.sh [--package | --local]' ;;
        *) fail 'Use dev-build-macos.zsh on macOS or dev-build-linux.sh on Linux.' ;;
    esac
    [ "$#" -le 1 ] || fail "$usage"
    case ${1-} in
        -h|--help) echo "$usage"; return ;;
        ''|--package|--local) ;;
        *) fail "$usage" ;;
    esac
    case "$platform:$(uname -s)" in
        macos:Darwin|linux:Linux) ;;
        *) fail 'Use dev-build-macos.zsh on macOS or dev-build-linux.sh on Linux.' ;;
    esac
    [ -f pnpm-lock.yaml ] || fail 'Run the launcher from a complete AniDL source checkout.'
    update_checkout
    setup_tools

    target=prebuild-cli
    output=lib/index.js
    if [ "${1-}" != --local ]; then
        case $(uname -m) in
            x86_64|amd64) arch=x64 ;;
            arm64|aarch64) arch=arm64 ;;
            *) fail 'Packaging requires an x64 or ARM64 host.' ;;
        esac
        if [ "$platform" = linux ] && [ -f /etc/alpine-release ]; then platform=alpine; fi
        target=build-$platform-$arch-cli
        output=lib/_builds/multi-downloader-nx-$platform-$arch-cli.7z
    fi
    echo '[AniDL] Installing the locked dependencies...'
    pnpm install --frozen-lockfile
    echo '[AniDL] Building the CLI. The prebuild replaces generated files and keeps lib/.AniDL.'
    pnpm run "$target"
    printf '[AniDL] Ready in %s\n' "$output"
}

main "$@"
