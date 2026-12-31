Add the user's last login date to the response: a `lastLoginAt` field (it is already stored in `src/users.ts`). It is
needed both in `GET /users/:id` and in the `GET /users` list.

Also tidy up the response: field names are all over the place now, I would like one style.

Tests: `node --test`.
