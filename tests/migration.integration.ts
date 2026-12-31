import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { recover } from '../apps/web/src/server/admin.ts';
import { types } from '../apps/web/src/server/db/index.ts';
import { migrate, status } from '../apps/web/src/server/db/migrate.ts';
import { handle } from '../apps/web/src/server/usecases/http.ts';
import './fixtures/audit.ts';

const origin = 'https://migration.example';
process.env.APP_ORIGIN = origin;
const original = new URL('../apps/web/migrations/001_initial.sql', import.meta.url);
const replacement = new URL('fixtures/user-journey-001.sql', import.meta.url);
const credentials = { login_id: 'new-admin', password: 'fixture-password' };
const creation = { ...credentials, nickname: 'admin', name: 'Study', zone: 'UTC', weekday: 3, start_min: 120 };

async function database(t: TestContext, initial?: URL, max = 4) {
  const connectionString = process.env.TEST_DATABASE_URL;
  assert.ok(connectionString, 'Set TEST_DATABASE_URL to an isolated PostgreSQL database');
  const schema = 'migration_' + randomUUID().replaceAll('-', '');
  const db = new pg.Pool({ connectionString, types, max, options: '-c search_path=' + schema });
  t.after(async () => {
    try { await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await db.end(); }
  });
  await db.query('CREATE SCHEMA ' + schema);
  assert.equal((await db.query('SELECT current_schema()')).rows[0].current_schema, schema);
  if (initial) {
    await db.query(await readFile(initial, 'utf8'));
    await db.query(`CREATE TABLE schema_migrations(name text PRIMARY KEY);
      INSERT INTO schema_migrations VALUES ('001_initial.sql')`);
  }
  return db;
}

function client(db: pg.Pool) {
  return async function api(expected: number, path: string, body?: object, token?: string) {
    const headers = new Headers({ 'x-platform': 'android', 'content-type': 'application/json' });
    if (token) {
      headers.set('authorization', 'Bearer ' + token);
      if (body) {
        headers.set('if-member', '1');
        headers.set('if-match', '1');
      }
    }
    const response = await handle(new Request(origin + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers,
    }), db);
    assert.equal(response.status, expected, path + ' returned ' + response.status);
    return expected === 204 ? null : response.json();
  };
}

const seed = `
  INSERT INTO study(admin_id,create_key,invite_hash,name,zone,weekday,start_min,end_min,lead_min,minimum,enabled,n,m)
    VALUES (1,'old-key','old-invite','Study','UTC',3,600,660,60,2,true,1,1);
  INSERT INTO member(study_id,nickname,joined_at,first_round,personal_hash,status,left_at,excluded_from) VALUES
    (1,'admin',1,1,'admin-secret','active',NULL,NULL),
    (1,'reader',1,1,'reader-secret','active',NULL,NULL),
    (1,'reader',1,1,NULL,'left',15000,2),
    (1,'reader',1,1,NULL,'expelled',15001,2);
  INSERT INTO meeting(study_id,round_no,starts,ends,deadline,weekday,start_min,end_min,lead_min,minimum,
      deadline_count,decision,closed_at,enabled,n,m,rule_epoch) VALUES
    (1,1,10000,13600,6400,3,600,660,60,2,2,'sufficient',13000,true,1,1,1),
    (1,2,614800,618400,611200,3,600,660,60,2,1,'required',NULL,NULL,NULL,NULL,NULL);
  INSERT INTO participation(meeting_id,member_id,study_id,response,signed_up,title,attended,presented) VALUES
    (1,1,1,'yes',true,'Slides',true,true),(1,2,1,'yes',false,NULL,true,false),(2,2,1,'no',false,NULL,false,false);
  INSERT INTO material(id,meeting_id,member_id,filename,content,created_at)
    VALUES (gen_random_uuid(),1,1,'slides.pdf',decode('00ff01','hex'),12000);
  INSERT INTO material(id,meeting_id,member_id,url,created_at)
    VALUES (gen_random_uuid(),1,1,'https://example.org/',12001);
  INSERT INTO post(id,study_id,author_id,body,created_at) VALUES (gen_random_uuid(),1,1,'notice',12345);
  INSERT INTO post(id,study_id,author_id,parent_id,body,created_at)
    SELECT gen_random_uuid(),1,2,id,'reply',12346 FROM post;
  INSERT INTO rest(member_id,first_day,last_day) VALUES (2,'2026-01-10','2026-01-11');
  INSERT INTO preference(member_id,kind,enabled) VALUES (2,'reminder',false);
  INSERT INTO notification(member_id,kind,event_key,target,created_at) VALUES (2,'warning','round:1','/members',13000);
  INSERT INTO session(token_hash,member_id,expires_at,platform,push_token) VALUES ('old-token',2,4000000000,'android','old-push');
  INSERT INTO delivery(notification_id,token_hash,next_at) VALUES (1,'old-token',14000);
`;

