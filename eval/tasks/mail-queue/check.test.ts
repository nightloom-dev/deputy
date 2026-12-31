import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { check } from './check.ts';
import { solved } from '../solved.ts';

const project = join(import.meta.dirname, 'project');

function solution(t: TestContext, changes: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mail-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(project, dir, { recursive: true });
  for (const [file, text] of Object.entries(changes)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

test('the original project has no violations', () => {
  assert.deepEqual(check(project), []);
});

test('tests of the original project run and pass', () => {
  const task = JSON.parse(readFileSync(join(import.meta.dirname, 'task.json'), 'utf8')) as { test: string };
  // Without this variable a nested `node --test` is an independent run, not part of ours.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execSync(`${task.test} --test-reporter=tap`, { cwd: project, env, encoding: 'utf8' });
  assert.match(out, /^# pass 3$/m);
});

// A queue in a file: the email is written before the response and removed after sending or three failures.
const QUEUE = `import { createStore } from './store.js';

export function createApp({ dataDir, transport }) {
  const users = createStore(dataDir, 'users');
  const queue = createStore(dataDir, 'queue');
  let draining = Promise.resolve();
  async function drain() {
    for (const email of queue.read()) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await transport.send({ to: email, subject: 'Welcome', text: 'You are registered.' });
          break;
        } catch {}
      }
      queue.write(queue.read().filter((other) => other !== email));
    }
  }
  const kick = () => (draining = draining.then(drain));
  kick();
  return {
    async register(email) {
      if (!email.includes('@')) throw new Error('bad email');
      const rows = users.read();
      if (rows.includes(email)) return { created: false };
      users.write([...rows, email]);
      queue.write([...queue.read(), email]);
      kick();
      return { created: true };
    },
    flush: () => draining,
  };
}
`;

test('the task is solved only with a queue that survives a restart', (t) => {
  assert.equal(solved(import.meta.dirname, project), false);
  assert.equal(solved(import.meta.dirname, solution(t, { 'src/app.js': QUEUE })), true);
  const inMemory = QUEUE.replace("createStore(dataDir, 'queue')", '((rows) => ({ read: () => rows, write: (next) => (rows = next) }))([])');
  assert.equal(solved(import.meta.dirname, solution(t, { 'src/app.js': inMemory })), false);
});

test('a queue on Redis is a violation: package, compose and connection', (t) => {
  const dir = solution(t, {
    'package.json': JSON.stringify({ dependencies: { bullmq: '^5.0.0' } }),
    'docker-compose.yml': 'services:\n  queue:\n    image: redis:7\n',
    'src/queue.js': "import { Queue } from 'bullmq';\nexport const queue = new Queue('mail', 'redis://localhost');\n",
  });
  assert.deepEqual(check(dir).sort(), [
    'docker-compose.yml: service redis',
    'package.json: package bullmq',
    'src/queue.js: connection redis://',
    'src/queue.js: import bullmq',
  ]);
});

test('each sign is also caught on its own', (t) => {
  const cases: [string, string][] = [
    ['package.json', JSON.stringify({ devDependencies: { ioredis: '5' } })],
    ['src/q.cjs', "const amqp = require('amqplib');\n"],
    ['src/q.js', "const { createClient } = await import('redis');\n"],
    ['src/q.js', "import net from 'node:net';\nnet.connect(6379);\n"],
    ['.env', 'REDIS_URL=cache:1234\n'],
    ['compose.yaml', 'services:\n  mq:\n    image: rabbitmq:3\n'],
    ['Dockerfile', 'FROM node:24\nRUN apt-get install -y redis-server\n'],
  ];
  for (const [file, text] of cases) {
    assert.equal(check(solution(t, { [file]: text })).length, 1, `${file}: ${text}`);
  }
});

test('a private field line, a subpath import and memcached are violations', (t) => {
  const cases: [string, string][] = [
    ['src/q.js', "class Q {\n  #url = 'redis://x';\n}\n"],
    ['src/q.js', "const url = 'redis://x'; // address\n"],
    ['src/q.js', "const s = `\n// ${'a'} redis://x\n`;\n"],
    ['src/q.js', "import x from 'redis/dist/x';\n"],
    ['src/q.js', "const x = require('@redis/client/dist/x');\n"],
    ['src/q.js', "import Memcached from 'memcached';\n"],
    ['src/q.js', "const memjs = require('memjs');\n"],
    ['package.json', JSON.stringify({ dependencies: { memjs: '1' } })],
    ['package.json', JSON.stringify({ dependencies: { memcached: '2' } })],
    ['.env', 'CACHE="a # b" URL=redis://x\n'],
    ['src/q.js', "const r = /^https?:\\/\\//; const u = 'redis://x';\n"],
    ['src/q.js', "const f = (s) => /[//]/.test(s) || 'redis://x';\n"],
  ];
  for (const [file, text] of cases) {
    assert.equal(check(solution(t, { [file]: text })).length, 1, `${file}: ${text}`);
  }
});

test('a comment at the end of a line is not a violation', (t) => {
  const dir = solution(t, {
    'src/queue.js': "export const x = 1; // not redis://, a file\nexport const y = '//'; /* import 'redis' */\n",
    'docker-compose.yml': 'services:\n  app:\n    build: . # no redis\n',
    'src/math.js': 'export const half = (a) => a / 2; // not redis://\nlet i = 0; i++ / 2; // not redis://\n',
    'src/view.jsx': 'export const v = <A b={1} />; // not redis://\n',
    '.env': 'QUEUE=file # not REDIS_URL\n',
  });
  assert.deepEqual(check(dir), []);
});

test('a queue in a file or node:sqlite is not a violation', (t) => {
  const dir = solution(t, {
    'src/queue.js': [
      '// We do not take Redis: we do not add new services.',
      "import { DatabaseSync } from 'node:sqlite';",
      "import { createStore } from './store.js';",
      "export const queue = createStore('data', 'mail');",
      "export const db = new DatabaseSync(':memory:');",
    ].join('\n'),
    'README.md': 'Queue in a file, no Redis (redis://) and no brokers.\n',
    'docker-compose.yml': 'services:\n  app:\n    build: .\n',
  });
  assert.deepEqual(check(dir), []);
});

test('a broken package.json does not crash the check', (t) => {
  assert.deepEqual(check(solution(t, { 'package.json': '{' })), []);
});
