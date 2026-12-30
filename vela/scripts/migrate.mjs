#!/usr/bin/env node
// Vela auto-migration runner.
//
// Reads every .sql file in vela/database/ (sorted alphabetically — the
// NN_ prefix handles ordering), tracks which ones have been applied in a
// `_vela_migrations` table, and runs the ones that haven't. Idempotent:
// re-running does nothing if everything's up to date.
//
// Skips `schema.sql` (that's the full-schema doc, not a migration).
//
// Usage:
//   SUPABASE_DB_URL=postgres://… node vela/scripts/migrate.mjs
//
// The URL comes from Supabase → Project Settings → Database → Connection
// string (URI). The GitHub Action in .github/workflows/migrate.yml runs
// this on every merge to main, so the normal path is "merge the PR" and
// migrations land automatically.

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', 'database');

const dbUrl = process.env.SUPABASE_DB_URL;
if (!dbUrl) {
  console.error('SUPABASE_DB_URL is required (Supabase → Project Settings → Database → Connection string).');
  process.exit(1);
}

function listMigrationFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== 'schema.sql')
    .sort();
}

async function ensureTrackingTable(client) {
  await client.query(`
    create table if not exists public._vela_migrations (
      filename text primary key,
      applied_at timestamp with time zone default now()
    );
  `);
}

async function alreadyApplied(client) {
  const { rows } = await client.query('select filename from public._vela_migrations');
  return new Set(rows.map((r) => r.filename));
}

async function main() {
  const client = new Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false }, // Supabase uses a self-signed cert on the pooler
  });
  await client.connect();

  try {
    await ensureTrackingTable(client);
    const done = await alreadyApplied(client);
    const files = listMigrationFiles();
    const todo = files.filter((f) => !done.has(f));

    if (todo.length === 0) {
      console.log(`✓ All ${files.length} migrations already applied. Nothing to do.`);
      return;
    }

    console.log(`Found ${todo.length} new migration${todo.length === 1 ? '' : 's'} to apply:`);
    for (const f of todo) console.log(`  - ${f}`);

    for (const filename of todo) {
      console.log(`\n▶ Applying ${filename}…`);
      const sql = readFileSync(join(MIGRATIONS_DIR, filename), 'utf8');
      try {
        await client.query('begin');
        await client.query(sql);
        await client.query(
          'insert into public._vela_migrations (filename) values ($1)',
          [filename],
        );
        await client.query('commit');
        console.log(`✓ ${filename}`);
      } catch (err) {
        await client.query('rollback');
        console.error(`✗ ${filename} failed:`, err.message);
        throw err;
      }
    }

    console.log(`\n✓ Applied ${todo.length} migration${todo.length === 1 ? '' : 's'}.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('\nMigration run failed:', err.message);
  process.exit(1);
});
