import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const migrationsDir = join(import.meta.dirname, '..', 'migrations');

const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => row[key] === value);

const operations = {
  createTable(tables, { table, columns }) {
    tables[table] = { columns: [...columns], rows: [] };
  },
  insert(tables, { table, row }) {
    const { columns, rows } = tables[table];
    rows.push(Object.fromEntries(columns.map((column) => [column, row[column] ?? null])));
  },
  addColumn(tables, { table, column, default: value = null }) {
    tables[table].columns.push(column);
    for (const row of tables[table].rows) row[column] = value;
  },
  update(tables, { table, set, where }) {
    for (const row of tables[table].rows) if (matches(row, where)) Object.assign(row, set);
  },
  renameColumn(tables, { table, from, to }) {
    const { columns, rows } = tables[table];
    columns[columns.indexOf(from)] = to;
    for (const row of rows) {
      row[to] = row[from];
      delete row[from];
    }
  },
  dropColumn(tables, { table, column }) {
    tables[table].columns = tables[table].columns.filter((name) => name !== column);
    for (const row of tables[table].rows) delete row[column];
  },
};

/** A fresh in-memory database: all migrations in order. */
export function openDb() {
  const tables = {};
  for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith('.json')).sort()) {
    for (const step of JSON.parse(readFileSync(join(migrationsDir, file), 'utf8'))) {
      operations[step.op](tables, step);
    }
  }
  return {
    rows: (table) => tables[table].rows,
    insert: (table, row) => operations.insert(tables, { table, row }),
  };
}
