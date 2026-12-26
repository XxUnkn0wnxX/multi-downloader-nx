#!/bin/sh
CDPATH='' cd -P "$(dirname "$0")" || exit 1
set -- linux "$@"
. tools/dev-build.sh
