/**
 * HTTP tests for the CSRF origin check.
 *
 * Forwarded headers stand in for Vite's sanitized proxy metadata.
 */
import { format } from 'node:util';
import express from 'express';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { csrfProtection } from '../../src/server/middleware/csrf';
import { startServer, TestServerHandle } from './helpers/testServer';

const CLIENT_URL = 'http://localhost:5173';
const LAN_HOST = '192.168.1.10:5173';
const LAN_ORIGIN = `http://${LAN_HOST}`;
const APP_ORIGIN = 'https://app.example.org';

function createApp(trustProxy: boolean, production = false) {
  const app = express();
  if (trustProxy) app.set('trust proxy', 'loopback');
  app.use(
    production
      ? csrfProtection(APP_ORIGIN)
      : csrfProtection(CLIENT_URL, { allowRequestOrigin: true }),
  );
  app.all('/write', (_req, res) => {
    res.sendStatus(204);
  });
  return app;
}

async function send(
  server: TestServerHandle,
  headers: Record<string, string>,
  method = 'POST',
): Promise<number> {
  const res = await fetch(`${server.baseUrl}/write`, { method, headers });
  return res.status;
}

describe('csrfProtection', () => {
  let proxied: TestServerHandle;
  let direct: TestServerHandle;
  let production: TestServerHandle;
  let warnSpy: MockInstance<typeof console.warn>;

  beforeAll(async () => {
    proxied = await startServer(createApp(true));
    direct = await startServer(createApp(false));
    production = await startServer(createApp(true, true));
  });

  afterAll(async () => {
    await proxied?.close();
    await direct?.close();
    await production?.close();
  });

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])(
    'lets %s through without headers',
    async (method) => {
      expect(await send(proxied, {}, method)).toBe(204);
    },
  );

  it.each<[string, Record<string, string>]>([
    ['the configured origin', { Origin: CLIENT_URL }],
    [
      'a LAN address forwarded by the proxy',
      { Origin: LAN_ORIGIN, 'X-Forwarded-Host': LAN_HOST },
    ],
    [
      'an HTTPS alias behind a proxy',
      {
        Origin: 'https://www.example.org',
        'X-Forwarded-Host': 'www.example.org',
        'X-Forwarded-Proto': 'https',
      },
    ],
    [
      'a forwarded host with a default port and mixed case',
      {
        Origin: 'https://www.example.org',
        'X-Forwarded-Host': 'WWW.example.org:443',
        'X-Forwarded-Proto': 'https',
      },
    ],

    [
      'a Referer on the forwarded host when Origin is absent',
      { Referer: `${LAN_ORIGIN}/judge`, 'X-Forwarded-Host': LAN_HOST },
    ],
  ])('accepts %s', async (_label, headers) => {
    expect(await send(proxied, headers)).toBe(204);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("accepts the request's own origin without proxy headers", async () => {
    expect(await send(direct, { Origin: direct.baseUrl })).toBe(204);
    expect(await send(proxied, { Origin: proxied.baseUrl })).toBe(204);
  });

  it.each<[string, Record<string, string>]>([
    ['missing headers', {}],
    [
      'a foreign Origin',
      { Origin: 'https://evil.example', 'X-Forwarded-Host': LAN_HOST },
    ],
    [
      'the wrong port on the forwarded host',
      { Origin: 'http://192.168.1.10:3000', 'X-Forwarded-Host': LAN_HOST },
    ],
    [
      'the wrong scheme on the forwarded host',
      { Origin: `https://${LAN_HOST}`, 'X-Forwarded-Host': LAN_HOST },
    ],
    [
      'an opaque Origin, even with a valid Referer',
      {
        Origin: 'null',
        Referer: `${LAN_ORIGIN}/judge`,
        'X-Forwarded-Host': LAN_HOST,
      },
    ],
    [
      'a malformed Origin, even with a valid Referer',
      {
        Origin: `${LAN_ORIGIN}/judge`,
        Referer: `${LAN_ORIGIN}/judge`,
        'X-Forwarded-Host': LAN_HOST,
      },
    ],
    [
      'an untrusted Referer',
      {
        Referer: 'https://evil.example/page',
        'X-Forwarded-Host': LAN_HOST,
      },
    ],
    [
      'a non-HTTP forwarded protocol with an opaque Origin',
      {
        Origin: 'null',
        'X-Forwarded-Host': 'example.org',
        'X-Forwarded-Proto': 'file',
      },
    ],
  ])('rejects %s', async (_label, headers) => {
    expect(await send(proxied, headers)).toBe(403);
  });

  it('ignores X-Forwarded-Host when no proxy is trusted', async () => {
    expect(
      await send(direct, { Origin: LAN_ORIGIN, 'X-Forwarded-Host': LAN_HOST }),
    ).toBe(403);
  });

  it('defaults to the configured origin even for a same-origin request on another host', async () => {
    expect(await send(production, { Origin: production.baseUrl })).toBe(403);
    expect(await send(production, { Origin: APP_ORIGIN })).toBe(204);
    expect(await send(production, { Referer: `${APP_ORIGIN}/judge` })).toBe(
      204,
    );
  });

  it('logs the received and expected origins on rejection', async () => {
    expect(
      await send(proxied, {
        Origin: 'https://evil.example',
        'X-Forwarded-Host': LAN_HOST,
      }),
    ).toBe(403);
    expect(warnSpy).toHaveBeenCalledOnce();
    const log = format(...warnSpy.mock.calls[0]);
    expect(log).toContain('POST /write');
    expect(log).toContain('"https://evil.example"');
    expect(log).toContain(CLIENT_URL);
    expect(log).toContain(LAN_ORIGIN);
  });
});
