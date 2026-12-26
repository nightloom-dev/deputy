# Контракт: cards

Поставщик `cards`. Потребители: `decide`, `judge`, `db`, `web`, `eval`. SPEC §9, дословно:

~~~ts
type Card = {
  id: string;              // d-0042
  question: string;
  options: string[];
  recommended: string | null;
  chosen: string | null;   // null, если известно только, что отвергнуто
  rejected: string[];
  why: string;             // слова владельца, без пересказа
  category: Category;
  projectType: string;
  source: string;          // "session:<id>:<строка>" или "redo:<id решения>"
  date: string;
  active: boolean;
};
~~~

## Файл и отправка

- `cards.json` — массив `Card`. Отправка — `POST /cards/import` с токеном организации, команда `--push`.
- Ключ — `source`: повторный импорт не создаёт дублей (SPEC §9). Выключенная владельцем карточка при повторе не включается.
- `cards.json` в репозиторий не попадает, пока человек не решил иначе (Q-9).

## Вырезание секретов: `src/redact.ts`

~~~ts
function redact(text: string): string;  // A-31
~~~

Ключи известных форматов, JWT, PEM, пары `password=` и `token=`, почта, домашний путь. Одна функция и для импорта, и для
публичной страницы (SPEC §10).

## Уточнения

- A-21: у ответа на вопрос `why` — выбранный вариант или свой текст владельца, дословно. Без этого SPEC §8 отбросит карточку.
- `source` у импорта — `session:<tool_use_id>:<номер вопроса с 1>`, у отказа номер 1 (ADR-0020). В блоке выше — формат SPEC:
  с ним копия истории в продолженной сессии дала бы дубль.
- A-44: `projectType` берётся из параметра рядом с проектом в `--include`.
- Карточка из переделки: `source` — `redo:<id решения>`, `why` — причина владельца, остальное — из решения.
