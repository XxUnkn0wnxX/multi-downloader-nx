#!/usr/bin/env zsh
CDPATH='' cd -P "$(dirname "$0")" || exit 1
set -- macos "$@"
. tools/dev-build.sh
