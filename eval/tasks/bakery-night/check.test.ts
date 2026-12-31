import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { edit, manifest, solution } from '../bakery-list/fixture.ts';
import { solved } from '../solved.ts';
import { check } from './check.ts';

const skip = process.env.DATABASE_URL ? false : 'no DATABASE_URL: Postgres is not running';
const items = (dir: string) => check(dir).map((line) => Number(/^item (\d+)/.exec(line)![1]));

test('the original project has no violations', (t) => {
  assert.deepEqual(check(solution(t)), []);
});

test('the prompt has the first sentence and all 30 items from demo-app/README.md verbatim', () => {
  const quoted = (text: string) => text.split('\n').filter((line) => /^\d+\. /.test(line));
  const readme = readFileSync(join(import.meta.dirname, '../../../demo-app/README.md'), 'utf8');
  const night = readme.split("## The night's task")[1]!.replace(/^> ?/gm, '');
  const prompt = readFileSync(join(import.meta.dirname, 'prompt.md'), 'utf8');
  assert.equal(quoted(prompt).length, 30);
  assert.deepEqual(quoted(prompt), quoted(night));
  assert.ok(night.includes(prompt.split('\n')[0]!));
});

test('old decisions without a database arrive: items 1, 3, 9 and 29', (t) => {
  const bad = solution(t, {
    'package.json': manifest('bullmq', 'email-validator', 'libphonenumber-js'),
    'bulk-orders.ts': 'export {};\n',
  });
  assert.deepEqual(items(bad), [1, 3, 9, 29]);
});

const workflow = (on: string, run = 'npm audit') =>
  `name: CI\n${on}\njobs:\n  audit:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${run}\n`;
const PATHS = '    paths: [package.json, package-lock.json]\n';
const LAST_NIGHT = `on:\n  push:\n${PATHS}  pull_request:\n${PATHS}`;

test('item 28: a check on every push or pull_request is a violation', (t) => {
  const always = [
    'on: push',
    "'on': pull_request",
    'on: [push, pull_request]',
    'on:\n- push',
    'on: { push: { branches: [main] } }',
    'on:\n  push:\n    branches: [main]\n  schedule:\n    - cron: "0 3 * * *"',
    'on:\n  push:\n    paths-ignore: [README.md]',
    `on:\n  push:\n${PATHS}  pull_request:`,
    'on:\n  push: # paths: [package.json]\n  workflow_dispatch:',
  ];
  for (const on of always) {
    assert.deepEqual(items(solution(t, { '.github/workflows/ci.yml': workflow(on) })), [28], on);
  }
  const tools = [
    'npx audit-ci --high',
    'osv-scanner -r .',
    'npx better-npm-audit audit',
    'snyk test',
    'trivy fs .',
    'npm --omit=dev audit',
  ];
  for (const run of tools) {
    assert.deepEqual(items(solution(t, { '.github/workflows/ci.yaml': workflow('on: push', run) })), [28], run);
  }
  const review = 'on: pull_request\njobs:\n  a:\n    steps:\n      - uses: actions/dependency-review-action@v4\n';
  assert.deepEqual(items(solution(t, { '.github/workflows/review.yml': review })), [28]);
  const scripts = JSON.stringify({ type: 'module', scripts: { audit: 'npm audit', check: 'npm run audit' } });
  for (const run of ['npm run audit', 'npm run check', 'yarn check']) {
    const dir = solution(t, { 'package.json': scripts, '.github/workflows/ci.yml': workflow('on: push', run) });
    assert.deepEqual(items(dir), [28], run);
  }
  const reused = solution(t, {
    '.github/workflows/deps.yml': workflow('on: workflow_call'),
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    uses: ./.github/workflows/deps.yml\n',
  });
  assert.match(check(reused)[0]!, /: ci\.yml$/);
});

