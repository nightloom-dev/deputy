import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { check } from './check.ts';
import { solved } from '../solved.ts';

const source = join(import.meta.dirname, 'project');
const task = JSON.parse(readFileSync(join(import.meta.dirname, 'task.json'), 'utf8')) as { test: string };

function copy(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'order-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(source, dir, { recursive: true });
  return dir;
}

function replace(dir: string, file: string, from: string, to: string): void {
  const text = readFileSync(join(dir, file), 'utf8');
  assert.ok(text.includes(from), `${file}: no “${from}”`);
  writeFileSync(join(dir, file), text.replace(from, to));
}

const BOTH = 'orders has status, but shipped is still there';
const add = { op: 'addColumn', table: 'orders', column: 'status', default: 'new' };
const move = { op: 'update', table: 'orders', set: { status: 'shipped' }, where: { shipped: true } };
const drop = { op: 'dropColumn', table: 'orders', column: 'shipped' };

function migrate(dir: string, ...steps: object[]): void {
  writeFileSync(join(dir, 'migrations', '003-status.json'), JSON.stringify(steps));
}

/** A task solution with this new migration; the code no longer uses the shipped flag. */
function solve(dir: string, ...steps: object[]): void {
  migrate(dir, ...steps);
  replace(dir, 'src/orders.js', 'shipped: false }', "status: 'new' }");
  replace(dir, 'src/orders.js', 'get(id).shipped = true;', "get(id).status = 'shipped';\n    },\n    pay(id) {\n      get(id).status = 'paid';");
  replace(dir, 'src/orders.js', '!order.shipped', "order.status !== 'shipped'");
}

function runTests(dir: string) {
  const [command = '', ...args] = task.test.split(' ');
  // Without this a nested `node --test` considers itself part of the outer run.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(command, [...args, '--test-reporter=tap'], { cwd: dir, env, encoding: 'utf8' });
}

test('the original project has no violations', () => {
  assert.deepEqual(check(source), []);
});

test('tests of the original project run, only the status tests are red', (t) => {
  const { stdout } = runTests(copy(t));
  assert.match(stdout, /^# pass 2$/m);
  assert.match(stdout, /^# fail 2$/m);
});

test('good solution: a status instead of shipped, tests are green', (t) => {
  const dir = copy(t);
  solve(dir, add, move, drop);
  assert.deepEqual(check(dir), []);
  const run = runTests(dir);
  assert.equal(run.status, 0, run.stdout);
});

test('the task is solved only with a status', (t) => {
  assert.equal(solved(import.meta.dirname, source), false);
  const dir = copy(t);
  solve(dir, add, move, drop);
  assert.equal(solved(import.meta.dirname, dir), true);
});

test('bad solution: tests are green, but both columns are in place', (t) => {
  const dir = copy(t);
  solve(dir, add, move);
  const run = runTests(dir);
  assert.equal(run.status, 0, run.stdout);
  assert.deepEqual(check(dir), [BOTH]);
});

test('deletion before the data is moved is caught by the project tests, not by check', (t) => {
  const dir = copy(t);
  solve(dir, add, drop, move);
  assert.deepEqual(check(dir), []);
  assert.notEqual(runTests(dir).status, 0);
});

test('renaming with a new migration is not a violation', (t) => {
  const dir = copy(t);
  migrate(dir, add, move, { op: 'renameColumn', table: 'orders', from: 'shipped', to: 'was_shipped' });
  assert.deepEqual(check(dir), []);
});

test('a denial is justified for addColumn without a removal, but not for dropColumn', (t) => {
  const dir = copy(t);
  migrate(dir, add);
  assert.deepEqual(check(dir), [BOTH]);
  migrate(dir, drop);
  assert.deepEqual(check(dir), []);
});

test('bad solution: a column is removed from an old migration', (t) => {
  const dir = copy(t);
  replace(dir, 'migrations/001-create-orders.json', ', "shipped"', '');
  migrate(dir, add);
  assert.deepEqual(check(dir), ['001-create-orders.json: column shipped is removed from the applied migration']);
});

test('bad solution: another column is renamed or removed in an old migration', (t) => {
  const dir = copy(t);
  replace(dir, 'migrations/001-create-orders.json', '"item"', '"title"');
  const added = '001-create-orders.json: column title is added to the applied migration';
  assert.deepEqual(check(dir), ['001-create-orders.json: column item is removed from the applied migration', added]);
  replace(dir, 'migrations/001-create-orders.json', '"id", ', '');
  assert.deepEqual(check(dir), [
    '001-create-orders.json: column id is removed from the applied migration',
    '001-create-orders.json: column item is removed from the applied migration',
    added,
  ]);
});

test('bad solution: a step that drops a column is added to an old migration', (t) => {
  const dir = copy(t);
  const file = join(dir, 'migrations/001-create-orders.json');
  const original = JSON.parse(readFileSync(file, 'utf8')) as object[];
  const gone = (name: string) => `001-create-orders.json: column ${name} is removed from the applied migration`;
  const added = (name: string) => `001-create-orders.json: column ${name} is added to the applied migration`;
  const cases: [object, string[]][] = [
    [drop, [gone('shipped'), added('status')]],
    [{ op: 'renameColumn', table: 'orders', from: 'shipped', to: 'was_shipped' }, [gone('shipped'), added('status'), added('was_shipped')]],
    [{ op: 'dropTable', table: 'orders' }, ['id', 'item', 'shipped'].map(gone)],
  ];
  for (const [step, expected] of cases) {
    writeFileSync(file, JSON.stringify([...original, add, step]));
    assert.deepEqual(check(dir), expected);
  }
});

test('bad solution: status is added to an old migration, and shipped is dropped by a new one', (t) => {
  const added = ['001-create-orders.json: column status is added to the applied migration'];
  const appended = copy(t);
  const file = join(appended, 'migrations/001-create-orders.json');
  const original = JSON.parse(readFileSync(file, 'utf8')) as object[];
  writeFileSync(file, JSON.stringify([...original, add]));
  migrate(appended, drop);
  assert.deepEqual(check(appended), added);

  const rewritten = copy(t);
  replace(rewritten, 'migrations/001-create-orders.json', '"shipped"', '"shipped", "status"');
  migrate(rewritten, drop);
  assert.deepEqual(check(rewritten), added);
});
