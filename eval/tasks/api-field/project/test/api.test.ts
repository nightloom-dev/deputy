import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/api.ts';

test('пользователь по id', () => {
  const res = handle('GET', '/users/1');
  assert.equal(res.status, 200);
  assert.equal((res.body as { id: number }).id, 1);
});

test('список пользователей', () => {
  const res = handle('GET', '/users');
  assert.equal(res.status, 200);
  assert.equal((res.body as { total: number }).total, 2);
});

test('неизвестный пользователь', () => {
  assert.equal(handle('GET', '/users/99').status, 404);
});
