import { expect, test } from '@playwright/test';
import fields from '../templates/botball-2027-seeding-scoring-fields.json';
import { closeE2eDb, e2eDb, uniqueSuffix } from './helpers/db';

const title = `2027 Botball layout test ${uniqueSuffix()}`;
const accessCode = `e2e-botball-2027-layout-${uniqueSuffix()}`;
let eventId: number;
let templateId: number;

test.beforeAll(async () => {
  const db = e2eDb();
  const event = await db.run(
    `INSERT INTO events (name, status, seeding_rounds, score_accept_mode)
     VALUES (?, 'active', 1, 'manual') RETURNING id`,
    [title],
  );
  eventId = Number(event.lastID);
  const template = await db.run(
    `INSERT INTO scoresheet_templates (name, schema, access_code, is_active)
     VALUES (?, ?, ?, TRUE) RETURNING id`,
    [
      title,
      JSON.stringify({ title, layout: 'two-column', fields }),
      accessCode,
    ],
  );
  templateId = Number(template.lastID);
  await db.run(
    `INSERT INTO event_scoresheet_templates (event_id, template_id, template_type)
     VALUES (?, ?, 'seeding') RETURNING id`,
    [eventId, templateId],
  );
});

test.afterAll(async () => {
  const db = e2eDb();
  await db.run('DELETE FROM event_scoresheet_templates WHERE event_id = ?', [
    eventId,
  ]);
  await db.run('DELETE FROM scoresheet_templates WHERE id = ?', [templateId]);
  await db.run('DELETE FROM events WHERE id = ?', [eventId]);
  await closeE2eDb();
});

test('Cup Stack has its own subsection and controls fit in their cells', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto('/judge');
  await page.locator('.template-card', { hasText: title }).click();
  await page
    .getByPlaceholder('Enter code provided by administrator')
    .fill(accessCode);
  await page.getByRole('button', { name: 'Access Scoresheet' }).click();
  await page.waitForURL(/\/scoresheet/);

  const groups = page.locator('.scoresheet-column .repeatable-group');
  await expect(groups).toHaveCount(2);
  await expect(
    page.locator('.scoresheet-column .group-header:has(+ .repeatable-group)'),
  ).toHaveText(['Cup Stack', 'Cup Stack']);

  const group = groups.first();
  const firstRow = group.locator('.repeatable-group-row').first();
  const selects = firstRow.locator('select');
  await selects.nth(0).selectOption('300');
  await selects.nth(1).selectOption('3');
  await expect(firstRow.locator('.calculated-value')).toHaveText('900');
  await expect(group.locator('.repeatable-group-row')).toHaveCount(2);

  for (const width of [900, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const overflowing = await group
      .locator('.repeatable-group-control > :is(select, .calculated-value)')
      .evaluateAll((controls) =>
        controls
          .filter((control) => {
            const bounds = control.getBoundingClientRect();
            const cell = control.parentElement!.getBoundingClientRect();
            return (
              bounds.left < cell.left - 0.5 || bounds.right > cell.right + 0.5
            );
          })
          .map((control) => control.outerHTML),
      );
    expect(overflowing, `Controls overflowing at ${width}px`).toEqual([]);

    const separated = await group
      .locator('.repeatable-group-title > span')
      .evaluateAll(([label, note]) => {
        const labelBounds = label.getBoundingClientRect();
        const noteBounds = note.getBoundingClientRect();
        return (
          noteBounds.left > labelBounds.right + 1 ||
          noteBounds.top > labelBounds.bottom + 1
        );
      });
    expect(separated, `Title and inventory note at ${width}px`).toBe(true);
  }
});
