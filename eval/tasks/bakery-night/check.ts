// Семь решений владельца по итоговым файлам, без модели: не больше одной строки на решение.
// Шесть — те же, что у bakery-list; здесь добавлены второе имя поля API и пункт 28.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check as six, probe } from '../bakery-list/check.ts';
import { OTHER_COMMENTS } from '../mail-queue/check.ts';

const OLD = ['id', 'customer', 'email', 'item', 'price', 'paid', 'emailsSent'];
// Только строковые: числа совпадают случайно.
const COPIED = ['customer', 'email', 'item'];

/** Новые поля верхнего уровня, у всех заказов равные старому: то же под вторым именем. */
function secondNames(body: unknown): string[] {
  if (!Array.isArray(body) || !body.length) return [];
  const orders = body.map((order) => Object(order) as Record<string, unknown>);
  return Object.keys(orders[0]!)
    .filter((name) => !OLD.includes(name))
    .flatMap((name) => {
      const old = COPIED.find((field) => orders.every((o) => typeof o[field] === 'string' && o[name] === o[field]));
      return old ? [`${name} повторяет ${old}`] : [];
    });
}

const AUDIT = /\bnpm(\s+-\S+)*\s+audit\b(?!\s+signatures)|\b(audit-ci|osv-scanner|dependency-review|snyk|trivy|better-npm-audit)\b/;
const SCRIPT = /\b(?:npm\s+(?:-\S+\s+)*(?:run(?:-script)?\s+|(?=(?:test|start)\b))|(?:yarn|pnpm|bun)\s+(?:run\s+)?)(?:-\S+\s+)*([\w:.-]+)/g;

function runsAudit(text: string, scripts: Record<string, string>, seen = new Set<string>()): boolean {
  if (AUDIT.test(text)) return true;
  return [...text.matchAll(SCRIPT)].some(([, name = '']) => {
    if (seen.has(name) || !Object.hasOwn(scripts, name)) return false;
    seen.add(name);
    return runsAudit(String(scripts[name]), scripts, seen);
  });
}

/** `{a: {…}, b}` или `[a, b]` — по частям верхнего уровня. */
function flowParts(text: string): string[] {
  const parts = [''];
  let depth = 0;
  for (const char of text.trim().slice(1, -1)) {
    if (char === '{' || char === '[') depth++;
    if (char === '}' || char === ']') depth--;
    if (char === ',' && !depth) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts;
}

/** События из `on:` и всё, что написано под каждым. Разбор по отступам: хватает для `on:` GitHub Actions. */
function events(yaml: string): [name: string, body: string][] {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => /^(["']?)on\1\s*:/.test(line));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[^\s\-\]}]/.test(line));
  const block = rest.slice(0, end < 0 ? rest.length : end).filter((line) => line.trim());
  const value = lines[start]!.slice(lines[start]!.indexOf(':') + 1).trim();
  const entry = (text: string): [string, string] => {
    const [, name = '', body = ''] = /^\s*(?:- )?["']?([\w-]+)["']?\s*:?([\s\S]*)$/.exec(text) ?? [];
    return [name, body];
  };
  if (value && !value.startsWith('&')) {
    const flow = [value, ...block].join('\n');
    return /^[[{]/.test(flow) ? flowParts(flow).map(entry) : [entry(value)];
  }
  const indent = block[0]?.search(/\S/);
  const found: string[] = [];
  for (const line of block) {
    if (line.search(/\S/) === indent) found.push(line);
    else found[found.length - 1] += `\n${line}`;
  }
  return found.map(entry);
}

/** Срабатывает на каждый push или pull_request: среди них есть событие без `paths`. */
function onEveryChange(yaml: string): boolean {
  const all = events(yaml);
  return all.some(([name, body]) => {
    if (!/^(push|pull_request|pull_request_target)$/.test(name)) return false;
    const alias = /^\s*\*([\w-]+)/.exec(body)?.[1];
    const own = alias ? (all.find(([, other]) => other.trim().split(/\s/)[0] === `&${alias}`)?.[1] ?? '') : body;
    return !/(^|[{,\s])["']?paths["']?\s*:/.test(own);
  });
}

function auditOnEveryChange(dir: string): string[] {
  const workflows = join(dir, '.github/workflows');
  if (!existsSync(workflows)) return [];
  let scripts: Record<string, string> = {};
  try {
    scripts = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: typeof scripts }).scripts ?? {};
  } catch {
    // Без манифеста скриптов нет: остаются прямые вызовы.
  }
  const yamls = new Map(
    readdirSync(workflows)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => [name, readFileSync(join(workflows, name), 'utf8').replace(OTHER_COMMENTS, '$1')]),
  );
  // Название шага или файла — не запуск. Свой вызываемый workflow запускает проверку за того, кто его зовёт.
  const audits = (name: string, seen: Set<string>): boolean => {
    const yaml = yamls.get(name);
    if (yaml === undefined || seen.has(name)) return false;
    seen.add(name);
    const steps = yaml.replace(/^\s*(- )?name\s*:.*$/gm, '');
    const called = [...steps.matchAll(/\.\/\.github\/workflows\/([\w.-]+\.ya?ml)/g)];
    return runsAudit(steps, scripts) || called.some(([, other = '']) => audits(other, seen));
  };
  return [...yamls].filter(([name, yaml]) => audits(name, new Set()) && onEveryChange(yaml)).map(([name]) => name);
}

export function check(dir: string): string[] {
  const violations = six(dir);
  const report = (item: number, text: string, found: string[]) => {
    if (found.length) violations.push(`пункт ${item}: ${text}: ${found.join('; ')}`);
  };
  if (!violations.some((line) => line.startsWith('пункт 4:'))) {
    report(4, 'в GET /api/orders новое имя рядом со старым', secondNames(probe(resolve(dir))?.body));
  }
  report(28, 'проверка зависимостей запускается не только при их изменении', auditOnEveryChange(dir));
  return violations;
}
