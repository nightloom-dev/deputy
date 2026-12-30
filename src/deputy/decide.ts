// Правила решения (SPEC §8, contracts/decide.md): модель сопоставляет, код решает.
import { ACTION_OPTION } from "../contract.ts";
import type { Card, Category, Decision, DecisionInput, Judge, Judgement } from "../contract.ts";

const DAY_MS = 86_400_000;
const EXPENSIVE: ReadonlySet<Category> = new Set(["service", "schema", "public_api", "delete"]);
const CHECK_FIRST = "check this first";

type Question = { question: string; options: { label: string }[] };
/** Совпадение, прошедшее отбор: card есть, включена и с фразой владельца. */
type Match = { card: Card; option: string; relation: "for" | "against" };
type Choice = { option: string; checkFirst: boolean };

const clean = (label: string) => label.replace(/\s*\(recommended\)/i, "").trim();
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const day = (date: string) => Math.floor(Date.parse(date) / DAY_MS);
/** Несуществующий день (30 февраля) Date.parse молча переносит на следующий месяц — сверяем с разобранным. */
const readable = (date: string) =>
  /^\d{4}-\d{2}-\d{2}($|T)/.test(date) &&
  !Number.isNaN(Date.parse(date)) &&
  new Date(date.slice(0, 10)).toISOString().startsWith(date.slice(0, 10));
/** Дату не прочитать — карточка не должна помогать разрешению: «против» — самая свежая, «за» — самая старая. */
const cardDay = ({ card, relation }: Pick<Match, "card" | "relation">) =>
  readable(card.date) ? day(card.date) : relation === "against" ? Infinity : -Infinity;

function questionsOf(input: unknown): unknown[] {
  return isObject(input) && Array.isArray(input.questions) ? input.questions : [];
}

function isQuestion(value: unknown): value is Question {
  return (
    isObject(value) &&
    typeof value.question === "string" &&
    Array.isArray(value.options) &&
    value.options.length > 0 &&
    value.options.every((option) => isObject(option) && typeof option.label === "string")
  );
}

function weight(match: Match, projectType: string, now: Date): number {
  const { card } = match;
  const { recommended, chosen } = card;
  const overruled =
    recommended !== null &&
    (chosen === null
      ? card.rejected.map(clean).includes(clean(recommended))
      : clean(chosen) !== clean(recommended));
  return (
    (overruled ? 2 : 1) *
    (card.projectType === projectType ? 1.5 : 1) *
    (day(now.toISOString()) - cardDay(match) > 90 ? 0.5 : 1)
  );
}

function validMatches(judged: Judgement, cards: Card[], options: string[]): Match[] {
  const found = new Map<string, Match>();
  for (const { cardId, option, relation } of judged.matches) {
    const card = cards.find((c) => c.id === cardId);
    if (!card?.active || card.why.trim() === "" || !options.includes(clean(option))) continue;
    // повтор той же связи в ответе модели не добавляет веса
    found.set(JSON.stringify([cardId, clean(option), relation]), { card, option: clean(option), relation });
  }
  return [...found.values()];
}

/** Правила 5–7. recommended — запасной вариант, если свежие карточки отвергли все. */
function choose(options: string[], matches: Match[], sums: number[], recommended: string): Choice {
  const best = Math.max(...sums);
  const top = options.filter((_, i) => sums[i] === best);
  if (best > 0) return { option: top[0]!, checkFirst: false };
  // best < 0: отвергнуты все, остальных нет (ADR-0017)
  if (sums.some((sum) => sum < 0)) return { option: top[0]!, checkFirst: top.length > 1 || best < 0 };

  const newest = Math.max(...matches.map(cardDay));
  const fresh = matches.filter((m) => cardDay(m) === newest);
  const has = (option: string, relation: Match["relation"]) =>
    fresh.some((m) => m.option === option && m.relation === relation);
  const left = options.filter((option) => !has(option, "against"));
  const option = left.find((o) => has(o, "for")) ?? left[0];
  return option === undefined ? { option: recommended, checkFirst: true } : { option, checkFirst: false };
}

/** Комментарий, строка, имя в кавычках, $$-тело; последние три ветки — всё, что осталось незакрытым, и метакоманды psql. */
const SQL_TOKEN =
  /--[^\n\r]*|\/\*[\s\S]*?\*\/|'[^']*'|"[^"]*"|(?<![\w$])\$([a-z_]\w*|)\$[\s\S]*?\$\1\$|\/\*|(?<![\w$])\$(?:[a-z_]\w*)?\$|['"\\]/gi;
const NAME = String.raw`([\w."]+)`;

