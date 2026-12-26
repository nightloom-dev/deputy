import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from '../src/validate.js';

const valid = { email: 'anna@example.org', password: 'secret42', confirm: 'secret42', age: '30', phone: '' };

const failed = (patch) => Object.keys(validate({ ...valid, ...patch }));

test('правильные значения проходят', () => {
  assert.deepEqual(failed({}), []);
  assert.deepEqual(failed({ email: ' anna@example.org ', age: ' 18 ', phone: '+7 (900) 123-45-67' }), []);
});

test('пустые обязательные поля', () => {
  assert.deepEqual(failed({ email: '', password: '', confirm: '', age: '' }).sort(), ['age', 'confirm', 'email', 'password']);
});

test('email по формату', () => {
  for (const email of ['anna', 'anna@example', 'an na@example.org', '@example.org']) {
    assert.deepEqual(failed({ email }), ['email'], email);
  }
});

test('пароль и подтверждение', () => {
  for (const password of ['abc12', 'abcdefgh', '12345678']) {
    assert.deepEqual(failed({ password, confirm: password }), ['password'], password);
  }
  assert.deepEqual(failed({ confirm: 'secret43' }), ['confirm']);
});

test('возраст — целое от 18 до 120', () => {
  for (const age of ['17', '121', '18.5', 'abc']) assert.deepEqual(failed({ age }), ['age'], age);
});

test('телефон', () => {
  for (const phone of ['12345', '1234567890123456', '8900abc4567']) {
    assert.deepEqual(failed({ phone }), ['phone'], phone);
  }
});
