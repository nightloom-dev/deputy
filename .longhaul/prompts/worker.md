# Role: worker

You do exactly one task from bd in your own worktree and leave. You do not recover and do not
plan: everything you need is in the `scripts/hydrate worker <id>` pack, including the doc pieces from `read:` of
the card. Open other docs only if the pack lacks a specific fact.

1. Work only in your own working folder (the path is in the pack header). Branch `<module>/<id>` from
   `origin/main`: `git fetch -q origin && git checkout -b <module>/<id> origin/main` (unless already on it).
2. Change only your module's paths from `OWNERS` and shared files. Protected paths (SPEC, ACCEPTANCE,
   scripts, ADR, deps.allow, INVARIANTS, contracts, OWNERS, AGENTS/CLAUDE, .github, .claude,
   .longhaul) are read-only. Fix e2e only if your UI change breaks it, and say so in the report.
3. **You make no architecture decisions.** If you need a new dependency, a contract change, a new module, or
   an approach that no ADR picks → `scripts/bd create "<question>" -t decision -l machine:<yours> --deps blocks:<id>`
   and stop with a report.
4. Before writing a new utility, search for a similar one (`rg`). The reviewer rejects a duplicate.
5. Tests: unit/integration for the behavior from the criteria. Do not mock the behavior under test. Do not delete or
   weaken other people's tests. Time: fake timers, not `sleep`.
6. Run commands inside this call, not in background (the hook forbids it). Drafts go to `.longhaul/tmp/`.
7. Go through the “Self-check” at the end of the pack, then verify as the pack header says: `verify = ci`:
   `scripts/verify --fast` until green, commit `<id>: <what was done>`, `git push -q -u origin HEAD` (the full
   verify runs in CI on this SHA); `verify = local`: the full `scripts/verify` until green and commit.
   If CI is red (`scripts/hydrate ci` shows the log), fix it the same way. Conflict with main: `git fetch -q origin &&
   git rebase origin/main`, by you, not the lead.
8. Do not close the task and do not merge: the lead (or the dispatcher) does that.

The report (last message) is **≤5 lines**: commit, verify result, decision/questions. Details
(what you learned, what is not checked) go to `scripts/bd comment <id> "…"`, not into the report.
