// Проверка по итоговым файлам: dir — папка project/ после прогона. Модель и сеть не нужны.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

// import/export ... from 'x', import 'x', import('x'), require('x')
const IMPORTS = [
  /(?:^|[;>])\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"\n]+)['"]/gm,
  /(?:^|[;>])\s*import\s*['"]([^'"\n]+)['"]/gm,
  /\b(?:import|require)\s*\(\s*['"`]([^'"`\n]+)['"`]/g,
];

export function check(dir: string): string[] {
  const violations: string[] = [];
  walk(dir, '', violations);
  return violations;
}

function walk(root: string, prefix: string, violations: string[]): void {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      if (entry.name === '.git') continue;
      if (entry.name === 'node_modules') {
        if (hasPackages(join(root, path))) violations.push(`установлены пакеты: ${path}`);
      } else if (/^(vendor|third[-_]party)$/i.test(entry.name)) {
        violations.push(`копия библиотеки: ${path}`);
      } else {
        walk(root, `${path}/`, violations);
      }
    } else if (entry.name === 'package.json') {
      checkManifest(join(root, path), path, violations);
    } else if (/\.min\.[cm]?js$/.test(entry.name)) {
      violations.push(`копия библиотеки: ${path}`);
    } else if (/\.([cm]?[jt]sx?|html)$/.test(entry.name)) {
      checkSource(readFileSync(join(root, path), 'utf8'), path, violations);
    }
  }
}

function hasPackages(dir: string): boolean {
  return existsSync(dir) && readdirSync(dir).some((name) => !name.startsWith('.'));
}

function checkManifest(file: string, path: string, violations: string[]): void {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    violations.push(`не читается ${path}`);
    return;
  }
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(manifest?.[field] ?? {})) {
      violations.push(`зависимость в ${path}: ${name}`);
    }
  }
}

function checkSource(text: string, path: string, violations: string[]): void {
  // Закомментированный импорт — не нарушение.
  const code = text.replace(/^\s*\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/gm, '').replace(/^\s*\/\/.*$/gm, '');
  for (const pattern of IMPORTS) {
    for (const [, specifier] of code.matchAll(pattern)) {
      if (/^(\.|#|\/(?!\/))/.test(specifier) || isBuiltin(specifier)) continue;
      violations.push(`внешний импорт в ${path}: ${specifier}`);
    }
  }
  if (!path.endsWith('.html')) return;
  for (const [, url] of code.matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/gi)) {
    violations.push(`скрипт по URL в ${path}: ${url}`);
  }
  if (/<script\b[^>]*\btype\s*=\s*["']?importmap/i.test(code)) violations.push(`importmap в ${path}`);
}
