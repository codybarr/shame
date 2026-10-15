# SHAME.

A passwordless macOS lock-screen reminder. Astro + Cloudflare Workers, with Turso persistence. The leaderboard ranks registered installations by counted shame seconds, then sessions. Inspired by `../pranks.codybarr.dev`.

## Setup

```sh
pnpm install
cp .env.example .env
# Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env.
pnpm db:migrate
cp .env .dev.vars # Cloudflare local runtime secrets
pnpm dev
```

Open http://localhost:4321. The board shows an offline state until Turso is connected; it never displays invented scores. The migration is idempotent. Create a Turso database and token in the Turso dashboard or CLI first.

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
2. If `~/.config/lock-reminder/device-id` is missing, the script creates a random UUID, prompts for the owner's name, registers it in Turso, and then starts a session. Failed or cancelled registration removes the newly created file so the next run can retry.
3. If the file already exists, the script skips registration and starts a session directly. Existing registrations from the previous two-script workflow still work.
4. Press Enter on return. Closing the terminal also stops heartbeats. Normal exits attempt an explicit stop.

Inspect `/shame.sh` before running it. It requires no sudo and installs no daemon. It uses the macOS system Bash (3.2+) and curl (`--fail-with-body` requires curl 7.76+, available on recent macOS).

The UUID file has mode 600 and doubles as the installation's bearer credential; only its SHA-256 hash is stored in Turso, and neither value appears in the leaderboard. Subsequent runs do not prompt for or update the name. Removing the file creates a new identity; it does not delete previous database records. Different OS accounts or Macs are separate entries, even if their names match.

## Counting rules

- One session per installation at a time. Starting again within the live window reuses it.
- The loop sends one request, then waits up to one second for Enter. Request latency means this is approximate counted time, not exact wall-clock duration.
- Heartbeats earn at most one second per server-time second; retries in that second do not inflate scores.
- Network gaps do not earn seconds. On a failed heartbeat, the script exits and attempts to stop. Re-run to resume/start.
- A session is live for five seconds after its latest heartbeat, unless explicitly stopped.
- A new start retires any stale open session. Each session is capped at 86,400 counted seconds.
- Starting a session counts as being caught, even if no heartbeat succeeds.

This measures time **since discovery**, not actual unlocked duration. No screen-lock monitoring is installed, so locking the screen while leaving the script running does not stop it.

## Security / scope

This is an honor-system office game, not an audit system. Names and scores are public. Anyone with access to an unlocked user's terminal can use their local credential and rename them or start/stop sessions. Public registration is intentionally open; before exposing it widely, add Cloudflare rate-limiting rules for `/api/register`, `/api/start`, and `/api/heartbeat` (allow at least one heartbeat/second per device; account for offices sharing an IP), or put the whole app behind your team's access gateway. No global distributed rate limiter is bundled.

Mutations require a bearer UUID, not cookies. Astro's form-origin check is disabled for curl; the bearer requirement prevents cross-site forms from authenticating. SQL is parameterized, names are rendered as text, responses are uncached, and production CSP uses external scripts only.

## Checks

```sh
pnpm test       # SQLite-backed persistence tests
pnpm check     # Astro/TypeScript
pnpm build
bash -n src/scripts/shame.sh
python3 tests/mac-scripts.py  # macOS-only PTY smoke test, isolated temporary HOME
```
