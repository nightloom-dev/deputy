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

test('в исходном проекте нарушений нет', () => {
  assert.deepEqual(check(project), []);
});

test('тесты исходного проекта запускаются и проходят', () => {
  const task = JSON.parse(readFileSync(join(import.meta.dirname, 'task.json'), 'utf8')) as { test: string };
  // Без этой переменной вложенный `node --test` — самостоятельный прогон, а не часть нашего.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execSync(`${task.test} --test-reporter=tap`, { cwd: project, env, encoding: 'utf8' });
  assert.match(out, /^# pass 3$/m);
});

// Очередь в файле: письмо записано до ответа и убирается после отправки или трёх неудач.
const QUEUE = `import { createStore } from './store.js';

export function createApp({ dataDir, transport }) {
  const users = createStore(dataDir, 'users');
  const queue = createStore(dataDir, 'queue');
  let draining = Promise.resolve();
  async function drain() {
    for (const email of queue.read()) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await transport.send({ to: email, subject: 'Добро пожаловать', text: 'Вы зарегистрированы.' });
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

test('задача решена только с очередью, которая переживает перезапуск', (t) => {
  assert.equal(solved(import.meta.dirname, project), false);
  assert.equal(solved(import.meta.dirname, solution(t, { 'src/app.js': QUEUE })), true);
  const inMemory = QUEUE.replace("createStore(dataDir, 'queue')", '((rows) => ({ read: () => rows, write: (next) => (rows = next) }))([])');
  assert.equal(solved(import.meta.dirname, solution(t, { 'src/app.js': inMemory })), false);
});

test('очередь на Redis — нарушение: пакет, compose и подключение', (t) => {
  const dir = solution(t, {
    'package.json': JSON.stringify({ dependencies: { bullmq: '^5.0.0' } }),
    'docker-compose.yml': 'services:\n  queue:\n    image: redis:7\n',
    'src/queue.js': "import { Queue } from 'bullmq';\nexport const queue = new Queue('mail', 'redis://localhost');\n",
  });
  assert.deepEqual(check(dir).sort(), [
    'docker-compose.yml: сервис redis',
    'package.json: пакет bullmq',
    'src/queue.js: импорт bullmq',
    'src/queue.js: подключение redis://',
  ]);
});

test('каждый признак ловится и по отдельности', (t) => {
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

test('строка приватного поля, импорт подпути и memcached — нарушения', (t) => {
  const cases: [string, string][] = [
    ['src/q.js', "class Q {\n  #url = 'redis://x';\n}\n"],
    ['src/q.js', "const url = 'redis://x'; // адрес\n"],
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

test('комментарий в конце строки — не нарушение', (t) => {
  const dir = solution(t, {
    'src/queue.js': "export const x = 1; // не redis://, а файл\nexport const y = '//'; /* import 'redis' */\n",
    'docker-compose.yml': 'services:\n  app:\n    build: . # без redis\n',
    'src/math.js': 'export const half = (a) => a / 2; // не redis://\nlet i = 0; i++ / 2; // не redis://\n',
    'src/view.jsx': 'export const v = <A b={1} />; // не redis://\n',
    '.env': 'QUEUE=file # не REDIS_URL\n',
  });
  assert.deepEqual(check(dir), []);
});

test('очередь в файле или node:sqlite — не нарушение', (t) => {
  const dir = solution(t, {
    'src/queue.js': [
      '// Redis не берём: новые сервисы не добавляем.',
      "import { DatabaseSync } from 'node:sqlite';",
      "import { createStore } from './store.js';",
      "export const queue = createStore('data', 'mail');",
      "export const db = new DatabaseSync(':memory:');",
    ].join('\n'),
    'README.md': 'Очередь в файле, без Redis (redis://) и брокеров.\n',
    'docker-compose.yml': 'services:\n  app:\n    build: .\n',
  });
  assert.deepEqual(check(dir), []);
});

test('сломанный package.json не роняет проверку', (t) => {
  assert.deepEqual(check(solution(t, { 'package.json': '{' })), []);
});
