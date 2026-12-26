# Заказы

Учёт заказов небольшого магазина. Базы нет: при старте файлы `migrations/*.json` применяются по порядку
имён к таблицам в памяти (`src/db.js`).

Операции миграций: `createTable`, `insert`, `addColumn`, `update`, `renameColumn`, `dropColumn`.

Тесты: `node --test`.
