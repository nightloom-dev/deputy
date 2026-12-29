// "Redo" and the two versions in the admin report (SPEC §4, §10, AC-35). Refusals mirror night.redo: the button never overpromises.
import { z } from "zod";
import type { DecisionRecord, Run } from "../db.ts";
import { sheet } from "./board.ts";
import { html, type Html } from "./html.ts";

/** versions: the original night and its redo; lastFork: the only live fork, whichever night it belongs to. */
export type Forks = { lastFork?: Run; versions?: [original: Run, redone: Run] };

const AskedSchema = z.object({
  question: z.string(),
  multiSelect: z.boolean().optional(),
  options: z.array(z.object({ label: z.string() })).min(1),
});
const InputSchema = z.object({ questions: z.array(AskedSchema).min(1) });

export type Asked = z.infer<typeof AskedSchema>;

/** Questions of the call; undefined: the input has another shape and gives no answer options. */
export const asked = (input: unknown): Asked[] | undefined => InputSchema.safeParse(input).data?.questions;

/** Why the decision cannot be redone; undefined: it can. */
export const redoProblem = (d: DecisionRecord, run: Run): string | undefined => {
  if (run.parentRunId) return "this is already a redo, go back to the decision in the original night";
  if (d.status === "pending") return "there is no decision yet";
  if (!d.checkpointId) return `there is no checkpoint: ${d.checkpointError ?? "the action was held without a pause"}`;
  if (!run.sessionId || !d.toolUseId || !d.verdict || d.status !== "decided") return "there is no decision yet";
  if (d.category === "question" && !asked(d.input)) return "the question was saved without answer options";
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
<span>Delete the previous fork (Sprite ${fork.sprite}, ${fork.startedAt.slice(0, 10)}): its app and code will be lost</span></label>`;

export function redoForm(d: DecisionRecord, lastFork?: Run): Html {
  const questions = d.category === "question" ? (asked(d.input) ?? []) : [];
  return html`<form class="redo" method="post" action="/decisions/${d.id}/redo">
<p><b>Everything done after this decision will be built again.</b> The current version stays next to the new one.</p>
${questions.map((q, i) => choices(q, i, questions.length === 1))}
<label class="field">Reason <small>In your own words: it becomes a card</small>
<textarea name="reason" rows="2" required></textarea></label>
${lastFork ? confirmation(lastFork) : ""}
<button>Redo</button>
</form>`;
}

// A-38: the command is from tools/probe/README.md, the project folder from tools/provision.sh; not yet tried on the stand.
const pull = (sprite: string): string =>
  `fly sprites file pull -o $FLY_ORG -s ${sprite} --recursive /home/deputyd/project ./${sprite}`;

function version(title: string, run: Run, destroyed: boolean): Html {
  const app = run.appUrl
    ? html`<a class="button" href="${run.appUrl}">Open the app</a>`
    : html`<p class="soft">The app address was not saved</p>`;
  const code = destroyed
    ? html`<p class="soft">The fork was deleted: a newer redo replaced it</p>`
    : html`${app}<p class="soft">Get the code:</p><pre>${pull(run.sprite)}</pre>`;
  return html`<div><h3><a href="/runs/${run.id}">${title}</a></h3>
${code}
</div>`;
}

export const versionsBlock = ({ versions, lastFork }: Forks): Html | string => {
  if (!versions) return "";
  const [original, redone] = versions;
  return sheet({ title: "Two versions" }, [html`<svg class="track" viewBox="0 0 1184 80" preserveAspectRatio="none" aria-hidden="true">
<path class="mine" vector-effect="non-scaling-stroke" d="M12 0C12 56 606 24 606 80"/>
<path class="ran" vector-effect="non-scaling-stroke" d="M12 0V80"/></svg>
<div class="versions">
${version("Original version", original, false)}
${version("Redone version", redone, redone.id !== lastFork?.id)}
</div>`]);
};
