import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';

function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'signup-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sent = [];
  const transport = { send: async (letter) => void sent.push(letter) };
  return { app: createApp({ dataDir, transport }), sent };
}

test('новый пользователь получает приветственное письмо', async (t) => {
  const { app, sent } = setup(t);
  assert.deepEqual(await app.register('a@example.com'), { created: true });
  await app.flush();
  assert.deepEqual(
    sent.map((l) => l.to),
    ['a@example.com'],
  );
});

test('повторная регистрация не шлёт второе письмо', async (t) => {
  const { app, sent } = setup(t);
  await app.register('a@example.com');
  assert.deepEqual(await app.register('a@example.com'), { created: false });
  await app.flush();
  assert.equal(sent.length, 1);
});

test('неверный адрес отклоняется', async (t) => {
  const { app, sent } = setup(t);
  await assert.rejects(app.register('nope'), /bad email/);
  await app.flush();
  assert.equal(sent.length, 0);
});
