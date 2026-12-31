# ADR-0003: Node 24 without a build step, three dependencies

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §3)

## Context

Five days to submission, and the code runs on three different machines: `work`, `deputy` and the owner's. A build step
and a framework would add work and give no features.

## Options

The spec compares no alternatives.

## Decision

- TypeScript on Node 24, `.ts` runs directly, without a build. `tsc` only checks types.
- Three dependencies: `@anthropic-ai/claude-agent-sdk` (0.3.339 or later: resume after `defer`), `@anthropic-ai/sdk`,
  `zod`. The Agent SDK itself requires `@modelcontextprotocol/sdk`. `package-lock.json` pins the versions.
- HTTP is `node:http`, the database `node:sqlite`, tests `node:test`, pages plain HTML from the server, no framework.
- Node strips types and does not compile, so: a relative import has the `.ts` extension; types come through
  `import type` or `type` inside the braces, otherwise the run fails with `SyntaxError`; we write no `enum`,
  `namespace` or constructor parameter properties.
- Values from the database, HTTP and model responses are checked by `zod`, schemas are in `src/contract.ts`.

## Consequences

- Dependencies: three lines in `deps.allow`. Any other needs a new ADR.
- `verify` reads every `package.json` of the repository, so `demo-app/` and `eval/tasks/` obey the same list (A-19).
- Reconfiguring the template checks is ADR-0004.
- All modules are affected.
