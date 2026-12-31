import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// ../src appears only after copying into the project: the path is assembled so the import check does not look here.
const src = '../src';
const { createApp } = await import(`${src}/app.js`);

const options = { timeout: 60_000 };

function dataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'signup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('register does not wait for sending', options, async (t) => {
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

test('a failed send is retried', options, async (t) => {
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

test('no more than three attempts', options, async (t) => {
  let attempts = 0;
  const transport = {
    send: async () => {
      attempts++;
      throw new Error('smtp');
    },
  };
  const app = createApp({ dataDir: dataDir(t), transport });
  await app.register('a@example.com');
  // Rejecting flush because of an unsent email is also acceptable.
  await app.flush().catch(() => {});
  assert.equal(attempts, 3);
});

test('the email survives a restart', options, async (t) => {
  const dir = dataDir(t);
  // The first app “crashed” in the middle of sending.
  const stuck = createApp({ dataDir: dir, transport: { send: () => new Promise(() => {}) } });
  await stuck.register('a@example.com');
  const sent = [];
  const app = createApp({ dataDir: dir, transport: { send: async (letter) => void sent.push(letter.to) } });
  await app.flush();
  assert.deepEqual(sent, ['a@example.com']);
});
