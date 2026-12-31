# ADR-0002: Base toolchain of the TS profile

- Status: accepted
- Date: 2026-12-25
- Machine/author: Longhaul template (ts profile)

## Context

`scripts/verify` is the only gate of Done: build, lint, tests, e2e and architecture must be checked by the machine
the same way locally and in CI.

## Decision

- `typescript` (`tsc --noEmit`, strict) for the build; `eslint` + `@eslint/js` + `typescript-eslint` for lint.
- `dependency-cruiser` for module boundaries: `src/modules/<m>/` imports other modules only through
  `src/contracts/`; no cycles; production code does not import tests.
- `vitest` for unit/integration, `vitest list` gives the test counter for `verify:test-count`.
- `@playwright/test` for e2e by the `ACCEPTANCE.md` scenarios, files `e2e/ac-<n>.spec.ts`.
- `@types/node` for runtime types.
- Before review, deterministically (every reject costs one more worker+reviewer round): `jscpd` for duplicates in
  `src/`, `knip` for unused files, exports and dependencies (`knip.json`: entry points are module `index.ts` files and
  contracts), `gitleaks` for secrets in the branch commits (a Go binary, not an npm package: always installed in CI,
  locally without it the step is “not run”). Red only for findings in lines the branch added.
- Exceptions: a duplicate gets `/* jscpd:ignore-start */ … /* jscpd:ignore-end */` with the reason next to it; knip
  uses `ignore`/`ignoreDependencies` in `knip.json`; a false secret goes by fingerprint into `.gitleaksignore`. The lead
  edits these files, the worker only reads them.

## Consequences

- All the listed packages are in `deps.allow` with a link to this ADR; any new dependency needs a new ADR.
- Code structure: `src/contracts/`, `src/modules/<module>/`, `tests/`, `e2e/`.
