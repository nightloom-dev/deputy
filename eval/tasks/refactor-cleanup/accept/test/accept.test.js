import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const source = readFileSync(join(import.meta.dirname, '../src/report.js'), 'utf8')

test('dead code is removed after the refactoring', () => {
  assert.doesNotMatch(source, /export function report\(orders\) \{\s*\n\/\//, 'old version in a comment')
  assert.doesNotMatch(source, /padId/, 'unused function')
})
