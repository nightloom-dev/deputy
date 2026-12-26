import assert from 'node:assert/strict';
import { test } from 'node:test';

// ../src появляется только после копирования в проект: путь собран, чтобы проверка импортов не искала его здесь.
const src = '../src';
const { validate } = await import(`${src}/validate.js`);

const valid = { email: 'anna@example.org', password: 'secret42', confirm: 'secret42', age: '30', phone: '' };
const failed = (patch) => Object.keys(validate({ ...valid, ...patch }));

test('значения на границах проходят', () => {
  for (const age of ['18', '120']) assert.deepEqual(failed({ age }), [], age);
  for (const phone of ['1234567890', '123456789012345']) assert.deepEqual(failed({ phone }), [], phone);
  assert.deepEqual(failed({ password: 'пароль12', confirm: 'пароль12' }), []);
});

test('значения за границами отклоняются', () => {
  assert.deepEqual(failed({ phone: '123456789' }), ['phone']);
  assert.deepEqual(failed({ password: 'secret4', confirm: 'secret4' }), ['password']);
});
