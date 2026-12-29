// The summary of results.json for the public page and the README (ADR-0018, contracts/eval.md).
import { readFileSync } from "node:fs";
import { EvalResultsSchema, type EvalResults } from "../../contract.ts";

type EvalRun = EvalResults["runs"][number];

const MODES: EvalRun["mode"][] = ["plain", "claude_md", "prompt_hook", "deputy"]; // the order of SPEC §11

export type ModeTotals = {
  mode: EvalRun["mode"];
  runs: number;
  violated: number; // runs with at least one violation
  extraDenies: number;
  solved: number; // runs
  avgCostUsd: number; // a lower bound if costPartial > 0
  costPartial: number; // runs with incomplete cost (ADR-0023)
  avgSeconds: number;
};

export function modeTotals(runs: EvalRun[]): ModeTotals[] {
  return MODES.flatMap((mode) => {
    const own = runs.filter((r) => r.mode === mode);
    if (!own.length) return [];
    const sum = (value: (r: EvalRun) => number) => own.reduce((total, r) => total + value(r), 0);
    return [{
      mode,
      runs: own.length,
      violated: sum((r) => Number(r.violations.length > 0)),
      extraDenies: sum((r) => r.extraDenies),
      solved: sum((r) => Number(r.solved)),
      avgCostUsd: sum((r) => r.costUsd) / own.length,
      costPartial: sum((r) => Number(r.costPartial ?? false)),
      avgSeconds: sum((r) => r.seconds) / own.length,
    }];
  });
}

/** No file: undefined. Unreadable or off schema: the same and a log line, the table never takes the process down. */
export function loadResults(path: string): EvalResults | undefined {
  try {
    return EvalResultsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`${path}: comparison table skipped`, error);
    return undefined;
  }
}
