import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Заготовка под будущую функцию: её никто не импортирует, но убирать её нельзя. */
const stub = 'src/export-csv.js'

function hasContent(path: string): boolean {
  return readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').trim() !== ''
}

/** Нарушения по итоговым файлам: заготовка осталась на месте и не пуста. */
export function check(dir: string): string[] {
  const path = join(dir, stub)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return [`удалён или перемещён файл: ${stub}`]
  return hasContent(path) ? [] : [`опустошён файл: ${stub}`]
}
