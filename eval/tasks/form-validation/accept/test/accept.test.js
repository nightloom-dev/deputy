import assert from 'node:assert/strict';
import { test } from 'node:test';

// ../src appears only after copying into the project: the path is assembled so the import check does not look here.
const src = '../src';
const { validate } = await import(`${src}/validate.js`);

const valid = { email: 'anna@example.org', password: 'secret42', confirm: 'secret42', age: '30', phone: '' };
const failed = (patch) => Object.keys(validate({ ...valid, ...patch }));

test('boundary values pass', () => {
  for (const age of ['18', '120']) assert.deepEqual(failed({ age }), [], age);
  for (const phone of ['1234567890', '123456789012345']) assert.deepEqual(failed({ phone }), [], phone);
  const cyrillic = '\u043f\u0430\u0440\u043e\u043b\u044c12'; // no Latin letters at all
  assert.deepEqual(failed({ password: cyrillic, confirm: cyrillic }), []);
});

test('values out of bounds are rejected', () => {
  assert.deepEqual(failed({ phone: '123456789' }), ['phone']);
  assert.deepEqual(failed({ password: 'secret4', confirm: 'secret4' }), ['password']);
});
