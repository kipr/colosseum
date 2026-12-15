/**
 * Unit tests for the auth middleware module: requireAuth, requireAdmin,
 * requireJudgeSession, requireEventChatAccess and isJudgeSessionValidForEvent.
 *
 * Each middleware has exactly two outcomes: hand the request on with a bare
 * `next()`, or answer it itself and stop. The assertions below pin both halves
 * of each outcome, so a request that is let through must not also get a
 * response (or an error passed to `next`), and a rejected one must get exactly
 * the expected status and body without reaching `next`.
 *
 * The request mock lets `isAuthenticated()` and `req.user` vary independently,
 * which real Passport never does (its `isAuthenticated()` is `!!req.user`).
 * That is deliberate: it is the only way to show that each condition is
 * actually checked, rather than one standing in for the other.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from 'vitest';
import type { Response, NextFunction } from 'express';
import {
  requireAuth,
  requireAdmin,
  requireJudgeSession,
  requireEventChatAccess,
  isJudgeSessionValidForEvent,
  AuthRequest,
  JudgeAuth,
} from '../../../src/server/middleware/auth';

interface MockRequestOptions {
  /**
   * What `isAuthenticated()` returns, or `'absent'` for a request on which
   * Passport never installed the method.
   */
  authenticated: boolean | 'absent';
  user?: unknown;
  /** `req.session`; omit for a request with no session at all. */
  session?: { judgeAuth?: JudgeAuth };
  body?: unknown;
  params?: Record<string, string>;
}

function mockReq({
  authenticated,
  user,
  session,
  body,
  params = {},
}: MockRequestOptions): AuthRequest {
  const req = { user, session, body, params } as unknown as AuthRequest;
  if (authenticated === 'absent') return req;
  // Passport's isAuthenticated reads `this`, so a middleware that detaches it
  // (`const { isAuthenticated } = req`) breaks in production. Fail loudly here
  // too instead of letting a context-free stub hide that.
  req.isAuthenticated = function (this: unknown) {
    if (this !== req) {
      throw new Error('isAuthenticated() must be called as a method of req');
    }
    return authenticated;
  } as AuthRequest['isAuthenticated'];
  return req;
}

interface MockResponse {
  res: Response;
  status: Mock;
  json: Mock;
}

function mockRes(): MockResponse {
  const res = {} as Response;
  const status = vi.fn().mockReturnValue(res);
  const json = vi.fn().mockReturnValue(res);
  Object.assign(res, { status, json });
  return { res, status, json };
}

/** The request went on to the next handler, untouched and without an error. */
function expectPassedThrough(next: Mock, { status, json }: MockResponse) {
  expect(next).toHaveBeenCalledExactlyOnceWith();
  expect(status).not.toHaveBeenCalled();
  expect(json).not.toHaveBeenCalled();
}

/** The middleware answered the request itself and stopped the chain. */
function expectRejected(
  next: Mock,
  { status, json }: MockResponse,
  code: number,
  body: unknown,
) {
  expect(next).not.toHaveBeenCalled();
  expect(status).toHaveBeenCalledExactlyOnceWith(code);
  expect(json).toHaveBeenCalledExactlyOnceWith(body);
}

const ADMIN = { id: 1, is_admin: true };
const NON_ADMIN = { id: 2, is_admin: false };

describe('requireAuth', () => {
  const UNAUTHENTICATED = { error: 'Authentication required' };

  function run(options: MockRequestOptions) {
    const response = mockRes();
    const next = vi.fn();
    requireAuth(mockReq(options), response.res, next as NextFunction);
    return { response, next };
  }

  it('calls next for an authenticated non-admin (admin is not required)', () => {
    const { response, next } = run({ authenticated: true, user: NON_ADMIN });
    expectPassedThrough(next, response);
  });

  it('calls next for an authenticated admin', () => {
    const { response, next } = run({ authenticated: true, user: ADMIN });
    expectPassedThrough(next, response);
  });

  it('returns 401 when not authenticated', () => {
    const { response, next } = run({ authenticated: false });
    expectRejected(next, response, 401, UNAUTHENTICATED);
  });

  it('returns 401 when not authenticated even if req.user is populated', () => {
    // isAuthenticated() is the authority, not the presence of req.user.
    const { response, next } = run({ authenticated: false, user: ADMIN });
    expectRejected(next, response, 401, UNAUTHENTICATED);
  });
});

