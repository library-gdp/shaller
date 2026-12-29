import { readFile, readdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { diagnostic, SchemaError } from '../diagnostics.ts';
import { catalog, sha256 } from './catalog.ts';
import contract from './schema.json' with { type: 'json' };
import { pool, transaction } from './index.ts';

const directory = new URL('../../../migrations/', import.meta.url);
const files = Object.entries(contract.files);
export const latest = files.at(-1)![0];
const lock = "hashtext('shaller:migrate')";
type State = 'empty' | 'legacy' | 'journey' | 'pending' | 'current';

export async function scripts(root = directory) {
  const names = (await readdir(root)).filter(n => n.endsWith('.sql')).sort();
  if (names.length !== files.length) throw new SchemaError('Migration file list mismatch');
  return Promise.all(files.map(async ([name, checksum], i) => {
    if (names[i] !== name || !/^\d{3}_[a-z0-9_]+\.sql$/.test(name) || Number(name.slice(0, 3)) !== i + 1) {
      throw new SchemaError('Migration sequence mismatch');
    }
    const sql = await readFile(new URL(name, root), 'utf8');
    if (sha256(sql) !== checksum) throw new SchemaError('Migration checksum mismatch: ' + name);
    return { name, checksum, sql };
  }));
}

async function inspect(db: PoolClient): Promise<{ state: State; applied: number }> {
  const settings = await db.query(`SELECT 1 WHERE current_setting('session_replication_role') <> 'origin'
    OR current_setting('default_transaction_read_only') = 'on' OR pg_is_in_recovery()`);
  if (settings.rows.length) throw new SchemaError('Unsafe replication or read-only database mode');
  const { schema_migrations: history, ...actual } = await catalog(db);
  if (!history && !Object.keys(actual).length) {
    const { rows } = await db.query(`SELECT current_schema() AS target, to_regclass('schema_migrations') AS visible`);
    if (!rows[0].target || rows[0].visible) throw new SchemaError('Ambiguous migration schema');
    return { state: 'empty', applied: 0 };
  }
  if (history !== contract.history && history !== contract.checked) {
    throw new SchemaError('Unknown schema or missing migration history');
  }
  const { rows } = await db.query<{ name: string; checksum?: string }>(
    'SELECT * FROM schema_migrations ORDER BY name');
  if (rows.some((row, i) => row.name !== files[i]?.[0])) throw new SchemaError('Migration history mismatch');
  if (history === contract.history) {
    if (rows.length !== 1) throw new SchemaError('Unknown migration history');
    if (isDeepStrictEqual(actual, contract.legacy)) return { state: 'legacy', applied: 1 };
    if (isDeepStrictEqual(actual, contract.adopted[0])) return { state: 'journey', applied: 1 };
  } else {
    const adopted = rows[0]?.checksum === contract.alternate;
    if (rows.some((row, i) => row.checksum !== (i === 0 && adopted ? contract.alternate : files[i][1]))) {
      throw new SchemaError('Migration checksum mismatch');
    }
    // Index zero describes version 002, the first checksummed release.
    const expected = (adopted ? contract.adopted : contract.original)[rows.length - 2];
    if (isDeepStrictEqual(actual, expected)) {
      return { state: rows.length === files.length ? 'current' : 'pending', applied: rows.length };
    }
  }
  throw new SchemaError('Unknown or partially changed schema');
}

async function validateData(db: PoolClient) {
  const { rows } = await db.query(`
    SELECT 1 FROM study s
    WHERE NOT EXISTS (SELECT FROM member WHERE id=s.admin_id AND study_id=s.id AND status='active')
       OR NOT EXISTS (SELECT FROM meeting WHERE study_id=s.id AND closed_at IS NULL)
    LIMIT 1`);
  if (rows.length) throw new SchemaError('Missing active administrator or open meeting');
}

// A read-only transaction prevents probes from repairing an incompatible database.
// The shared lock prevents a probe from seeing an intermediate migration.
export async function status(mode: 'status' | 'verify' | 'ready', source = pool) {
  if (mode !== 'ready') await scripts();
  return transaction(async db => {
    await db.query('SET TRANSACTION READ ONLY');
    await db.query(mode === 'ready' ? "SET LOCAL statement_timeout='3s'" : "SET LOCAL statement_timeout='60s'");
    await db.query(`SELECT pg_advisory_xact_lock_shared(${lock})`);
    const { state } = await inspect(db).catch(error => {
      if (source === pool) process.env.SHALLER_SCHEMA_VERSION = 'unknown';
      throw error;
    });
    if (source === pool) process.env.SHALLER_SCHEMA_VERSION = state === 'current' ? latest : state;
    if (mode !== 'status' && state !== 'current') throw new SchemaError('Required schema not applied');
    if (state === 'current') {
      await db.query(`SELECT s.invite_code,m.login_id,m.password_hash,r.starts
        FROM study s JOIN member m ON m.study_id=s.id JOIN meeting r ON r.study_id=s.id
        LEFT JOIN session t ON t.member_id=m.id LEFT JOIN account_recovery a ON a.member_id=m.id
        LIMIT 0`);
      const grants = await db.query(`SELECT 1 FROM pg_class c
        WHERE c.relnamespace=current_schema()::regnamespace AND (
          (c.relkind='S' AND NOT has_sequence_privilege(c.oid,'USAGE'))
          OR (c.relkind='r' AND c.relname NOT IN ('schema_migrations','legacy_study_schedule','legacy_meeting_schedule')
            AND (NOT has_table_privilege(c.oid,'SELECT') OR NOT has_table_privilege(c.oid,'INSERT')
              OR (c.relname NOT IN ('material','rest') AND NOT has_table_privilege(c.oid,'UPDATE'))
              OR (c.relname IN ('session','account_recovery') AND NOT has_table_privilege(c.oid,'DELETE'))))) LIMIT 1`);
      if (grants.rows.length) throw new SchemaError('Missing application database privileges');
      if (mode === 'verify') await validateData(db);
    }
    return state;
  }, source);
}

export async function migrate(source = pool) {
  const migrations = await scripts();
  const events: { file: string; result: string }[] = [];
  await transaction(async db => {
    await db.query(`SELECT pg_advisory_xact_lock(${lock})`);
    const { state, applied } = await inspect(db);
    if (state === 'current') return validateData(db);
    if (state === 'empty') {
      await db.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL)');
    } else if (applied === 1) {
      await db.query('ALTER TABLE schema_migrations ADD COLUMN checksum text');
      await db.query('UPDATE schema_migrations SET checksum=$1',
        [state === 'journey' ? contract.alternate : migrations[0].checksum]);
      await db.query('ALTER TABLE schema_migrations ALTER COLUMN checksum SET NOT NULL');
      events.push({ file: migrations[0].name, result: state });
    }
    for (const { name, checksum, sql } of migrations.slice(applied)) {
      // Only the verified replacement 001 already implements the effects of 002.
      const adopt = state === 'journey' && name === '002_user_journey.sql';
      try {
        if (!adopt) await db.query(sql);
        if (state === 'legacy' && name === '002_user_journey.sql') {
          const remaining = await db.query(`SELECT 1 WHERE EXISTS (SELECT FROM session)
            OR EXISTS (SELECT FROM delivery) OR EXISTS (SELECT FROM study WHERE invite_code IS NOT NULL)
            OR EXISTS (SELECT FROM member WHERE login_id <> 'legacy-' || id OR octet_length(password_hash) <> 0)`);
          if (remaining.rows.length) throw new SchemaError('Legacy credential transition incomplete');
        }
        await db.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1,$2)', [name, checksum]);
      } catch (error) {
        console.error(JSON.stringify({ ...diagnostic(error), file: name, result: 'failed' }));
        throw error;
      }
      events.push({ file: name, result: adopt ? 'adopted' : 'applied' });
    }
    if ((await inspect(db)).state !== 'current') throw new SchemaError('Post-migration schema mismatch');
    await validateData(db);
  }, source);
  for (const event of events) console.error(JSON.stringify({ ...diagnostic(), schema: latest, ...event }));
}

if (import.meta.main) {
  try {
    if (!process.env.DATABASE_URL?.trim()) throw new SchemaError('Missing DATABASE_URL');
    const command = process.argv[2];
    if (command === 'status' || command === 'verify') console.log(await status(command));
    else if (command === undefined) {
      await migrate();
      console.error(JSON.stringify({ ...diagnostic(), schema: latest, result: 'current' }));
    } else throw new SchemaError('Unknown migration command');
  } catch (error) {
    console.error(JSON.stringify({ ...diagnostic(error), result: 'failed' }));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
