#!/bin/sh
set -eu

# Finder opens this wrapper in Terminal; share the Unix launcher.
exec "$(dirname "$0")/open-here-linux.sh" --inside-terminal
