import { createClient } from '@libsql/client';
import { readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
try { loadEnvFile('.env'); } catch { /* Environment may already be set. */ }
const url = process.env.TURSO_DATABASE_URL;
if (!url) throw new Error('Set TURSO_DATABASE_URL in .env or your environment.');
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
await db.executeMultiple(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
db.close();
console.log('Schema applied.');
