import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { readFileSync } from 'node:fs';
import { claim, consumeChallenge, createChallenge, heartbeat, leaderboard, start, stop, validEmail } from '../src/lib/store';

async function fixture() {
  const db = createClient({ url: 'file::memory:' });
  await db.executeMultiple(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  return db;
}

test('challenges are single-use and expire', async () => {
  const db = await fixture();
  try {
    const nonce = await createChallenge(db, 100);
    assert.match(nonce, /^[0-9a-f]{64}$/);
    assert.equal(await consumeChallenge(db, nonce, 100), true);
    assert.equal(await consumeChallenge(db, nonce, 100), false);
    const late = await createChallenge(db, 100);
    assert.equal(await consumeChallenge(db, late, 161), false);
    await createChallenge(db, 200); // Creating a challenge purges expired ones.
    assert.equal((await db.execute('SELECT COUNT(*) AS n FROM challenges')).rows[0].n, 1);
  } finally { db.close(); }
});

test('an email binds to the first key that claims it', async () => {
  const db = await fixture();
  try {
    assert.equal(await claim(db, 'SHA256:a', 'Alice@Example.com', 'ssh-ed25519 A', 100), 'alice@example.com');
    assert.equal(await claim(db, 'SHA256:a', 'mallory@example.com', 'ssh-ed25519 A', 101), 'alice@example.com');
    assert.equal(await claim(db, 'SHA256:b', 'alice@example.com', 'ssh-ed25519 B', 102), undefined);
    assert.equal(await claim(db, 'SHA256:c', 'ALICE@example.com', 'ssh-ed25519 C', 102), undefined);
    assert.deepEqual((await leaderboard(db, 103)).map(p => p.name), ['alice']);
  } finally { db.close(); }
});

test('sessions, deduplicated ticks, gaps, stop, and leaderboard', async () => {
  const db = await fixture();
  try {
    assert.equal(await start(db, 'SHA256:unknown', 100), undefined);
    await claim(db, 'SHA256:a', 'cody@example.com', 'ssh-ed25519 A', 100);
    const session = (await start(db, 'SHA256:a', 100))!;
    assert.equal(await start(db, 'SHA256:a', 101), session);
    assert.equal(await heartbeat(db, session, 100), 1);
    assert.equal(await heartbeat(db, session, 100), 1);
    assert.equal(await heartbeat(db, session, 101), 2);
    assert.equal(await heartbeat(db, session, 110), 3); // No backfill for lost network.
    assert.deepEqual(await leaderboard(db, 111), [{ name: 'cody', seconds: 3, sessions: 1, live: true }]);
    assert.equal((await leaderboard(db, 115))[0].live, false);
    await stop(db, session, 115);
    assert.equal(await heartbeat(db, session, 116), undefined);
    assert.notEqual(await start(db, 'SHA256:a', 116), session);
    assert.equal(await heartbeat(db, crypto.randomUUID(), 117), undefined);
  } finally { db.close(); }
});

test('stale sessions are replaced and the cap holds', async () => {
  const db = await fixture();
  try {
    await claim(db, 'SHA256:a', 'alice@example.com', 'ssh-ed25519 A', 100);
    const session = (await start(db, 'SHA256:a', 100))!;
    assert.equal(await heartbeat(db, session, 101), 1);
    assert.equal(await heartbeat(db, session, 100), 1);
    const next = (await start(db, 'SHA256:a', 107))!;
    assert.notEqual(next, session);
    assert.equal(await heartbeat(db, session, 108), undefined);
    await db.execute({ sql: 'UPDATE shame_sessions SET seconds = 86399 WHERE id = ?', args: [next] });
    assert.equal(await heartbeat(db, next, 109), 86400);
    assert.equal(await heartbeat(db, next, 110), undefined);
    const [alice] = await leaderboard(db, 110);
    assert.equal(alice.sessions, 2);
    assert.equal(alice.live, false);
  } finally { db.close(); }
});

test('email validation', () => {
  assert.equal(validEmail('cody.barr@example.com'), true);
  assert.equal(validEmail('cody.barr@example.com', 'example.com'), true);
  assert.equal(validEmail('cody.barr@EXAMPLE.com', 'example.com'), true);
  assert.equal(validEmail('cody@evil-example.com', 'example.com'), false);
  assert.equal(validEmail('cody@example.com.evil', 'example.com'), false);
  assert.equal(validEmail('cody@hostname'), false);
  assert.equal(validEmail('Cody Barr <cody@example.com>'), false);
  assert.equal(validEmail('a\n@example.com'), false);
  assert.equal(validEmail(undefined), false);
});
