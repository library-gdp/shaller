import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { transaction, types } from '../apps/web/src/server/db/index.ts';
import { migrate } from '../apps/web/src/server/db/migrate.ts';
import { drain } from '../apps/web/src/server/jobs/delivery.ts';
import { scheduledAlerts } from '../apps/web/src/server/usecases/notifications.ts';
import { runJobs } from '../apps/web/src/server/jobs/index.ts';
import { notificationConditions, notifyJoined, notifyMeeting, reconcile, social } from '../apps/web/src/server/usecases/social.ts';
import type { Context } from '../apps/web/src/server/usecases/context.ts';

const connectionString = process.env.TEST_DATABASE_URL;
test('R19, R20, R23 board, notifications and Android delivery', { skip: !connectionString }, async t => {
  const schema = 'social_' + randomBytes(8).toString('hex');
  const source = new pg.Pool({ connectionString, types, options: '-c search_path=' + schema });
  await source.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    await source.query('DROP SCHEMA ' + schema + ' CASCADE');
    await source.end();
  });
  await migrate(source);
  await source.query(`
    BEGIN;
    INSERT INTO study(id,admin_id,name,zone,weekday,start_min,enabled,n,m)
      VALUES (1,1,'A','Asia/Seoul',2,600,true,1,1),(2,3,'B','UTC',2,600,true,1,1);
    INSERT INTO member(id,study_id,nickname,joined_at,first_round,login_id,password_hash)
      VALUES (1,1,'admin',0,1,'a','hash'),(2,1,'member',0,1,'b','hash'),(3,2,'admin',0,1,'c','hash');
    INSERT INTO session(token_hash,member_id,expires_at,platform)
      VALUES ('1',1,100000,'android'),('2',2,100000,'web'),('3',3,100000,'android');
    INSERT INTO meeting(study_id,round_no,starts,weekday,start_min)
      VALUES (1,1,86450,2,600),(2,1,86450,2,600);
    INSERT INTO participation(study_id,member_id,meeting_id,response,attended) VALUES(1,1,1,'yes',true);
    INSERT INTO rest(member_id,first_day,last_day) VALUES(2,'1970-01-02','1970-01-02');
    COMMIT;`);
  const { rows: studies } = await source.query('SELECT * FROM study ORDER BY id');
  const { rows: members } = await source.query('SELECT * FROM member ORDER BY id');
  let now = 50;
  const clock = () => now;
  function act(member: number, method: string, path: string, body = {}, version = 1) {
    return transaction(async db => {
      const ctx: Context = {
        db, now, path, body, query: new URLSearchParams(), limit: 20, cursor: 0,
        me: members[member-1], study: studies[member === 3 ? 1 : 0], admin: member !== 2,
        tokenHash: Buffer.from(String(member)),
        request: new Request('https://test/' + path, { method, headers: { 'If-Match': String(version) } }),
      };
      const result = await social(ctx);
      assert.ok(result && !(result instanceof Response));
      return result;
    }, source);
  }

  await t.test('one reply level, idempotency, cross-study isolation and retained threads', async () => {
    const post = { id: randomUUID(), body: '공지' };
    const reply = { id: randomUUID(), body: '댓글', parent_id: post.id };
    const path = 'posts/' + post.id;
    assert.equal((await act(2, 'POST', 'posts', post)).status, 201);
    assert.equal((await act(2, 'POST', 'posts', post)).status, undefined);
    await assert.rejects(act(1, 'POST', 'posts', post), { status: 409 });
    await assert.rejects(act(3, 'GET', path), { status: 404 });
    await assert.rejects(act(3, 'POST', 'posts', reply), { status: 404 });
    await assert.rejects(act(1, 'PATCH', path, { body: 'x' }), { status: 403 });
    await act(1, 'POST', 'posts', reply);
    await assert.rejects(act(2, 'POST', 'posts', { ...reply, id: randomUUID(), parent_id: reply.id }), { status: 422 });
    await act(2, 'PATCH', path, { body: '수정' });
    await assert.rejects(act(1, 'DELETE', path), { status: 409 });
    await act(1, 'DELETE', path, {}, 2);
    const detail = (await act(1, 'GET', path)).data as { body: string, comments: { items: { id: string }[] } };
    assert.equal(detail.body, '');
    assert.equal(detail.comments.items[0].id, reply.id);
  });

  await t.test('startup catch-up, local rest day, response, preference, and revision', async () => {
    const pref = { kind: 'reminder', enabled: false };
    assert.deepEqual((await act(3, 'PUT', 'preferences', pref)).data, { ...pref, version: 2 });
    await assert.rejects(act(3, 'PUT', 'preferences', pref), { status: 409 });
    await runJobs(source, () => 86450 - 86401);
    assert.equal((await source.query('SELECT id FROM notification')).rowCount, 0);
    await runJobs(source, () => 86450 - 86400);
    assert.equal((await source.query("SELECT FROM notification WHERE kind='unanswered'")).rowCount, 2);
    await Promise.all([runJobs(source, clock), runJobs(source, clock)]);
    const events = await source.query('SELECT member_id,kind FROM notification ORDER BY member_id');
    assert.deepEqual(events.rows, [
      { member_id: 1, kind: 'reminder' }, { member_id: 2, kind: 'unanswered' }, { member_id: 3, kind: 'unanswered' },
    ]);
    await transaction(async db => {
      await db.query('UPDATE meeting SET starts=starts+86400,revision=2 WHERE id=1');
      await notifyMeeting({ db, study: studies[0], now } as Context, 'changed', 1, '1:2');
    }, source);
    const inbox = (await act(1, 'GET', 'inbox')).data as { items: { kind: string, invalid: boolean }[] };
    assert.equal(inbox.items[0].kind, 'changed');
    assert.equal(inbox.items[1].invalid, true);
    await runJobs(source, () => 86449);
    assert.equal((await source.query("SELECT FROM notification WHERE event_key='1:2' AND kind='unanswered'")).rowCount, 0);
    await runJobs(source, () => 86450);
    assert.deepEqual((await source.query(
      "SELECT member_id FROM notification WHERE kind='unanswered' AND event_key='1:2'")).rows, [{ member_id: 2 }]);
  });

  await t.test('correction retires a warning without backfilling muted warnings or previews', async () => {
    for (const kind of ['warning', 'preview']) await act(2, 'PUT', 'preferences', { kind, enabled: false });
    await transaction(async db => {
      await db.query('INSERT INTO participation(study_id,member_id,meeting_id,attended) VALUES(1,2,1,true)');
      const before = await notificationConditions(db, studies[0], now);
      await db.query(`UPDATE meeting SET closed_at=86450,enabled=true,n=1,m=1,rule_epoch=1 WHERE id=1`);
      await db.query(`INSERT INTO meeting(study_id,round_no,starts,weekday,start_min)
        VALUES (1,2,600000,2,600)`);
      await reconcile(db, studies[0], now, 'meeting:1:4', before);
    }, source);
    for (const kind of ['warning', 'preview']) await act(2, 'PUT', 'preferences', { kind, enabled: true }, 2);
    await transaction(async db => {
      const before = await notificationConditions(db, studies[0], now);
      await db.query('UPDATE participation SET presented=true WHERE meeting_id=1 AND member_id=1');
      await reconcile(db, studies[0], now, 'meeting:1:5', before);
      const result = await db.query("SELECT kind,invalid FROM notification WHERE kind IN ('warning','preview') ORDER BY id");
      assert.deepEqual(result.rows, [
        { kind: 'warning', invalid: true }, { kind: 'preview', invalid: false },
      ]);
    }, source);
  });

  await t.test('web rejection, device handoff, backoff, permanent rejection and inbox persistence', async () => {
    process.env.PUSH_TOKEN_KEY = randomBytes(32).toString('base64');
    const body = { push_token: 'android-token' };
    await assert.rejects(act(2, 'PUT', 'devices/current', body), { status: 403 });
    await act(3, 'PUT', 'devices/current', body);
    await act(1, 'PUT', 'devices/current', body);
    const devices = await source.query('SELECT member_id,push_token FROM session WHERE push_token IS NOT NULL');
    assert.equal(devices.rowCount, 1);
    assert.equal(devices.rows[0].member_id, 1);
    assert.ok(!devices.rows[0].push_token.includes(body.push_token));
    const join = (id: number) => transaction(db => notifyJoined(db, 1, id, now), source);
    await join(2);
    let sends = 0;
    const send = async (token: string) => {
      sends++;
      assert.equal(token, body.push_token);
      if (sends === 1) throw new Error('retry');
    };
    await Promise.all([drain(source, clock, send), drain(source, clock, send)]);
    assert.equal(sends, 1);
    now += 60;
    await drain(source, clock, send);
    assert.equal(sends, 2);
    // A reply while FCM is backing off cancels an outdated unanswered push.
    now = 599000;
    await source.query('UPDATE session SET expires_at=700000');
    await transaction(db => scheduledAlerts(db, 1, now), source);
    await drain(source, clock, async () => { throw new Error('retry'); });
    await source.query("INSERT INTO participation(study_id,member_id,meeting_id,response) VALUES(1,1,3,'no')");
    now += 60;
    await drain(source, clock, send);
    assert.equal(sends, 3); // only the schedule reminder
    // At 600000 seconds it is January 8 in Seoul and January 7 in UTC.
    await source.query('UPDATE meeting SET revision=revision+1 WHERE id=3');
    await transaction(db => scheduledAlerts(db, 1, now), source);
    await drain(source, clock, async () => { throw new Error('retry'); });
    await source.query("INSERT INTO rest(member_id,first_day,last_day) VALUES(1,'1970-01-08','1970-01-08')");
    now += 60;
    await drain(source, clock, send);
    assert.equal(sends, 3);
    const retired = await source.query(`SELECT d.state,d.attempts FROM delivery d JOIN notification n ON n.id=d.notification_id
      WHERE n.kind='reminder' AND n.event_key='3:2'`);
    assert.deepEqual(retired.rows, [{ state: 'failed', attempts: 1 }]);
    await join(4);
    await drain(source, clock, async () => { throw { code: 'messaging/registration-token-not-registered' }; });
    assert.equal((await source.query('SELECT FROM session WHERE push_token IS NOT NULL')).rowCount, 0);
    assert.equal((await source.query("SELECT FROM notification WHERE kind='joined' AND member_id=1")).rowCount, 2);
    assert.deepEqual((await source.query(
      "SELECT state FROM delivery d JOIN notification n ON d.notification_id=n.id WHERE kind='joined' ORDER BY notification_id",
    )).rows,
      [{ state: 'sent' }, { state: 'failed' }]);
  });
});
