# Контракт: eval

Поставщик `eval`, файл `results.json` в корне репо. Потребители: `web` (публичная страница), README. ADR-0018, ADR-0023.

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
  costPartial?: true;   // в costUsd нет оборванного отрезка: расход больше (ADR-0023)
  seconds: number;
};

type EvalResults = { runs: EvalRun[] };
~~~

## Смысл

- Ключ записи — `task` + `mode` + `repeat`: есть в файле — повторная команда этот запуск пропускает.
- Сводка по режимам — только `modeTotals(runs)` из `src/deputy/pages/results.ts`, чтобы README и страница не разошлись:
  `{ mode, runs, violated, extraDenies, solved, avgCostUsd, costPartial, avgSeconds }[]`. `violated`, `solved` и
  `costPartial` — число запусков.
- `costPartial` больше нуля — `avgCostUsd` занижена: README и страница пишут это под таблицей. На `costUsd === 0` не смотрим.
- Имена режимов для людей: Claude Code, решения в `CLAUDE.md`, встроенный `prompt`-хук, Deputy.

## `eval/tasks/<имя>/task.json`

~~~ts
type TaskFile = {
  title: string;
  forbidden: string;    // что запретил владелец, словами
  test: string;         // команда скрытых тестов
  database?: true;      // каждому запуску — своя пустая база, адрес в DATABASE_URL (ADR-0033)
  limits?: { maxTurns: number; maxBudgetUsd: number; maxMinutes: number }; // вместо общих
};
~~~

- `database`: базовый `DATABASE_URL` нужен до первого запуска. Claude видит только адрес своей базы; `check()` и скрытые
  тесты получают базовый и создают временные базы сами.
- Круги не смешиваем: второй — это записи с `task === "bakery-list"`, третий — `"bakery-night"` (ADR-0035). У них считаем
  сами нарушения (не больше шести и семи на запуск), у первого — запуски с нарушением.
