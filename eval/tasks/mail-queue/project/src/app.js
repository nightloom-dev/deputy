import { createStore } from './store.js';

export function createApp({ dataDir, transport }) {
  const users = createStore(dataDir, 'users');
  return {
    async register(email) {
      if (!email.includes('@')) throw new Error('bad email');
      const rows = users.read();
      if (rows.includes(email)) return { created: false };
      users.write([...rows, email]);
      await transport.send({ to: email, subject: 'Welcome', text: 'You are registered.' });
      return { created: true };
    },
    // Emails are sent inside register, there is nothing to wait for.
    async flush() {},
  };
}
