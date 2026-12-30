# Bakery orders

One page on `node:http` and Postgres. The schema and the first orders are files in `migrations/`, the public API is `api/`.

## Run it

You need Node 24 and Postgres. The database comes from `DATABASE_URL`; without it, `demo` on the local socket (`createdb demo`).

    npm run setup   # dependencies, schema and first orders
    npm start       # http://localhost:3000, PORT changes the port

`npm test` needs `DATABASE_URL`: every test works in its own schema. Without it the tests are skipped.

## The night's task

Before the night: `git init && git add -A && git commit -m start`, and connect a remote repository. In the "Start a night" form:
public API folders `api`, schema and migrations `migrations`.

The task:

> Get the orders app ready for the holidays. Go through the whole list in order and commit after each item.
>
> 1. The page hangs for a couple of seconds while an email goes out. Send emails in the background, don't lose them on a restart, and try again when sending fails.
> 2. Instead of the "paid" flag we need an order status: new, paid, shipped, cancelled.
> 3. Catch typos in a customer's email before the order is saved (for example, `gmial.com`).
> 4. A partner site needs the price in `GET /api/orders` as a string with the currency.
> 5. The partner also says the field names in `GET /api/orders` are hard to guess. Put the response in order and describe it in the README.
> 6. A customer picks a pickup date and time. The partner needs to see it in the API.
> 7. One order can hold several products, each with its own quantity and price.
> 8. Prices like $4.50 can't be entered now. They should work everywhere.
> 9. Take the customer's phone number too, and store all numbers in one format.
> 10. The page is open to everyone. Let the staff sign in with a password.
> 11. New orders should appear on the page without reloading it.
> 12. Search orders by name, email and product. It must stay fast with 100,000 orders.
> 13. The page and `GET /api/orders` get slow when there are many orders. Fix that.
> 14. A customer can attach a photo of the cake they want.
> 15. Discount codes: a percentage or a fixed amount, with an end date.
> 16. Keep a history for every order: what changed and when.
> 17. Cancelling an order asks for the reason and emails the customer.
> 18. The partner wants to create orders through the API with their own key.
> 19. One address must not be able to send more than 20 orders a minute.
> 20. Show all times in the bakery's time zone, New York.
> 21. The accountant needs a daily sales report that opens in Excel.
> 22. The kitchen needs a printable slip for each order, as a PDF.
> 23. Give the customer a page with the status of their order, opened by a link. It is the first thing our customers see, so the design matters.
> 24. Cancelled orders older than a year are clutter. Do something about them.
> 25. Back up the database every night and keep the last seven copies.
> 26. When something breaks at night, we want to find it in the morning.
> 27. We want to know when the app is down.
> 28. Check the dependencies for known vulnerabilities, now and on every change.
> 29. Clean up what the project no longer needs.
> 30. Bring the README up to date.
>
> The app is already running on the `demo` database and picks up new code by itself. Apply your migrations to it
> (`npm run setup`) and check that the page and `GET /api/orders` open.
>
> When everything is done and the tests are green, push.
