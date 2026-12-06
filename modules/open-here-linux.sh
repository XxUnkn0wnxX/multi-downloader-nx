#!/bin/sh
set -eu

# Use the launcher's location, not the caller's working directory.
case "$0" in
	/*) launcher=$0 ;;
	*) launcher=$PWD/$0 ;;
esac
folder=$(CDPATH= cd -P "$(dirname "$launcher")" && pwd)
cd "$folder"

if [ -t 0 ]; then
	usable_shell() {
		case "$1" in
			/*) [ -f "$1" ] && [ -x "$1" ] ;;
			*) return 1 ;;
		esac
	}
	shell=${SHELL:-}
	if ! usable_shell "$shell"; then
		case "$(uname -s)" in
			Darwin)
				shell=$(dscl . -read "/Users/$(id -un)" UserShell 2>/dev/null | sed 's/^UserShell: //' || true)
				usable_shell "$shell" || shell=/bin/zsh
				;;
			Linux)
				shell=$(getent passwd "$(id -u)" 2>/dev/null | awk -F: '{print $7}' || true)
				;;
		esac
	fi
	usable_shell "$shell" || shell=/bin/sh
	exec "$shell" -i
fi

# Prevent another launch if a terminal opener did not provide a terminal.
if [ "${1:-}" = "--inside-terminal" ]; then
	printf '%s\n' 'AniDL could not open an interactive terminal. Open a terminal in the installation folder and try again.' >&2
	exit 1
fi

case "$(uname -s)" in
	Darwin)
		exec open -a Terminal "$folder/open-here-macos.command"
		;;
	Linux)
		if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
			for terminal in x-terminal-emulator gnome-terminal konsole xfce4-terminal mate-terminal xterm; do
				command -v "$terminal" >/dev/null 2>&1 || continue
				case "$terminal" in
					gnome-terminal) exec "$terminal" -- "$folder/open-here-linux.sh" --inside-terminal ;;
					xfce4-terminal|mate-terminal) exec "$terminal" -x "$folder/open-here-linux.sh" --inside-terminal ;;
					*) exec "$terminal" -e "$folder/open-here-linux.sh" --inside-terminal ;;
				esac
			done
		fi
		;;
esac

printf '%s\n' 'No supported desktop terminal found. Open a terminal in the AniDL installation folder and run ./open-here-linux.sh.' >&2
exit 1
