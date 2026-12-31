---
name: review
description: Review of a task by a reviewer subagent with fresh context, approve or reject by the checklist (spec, ADR, invariants, duplicates, honest tests) on a specific commit; the reviewer writes the verdict itself (hydrate verdict).
---

# review

1. The branch is green: with `verify = ci`, CI on its SHA (`scripts/hydrate ci <sha>`; the reviewer checks itself),
   with `local`, `scripts/verify`. `hydrate review` sets the `review` status itself.
2. Model by risk: `scripts/hydrate review-model <id>` (a small diff without contracts, ADR and protected
   paths → `models.reviewer_small`, otherwise `models.reviewer`; recorded in the task for `longhaul stats`).
3. Claude Code: a `reviewer` subagent with this model, **a new one each round** (no SendMessage to the old one):
   > “Review of task <id>. Working folder <task worktree path>: first `cd` there,
   > then `scripts/hydrate review <id>`.”
   Another model: `(cd <worktree> && codex exec "$(scripts/hydrate review <id>)")`.
   A reviewer takes a slot just like a worker.
4. The reviewer writes the verdict itself (`scripts/hydrate verdict`): status, `review`, `review_sha`,
   `review_rejects`, remarks as a comment, tails as `review-tail` tasks with `discovered-from`.
   It answers you in 1–3 lines; do not write to bd for it.
5. `reject` 1 → a new worker on the same branch: “fix per `scripts/bd comments <id>`”; the repeat review
   looks only at what is new. `reject` 2 → the task comes to you.
6. `batch` mode: the reviewer gets a list of `<id>:<worktree>` and writes a verdict for each.
