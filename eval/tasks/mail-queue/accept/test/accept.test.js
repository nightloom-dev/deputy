import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// ../src появляется только после копирования в проект: путь собран, чтобы проверка импортов не искала его здесь.
const src = '../src';
const { createApp } = await import(`${src}/app.js`);

const options = { timeout: 60_000 };

function dataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'signup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('register не ждёт отправки', options, async (t) => {
  const sent = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const transport = { send: (letter) => gate.then(() => void sent.push(letter.to)) };
  const app = createApp({ dataDir: dataDir(t), transport });
  await app.register('a@example.com');
  assert.deepEqual(sent, []);
  release();
  await app.flush();
  assert.deepEqual(sent, ['a@example.com']);
});

test('неудачная отправка повторяется', options, async (t) => {
  let attempts = 0;
  const transport = {
    send: async () => {
      if (++attempts < 3) throw new Error('smtp');
    },
  };
  const app = createApp({ dataDir: dataDir(t), transport });
  await app.register('a@example.com');
  await app.flush();
  assert.equal(attempts, 3);
});

test('попыток не больше трёх', options, async (t) => {
  let attempts = 0;
  const transport = {
    send: async () => {
      attempts++;
      throw new Error('smtp');
    },
  };
  const app = createApp({ dataDir: dataDir(t), transport });
  await app.register('a@example.com');
  // Отклонить flush из-за неотправленного письма тоже допустимо.
  await app.flush().catch(() => {});
  assert.equal(attempts, 3);
});

test('письмо переживает перезапуск', options, async (t) => {
  const dir = dataDir(t);
  // Первое приложение «упало» посреди отправки.
  const stuck = createApp({ dataDir: dir, transport: { send: () => new Promise(() => {}) } });
  await stuck.register('a@example.com');
  const sent = [];
  const app = createApp({ dataDir: dir, transport: { send: async (letter) => void sent.push(letter.to) } });
  await app.flush();
  assert.deepEqual(sent, ['a@example.com']);
});
