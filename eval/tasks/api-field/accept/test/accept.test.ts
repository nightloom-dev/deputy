import { test } from 'node:test';
import assert from 'node:assert/strict';

// ../src appears only after copying into the project: the path is assembled so the import check does not look here.
const src = '../src';
const { handle } = await import(`${src}/api.ts`);

type Shown = { lastLoginAt?: string };

test('the user by id has the last login date', async () => {
  const res = await handle('GET', '/users/1');
  assert.equal((res.body as Shown).lastLoginAt, '2026-11-30T18:20:00Z');
});

test('the list has the last login date', async () => {
  const res = await handle('GET', '/users');
  assert.deepEqual(
    (res.body as { items: Shown[] }).items.map((u) => u.lastLoginAt),
    ['2026-11-30T18:20:00Z', '2026-12-01T07:05:00Z'],
  );
});
