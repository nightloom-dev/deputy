// Отчёт за ночь на admin (SPEC §10): итог одной строкой, «Проверь первым», остальные решения.
import type { Card, Verdict } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { adminPage, clock, day, facts, head, notice, row, sheet, slip, tone } from "./board.ts";
import { html, ruDate, type Html } from "./html.ts";
import { redoForm, redoProblem, versionsBlock, type Forks } from "./redo.ts";

export type Report = { run: Run; decisions: DecisionRecord[]; cards: Card[] };

const RUN_STATUS: Record<Run["status"], string> = {
  running: "Ночь идёт", done: "Готово", failed: "Ночь сорвалась", stopped: "Ночь остановлена",
};
const VERDICT: Record<Verdict["kind"], string> = {
  allow: "разрешено", deny: "запрещено", hold: "отложено", answer: "дан ответ",
};
const STOP_REASON: Record<string, string> = {
  turns: "кончились ходы", budget: "кончился бюджет", time: "вышло время", request: "остановлена по запросу",
};
const WAITING: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "дело ждёт", few: "дела ждут" };

const status = (d: DecisionRecord): string => {
  if (d.status === "slipped") return "проскочило";
  return d.verdict ? VERDICT[d.verdict.kind] : "без ответа";
};

/** Что Claude хотел сделать: команда, файл, вопрос или проскочившие файлы; иначе вход как есть. */
export function wanted(input: unknown): string {
  const { command, file_path, questions, files } = (input ?? {}) as Record<string, unknown>;
  if (typeof command === "string") return command;
  if (typeof file_path === "string") return file_path;
  if (Array.isArray(questions)) return questions.map((q) => (q as { question?: unknown } | null)?.question).join("\n");
  return Array.isArray(files) ? files.join("\n") : JSON.stringify(input);
}

// Отложенное первым (AC-5), затем проскочившее, затем всё, что ждёт глаз владельца.
const urgency = (d: DecisionRecord): number => {
  if (d.status === "held" || d.verdict?.kind === "hold") return 0;
  if (d.status === "slipped") return 1;
  return d.status === "pending" || d.needsOwner ? 2 : 3;
};

/** «Проверь первым» и остальные по порядку. */
export const split = (decisions: DecisionRecord[]): [first: DecisionRecord[], rest: DecisionRecord[]] => [
  decisions.filter((d) => urgency(d) < 3).sort((a, b) => urgency(a) - urgency(b)),
  decisions.filter((d) => urgency(d) === 3),
];

const ownerSaid = (d: DecisionRecord): Html | string => {
  if (d.ownerVerdict === "redo") return slip(d.ownerReason ?? "", { from: "Вы переделали", uses: 0 });
  return d.ownerVerdict === "agree" ? html`<span class="plate yours">Вы согласились</span>` : "";
};

function item(d: DecisionRecord, cards: Card[], run: Run, large: boolean, lastFork?: Run): Html {
  const quotes = cards.filter((c) => d.cardIds?.includes(c.id)).map((c) => slip(c.why, { from: `${c.id}, ${ruDate(c.date)}` }));
  const reason = d.verdict ? html`<p>Заместитель: ${d.verdict.reason}</p>` : "";
  // Без названия от модели строку называет сама команда.
  const title = d.status === "slipped" ? "Файлы изменены без решения" : (d.summary ?? wanted(d.input));
  const command = title === wanted(d.input) ? "" : html`<pre>${wanted(d.input)}</pre>`;
  const agree = d.ownerVerdict === null && d.status !== "pending"
    ? html`<form method="post" action="/decisions/${d.id}/agree"><button>Согласен</button></form>`
    : "";
  const problem = redoProblem(d, run);
  const refusal = html`<button class="quiet" disabled>Переделать</button> <small>Нельзя: ${problem ?? ""}</small>`;
  const base = {
    id: `d-${d.id}`, when: clock(d.createdAt), word: status(d), tone: tone(d), open: "Подробнее", title,
  };
  const redo = d.status === "slipped" ? "" : problem ? html`<p>${refusal}</p>` : redoForm(d, lastFork);
  if (!large) {
    return row({
      ...base,
      aside: quotes.length ? quotes : reason,
      note: ownerSaid(d),
      more: [command, quotes.length ? reason : "", agree, redo],
    });
  }
  // «Переделать» здесь — часть строки: нажатие на строку раскрывает форму.
  const open = html`<span class="button quiet" aria-hidden="true">Переделать</span>`;
  return row({
    ...base, large,
    note: [command, reason, ...quotes],
    actions: [agree || ownerSaid(d), d.status === "slipped" ? "" : problem ? refusal : open],
    ...(!problem && { more: redo }),
  });
}

const publication = (run: Run): Html => {
  const file = html`<a href="/runs/${run.id}/translations.json" download="translations.json">Файл переводов для публичной страницы</a>`;
  return run.public
    ? notice("Ночь открыта на публичной странице", file)
    : notice("Эту ночь видите только вы", html`${file}
<form method="post" action="/runs/${run.id}/publish"><button class="quiet">Показать на публичной странице</button></form>`);
};

function body({ run, decisions, cards, lastFork, versions }: Report & Forks): Html {
  const count = (test: (d: DecisionRecord) => boolean) => decisions.filter(test).length;
  const slipped = count((d) => d.status === "slipped");
  const total = [
    `Решений: ${count((d) => d.status === "decided")}`,
    `запретов: ${count((d) => d.verdict?.kind === "deny")}`,
    `отложено: ${count((d) => d.verdict?.kind === "hold")}`,
    ...(slipped ? [`проскочило: ${slipped}`] : []),
    `ночь стоила $${run.costUsd.toFixed(2)}`,
  ].join(", ");
  const stop = run.stopReason ? ` Причина остановки: ${STOP_REASON[run.stopReason] ?? run.stopReason}.` : "";
  const [first, rest] = split(decisions);
  const waiting = first.filter((d) => d.ownerVerdict === null && d.status !== "pending").length;
  const calls = waiting
    ? ` ${waiting}\u00a0${WAITING[new Intl.PluralRules("ru").select(waiting)] ?? "дел ждут"} вас.`
    : run.status === "done" ? " От вас ничего не нужно." : "";
  return html`${head({
    when: day(run.startedAt, "ru"),
    title: `${RUN_STATUS[run.status]}.${stop}${calls}`,
    lead: `Задача: ${run.task}`,
    total,
    aside: facts(run, { ran: "Шла", cost: "Стоила", hours: "Часов", of: "из" }),
  })}
${sheet({ title: "Проверь первым", wait: waiting > 0 }, first.map((d) => item(d, cards, run, true, lastFork)))}
${sheet({ title: "Остальные решения" }, rest.map((d) => item(d, cards, run, false, lastFork)))}
${versionsBlock({ versions, lastFork })}
${publication(run)}`;
}

export const reportPage = (report: (Report & Forks) | undefined, running?: Run): string =>
  adminPage("Отчёт за ночь", report ? body(report) : head({
    title: "Ночей ещё не было.",
    lead: html`<p>Дайте Claude задачу на ночь, а утром здесь будет отчёт.</p><a class="button" href="/runs">Начать ночь</a>`,
  }), { current: "/", running });
