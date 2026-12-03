/** HTTP tests for Google OAuth scopes and session-bound state. */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from 'vitest';
import https from 'node:https';
import express from 'express';
import session from 'express-session';
import passport from 'passport';
import { startServer, TestServerHandle } from './helpers/testServer';
import { setupPassport } from '../../src/server/config/passport';
import authRoutes from '../../src/server/routes/auth';
import { resetAllRateLimiters } from '../../src/server/middleware/rateLimit';

describe('Google sign-in', () => {
  let server: TestServerHandle;
  const originalClientId = process.env.GOOGLE_CLIENT_ID;

  beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    setupPassport();
  });

  afterAll(() => {
    if (originalClientId === undefined) {
      delete process.env.GOOGLE_CLIENT_ID;
    } else {
      process.env.GOOGLE_CLIENT_ID = originalClientId;
    }
  });

  beforeEach(async () => {
    const app = express();
    app.use(
      session({
        secret: 'oauth-test',
        resave: false,
        saveUninitialized: false,
      }),
    );
    app.use(passport.initialize());
    app.use('/auth', authRoutes);
    server = await startServer(app);
  });

  afterEach(async () => {
    if (server) await server.close();
    vi.restoreAllMocks();
    resetAllRateLimiters();
  });

  function startSignIn() {
    return fetch(`${server.baseUrl}/auth/google`, { redirect: 'manual' });
  }

  it('requests only the profile and email scopes, without offline access', async () => {
    const res = await startSignIn();
    expect(res.status).toBe(302);

    const location = new URL(res.headers.get('location') ?? '');
    expect(location.hostname).toBe('accounts.google.com');
    expect(location.searchParams.get('scope')?.split(' ').sort()).toEqual([
      'email',
      'profile',
    ]);
    expect(location.searchParams.has('access_type')).toBe(false);
    expect(location.searchParams.has('prompt')).toBe(false);
    expect(location.searchParams.has('include_granted_scopes')).toBe(false);
  });

  it('sends a fresh state tied to the browser session', async () => {
    const first = await startSignIn();
    const second = await startSignIn();
    const firstState = new URL(
      first.headers.get('location') ?? '',
    ).searchParams.get('state');
    const secondState = new URL(
      second.headers.get('location') ?? '',
    ).searchParams.get('state');
    expect(firstState).toBeTruthy();
    expect(secondState).toBeTruthy();
    expect(secondState).not.toBe(firstState);
    expect(first.headers.get('set-cookie')).toContain('connect.sid=');
  });

  it.each(['missing', 'mismatched', 'no session'])(
    'rejects an OAuth callback with %s state before contacting Google',
    async (scenario) => {
      const tokenExchange = vi
        .spyOn(https, 'request')
        .mockImplementation(() => {
          throw new Error('Unexpected Google token exchange');
        });
      const initial = await startSignIn();
      const cookie = initial.headers.get('set-cookie')?.split(';', 1)[0];
      const callback = new URL('/auth/google/callback', server.baseUrl);
      callback.searchParams.set('code', 'unverified-code');
      if (scenario === 'mismatched')
        callback.searchParams.set('state', 'wrong-state');
      if (scenario === 'no session') {
        const state = new URL(
          initial.headers.get('location') ?? '',
        ).searchParams.get('state');
        if (state) callback.searchParams.set('state', state);
      }
      const response = await fetch(callback, {
        headers:
          cookie && scenario !== 'no session' ? { Cookie: cookie } : undefined,
        redirect: 'manual',
      });
      await response.text();
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/auth/access-denied');
      expect(tokenExchange).not.toHaveBeenCalled();
    },
  );
});
