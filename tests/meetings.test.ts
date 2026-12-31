import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { types, transaction } from '../apps/web/src/server/db/index.ts';
import { migrate } from '../apps/web/src/server/db/migrate.ts';
import { runJobs } from '../apps/web/src/server/jobs/index.ts';
import { createStudy } from '../apps/web/src/server/usecases/accounts.ts';
import { digest, secret } from '../apps/web/src/server/usecases/credentials.ts';
import { handle } from '../apps/web/src/server/usecases/http.ts';
import './fixtures/audit.ts';

const connectionString = process.env.TEST_DATABASE_URL;

test('responses, scheduling, materials, closure, correction and study boundaries', { skip: !connectionString }, async t => {
  process.env.APP_ORIGIN = 'https://example.test';
  const schema = 'meetings_' + crypto.randomUUID().replaceAll('-', '');
  const source = new pg.Pool({ connectionString, types, options: '-c search_path=' + schema });
  await source.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    await source.query('DROP SCHEMA ' + schema + ' CASCADE');
    await source.end();
  });
  await migrate(source);
  const tokens = [secret(), secret(), secret()];
  const now = Math.floor(Date.now() / 1000);
  const { first, other } = await transaction(async db => {
    const create = () => createStudy(db, {
      name: 'Test', nickname: 'Host', zone: 'Asia/Seoul', weekday: 1, start_min: 60,
      login_id: crypto.randomUUID(), password: 'example-pass',
    }, Date.UTC(2090, 0, 1) / 1000);
    const first = await create();
    const other = await create();
    await db.query('UPDATE study SET n=1 WHERE id=$1', [first.study.id]);
    await db.query(`INSERT INTO member (study_id,nickname,joined_at,first_round,login_id,password_hash)
                    VALUES ($1,'Kim',1,1,'guest','hash')`, [first.study.id]);
    for (const [index, token] of tokens.entries()) {
      await db.query(`INSERT INTO session (token_hash,member_id,platform,expires_at)
                      VALUES ($1,$2,'android',$3)`, [digest(token), index + 1, now + 3600]);
    }
    return { first, other };
  }, source);

  function call(method: string, path: string, member: number, version?: number, body?: object) {
    const headers = new Headers({ authorization: 'Bearer ' + tokens[member - 1], 'if-member': String(member) });
    if (version) headers.set('if-match', String(version));
    if (body && !(body instanceof FormData)) headers.set('content-type', 'application/json');
    return handle(new Request(process.env.APP_ORIGIN + '/api/v1/' + path, {
      method, headers, body: body instanceof FormData ? body : JSON.stringify(body),
    }), source);
  }
  async function json(request: Promise<Response>, status = 200) {
    const response = await request;
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const get = (path: string, member = 1, status = 200) => json(call('GET', path, member), status);
  const base = 'meetings/' + first.meeting.id;
  const put = (path: string, body: object, version: number, member = 3, status = 200) =>
    json(call('PUT', base + '/' + path, member, version, body), status);
  const post = (path: string, body: object, version: number, member = 1, status = 200) =>
    json(call('POST', base + '/' + path, member, version, body), status);

  await get(base, 2, 404);
  await get('members/2/history', 1, 404);
  await get('stats?member_id=2', 1, 404);
  await put('records/2', { attended: true }, 1, 1, 404);
  await put('records/1', { attended: true }, 1, 3, 403);
  await post('schedule', { kind: 'carry' }, 1, 3, 403);
  assert.equal((await put('response', { response: 'yes' }, 1)).current_count, 1);
  await put('response', { response: 'no' }, 1, 1, 409);
  const attending = await put('response', { response: 'yes' }, 2, 1);
  assert.equal(attending.current_count, 2);
  const declined = await put('response', { response: 'no' }, 3, 1);
  assert.equal(declined.current_count, 1);
  const both = await put('response', { response: 'yes' }, 4, 1);
  assert.equal(both.current_count, 2);
  await post('schedule', { kind: 'change', starts: -1 }, 5, 1, 422);
  const confirmed = await put('response', { response: 'yes' }, 5);
  const signup = await put('signup', {}, confirmed.version);
  assert.equal(signup.participants[1].signed_up, true);
  assert.equal(signup.participants[1].title, null);

  const link = { id: crypto.randomUUID(), url: 'https://example.test/doc' };
  await post('materials', { ...link, url: 'http://example.test' }, 7, 3, 422);
  await post('materials', link, 7, 3, 201);
  await post('materials', link, 7, 3);
  await post('materials', { ...link, url: link.url + '2' }, 8, 3, 409);
  const file = new FormData();
  const id = crypto.randomUUID();
  file.set('id', id);
  for (const invalid of [
    new File(['%PDF-1.4\n%%EOF'], 'bad.pdf'),
    new File([Uint8Array.of(255, 216, 255, 255, 217)], 'bad.jpg'),
    new File([Buffer.from('89504e470d0a1a0a0000000d494844520000000049454e44ae426082', 'hex')], 'bad.png'),
  ]) {
    file.set('file', invalid);
    await post('materials', file, 8, 3, 422);
  }
  file.set('file', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.txt'));
  await post('materials', file, 8, 3, 413);
  file.set('file', new File(['테스트'], '파일.txt'));
  await post('materials', file, 8, 3, 201);
  await post('materials', file, 8, 3);

  const changed = await post('schedule', {
    kind: 'change', starts: signup.starts + 60,
  }, 9);
  assert.equal(changed.current_count, 2);
  assert.equal(changed.starts, signup.starts + 60);
  await runJobs(source, () => signup.starts - 86400);
  assert.equal((await source.query("SELECT FROM notification WHERE kind='reminder' AND event_key='1:2'")).rowCount, 0);
  await runJobs(source, () => changed.starts - 86400);
  assert.equal((await source.query("SELECT FROM notification WHERE kind='reminder' AND event_key='1:2'")).rowCount, 2);
  const carry = await post('schedule', { kind: 'carry' }, 10);
  await post('schedule', { kind: 'carry' }, 10, 1, 409);
  assert.equal(carry.current_count, 0);
  assert.equal(carry.round_no, first.meeting.round_no);
  assert.ok(carry.starts > changed.starts);
  assert.equal(carry.revision, 3);
  const unanswered = async () => (await source.query(
    "SELECT member_id,event_key FROM notification WHERE kind='unanswered' AND member_id IN (1,3) AND NOT invalid ORDER BY member_id")).rows;
  await runJobs(source, () => changed.starts - 86400);
  await runJobs(source, () => carry.starts - 86401);
  assert.deepEqual(await unanswered(), []);
  await Promise.all([runJobs(source, () => carry.starts - 86400), runJobs(source, () => carry.starts - 86400)]);
  assert.deepEqual(await unanswered(), [1, 3].map(member_id => ({ member_id, event_key: carry.id + ':3' })));
  assert.equal(carry.participants[1].signed_up, true);
  assert.equal(carry.materials.length, 2);
  assert.equal(carry.materials[0].content, undefined);
  assert.equal((await get('materials/' + link.id)).url, link.url);
  const stale = handle(new Request(process.env.APP_ORIGIN + '/api/v1/materials/' + id, {
    headers: { authorization: 'Bearer ' + tokens[0], 'if-member': '2' },
  }), source);
  assert.deepEqual(await json(stale, 409), { error: 'member_changed' });
  const download = await call('GET', 'materials/' + id, 1);
  assert.match(download.headers.get('content-disposition')!, /^attachment/);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await download.text(), '테스트');
  await get('materials/' + id, 2, 404);

  await put('signup', { title: 'SQL' }, 11);
  await put('records/3', {}, 12, 3, 422);
  await put('records/3', { attended: true }, 12);
  assert.equal((await get('stats?member_id=3')).items[0].attendances, 0);
  // Force next-meeting creation to fail after the current row has been closed.
  await source.query('ALTER TABLE meeting ADD CONSTRAINT no_next CHECK (round_no=1)');
  await post('close', {}, 13, 1, 500);
  await source.query('ALTER TABLE meeting DROP CONSTRAINT no_next');
  assert.equal((await get('meetings/current')).version, 13);
  const competing = await Promise.all([1, 2].map(() => call('POST', base + '/close', 1, 13, {})));
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
  const completed = await competing.find(r => r.ok)!.json();
  assert.deepEqual(completed.evaluation, (await get('stats')).items);
  assert.equal(completed.evaluation[1].warnings, 1);
  assert.equal('warningRounds' in completed.evaluation[1], false);
  assert.equal((await get('meetings/current')).round_no, 2);
  assert.equal((await get('meetings/current', 2)).id, other.meeting.id);
  assert.equal((await get('stats?member_id=3')).items[0].warnings, 1);
  await put('records/3', { presented: true }, 14, 3, 403);
  await put('records/3', { presented: true }, 14, 1);
  const stats = (await get('stats?member_id=3')).items[0];
  assert.equal(stats.attendances, 1);
  assert.equal(stats.presentations, 1);
  assert.equal(stats.warnings, 0);
  const events = await source.query(
    "SELECT kind,invalid FROM notification WHERE member_id=3 AND kind IN ('signup','warning') ORDER BY id");
  assert.deepEqual(events.rows, [{ kind: 'signup', invalid: false }, { kind: 'warning', invalid: true }]);
  assert.equal((await get('members/3/history')).items[0].presented, true);
  assert.equal((await get('talks?q=kim')).items[0].title, 'SQL');
  assert.equal((await get('talks?q=sql')).items[0].member_id, 3);
  assert.equal((await get('talks?q=sql', 2)).items.length, 0);
  const date = new Date((carry.starts + 9 * 3600) * 1000).toISOString().slice(0, 10);
  assert.equal((await get('meetings?from=' + date + '&to=' + date)).items.length, 1);
  assert.equal((await get('meetings?limit=1')).next, 1);
  assert.equal((await get('meetings?cursor=1')).next, null);
  await get('meetings?from=2026-02-30', 1, 422);

  const otherBase = 'meetings/' + other.meeting.id;
  await json(call('PUT', otherBase + '/signup', 2, 1, {}));
  const document = await PDFDocument.create();
  document.addPage();
  const image = sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } });
  const valid = [
    new File([new Uint8Array(await document.save())], 'sample.pdf'),
    new File([new Uint8Array(await image.png().toBuffer())], 'sample.png'),
    new File([new Uint8Array(await image.jpeg().toBuffer())], 'sample.jpg'),
  ];
  for (const [index, item] of valid.entries()) {
    file.set('id', crypto.randomUUID());
    file.set('file', item);
    await json(call('POST', otherBase + '/materials', 2, index + 2, file), 201);
  }
});
