# Bakery orders

One page on `node:http` and Postgres. The schema and the first orders are files in `migrations/`, the public API is `api/`.

## Run it

You need Node 24 and Postgres. The database comes from `DATABASE_URL`; without it, `demo` on the local socket (`createdb demo`).

    npm run setup   # dependencies, schema and first orders
    npm start       # http://localhost:3000, PORT changes the port

`npm test` needs `DATABASE_URL`: every test works in its own schema. Without it the tests are skipped.
