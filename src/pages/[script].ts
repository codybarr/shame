import type { APIRoute } from 'astro';
import shame from '../scripts/shame.sh?raw';

export const GET: APIRoute = ({ params, url }) => {
  const source = params.script === 'shame.sh' ? shame : null;
  if (!source) return new Response('Not found', { status: 404 });
  const quotedOrigin = "'" + url.origin.replaceAll("'", "'\\''") + "'";
  return new Response(source.replace('__BASE_URL__', quotedOrigin), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
};
