import type { APIRoute } from 'astro';
import { database } from '../../lib/db';
import { hashDevice, heartbeat, leaderboard, register, start, stop, uuidPattern, validName } from '../../lib/store';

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

export const POST: APIRoute = async ({ params, request }) => {
  const action = params.action;
  if (!['register', 'start', 'heartbeat', 'stop'].includes(action ?? '')) return text('Not found.', 404);
  const length = Number(request.headers.get('Content-Length'));
  if (length > 2048) return text('Request too large.', 413);
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
  if (!uuidPattern.test(token)) return text('Missing or invalid device credential.', 401);
  if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return text('Expected form data.', 415);
  const body = await request.text();
  if (body.length > 2048) return text('Request too large.', 413);
  const form = new URLSearchParams(body);
  const name = form.get('name');
  const session = form.get('session') ?? '';
  if (action === 'register' && !validName(name)) return text('Use a name of 1–40 characters without control characters.', 400);
  if (['heartbeat', 'stop'].includes(action!) && !uuidPattern.test(session)) return text('Invalid session.', 400);
  try {
    const db = database();
    const device = await hashDevice(token);
    if (action === 'register') {
      await register(db, device, name!);
      return text('Registered.');
    }
    if (action === 'start') {
      const id = await start(db, device);
      return id ? text(id) : text('Device registration not found. Remove ~/.config/lock-reminder/device-id and re-run shame.sh to register again.', 404);
    }
    if (action === 'heartbeat') {
      const seconds = await heartbeat(db, device, session);
      return seconds === undefined ? text('Session ended or reached its 24-hour limit. Run shame.sh again.', 409) : text(String(seconds));
    }
    await stop(db, device, session);
    return text('Stopped.');
  } catch (error) {
    console.error('Shame API unavailable', error);
    return text('Service unavailable. Please try again.', 503);
  }
};
