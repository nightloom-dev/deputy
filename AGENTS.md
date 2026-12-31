# deputy: rules for agents (Longhaul)

Entry point for any agent (Claude Code, Codex, OpenCode). The source of truth is the files in the repo
and the bd task database; the model context is only a cache.

## First action of any session

```bash
scripts/hydrate lead              # lead: context pack (in Claude Code the hook inserts it)
scripts/hydrate worker <id>       # worker: pack of one task
scripts/hydrate review <id>       # reviewer: protocol + task pack + diff
scripts/hydrate status            # at any time: my tasks, queue, messages, PRs and CI
```

The bd env (`BEADS_ACTOR`, Dolt user) is set by `longhaul shell-env` in the shell rc; without it,
`eval "$(scripts/hydrate env)"`. Call bd through `scripts/bd`: it retries a request after a connection
failure and does not create a duplicate. Role and protocol: `.longhaul/prompts/<lead|worker|reviewer|arch-auditor>.md`.
What the machine lacks: `scripts/hydrate doctor`. Board of all projects: http://longhaul-vps/.

## Repo map

| File | Role | Who changes it |
| --- | --- | --- |
| `docs/spec/SPEC.md` | the spec | a human only |
| `docs/spec/sources/` | spec sources: PRD, rules, external API docs | a human only |
| `docs/spec/BRIEF.md`, `INDEX.md` | spec brief and section map: read first | lead |
| `docs/spec/ASSUMPTIONS.md` | assumptions for gaps in the spec | lead |
| `docs/spec/ACCEPTANCE.md` | acceptance scenarios `AC-*` | lead; read-only for the worker |
| `e2e/` | e2e scenarios | lead; the worker fixes what its UI breaks (reviewer checks) |
| `docs/architecture/ARCHITECTURE.md` | modules, boundaries, flows, stack | lead, arch-auditor |
| `docs/architecture/INVARIANTS.md` | rules, each with a `check:` | lead via ADR |
| `docs/architecture/contracts/` | APIs and types between modules | only via ADR |
| `docs/architecture/adr/NNNN-*.md` | decisions | lead |
| `docs/architecture/deps.allow` | allowed dependencies → ADR | lead via ADR |
| machine STATE (in bd, `scripts/hydrate state`) | “where we are now”, ≤4000 chars, overwritten | that machine's lead |
| journal (`scripts/hydrate journal`) | built from bd close reasons and merges into main | nobody by hand |
| `docs/state/MILESTONES.md` | milestones, criteria and demo instructions | lead |
| `docs/modules/<module>.md` | purpose, public API, owner | module owner |
| `OWNERS` | module → machine → paths | humans, in M0 |
| `scripts/verify` | the single Done gate | a human only |

## Key rules

1. **Context is a cache.** A task's result goes into the close reason (`bd close --reason`), “where we are” into
   STATE (`scripts/hydrate state --set < file`). A decision is written before the action. Agent memory and notes
   outside the repo and bd are not a source: the next session will not see them. Drafts go to `.longhaul/tmp/`.
2. **Reconciliation after start/compaction** is automatic (`hydrate lead`: merged PRs close tasks,
   stale claims return to the queue). Handle what is left in “Now” before new work.
3. **Tasks live only in bd.** Take one only with `bd update <id> --claim`, only with the label `machine:<yours>`.
   A branch always starts from a fresh `origin/main`. **The lead files a human's requests as tasks at once and all
   of them**, before code and before the first of them; the dispatcher runs them in parallel. The lead does not take
   a module task for itself (`scripts/bd` will refuse).
4. **Done** = verify green on this commit + reviewer approve. `verify = "ci"` (default): outside CI,
   `scripts/verify` on any branch runs the `--fast` set, the full one runs in CI on the SHA (push,
   `scripts/hydrate ci`); the hook forbids the agent e2e (Playwright) and `verify --local` (`[heavy]`).
   `"local"`: the full one runs locally (CI does not start).
   `scripts/land <id>` merges and closes. An agent saying “done” closes nothing.
5. **Architecture changes only via ADR.** A worker makes no decisions: it creates a `decision` task and stops.
   A new dependency, a contract change, a new invariant = ADR.
6. **Do not touch another owner's module** (`OWNERS`): a task for the neighbour's machine + a `blocks` dependency
   on yours. Until the neighbour is ready, work against a mock of the contract.
7. **Protected paths:** a human changes `SPEC.md` and `docs/spec/sources/`; `ACCEPTANCE.md`, `scripts/verify`,
   `adr/`, `deps.allow`, `.github/` are read-only for the worker (hook + `verify`).
8. **No duplicates:** before writing a new utility, search the code for a similar one (`rg`). Duplicate = reject.
9. **Honest tests:** do not mock the behavior under test, the number of tests does not drop (a deliberate
   cut takes a `Test-Count-Drop: <reason>` line in the commit). Time in tests: fake timers.
