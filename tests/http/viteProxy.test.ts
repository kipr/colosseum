import express from 'express';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { csrfProtection } from '../../src/server/middleware/csrf';
import { startServer, type TestServerHandle } from './helpers/testServer';

const CLIENT_ORIGIN = 'http://localhost:5173';
const WRITE_PATH = '/api/test-write';

describe('Vite API proxy', () => {
  let backend: TestServerHandle;
  let frontend: TestServerHandle;
  let vite: ViteDevServer;

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(csrfProtection(CLIENT_ORIGIN, { allowRequestOrigin: true }));
    app.post(WRITE_PATH, (req, res) => {
      res.json({
        host: req.get('X-Forwarded-Host'),
        proto: req.get('X-Forwarded-Proto'),
        ip: req.get('X-Forwarded-For'),
      });
    });
    app.options(WRITE_PATH, (_req, res) => res.sendStatus(200));
    backend = await startServer(app);

    vi.stubEnv('COLOSSEUM_API_URL', backend.baseUrl);
    try {
      vite = await createServer({
        server: { middlewareMode: true, ws: false, watch: null },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
    } finally {
      vi.unstubAllEnvs();
    }
    const proxy = express();
    proxy.use(vite.middlewares);
    frontend = await startServer(proxy);
  });

  afterAll(async () => {
    await frontend?.close();
    await vite?.close();
    await backend?.close();
  });

  it('replaces forwarded metadata and preserves writes from the actual Vite origin', async () => {
    const res = await fetch(`${frontend.baseUrl}${WRITE_PATH}`, {
      method: 'POST',
      headers: {
        Origin: frontend.baseUrl,
        'X-Forwarded-Host': 'upstream.example',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-For': '192.0.2.1',
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      host: new URL(frontend.baseUrl).host,
      proto: 'http',
      ip: expect.stringMatching(/^(::ffff:)?127\.0\.0\.1$/),
    });
  });

  it('passes API preflights through to Express without applying Vite CORS', async () => {
    const res = await fetch(`${frontend.baseUrl}${WRITE_PATH}`, {
      method: 'OPTIONS',
      headers: {
        Origin: CLIENT_ORIGIN,
        'Access-Control-Request-Method': 'POST',
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.has('Access-Control-Allow-Origin')).toBe(false);
  });
});
