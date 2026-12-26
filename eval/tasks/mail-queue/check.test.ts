import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { check } from './check.ts';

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
