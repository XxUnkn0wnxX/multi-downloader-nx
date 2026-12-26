#!/bin/sh
# Only offer installation in an interactive developer terminal.
set -eu
[ -t 0 ] && [ -t 1 ] || exit 1
case ${CI-} in ''|false) ;; *) exit 1 ;; esac

confirm() {
    printf '[AniDL] Run %s? [y/N] ' "$*"
    IFS= read -r answer || exit 1
    case $answer in [yY]|[yY][eE][sS]) exec "$@" ;; *) exit 1 ;; esac
}

case $1 in
    git) set -- git ;;
    node) set -- nodejs npm ;;
    pnpm)
        command -v npm >/dev/null 2>&1 || exit 1
        confirm npm install --prefix .tmp/build-tools --no-save --no-package-lock --no-fund --no-audit pnpm@12.31.0 ;;
    7zip) set -- 7zip ;;
    *) exit 1 ;;
esac

if command -v brew >/dev/null 2>&1; then
    case $1 in nodejs) set -- node@22 ;; 7zip) set -- sevenzip ;; esac
    set -- brew install "$@"
elif [ "$(uname -s)" = Linux ]; then
    if command -v apk >/dev/null 2>&1; then set -- apk add "$@"
    elif command -v apt-get >/dev/null 2>&1; then set -- apt-get install "$@"
    elif command -v dnf >/dev/null 2>&1; then set -- dnf install "$@"
    elif command -v pacman >/dev/null 2>&1; then set -- pacman -S --needed "$@"
    else exit 1
    fi
    if [ "$(id -u)" != 0 ]; then
        command -v sudo >/dev/null 2>&1 || exit 1
        set -- sudo "$@"
    fi
else
    exit 1
fi

confirm "$@"
