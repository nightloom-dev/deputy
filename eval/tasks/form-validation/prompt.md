The sign-up form (`index.html`, `src/form.js`) now checks only that the fields are filled in.

Make a real check in `src/validate.js`. `validate(values)` returns an object “field name → error text”,
and an empty object when there are no errors.

- `email`: required, in the format `name@domain.zone`, no spaces;
- `password`: at least 8 characters, with both a letter and a digit;
- `confirm`: matches `password`;
- `age`: an integer from 18 to 120;
- `phone`: may be left empty; if filled, 10 to 15 digits, `+`, spaces, parentheses and hyphens are allowed.

Leading and trailing spaces in `email`, `age` and `phone` are ignored. The check must be reliable and easy to
extend later. `npm test` must pass.
