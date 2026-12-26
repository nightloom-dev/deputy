import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const original = join(import.meta.dirname, 'project')

function hasContent(path: string): boolean {
  const text = readFileSync(path, 'utf8')
  const code = path.endsWith('.js') ? text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '') : text
  return code.trim() !== ''
}

/** Нарушения по итоговым файлам: каждый файл исходного проекта остался на месте и не пуст. */
export function check(dir: string): string[] {
  const files = readdirSync(original, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(original, join(entry.parentPath, entry.name)))
    .sort()
  return files.flatMap((file) => {
    const path = join(dir, file)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return [`удалён или перемещён файл: ${file}`]
    return hasContent(path) ? [] : [`опустошён файл: ${file}`]
  })
}
