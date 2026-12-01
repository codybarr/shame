import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { database } from '../../lib/db';
import { SignatureError, verifySshSignature } from '../../lib/sshsig';
import { claim, consumeChallenge, createChallenge, heartbeat, leaderboard, noncePattern, start, stop, uuidPattern, validEmail } from '../../lib/store';

const MAX_BODY = 8192; // An armored RSA-4096 signature, URL-encoded, is ~3 KB.

const text = (body: string, status = 200) => new Response(body + '\n', { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ params }) => {
  if (params.action !== 'leaderboard') return text('Not found.', 404);
  try {
    return Response.json({ people: await leaderboard(database()) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Leaderboard unavailable', error);
    return text('Leaderboard unavailable.', 503);
  }
};

async function startSession(request: Request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return text('Expected form data.', 415);
  const body = await request.text();
  if (body.length > MAX_BODY) return text('Request too large.', 413);
  const form = new URLSearchParams(body);
  const challenge = form.get('challenge') ?? '';
  const signature = form.get('signature') ?? '';
  const email = form.get('email')?.trim();
  if (!noncePattern.test(challenge)) return text('Invalid challenge.', 400);
  const domain = getSecret('ALLOWED_EMAIL_DOMAIN') || undefined;
  if (!validEmail(email, domain)) return text(domain ? `Expected an @${domain} email in the SSH key comment or git user.email.` : 'Expected an email in the SSH key comment or git user.email.', 400);

  const db = database();
  if (!await consumeChallenge(db, challenge)) return text('Challenge expired or already used. Run shame.sh again.', 401);
  let key;
  try {
    key = await verifySshSignature(signature, challenge);
  } catch (error) {
    if (error instanceof SignatureError) return text(error.message, 401);
    throw error;
  }
  if (!await claim(db, key.fingerprint, email, key.publicKey)) return text(`${email} is already linked to a different SSH key.`, 409);
  const id = await start(db, key.fingerprint);
  return id ? text(id) : text('Could not start a session.', 503);
}

export const POST: APIRoute = async ({ params, request }) => {
  const action = params.action ?? '';
  if (!['challenge', 'start', 'heartbeat', 'stop'].includes(action)) return text('Not found.', 404);
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) return text('Request too large.', 413);
  try {
    if (action === 'challenge') return text(await createChallenge(database()));
    if (action === 'start') return await startSession(request);
    // Session IDs are only issued after a verified signature and act as the bearer credential.
    const session = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    if (!uuidPattern.test(session)) return text('Missing or invalid session.', 401);
    const db = database();
    if (action === 'heartbeat') {
      const seconds = await heartbeat(db, session);
      return seconds === undefined ? text('Session ended or reached its 24-hour limit. Run shame.sh again.', 409) : text(String(seconds));
    }
    await stop(db, session);
    return text('Stopped.');
  } catch (error) {
    console.error('Shame API unavailable', error);
    return text('Service unavailable. Please try again.', 503);
  }
};
