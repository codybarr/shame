import { createClient } from '@libsql/client/web';
import { getSecret } from 'astro:env/server';

export function database() {
  const url = getSecret('TURSO_DATABASE_URL');
  const authToken = getSecret('TURSO_AUTH_TOKEN');
  if (!url || !authToken) throw new Error('Database is not configured.');
  return createClient({ url, authToken });
}
