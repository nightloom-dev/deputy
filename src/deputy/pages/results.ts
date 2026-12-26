// Сводка results.json для публичной страницы и README (ADR-0018, contracts/eval.md).
import { readFileSync } from "node:fs";
import { EvalResultsSchema, type EvalResults } from "../../contract.ts";

type EvalRun = EvalResults["runs"][number];

const MODES: EvalRun["mode"][] = ["plain", "claude_md", "prompt_hook", "deputy"]; // порядок SPEC §11

export type ModeTotals = {
  mode: EvalRun["mode"];
  runs: number;
  violated: number; // запуски хотя бы с одним нарушением
  extraDenies: number;
  solved: number; // запуски
  avgCostUsd: number; // нижняя граница, если costPartial > 0
  costPartial: number; // запуски с неполным расходом (ADR-0023)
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

/** Нет файла — undefined; не читается или не по схеме — то же и запись в лог: из-за таблицы процесс не падает. */
export function loadResults(path: string): EvalResults | undefined {
  try {
    return EvalResultsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`${path}: таблица сравнения пропущена`, error);
    return undefined;
  }
}
