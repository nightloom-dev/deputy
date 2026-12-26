# ADR-0004: node:test и раскладка ТЗ вместо раскладки шаблона

- Статус: accepted
- Дата: 2026-12-25
- Машина/автор: naezo, решение принято в ТЗ (SPEC §3, §5)

## Контекст

Шаблон настроен на vitest, `tests/`, `src/contracts/`, `src/modules/`. ТЗ требует `node:test`, тест рядом с файлом,
`src/contract.ts` и запуск `.ts` без сборки. С настройками шаблона `knip` и `depcruise` на раскладке ТЗ зелёные, но
ничего не проверяют, а `tsc` падает на импорте с `.ts` (TS5097).

## Варианты

1. Писать по шаблону: спорит с ТЗ. 2. Перенастроить проверки под ТЗ.

## Решение

Вариант 2, уточняет ADR-0002. Делает лид **первой задачей M0**, одним PR вместе с каркасом: `depcruise` и `jscpd`
падают, если каталога из их команды нет.

| Файл | Что поправить |
| --- | --- |
| `package.json` | `test`: `node --test "src/**/*.test.ts" "tools/**/*.test.ts" "eval/*.test.ts" "eval/tasks/*/check.test.ts"`; `arch`: `depcruise src tools eval …`; убрать `vitest`, добавить три зависимости |
| `.longhaul/verify.toml`, шаг `test` | `fast = true` вместо `npx vitest run … $LONGHAUL_PATHS` |
| там же, `[test_count]` | команда под таблицей |
| там же, `worker_protected` | `src/contracts/` → `src/contract.ts`; убрать `vitest.config.ts`; добавить `package.json`, `package-lock.json` |
| там же, `[process] contracts` | `["src/contract.ts"]` |
| там же, шаг `duplicates` | `jscpd … src tools eval/run.ts` |
| `tsconfig.json` | `allowImportingTsExtensions`, `verbatimModuleSyntax`, `erasableSyntaxOnly`; `include`: `src`, `tools`, `eval/*.ts`, `demo-app`, `e2e`, `*.ts` |
| `knip.json` | `entry`: `src/contract.ts`, `src/{runner,deputy}/server.ts`, `tools/*.ts`, `tools/probe/*.ts`, `eval/run.ts` и тесты; `project`: `{src,tools,eval}/**/*.ts` без `eval/tasks/`. Пока кода нет — три пакета в `ignoreDependencies` |
| `.dependency-cruiser.cjs` | `no-cross-module`: `src/runner/` ↔ `src/deputy/`; `contracts-are-leaves`: от `src/contract.ts`; `no-test-imports-in-src`: к `*.test.ts`, `e2e/`, `fixtures/`; новые `decide-is-pure` и `model-only-in-judge` (INV-10, INV-11) |
| `eslint.config.js` | в `ignores` — `eval/tasks/`: там намеренно плохой код |
| `playwright.config.ts` | `webServer` — когда появятся страницы |
| `.github/workflows/verify.yml` | для тестов ничего: Node 24 и `scripts/verify` уже есть. Postgres для `demo-app/` — в M2 |
| `.gitignore` | `cards.json` (Q-9) |
| удалить | `vitest.config.ts`, `tests/`, `src/contracts/`, строку `vitest` в `deps.allow` |

Счётчик тестов, вместо многоточия — те же четыре пути, что в `npm test`; без тестов печатает `0`:

~~~bash
node --test --test-reporter=tap … | awk '/^# tests /{print $3}'
~~~

- Playwright остаётся инструментом гейта: ширина телефона и клавиатура (SPEC §10). Остальное — `node:test`.
- `scripts/` закрыт от воркеров, поэтому скрипты ТЗ лежат в `tools/` (A-29).

## Последствия

- Инварианты: INV-6, INV-7, INV-9 начинают работать; INV-10, INV-11 — в «Действуют».
- Все файлы из таблицы воркеру закрыты: дальше их меняет только лид.
- Затронуты все модули.
