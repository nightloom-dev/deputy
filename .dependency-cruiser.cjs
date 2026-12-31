// Architecture boundaries. Rule names are check: depcruise:<name> in INVARIANTS.md.
// A new rule = an ADR + a line in INVARIANTS.md.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module',
      comment: 'runner and deputy are different machines, they share only src/contract.ts and src/redact.ts',
      severity: 'error',
      from: { path: '^src/(runner|deputy)/' },
      to: { path: '^src/(runner|deputy)/', pathNot: '^src/$1/' },
    },
    {
      name: 'contracts-are-leaves',
      comment: 'The contract does not depend on modules',
      severity: 'error',
      from: { path: '^src/contract\\.ts$' },
      to: { path: '^(src|tools|eval)/' },
    },
    {
      name: 'decide-is-pure',
      comment: 'Decision rules: no network, database or clock (INV-10)',
      severity: 'error',
      from: { path: '^src/deputy/decide\\.ts$' },
      to: { pathNot: '^src/contract\\.ts$' },
    },
    {
      name: 'agent-sdk-only-in-runner',
      comment: 'Agent SDK: only runner, eval and the probe (INV-11)',
      severity: 'error',
      from: { path: '^(src|tools|eval)/', pathNot: '^(src/runner/server|eval/run|tools/probe/)' },
      to: { path: '@anthropic-ai/claude-agent-sdk' },
    },
    {
      name: 'model-only-in-judge',
      comment: 'Model client: only judge (INV-11)',
      severity: 'error',
      from: { path: '^(src|tools|eval)/', pathNot: '^src/deputy/judge\\.' },
      to: { path: '@anthropic-ai/sdk' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-test-imports-in-src',
      comment: 'Production code does not import tests or recorded answers',
      severity: 'error',
      from: { path: '^(src|tools|eval)/', pathNot: '\\.test\\.ts$' },
      to: { path: '(\\.test\\.ts$|^e2e/|^fixtures/)' },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
