# ADR-0004: node:test and the spec layout instead of the template layout

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §3, §5)

## Context

The template is set up for vitest, `tests/`, `src/contracts/`, `src/modules/`. The spec requires `node:test`, a test
next to its file, `src/contract.ts` and running `.ts` without a build. With the template settings `knip` and
`depcruise` are green on the spec layout but check nothing, and `tsc` fails on an import with `.ts` (TS5097).

## Options

1. Write by the template: contradicts the spec. 2. Reconfigure the checks for the spec.

## Decision

Option 2, refines ADR-0002. The lead does it as the **first task of M0**, in one PR with the skeleton: `depcruise` and
`jscpd` fail if a directory in their command does not exist.

| File | What to change |
| --- | --- |
| `package.json` | `test`: `node --test "src/**/*.test.ts" "tools/**/*.test.ts" "eval/*.test.ts" "eval/tasks/*/check.test.ts"`; `arch`: `depcruise src tools eval …`; remove `vitest`, add three dependencies |
| `.longhaul/verify.toml`, step `test` | `fast = true` instead of `npx vitest run … $LONGHAUL_PATHS` |
| same file, `[test_count]` | the command below the table |
| same file, `worker_protected` | `src/contracts/` → `src/contract.ts`; remove `vitest.config.ts`; add `package.json`, `package-lock.json` |
| same file, `[process] contracts` | `["src/contract.ts"]` |
| same file, step `duplicates` | `jscpd … src tools eval/run.ts` |
| `tsconfig.json` | `allowImportingTsExtensions`, `verbatimModuleSyntax`, `erasableSyntaxOnly`; `include`: `src`, `tools`, `eval/*.ts`, `demo-app`, `e2e`, `*.ts` |
| `knip.json` | `entry`: `src/contract.ts`, `src/{runner,deputy}/server.ts`, `tools/*.ts`, `tools/probe/*.ts`, `eval/run.ts` and tests; `project`: `{src,tools,eval}/**/*.ts` without `eval/tasks/`. While there is no code, the three packages are in `ignoreDependencies` |
| `.dependency-cruiser.cjs` | `no-cross-module`: `src/runner/` ↔ `src/deputy/`; `contracts-are-leaves`: from `src/contract.ts`; `no-test-imports-in-src`: to `*.test.ts`, `e2e/`, `fixtures/`; new `decide-is-pure` and `model-only-in-judge` (INV-10, INV-11) |
| `eslint.config.js` | `eval/tasks/` in `ignores`: the code there is bad on purpose |
| `playwright.config.ts` | `webServer` once there are pages |
| `.github/workflows/verify.yml` | nothing for tests: Node 24 and `scripts/verify` are there. Postgres for `demo-app/` in M2 |
| `.gitignore` | `cards.json` (Q-9) |
| delete | `vitest.config.ts`, `tests/`, `src/contracts/`, the `vitest` line in `deps.allow` |

Test counter, with the same four paths as in `npm test` instead of the ellipsis; with no tests it prints `0`:

~~~bash
node --test --test-reporter=tap … | awk '/^# tests /{print $3}'
~~~

- Playwright stays a gate tool: phone width and keyboard (SPEC §10). Everything else is `node:test`.
- `scripts/` is closed to workers, so the scripts of the spec are in `tools/` (A-29).

## Consequences

- Invariants: INV-6, INV-7, INV-9 start working; INV-10, INV-11 go to the active ones.
- All files in the table are closed to the worker: from now on only the lead changes them.
- All modules are affected.
