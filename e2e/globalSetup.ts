/**
 * Playwright global setup: start the run from an empty test database.
 *
 * Each spec cleans up after itself, but a run that crashes leaves rows behind,
 * and those can break later runs (unique team numbers, access codes, spectator
 * listings that assert on visible events). Truncating once up front makes that
 * self-healing.
 *
 * Playwright starts `webServer` before this file, so the e2e Express server has
 * already applied the schema through `initializeDatabase()`.
 *
 * It also warms the Vite client before any worker starts. Specs run in
 * parallel workers, and their first navigations would otherwise compile the
 * lazy routes on demand all at once.
 */
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../config/testDatabaseUrl';
import { E2E_CLIENT_URL } from './helpers/ports';

/**
 * The suite truncates every table it finds, so refuse to run anywhere that is
 * not recognisably a test database. `colosseum` is the dev database.
 */
function assertTestDatabase(connectionString: string): void {
  const database = decodeURIComponent(
    new URL(connectionString).pathname.replace(/^\//, ''),
  );
  if (!/(^|_)test(_|$)/.test(database)) {
    throw new Error(
      `Refusing to run the e2e suite against database "${database}": the ` +
        'suite truncates every table, so TEST_DATABASE_URL must point at a ' +
        'test database such as colosseum_test.',
    );
  }
}

const CLIENT_ROOT = path.resolve(__dirname, '..', 'src', 'client');

/**
 * Module URLs, relative to Vite's root, for the entry point and every module
 * loaded through `React.lazy` (top-level pages and admin tabs).
 */
function lazyModulePaths(): string[] {
  const list = (dir: string, pattern: RegExp): string[] =>
    fs
      .readdirSync(path.join(CLIENT_ROOT, dir))
      .filter((name) => pattern.test(name))
      .map((name) => `/${dir}/${name}`);
  return [
    '/main.tsx',
    '/App.tsx',
    ...list('pages', /\.tsx$/),
    ...list('components/admin', /Tab\.tsx$/),
  ];
}

/**
 * Request the page and each lazy module from Vite and wait for all of them,
 * so their transforms (and the static imports Vite pre-transforms alongside)
 * are done before the first spec navigates.
 */
async function warmClient(): Promise<void> {
  const urls = ['/', ...lazyModulePaths()].map((p) => `${E2E_CLIENT_URL}${p}`);
  const failures: string[] = [];
  await Promise.all(
    urls.map(async (url) => {
      const response = await fetch(url);
      await response.arrayBuffer();
      if (!response.ok) {
        failures.push(`${url} -> ${response.status}`);
      }
    }),
  );
  if (failures.length > 0) {
    throw new Error(
      `Vite could not serve the client modules:\n${failures.join('\n')}`,
    );
  }
}

async function globalSetup(): Promise<void> {
  const connectionString = resolveTestDatabaseUrl();
  assertTestDatabase(connectionString);

  const client = new Client({ connectionString });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Could not connect to the e2e database at ${connectionString}. ` +
        'Is PostgreSQL running? Try `npm run db:up && npm run db:wait`.\n' +
        `Underlying error: ${describeError(error)}`,
    );
  }

  try {
    const { rows } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    if (rows.length === 0) {
      throw new Error(
        `No tables found in the public schema of ${connectionString}. The ` +
          'e2e server should have created them on startup; check its output.',
      );
    }
    const tables = rows.map((r) => `public."${r.table_name}"`).join(', ');
    await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
  } finally {
    await client.end();
  }

  await warmClient();
}

/** pg reports a refused connection as an AggregateError with no message. */
function describeError(error: unknown): string {
  if (error instanceof AggregateError) {
    return error.errors.map(describeError).join('; ');
  }
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code;
  return code ? `${code} ${message}`.trim() : message;
}

export default globalSetup;
