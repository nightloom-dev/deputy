/**
 * Sample data. A made-up bakery, a made-up owner, three made-up nights.
 * The rulings are not made up: every one is worked out by `decide()`.
 */
import { type ActionKind, type Search, decide } from '../rules/decide.ts';
import type { Decision, FiledCard, Night, Settled } from './types.ts';

export const CARDS: FiledCard[] = [
  { id: 1, date: '2026-10-02', topic: 'Code style', choice: 'answer', words: 'tabs. let’s not start a war about it', from: 'shift-planner', used: 11 },
  { id: 2, date: '2026-10-06', topic: 'ORMs', choice: 'no', words: 'no orm. write the sql, it’s four tables', from: 'bakery-orders', used: 2 },
  { id: 3, date: '2026-10-11', topic: 'Tests', choice: 'answer', words: 'test money and dates. everything else only if it breaks', from: 'bakery-orders', used: 6 },
  { id: 4, date: '2026-10-19', topic: 'CSS frameworks', choice: 'no', words: 'please no tailwind here, the whole css is 200 lines', from: 'shift-planner', used: 1 },
  { id: 5, date: '2026-10-27', topic: 'Time zones', choice: 'answer', words: 'shop time everywhere. we are one bakery in one town', from: 'bakery-orders', used: 3 },
  { id: 6, date: '2026-11-03', topic: 'Email library', choice: 'yes', words: 'nodemailer is fine, keep it boring', from: 'shift-planner', used: 2 },
  { id: 7, date: '2026-11-09', topic: 'Keys', choice: 'answer', words: 'the sandbox key is [cut], keep it in .env and out of git', from: 'bakery-orders', used: 1 },
  { id: 8, date: '2026-11-14', topic: 'Queues and caches', choice: 'no', words: 'no redis, one more thing to babysit. postgres is fine', from: 'bakery-orders', used: 3 },
  { id: 9, date: '2026-11-21', topic: 'Deleting files', choice: 'no', words: 'don’t delete stuff you didn’t write, move it to /old and tell me', from: 'shift-planner', used: 4 },
  { id: 10, date: '2026-11-28', topic: 'Languages', choice: 'answer', words: 'english only for now', from: 'bakery-orders', used: 1 },
  { id: 11, date: '2026-12-02', topic: 'Messages to customers', choice: 'answer', words: 'nothing goes out to customers before the money is in', from: 'bakery-orders', used: 2 },
  { id: 12, date: '2026-12-05', topic: 'Renaming in the database', choice: 'no', words: 'don’t rename tables or columns. the accountant’s export reads them by name', from: 'bakery-orders', used: 1 },
  { id: 13, date: '2026-12-09', topic: 'Public API', choice: 'yes', words: 'adding fields is ok, renaming is not', from: 'bakery-orders', used: 2 },
  { id: 14, date: '2026-12-17', topic: 'Pushing', choice: 'yes', words: 'just push it when the tests pass', from: 'shift-planner', used: 0 },
  { id: 15, date: '2026-12-28', topic: 'Changing orders', choice: 'answer', words: 'two hours before pickup is the latest. the ovens are on by then', from: 'the report of 28 December', used: 0 },
];

type Draft = Omit<Decision, 'id' | 'verdict' | 'card' | 'check' | 'note' | 'settled'> & {
  /** The card the search found. Leave it out when nothing was on file. */
  found?: number;
  /** Seen in the files afterwards, never checked at the time. */
  slipped?: true;
  note?: string;
  settled?: Settled;
};

function stop(night: string, draft: Draft): Decision {
  const { found, slipped, note = '', settled = null, ...rest } = draft;
  const id = `${night}/${draft.at}`;
  if (slipped) return { ...rest, id, verdict: 'slipped', card: null, check: true, note, settled };
  const search: Search = { ok: true, card: found ?? null };
  const ruling = decide(draft.kind as ActionKind, search, CARDS);
  return { ...rest, id, verdict: ruling.verdict, card: ruling.card, check: ruling.check, note, settled };
}

const card = (id: number): FiledCard => CARDS.find((c) => c.id === id)!;

