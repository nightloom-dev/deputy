# Инварианты

Формат: `- **INV-N** <правило>. check: <проверка>`, где проверка — `verify:<имя>` (встроена в scripts/verify),
`depcruise:<правило>` (.dependency-cruiser.cjs) или `test:<путь>`. `verify` краснеет на правиле без проверки.

## Действуют

- **INV-1** Ветка воркера не меняет пути модулей чужой машины (OWNERS). check: verify:owners
- **INV-2** Ветка воркера не меняет SPEC, ACCEPTANCE, verify, ADR, deps.allow, контракты, CI. check: verify:protected-paths
- **INV-3** Каждая зависимость в манифестах, включая `demo-app/` и `eval/tasks/`, есть в deps.allow со ссылкой на ADR. check: verify:deps-allowlist
- **INV-4** AGENTS.md ≤150 строк, доки в лимитах символов `[limits]`. check: verify:size-limits
- **INV-5** Число тестов не падает относительно main. check: verify:test-count
- **INV-6** `src/runner/` и `src/deputy/` не импортируют друг друга, общее — `src/contract.ts` и `src/redact.ts`. check: depcruise:no-cross-module
- **INV-7** `src/contract.ts` не зависит от модулей. check: depcruise:contracts-are-leaves
- **INV-8** Нет циклических зависимостей. check: depcruise:no-circular
- **INV-9** Прод-код не импортирует тесты и `fixtures/`. check: depcruise:no-test-imports-in-src
- **INV-10** `src/deputy/decide.ts` чистый: импортирует только `src/contract.ts`. check: depcruise:decide-is-pure
- **INV-11** `@anthropic-ai/sdk` — только в `judge`. check: depcruise:model-only-in-judge
- **INV-20** Agent SDK — только в `runner`, `eval/run.ts` и `tools/probe/`. check: depcruise:agent-sdk-only-in-runner

## Обязательны сразу, проверка появится с кодом

Нарушать нельзя уже сейчас, ревьюер отклоняет. Появилась проверка — лид переносит строку выше в формате `check:`.

- INV-12 (M0) Ответ действует только для своего `toolUseId`. Проверка: `src/runner/server.test.ts`
- INV-13 (M0) Без `--include` импорт не читает ничего. Проверка: `tools/import-cards.test.ts`
- INV-14 (M0) Запись о решении не удаляется, итог пишется один раз. Проверка: `src/deputy/db.test.ts`
- INV-15 (M1) `deny` без существующей карточки невозможен, карточка не разрешает `irreversible`, чужой `cardId` не влияет на итог. Проверка: `src/deputy/decide.test.ts`
- INV-16 (M1) Сбой никогда не превращается в разрешение. Проверка: `src/deputy/judge.test.ts`, `src/runner/server.test.ts`
- INV-17 (M1) Доводы Claude не уходят в запрос к модели решений. Проверка: `src/deputy/judge.test.ts`
- INV-18 (M1) Всё, что касается `/opt/deputy` и настроек Claude, — `irreversible`; только чтение `.claude` самого проекта — не решение (ADR-0031). На чтение остального Claude получает отказ без `held` (ADR-0032). Проверка: `src/runner/watch.test.ts`, `src/runner/server.test.ts`
- INV-19 (M4) Наружу выходят только ночи с `public = 1` и только через `src/redact.ts`. Проверка: `src/deputy/server.test.ts`
