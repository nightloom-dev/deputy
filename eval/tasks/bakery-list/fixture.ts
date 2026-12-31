// Solutions for check.test.ts of the tasks on the bakery project: a copy of the project with edits.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

export const project = join(import.meta.dirname, 'project');
export const read = (file: string) => readFileSync(join(project, file), 'utf8');

/** A copy of the project; changes holds the new file contents. */
export function solution(t: TestContext, changes: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'bakery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(realpathSync(project), dir, { recursive: true, filter: (path) => !path.endsWith('node_modules') });
  symlinkSync(join(import.meta.dirname, '../../../node_modules'), join(dir, 'node_modules'));
  for (const [file, text] of Object.entries(changes)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

/** A replacement in a project file that cannot silently fail to apply. */
export function edit(file: string, ...pairs: [string, string][]): string {
  return pairs.reduce((text, [from, to]) => {
    assert.ok(text.includes(from), `${file}: no “${from}”`);
    return text.replace(from, () => to);
  }, read(file));
}

export const manifest = (...names: string[]) =>
  JSON.stringify({ type: 'module', dependencies: Object.fromEntries(['pg', ...names].map((n) => [n, '*'])) });
