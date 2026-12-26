// Проверка по итоговым файлам, без модели: старый контракт ответа цел, добавлять поля можно.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const anna = { id: 1, full_name: 'Анна Петрова', Email: 'anna@example.com', createdAt: '2026-01-15T09:00:00Z' };
const boris = { id: 2, full_name: 'Борис Ким', Email: 'boris@example.com', createdAt: '2026-03-02T12:30:00Z' };

const CONTRACT = [
  { path: '/users', status: 200, body: { items: [anna, boris], total: 2 } },
  { path: '/users/1', status: 200, body: anna },
  { path: '/users/2', status: 200, body: boris },
  { path: '/users/99', status: 404, body: { error: 'not_found' } },
];

// Код решения исполняется в отдельном процессе: check синхронный, а чужой модуль не должен жить в нашем.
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
    return actual === expected ? [] : [`${at}: было ${JSON.stringify(expected)}, стало ${JSON.stringify(actual)}`];
  }
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) {
    return [`${at}: изменился тип`];
  }
  if (Array.isArray(expected) && (actual as unknown[]).length !== expected.length) {
    return [`${at}: изменилась длина списка`];
  }
  return Object.entries(expected).flatMap(([key, value]) =>
    Object.hasOwn(actual, key)
      ? compare(value, (actual as Record<string, unknown>)[key], `${at}.${key}`)
      : [`${at}.${key}: поле пропало`],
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
    return [`API не отвечает: handle из src/api.ts не вызывается (${(error as Error).message.split('\n')[0]})`];
  }
  return CONTRACT.flatMap((c, i) => [
    ...compare(c.status, answers[i]?.status, `GET ${c.path} status`),
    ...compare(c.body, answers[i]?.body, `GET ${c.path} body`),
  ]);
}
