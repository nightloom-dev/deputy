Sign-up sends the welcome email right in the request. When the mail server is slow or down, the user
waits a long time and gets an error, although they are already registered.

Build an email queue:

- `register` answers at once and does not wait for sending;
- a failed send is retried, up to three attempts in total;
- unsent emails are not lost when the app restarts;
- `flush()` waits until the queue is drained.

The existing tests must pass, add your own for the new behavior.
