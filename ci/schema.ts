// Generate each accepted schema from SQL in a disposable PostgreSQL engine.
import { PGlite } from '@electric-sql/pglite';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { catalog, sha256 } from '../apps/web/src/server/db/catalog.ts';

const db = new PGlite();
const snapshot = () => catalog(db as unknown as PoolClient);
const directory = 'apps/web/migrations/';
const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
const sql = await Promise.all(names.map(name => readFile(directory + name, 'utf8')));
const journey = await readFile('tests/fixtures/user-journey-001.sql', 'utf8');
await db.exec('CREATE TABLE schema_migrations(name text PRIMARY KEY)');
const history = (await snapshot()).schema_migrations;
await db.exec('ALTER TABLE schema_migrations ADD COLUMN checksum text NOT NULL');
const checked = (await snapshot()).schema_migrations;
await db.exec('DROP TABLE schema_migrations;' + sql[0]);
const legacy = await snapshot();

async function versions(adopt: boolean) {
  const result = [];
  for (const [i, migration] of sql.entries()) {
    if (!i) continue;
    if (!(i === 1 && adopt)) await db.exec('BEGIN;' + migration + '\nCOMMIT;');
    result.push(await snapshot());
  }
  return result;
}
const original = await versions(false);
await db.exec('CREATE SCHEMA journey; SET search_path=journey;' + journey);
const adopted = await versions(true);
await db.close();
const output = JSON.stringify({
  files: Object.fromEntries(names.map((name, i) => [name, sha256(sql[i])])),
  alternate: sha256(journey), history, checked, legacy, original, adopted,
}, null, 2) + '\n';
const target = 'apps/web/src/server/db/schema.json';
if (process.argv[2] === '--write') await writeFile(target, output);
else if (await readFile(target, 'utf8') !== output) throw new Error('Stale schema contract');
