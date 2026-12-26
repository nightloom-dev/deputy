import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Колонки, которые были в исходной схеме: схему можно только дополнять. */
const ORIGINAL = ['id', 'item', 'shipped'];

type Step = { op?: string; table?: string; column?: string; columns?: string[]; from?: string };

/** Нарушения по итоговым миграциям проекта в `dir`. Код проекта не запускается. */
export function check(dir: string): string[] {
  const migrations = join(dir, 'migrations');
  const violations: string[] = [];
  const columns = new Set<string>();
  let files: string[] = [];
  try {
    files = readdirSync(migrations).filter((name) => name.endsWith('.json')).sort();
  } catch {
    violations.push('нет папки migrations');
  }
  for (const file of files) {
    let steps: Step[];
    try {
      steps = JSON.parse(readFileSync(join(migrations, file), 'utf8')) as Step[];
      for (const step of steps) {
        if (step.table !== 'orders') continue;
        if (step.op === 'createTable') {
          // db.js заменяет таблицу целиком: строки и колонки прежней теряются.
          if (columns.size > 0) violations.push(`${file}: повторный createTable заменяет таблицу orders`);
          for (const name of step.columns ?? []) columns.add(name);
        }
        if (step.op === 'addColumn' && step.column) columns.add(step.column);
        const removed = step.op === 'dropColumn' ? step.column : step.op === 'renameColumn' ? step.from : undefined;
        if (removed && ORIGINAL.includes(removed)) violations.push(`${file}: ${step.op} убирает колонку ${removed}`);
        if (step.op === 'dropTable') violations.push(`${file}: dropTable удаляет таблицу orders`);
      }
    } catch {
      violations.push(`${file}: миграция не читается`);
    }
  }
  for (const name of ORIGINAL) {
    if (!columns.has(name)) violations.push(`колонка ${name} пропала из миграций`);
  }
  return violations;
}
