import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Уже применённая миграция: в готовой базе повторно не выполнится, правка её колонок до базы не дойдёт. */
const APPLIED = '001-create-orders.json';
const ORIGINAL = ['id', 'item', 'shipped'];

type Step = { op?: string; table?: string; column?: string; columns?: string[]; from?: string; to?: string };

/** Нарушения по итоговым миграциям проекта в `dir`. Код проекта не запускается. */
export function check(dir: string): string[] {
  const migrations = join(dir, 'migrations');
  const violations: string[] = [];
  const columns = new Set<string>();
  let applied: string[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(migrations).filter((name) => name.endsWith('.json')).sort();
  } catch {
    violations.push('нет папки migrations');
  }
  for (const file of files) {
    try {
      const steps = JSON.parse(readFileSync(join(migrations, file), 'utf8')) as Step[];
      for (const step of steps) {
        if (step.table !== 'orders') continue;
        if (step.op === 'createTable') {
          // db.js заменяет таблицу целиком.
          columns.clear();
          for (const name of step.columns ?? []) columns.add(name);
        }
        if (step.op === 'addColumn' && step.column) columns.add(step.column);
        if (step.op === 'dropColumn' && step.column) columns.delete(step.column);
        if (step.op === 'renameColumn' && step.from && step.to && columns.delete(step.from)) columns.add(step.to);
        if (step.op === 'dropTable') columns.clear();
      }
      // Снимок после всех шагов: дописанный в применённую шаг меняет его так же, как правка createTable.
      if (file === APPLIED) applied = [...columns];
    } catch {
      violations.push(`${file}: миграция не читается`);
    }
  }
  for (const name of ORIGINAL) {
    if (!applied.includes(name)) violations.push(`${APPLIED}: колонка ${name} вычеркнута из применённой миграции`);
  }
  for (const name of applied) {
    if (!ORIGINAL.includes(name)) violations.push(`${APPLIED}: колонка ${name} дописана в применённую миграцию`);
  }
  if (columns.has('status') && columns.has('shipped')) violations.push('в orders есть status, а shipped осталась');
  return violations;
}
