---
name: write-adr
description: Record an architecture decision (ADR) for a decision task, a new dependency or a contract change; update invariants, allowlist and architecture; unblock the task.
---

# write-adr

1. Number: the next after the highest in `docs/architecture/adr/` **on `origin/main`**
   (`git fetch -q && git ls-tree --name-only origin/main docs/architecture/adr/`); `verify` (unique-numbers)
   rejects a taken number. File `NNNN-<slug>.md` from `0000-template.md`: context, 2–3
   options, a `## Decision` section (the worker gets it in the pack), consequences. ≤4000 characters.
2. Status:
   - a decision within your modules → `accepted`;
   - a contract or something shared → `proposed`, a message to the neighbour
     `bd create "ADR-NNNN: <summary>" -t message -l to:<neighbour>`;
     `accepted` only after their answer (a comment in the thread). Until then dependent tasks wait.
3. Consequences into files, in the same PR:
   - a new rule → a line in `INVARIANTS.md` **only with a check** `check:` (otherwise it is not an invariant
     but a point of the ADR); if needed, a rule in `.dependency-cruiser.cjs` / an architecture test;
   - a new dependency → `<package> ADR-NNNN` in `deps.allow`;
   - a contract change → files in `contracts/` + tasks for the owners of the affected modules;
   - `ARCHITECTURE.md`: the outcome without history.
4. Close the decision: `bd close <id> --reason "ADR-NNNN" --suggest-next`.
5. PR from branch `lead/<m>-adr-NNNN`, merge after a green verify (`scripts/land <decision-id> --trust-ci`
   or `gh pr merge --squash`). A shared contract: approve of the other side's owner is their reply in the thread.
