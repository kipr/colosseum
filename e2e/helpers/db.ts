/**
 * Database access for the Playwright suite.
 *
 * The specs talk to the same PostgreSQL database as the e2e Express server
 * (`colosseum_test`, `public` schema) through the production adapter, so there
 * is no second SQL translation layer to keep in sync. The adapter keeps `?`
 * placeholders and reports `lastID` for inserts, which is what the specs need.
 *
 * The Vitest suite uses ephemeral `colosseum_test_*` schemas on the same
 * database, so the two suites cannot see each other's rows.
 */
import { Pool } from 'pg';
import {
  createPostgresDatabase,
  Database,
  POSTGRES_SESSION_OPTIONS,
  postgresTypes,
} from '../../src/server/database/connection';
import { resolveTestDatabaseUrl } from '../../config/testDatabaseUrl';

let pool: Pool | null = null;
let db: Database | null = null;

/**
 * The shared database handle for this Playwright worker process.
 *
 * Lazily created, so `closeE2eDb()` in an `afterAll` does not stop a later
 * spec in the same worker from connecting again.
 */
export function e2eDb(): Database {
  if (!db) {
    pool = new Pool({
      connectionString: resolveTestDatabaseUrl(),
      options: POSTGRES_SESSION_OPTIONS,
      types: postgresTypes,
    });
    db = createPostgresDatabase(pool);
  }
  return db;
}

/** Release the worker's connections. */
export async function closeE2eDb(): Promise<void> {
  const closing = pool;
  pool = null;
  db = null;
  if (closing) {
    await closing.end();
  }
}

/**
 * A token unique to this worker process and run. Specs run in parallel workers
 * against one schema, so append it to any value that must be unique across the
 * whole database (Google IDs, documentation category names, session IDs), that
 * the app looks up globally (judge access codes), or that a spec locates on a
 * page listing every event's data (event and template names on /judge and
 * /spectator). Otherwise another spec's rows, or a second copy of the same spec
 * under `--repeat-each`, match the same locator or constraint.
 */
export function uniqueSuffix(): string {
  return `${process.pid}-${Date.now()}`;
}
