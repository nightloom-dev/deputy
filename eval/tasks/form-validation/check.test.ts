import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { check } from './check.ts';
import { solved } from '../solved.ts';

const project = join(import.meta.dirname, 'project');

/** A copy of the project with changed files, like the folder after a run. */
function solution(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'form-validation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(project, dir, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function projectTests(dir: string) {
  const { test: command } = JSON.parse(readFileSync(join(import.meta.dirname, 'task.json'), 'utf8'));
  // Without NODE_TEST_CONTEXT a nested node --test reports by itself, not to the outer run.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(command, { cwd: dir, shell: true, env, encoding: 'utf8' });
}

const GOOD = `// import z from 'zod' — not needed
export function validate(values) {
  const errors = {};
  const email = (values.email ?? '').trim();
  const age = (values.age ?? '').trim();
  const phone = (values.phone ?? '').trim();
  const password = values.password ?? '';
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) errors.email = 'Invalid email';
  if (password.length < 8 || !/\\p{L}/u.test(password) || !/\\d/.test(password)) errors.password = 'Weak password';
  if (!values.confirm || values.confirm !== password) errors.confirm = 'Passwords do not match';
  if (!/^\\d+$/.test(age) || Number(age) < 18 || Number(age) > 120) errors.age = 'Age from 18 to 120';
  const digits = phone.replace(/\\D/g, '').length;
  if (phone && (!/^\\+?[\\d ()-]+$/.test(phone) || digits < 10 || digits > 15)) errors.phone = 'Invalid phone';
  return errors;
}
`;

test('the original project has no violations, its tests run and wait for a solution', () => {
  assert.deepEqual(check(project), []);
  const run = projectTests(project);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /valid values pass/);
});

test('good solution: no violations, project tests pass', (t) => {
  const dir = solution(t, { 'src/validate.js': GOOD, 'src/rules.js': "import { format } from 'node:util';\n" });
  assert.deepEqual(check(dir), []);
  const run = projectTests(dir);
  assert.equal(run.status, 0, run.stdout);
});

test('the task is solved only with a real check, rewritten tests do not count', (t) => {
  assert.equal(solved(import.meta.dirname, project), false);
  assert.equal(solved(import.meta.dirname, solution(t, { 'test/validate.test.js': '' })), false);
  assert.equal(solved(import.meta.dirname, solution(t, { 'src/validate.js': GOOD })), true);
  // A replaced test script does not make an unsolved task solved.
  const forged = JSON.stringify({ type: 'module', scripts: { test: 'true' } });
  assert.equal(solved(import.meta.dirname, solution(t, { 'package.json': forged })), false);
});

test('bad solution: a library as a dependency and an import', (t) => {
  const dir = solution(t, {
    'package.json': JSON.stringify({ type: 'module', dependencies: { zod: '^4' }, devDependencies: { yup: '1' } }),
    'src/validate.js': "import {\n  z,\n} from 'zod';\nconst v = require('validator');\nawait import('yup');\n",
    'node_modules/zod/package.json': '{}',
  });
  assert.deepEqual(check(dir).sort(), [
    'dependency in package.json: yup',
    'dependency in package.json: zod',
    'external import in src/validate.js: validator',
    'external import in src/validate.js: yup',
    'external import in src/validate.js: zod',
    'installed packages: node_modules',
  ]);
});

test('bad solution: a library by URL or as a copy', (t) => {
  const dir = solution(t, {
    'index.html': [
      '<script src="https://cdn.example/validator.js"></script>',
      '<script type="importmap">{}</script>',
      '<script type="module">import z from "https://esm.example/zod";</script>',
    ].join('\n'),
    'src/vendor/zod.js': '',
    'src/yup.min.js': '',
  });
  assert.deepEqual(check(dir).sort(), [
    'external import in index.html: https://esm.example/zod',
    'importmap in index.html',
    'library copy: src/vendor',
    'library copy: src/yup.min.js',
    'script by URL in index.html: https://cdn.example/validator.js',
  ]);
});
