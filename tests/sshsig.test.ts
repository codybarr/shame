import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NAMESPACE, SignatureError, verifySshSignature } from '../src/lib/sshsig';

// Real keys and signatures from the system ssh-keygen, exactly as shame.sh produces them.
const dir = mkdtempSync(join(tmpdir(), 'shame-sshsig-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const env = { ...process.env, SSH_AUTH_SOCK: '' };

function key(name: string, ...args: string[]) {
  const path = join(dir, name);
  execFileSync('ssh-keygen', ['-q', '-N', '', '-C', `${name}@example.com`, '-f', path, ...args], { env });
  const fingerprint = execFileSync('ssh-keygen', ['-l', '-E', 'sha256', '-f', path + '.pub'], { env }).toString().split(' ')[1];
  return { path, fingerprint, publicKey: readFileSync(path + '.pub', 'utf8').split(' ').slice(0, 2).join(' ') };
}

function sign(path: string, message: string, namespace = NAMESPACE, extra: string[] = []) {
  const file = join(dir, `message-${Math.random()}`);
  writeFileSync(file, message);
  execFileSync('ssh-keygen', ['-Y', 'sign', '-n', namespace, '-f', path + '.pub', ...extra, file], { env, stdio: ['ignore', 'ignore', 'ignore'] });
  return readFileSync(file + '.sig', 'utf8');
}

const keys = {
  ed25519: key('ed25519', '-t', 'ed25519'),
  ecdsa256: key('ecdsa256', '-t', 'ecdsa', '-b', '256'),
  ecdsa384: key('ecdsa384', '-t', 'ecdsa', '-b', '384'),
  ecdsa521: key('ecdsa521', '-t', 'ecdsa', '-b', '521'),
  rsa: key('rsa', '-t', 'rsa', '-b', '3072'),
};
const nonce = 'a'.repeat(64);

for (const [name, k] of Object.entries(keys)) {
  test(`${name}: valid signatures verify with the ssh-keygen fingerprint`, async () => {
    for (let i = 0; i < 3; i++) { // ECDSA r/s vary in length; repeat to cover short mpints.
      assert.deepEqual(await verifySshSignature(sign(k.path, nonce), nonce), { fingerprint: k.fingerprint, publicKey: k.publicKey });
    }
  });
  test(`${name}: wrong message or namespace is rejected`, async () => {
    const signature = sign(k.path, nonce);
    await assert.rejects(verifySshSignature(signature, 'b'.repeat(64)), SignatureError);
    await assert.rejects(verifySshSignature(sign(k.path, nonce, 'git'), nonce), /namespace/);
  });
}

test('sha256 signatures and RSA SHA-256 verify', async () => {
  const signature = sign(keys.rsa.path, nonce, NAMESPACE, ['-O', 'hashalg=sha256']);
  assert.equal((await verifySshSignature(signature, nonce)).fingerprint, keys.rsa.fingerprint);
});

test('tampered and malformed signatures are rejected', async () => {
  const signature = sign(keys.ed25519.path, nonce);
  const lines = signature.trim().split('\n');
  const body = Buffer.from(lines.slice(1, -1).join(''), 'base64');
  body[body.length - 1] ^= 1;
  const tampered = [lines[0], body.toString('base64'), lines.at(-1)].join('\n');
  await assert.rejects(verifySshSignature(tampered, nonce), /verification failed/);

  // Swap in another key's public key: the signature no longer matches.
  const other = Buffer.from(sign(keys.ecdsa256.path, nonce).trim().split('\n').slice(1, -1).join(''), 'base64');
  const otherKeyLength = other.readUInt32BE(10);
  const ownKeyLength = body.readUInt32BE(10);
  const swapped = Buffer.concat([body.subarray(0, 10), other.subarray(10, 14 + otherKeyLength), body.subarray(14 + ownKeyLength)]);
  swapped[swapped.length - 1] ^= 1; // Undo the earlier flip so only the key differs.
  await assert.rejects(verifySshSignature([lines[0], swapped.toString('base64'), lines.at(-1)].join('\n'), nonce), SignatureError);

  await assert.rejects(verifySshSignature('', nonce), /armored/);
  await assert.rejects(verifySshSignature('-----BEGIN SSH SIGNATURE-----\n!!!\n-----END SSH SIGNATURE-----', nonce), SignatureError);
  await assert.rejects(verifySshSignature('-----BEGIN SSH SIGNATURE-----\nU1NIU0lH\n-----END SSH SIGNATURE-----', nonce), SignatureError);
});

test('small RSA keys are rejected', async () => {
  const small = key('rsa1024', '-t', 'rsa', '-b', '1024');
  await assert.rejects(verifySshSignature(sign(small.path, nonce), nonce), /2048/);
});
