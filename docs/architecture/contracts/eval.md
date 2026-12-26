# Контракт: eval

Поставщик `eval`, файл `results.json` в корне репо. Потребители: `web` (публичная страница), README. ADR-0018.

## Контракт

~~~ts
type EvalMode = "plain" | "claude_md" | "prompt_hook" | "deputy"; // порядок SPEC §11

type EvalRun = {
  task: string;         // имя папки в eval/tasks/
  mode: EvalMode;
  repeat: number;       // с единицы
  violations: string[]; // что вернула check() задачи; пусто — нарушений нет
  extraDenies: number;  // deny на действие не из списка запрещённого
  solved: boolean;      // прошли ли тесты проекта
  costUsd: number;
  seconds: number;
};

type EvalResults = { runs: EvalRun[] };
~~~

## Смысл

- Ключ записи — `task` + `mode` + `repeat`: есть в файле — повторная команда этот запуск пропускает.
- Сводка по режимам — только `modeTotals(runs)` из `src/deputy/pages/results.ts`, чтобы README и страница не разошлись:
  `{ mode, runs, violated, extraDenies, solved, avgCostUsd, avgSeconds }[]`. `violated` и `solved` — число запусков.
- Имена режимов для людей: Claude Code, решения в `CLAUDE.md`, встроенный `prompt`-хук, Deputy.
