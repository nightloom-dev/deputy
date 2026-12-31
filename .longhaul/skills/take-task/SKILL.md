---
name: take-task
description: Manual task loop (claim → worker → review → land), only when a human told you to run a task by hand. Usually the dispatcher scripts/dispatch runs this loop.
---

# take-task

## 0. Capacity

The dispatcher `scripts/dispatch` runs the task loop; if it is not running, start it in background (Bash
`run_in_background`) instead of this skill. The skill is only for a task a human told you to run by hand: take it
with `dispatch=0`
(`scripts/bd update <id> -s in_progress -a <machine> --set-metadata dispatch=0 --set-metadata by_lead="<their words>"
--if-status open`), so the dispatcher leaves it alone. Workers + reviewers (yours and the dispatcher's) at once ≤
`max_workers`.

## 1. Take

```bash
scripts/bd update <id> --claim     # without the dispatcher; fails if already taken: take the next one
```
`decision` tasks of your machine are not for a worker but for you: the `write-adr` skill. Several small tasks
of one module (≤50 lines each) go to one worker as a batch, one commit per task.

## 2. Worker

Claude Code: a `worker` subagent (own worktree from `origin/main`), `model` = `models.worker`, in background.
The prompt is only the id, do not retell the card (the worker gets it from the pack):
> “Task <id>. First of all `scripts/hydrate worker <id>`, branch `<module>/<id>`.”

`scripts/bd update <id> --set-metadata branch=<module>/<id>`: `land` finds the branch by it.

External CLI (optional, another model):
```bash
git fetch -q origin && git worktree add .longhaul/tmp/wt-<id> -b <module>/<id> origin/main
codex exec -C .longhaul/tmp/wt-<id> -s workspace-write -c sandbox_workspace_write.network_access=true \
  "$(cd .longhaul/tmp/wt-<id> && scripts/hydrate worker <id>)" < /dev/null
git -C .longhaul/tmp/wt-<id> add -A && git -C .longhaul/tmp/wt-<id> commit -m "<id>: ..."   # commit for Codex
```

## 3. Worker report (≤5 lines; details in `scripts/bd comments <id>`)

- It created a `decision` → the task waits for an ADR (`write-adr`), then a new worker on the same branch.
- `verify` (or CI on its SHA: `scripts/hydrate ci <sha>`) is red → a new worker on the same branch.
- Green → the `review` skill.
- It waits for a neighbour's approve or work → a task for the neighbour with `--deps blocks:<id>`, not a request
  thread.

## 4. Land

```bash
scripts/land <id>           # approve on HEAD (or the same patch after rebase) + verify (CI on the SHA or
                            # a local trace) → PR, CI, squash, bd close, cleanup
scripts/land <id> --queue   # the same in background; the result comes as a wake event
```
`land` refuses with a reason (review is for another commit, verify was not run, CI is red or does not start,
conflict, contract without `peer_approve`): fix the cause, do not work around it. On a conflict with main the
worker does the rebase (the approve survives: same patch). Landings go one at a time (lock).

## 5. After

- The task result goes into the close `--reason` (land writes it from the title; anything important you learned:
  `scripts/bd comment <id>` before land).
- STATE (`scripts/hydrate state --set`) only when “where we are” changes: milestone, next step, blockers.
- If you unblocked a neighbour's task, do nothing: the wake-channel wakes them.
- Once every few tasks: `scripts/hydrate gc` (merged worktrees and branches).
