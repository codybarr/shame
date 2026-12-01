// Verifies OpenSSH signatures (`ssh-keygen -Y sign`, PROTOCOL.sshsig) with WebCrypto.
// Supports ssh-ed25519, ecdsa-sha2-nistp256/384/521 and ssh-rsa (rsa-sha2-256/512, 2048+ bits).

export const NAMESPACE = 'lightcast-shame';

export class SignatureError extends Error {}

type Bytes = Uint8Array<ArrayBuffer>;

const MAGIC = 'SSHSIG';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

class Reader {
  private offset = 0;
  constructor(private readonly bytes: Bytes) {}
  raw(length: number): Bytes {
    if (this.offset + length > this.bytes.length) throw new SignatureError('Malformed signature.');
    const out = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }
  uint32() {
    const [a, b, c, d] = this.raw(4);
    return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  }
  string() { return this.raw(this.uint32()); }
  text() {
    try { return decoder.decode(this.string()); } catch { throw new SignatureError('Malformed signature.'); }
  }
  end() { if (this.offset !== this.bytes.length) throw new SignatureError('Malformed signature.'); }
}

function sshString(value: Uint8Array) {
  const out = new Uint8Array(4 + value.length);
  new DataView(out.buffer).setUint32(0, value.length);
  out.set(value, 4);
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const base64url = (bytes: Uint8Array) => base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function unarmor(armored: string): Bytes {
  const lines = armored.trim().split(/\r?\n/);
  if (lines.length < 3 || lines[0] !== '-----BEGIN SSH SIGNATURE-----' || lines.at(-1) !== '-----END SSH SIGNATURE-----') {
    throw new SignatureError('Expected an armored SSH signature.');
  }
  try {
    return Uint8Array.from(atob(lines.slice(1, -1).join('')), c => c.charCodeAt(0));
  } catch { throw new SignatureError('Malformed signature.'); }
}

/** Strips an mpint's sign byte/leading zeros and left-pads it to `size` bytes (0 = no padding). */
function unsigned(mpint: Bytes, size = 0): Bytes {
  let start = 0;
  while (start < mpint.length - 1 && mpint[start] === 0) start++;
  const value = mpint.slice(start);
  if (!size) return value;
  if (value.length > size) throw new SignatureError('Malformed signature.');
  const out = new Uint8Array(size);
  out.set(value, size - value.length);
  return out;
}

const CURVES = {
  'ecdsa-sha2-nistp256': { curve: 'nistp256', namedCurve: 'P-256', hash: 'SHA-256', size: 32 },
  'ecdsa-sha2-nistp384': { curve: 'nistp384', namedCurve: 'P-384', hash: 'SHA-384', size: 48 },
  'ecdsa-sha2-nistp521': { curve: 'nistp521', namedCurve: 'P-521', hash: 'SHA-512', size: 66 },
} as const;

async function verifyRaw(keyBlob: Bytes, signatureBlob: Bytes, data: Bytes): Promise<boolean> {
  const key = new Reader(keyBlob);
  const type = key.text();
  const sig = new Reader(signatureBlob);
  const algorithm = sig.text();
  const value = sig.string();
  sig.end();

  if (type === 'ssh-ed25519') {
    const point = key.string();
    key.end();
    if (algorithm !== type || point.length !== 32 || value.length !== 64) return false;
    const cryptoKey = await crypto.subtle.importKey('raw', point, { name: 'Ed25519' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'Ed25519' }, cryptoKey, value, data);
  }

  if (type in CURVES) {
    const params = CURVES[type as keyof typeof CURVES];
    if (key.text() !== params.curve) throw new SignatureError('Malformed public key.');
    const point = key.string();
    key.end();
    if (algorithm !== type) return false;
    const parts = new Reader(value);
    const rs = concat(unsigned(parts.string(), params.size), unsigned(parts.string(), params.size));
    parts.end();
    const cryptoKey = await crypto.subtle.importKey('raw', point, { name: 'ECDSA', namedCurve: params.namedCurve }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: params.hash }, cryptoKey, rs, data);
  }

  if (type === 'ssh-rsa') {
    const e = unsigned(key.string());
    const n = unsigned(key.string());
    key.end();
    if (n.length * 8 - Math.clz32(n[0]) + 24 < 2048) throw new SignatureError('RSA keys must be at least 2048 bits.');
    const hash = { 'rsa-sha2-256': 'SHA-256', 'rsa-sha2-512': 'SHA-512' }[algorithm];
    if (!hash) return false; // ssh-rsa (SHA-1) signatures are not accepted.
    const cryptoKey = await crypto.subtle.importKey('jwk', { kty: 'RSA', e: base64url(e), n: base64url(n), ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
    return crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, cryptoKey, unsigned(value, n.length), data);
  }

  if (type.startsWith('sk-')) throw new SignatureError('Hardware security keys (sk-*) are not supported. Use an ed25519, ECDSA or RSA key.');
  throw new SignatureError(`Unsupported key type: ${type}.`);
}

export type VerifiedKey = {
  /** `SHA256:…`, the same value `ssh-keygen -l` prints. */
  fingerprint: string;
  /** OpenSSH public key line without a comment, e.g. `ssh-ed25519 AAAA…`. */
  publicKey: string;
};

/** Throws SignatureError unless `armored` is a valid signature of `message` in `namespace`. */
export async function verifySshSignature(armored: string, message: string, namespace = NAMESPACE): Promise<VerifiedKey> {
  const outer = new Reader(unarmor(armored));
  if (decoder.decode(outer.raw(6)) !== MAGIC || outer.uint32() !== 1) throw new SignatureError('Unsupported signature format.');
  const keyBlob = outer.string();
  const signedNamespace = outer.text();
  const reserved = outer.string();
  const hashAlgorithm = outer.text();
  const signature = outer.string();
  outer.end();

  if (signedNamespace !== namespace) throw new SignatureError(`Signature namespace must be "${namespace}".`);
  const hash = { sha256: 'SHA-256', sha512: 'SHA-512' }[hashAlgorithm];
  if (!hash) throw new SignatureError('Unsupported signature hash.');

  const digest = new Uint8Array(await crypto.subtle.digest(hash, encoder.encode(message)));
  const data = concat(encoder.encode(MAGIC), sshString(encoder.encode(namespace)), sshString(reserved), sshString(encoder.encode(hashAlgorithm)), sshString(digest));

  let valid: boolean;
  try {
    valid = await verifyRaw(keyBlob, signature, data);
  } catch (error) {
    if (error instanceof SignatureError) throw error;
    throw new SignatureError('Malformed public key or signature.');
  }
  if (!valid) throw new SignatureError('Signature verification failed.');

  const type = new Reader(keyBlob).text();
  const fingerprint = 'SHA256:' + base64(new Uint8Array(await crypto.subtle.digest('SHA-256', keyBlob))).replace(/=+$/, '');
  return { fingerprint, publicKey: `${type} ${base64(keyBlob)}` };
}
