/**
 * HTTP tests for the central Express error handler.
 */
import { format } from 'node:util';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  createTestApp,
  startServer,
  TestServerHandle,
} from './helpers/testServer';

describe('errorHandler', () => {
  let server: TestServerHandle | undefined;

  afterEach(async () => {
    if (server) await server.close();
    server = undefined;
    vi.restoreAllMocks();
  });

  it('returns a generic 500 without leaking the error message', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createTestApp();
    app.get('/boom', async () => {
      throw new Error('relation "secret_table" does not exist');
    });
    server = await startServer(app);

    const res = await fetch(`${server.baseUrl}/boom`);
    const text = await res.text();

    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Internal server error' });
    expect(text).not.toContain('secret_table');
    expect(errorSpy).toHaveBeenCalledWith(
      'Unhandled error on %s %s:',
      'GET',
      '/boom',
      expect.any(Error),
    );
    const log = format(...errorSpy.mock.calls[0]);
    expect(log).toContain('relation "secret_table" does not exist');
    expect(log).toMatch(/\n\s+at /);
  });

  it('does not treat format specifiers in the URL as format directives', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createTestApp();
    // A path-less middleware, so the router never percent-decodes the URL.
    app.use(() => {
      throw new Error('handler failed');
    });
    server = await startServer(app);

    const res = await fetch(`${server.baseUrl}/boom%c%o`);

    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledOnce();
    const log = format(...errorSpy.mock.calls[0]);
    expect(log).toContain('Unhandled error on GET /boom%c%o:');
    expect(log).toContain('handler failed');
  });

  it('keeps the query string out of the error log', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createTestApp();
    app.get('/auth/callback', async () => {
      throw new Error('token exchange failed');
    });
    server = await startServer(app);

    const res = await fetch(
      `${server.baseUrl}/auth/callback?code=secret-auth-code&state=xyz`,
    );

    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledOnce();
    const log = format(...errorSpy.mock.calls[0]);
    expect(log).toContain('Unhandled error on GET /auth/callback:');
    expect(log).not.toContain('secret-auth-code');
  });

  it('returns 400 for a route param that cannot be percent-decoded', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createTestApp();
    app.get('/items/:id', (req, res) => {
      res.json({ id: req.params.id });
    });
    server = await startServer(app);

    const res = await fetch(`${server.baseUrl}/items/%E0`);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Malformed URL' });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('keeps exposed client errors such as malformed JSON as 400', async () => {
    const app = createTestApp();
    app.post('/echo', (req, res) => {
      res.json(req.body);
    });
    server = await startServer(app);

    const res = await fetch(`${server.baseUrl}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
  });

  it('delegates to Express when headers were already sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createTestApp();
    app.get('/partial', async (_req, res) => {
      res.status(200);
      res.write('partial');
      throw new Error('late failure');
    });
    server = await startServer(app);

    // Express's default handler destroys the socket, so the body read fails
    // instead of a second response being written.
    const res = await fetch(`${server.baseUrl}/partial`);
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();
  });
});
