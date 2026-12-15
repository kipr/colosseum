/**
 * Static guard for the Playwright suite's parallel-safety contract.
 *
 * Spec files run concurrently in separate workers against one shared schema
 * (see `playwright.config.ts`), so a spec that truncates tables or deletes
 * rows without a WHERE clause wipes out data another spec is using right now.
 * The one sanctioned truncate lives in `e2e/globalSetup.ts`, which runs before
 * any worker starts.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const E2E_DIR = path.resolve(__dirname, '..', 'e2e');

/** Spec files plus the helpers they share. globalSetup is deliberately excluded. */
function e2eSources(): string[] {
  const specs = fs
    .readdirSync(E2E_DIR)
    .filter((name) => name.endsWith('.spec.ts'));
  const helpers = fs
    .readdirSync(path.join(E2E_DIR, 'helpers'))
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join('helpers', name));
  return [...specs, ...helpers];
}

/**
 * `DELETE FROM <table>` statements with no WHERE before the SQL string ends.
 * The table may be a quoted identifier (`"session"`); after it, the statement
 * text runs up to the next quote character that could close the literal.
 */
function unscopedDeletes(source: string): string[] {
  const statements =
    source.match(/DELETE\s+FROM\s+(?:"[^"]*"|\w+)[^`'"]*/gi) ?? [];
  return statements.filter((sql) => !/\bWHERE\b/i.test(sql));
}

describe('e2e specs are safe to run in parallel', () => {
  const files = e2eSources();

  it('finds the e2e sources', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s does not TRUNCATE', (file) => {
    const source = fs.readFileSync(path.join(E2E_DIR, file), 'utf8');
    expect(source).not.toMatch(/\bTRUNCATE\b/i);
  });

  it.each(files)('%s scopes every DELETE with WHERE', (file) => {
    const source = fs.readFileSync(path.join(E2E_DIR, file), 'utf8');
    expect(unscopedDeletes(source)).toEqual([]);
  });
});
