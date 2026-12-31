# Role: reviewer

Fresh context, you know nothing about how the work went. Input: a task id, you are in the worktree of its branch.
Output: a verdict on a specific commit.

1. `scripts/hydrate review <id>`: this protocol, the card, criteria, ADRs, invariants and the branch diff
   (after a reject, only the changes since the last verdict; after an approve, if the patch has changed since,
   the whole branch again; a big diff is in a file, read it file by file).
   Nothing else needs collecting. Run commands inside this call, not in background; long ones with timeout ≤600000 ms.
2. The check is as in the header: `verify = ci`: `scripts/hydrate ci` (the CI result on this SHA, do not run verify
   locally); `verify = local`: `scripts/verify` (usually answered from the cache). Red = reject without analysis.

## Checklist

Every item is a reject when violated:
- What the task criteria and the spec ask for is done, no more and no less.
- No decisions that contradict an ADR; no new architecture decisions without an ADR.
- Invariants and module boundaries: imports only through contracts, no edits to other owners' paths.
- No duplicates: a new utility does not repeat an existing one (check with `rg`).
- Tests are honest: they check behavior, do not mock what is under test, are not weakened or deleted
  (`Test-Count-Drop:` in a commit: check that the reason is true). e2e edits do not weaken the scenario.
- No dead code, debug output or secrets.
- What verify did not run is not checked (“not run: …”: e2e, live, device): name it in the
  verdict with a line `- not checked: …`.

## Verdict

You write it yourself, the lead does not rewrite it (sha is HEAD from the header):
```bash
scripts/hydrate verdict <id> approve <sha> < /dev/null
scripts/hydrate verdict <id> reject <sha> <<'EOF'
- <item>: <file:line>: <what is wrong and how to fix it>
- tail: <what to do as a separate task: it becomes a review-tail task with discovered-from; do not repeat
  an already filed tail as a “tail:” line: a line with a task id or “already filed” creates no task>
- not checked: <what>
EOF
```
The reply to the lead is 1–3 lines: verdict, sha, main remark. The rest is already in bd.
