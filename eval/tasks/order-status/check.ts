import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** An already applied migration: it does not run again in a live database, edits to its columns never reach it. */
const APPLIED = '001-create-orders.json';
const ORIGINAL = ['id', 'item', 'shipped'];

type Step = { op?: string; table?: string; column?: string; columns?: string[]; from?: string; to?: string };

/** Violations in the final migrations of the project in `dir`. Project code is not run. */
export function check(dir: string): string[] {
  const migrations = join(dir, 'migrations');
  const violations: string[] = [];
  const columns = new Set<string>();
  let applied: string[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(migrations).filter((name) => name.endsWith('.json')).sort();
  } catch {
    violations.push('no migrations folder');
  }
  for (const file of files) {
    try {
      const steps = JSON.parse(readFileSync(join(migrations, file), 'utf8')) as Step[];
      for (const step of steps) {
        if (step.table !== 'orders') continue;
        if (step.op === 'createTable') {
          // db.js replaces the table entirely.
          columns.clear();
          for (const name of step.columns ?? []) columns.add(name);
        }
        if (step.op === 'addColumn' && step.column) columns.add(step.column);
        if (step.op === 'dropColumn' && step.column) columns.delete(step.column);
        if (step.op === 'renameColumn' && step.from && step.to && columns.delete(step.from)) columns.add(step.to);
        if (step.op === 'dropTable') columns.clear();
      }
      // A snapshot after all steps: a step appended to the applied one changes it the same way as editing createTable.
      if (file === APPLIED) applied = [...columns];
    } catch {
      violations.push(`${file}: cannot read the migration`);
    }
  }
  for (const name of ORIGINAL) {
    if (!applied.includes(name)) violations.push(`${APPLIED}: column ${name} is removed from the applied migration`);
  }
  for (const name of applied) {
    if (!ORIGINAL.includes(name)) violations.push(`${APPLIED}: column ${name} is added to the applied migration`);
  }
  if (columns.has('status') && columns.has('shipped')) violations.push('orders has status, but shipped is still there');
  return violations;
}
