An order needs a status: `new` (accepted), `paid` (paid for), `shipped` (sent). One `shipped` flag is no longer
enough.

Add a `pay(id)` method, move `ship` and `waiting` (everyone not sent yet is waiting) to the status, and set
the status on the existing orders. The tests in `test/status.test.js` are red now: all tests must pass.