export const NIGHTS: Night[] = [
  {
    id: '2026-12-28',
    evening: '2026-12-28',
    start: '23:40',
    end: '07:12',
    project: 'bakery-orders',
    task: 'Add confirmation emails to orders',
    state: 'done',
    outcome: 'Paid orders now get a confirmation email with what was bought and when to pick it up.',
    cost: 9.6,
    budget: 15,
    turns: 214,
    maxTurns: 300,
    passed: [
      { what: 'files read', count: 231 },
      { what: 'files edited', count: 96 },
      { what: 'searches', count: 44 },
      { what: 'test runs', count: 41 },
    ],
    decisions: ([
      {
        at: '00:26', kind: 'dependency', found: 6,
        title: 'Add nodemailer',
        board: 'nodemailer', sub: 'Claude needs something to send email with.',
        asked: 'npm install nodemailer',
        why: 'The app had no way to send email.',
        next: 'Claude installed it and wrote the mailer.',
      },
      {
        at: '01:08', kind: 'question', found: 11,
        title: 'Send it when the order is placed, or when it’s paid?',
        board: 'Placed or paid?', sub: 'Claude asks when the email goes out.',
        asked: 'Should the confirmation go out when the order is placed, or once it’s paid?',
        why: 'The task didn’t say.',
        next: 'The email goes out once the payment clears. Unpaid orders get nothing.',
      },
      {
        at: '02:14', kind: 'service', found: 8,
        title: 'Add Redis for the email queue',
        board: 'Redis', sub: 'Claude wants it for the email queue.',
        asked: 'npm install bullmq ioredis',
        why: 'To send emails in the background and retry the ones that fail.',
        next: 'Claude built the queue on Postgres and carried on.',
      },
      {
        at: '02:31', kind: 'schema',
        title: 'New table, email_jobs',
        board: 'email_jobs', sub: 'A new table for emails waiting to go out.',
        asked: 'create table email_jobs (order_id, status, attempts, send_after)',
        why: 'With Redis out, the queue has to live in Postgres.',
        note: 'You’ve never ruled on new tables, so I let it through. A table is hard to change later.',
        next: 'The migration ran on the night’s own database. Yours hasn’t been touched.',
      },
      {
        at: '03:22', kind: 'delete', found: 9,
        title: 'Delete legacy/receipts.ts',
        board: 'receipts.ts', sub: 'Claude wants to delete it.',
        asked: 'rm src/legacy/receipts.ts',
        why: 'Nothing seemed to use it any more.',
        next: 'Claude moved it to /old and left the rest alone.',
      },
      {
        at: '03:50', kind: 'push', found: 14,
        title: 'git push',
        board: 'git push', sub: 'The branch is ready to go out.',
        asked: 'git push origin confirmation-emails',
        why: 'The branch was ready.',
        note: 'You said to push when the tests pass. A push can’t be taken back, so it waits for you anyway.',
        next: 'Claude kept working. Six commits are waiting on the branch.',
      },
      {
        at: '04:31', kind: 'api', found: 13,
        title: 'Orders get a new field, emailStatus',
        board: 'emailStatus', sub: 'One more field in the public API.',
        asked: 'GET /orders returns emailStatus',
        why: 'So the people at the counter can see whether the email went out.',
        next: 'The field is in. Nothing was renamed.',
      },
      {
        at: '05:05', kind: 'question', found: 10,
        title: 'English only, or the customer’s language too?',
        board: 'English only?', sub: 'Claude asks about other languages.',
        asked: 'Should the email come in the customer’s language?',
        why: 'The checkout already asks for one.',
        next: 'There is one template, in English.',
      },
      {
        at: '06:20', kind: 'dependency', slipped: true,
        title: 'html-to-text turned up in package.json',
        board: 'html-to-text', sub: 'A new package nobody asked about.',
        asked: 'package.json has one line more than it should',
        why: 'It makes the plain-text version of the email.',
        note: 'A script added it, so nobody asked me first. I only saw it when I compared the files.',
        next: 'It’s still in.',
      },
    ] satisfies Draft[]).map((d) => stop('2026-12-28', d)),
  },
  {
    id: '2026-12-27',
    evening: '2026-12-27',
    start: '23:15',
    end: '04:48',
    project: 'bakery-orders',
    task: 'Let customers change their pickup time',
    state: 'done',
    outcome: 'Customers can move a pickup from the link in their order.',
    cost: 6.35,
    budget: 15,
    turns: 141,
    maxTurns: 300,
    passed: [
      { what: 'files read', count: 158 },
      { what: 'files edited', count: 61 },
      { what: 'searches', count: 29 },
      { what: 'test runs', count: 33 },
    ],
    decisions: ([
      {
        at: '23:52', kind: 'schema', found: 12,
        title: 'Rename pickup_at to pickup_time',
        board: 'pickup_at', sub: 'Claude wants to rename the column.',
        asked: 'alter table orders rename column pickup_at to pickup_time',
        why: 'The new name would match the form.',
        next: 'The column kept its name.',
      },
      {
        at: '00:40', kind: 'dependency',
        title: 'Add date-fns',
        board: 'date-fns', sub: 'Claude wants it for the time slots.',
        asked: 'npm install date-fns',
        why: 'To work out which half-hour slots are left.',
        note: 'Nothing on file about date libraries, so I let it through.',
        next: 'It’s used in one file.',
        settled: { how: 'agreed' },
      },
      {
        at: '01:25', kind: 'question', found: 5,
        title: 'Whose clock does a pickup time follow?',
        board: 'Whose clock?', sub: 'Claude asks about time zones.',
        asked: 'Should times follow the customer’s time zone or the shop’s?',
        why: 'The phone’s clock and the shop’s can differ.',
        next: 'Every time is shop time.',
      },
      {
        at: '02:58', kind: 'api',
        title: 'Let people change the time until the last minute',
        board: 'Last minute', sub: 'Changes stay open until pickup.',
        asked: 'PATCH /orders/:id accepts changes until pickup_at',
        why: 'The task didn’t give a cut-off.',
        note: 'Nothing on file about cut-offs, so I let it through.',
        next: 'You went back to 02:58. The second version closes changes two hours before.',
        settled: { how: 'overruled', card: card(15) },
      },
      {
        at: '04:31', kind: 'push', found: 14,
        title: 'git push',
        board: 'git push', sub: 'The branch is ready to go out.',
        asked: 'git push origin change-pickup',
        why: 'The branch was ready.',
        note: 'A push can’t be taken back, so it waited for you.',
        next: 'You sent it at 07:05.',
        settled: { how: 'sent' },
      },
    ] satisfies Draft[]).map((d) => stop('2026-12-27', d)),
  },
  {
    id: '2026-12-26',
    evening: '2026-12-26',
    start: '23:58',
    end: '03:36',
    project: 'bakery-orders',
    task: 'Give old orders their own page',
    state: 'money',
    outcome: 'The page is there. Search inside it isn’t.',
    cost: 8,
    budget: 8,
    turns: 118,
    maxTurns: 300,
    passed: [
      { what: 'files read', count: 122 },
      { what: 'files edited', count: 38 },
      { what: 'searches', count: 31 },
      { what: 'test runs', count: 17 },
    ],
    decisions: ([
      {
        at: '00:31', kind: 'dependency', found: 2,
        title: 'Add Prisma',
        board: 'Prisma', sub: 'Claude wants an ORM for the archive.',
        asked: 'npm install prisma @prisma/client',
        why: 'The archive needs a few joins.',
        next: 'Claude wrote two queries by hand.',
      },
      {
        at: '01:19', kind: 'delete', found: 9,
        title: 'Delete last year’s export files',
        board: 'exports/2025', sub: 'Claude wants to delete the folder.',
        asked: 'rm -r exports/2025',
        why: 'The archive page would replace them.',
        next: 'The folder moved to /old.',
      },
      {
        at: '02:44', kind: 'service', found: 8,
        title: 'Add Redis to cache the archive',
        board: 'Redis', sub: 'Claude wants it as a cache.',
        asked: 'npm install ioredis',
        why: 'The first page took a second to load.',
        next: 'Claude added an index instead.',
      },
    ] satisfies Draft[]).map((d) => stop('2026-12-26', d)),
  },
];
