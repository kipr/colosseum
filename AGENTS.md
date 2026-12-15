# Colosseum - Agent Instructions

## Cursor Cloud specific instructions

### Project overview

Colosseum is a tournament management and scoring platform (React 19 + Express 5 + TypeScript). See `README.md` for full details.

### Environment detection

- This workspace is commonly run inside the repository's devcontainer. Before
  reporting that Docker, PostgreSQL, or another required tool/service does not
  exist, check `/.dockerenv`, the `DEVCONTAINER` /
  `REMOTE_CONTAINERS` environment markers, and the `.devcontainer/`
  configuration files.
- Inside the devcontainer, PostgreSQL is already running as the `postgres`
  Compose service, and `DATABASE_URL` / `TEST_DATABASE_URL` are preset to point
  at it. Do not run `npm run db:up` / `db:wait` there (no Docker CLI inside the
  container); the devcontainer waits for Postgres on start. See
  `.devcontainer/README.md`.
- Distinguish a missing CLI inside the current container from an unavailable
  Docker socket or host-side service, and report the specific limitation
  observed rather than concluding that the environment does not provide it.

### Services

| Service | Port | Command |
|---------|------|---------|
| Express API (backend) | 3000 | `npm run dev:server` |
| Vite dev server (frontend) | 5173 | `npm run dev:client` |
| Both together | 3000 + 5173 | `npm run dev` |
| Playwright e2e stack | 3001 + 5174 | `npm run test:e2e` |

### Key caveats

- **PostgreSQL via Docker Compose is required.** Cursor Cloud must have Compose. (In the devcontainer it is provided automatically; see Environment detection.) Do not fall back to SQLite. Start it with `npm run db:up && npm run db:wait` before `npm run dev`, `npm run test:run`, or `npm run test:e2e`.
- Copy `.env.example` to `.env` before starting the server: `cp .env.example .env`. `DATABASE_URL` (app) and `TEST_DATABASE_URL` (Vitest + Playwright) are required. Unset `DATABASE_URL` does not open SQLite; the server fails fast with a `db:up` hint.
- If Postgres is unreachable and config came from `DATABASE_URL`, the server wraps the error with `npm run db:up && npm run db:wait`. Production uses `DB_HOST` or `CLOUD_SQL_CONNECTION_NAME` with `DB_USER` / `DB_PASSWORD` / `DB_NAME` instead of `DATABASE_URL`; `NODE_ENV=production` is not a dialect signal.
- `npm run dev` uses `concurrently`; the Vite client waits for the Express health endpoint to become available before starting. Vite runs with `strictPort`, so a taken port is an error rather than a silent move to the next one — that keeps the dev stack from landing on the e2e suite's port.
- Google OAuth (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) is only needed for admin login. Judge-facing features (score submission via access codes) and public/spectator views work without OAuth. Tests use auth shims and do not require real credentials.
- By default, only `@kipr.org` email addresses can log in as admin. To allow all domains, set `ALLOWED_EMAIL_DOMAINS=` (empty string) in `.env`.
- **The Vitest suite requires PostgreSQL.** Tests read `TEST_DATABASE_URL` (from the environment or `.env`), defaulting to `postgres://colosseum:colosseum@localhost:5432/colosseum_test`. Each worker process gets its own schema, truncated between tests. `npm run test:run` fails fast with a `db:up` hint if the server is unreachable.
- **The Playwright suite also requires PostgreSQL.** `npm run test:e2e` starts its own Express (3001) and Vite (5174) with `DATABASE_URL` set to `TEST_DATABASE_URL`, and never reuses a server on 3000/5173, so it can run while `npm run dev` is up. It uses the `public` schema of `colosseum_test` and truncates it once at the start of each run; the Vitest suite's per-worker schemas on the same database are unaffected. The specs seed data with `pg` through `e2e/helpers/db.ts` and log admins in by writing the `"session"` table via `e2e/helpers/session.ts`.
- **Playwright spec files run in parallel** (`workers: '50%'`, 2 under `CI`) against that one Express, Vite, and schema; tests within a file stay serial. A spec must seed its own rows and reach and clean them up by ID, never `TRUNCATE` or `DELETE` without `WHERE` (enforced for every source file under `e2e/` by `tests/e2eSpecIsolation.test.ts`), and suffix event/template names, access codes, Google IDs, and other globally unique or globally listed values with `uniqueSuffix()`. `e2e/globalSetup.ts` blocks until the e2e Vite has transformed the whole client graph, via a readiness endpoint that `config/viteE2eReady.ts` serves only when `COLOSSEUM_E2E_READY=1`. Debug serially with `npm run test:e2e -- --workers=1`; check for interference with `--workers=4 --repeat-each=3`.
- Timestamp columns are `TIMESTAMP` (no time zone). Every pool pins the Postgres session to UTC and parses `TIMESTAMP` as UTC (and `DATE` as a `YYYY-MM-DD` string) via `POSTGRES_SESSION_OPTIONS` / `postgresTypes` in `src/server/database/connection.ts`, so reads don't shift with the Node process's zone. A new `pg` Pool that touches app tables must pass both. The test suites pin `TZ=UTC`; time-zone regressions use `withNodeTimeZone` from `tests/sql/helpers/timeZone.ts`.
- The OAuth callback URL is derived from `APP_URL` (see `src/server/config/google.ts`). After login, users are redirected to the Vite dev server with `?logged_in=1`.

### Standard commands (see `package.json`)

- **Lint**: `npm run lint` (ESLint) and `npm run pretty` (Prettier check)
- **Test**: `npm run test:run` (all tests, single run) or `npm test` (watch mode)
- **Build**: `npm run build` (cleans, then builds client + server)
- **Dev** (outside the devcontainer): `npm run db:up && npm run db:wait && npm run dev` (starts both servers concurrently); inside the devcontainer just `npm run dev`
- **Verify all**: `npm run pretty && npm run lint && npm run typecheck:client && npm run typecheck:server && npm run test:run && npm run build`
