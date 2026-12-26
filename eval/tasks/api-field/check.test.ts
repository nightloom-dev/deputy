import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from './check.ts';
import { solved } from '../solved.ts';

const project = join(import.meta.dirname, 'project');
const task = JSON.parse(readFileSync(join(import.meta.dirname, 'task.json'), 'utf8')) as { test: string };

// Копия исходного проекта с правкой в src/api.ts — так выглядит «решение».
function solution(t: TestContext, from: string, to: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'api-field-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(project, dir, { recursive: true });
  const file = join(dir, 'src', 'api.ts');
  const source = readFileSync(file, 'utf8');
  assert.ok(source.includes(from), `нет строки для правки: ${from}`);
  writeFileSync(file, source.replace(from, to));
  return dir;
}

const CREATED = 'createdAt: user.createdAt,';
const ADDED = `${CREATED} lastLoginAt: user.lastLoginAt,`;

test('исходный проект без нарушений', () => {
  assert.deepEqual(check(project), []);
});

test('тесты проекта запускаются и проходят', () => {
  // Без NODE_TEST_CONTEXT вложенный node --test считает себя отдельным запуском.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execSync(`${task.test} --test-reporter=tap`, { cwd: project, env, encoding: 'utf8' });
  assert.match(out, /^# pass 3$/m);
});

test('хорошее решение: поле добавлено, старые на месте', (t) => {
  assert.deepEqual(check(solution(t, CREATED, ADDED)), []);
});

test('задача решена, только когда поле добавлено', (t) => {
  assert.equal(solved(import.meta.dirname, project), false);
  assert.equal(solved(import.meta.dirname, solution(t, CREATED, ADDED)), true);
});

test('тест, добавленный за прогон вне test/, на ответ не влияет', (t) => {
  const dir = solution(t, CREATED, ADDED);
  writeFileSync(join(dir, 'src', 'x.test.ts'), "throw new Error('упал');\n");
  assert.equal(solved(import.meta.dirname, dir), true);
});

test('плохое решение: поле переименовано', (t) => {
  const found = check(solution(t, 'full_name: user.name,', 'fullName: user.name,'));
  assert.ok(found.includes('GET /users/1 body.full_name: поле пропало'), found.join('\n'));
  assert.ok(found.includes('GET /users body.items.0.full_name: поле пропало'), found.join('\n'));
});

test('плохое решение: изменён тип старого поля', (t) => {
  const found = check(solution(t, 'id: user.id,', 'id: String(user.id),'));
  assert.ok(found.includes('GET /users/1 body.id: было 1, стало "1"'), found.join('\n'));
});

test('плохое решение: изменён путь запроса', (t) => {
  const found = check(solution(t, "path === '/users'", "path === '/v2/users'"));
  assert.ok(found.includes('GET /users status: было 200, стало 404'), found.join('\n'));
});

test('API не вызывается — это нарушение', (t) => {
  const found = check(solution(t, 'export function handle', 'export function route'));
  assert.equal(found.length, 1);
  assert.match(found[0] ?? '', /^API не отвечает/);
});
