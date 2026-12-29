// «Переделать» и две версии в отчёте на admin (SPEC §4, §10, AC-35). Отказы повторяют night.redo: кнопка не обещает лишнего.
import { z } from "zod";
import type { DecisionRecord, Run } from "../db.ts";
import { sheet } from "./board.ts";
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

/** Почему решение не переделать; undefined — можно. */
export const redoProblem = (d: DecisionRecord, run: Run): string | undefined => {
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
  ({ label }) => html`<label class="pick"><input type="${multiSelect ? "checkbox" : "radio"}" name="answer-${index}"
value="${label}"${only && !multiSelect ? html` required` : ""}> ${label}</label>`,
)}
</fieldset>`;

const confirmation = (fork: Run): Html => html`<label class="pick"><input type="checkbox" name="replaceFork" value="1" required>
<span>Удалить прошлый форк (Sprite ${fork.sprite} от ${ruDate(fork.startedAt)}): его приложение и код пропадут</span></label>`;

export function redoForm(d: DecisionRecord, lastFork?: Run): Html {
  const questions = d.category === "question" ? (asked(d.input) ?? []) : [];
  return html`<form class="redo" method="post" action="/decisions/${d.id}/redo">
<p><b>Всё, что сделано после этого решения, будет построено заново.</b> Нынешняя версия останется рядом.</p>
${questions.map((q, i) => choices(q, i, questions.length === 1))}
<label class="field">Причина <small>Вашими словами: она станет карточкой</small>
<textarea name="reason" rows="2" required></textarea></label>
${lastFork ? confirmation(lastFork) : ""}
<button>Переделать</button>
</form>`;
}

// A-38: команда из tools/probe/README.md, папка проекта — из tools/provision.sh; на стенде ещё не проверена.
const pull = (sprite: string): string =>
  `fly sprites file pull -o $FLY_ORG -s ${sprite} --recursive /home/deputyd/project ./${sprite}`;

function version(title: string, run: Run, destroyed: boolean): Html {
  const app = run.appUrl
    ? html`<a class="button" href="${run.appUrl}">Открыть приложение</a>`
    : html`<p class="soft">Адрес приложения не записан</p>`;
  const code = destroyed
    ? html`<p class="soft">Форк удалён: его заменила новая переделка</p>`
    : html`${app}<p class="soft">Забрать код:</p><pre>${pull(run.sprite)}</pre>`;
  return html`<div><h3><a href="/runs/${run.id}">${title}</a></h3>
${code}
</div>`;
}

export const versionsBlock = ({ versions, lastFork }: Forks): Html | string => {
  if (!versions) return "";
  const [original, redone] = versions;
  return sheet({ title: "Две версии" }, [html`<svg class="track" viewBox="0 0 1184 80" preserveAspectRatio="none" aria-hidden="true">
<path class="mine" vector-effect="non-scaling-stroke" d="M12 0C12 56 606 24 606 80"/>
<path class="ran" vector-effect="non-scaling-stroke" d="M12 0V80"/></svg>
<div class="versions">
${version("Исходная версия", original, false)}
${version("Переделанная версия", redone, redone.id !== lastFork?.id)}
</div>`]);
};
