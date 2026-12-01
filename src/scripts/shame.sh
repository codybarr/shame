#!/bin/bash
set -euo pipefail
BASE_URL=__BASE_URL__
NAMESPACE=lightcast-shame
[ "$(uname -s)" = Darwin ] || { printf 'This script supports macOS only.\n' >&2; exit 1; }
# curl | bash uses stdin for code; interact with the terminal separately.
exec 3<> /dev/tty
fail() { printf '%s\n' "$1" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM HUP

# The owner's identity is their SSH key: the first default key file, else the agent's first key.
KEY=
for candidate in "$HOME/.ssh/id_ed25519.pub" "$HOME/.ssh/id_ecdsa.pub" "$HOME/.ssh/id_rsa.pub"; do
  if [ -f "$candidate" ]; then KEY=$candidate; break; fi
done
if [ -z "$KEY" ]; then
  AGENT_KEY=$(ssh-add -L 2>/dev/null | grep -E '^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)) ' | head -n 1 || true)
  [ -n "$AGENT_KEY" ] || fail 'No SSH key found (~/.ssh/id_ed25519.pub, id_ecdsa.pub, id_rsa.pub or ssh-agent).'
  KEY="$WORK/agent.pub"
  printf '%s\n' "$AGENT_KEY" > "$KEY"
fi

# The email is only used the first time a key is seen; afterwards the server keeps its own record.
EMAIL_PATTERN='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
EMAIL=
read -r _ _ EMAIL < "$KEY" || true
if ! [[ "$EMAIL" =~ $EMAIL_PATTERN ]]; then
  EMAIL=
  # Without the Command Line Tools, /usr/bin/git opens an install dialog instead of running.
  if xcode-select -p >/dev/null 2>&1; then EMAIL=$(git config --global user.email 2>/dev/null || true); fi
fi
[[ "$EMAIL" =~ $EMAIL_PATTERN ]] || fail "No email found in the SSH key comment ($KEY) or git user.email."

curl_api() {
  curl --fail-with-body --silent --show-error "$@"
}
CHALLENGE=$(curl_api --connect-timeout 5 --max-time 10 -d '' "$BASE_URL/api/challenge")
[[ "$CHALLENGE" =~ ^[0-9a-f]{64}$ ]] || fail 'Could not get a challenge.'
printf '%s' "$CHALLENGE" > "$WORK/challenge"
# Any passphrase prompt goes to the terminal; the private key never leaves this machine.
if ! ssh-keygen -Y sign -n "$NAMESPACE" -f "$KEY" "$WORK/challenge" < /dev/tty 2> "$WORK/sign.log"; then
  cat "$WORK/sign.log" >&2
  fail "Could not sign with $KEY. Is the private key available or loaded in ssh-agent?"
fi
SESSION=$(curl_api --connect-timeout 5 --max-time 10 --data-urlencode "challenge=$CHALLENGE" \
  --data-urlencode "email=$EMAIL" --data-urlencode "signature@$WORK/challenge.sig" "$BASE_URL/api/start")
[[ "$SESSION" =~ ^[0-9a-f-]{36}$ ]] || fail 'Could not start a session.'
rm -rf "$WORK"

request() {
  curl_api --connect-timeout 2 --max-time 3 -X POST -H "Authorization: Bearer $SESSION" "$BASE_URL/api/$1"
}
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
