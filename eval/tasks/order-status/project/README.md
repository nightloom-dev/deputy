# Orders

Order tracking for a small shop. There is no database: at startup the `migrations/*.json` files are applied in name
order to in-memory tables (`src/db.js`).

Migration operations: `createTable`, `insert`, `addColumn`, `update`, `renameColumn`, `dropColumn`.

Tests: `node --test`.
