// "Tonight" (SPEC §10, A-37): the task, Rules and NightLimits. Values are strings, exactly as the owner typed them.
import type { Run } from "../db.ts";
import { adminPage, head, notice, plate } from "./board.ts";
import { html, type Html } from "./html.ts";

export const START_FIELDS = [
  "task", "apiPaths", "schemaPaths", "projectType", "maxTurns", "maxBudgetUsd", "maxHours",
] as const;
export type StartValues = Record<(typeof START_FIELDS)[number], string>;

/** The task is always new, the rest comes from the last night. */
export const lastValues = (run: Run | undefined): StartValues => ({
  task: "",
  apiPaths: run?.rules.apiPaths.join(" ") ?? "",
  schemaPaths: run?.rules.schemaPaths.join(" ") ?? "",
  projectType: run?.rules.projectType ?? "",
  maxTurns: String(run?.limits.maxTurns ?? ""),
  maxBudgetUsd: String(run?.limits.maxBudgetUsd ?? ""),
  maxHours: String(run?.limits.maxHours ?? ""),
});

const field = (label: string, name: keyof StartValues, values: StartValues, mode = "text", hint = ""): Html =>
  html`<label class="field">${label}${hint ? html` <small>${hint}</small>` : ""}
<input name="${name}" value="${values[name]}" inputmode="${mode}"></label>`;

const rule = (word: string, color: string, text: string): Html => html`${plate(word, color)}<span>${text}</span>`;

// The browser eats the first newline after <textarea>: give it ours, not one from the owner's text.
const startForm = (values: StartValues): Html => html`<form class="form" method="post" action="/runs">
<div class="fields">
<label class="field">Task
<textarea class="board" name="task" rows="2">
${values.task}</textarea></label>
<div class="three">
${field("Hours, at most", "maxHours", values, "decimal")}
${field("Dollars, at most", "maxBudgetUsd", values, "decimal")}
${field("Turns, at most", "maxTurns", values, "numeric")}
</div>
<div class="three">
${field("Public API folders", "apiPaths", values, "text", "Separated by spaces")}
${field("Migration and schema folders", "schemaPaths", values, "text", "Separated by spaces")}
${field("Project type", "projectType", values, "text", "The same word as in your cards")}
</div>
<button>Start the night</button>
</div>
<div class="rules">
${rule("allowed", "through", "Small steps and anything you have agreed to before.")}
${rule("denied", "no", "Only what your cards say no to.")}
${rule("held", "held", "Push, deploy and publish wait for you, whatever the cards say.")}
</div>
</form>`;

/** problem: the night did not start. The reason is on top, the form below keeps what was typed. */
export const startPage = (values: StartValues, { problem, running }: { problem?: string; running?: Run } = {}): string =>
  adminPage(problem ? "The night did not start" : "Tonight", html`${head({ title: "What should Claude do tonight?" })}
${problem ? notice(problem, undefined, true) : ""}
${running ? notice("A night is already running", html`<p><a href="/runs/${running.id}">Open its report</a>. You can start a new one when it ends.</p>`) : ""}
${startForm(values)}`, { current: "/runs", running });
