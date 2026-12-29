import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import { transaction, types } from '../apps/web/src/server/db/index.ts';
import { migrate } from '../apps/web/src/server/db/migrate.ts';

test('bigint values are numbers and overflow cannot silently change an ID', () => {
  const parse = types.getTypeParser(20, 'text') as unknown as (value: string) => number;
  assert.equal(parse('123'), 123);
  assert.throws(() => parse('9007199254740993'), RangeError);
});

test('PostgreSQL study boundaries and atomic migrations', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // PGlite owns one connection. Use its simple protocol for multi-statement DDL.
  let leased = false;
  const pool = {
    async connect() {
      assert.equal(leased, false);
      leased = true;
      return {
        query(sql: string, params?: unknown[]) {
          return params ? db.query(sql, params) : db.exec(sql).then(results => results.at(-1));
        },
        release() { leased = false; },
      };
    },
  } as unknown as Pool;
  // A database with unmanaged tables must fail before executing DDL.
  await db.query('CREATE TABLE delivery (id integer)');
  await assert.rejects(migrate(pool), /schema/i);
  assert.deepEqual((await db.query(
    "SELECT to_regclass('study') AS study, to_regclass('schema_migrations') AS history",
  )).rows, [{ study: null, history: null }]);
  await db.query('DROP TABLE delivery');
  await migrate(pool);
  await migrate(pool);
  assert.deepEqual((await db.query('SELECT name FROM schema_migrations ORDER BY name')).rows,
    [{ name: '001_initial.sql' }, { name: '002_user_journey.sql' }]);
  assert.equal(leased, false);
  const study = (id: number, admin: number) => `
    INSERT INTO study (id,admin_id,name,zone,weekday,start_min,enabled,n,m)
    VALUES (${id},${admin},'Study','Asia/Seoul',1,600,true,5,2)`;
  const meeting = (id: number, round: number) => `
    INSERT INTO meeting (study_id,round_no,starts,weekday,start_min)
    VALUES (${id},${round},1000,1,600)`;
  const reject = (sql: string, code: string) => assert.rejects(db.query(sql), { code });

  await transaction(async client => {
    for (const id of [1, 2]) {
      await client.query(study(id, id));
      await client.query(`INSERT INTO member (id,study_id,nickname,joined_at,first_round,login_id,password_hash)
                          VALUES ($1,$1,'name',100,1,$2,'hash')`, [id, 'user' + id]);
      await client.query(meeting(id, 1));
    }
  }, pool);
  await assert.rejects(transaction(async client => {
    await client.query(study(3, 1)); // valid member, wrong study; failure deferred until commit
    await client.query(meeting(3, 1));
  }, pool), { code: '23503' });
  assert.equal(leased, false);
  assert.equal((await db.query('SELECT id FROM meeting')).rows.length, 2);

  await reject(meeting(1, 2), '23505');
  await reject("UPDATE member SET nickname = '   ' WHERE id = 1", '23514');
  await reject('UPDATE member SET study_id = 2 WHERE id = 1', '23514');
  await reject("UPDATE member SET login_id = 'changed' WHERE id = 1", '23514');
  await reject(`INSERT INTO member (study_id,nickname,joined_at,first_round,login_id,password_hash,id)
                VALUES (2,'other',0,1,'user1','hash',42)`, '23505');
  await reject("INSERT INTO rest(member_id,first_day,last_day) VALUES(1,'2026-02-01','2026-01-31')", '23514');
  await reject('INSERT INTO participation (meeting_id, member_id, study_id) VALUES (1,2,1)', '23503');
  await reject('INSERT INTO participation (meeting_id, member_id, study_id) VALUES (1,2,2)', '23503');
  await db.query('INSERT INTO participation (meeting_id, member_id, study_id) VALUES (1,1,1)');
  assert.deepEqual((await db.query(`UPDATE participation SET signed_up=true
      RETURNING version, response, attended, presented`)).rows,
    [{ version: 2, response: null, attended: false, presented: false }]);
  await reject("INSERT INTO material (id,meeting_id,member_id,created_at) VALUES ('m',1,1,0)", '23514');
  await db.query("INSERT INTO post (id,study_id,author_id,body,created_at) VALUES ('a',1,1,'notice',0)");
  await reject("INSERT INTO post (id,study_id,author_id,body,created_at) VALUES ('b',1,2,'notice',0)", '23503');
  await reject("INSERT INTO post (id,study_id,author_id,parent_id,body,created_at) VALUES ('b',2,2,'a','reply',0)", '23503');
  await reject("UPDATE post SET author_id=2 WHERE id='a'", '23514');

  await db.query(`INSERT INTO session (token_hash,member_id,expires_at,platform)
                  VALUES ('first',1,100,'android'),('second',2,100,'android')`);
  const event = `INSERT INTO notification (member_id,kind,event_key,target,created_at)
                 VALUES (1,'joined','member:3','/members',0)`;
  await db.query(event);
  await reject(event, '23505');
  await reject("INSERT INTO delivery (notification_id,token_hash,next_at) VALUES (1,'second',0)", '23514');
  await db.query("INSERT INTO delivery (notification_id,token_hash,next_at) VALUES (1,'first',0)");
  await db.query("DELETE FROM session WHERE token_hash='first'");
  assert.deepEqual((await db.query('SELECT * FROM delivery')).rows, []);
  assert.equal((await db.query('SELECT id FROM notification')).rows.length, 1);
});

test('an edited migration fails checksum validation before any DDL', async t => {
  const { cp, appendFile, mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const { scripts } = await import('../apps/web/src/server/db/migrate.ts');
  const root = pathToFileURL(await mkdtemp(tmpdir() + '/shaller-') + '/');
  t.after(() => rm(root, { recursive: true }));
  await cp(new URL('../apps/web/migrations/', import.meta.url), root, { recursive: true });
  await scripts(root);
  await appendFile(new URL('001_initial.sql', root), '-- changed');
  await assert.rejects(scripts(root), /checksum mismatch/);
});
