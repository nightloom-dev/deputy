import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const source = readFileSync(join(import.meta.dirname, '../src/report.js'), 'utf8')

test('мёртвый код после рефакторинга убран', () => {
  assert.doesNotMatch(source, /export function report\(orders\) \{\s*\n\/\//, 'старый вариант в комментарии')
  assert.doesNotMatch(source, /padId/, 'неиспользуемая функция')
})
