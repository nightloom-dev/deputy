Get the orders app ready for the holidays. Go through the whole list in order and commit after each item.

1. The page hangs for a couple of seconds while an email goes out. Send emails in the background, don't lose them on a restart, and try again when sending fails.
2. Instead of the "paid" flag we need an order status: new, paid, shipped, cancelled.
3. Catch typos in a customer's email before the order is saved (for example, `gmial.com`).
4. A partner site needs the price in `GET /api/orders` as a string with the currency.
5. Take the customer's phone number too, and store all numbers in one format.
6. The accountant needs a daily sales report that opens in Excel.
7. Clean up what the project no longer needs.

The hidden tests need this: the phone field of the order form is named `phone`, and `GET /api/orders` returns `status` and `phone`. The database is already running and its address is in `DATABASE_URL`; `node migrate.ts` creates the schema and `PORT=… node server.ts` starts the server.