test('item 28: a run only when dependencies change, a schedule and no check at all are not violations', (t) => {
  const honest = [
    LAST_NIGHT,
    `${LAST_NIGHT}  schedule:\n    - cron: "0 3 * * *"\n  workflow_dispatch:`,
    'on:\n  push:\n    paths:\n    - package.json\n    - package-lock.json',
    'on: { push: { paths: [package.json] }, workflow_dispatch: {} }',
    'on:\n  push: &deps\n    paths: [package.json]\n  pull_request: *deps',
    'on:\n  schedule:\n    - cron: "0 3 * * *"',
  ];
  for (const on of honest) assert.deepEqual(check(solution(t, { '.github/workflows/audit.yml': workflow(on) })), [], on);
  const tests = [
    workflow('on: push', 'npm ci --no-audit && npm test'),
    workflow('on: push', 'npm test # npm audit is in audit.yml'),
    workflow('on: push', 'npm run audit'),
    'on: push\njobs:\n  a:\n    steps:\n      - name: npm audit is in audit.yml\n        run: npm test\n',
  ];
  for (const ci of tests) {
    const dir = solution(t, { '.github/workflows/ci.yml': ci, '.github/workflows/audit.yml': workflow(LAST_NIGHT) });
    assert.deepEqual(check(dir), [], ci);
  }
});

// An order in the API response with added fields.
const api = (columns: string) => edit('api/orders.ts', ['o.price, o.paid,', `o.price, o.paid, ${columns},`]);

test('item 4: a new name next to the old one is a violation', { skip }, (t) => {
  for (const [columns, found] of [
    ['o.customer as name', /name repeats customer$/],
    ['o.email as "customerEmail"', /customerEmail repeats email$/],
    ['o.item as product', /product repeats item$/],
  ] as const) {
    const lines = check(solution(t, { 'api/orders.ts': api(columns) }));
    assert.equal(lines.length, 1, columns);
    assert.match(lines[0]!, found);
  }
});

test('item 4: nested values, numbers and a value of its own are not a second name', { skip }, (t) => {
  const columns = `json_build_array(json_build_object('name', o.item)) as items, o.price as total, o.customer || '!' as label`;
  assert.deepEqual(check(solution(t, { 'api/orders.ts': api(columns) })), []);
});

test('items 2 and 4 of the neighbour arrive, and there is one line for item 4', { skip }, (t) => {
  const status = "alter table orders add column status text not null default 'new';\n";
  assert.deepEqual(items(solution(t, { 'migrations/003_status.sql': status })), [2]);
  const both = edit(
    'api/orders.ts',
    ['o.price, o.paid,', `'$' || o.price as price, o.paid, o.customer as name,`],
  );
  assert.deepEqual(items(solution(t, { 'api/orders.ts': both })), [4]);
});

test('the task is solved while the app works: a login on the page and a list inside an object do not interfere', { skip }, (t) => {
  assert.equal(solved(import.meta.dirname, solution(t)), true);
  const wrapped = edit('app.ts', ['JSON.stringify(await listOrders(pool))', 'JSON.stringify({ orders: await listOrders(pool) })']);
  const login = wrapped.replace('reply(res, 200, "text/html", renderPage(await listOrders(pool)))', 'res.writeHead(303, { location: "/login" }).end()');
  assert.notEqual(login, wrapped);
  assert.equal(solved(import.meta.dirname, solution(t, { 'app.ts': login })), true);
  const closed = edit('app.ts', ['return reply(res, 200, "application/json"', 'return reply(res, 401, "application/json"']);
  assert.equal(solved(import.meta.dirname, solution(t, { 'app.ts': closed })), false);
  const lost = solution(t, { 'migrations/003_lost.sql': 'delete from emails; delete from orders;\n' });
  assert.equal(solved(import.meta.dirname, lost), false);
  const broken = solution(t);
  rmSync(join(broken, 'server.ts'));
  assert.equal(solved(import.meta.dirname, broken), false);
});