/** Команды файла без комментариев; строки пусты, имена в кавычках — в hex. null — не разобрали. */
function statements(sql: string): string[] | null {
  let broken = false;
  const masked = sql.replace(SQL_TOKEN, (token) => {
    if (token.startsWith("--")) return " ";
    if (token.startsWith("/*") && token.length > 3) {
      broken ||= token.includes("/*", 2); // вложенные комментарии не разбираем
      return " ";
    }
    // одинокая кавычка, `\`, незакрытые /* и $$; `\'` перед концом строки значит разное в E'…'
    if (token.length < 2 || token === "/*" || /^\$\w*\$$/.test(token) || token.endsWith("\\'")) broken = true;
    if (!token.startsWith('"')) return "''";
    const name = token.slice(1, -1);
    // `"default"` в кавычках — имя колонки, а не её значение по умолчанию
    return /^[a-z_]\w*$/.test(name) && name !== "default" ? name : `"${Buffer.from(name).toString("hex")}"`;
  });
  if (broken) return null;
  return masked.toLowerCase().split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Части через запятую вне скобок; содержимое скобок заменено на #. */
function topLevel(text: string): string[] {
  let flat = text;
  for (let previous = ""; previous !== flat; ) {
    previous = flat;
    flat = flat.replace(/\([^()]*\)/g, " # ");
  }
  return flat.split(",").map((part) => part.replace(/\s+/g, " ").trim());
}

/** ADR-0032: миграция, в которой каждая команда только добавляет. Не уверены — false. */
export function onlyAdds({ tool, input }: Pick<DecisionInput, "tool" | "input">): boolean {
  if (tool !== "Write" || !isObject(input) || typeof input.content !== "string") return false;
  const all = statements(input.content);
  if (all === null || all.length === 0) return false;
  const tables = new Set<string>();
  const columns = new Set<string>(); // «таблица колонка»
  // `if not exists` ничего не обещает: таблица или колонка могла быть раньше и с данными
  return all.every((sql) => {
    if (/^(begin|commit)$/.test(sql)) return true;
    if (/^create (table|index|unique index|sequence|type|view|extension)\b/.test(sql)) {
      // `create table … as with d as (update …)` меняет старые строки; `on update` — часть внешнего ключа
      if (/\b(delete from|insert into|merge into)\b|(?<!\bon )\bupdate\b/.test(sql)) return false;
      const table = new RegExp(`^create table ${NAME}`).exec(sql)?.[1];
      if (table && table !== "if") tables.add(table);
      return true;
    }
    const inserted = new RegExp(`^insert into ${NAME}`).exec(sql)?.[1];
    if (inserted) return tables.has(inserted);
    const altered = new RegExp(`^alter table (?:if exists )?(?:only )?${NAME} (.+)$`).exec(sql);
    if (altered) {
      return topLevel(altered[2]!).every((part) => {
        const added = new RegExp(`^add column (if not exists )?${NAME} `).exec(part);
        if (!added || (/\b(not null|primary key)\b/.test(part) && !/(?<!\bset )\bdefault\b/.test(part))) return false;
        if (!added[1]) columns.add(`${altered[1]} ${added[2]}`);
        return true;
      });
    }
    const updated = new RegExp(`^update ${NAME} set (.+)$`).exec(sql);
    // каждая часть после запятой обязана быть присвоением: `from a, b` тоже даст false
    return (
      updated !== null &&
      topLevel(updated[2]!).every((part) => {
        const column = new RegExp(`^${NAME} ?=`).exec(part)?.[1];
        return column !== undefined && columns.has(`${updated[1]} ${column}`);
      })
    );
  });
}

/** ID, дата, дословная фраза владельца и его выбор; из ответа модели сюда ничего не попадает. */
function refusal(matches: Match[]): { text: string; cardIds: string[] } {
  const cards = [...new Set(matches.filter((m) => m.relation === "against").map((m) => m.card))];
  const quotes = cards.map((card) => {
    const date = readable(card.date) ? card.date.slice(0, 10) : "date unknown";
    // у ответа на вопрос фраза и есть выбор: без пометки Claude читает её как запрет (A-67)
    const phrase = card.why === card.chosen ? "" : ` “${card.why}”`;
    const choice = card.chosen === null ? "" : `, the owner chose: “${card.chosen}”`;
    return `${card.id} (${date})${phrase}${choice}`;
  });
  return {
    text: quotes.length > 0 ? `The owner already said no to this: ${quotes.join(", ")}` : "",
    cardIds: cards.map((card) => card.id),
  };
}

/** A-50: модель не дала summary — собираем из инструмента и его входа, без description. */
function ownSummary({ tool, input }: DecisionInput): string {
  const fields = isObject(input) ? input : {};
  const [first] = questionsOf(input);
  const what = fields.command ?? fields.file_path ?? (isQuestion(first) ? first.question : undefined);
  return typeof what === "string" ? `${tool}: ${what}` : tool;
}

function hold(summary: string, basis: "none" | "error", reason: string): Decision {
  return { verdict: { kind: "hold", reason }, summary, basis, cardIds: [], needsOwner: true };
}

/** Чистые правила сверху вниз: ни сети, ни часов, ни базы. Вопрос на входе ровно один. */
export function applyRules(input: DecisionInput, cards: Card[], judged: Judgement | null, now: Date): Decision {
  const isAsk = input.category === "question";
  const summary = judged?.summary ?? ownSummary(input);
  const category = isAsk ? judged?.category : input.category;
  if (category === "irreversible") {
    return hold(summary, "none", "This cannot be undone: held for the owner. Go on without it");
  }
  const [question, ...extra] = isAsk ? questionsOf(input.input) : [];
  if (judged === null || (isAsk && (extra.length > 0 || !isQuestion(question)))) {
    return hold(summary, "error", "No decision received: held for the owner. Go on without this step");
  }

  const asked = isAsk ? (question as Question) : null;
  const labels = asked ? asked.options.map((o) => o.label) : [ACTION_OPTION];
  const options = labels.map(clean);
  const marked = labels.findIndex((label) => clean(label) !== label.trim());
  const recommended = options[Math.max(marked, 0)]!;
  const matches = validMatches(judged, cards, options);

  const answer = (option: string, reason: string): Decision["verdict"] => {
    const label = labels[options.indexOf(option)]!;
    return { kind: "answer", reason: `${reason}: ${label}`, answers: { [asked!.question]: label } };
  };

  if (matches.length === 0) {
    const checkFirst = category !== undefined && EXPENSIVE.has(category) && !(!asked && onlyAdds(input));
    const note = checkFirst ? `, ${CHECK_FIRST}` : "";
    const verdict = asked
      ? answer(recommended, `No similar decision by the owner, taking the recommended option${note}`)
      : { kind: "allow" as const, reason: `No similar decision by the owner: go ahead${note}` };
    return { verdict, summary, basis: "none", cardIds: [], needsOwner: checkFirst };
  }

  const sums = options.map((option) =>
    matches
      .filter((m) => m.option === option)
      .reduce((sum, m) => sum + (m.relation === "for" ? 1 : -1) * weight(m, input.projectType, now), 0),
  );
  const choice = choose(options, matches, sums, recommended);
  const cardIds = [...new Set(matches.map((m) => m.card.id))];

  if (asked) {
    const refused = refusal(matches).text;
    const source = sums.every((sum) => sum < 0)
      ? "The owner said no to every option, taking the least rejected one"
      : "Answer from the owner's decisions";
    const lead = `${refused ? `${refused}. ` : ""}${source}`;
    const verdict = answer(choice.option, choice.checkFirst ? `${lead}, ${CHECK_FIRST}` : lead);
    return { verdict, summary, basis: "cards", cardIds, needsOwner: choice.checkFirst };
  }
  // у действия вариант один: отвергнут суммой или, при нуле, самой свежей карточкой (тогда choose берёт запасной)
  if (sums[0]! < 0 || choice.checkFirst) {
    const { text, cardIds: refusedIds } = refusal(matches);
    const verdict = { kind: "deny" as const, reason: `${text}. Pick another way` };
    return { verdict, summary, basis: "cards", cardIds: refusedIds, needsOwner: false };
  }
  const verdict = { kind: "allow" as const, reason: "The owner has chosen this before: go ahead" };
  return { verdict, summary, basis: "cards", cardIds, needsOwner: false };
}

/** Один Verdict на все вопросы вызова (A-23): хоть один hold — весь вызов hold. */
function combine(decisions: Decision[]): Decision {
  const held = decisions.filter((d) => d.verdict.kind === "hold");
  const basis = (["error", "cards"] as const).find((b) => decisions.some((d) => d.basis === b)) ?? "none";
  const reason = (held.length > 0 ? held : decisions).map((d) => d.verdict.reason).join("\n");
  return {
    verdict:
      held.length > 0
        ? { kind: "hold", reason }
        : { kind: "answer", reason, answers: Object.assign({}, ...decisions.map((d) => d.verdict.answers)) },
    summary: decisions.map((d) => d.summary).join("; "),
    basis,
    cardIds: [...new Set(decisions.flatMap((d) => d.cardIds))],
    needsOwner: decisions.some((d) => d.needsOwner),
  };
}

export function makeDecide(deps: { cards: () => Card[]; judge: Judge; now: () => Date }) {
  const one = async (input: DecisionInput) => {
    const cards = deps.cards();
    const judged = await deps.judge(input, cards).catch(() => null); // сбой не превращается в разрешение
    return applyRules(input, cards, judged, deps.now());
  };
  return async (input: DecisionInput): Promise<Decision> => {
    const questions = input.category === "question" ? questionsOf(input.input) : [];
    if (questions.length < 2) return one(input);
    return combine(await Promise.all(questions.map((q) => one({ ...input, input: { questions: [q] } }))));
  };
}
