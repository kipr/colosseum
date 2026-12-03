import { expect, test } from '@playwright/test';
import { closeE2eDb, e2eDb } from './helpers/db';
import {
  deleteSession,
  seedAdminSession,
  setSessionCookie,
} from './helpers/session';

test.describe('CSRF protection', () => {
  let admin: Awaited<ReturnType<typeof seedAdminSession>>;

  test.beforeEach(async ({ context }) => {
    admin = await seedAdminSession({
      email: 'csrf@kipr.org',
      name: 'CSRF Test Admin',
    });
    await setSessionCookie(context, admin.signedCookie);
  });

  test.afterEach(async () => {
    await deleteSession(admin.sid);
    await e2eDb().run('DELETE FROM users WHERE id = ?', [admin.adminUserId]);
    await closeE2eDb();
  });

  test('only accepts writes from the configured browser origin', async ({
    context,
    baseURL,
  }) => {
    const { lastID: eventId } = await e2eDb().run(
      'INSERT INTO events (name) VALUES (?) RETURNING id',
      ['CSRF test event'],
    );
    const path = `/events/${eventId}`;
    const origin = new URL(baseURL!).origin;
    const referer = `${origin}/admin/events`;
    const rejected: Record<string, Record<string, string>> = {
      'missing headers': {},
      'wrong port on the same host': { Origin: 'http://localhost:3001' },
      'wrong scheme on the same host': {
        Origin: origin.replace('http:', 'https:'),
      },
      'untrusted Referer': { Referer: 'https://untrusted.example/admin' },
      'untrusted Origin takes precedence over Referer': {
        Origin: 'https://untrusted.example',
        Referer: referer,
      },
      'opaque Origin': { Origin: 'null', Referer: referer },
      'malformed Origin': { Origin: `${origin}/admin`, Referer: referer },
    };
    try {
      for (const [label, headers] of Object.entries(rejected)) {
        const response = await context.request.patch(path, {
          headers,
          data: { name: 'Rejected update' },
        });
        expect.soft(response.status(), label).toBe(403);
      }
      const read = await context.request.get(path);
      expect(read.status()).toBe(200);
      expect.soft(await read.json()).toMatchObject({ name: 'CSRF test event' });

      const fallback = await context.request.patch(path, {
        headers: { Referer: referer },
        data: { name: 'Trusted Referer' },
      });
      expect(fallback.status()).toBe(200);
      const trusted = await context.request.patch(path, {
        headers: { Origin: origin },
        data: { name: 'Trusted Origin' },
      });
      expect(trusted.status()).toBe(200);
    } finally {
      await e2eDb().run('DELETE FROM audit_log WHERE event_id = ?', [eventId]);
      await e2eDb().run('DELETE FROM events WHERE id = ?', [eventId]);
    }
  });

  test('logout requires a trusted POST and works from the browser', async ({
    page,
  }) => {
    const otherOrigin = await page.request.post('/auth/logout', {
      headers: { Origin: 'https://untrusted.example' },
      maxRedirects: 0,
    });
    expect.soft(otherOrigin.status()).toBe(403);
    const legacy = await page.request.get('/auth/logout', { maxRedirects: 0 });
    expect.soft(legacy.status()).toBe(404);
    expect((await page.request.get('/auth/user')).status()).toBe(200);

    await page.goto('/');
    const logoutResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/auth/logout' &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Logout' }).click();
    expect((await logoutResponse).status()).toBe(204);
    await expect(
      page.getByRole('button', { name: 'Login with Google' }),
    ).toBeVisible();
    expect((await page.request.get('/auth/user')).status()).toBe(401);
  });
});
