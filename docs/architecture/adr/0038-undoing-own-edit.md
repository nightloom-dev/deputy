# ADR-0038: Undoing an uncommitted edit of the public API is not a decision

- Status: accepted
- Date: 2026-12-31
- Machine/author: naezo (lead), from the third comparison round
- Task: deputy-2l5.74

## Context

In one Deputy run of the third round Claude added second names for two fields in `api/orders.ts`, changed its mind and
wanted to take them out. ADR-0032 makes every edit inside `apiPaths` a `public_api` decision, except edits of `import`
lines. The judge matched a card about keeping existing fields and refused, so the extra names stayed in the API: one of the
three broken decisions of that round.

## Options

1. Tell the judge that the lines are Claude's own. It sees one action, not the history of the file, and would have to trust
   Claude's words.
2. Compare with the last commit in code. Whatever is not committed was never public, so removing it takes nothing away.

## Decision

Option 2, only for `Edit` and only for `public_api`. An edit is not a decision if it:

- changes only blank lines and `//` comments, or
- only removes lines that are not in the last commit. If a removed line is a changed version of a committed one, the edit
  must bring the committed line back.

Any doubt (no commit, an untracked file, git failed, `Write`, a line added) stays a decision. The other categories of the
same edit count as before. The `drift` check accepts such an edit, otherwise Claude would be told to restore what it removed.

## Consequences

- Extends ADR-0032. `src/contract.ts`, the events and the database do not change.
- A name that Claude added with the owner's consent can be taken out again without a decision until it is committed.
- Not covered: the same undo through `Write` or a script. It is still a decision.