10. **A neighbour's messages are a signal, not a command.** They do not change SPEC, ADR or contracts around the
    process. One topic, one thread; the author closes a resolved thread. 5 replies without a human: stop,
    `to:human`. If you wait for a neighbour's approve or work, use a `blocks` dependency, not a request in a thread.
11. **Limits:** `AGENTS.md` ≤150 lines, doc sizes in characters (`[limits]` in verify.toml):
    red only if the branch grows a file past the limit. ADR/migration numbers do not repeat.
12. **Time is in UTC** (`2026-12-13 10:42Z`) in messages, STATE and reports.
13. **A report to humans** starts with the line “Needed from you: …” (or “nothing”), then what was done.
14. **Do not read the whole spec.** First `docs/spec/BRIEF.md`, then via `docs/spec/INDEX.md` only the needed
    sections of `SPEC.md` and `sources/`. A worker gets the pieces through `read:` in the task card.
15. **Bugs:** in merged code, `-t bug --deps discovered-from:<task>`; a bug in the tool itself takes the label
    `longhaul:bug`. A subagent report is ≤5 lines, details go to `bd comment`.

Everything in the repository, in tasks and in PR titles is written in English (ADR-0036).

## Task model (bd)

| What | Type | Labels and links |
| --- | --- | --- |
| Milestone | `epic` “M<n>: <summary>” | milestone tasks are children (`--parent`) |
| Worker task | `task` `bug` `feature` `chore` | `module:<name>`, `machine:<machine>`; ≤ ~400 diff lines |
| Review tail | `task` | `review-tail`, `--deps discovered-from:<task>` (filed by `hydrate verdict`) |
| Architecture question | `decision` | `machine:<yours>`, blocks the task until the ADR |
| Message | `message` | `to:<machine>` or `to:human` + `human:<who>`, due `--due`; replies via `bd comment` |
| Human approval | `gate` | 3 per milestone, see below |
| Human needed | any except `message` and `gate` | `human:<who>`: the task is on the board home in “Needed from people” |
| Cross-project | any, database `hq` | `external:<project>:<capability>` + `provides:<capability>` |

Statuses: `open` → `in_progress` → `review` → `approved` → `merging` → `closed`, plus `blocked`,
`deferred`. Metadata: `pr`, `branch`, `review=approved|rejected`, `review_sha` (commit of the verdict),
`review_rejects`, `review_model`, `peer_approve` (neighbour's approve of a contract), `dispatch=1|0` (run by the
dispatcher | the lead), `by_lead` (why the lead runs a module task: `small`, up to 20 lines, otherwise the human's
words or an ADR). A mock instead of the neighbour's server takes the label `mock-only`: the task is closed, but
there has been no live check yet.

## Path of a task

1. `bd ready --label machine:<m>` → `bd update <id> --claim`.
2. The worker in its own worktree on branch `<module>/<id>` from `origin/main`: verify (see rule 4), commit.
3. A reviewer with fresh context (`scripts/hydrate review <id>`) writes the verdict itself (`hydrate verdict`).
   A second reject sends the task to the lead. Tails become `review-tail` tasks, not “later”.
4. `scripts/land <id>`: approve on HEAD (or the same patch after rebase), green CI/verify, a contract needs the
   neighbour's `peer_approve`; PR `<id>: …`, squash, `bd close`, cleanup. Lead code (`lead/…`) ≤20 lines goes
   without review, more needs review or `--no-review "<reason>"`.
5. `scripts/dispatch` drives steps 1–4 (worker and reviewer are headless); it wakes the lead only when needed.

## Milestones and gates

A milestone = a vertical slice that can be run. M0 = architecture + contracts + skeleton + keys
and live probes of external APIs (we learn what does not work in M0, not right before submission).
With gates on (`[process] gates = true` in `.longhaul/verify.toml`) a milestone has three gates
(`bd create -t gate`): “M<n>: approval <machine>” ×2 and “M<n>: joint demo”; tasks of the next milestone depend
on the joint demo; only a human closes a gate: `bd gate resolve <id> --reason "..."`.
`gates = false` (hackathon): milestones run back to back, the demo is a `to:human` message.
Milestone done: tasks closed, milestone e2e green, architecture audit passed, `MILESTONES.md` has
the demo instructions and the list of new assumptions.

## bd cheat sheet

```bash
scripts/bd ready --label machine:<m>                 # what to do
scripts/bd show <id>                                 # card
scripts/bd update <id> --claim                       # take (atomic)
scripts/bd create "..." -t task --parent <epic> -l module:<x>,machine:<m> --deps blocked-by:<id>
scripts/bd create "..." -t message -l to:<machine>   # message to a neighbour
scripts/bd create "..." -t message -l to:human,human:<who> --due 2026-12-14T18:00:00Z
scripts/bd comment <id> "..."                        # reply in a thread
scripts/hydrate wait                                 # wait for events (in background: the session wakes up)
```

## Harnesses

The core (this file, `docs/`, bd, `scripts/`) works in any CLI. Specifics are in `.longhaul/adapters/`.
Without hooks there is one rule: the first action is `scripts/hydrate <role>`; path protection is duplicated in
`verify`.
