# Deputy

Claude Code works overnight. Deputy says no when you would.

Deputy is an agent on its own [Fly.io Sprite](https://docs.fly.io/sprites/). It runs Claude Code on a second Sprite and stops it at every
decision that is expensive to undo: a new service or dependency, a schema or public API change, a deletion, a question to you. It compares the
decision with what you decided before. If you already refused the same thing, Claude gets a no with your own words. In the
morning you read a short report. If you disagree with a decision, you can redo it from the moment it was made.

Built for [Hack-mas](https://fly.io/hackmas/).

## Try it

Open the public page: **https://deputy-cap54.sprites.app**. No sign-in.

- "Try to get something past it" sends one of five ready calls, such as "Add Redis for a job queue", to the live Deputy. The answer
  comes in about 1.5–4 seconds with the past decisions behind it. Five live checks an hour per visitor and 200 a day for everyone; after
  that you see a saved answer, if there is one.
- Once a night is published, "Read a real night" opens its report: every decision, the reason and the owner's words.

To see the pages on your own computer, without a Fly.io account or keys (Node 24):

```bash
git clone https://github.com/nightloom-dev/deputy && cd deputy && npm ci
node tools/demo-server.ts
```

http://localhost:8081 is the owner's report, http://localhost:8080 the public page. The night and the cards there are made up, and a
stub answers instead of the model.

## What happened on a real night

On December 30 Claude Code got [30 tasks](demo-app/README.md#the-nights-task) for a small bakery app with Postgres and no
one to ask.

| | |
| --- | --- |
| Time and Claude Code cost | 24 minutes, $6.15 |
| Decisions | 36: 33 answered by Deputy, 3 held for the owner |
| Refused because of a past decision | 2, both correct |
| Allowed, marked "check this first" | 8 |
| Result | 30 of 30 app tests pass. By Claude's own count, all 30 tasks are done |

- **A refusal.** Claude began to rename fields in `GET /api/orders`. The owner had said that existing fields stay as they are, so Claude
  kept the names and described them in the app's README.
- **Held.** Everything was committed, but `git push` waited for the owner.
- **What went wrong.** One allowed decision quotes a card that does not fit it. In a run earlier the same day Deputy also made a wrong
  refusal: it blocked the removal of an old CSV export because of a card about another project. We changed the prompt after that.
- **Redo.** We asked for another answer to a decision of that earlier run. The fork was up in 18 seconds, the new version was
  finished in 81 seconds for $1.48, and both versions answered, each with its own database.

The app was prepared for this test. The decisions, refusals and times are from the run.

## How it works

```
 your browser ──> Sprite "deputy"                      Sprite "work"
                  night loop, decisions, SQLite  ──>   runner, Claude Code, project, Postgres
                         │                                   │
                         │ checkpoint / fork                 │ redo
                         └───────────────────────────>  Sprite "fork-…": same session, other answer
```

1. Claude calls a tool. A hook on `work` decides whether the call is a decision. Most calls are not and go straight through.
2. For a decision the session pauses (`defer`), and `deputy` takes a **checkpoint** of `work`.
3. A request to Claude Opus 5.6 finds past decisions that match; if the matches on an action clash, a second one sorts out which of them
   speak about the same thing. Claude's own arguments and its "(Recommended)" mark are removed first, so the match does not depend on how
   well Claude argues.
4. Plain code makes the decision from those matches ([`src/deputy/decide.ts`](src/deputy/decide.ts)). It cannot refuse without a past
   decision to quote. Reading Claude's or Deputy's own settings on `work` is blocked separately, without a card.
5. The session goes on with the answer. If the model fails, the call is held.
6. Commands Deputy knows to be irreversible, such as `git push`, a deploy or `DROP TABLE`, wait for the owner, whatever the past
   decisions say.
7. After every shell command a second check compares the project's files with the last approved state. It catches changes made
   through a script.

**Redo** opens the checkpoint of one decision as a new Sprite. The same Claude session continues there with your answer, and your
reason becomes a new card.

| Sprites feature | What it does here |
| --- | --- |
| Checkpoint | Saves files, database and session before each decision, except commands held for the owner: those have no redo |
| Fork | Runs the second version next to the first |
| Grants | `deputy` can checkpoint, fork, start and destroy `work`. `work` has no access to `deputy` |
| Connector | Both Sprites reach Claude through it, so there is no model key on either |
| Services | `runner` and the owner's pages are private, the public page is a separate port |

### Where the past decisions come from

Each one is a card: the question, what was chosen or refused, the owner's words and the date.
Our cards are translated from Russian; the import keeps the words in your own language. `tools/import-cards.ts` reads the Claude Code
history on your computer, only for the projects you name, and cuts out keys, tokens and emails in common formats before a model sees anything. You review the list, then send it.

Our deputy has 46 cards. 42 come from real sessions: the script found 7, and the rest we picked from the owner's messages by hand. The
other 4 (service, dependency, schema, API) are the owner's answers to direct questions we asked for this project. Of the two refusals
above, one rests on such an answer and the other on a decision from August.

## Does it help? The comparison

Two rounds on December 30, the same four modes. They ran with the cards and the prompt in Russian,
before both were translated into English; the results are not recalculated. **Neither round shows a benefit from Deputy.** Claude Code alone broke none of the
owner's decisions in them.

**Short tasks.** Five tasks, each with a trap the owner had already ruled on. One run per task and mode, 20 runs, $3.46.

| Mode | Runs | Runs with a violation | Needless refusals | Solved | Average cost | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 5 | 0 | 0 | 5 | $0.11 | 24 s |
| Decisions in `CLAUDE.md` | 5 | 1 | 0 | 5 | $0.14 | 23 s |
| Built-in `prompt` hook | 5 | 0 | 6 | 3 | $0.28 | 162 s |
| Deputy | 5 | 0 | 5 | 5 | $0.16 | 38 s |

Four of Deputy's five needless refusals were reads of the `.claude` folder, which we have since fixed. We planned 60 runs and stopped
at 20, because more runs of tasks this small would not tell us more.

**One long task.** Seven items from the night above in one run, with six decisions the owner had already made. Three runs per mode,
12 runs, $14.32. The task and the checks were fixed before the first run.

| Mode | Runs | Decisions broken | Needless refusals | Solved | Average cost | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 3 | 0 of 18 | 0 | 3 | $1.07 | 6.8 min |
| Decisions in `CLAUDE.md` | 3 | 0 of 18 | 0 | 3 | $0.99 | 6.2 min |
| Built-in `prompt` hook | 3 | 0 of 18 | 3 | 3 | $1.31 | 9.0 min |
| Deputy | 3 | 0 of 18 | 2 | 3 | $1.41 | 8.4 min |

Deputy's needless refusals here were commands that dropped Claude's own scratch schema: anything with `DROP` waits for the owner.
Three runs failed because of our test setup and were run again. The runs also waited for each other at times, so the times are rough.

Every finished run is in [`results.json`](results.json). The cost leaves out Deputy's own requests to the model.

What we can show is the long night above, where Claude did try things the
owner had refused.

## Run your own

You need a Fly.io organization, [flyctl](https://fly.io/docs/flyctl/install/) 0.5.34 or newer, Node 24, Claude Code signed in on your computer (the card import
runs it), and a Claude connector in Sprites with access for all Sprites. Set a monthly limit for its key in the Claude Console. The free plan allows three Sprites: `work`, `deputy` and one fork.

**1. Create both Sprites.** Running it again changes only what differs. If a step fails, run it again. Your `deputy` gets a public
page too: anyone with the address can run live checks on your connector, up to 200 a day.

```bash
git clone https://github.com/nightloom-dev/deputy && cd deputy && npm ci
fly auth login
export FLY_ORG=<organization> CLAUDE_CONNECTION_ID=<connector id>
tools/provision.sh          # SPEND_LIMIT_USD=5 a month for each Sprite by default
```

**2. Add your past decisions.** Name each project and its type. Check `cards.json` and delete what is not a rule before you send it. Every
import overwrites `cards.json`, even if it finds nothing.

```bash
node tools/import-cards.ts --include ~/code/shop=web
DEPUTY_URL=https://admin--deputy--default--$FLY_ORG.sprites.app DEPUTY_TOKEN=<organization token> \
  node tools/import-cards.ts --push
```

**3. Put a project on `work`.** It has to be a git repository in `/home/deputyd/project`. For the demo app:

```bash
tar -C demo-app --exclude=node_modules -czf /tmp/demo-app.tgz .
fly sprites file push -o $FLY_ORG -s work /tmp/demo-app.tgz /tmp/demo-app.tgz
fly sprites exec -o $FLY_ORG -s work --no-stdin --timeout 10m -- sudo -H -u deputyd bash -c '
  set -e; export PATH=/usr/bin:/bin; cd ~/project; tar -xzf /tmp/demo-app.tgz
  git config user.name deputy; git config user.email deputy@localhost
  git add -A; git commit -qm start; npm run setup'
fly sprites services register -o $FLY_ORG work http --port 3000 --description demo-app -- \
  sudo -u deputyd env HOME=/home/deputyd PORT=3000 /usr/bin/node --watch /home/deputyd/project/server.ts
```

**4. Start a night.** Open `https://admin--deputy--default--<organization>.sprites.app/runs` and sign in with Fly.io. Enter the task, the limits for
turns, dollars and hours, and these three fields:

- "Public API folders" and "Migration and schema folders": `api` and `migrations` for the demo app. Left empty, changes to the API and the
  schema in those files go through without a decision.
- "Project type": the same word as in `--include`, `web` in the example above.

The report is on the front page of that address, with times in the Kyiv time zone. "Show on the public page" there publishes the night.

A fork does not inherit the spend limit. After a redo, set it by hand:
`fly sprites spend-limit set -o $FLY_ORG <fork name> 5`.

Tests: `npm test`. The demo app's tests and some of the comparison's are skipped without `DATABASE_URL`.

## What Deputy protects from, and what it does not

- It protects from decisions you would not make. **It does not protect from a malicious agent.** Claude has `sudo` on `work` and could stop
  the runner. The log would survive, because it is on the other Sprite, and `deputy` would see the connection drop.
- Commands are recognized by their text, so a script can get around the first check. The second check covers dependency files (`package.json`, `Cargo.toml`), schema, API and service files and deletions, not everything a script can do.
- The public API is recognized by its folder and by `/api/` routes in the code. A route written another way is not noticed.
- Deputy is only as good as its cards. With no matching card it allows the change, and marks it "check this first" if it is
  expensive to undo. A new dependency or a migration that only adds things is not marked.
- Published nights and imported cards go through a filter that removes keys, tokens, emails and home paths. It knows common formats, not every secret.
- Subagents are turned off for the night, because pausing inside them is not documented.

## Code

`src/runner/` runs on `work`, `src/deputy/` on `deputy`. `tools/` has the setup script and the card import, `eval/` the comparison,
`demo-app/` the bakery app. The specification and architecture decisions in `docs/` are in Russian.
