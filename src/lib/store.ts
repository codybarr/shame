import type { Client } from '@libsql/client';

export const LIVE_WINDOW = 5;
export const SESSION_LIMIT = 86400;
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function hashDevice(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token.toLowerCase()));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 40 && !/[\p{C}]/u.test(value);
}

export async function register(db: Client, device: string, name: string, now = nowSeconds()) {
  await db.execute({
    sql: 'INSERT INTO devices (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',
    args: [device, name.trim(), now],
  });
}

export async function start(db: Client, device: string, now = nowSeconds()) {
  const id = crypto.randomUUID();
  // A write transaction makes simultaneous starts converge on one open session.
  const results = await db.batch([
    { sql: 'UPDATE sessions SET ended_at = last_seen_at WHERE device_id = ? AND ended_at IS NULL AND (last_seen_at <= ? OR seconds >= ?)', args: [device, now - LIVE_WINDOW, SESSION_LIMIT] },
    { sql: 'INSERT INTO sessions (id, device_id, started_at, last_seen_at) SELECT ?, id, ?, ? FROM devices WHERE id = ? ON CONFLICT DO NOTHING', args: [id, now, now, device] },
    { sql: 'SELECT id FROM sessions WHERE device_id = ? AND ended_at IS NULL', args: [device] },
  ], 'write');
  return results[2].rows[0]?.id as string | undefined;
}

export async function heartbeat(db: Client, device: string, session: string, now = nowSeconds()) {
  // Server-time buckets deduplicate retries; a network gap does not earn time.
  const result = await db.execute({
    sql: `UPDATE sessions SET seconds = seconds + CASE WHEN last_tick_at < ? THEN 1 ELSE 0 END,
      last_tick_at = MAX(last_tick_at, ?), last_seen_at = MAX(last_seen_at, ?)
      WHERE id = ? AND device_id = ? AND ended_at IS NULL AND seconds < ? RETURNING seconds`,
    args: [now, now, now, session, device, SESSION_LIMIT],
  });
  return result.rows[0] ? Number(result.rows[0].seconds) : undefined;
}

export async function stop(db: Client, device: string, session: string, now = nowSeconds()) {
  await db.execute({ sql: 'UPDATE sessions SET ended_at = ? WHERE id = ? AND device_id = ? AND ended_at IS NULL', args: [now, session, device] });
}

export async function leaderboard(db: Client, now = nowSeconds()) {
  const result = await db.execute({
    sql: `SELECT d.name, COALESCE(SUM(s.seconds), 0) AS seconds,
      COUNT(s.id) AS sessions,
      MAX(CASE WHEN s.ended_at IS NULL AND s.last_seen_at > ? AND s.seconds < ? THEN 1 ELSE 0 END) AS live
      FROM devices d LEFT JOIN sessions s ON s.device_id = d.id
      GROUP BY d.id ORDER BY seconds DESC, sessions DESC, d.name COLLATE NOCASE, d.id`,
    args: [now - LIVE_WINDOW, SESSION_LIMIT],
  });
  return result.rows.map(row => ({ name: String(row.name), seconds: Number(row.seconds), sessions: Number(row.sessions), live: Boolean(row.live) }));
}
