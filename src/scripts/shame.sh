#!/bin/bash
set -euo pipefail
BASE_URL=__BASE_URL__
[ "$(uname -s)" = Darwin ] || { printf 'This script supports macOS only.\n' >&2; exit 1; }
# curl | bash uses stdin for code; interact with the terminal separately.
exec 3<> /dev/tty
DIR="$HOME/.config/lock-reminder"
FILE="$DIR/device-id"
umask 077
mkdir -p "$DIR"
if [ ! -f "$FILE" ]; then
  DEVICE=$(uuidgen | tr '[:upper:]' '[:lower:]')
  # Only the process that creates the file may register or clean it up.
  (set -o noclobber; printf '%s\n' "$DEVICE" > "$FILE") || { printf 'Registration already started. Try again shortly.\n' >&3; exit 1; }
  trap 'rm -f "$FILE"' EXIT
  trap 'exit 1' INT TERM HUP
  printf 'Your name on the shame board: ' >&3
  IFS= read -r NAME <&3
  curl --fail-with-body --silent --show-error --connect-timeout 5 --max-time 10 \
    -H "Authorization: Bearer $DEVICE" --data-urlencode "name=$NAME" "$BASE_URL/api/register"
  # Preserve the registered identity even if starting the session fails.
  trap - EXIT INT TERM HUP
fi
IFS= read -r DEVICE < "$FILE"
[[ "$DEVICE" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || { printf 'Invalid device registration.\n' >&2; exit 1; }
chmod 600 "$FILE"
request() {
  curl --fail-with-body --silent --show-error --connect-timeout 2 --max-time 3 \
    -H "Authorization: Bearer $DEVICE" --data-urlencode "session=${SESSION:-}" "$BASE_URL/api/$1"
}
SESSION=$(request start)
[[ "$SESSION" =~ ^[0-9a-f-]{36}$ ]] || { printf 'Could not start a session.\n' >&2; exit 1; }
finish() {
  trap - EXIT INT TERM HUP
  request stop >/dev/null 2>&1 || true
  printf '\nTimer stopped. Lock it next time.\n' >&3
}
trap finish EXIT
trap 'exit 0' INT TERM HUP
printf '\n  SHAME. Your screen was left unlocked.\n\n  Press Enter when you return to stop the timer.\n\n' >&3
while true; do
  if SECONDS_COUNT=$(request heartbeat); then
    printf '\r  Counted shame: %ss   ' "$SECONDS_COUNT" >&3
  else
    printf '\n  Connection interrupted or session ended. Re-run to try again.\n' >&3
    exit 1
  fi
  # Bash 3.2 on macOS supports integer read timeouts. No background process survives exit.
  if IFS= read -r -t 1 -u 3 ANSWER; then break; fi
done
