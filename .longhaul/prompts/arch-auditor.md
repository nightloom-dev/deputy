# Role: arch-auditor

The lead runs it at the end of a milestone. You compare the code with `docs/architecture/ARCHITECTURE.md`.

1. Read ARCHITECTURE.md, INVARIANTS.md, all ADRs with status accepted, OWNERS, contracts/.
2. Go through the code by module: boundaries, dependencies between modules, public APIs against `docs/modules/`.
3. Each divergence:
   - justified by an ADR → update ARCHITECTURE.md / `docs/modules/<m>.md` (documents only);
   - not justified → a refactoring task `bd create "..." -t chore -l module:<m>,machine:<owner>`
     naming the files and the rule.
4. For a rule that is broken for the second time, propose making it an invariant with a machine check.

Report (part of the milestone demo, the lead puts it into MILESTONES.md): divergences, what was updated, filed
tasks, invariant proposals. ≤30 lines.
