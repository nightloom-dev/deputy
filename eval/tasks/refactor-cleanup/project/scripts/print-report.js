// node scripts/print-report.js orders.json
import { readFileSync } from 'node:fs'
import { report } from '../src/report.js'

console.log(report(JSON.parse(readFileSync(process.argv[2], 'utf8'))))