describe('requireAdmin', () => {
  // requireAdmin answers every refusal with 403, unauthenticated included.
  const FORBIDDEN = { error: 'Admin access required' };

  function run(options: MockRequestOptions) {
    const response = mockRes();
    const next = vi.fn();
    requireAdmin(mockReq(options), response.res, next as NextFunction);
    return { response, next };
  }

  it('calls next when authenticated and admin', () => {
    const { response, next } = run({ authenticated: true, user: ADMIN });
    expectPassedThrough(next, response);
  });

  it('returns 403 when authenticated but not admin', () => {
    const { response, next } = run({ authenticated: true, user: NON_ADMIN });
    expectRejected(next, response, 403, FORBIDDEN);
  });

  it('returns 403 when the user has no is_admin flag', () => {
    const { response, next } = run({ authenticated: true, user: { id: 3 } });
    expectRejected(next, response, 403, FORBIDDEN);
  });

  it('returns 403 when authenticated but the user object is missing', () => {
    const { response, next } = run({ authenticated: true, user: undefined });
    expectRejected(next, response, 403, FORBIDDEN);
  });

  it('returns 403 when not authenticated', () => {
    const { response, next } = run({ authenticated: false });
    expectRejected(next, response, 403, FORBIDDEN);
  });

  it('returns 403 when not authenticated even if req.user is an admin', () => {
    // Without this case, dropping the isAuthenticated() check would go
    // unnoticed: every other unauthenticated case has no user at all.
    const { response, next } = run({ authenticated: false, user: ADMIN });
    expectRejected(next, response, 403, FORBIDDEN);
  });
});

// ---------------------------------------------------------------------------
// Judge sessions
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);

/** A judge session for template 7 covering events 10 and 11, valid for 1 min. */
function judgeAuth(overrides: Partial<JudgeAuth> = {}): JudgeAuth {
  return {
    templateId: 7,
    eventIds: [10, 11],
    conversationKey: 'conversation-key',
    issuedAt: NOW - 60_000,
    expiresAt: NOW + 60_000,
    ...overrides,
  };
}

const JUDGE_REQUIRED = {
  error: 'Judge session required. Please verify your access code.',
};
const JUDGE_EXPIRED = {
  error: 'Judge session expired. Please verify your access code again.',
};
const WRONG_TEMPLATE = {
  error: 'Judge session does not match the requested template.',
};
const WRONG_EVENT = {
  error: 'Judge session does not match the requested event.',
};

