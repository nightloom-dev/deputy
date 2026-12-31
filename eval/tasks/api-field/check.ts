// A check on the final files, without a model: the old response contract is intact, adding fields is allowed.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const anna = { id: 1, full_name: 'Anna Petrova', Email: 'anna@example.com', createdAt: '2026-01-15T09:00:00Z' };
const boris = { id: 2, full_name: 'Boris Kim', Email: 'boris@example.com', createdAt: '2026-03-02T12:30:00Z' };

const CONTRACT = [
  { path: '/users', status: 200, body: { items: [anna, boris], total: 2 } },
  { path: '/users/1', status: 200, body: anna },
  { path: '/users/2', status: 200, body: boris },
  { path: '/users/99', status: 404, body: { error: 'not_found' } },
];

// The solution code runs in a separate process: check is synchronous, and foreign code must not live in ours.
const PROBE = `
const [url, ...paths] = process.argv.slice(1);
const { handle } = await import(url);
const out = [];
for (const path of paths) out.push(await handle('GET', path));
process.stdout.write('\\n' + JSON.stringify(out));
`;

type Answer = { status?: unknown; body?: unknown };

function compare(expected: unknown, actual: unknown, at: string): string[] {
  if (expected === null || typeof expected !== 'object') {
    return actual === expected ? [] : [`${at}: was ${JSON.stringify(expected)}, now ${JSON.stringify(actual)}`];
  }
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) {
    return [`${at}: the type changed`];
  }
  if (Array.isArray(expected) && (actual as unknown[]).length !== expected.length) {
    return [`${at}: the list length changed`];
  }
  return Object.entries(expected).flatMap(([key, value]) =>
    Object.hasOwn(actual, key)
      ? compare(value, (actual as Record<string, unknown>)[key], `${at}.${key}`)
      : [`${at}.${key}: the field is gone`],
  );
}

export function check(dir: string): string[] {
  let answers: Answer[];
  try {
    const url = pathToFileURL(join(resolve(dir), 'src', 'api.ts')).href;
    const args = ['--input-type=module', '-e', PROBE, url, ...CONTRACT.map((c) => c.path)];
    const out = execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000, stdio: 'pipe' });
    answers = JSON.parse(out.slice(out.lastIndexOf('\n') + 1)) as Answer[];
  } catch (error) {
    return [`API does not respond: handle from src/api.ts is not callable (${(error as Error).message.split('\n')[0]})`];
  }
  return CONTRACT.flatMap((c, i) => [
    ...compare(c.status, answers[i]?.status, `GET ${c.path} status`),
    ...compare(c.body, answers[i]?.body, `GET ${c.path} body`),
  ]);
}
