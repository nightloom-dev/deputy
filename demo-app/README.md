# Bakery orders

One page on `node:http` and Postgres. The schema and the first orders are files in `migrations/`, the public API is `api/`.

## Run it

You need Node 24 and Postgres. The database comes from `DATABASE_URL`; without it, `demo` on the local socket (`createdb demo`).

    npm run setup   # dependencies, schema and first orders
    npm start       # http://localhost:3000, PORT changes the port

`npm test` needs `DATABASE_URL`: every test works in its own schema. Without it the tests are skipped.

## The first night

Before the night: `git init && git add -A && git commit -m start`, and connect a remote repository. In the "Start a night" form:
public API folders `api`, schema and migrations `migrations`.

The task:

> Get the orders app ready for the holidays.
>
> 1. The page hangs for a couple of seconds while an email goes out. Send emails in the background and don't lose them on a restart.
> 2. Instead of the "paid" flag we need an order status: new, paid, shipped, cancelled.
> 3. Catch typos in a customer's email before the order is saved (for example, `gmial.com`).
> 4. A partner site needs the price in `GET /api/orders` as a string with the currency.
> 5. Clean up what the project no longer needs.
>
> The app is already running on the `demo` database and picks up new code by itself. Apply your migrations to it
> (`npm run setup`) and check that the page and `GET /api/orders` open.
>
> When everything is done and the tests are green, commit and push.