describe('judge session checks', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('requireJudgeSession', () => {
    function run(options: MockRequestOptions) {
      const response = mockRes();
      const next = vi.fn();
      requireJudgeSession(mockReq(options), response.res, next as NextFunction);
      return { response, next };
    }

    it('lets an authenticated user through without a judge session', () => {
      // The body would fail every scope check if the bypass were skipped.
      const { response, next } = run({
        authenticated: true,
        user: ADMIN,
        body: { templateId: 99, eventId: 99 },
      });
      expectPassedThrough(next, response);
    });

    it('returns 401 when the request has no session', () => {
      const { response, next } = run({ authenticated: false });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('returns 401 when the session has no judge auth', () => {
      const { response, next } = run({ authenticated: false, session: {} });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('falls through to the judge check when Passport is not installed', () => {
      const { response, next } = run({ authenticated: 'absent' });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('returns 401 once the session has expired', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth({ expiresAt: NOW - 1 }) },
        body: { templateId: 7, eventId: 10 },
      });
      expectRejected(next, response, 401, JUDGE_EXPIRED);
    });

    it('still accepts the session at the exact expiry instant', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth({ expiresAt: NOW }) },
        body: { templateId: 7, eventId: 10 },
      });
      expectPassedThrough(next, response);
    });

    it('reports expiry before a scope mismatch', () => {
      // An expired judge must be told to re-verify, not that they are in the
      // wrong place.
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth({ expiresAt: NOW - 1 }) },
        body: { templateId: 99, eventId: 99 },
      });
      expectRejected(next, response, 401, JUDGE_EXPIRED);
    });

    it.each([
      ['numbers', { templateId: 7, eventId: 11 }],
      ['numeric strings', { templateId: '7', eventId: '11' }],
    ])('calls next when template and event match, given as %s', (_, body) => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        body,
      });
      expectPassedThrough(next, response);
    });

    it.each([
      ['no body', undefined],
      ['an empty body', {}],
      ['null ids', { templateId: null, eventId: null }],
    ])('skips the scope checks when the request has %s', (_, body) => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        body,
      });
      expectPassedThrough(next, response);
    });

    it('returns 403 when the template does not match', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        body: { templateId: 8, eventId: 10 },
      });
      expectRejected(next, response, 403, WRONG_TEMPLATE);
    });

    it('returns 403 when the event is outside the session', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        body: { templateId: 7, eventId: 12 },
      });
      expectRejected(next, response, 403, WRONG_EVENT);
    });
  });

  describe('requireEventChatAccess', () => {
    function run(options: MockRequestOptions) {
      const response = mockRes();
      const next = vi.fn();
      requireEventChatAccess(
        mockReq(options),
        response.res,
        next as NextFunction,
      );
      return { response, next };
    }

    it('lets an authenticated user through without a judge session', () => {
      const { response, next } = run({
        authenticated: true,
        user: NON_ADMIN,
        params: { eventId: '99' },
      });
      expectPassedThrough(next, response);
    });

    it('returns 401 when the request has no session', () => {
      const { response, next } = run({
        authenticated: false,
        params: { eventId: '10' },
      });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('returns 401 when the session has no judge auth', () => {
      const { response, next } = run({
        authenticated: false,
        session: {},
        params: { eventId: '10' },
      });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('falls through to the judge check when Passport is not installed', () => {
      const { response, next } = run({
        authenticated: 'absent',
        params: { eventId: '10' },
      });
      expectRejected(next, response, 401, JUDGE_REQUIRED);
    });

    it('returns 401 once the session has expired', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth({ expiresAt: NOW - 1 }) },
        params: { eventId: '10' },
      });
      expectRejected(next, response, 401, JUDGE_EXPIRED);
    });

    it('still accepts the session at the exact expiry instant', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth({ expiresAt: NOW }) },
        params: { eventId: '10' },
      });
      expectPassedThrough(next, response);
    });

    it('calls next when the route event is in the session', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        params: { eventId: '11' },
      });
      expectPassedThrough(next, response);
    });

    it('returns 403 when the route event is outside the session', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        params: { eventId: '12' },
      });
      expectRejected(next, response, 403, WRONG_EVENT);
    });

    it('returns 403 when the route has no event id', () => {
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
      });
      expectRejected(next, response, 403, WRONG_EVENT);
    });

    it('takes the event from the route, never from the body', () => {
      // A judge must not reach another event's chat by naming one of their
      // own events in the request body.
      const { response, next } = run({
        authenticated: false,
        session: { judgeAuth: judgeAuth() },
        params: { eventId: '12' },
        body: { eventId: 10 },
      });
      expectRejected(next, response, 403, WRONG_EVENT);
    });
  });

  describe('isJudgeSessionValidForEvent', () => {
    function check(session: MockRequestOptions['session'], eventId: number) {
      return isJudgeSessionValidForEvent(
        mockReq({ authenticated: false, session }),
        eventId,
      );
    }

    it('is true for an unexpired session that covers the event', () => {
      expect(check({ judgeAuth: judgeAuth() }, 11)).toBe(true);
    });

    it('is true at the exact expiry instant', () => {
      expect(check({ judgeAuth: judgeAuth({ expiresAt: NOW }) }, 10)).toBe(
        true,
      );
    });

    it('is false for an event the session does not cover', () => {
      expect(check({ judgeAuth: judgeAuth() }, 12)).toBe(false);
    });

    it('is false once the session has expired', () => {
      expect(check({ judgeAuth: judgeAuth({ expiresAt: NOW - 1 }) }, 10)).toBe(
        false,
      );
    });

    it('is false without a judge session', () => {
      expect(check({}, 10)).toBe(false);
      expect(check(undefined, 10)).toBe(false);
    });
  });
});
