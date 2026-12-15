import { defineConfig, devices } from '@playwright/test';
import { resolveTestDatabaseUrl } from './config/testDatabaseUrl';
import {
  E2E_API_PORT,
  E2E_API_URL,
  E2E_CLIENT_PORT,
  E2E_CLIENT_URL,
} from './e2e/helpers/ports';
import { E2E_SESSION_SECRET } from './e2e/helpers/session';

/**
 * The suite runs its own Express and Vite on dedicated ports against the test
 * database, so it can run while `npm run dev` serves the dev database on
 * 3000/5173. Reusing a server on those ports would seed and truncate the
 * developer's tournament data. The ports live in `e2e/helpers/ports.ts`.
 */
export default defineConfig({
  testDir: './e2e',
  // Spec files run in parallel workers against one Express, one Vite and
  // colosseum_test.public; the tests inside a file stay serial. That holds
  // only while every spec:
  //   - seeds its own event (and other rows) and reaches them by ID, never by
  //     "the first/only event";
  //   - cleans up by the IDs it created, and never TRUNCATEs or runs an
  //     unscoped DELETE (tests/e2eSpecIsolation.test.ts checks every source
  //     file under e2e/);
  //   - suffixes values unique across the database or looked up globally
  //     (access codes, documentation category names) with uniqueSuffix().
  // Rate limiters are off on the e2e server, and globalSetup waits until Vite
  // has transformed the whole client graph before workers start. Pass
  // `--workers=1` to debug serially.
  fullyParallel: false,
  workers: process.env.CI ? 2 : '50%',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'html',
  globalSetup: './e2e/globalSetup.ts',
  expect: {
    // Vite compiles React.lazy routes on first navigation; 5s is tight.
    timeout: 10_000,
  },
  use: {
    baseURL: E2E_CLIENT_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      // Plain ts-node, not `npm run dev:server` (nodemon). A spurious restart
      // mid-suite blanks the page and fails whichever spec is in flight.
      command: 'npx ts-node src/server/server.ts',
      url: `${E2E_API_URL}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        PORT: String(E2E_API_PORT),
        DATABASE_URL: resolveTestDatabaseUrl(),
        CLIENT_URL: E2E_CLIENT_URL,
        SESSION_SECRET: E2E_SESSION_SECRET,
        COLOSSEUM_DISABLE_RATE_LIMIT: '1',
        // Keeps locale-formatted output deterministic. Database timestamps no
        // longer depend on it (see POSTGRES_SESSION_OPTIONS), and regression
        // tests that need a non-UTC Node zone set process.env.TZ themselves.
        TZ: 'UTC',
      },
    },
    {
      command: `npx vite --host 0.0.0.0 --port ${E2E_CLIENT_PORT}`,
      url: E2E_CLIENT_URL,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        COLOSSEUM_API_URL: E2E_API_URL,
        // Serves the endpoint globalSetup waits on (config/viteE2eReady.ts).
        COLOSSEUM_E2E_READY: '1',
      },
    },
  ],
});
