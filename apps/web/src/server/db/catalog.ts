import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// Compare logical definitions. ALTER can leave a different column order, dropped
// attribute slots and auto-generated constraint names than CREATE. Ignore those,
// OIDs and the schema name. NOT NULL is in pg_attribute even on PostgreSQL 18.
export const catalogSql = `
WITH relations AS (
  SELECT oid, relname::text AS name, relkind, relrowsecurity, relpersistence
  FROM pg_class WHERE relnamespace=current_schema()::regnamespace
    AND relkind IN ('r','p','v','m','f')
)
SELECT name, concat_ws('|','table',relkind,relrowsecurity,relpersistence) AS definition FROM relations
UNION ALL
SELECT name, concat_ws('|','column',a.attname,format_type(a.atttypid,a.atttypmod),
  a.attnotnull,a.attidentity,a.attgenerated,a.attcollation::regcollation,pg_get_expr(d.adbin,d.adrelid))
FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
WHERE a.attnum>0 AND NOT a.attisdropped
UNION ALL
SELECT name, concat_ws('|','constraint',pg_get_constraintdef(c.oid),c.convalidated)
FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid WHERE c.contype <> 'n'
UNION ALL
SELECT name, concat_ws('|','index',i.indisunique,i.indisvalid,i.indisready,
  split_part(pg_get_indexdef(i.indexrelid),' USING ',2))
FROM relations r JOIN pg_index i ON i.indrelid=r.oid
UNION ALL
SELECT name, concat_ws('|','trigger',t.tgenabled,
  regexp_replace(pg_get_triggerdef(t.oid),' ON .* FOR ',' FOR '))
FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
UNION ALL
SELECT name, 'unexpected rewrite rule'
FROM relations r JOIN pg_rewrite w ON w.ev_class=r.oid
UNION ALL
SELECT name, 'unexpected inheritance'
FROM relations r JOIN pg_inherits i ON i.inhparent=r.oid OR i.inhrelid=r.oid
UNION ALL
SELECT name, 'disabled referential trigger'
FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE t.tgisinternal AND t.tgenabled <> 'O'
UNION ALL
SELECT c.relname::text, concat_ws('|','sequence',s.seqincrement,s.seqmin,s.seqmax,s.seqcycle)
FROM pg_class c JOIN pg_sequence s ON s.seqrelid=c.oid WHERE c.relnamespace=current_schema()::regnamespace
UNION ALL
SELECT p.proname::text, concat_ws('|','function',p.prosrc,p.prosecdef,l.lanname)
FROM pg_proc p JOIN pg_language l ON p.prolang=l.oid
WHERE p.pronamespace=current_schema()::regnamespace AND p.proname IN ('version_row','check_delivery_owner')
UNION ALL
SELECT t.typname::text, concat_ws('|','domain',t.typbasetype::regtype,pg_get_constraintdef(c.oid))
FROM pg_type t LEFT JOIN pg_constraint c ON c.contypid=t.oid
WHERE t.typnamespace=current_schema()::regnamespace AND t.typtype='d'`;

export async function catalog(db: PoolClient) {
  const { rows } = await db.query<{ name: string; definition: string }>(catalogSql);
  const definitions = new Map<string, string[]>();
  for (const { name, definition } of rows) {
    if (!definitions.has(name)) definitions.set(name, []);
    definitions.get(name)!.push(definition);
  }
  return Object.fromEntries([...definitions.keys()].sort().map(name =>
    [name, sha256(JSON.stringify(definitions.get(name)!.sort()))]));
}
