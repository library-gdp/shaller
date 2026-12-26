import { readFile, readdir } from 'node:fs/promises';
import { pool, transaction } from './index.ts';

const directory = new URL('../../../migrations/', import.meta.url);

export async function migrate(source = pool) {
  const files = (await readdir(directory)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (!files.length) throw new Error('No migrations found');

  await transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('shaller:migrate'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
    if (rows.some(({ name }, i) => name !== files[i])) throw new Error('Migration history mismatch');

    for (const name of files.slice(rows.length)) {
      await client.query(await readFile(new URL(name, directory), 'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]);
    }
  }, source);
}

if (import.meta.main) {
  try {
    await migrate();
  } finally {
    await pool.end();
  }
}
