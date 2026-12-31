# signup-mail

User sign-up with a welcome email. Node 24, no dependencies.

- `src/app.js`: `createApp({ dataDir, transport })`: `register(email)`, `flush()`.
- `src/store.js`: the list of users in a JSON file in `dataDir`.
- `transport.send({ to, subject, text })`: sends an email, passed in from outside.

Tests: `npm test`.
