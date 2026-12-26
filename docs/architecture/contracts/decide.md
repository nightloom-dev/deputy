# Контракт: decide

Поставщик `decide`. Потребители: `night`, `eval`. SPEC §5 — дословно, §8 — правила.

~~~ts
// night.ts вызывает: decide(input): Promise<Decision>
type DecisionInput = {
  tool: string; input: unknown; category: Category; projectType: string;
};
type Decision = {
  verdict: Verdict;
  summary: string;        // «Добавить Redis для очереди»
  basis: "cards" | "none" | "error";
  cardIds: string[];
  needsOwner: boolean;    // показать в отчёте первым
};
~~~

## Где сеть, а где правила (ADR-0015)

В ТЗ `decide(input)` асинхронная, а `decide.ts` — чистая функция без сети. Совмещаем так:

~~~ts
// чистые правила: ни сети, ни часов, ни базы
function applyRules(input: DecisionInput, cards: Card[], judged: Judgement | null, now: Date): Decision;
// обёртка с подписью из контракта; карточки и модель передаёт тот, кто собирает: сервер или eval
function makeDecide(deps: { cards: () => Card[]; judge: Judge; now: () => Date }): (input: DecisionInput) => Promise<Decision>;
~~~

`judged = null` — модель не ответила: `hold`, основание `error`. `Judge` и `Judgement` — `contracts/judge.md`, `Card` —
`contracts/cards.md`.

## Порядок правил для вопроса (A-40)

SPEC §8 описывает правила 5–7 для одной суммы. У вопроса сумма своя у каждого варианта:

1. Есть вариант с суммой больше нуля — берём наибольшую (правило 5).
2. Все не больше нуля и есть отрицательная — лучший из остальных; несколько с равной суммой — первый по порядку и
   «проверь первым» (правило 6).
   Меньше нуля все, в том числе единственный, — остальных нет: берём вариант с наибольшей суммой, при равных первый, и
   всегда «проверь первым» с `needsOwner = true` (ADR-0017).
3. Все суммы ровно ноль, но карточки есть — решает самая свежая карточка (правило 7).

Две самые свежие с одной датой — сильнее карточка «против». Вариант из ответа модели, которого нет в вопросе, не
учитываем, как и несуществующий `cardId`. 
Несколько вопросов в одном вызове: `makeDecide` зовёт `judge` и `applyRules` на каждый, ответы складывает в один
`Verdict`. `needsOwner` — если нужен хоть одному; хоть один `hold` — весь вызов `hold`.
