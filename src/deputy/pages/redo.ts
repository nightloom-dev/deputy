// «Переделать» и две версии в отчёте на admin (SPEC §4, §10, AC-35). Отказы повторяют night.redo: кнопка не обещает лишнего.
import { z } from "zod";
import type { DecisionRecord, Run } from "../db.ts";
import { html, ruDate, type Html } from "./html.ts";

/** versions — исходная ночь и её переделка; lastFork — единственный живой форк, чьей бы ночи он ни был. */
export type Forks = { lastFork?: Run; versions?: [original: Run, redone: Run] };

const AskedSchema = z.object({
  question: z.string(),
  multiSelect: z.boolean().optional(),
  options: z.array(z.object({ label: z.string() })).min(1),
});
const InputSchema = z.object({ questions: z.array(AskedSchema).min(1) });

export type Asked = z.infer<typeof AskedSchema>;

/** Вопросы вызова; undefined — вход не той формы: вариантов ответа из него не собрать. */
export const asked = (input: unknown): Asked[] | undefined => InputSchema.safeParse(input).data?.questions;

const unavailable = (d: DecisionRecord, run: Run): string | undefined => {
  if (run.parentRunId) return "это уже переделка: переделывайте решение исходной ночи";
  if (d.status === "pending") return "решение ещё не принято";
  if (!d.checkpointId) return `чекпоинта нет: ${d.checkpointError ?? "действие отложено без паузы"}`;
  if (!run.sessionId || !d.toolUseId || !d.verdict || d.status !== "decided") return "решение ещё не принято";
  if (d.category === "question" && !asked(d.input)) return "вопрос записан без вариантов ответа";
  return undefined;
};

const choices = ({ question, multiSelect, options }: Asked, index: number, only: boolean): Html => html`<fieldset>
<legend>${question}</legend>
${options.map(
  ({ label }) => html`<p><label><input type="${multiSelect ? "checkbox" : "radio"}" name="answer-${index}"
value="${label}"${only && !multiSelect ? html` required` : ""}> ${label}</label></p>`,
)}
</fieldset>`;

const confirmation = (fork: Run): Html => html`<p><label><input type="checkbox" name="replaceFork" value="1" required>
Удалить прошлый форк (Sprite ${fork.sprite} от ${ruDate(fork.startedAt)}): его приложение и код пропадут</label></p>`;

export function redoForm(d: DecisionRecord, run: Run, lastFork?: Run): Html {
  const why = unavailable(d, run);
  if (why) return html`<p><button disabled>Переделать</button> Нельзя: ${why}</p>`;
  const questions = d.category === "question" ? asked(d.input)! : [];
  return html`<details><summary>Переделать</summary>
<form method="post" action="/decisions/${d.id}/redo">
<p><strong>Всё, что сделано после этого решения, будет построено заново.</strong></p>
${questions.map((q, i) => choices(q, i, questions.length === 1))}
<p><label>Причина — она станет карточкой<br><textarea name="reason" rows="3" required></textarea></label></p>
${lastFork ? confirmation(lastFork) : ""}
<button>Переделать</button>
</form></details>`;
}

// A-38: команда из tools/probe/README.md, папка проекта — из tools/provision.sh; на стенде ещё не проверена.
const pull = (sprite: string): string =>
  `fly sprites file pull -o $FLY_ORG -s ${sprite} --recursive /home/deputyd/project ./${sprite}`;

function version(title: string, run: Run, destroyed: boolean): Html {
  const app = run.appUrl ? html`<a href="${run.appUrl}">Открыть приложение</a>` : "Адрес приложения не записан";
  const code = destroyed
    ? html`<p>Форк удалён: его заменила новая переделка</p>`
    : html`<p>${app}</p><p>Забрать код:</p><pre>${pull(run.sprite)}</pre>`;
  return html`<div><h3><a href="/runs/${run.id}">${title}</a></h3>
${code}
</div>`;
}

export const versionsBlock = ({ versions, lastFork }: Forks): Html | string => {
  if (!versions) return "";
  const [original, redone] = versions;
  return html`<section><h2>Две версии</h2><div class="versions">
${version("Исходная версия", original, false)}
${version("Переделанная версия", redone, redone.id !== lastFork?.id)}
</div></section>`;
};
