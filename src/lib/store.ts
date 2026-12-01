import type { Client } from '@libsql/client';

export const LIVE_WINDOW = 5;
export const SESSION_LIMIT = 86400;
export const CHALLENGE_TTL = 60;
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const noncePattern = /^[0-9a-f]{64}$/;
export const nowSeconds = () => Math.floor(Date.now() / 1000);

export function validEmail(value: unknown, allowedDomain?: string): value is string {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u.test(value)) return false;
  return !allowedDomain || value.toLowerCase().endsWith('@' + allowedDomain.toLowerCase());
}

export async function createChallenge(db: Client, now = nowSeconds()) {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  await db.batch([
    { sql: 'DELETE FROM challenges WHERE expires_at < ?', args: [now] },
    { sql: 'INSERT INTO challenges (nonce, expires_at) VALUES (?, ?)', args: [nonce, now + CHALLENGE_TTL] },
  ], 'write');
  return nonce;
}

/** True exactly once per unexpired nonce, so a captured signature cannot be replayed. */
export async function consumeChallenge(db: Client, nonce: string, now = nowSeconds()) {
  const result = await db.execute({ sql: 'DELETE FROM challenges WHERE nonce = ? AND expires_at >= ? RETURNING nonce', args: [nonce, now] });
  return result.rows.length > 0;
}

/**
 * Registers a verified key on first sight. Returns the email bound to the key, or undefined
 * when the email already belongs to a different key. A key's email never changes afterwards.
 */
export async function claim(db: Client, fingerprint: string, email: string, publicKey: string, now = nowSeconds()) {
  const results = await db.batch([
    { sql: 'INSERT INTO people (fingerprint, email, public_key, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [fingerprint, email.toLowerCase(), publicKey, now] },
    { sql: 'SELECT email FROM people WHERE fingerprint = ?', args: [fingerprint] },
  ], 'write');
  const row = results[1].rows[0];
  return row ? String(row.email) : undefined;
}

export async function start(db: Client, person: string, now = nowSeconds()) {
  const id = crypto.randomUUID();
  // A write transaction makes simultaneous starts converge on one open session.
  const results = await db.batch([
    { sql: 'UPDATE shame_sessions SET ended_at = last_seen_at WHERE person = ? AND ended_at IS NULL AND (last_seen_at <= ? OR seconds >= ?)', args: [person, now - LIVE_WINDOW, SESSION_LIMIT] },
    { sql: 'INSERT INTO shame_sessions (id, person, started_at, last_seen_at) SELECT ?, fingerprint, ?, ? FROM people WHERE fingerprint = ? ON CONFLICT DO NOTHING', args: [id, now, now, person] },
    { sql: 'SELECT id FROM shame_sessions WHERE person = ? AND ended_at IS NULL', args: [person] },
  ], 'write');
  return results[2].rows[0]?.id as string | undefined;
}

export async function heartbeat(db: Client, session: string, now = nowSeconds()) {
  // Server-time buckets deduplicate retries; a network gap does not earn time.
  const result = await db.execute({
    sql: `UPDATE shame_sessions SET seconds = seconds + CASE WHEN last_tick_at < ? THEN 1 ELSE 0 END,
      last_tick_at = MAX(last_tick_at, ?), last_seen_at = MAX(last_seen_at, ?)
      WHERE id = ? AND ended_at IS NULL AND seconds < ? RETURNING seconds`,
    args: [now, now, now, session, SESSION_LIMIT],
  });
  return result.rows[0] ? Number(result.rows[0].seconds) : undefined;
}

export async function stop(db: Client, session: string, now = nowSeconds()) {
  await db.execute({ sql: 'UPDATE shame_sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL', args: [now, session] });
}

export async function leaderboard(db: Client, now = nowSeconds()) {
  const result = await db.execute({
    sql: `SELECT p.email, COALESCE(SUM(s.seconds), 0) AS seconds,
      COUNT(s.id) AS sessions,
      MAX(CASE WHEN s.ended_at IS NULL AND s.last_seen_at > ? AND s.seconds < ? THEN 1 ELSE 0 END) AS live
      FROM people p LEFT JOIN shame_sessions s ON s.person = p.fingerprint
      GROUP BY p.fingerprint ORDER BY seconds DESC, sessions DESC, p.email, p.fingerprint`,
    args: [now - LIVE_WINDOW, SESSION_LIMIT],
  });
  // Only the email's local part is public.
  return result.rows.map(row => ({ name: String(row.email).split('@')[0], seconds: Number(row.seconds), sessions: Number(row.sessions), live: Boolean(row.live) }));
}
