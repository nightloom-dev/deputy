// Архитектурные границы. Имена правил — это check: depcruise:<имя> в INVARIANTS.md.
// Новое правило = ADR + строка в INVARIANTS.md.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module',
      comment: 'runner и deputy — разные машины, общее только в src/contract.ts и src/redact.ts',
      severity: 'error',
      from: { path: '^src/(runner|deputy)/' },
      to: { path: '^src/(runner|deputy)/', pathNot: '^src/$1/' },
    },
    {
      name: 'contracts-are-leaves',
      comment: 'Контракт не зависит от модулей',
      severity: 'error',
      from: { path: '^src/contract\\.ts$' },
      to: { path: '^(src|tools|eval)/' },
    },
    {
      name: 'decide-is-pure',
      comment: 'Правила решения — без сети, базы и часов (INV-10)',
      severity: 'error',
      from: { path: '^src/deputy/decide\\.ts$' },
      to: { pathNot: '^src/contract\\.ts$' },
    },
    {
      name: 'agent-sdk-only-in-runner',
      comment: 'Agent SDK — только runner, eval и пробник (INV-11)',
      severity: 'error',
      from: { path: '^(src|tools|eval)/', pathNot: '^(src/runner/server|eval/run|tools/probe/)' },
      to: { path: '@anthropic-ai/claude-agent-sdk' },
    },
    {
      name: 'model-only-in-judge',
      comment: 'Клиент модели — только judge (INV-11)',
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
      comment: 'Прод-код не импортирует тесты и записанные ответы',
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
