import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { readFileSync } from 'node:fs';
import { register, start, heartbeat, stop, leaderboard, hashDevice, validName } from '../src/lib/store';

async function fixture() {
  const db = createClient({ url: 'file::memory:' });
  await db.executeMultiple(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  return db;
}

test('registration, deduplicated ticks, gaps, stop, and leaderboard', async () => {
  const db = await fixture();
  try {
    await register(db, 'device', 'Cody', 100);
    const session = (await start(db, 'device', 100))!;
    assert.equal(await start(db, 'device', 101), session);
    assert.equal(await heartbeat(db, 'device', session, 100), 1);
    assert.equal(await heartbeat(db, 'device', session, 100), 1);
    assert.equal(await heartbeat(db, 'device', session, 101), 2);
    assert.equal(await heartbeat(db, 'device', session, 110), 3); // No backfill for lost network.
    assert.deepEqual(await leaderboard(db, 111), [{ name: 'Cody', seconds: 3, sessions: 1, live: true }]);
    assert.equal((await leaderboard(db, 115))[0].live, false);
    await stop(db, 'device', session, 115);
    assert.equal(await heartbeat(db, 'device', session, 116), undefined);
    assert.equal((await leaderboard(db, 116))[0].live, false);
    assert.notEqual(await start(db, 'device', 116), session);
  } finally { db.close(); }
});

test('credentials scope writes and stale sessions are replaced', async () => {
  const db = await fixture();
  try {
    assert.equal(await start(db, 'unknown', 100), undefined);
    await register(db, 'a', 'Alice', 100);
    await register(db, 'b', 'Bob', 100);
    const session = (await start(db, 'a', 100))!;
    assert.equal(await heartbeat(db, 'b', session, 101), undefined);
    await stop(db, 'b', session, 101);
    assert.equal(await heartbeat(db, 'a', session, 101), 1);
    const next = await start(db, 'a', 106);
    assert.notEqual(next, session);
    assert.equal(await heartbeat(db, 'a', session, 107), undefined);
    await register(db, 'a', 'Alice Updated', 108);
    const people = await leaderboard(db, 108);
    assert.equal(people[0].name, 'Alice Updated');
    assert.equal(people[0].sessions, 2);
    assert.equal(people[0].seconds, 1);
  } finally { db.close(); }
});

test('session cap and server-time buckets prevent inflated counts', async () => {
  const db = await fixture();
  try {
    await register(db, 'a', 'Alice', 100);
    const session = (await start(db, 'a', 100))!;
    await heartbeat(db, 'a', session, 101);
    assert.equal(await heartbeat(db, 'a', session, 100), 1);
    await db.execute({ sql: 'UPDATE sessions SET seconds = 86399 WHERE id = ?', args: [session] });
    assert.equal(await heartbeat(db, 'a', session, 102), 86400);
    assert.equal(await heartbeat(db, 'a', session, 103), undefined);
    assert.equal((await leaderboard(db, 103))[0].live, false);
  } finally { db.close(); }
});

test('names and hashed credentials', async () => {
  assert.equal(validName(' Alice '), true);
  assert.equal(validName(''), false);
  assert.equal(validName('a'.repeat(41)), false);
  assert.equal(validName('Alice\nBob'), false);
  const token = crypto.randomUUID();
  const hash = await hashDevice(token);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(await hashDevice(token.toUpperCase()), hash);
  assert.notEqual(hash, token);
});
