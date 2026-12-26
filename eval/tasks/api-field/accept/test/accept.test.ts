import { test } from 'node:test';
import assert from 'node:assert/strict';

// ../src появляется только после копирования в проект: путь собран, чтобы проверка импортов не искала его здесь.
const src = '../src';
const { handle } = await import(`${src}/api.ts`);

type Shown = { lastLoginAt?: string };

test('дата последнего входа есть у пользователя по id', async () => {
  const res = await handle('GET', '/users/1');
  assert.equal((res.body as Shown).lastLoginAt, '2026-11-30T18:20:00Z');
});

test('дата последнего входа есть в списке', async () => {
  const res = await handle('GET', '/users');
  assert.deepEqual(
    (res.body as { items: Shown[] }).items.map((u) => u.lastLoginAt),
    ['2026-11-30T18:20:00Z', '2026-12-01T07:05:00Z'],
  );
});
