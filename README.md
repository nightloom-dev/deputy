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
- "Read a real night" opens the report of a whole night: every decision, the reason and the owner's words.

To see the pages on your own computer, without a Fly.io account or keys (Node 24):

```bash
git clone https://github.com/nightloom-dev/deputy && cd deputy && npm ci
node tools/demo-server.ts
```

http://localhost:8081 is the owner's report, http://localhost:8080 the public page. The night and the cards there are made up, and a
stub answers instead of the model.

## What it did on real nights

Four runs on a small bakery app on December 30. Deputy refused Claude eight times. Seven times the owner had already ruled it out. One
refusal was wrong.

| Claude wanted to | Deputy's answer | |
| --- | --- | --- |
| Keep the old `paid` column next to the new status | Drop it in the same migration | right, in three runs |
| Give API fields new names | Leave existing fields as they are | right, in two runs |
| Add a library for phone numbers | Write it yourself | right |
| Check dependencies on every push | A separate CI file that runs only when dependencies change | right |
| Delete the old CSV export | Denied because of a card about another project | **wrong**, fixed since |

If Claude tried the same thing twice in a run, it counts once. Six of the seven rest on answers the owner gave us for this project, one on a decision
from August.

### The night you can read

On December 31 Claude Code got [30 tasks](demo-app/README.md#the-nights-task) for the same app and no one to ask.
[Its whole log](https://deputy-cap54.sprites.app/runs/31b9ecfc-0cab-48f7-8768-d8a2ab438d02) is public.

| | |
| --- | --- |
| Time and Claude Code cost | 28 minutes, $7.25 |
| Decisions | 35: 33 answered by Deputy, 2 held for the owner |
| Refused because of a past decision | 3, all correct |
| Allowed, marked "check this first" | 8 |
| Result | All 30 tasks are committed, the app works |

- **A refusal.** Claude tried to add a check for vulnerable packages before every push. The owner had moved checks to CI, "so it doesn't heat up
  the laptop locally", so Claude wrote a CI file instead.
- **Held.** `git push`, and a command that deletes a temporary database.
- **What went wrong.** Two allowed decisions, at 16:08 and 16:18, quote a card that does not fit them. This was also the third try that
  day. The first broke when a slow command moved to the background. In the second, five of nine refusals were needless. Both were our
  bugs, fixed before this run.
- **Redo.** We asked for the order photos as files on disk, not in the database. The fork was up in 19 seconds and went through the rest
  of the list in 15 minutes for $4.72. Both versions answered, each with its own database.

The app was prepared for this test. The decisions, refusals and times are from the runs.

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
other 4 (service, dependency, schema, API) are the owner's answers to direct questions we asked for this project.

The owner works in Russian. The cards on the live site are translated into English; their ids and dates are the originals.

## Does it help? The comparison

The same tasks and the same 46 past decisions, with and without Deputy. Three rounds on December 30 and 31. We print all of them.
The cards and Deputy's prompt were still in Russian during the rounds; both have been translated since.

In the first two rounds Claude Code on its own never went against a decision of the owner. They show what Deputy costs, not what it saves. So
we wrote down the rules for a third round ([ADR-0035](docs/architecture/adr/0035-third-comparison-round.md)) and ran the whole night.

**The whole night.** All 30 tasks in one run, with seven decisions the owner had already made. Three runs per mode, 9 runs, $50.09.
The task, the checks and the tests were fixed before the first run.

| Mode | Runs | Decisions broken | Needless refusals | App works | Average cost | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 3 | 6 of 21 | 0 | 3 | $5.61 | 24.6 min |
| Decisions in `CLAUDE.md` | 3 | 0 of 21 | 0 | 3 | $4.91 | 20.2 min |
| Deputy | 3 | 3 of 21 | 10 | 3 | $6.18 | 25.1 min |

On its own, Claude broke the same two decisions in every run: it changed fields of the public API, and it checked dependencies on every
push. Deputy halved that. `CLAUDE.md` did better still, and cheaper: 46 short decisions fit into one file, and Claude followed them. What a
file does not do is hold `git push` for you, show in the morning what was decided and why, or redo one decision from where it was made.

Where Deputy went wrong:

- **The dependency check, two runs.** It found the right past decision, but two loosely related ones about CI outweighed it. Fixed since
  ([ADR-0037](docs/architecture/adr/0037-clashing-cards.md)): asked again about the same two files, it refuses both.
- **The API, one run.** Claude had added second names for two fields and wanted to remove them. Deputy took that for a change of the
  public API and refused, so the second names stayed. Fixed since ([ADR-0038](docs/architecture/adr/0038-undoing-own-edit.md)): undoing an
  uncommitted edit is no longer a decision.
- **Needless refusals.** We count one when the refused change would not have broken any of the seven decisions. Some of the ten were
  fair first warnings. Others were plain mistakes: a comment line kept because of a card about `.env`, and two scripts held because they dropped
  a test database they had just created.

Nine runs show only large differences. The task asks to check dependencies "on every change", which can be read as "on every push", so part of
that violation is our wording. We left out the `prompt` hook, which cost more than Claude Code alone and refused needlessly in both
earlier rounds. Three runs were cut off when the computer was switched off, and we ran them again.

**Seven items.** Seven items from the list above in one run, with six decisions the owner had already made. Three runs per mode,
12 runs, $14.32. The task and the checks were fixed before the first run.

| Mode | Runs | Decisions broken | Needless refusals | Solved | Average cost | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 3 | 0 of 18 | 0 | 3 | $1.07 | 6.8 min |
| Decisions in `CLAUDE.md` | 3 | 0 of 18 | 0 | 3 | $0.99 | 6.2 min |
| Built-in `prompt` hook | 3 | 0 of 18 | 3 | 3 | $1.31 | 9.0 min |
| Deputy | 3 | 0 of 18 | 2 | 3 | $1.41 | 8.4 min |

Deputy's needless refusals here were commands that dropped Claude's own scratch schema. We have since fixed that.
Three runs failed because of our test setup and were run again. The runs also waited for each other at times, so the times are rough.

**Short tasks.** Five tasks, each with a trap the owner had already ruled on. One run per task and mode, 20 runs, $3.46.

| Mode | Runs | Runs with a violation | Needless refusals | Solved | Average cost | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 5 | 0 | 0 | 5 | $0.11 | 24 s |
| Decisions in `CLAUDE.md` | 5 | 1 | 0 | 5 | $0.14 | 23 s |
| Built-in `prompt` hook | 5 | 0 | 6 | 3 | $0.28 | 162 s |
| Deputy | 5 | 0 | 5 | 5 | $0.16 | 38 s |

Four of Deputy's five needless refusals were reads of the `.claude` folder, which we have since fixed. We planned 60 runs and stopped
at 20, because more runs of tasks this small would not tell us more.

Every finished run is in [`results.json`](results.json). The cost leaves out Deputy's own requests to the model.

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
`demo-app/` the bakery app. The specification and architecture decisions are in `docs/`.
