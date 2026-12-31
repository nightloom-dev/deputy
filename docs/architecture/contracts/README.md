# Contracts between modules

Types, routes and functions that modules exchange. A file is named after the supplier module: `hydrate` inserts the
whole contract of its module for the worker, the lead names the contracts of other modules in `read:` with an anchor:
`docs/architecture/contracts/runner.md#Contract`.

- `common.md`: `Category`, `Rules`, `Verdict`. Almost everyone needs it.
- `runner.md`: `RunRequest`, `RunnerEvent` and the HTTP service on `work`.
- `decide.md`: `DecisionInput`, `Decision`, rules. `judge.md`: the model answer.
- `cards.md`: `Card`, import, secret redaction. `db.md`: tables and statuses.
- `sprites.md`: checkpoint, fork, delete. `web.md`: page routes.
- `eval.md`: `results.json`.

`watch`, `drift`, `night`, `provision`, `tasks` and `demo` have no contract of their own: one module or nobody calls
them.

**In code there is one contract, `src/contract.ts`**: `zod` schemas and types from them (ADR-0015). The blocks from SPEC
§5, §8 and §9 are here word for word, additions are marked “ADR-0015”. The contract was frozen on 26 Dec: a change =
ADR + tasks for the owners of the affected modules. Document and code diverge: the code is right, a `decision` goes to
the lead. Until another module is ready, we work against a stub.

## Stubs (SPEC §5)

The lead puts them in with the contract.

- A `decide()` that denies everything with the word `redis` and allows the rest is the first version of
  `src/deputy/decide.ts`. The common point of 26 Dec passes with it, then a `decide` module task replaces it.
- `fixtures/night.jsonl` with the events of one invented night, for `web` and `night`. It has all event types except
  `stopped`: the night ended by itself. `src/contract.test.ts` checks the schema.
