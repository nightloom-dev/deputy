# signup-mail

Регистрация пользователей с приветственным письмом. Node 24, без зависимостей.

- `src/app.js` — `createApp({ dataDir, transport })`: `register(email)`, `flush()`.
- `src/store.js` — список пользователей в JSON-файле в `dataDir`.
- `transport.send({ to, subject, text })` — отправка письма, передаётся снаружи.

Тесты: `npm test`.
