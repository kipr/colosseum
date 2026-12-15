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
 * It then waits until Vite has transformed the whole client before any worker
 * starts. Specs run in parallel workers, and their first navigations would
 * otherwise compile the app on demand all at once.
 */
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from '../config/testDatabaseUrl';
import { E2E_CLIENT_READY_PATH, E2E_CLIENT_URL } from './helpers/ports';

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

/** How long Vite may take to transform the client from a cold cache. */
const CLIENT_READY_TIMEOUT_MS = 60_000;

/**
 * Block until Vite has transformed the whole client module graph, entry point
 * and lazy routes included (see `config/viteE2eReady.ts`), so parallel workers
 * do not all compile it on first navigation. Fetching `/` first runs the
 * index.html transform the readiness walk does not cover.
 */
async function waitForClientReady(): Promise<void> {
  const signal = AbortSignal.timeout(CLIENT_READY_TIMEOUT_MS);
  try {
    const page = await fetch(`${E2E_CLIENT_URL}/`, { signal });
    await page.arrayBuffer();
    if (!page.ok) {
      throw new Error(`GET / returned ${page.status}`);
    }

    const ready = await fetch(`${E2E_CLIENT_URL}${E2E_CLIENT_READY_PATH}`, {
      signal,
    });
    const body = await ready.text();
    if (!ready.ok) {
      throw new Error(
        `${E2E_CLIENT_READY_PATH} returned ${ready.status}: ${body}`,
      );
    }
    if (!ready.headers.get('content-type')?.includes('application/json')) {
      // Without the plugin, Vite's SPA fallback answers with index.html.
      throw new Error(
        `${E2E_CLIENT_READY_PATH} is not served; start Vite with ` +
          'COLOSSEUM_E2E_READY=1 (see playwright.config.ts).',
      );
    }
    const { modules } = JSON.parse(body) as { modules: number };
    console.log(`Vite transformed ${modules} client modules.`);
  } catch (error) {
    const reason =
      signal.aborted && error instanceof Error && error.name === 'TimeoutError'
        ? `it was not ready within ${CLIENT_READY_TIMEOUT_MS / 1000}s`
        : describeError(error);
    throw new Error(
      `The e2e Vite server could not prepare the client: ${reason}`,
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

  await waitForClientReady();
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
