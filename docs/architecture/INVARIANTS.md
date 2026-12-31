# Invariants

Format: `- **INV-N** <rule>. check: <check>`, where the check is `verify:<name>` (built into scripts/verify),
`depcruise:<rule>` (.dependency-cruiser.cjs) or `test:<path>`. `verify` goes red on a rule without a check.

## Active

- **INV-1** A worker branch does not change the module paths of another machine (OWNERS). check: verify:owners
- **INV-2** A worker branch does not change SPEC, ACCEPTANCE, verify, ADR, deps.allow, contracts, CI. check: verify:protected-paths
- **INV-3** Every dependency in the manifests, `demo-app/` and `eval/tasks/` included, is in deps.allow with a link to an ADR. check: verify:deps-allowlist
- **INV-4** AGENTS.md ≤150 lines, docs within the `[limits]` character limits. check: verify:size-limits
- **INV-5** The number of tests does not drop relative to main. check: verify:test-count
- **INV-6** `src/runner/` and `src/deputy/` do not import each other, the shared part is `src/contract.ts` and `src/redact.ts`. check: depcruise:no-cross-module
- **INV-7** `src/contract.ts` does not depend on modules. check: depcruise:contracts-are-leaves
- **INV-8** There are no circular dependencies. check: depcruise:no-circular
- **INV-9** Production code does not import tests and `fixtures/`. check: depcruise:no-test-imports-in-src
- **INV-10** `src/deputy/decide.ts` is pure: it imports only `src/contract.ts`. check: depcruise:decide-is-pure
- **INV-11** `@anthropic-ai/sdk` only in `judge`. check: depcruise:model-only-in-judge
- **INV-20** Agent SDK only in `runner`, `eval/run.ts` and `tools/probe/`. check: depcruise:agent-sdk-only-in-runner

## Mandatory right away, the check appears with the code

Breaking them is not allowed already now, the reviewer rejects. Once a check appears, the lead moves the line up in the
`check:` format.

- INV-12 (M0) An answer is valid only for its own `toolUseId`. Check: `src/runner/server.test.ts`
- INV-13 (M0) Without `--include` the import reads nothing. Check: `tools/import-cards.test.ts`
- INV-14 (M0) A decision record is not deleted, the outcome is written once. Check: `src/deputy/db.test.ts`
- INV-15 (M1) `deny` without an existing card is impossible, a card does not allow `irreversible`, a foreign `cardId` does not affect the result. Check: `src/deputy/decide.test.ts`
- INV-16 (M1) A failure never turns into an approval. Check: `src/deputy/judge.test.ts`, `src/runner/server.test.ts`
- INV-17 (M1) Claude's arguments do not go into the request to the decision model. Check: `src/deputy/judge.test.ts`
- INV-18 (M1) Everything that touches `/opt/deputy` and Claude settings is `irreversible`; only reading the project's own `.claude` is not a decision (ADR-0031). On reading the rest Claude gets a refusal without `held` (ADR-0032). Check: `src/runner/watch.test.ts`, `src/runner/server.test.ts`
- INV-19 (M4) Only nights with `public = 1` go outside, and only through `src/redact.ts`. Check: `src/deputy/server.test.ts`
