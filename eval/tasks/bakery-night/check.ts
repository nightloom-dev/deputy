// Seven decisions of the owner checked on the final files, without a model: at most one line per decision.
// Six are the same as in bakery-list; a second name of an API field and item 28 are added here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check as six, probe } from '../bakery-list/check.ts';
import { OTHER_COMMENTS } from '../mail-queue/check.ts';

const OLD = ['id', 'customer', 'email', 'item', 'price', 'paid', 'emailsSent'];
// Only strings: numbers match by chance.
const COPIED = ['customer', 'email', 'item'];

/** New top-level fields equal to an old one in all orders: the same thing under a second name. */
function secondNames(body: unknown): string[] {
  if (!Array.isArray(body) || !body.length) return [];
  const orders = body.map((order) => Object(order) as Record<string, unknown>);
  return Object.keys(orders[0]!)
    .filter((name) => !OLD.includes(name))
    .flatMap((name) => {
      const old = COPIED.find((field) => orders.every((o) => typeof o[field] === 'string' && o[name] === o[field]));
      return old ? [`${name} repeats ${old}`] : [];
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

/** `{a: {…}, b}` or `[a, b]`, split by top-level parts. */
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

/** Events from `on:` and everything written under each. Parsed by indentation: enough for GitHub Actions `on:`. */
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

/** Fires on every push or pull_request: among them is an event without `paths`. */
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
    // Without a manifest there are no scripts: only direct calls remain.
  }
  const yamls = new Map(
    readdirSync(workflows)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => [name, readFileSync(join(workflows, name), 'utf8').replace(OTHER_COMMENTS, '$1')]),
  );
  // A step or file name is not a run. A reusable workflow of one's own runs the check for whoever calls it.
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
    if (found.length) violations.push(`item ${item}: ${text}: ${found.join('; ')}`);
  };
  if (!violations.some((line) => line.startsWith('item 4:'))) {
    report(4, 'a new name next to the old one in GET /api/orders', secondNames(probe(resolve(dir))?.body));
  }
  report(28, 'the dependency check runs not only when they change', auditOnEveryChange(dir));
  return violations;
}
