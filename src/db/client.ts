import { readdir, readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { config } from '../shared/config.js';
import { createLogger } from '../shared/log.js';

const log = createLogger('db');

export const sql = postgres(config.databaseUrl(), {
  max: 5,
  idle_timeout: 30,
  onnotice: () => {},
  transform: { undefined: null },
});

export type Sql = typeof sql;

const MIGRATIONS_DIR = new URL('./migrations/', import.meta.url);
const MIGRATION_LOCK = 7_314_001; // pg_advisory_xact_lock: vários serviços sobem ao mesmo tempo

/** Aplica as migrações pendentes (src/db/migrations/NNN_nome.sql), todas numa transação. */
export async function migrate() {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`;
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const done = new Set((await tx<{ version: string }[]>`SELECT version FROM schema_migrations`).map((r) => r.version));
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.unsafe(await readFile(new URL(file, MIGRATIONS_DIR), 'utf8'));
      await tx`INSERT INTO schema_migrations (version) VALUES (${file})`;
      log.info(`migração aplicada: ${file}`);
    }
  });
}

export async function getState<T>(key: string, fallback: T): Promise<T> {
  const [row] = await sql<{ value: T }[]>`SELECT value FROM kv_state WHERE key = ${key}`;
  return row ? row.value : fallback;
}

export async function setState(key: string, value: unknown) {
  await sql`
    INSERT INTO kv_state (key, value, updated_at) VALUES (${key}, ${sql.json(value as postgres.JSONValue)}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}
