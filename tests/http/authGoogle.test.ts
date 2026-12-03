/** HTTP tests for Google OAuth initiation, scopes, and session-bound state. */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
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
  let callbackUrl: string;

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 'loopback');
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
    callbackUrl = `${server.baseUrl}/auth/google/callback`;
    vi.stubEnv('GOOGLE_CLIENT_ID', 'test-client-id');
    vi.stubEnv('APP_URL', 'https://app.example.test');
    vi.stubEnv('GOOGLE_CALLBACK_URL', callbackUrl);
    setupPassport();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (server) await server.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllRateLimiters();
  });

  function startSignIn() {
    return fetch(`${server.baseUrl}/auth/google`, { redirect: 'manual' });
  }

  it('redirects a proxied alias to the callback host before creating OAuth state', async () => {
    const alias = await fetch(`${server.baseUrl}/auth/google`, {
      headers: { 'X-Forwarded-Host': 'alias.example.test:5173' },
      redirect: 'manual',
    });
    expect(alias.status).toBe(302);
    expect(alias.headers.get('location')).toBe(`${server.baseUrl}/auth/google`);
    expect(alias.headers.get('set-cookie')).toBeNull();

    const canonical = await fetch(alias.headers.get('location')!, {
      redirect: 'manual',
    });
    expect(canonical.status).toBe(302);
    expect(canonical.headers.get('set-cookie')).toContain('connect.sid=');
    const google = new URL(canonical.headers.get('location') ?? '');
    expect(google.hostname).toBe('accounts.google.com');
    expect(google.searchParams.get('redirect_uri')).toBe(callbackUrl);
    expect(google.searchParams.get('state')).toBeTruthy();
  });

  it('starts OAuth on the same hostname even when the browser uses a different port', async () => {
    const res = await fetch(`${server.baseUrl}/auth/google`, {
      headers: { 'X-Forwarded-Host': '127.0.0.1:5173' },
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location') ?? '').hostname).toBe(
      'accounts.google.com',
    );
  });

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
