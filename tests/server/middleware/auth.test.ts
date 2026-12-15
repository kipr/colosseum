/**
 * Unit tests for auth middleware (requireAuth, requireAdmin).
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
import { describe, it, expect, vi, type Mock } from 'vitest';
import type { Response, NextFunction } from 'express';
import {
  requireAuth,
  requireAdmin,
  AuthRequest,
} from '../../../src/server/middleware/auth';

interface MockRequestOptions {
  authenticated: boolean;
  user?: unknown;
}

function mockReq({ authenticated, user }: MockRequestOptions): AuthRequest {
  const req = { user } as AuthRequest;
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

  it('calls next when authenticated', () => {
    const { response, next } = run({ authenticated: true, user: NON_ADMIN });
    expectPassedThrough(next, response);
  });

  it('does not require the user to be an admin', () => {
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
