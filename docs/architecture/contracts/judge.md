# Контракт: judge

Поставщик `judge`. Потребитель: `decide`. Форма ответа модели — SPEC §8, дословно:

~~~ts
{
  summary: string;
  category: Category;     // важно для вопросов: к чему относится выбор
  matches: { cardId: string; option: string; relation: "for" | "against" }[];
}
~~~

## Имена

~~~ts
type Judgement = z.infer<typeof JudgementSchema>;  // форма выше
type Judge = (input: DecisionInput, cards: Card[]) => Promise<Judgement | null>;  // null — нет ответа после повторов
~~~

## Правила

- Для действия вариант один: «сделать» (`ACTION_OPTION`). Для вопроса — варианты, которые предложил Claude.
- Карточки: активные всех категорий — и для действия, и для вопроса (ADR-0027, расходится с SPEC §8).
- До отправки убираем `description` у `Bash`, «(Recommended)» у вариантов, любой текст Claude вокруг вызова.
- Во входе ровно один вопрос: несколько делит `makeDecide`.
- Один запрос, `messages.parse` и `zodOutputFormat`. Модель `claude-opus-5-6`, меняется переменной `DEPUTY_MODEL`.
- Не ответила или ответ не прошёл схему — две повторные попытки (SPEC §7) через 1 и 4 с, затем `null`.
- Модель ничего не разрешает и не запрещает: только сопоставляет (ADR-0007).