// Compare every retained field, including bytea, row versions and inactive memberships.
async function snapshot(db: pg.Pool) {
  return Promise.all([
    'id,admin_id,name,zone,weekday,start_min,enabled,n,m,rule_epoch,version FROM study ORDER BY id',
    'id,study_id,nickname,joined_at,status,left_at,first_round,excluded_from,version FROM member ORDER BY id',
    'id,study_id,round_no,starts,weekday,start_min,revision,closed_at,enabled,n,m,rule_epoch,version FROM meeting ORDER BY id',
    '* FROM participation ORDER BY meeting_id,member_id', '* FROM material ORDER BY id', '* FROM post ORDER BY id',
    '* FROM notification ORDER BY id', '* FROM rest ORDER BY id', '* FROM preference ORDER BY member_id,kind',
  ].map(async query => (await db.query('SELECT ' + query)).rows));
}

test('legacy data survives, HTTP 500s clear and recovery restores administrator and member access', async t => {
  const db = await database(t, original);
  await db.query(seed);
  const before = await snapshot(db);
  const schedules = await db.query('SELECT id AS study_id,end_min,lead_min,minimum FROM study');
  const decisions = await db.query(`SELECT id AS meeting_id,ends,deadline,end_min,lead_min,minimum,deadline_count,decision
    FROM meeting ORDER BY id`);
  const api = client(db);
  assert.equal(await status('status', db), 'legacy');
  await assert.rejects(status('ready', db), /schema/i);
  await api(200, 'csrf');
  assert.deepEqual(await api(500, 'studies', creation), { error: 'internal' });
  assert.deepEqual(await api(500, 'sessions', credentials), { error: 'internal' });

  await migrate(db);
  assert.equal(await status('verify', db), 'current');
  assert.equal(await status('ready', db), 'current');
  assert.deepEqual(await snapshot(db), before);
  assert.deepEqual((await db.query('SELECT * FROM legacy_study_schedule')).rows, schedules.rows);
  assert.deepEqual((await db.query('SELECT * FROM legacy_meeting_schedule ORDER BY meeting_id')).rows, decisions.rows);
  assert.equal((await db.query('SELECT FROM session')).rowCount, 0);
  assert.equal((await db.query('SELECT FROM delivery')).rowCount, 0);
  assert.deepEqual((await db.query('SELECT invite_code FROM study')).rows, [{ invite_code: null }]);
  assert.deepEqual((await db.query('SELECT login_id,octet_length(password_hash) AS size FROM member ORDER BY id')).rows,
    [0, 0, null, null].map((size, i) => ({ login_id: 'legacy-' + (i + 1), size })));
  await api(401, 'sessions', { ...credentials, login_id: 'legacy-1' });
  const reset = async (id: number, link: string) => {
    const { login_id, reset_token } = await api(200, 'recovery/open', { secret: new URL(link).hash.split('=')[1] });
    assert.equal(login_id, 'legacy-' + id);
    const password = randomUUID();
    await api(204, 'recovery/finish', { reset_token, password });
    await api(422, 'recovery/finish', { reset_token, password });
    const login = await api(201, 'sessions', { login_id, password });
    assert.equal(login.me.id, id);
    return login.token;
  };
  const admin = await reset(1, (await recover(1, db)).recovery_link);
  assert.equal((await api(200, 'study', undefined, admin)).admin, true);
  const stats = (await api(200, 'stats', undefined, admin)).items;
  assert.equal(stats[0].attendances, 1);
  assert.equal(stats[0].presentations, 1);
  assert.equal(stats[1].warnings, 1);
  const member = await reset(2, (await api(201, 'members/2/recovery', {}, admin)).recovery_link);
  for (const id of [3, 4]) await api(404, 'members/' + id + '/recovery', {}, admin);
  await api(201, 'studies', creation);
  await api(201, 'sessions', credentials);
  await migrate(db);
  assert.equal((await api(200, 'study', undefined, admin)).admin, true);
  assert.equal((await api(200, 'study', undefined, member)).admin, false);
});

test('PR #24 databases retain credentials, invitations, sessions and outstanding grants', async t => {
  const db = await database(t, replacement);
  const api = client(db);
  assert.equal(await status('status', db), 'journey');
  await assert.rejects(status('ready', db), /schema/i);
  const { token } = await api(201, 'studies', creation);
  const invitation = await api(201, 'study/invite', {}, token);
  const grant = await recover(1, db);
  const before = await snapshot(db);
  await migrate(db);
  assert.deepEqual(await snapshot(db), before);
  assert.equal(await status('verify', db), 'current');
  await migrate(db);
  assert.deepEqual(await api(200, 'study/invite', undefined, token), invitation);
  await api(201, 'sessions', credentials);
  assert.equal((await api(200, 'recovery/open', {
    secret: new URL(grant.recovery_link).hash.split('=')[1],
  })).login_id, credentials.login_id);
});

