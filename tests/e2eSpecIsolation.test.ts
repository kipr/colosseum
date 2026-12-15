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
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

/** Playwright's `testDir`. */
const E2E_DIR = path.resolve(__dirname, '..', 'e2e');

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;

/**
 * Every source file under `dir`, at any depth, relative to it. That covers all
 * of Playwright's default `testMatch` (`*.spec.*` and `*.test.*` anywhere under
 * `testDir`) plus the helpers they import. The top-level `globalSetup.ts` is
 * left out: it holds the one sanctioned truncate.
 */
function e2eSourceFiles(dir: string): string[] {
  const walk = (relative: string): string[] =>
    fs
      .readdirSync(path.join(dir, relative), { withFileTypes: true })
      .flatMap((entry) => {
        const child = path.join(relative, entry.name);
        if (entry.isDirectory()) return walk(child);
        return entry.isFile() && SOURCE_FILE.test(entry.name) ? [child] : [];
      });
  return walk('')
    .filter((file) => file !== 'globalSetup.ts')
    .sort();
}

/** Remove SQL block and line comments, which PostgreSQL ignores. */
function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/**
 * `DELETE FROM <table>` statements with no WHERE. The table may be a quoted
 * identifier (`"session"`); after it, a statement runs up to the next `;` or
 * the next quote character that could close the string literal it sits in.
 * A WHERE that appears only inside a comment does not count.
 */
function unscopedDeletes(source: string): string[] {
  const statements =
    source.match(/DELETE\s+FROM\s+(?:"[^"]*"|\w+)[^`'";]*/gi) ?? [];
  return statements.filter((sql) => !/\bWHERE\b/i.test(stripSqlComments(sql)));
}

describe('e2e specs are safe to run in parallel', () => {
  const files = e2eSourceFiles(E2E_DIR);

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

describe('unscopedDeletes', () => {
  it.each([
    "db.run('DELETE FROM events')",
    "db.run('DELETE FROM events /* WHERE id = ? */')",
    "db.run('DELETE FROM events -- WHERE id = ?\\n')",
    '`DELETE FROM events -- WHERE id = ?\n`',
    "db.run('DELETE FROM a WHERE id = 1; DELETE FROM b')",
    'db.run(`DELETE FROM "session"`)',
  ])('flags %s', (source) => {
    expect(unscopedDeletes(source)).toHaveLength(1);
  });

  it.each([
    "db.run('DELETE FROM events WHERE id = ?', [id])",
    'db.run(`DELETE FROM "session" WHERE sid = ?`, [sid])',
    'db.run(`DELETE FROM teams\n     WHERE event_id = ? -- scoped\n`)',
    "db.run('DELETE FROM a WHERE id = 1; DELETE FROM b WHERE id = 2')",
  ])('accepts %s', (source) => {
    expect(unscopedDeletes(source)).toEqual([]);
  });
});

describe('e2eSourceFiles', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-guard-'));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('walks nested directories and skips globalSetup.ts', () => {
    const files = [
      'a.spec.ts',
      'nested/b.test.ts',
      'nested/deeper/c.spec.tsx',
      'helpers/deep/d.ts',
      'globalSetup.ts',
      'README.md',
    ];
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), '');
    }

    expect(e2eSourceFiles(root)).toEqual(
      [
        'a.spec.ts',
        path.join('helpers', 'deep', 'd.ts'),
        path.join('nested', 'b.test.ts'),
        path.join('nested', 'deeper', 'c.spec.tsx'),
      ].sort(),
    );
  });
});
