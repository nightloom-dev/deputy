# Пост и заявка

Для H-17. Черновики на английском (A-47, Q-11). Текст в `[скобках]` подставить. Отправляет человек.

## Описание для заявки

> Deputy is an agent on a Fly.io Sprite that stands in for us while Claude Code works overnight. It blocks changes we have
> refused before, quoting the refusal, and answers Claude's questions from our past decisions. In the morning we can redo a
> decision from the point where it was made, in a forked Sprite with its own database.

Короче, если поле маленькое:

> Deputy stands in for us while Claude Code works overnight: it blocks what we've refused before, answers from our past
> decisions, and lets us redo a decision in a forked Sprite.

## Пост

X, до 280 знаков вместе со ссылкой; видео на 20 секунд прикрепить файлом:

> Claude Code works while we sleep. Our deputy says no for us.
>
> It lives on a @flydotio Sprite. Claude wants a phone-number library, Deputy quotes us: "Write it yourself, no
> dependency." Claude does.
>
> Disagree in the morning? Redo it from that decision.
>
> [ссылка на демо]

LinkedIn, Bluesky или Reddit, если X не подходит (в Bluesky лимит 300 знаков — брать текст выше). К минутному видео:

> We let Claude Code work overnight. The problem was never the questions it asked, it was the decisions it didn't ask about.
>
> So we built Deputy for Hack-mas by @flydotio. It runs on its own Sprite, next to the one Claude works on. When Claude
> tries to add a service, change the schema or delete code, Deputy pauses it and checks our past decisions. If we've refused
> that before, Claude gets a no with our own words attached. Anything irreversible waits for us.
>
> In the morning we read one page. If we disagree, we press Redo: the Sprite is forked from the checkpoint taken at that
> decision, and both versions run side by side, each with its own database.
>
> The fork in the video was prepared in advance.
>
> Demo: [ссылка] Code: [ссылка]

Тег обязателен: `@flydotio`. Там, где у Fly.io другое имя, упоминаем его и всё равно пишем `@flydotio` текстом.

## Поля формы

Поля прошлого хакатона (hackathon §7). Новую форму сверить перед отправкой.

| Поле | Что писать |
| --- | --- |
| Имя, email, email аккаунта Fly.io | своё, в репозиторий не записывать |
| Название агента | Deputy |
| Что он делает | описание выше |
| Коннекторы | Claude: модель сопоставляет действие с прошлыми решениями, на нём же работает Claude Code. Ключей на Sprites нет |
| Код | [ссылка на репозиторий] |
| Демо | [адрес публичной страницы] |
| Пост | [ссылка] |
| Комментарий судьям | текст ниже |

> Start with the public page: it has the log of a real night, and you can run one of five prepared calls without signing in.
> The model only matches an action to past decisions; plain code picks the verdict, and a failure never turns into a yes.
> Deputy guards against choices we wouldn't make, not against a malicious agent.

## Перед отправкой

1. Верно ли каждое утверждение на день подачи. `/try` не успели — убрать фразу про five prepared calls. Есть
   таблица сравнения — добавить «The README compares four modes, including the results that don't favor Deputy.» Ночь не
   опубликована — нет фразы про её лог. Переделка на стенде не прошла (H-11) — убрать её из описания, поста и видео.
2. Правила перечитаны: дедлайн, ограничения по странам (hackathon §2). Заявок может быть несколько, на каждый проект своя.
3. Репозиторий, демо, видео и пост открываются в режиме инкогнито.
4. В `git log` нет кода раньше 26 декабря.
5. Порядок: видео → пост → заявка со ссылкой на пост.
