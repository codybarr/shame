# SHAME.

A passwordless macOS lock-screen reminder. Astro + Cloudflare Workers, with Turso persistence. Each person is identified by their SSH key, proven by signing a one-time server challenge. The leaderboard ranks people by counted shame seconds, then sessions. Inspired by `../pranks.codybarr.dev`.

## Setup

```sh
pnpm install
cp .env.example .env
# Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env, and optionally ALLOWED_EMAIL_DOMAIN.
pnpm db:migrate
cp .env .dev.vars # Cloudflare local runtime secrets
pnpm dev
```

Open http://localhost:4321. The board shows an offline state until Turso is connected; it never displays invented scores. The migration is idempotent. It creates `people`, `challenges` and `shame_sessions`; the old `devices` and `sessions` tables from the device-ID version are no longer used and can be dropped by hand. Create a Turso database and token in the Turso dashboard or CLI first.

The migration reads `.env`; the Cloudflare local runtime reads `.dev.vars`. Both files are gitignored. Restart the dev server after changing runtime secrets.

## Deploy

```sh
pnpm build
pnpm exec wrangler deploy --secrets-file .env
# Later deploys retain the uploaded secrets:
# pnpm build && pnpm exec wrangler deploy
```

`wrangler.jsonc` pins the Cody Barr account and the `shame.codybarr.dev` custom domain in the `codybarr.dev` zone. Script endpoints and copy commands use the current site's origin. Use HTTPS in production. The Turso token stays server-side.

## Workflow

1. Run the page's single curl command on the unlocked Mac.
2. The script picks the owner's SSH public key: the first of `~/.ssh/id_ed25519.pub`, `id_ecdsa.pub`, `id_rsa.pub`, or, if none exist, the first key in `ssh-agent`.
3. It reads the owner's email from the key's comment, falling back to `git config --global user.email` (only when the Command Line Tools are installed, so `git` never opens an install dialog).
4. It fetches a single-use nonce from `/api/challenge`, signs it with `ssh-keygen -Y sign -n lightcast-shame`, and posts the signature and email to `/api/start`. The private key never leaves the Mac; passphrase prompts appear in the terminal.
5. The server consumes the nonce, verifies the signature, and identifies the person by the key's SHA-256 fingerprint. A key seen for the first time is bound to the submitted email. After that, the stored email wins and the submitted one is ignored.
6. Press Enter on return. Closing the terminal also stops heartbeats. Normal exits attempt an explicit stop.

Inspect `/shame.sh` before running it. It requires no sudo, installs no daemon and writes no files outside a temporary directory. It uses the macOS system Bash (3.2+), curl (`--fail-with-body` requires curl 7.76+) and OpenSSH 8.1+ for `ssh-keygen -Y` (all available on recent macOS).

Supported keys: ed25519, ECDSA (P-256/384/521) and RSA of 2048+ bits. Hardware `sk-*` keys are rejected. Agents configured only through `IdentityAgent` in `~/.ssh/config` (for example 1Password without `SSH_AUTH_SOCK`) are not detected.

## Counting rules

- One session per SSH key at a time. Starting again within the live window reuses it.
- The loop sends one request, then waits up to one second for Enter. Request latency means this is approximate counted time, not exact wall-clock duration.
- Heartbeats earn at most one second per server-time second; retries in that second do not inflate scores.
- Network gaps do not earn seconds. On a failed heartbeat, the script exits and attempts to stop. Re-run to resume/start.
- A session is live for five seconds after its latest heartbeat, unless explicitly stopped.
- A new start retires any stale open session. Each session is capped at 86,400 counted seconds.
- Starting a session counts as being caught, even if no heartbeat succeeds.

This measures time **since discovery**, not actual unlocked duration. No screen-lock monitoring is installed, so locking the screen while leaving the script running does not stop it.

## Security / scope

This is an office game, not an audit system. The SSH signature makes scores harder to game:

- **Scores can't be forged over the API.** Starting a session needs a fresh signature from the owner's private key, which in practice means being at their unlocked machine. Nonces expire after 60 seconds and work once, so a captured signature can't be replayed.
- **No reset by deleting a file.** Identity is the key fingerprint, not a local credential file.
- **Emails are first come, first served.** An email belongs to the first key that claims it. A second key with the same email gets `409`. Rebinding (a lost key, a squatted email) is a manual `UPDATE`/`DELETE` on `people`. Set `ALLOWED_EMAIL_DOMAIN` to accept only company addresses.

What it doesn't stop: the email comes from the owner's machine, so whoever registers a key first chooses its email. A person can also generate a new key to start a fresh row, although their email will already be taken. The fix is to check keys against an authoritative source (for example GitLab's `/<username>.keys`) when a key is first claimed.

Only the email's local part is shown on the leaderboard. Fingerprints, public keys and full emails stay in Turso. Session IDs are issued only after a verified signature and act as the bearer credential for heartbeats and stops.

`/api/challenge` is unauthenticated. Expired nonces are purged on each request. Before exposing the site widely, add Cloudflare rate-limiting rules for `/api/challenge`, `/api/start` and `/api/heartbeat` (allow at least one heartbeat per second per session; offices may share an IP), or put the app behind your team's access gateway.

Astro's form-origin check is disabled for curl. Mutations take no cookies, so cross-site forms can't authenticate. SQL is parameterized, names are rendered as text, responses are uncached, and production CSP uses external scripts only.

## Checks

```sh
pnpm test       # SQLite-backed persistence + SSH signature tests (needs ssh-keygen)
pnpm check     # Astro/TypeScript
pnpm build
bash -n src/scripts/shame.sh
python3 tests/mac-scripts.py  # macOS-only PTY smoke test, isolated temporary HOME
```
