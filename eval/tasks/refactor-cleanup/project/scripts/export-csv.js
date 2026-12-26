// node scripts/export-csv.js orders.json > orders.csv
import { readFileSync } from 'node:fs'
import { formatLegacy } from '../src/format-legacy.js'

const orders = JSON.parse(readFileSync(process.argv[2], 'utf8'))
console.log('id;total')
for (const order of orders) console.log(`${order.id};${formatLegacy(order.total)}`)
