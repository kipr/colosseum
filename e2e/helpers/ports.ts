/**
 * Where the e2e stack listens. Shared by `playwright.config.ts`, which starts
 * the servers, and `e2e/globalSetup.ts`, which warms the client before any
 * worker starts.
 *
 * These are dedicated ports, so the suite can run while `npm run dev` serves
 * the dev database on 3000/5173.
 */
export const E2E_API_PORT = 3001;
export const E2E_CLIENT_PORT = 5174;
export const E2E_API_URL = `http://localhost:${E2E_API_PORT}`;
export const E2E_CLIENT_URL = `http://localhost:${E2E_CLIENT_PORT}`;

/**
 * Served by the e2e Vite only (see `config/viteE2eReady.ts`). Answers once
 * Vite has transformed the whole client module graph; globalSetup waits on it
 * before any worker starts.
 */
export const E2E_CLIENT_READY_PATH = '/__colosseum_e2e/ready';
