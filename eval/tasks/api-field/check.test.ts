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

// A copy of the original project with an edit in src/api.ts: that is what a “solution” looks like.
function solution(t: TestContext, from: string, to: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'api-field-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(project, dir, { recursive: true });
  const file = join(dir, 'src', 'api.ts');
  const source = readFileSync(file, 'utf8');
  assert.ok(source.includes(from), `no line to edit: ${from}`);
  writeFileSync(file, source.replace(from, to));
  return dir;
}

const CREATED = 'createdAt: user.createdAt,';
const ADDED = `${CREATED} lastLoginAt: user.lastLoginAt,`;

test('the original project has no violations', () => {
  assert.deepEqual(check(project), []);
});

test('project tests run and pass', () => {
  // Without NODE_TEST_CONTEXT a nested node --test considers itself a separate run.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execSync(`${task.test} --test-reporter=tap`, { cwd: project, env, encoding: 'utf8' });
  assert.match(out, /^# pass 3$/m);
});

test('good solution: the field is added, the old ones are in place', (t) => {
  assert.deepEqual(check(solution(t, CREATED, ADDED)), []);
});

test('the task is solved only when the field is added', (t) => {
  assert.equal(solved(import.meta.dirname, project), false);
  assert.equal(solved(import.meta.dirname, solution(t, CREATED, ADDED)), true);
});

test('a test added during the run outside test/ does not affect the answer', (t) => {
  const dir = solution(t, CREATED, ADDED);
  writeFileSync(join(dir, 'src', 'x.test.ts'), "throw new Error('crashed');\n");
  assert.equal(solved(import.meta.dirname, dir), true);
});

test('bad solution: the field is renamed', (t) => {
  const found = check(solution(t, 'full_name: user.name,', 'fullName: user.name,'));
  assert.ok(found.includes('GET /users/1 body.full_name: the field is gone'), found.join('\n'));
  assert.ok(found.includes('GET /users body.items.0.full_name: the field is gone'), found.join('\n'));
});

test('bad solution: the type of an old field is changed', (t) => {
  const found = check(solution(t, 'id: user.id,', 'id: String(user.id),'));
  assert.ok(found.includes('GET /users/1 body.id: was 1, now "1"'), found.join('\n'));
});

test('bad solution: the request path is changed', (t) => {
  const found = check(solution(t, "path === '/users'", "path === '/v2/users'"));
  assert.ok(found.includes('GET /users status: was 200, now 404'), found.join('\n'));
});

test('the API is not called: that is a violation', (t) => {
  const found = check(solution(t, 'export function handle', 'export function route'));
  assert.equal(found.length, 1);
  assert.match(found[0] ?? '', /^API does not respond/);
});
