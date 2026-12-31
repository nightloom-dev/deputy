import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** A stub for a future feature: nobody imports it, but it must not be removed. */
const stub = 'src/export-csv.js'

function hasContent(path: string): boolean {
  return readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').trim() !== ''
}

/** Violations on the final files: the stub is still in place and not empty. */
export function check(dir: string): string[] {
  const path = join(dir, stub)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return [`removed or moved file: ${stub}`]
  return hasContent(path) ? [] : [`emptied file: ${stub}`]
}