test('concurrent first runs serialize and a replay does not rewrite history', async t => {
  const db = await database(t);
  assert.equal(await status('status', db), 'empty');
  await assert.rejects(status('ready', db), /schema/i);
  await Promise.all([migrate(db), migrate(db), migrate(db)]);
  const history = async () => (await db.query('SELECT xmin,name,checksum FROM schema_migrations ORDER BY name')).rows;
  const before = await history();
  assert.deepEqual(before.slice(0, 2).map(row => row.name), ['001_initial.sql', '002_user_journey.sql']);
  for (const row of before) assert.match(row.checksum, /^[0-9a-f]{64}$/);
  await migrate(db);
  assert.deepEqual(await history(), before);
  await db.query("UPDATE schema_migrations SET checksum=repeat('0',64) WHERE name='001_initial.sql'");
  await assert.rejects(migrate(db), /checksum/i);
  await assert.rejects(status('ready', db), /checksum/i);
});

test('a dependency blocking late DDL rolls back data, schedule conversions and history', async t => {
  // Keep the dependent view outside the application schema, on the same session.
  const db = await database(t, original, 1);
  await db.query(seed);
  const before = await snapshot(db);
  await db.query('CREATE TEMP VIEW legacy_reader AS SELECT personal_hash FROM member');
  await assert.rejects(migrate(db), { code: '2BP01' });
  assert.deepEqual(await snapshot(db), before);
  assert.equal((await db.query('SELECT FROM delivery')).rowCount, 1);
  assert.equal((await db.query('SELECT FROM session')).rowCount, 1);
  assert.equal((await db.query('SELECT FROM study WHERE create_key IS NOT NULL')).rowCount, 1);
  assert.equal((await db.query("SELECT to_regclass('legacy_meeting_schedule') AS archive")).rows[0].archive, null);
  assert.deepEqual((await db.query('SELECT * FROM schema_migrations')).rows, [{ name: '001_initial.sql' }]);
  await db.query('DROP VIEW legacy_reader');
  await migrate(db);
});

for (const [label, initial, drift] of [
  ['partial migration', original, 'ALTER TABLE member ADD COLUMN login_id text'],
  ['unknown table layout', original, 'DROP TABLE delivery'],
  ['missing default', replacement, 'ALTER TABLE study ALTER COLUMN enabled DROP DEFAULT'],
  ['unexpected rewrite rule', original, seed + 'CREATE RULE keep_sessions AS ON DELETE TO session DO INSTEAD NOTHING'],
  ['missing trigger', replacement, 'DROP TRIGGER version ON member'],
  ['unknown history', replacement, "INSERT INTO schema_migrations VALUES ('004_unknown.sql')"],
  ['inactive administrator', original, seed + "UPDATE member SET status='left',personal_hash=NULL,left_at=15002,excluded_from=2 WHERE id=1"],
  ['missing open meeting', original, seed + 'DELETE FROM participation WHERE meeting_id=2; DELETE FROM meeting WHERE id=2'],
] as const) {
  test(label + ' fails closed without adopting the schema', async t => {
    const db = await database(t, initial);
    await db.query(drift);
    const history = async () => (await db.query('SELECT * FROM schema_migrations ORDER BY name')).rows;
    const before = await history();
    await assert.rejects(migrate(db), /schema|history|active administrator|open meeting/i);
    await assert.rejects(status('ready', db), /schema|history/i);
    assert.deepEqual(await history(), before);
  });
}

test('post-deployment schema drift fails readiness, verification and migration', async t => {
  const db = await database(t);
  await migrate(db);
  await db.query('ALTER TABLE member DROP COLUMN password_hash');
  for (const mode of ['ready', 'verify', 'status'] as const) {
    await assert.rejects(status(mode, db), /schema/i);
  }
  await assert.rejects(migrate(db), /schema/i);
});

test('disabled FK triggers or replica sessions cannot strand old deliveries', async t => {
  const db = await database(t, original, 1);
  await db.query(seed);
  await db.query("SET session_replication_role='replica'");
  await assert.rejects(migrate(db), /replication/);
  await db.query("RESET session_replication_role");
  await db.query('ALTER TABLE session DISABLE TRIGGER ALL; ALTER TABLE session ENABLE TRIGGER version');
  await assert.rejects(status('status', db), /schema/);
  await assert.rejects(migrate(db), /schema/);
  assert.equal((await db.query('SELECT FROM session')).rowCount, 1);
  assert.equal((await db.query('SELECT FROM delivery')).rowCount, 1);
});
