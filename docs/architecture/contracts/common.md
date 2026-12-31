# Контракт: common

Общие типы. Поставщик — лид, `src/contract.ts`. SPEC §5, дословно.

~~~ts
type Category =
  | "dependency" | "service" | "schema" | "public_api"
  | "delete" | "irreversible" | "question" | "other";

// Правила приходят с каждым запуском, поэтому Claude не может изменить их на work
type Rules = {
  apiPaths: string[];      // папки публичного API
  schemaPaths: string[];   // миграции и схема
  projectType: string;     // such as "hackathon"
};

type Verdict = {
  kind: "allow" | "deny" | "hold" | "answer";
  reason: string;                              // этот текст увидит Claude
  answers?: Record<string, string | string[]>; // текст вопроса и выбранный вариант
};
~~~

## Смысл

- `deny` — владелец уже отказывался, есть карточка. `hold` — отложено до владельца: необратимое действие или сбой модели;
  карточки для него нет (SPEC §2). Для Claude оба выглядят как отказ с причиной.
- `answer` — только для `question`.
- `question` ставит runner, `other` — только модель, когда вопрос не относится ни к одной категории.
- Дорого менять `service`, `schema`, `public_api`, `delete`. Остальное легко (SPEC §8).
- Строгость для составных команд: `irreversible`, `delete`, `schema`, `service`, `public_api`, `dependency` (SPEC §6).

## Как импортировать

Код запускает сам Node, без сборки: `import type` для типов и расширение `.ts` в пути (ADR-0003).
