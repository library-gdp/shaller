import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { handle } from '../apps/web/src/server/usecases/http.ts';
import { initialize, recover } from '../apps/web/src/server/admin.ts';
import { types } from '../apps/web/src/server/db/index.ts';
import { migrate } from '../apps/web/src/server/db/migrate.ts';

const origin = 'https://study.example';
process.env.APP_ORIGIN = origin;
process.env.ANDROID_ORIGIN = 'https://localhost';
const url = origin + '/api/v1/';

test('web CSRF, app preflight and request boundary', async () => {
  const response = await handle(new Request(url + 'csrf'));
  assert.match(response.headers.get('set-cookie')!, /__Host-.*Secure; HttpOnly; SameSite=Lax/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { csrf } = await response.json();
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  for (const headers of [{ origin, cookie, 'x-csrf-token': '' }, { origin: 'https://other.example', cookie, 'x-csrf-token': csrf }]) {
    assert.equal((await handle(new Request(url + 'sessions', { method: 'POST', headers }))).status, 403);
  }
  const preflight = await handle(new Request(url + 'sessions', { method: 'OPTIONS', headers: { origin: 'https://localhost' } }));
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal((await handle(new Request(url + 'sessions', { method: 'POST', headers: { 'x-platform': 'android' },
    body: 'x'.repeat(300000) }))).status, 413);
});

type Login = { me: { id: number }; token: string };
const secret = (link: string) => new URL(link).hash.split('=')[1];
const settings = { name: 'study', weekday: 5, start_min: 120, end_min: 180, lead_min: 0,
  minimum: 2, enabled: true, n: 5, m: 2 };
const input = () => ({ ...settings, create_key: randomUUID(), zone: 'UTC', nickname: '운영자' });

test('study isolation, session lifecycle and atomic account commands', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const schema = 'auth_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, types, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  });
  await pool.query('CREATE SCHEMA ' + schema);
  await migrate(pool);

  async function api(status: number, action: string, user?: Login, body?: object, version?: number) {
    const [method, path] = action.split(' ');
    const headers = new Headers({ 'x-platform': 'android', 'content-type': 'application/json' });
    if (user) {
      headers.set('authorization', 'Bearer ' + user.token);
      headers.set('if-member', String(user.me.id));
    }
    if (version) headers.set('if-match', String(version));
    const response = await handle(new Request(url + path, { method, headers, body: JSON.stringify(body) }), pool);
    const result = status === 204 ? null : await response.json();
    assert.equal(response.status, status, action + ' ' + response.status + ' ' + result?.error);
    assert.doesNotMatch(JSON.stringify(result), /personal_hash|invite_hash|create_key/);
    return result;
  }

  // Midnight in Seoul, still the previous day in UTC.
  let instant = Date.parse('2026-03-01T15:00:00Z');
  t.mock.method(Date, 'now', () => instant);
  const first = await initialize({ ...input(), zone: 'Asia/Seoul' }, pool);
  await assert.rejects(initialize(input(), pool), { status: 409 });
  const admin = await api(201, 'POST sessions', undefined, { secret: secret(first.personal_link) });
  const invite = await api(201, 'POST study/invite', admin, {}, 1);
  const rotations = await Promise.all([1, 2].map(() => handle(new Request(url + 'study/invite', {
    method: 'POST', headers: { 'if-member': String(admin.me.id), 'if-match': '2', authorization: 'Bearer ' + admin.token },
  }), pool)));
  assert.deepEqual(rotations.map(r => r.status).sort(), [201, 409]);
  await api(422, 'POST join', undefined, { secret: secret(invite.invite_link), nickname: 'guest' });
  const current = await rotations.find(r => r.status === 201)!.json();
  const invitation = { secret: secret(current.invite_link), nickname: 'guest' };
  const guest = await api(201, 'POST join', undefined, invitation);
  assert.deepEqual(await api(200, 'POST links/preview', guest, { kind: 'invite', secret: invitation.secret }),
    { valid: true, same: true });
  await api(409, 'POST join', guest, invitation);
  await api(403, 'POST studies', guest, input());
  await pool.query('UPDATE meeting SET deadline=0');
  await api(409, 'POST me/leave', admin, {}, 1);
  assert.equal((await pool.query('SELECT decision FROM meeting')).rows[0].decision, 'required');
  await api(409, 'PATCH me', { ...guest, me: admin.me }, { nickname: 'bad' }, 1);
  await api(422, 'POST me/rest', guest, { first_day: '2026-02-30', last_day: '2026-03-03' });
  assert.deepEqual(await api(409, 'GET members', { ...guest, me: admin.me }), { error: 'member_changed' });
  const past = { first_day: '2026-03-01', last_day: '2026-03-01' };
  const today = { first_day: '2026-03-02', last_day: '2026-03-02' };
  const future = { first_day: '2026-03-03', last_day: '2026-03-05' };
  await api(201, 'POST me/rest', guest, future);
  await api(201, 'POST me/rest', guest, past);
  const before = await api(200, 'GET members', admin);
  assert.deepEqual(before.items[0].rests, []);
  assert.equal(before.items[1].resting, false);
  assert.deepEqual(before.items[1].rests, [future]);
  await api(201, 'POST me/rest', guest, today);
  const list = await api(200, 'GET members?limit=1&cursor=1', admin);
  assert.equal(list.items[0].resting, true);
  assert.deepEqual(list.items[0].rests, [today, future]);
  assert.equal(list.next, null);
  assert.equal((await api(200, 'PATCH me', guest, { nickname: 'new' }, 1)).version, 2);
  await api(409, 'PATCH me', guest, { nickname: 'stale' }, 1);
  assert.equal((await api(200, 'PUT study', admin, { ...settings, m: 3 }, 3)).rule_epoch, 2);

  await t.test('rule changes preserve suppression of historical warnings and allow new previews', async () => {
    for (const kind of ['warning', 'preview']) {
      await api(200, 'PUT preferences', guest, { kind, enabled: false }, 1);
    }
    const strict = { ...settings, n: 1, m: 1 };
    await api(200, 'PUT study', admin, strict, 4);
    const current = await api(200, 'GET meetings/current', guest);
    const path = 'meetings/' + current.id;
    const proceed = await api(200, 'POST ' + path + '/decision', admin, { kind: 'proceed' }, current.version);
    const record = await api(200, 'PUT ' + path + '/records/' + guest.me.id, guest, { attended: true }, proceed.version);
    const { closed } = await api(200, 'POST ' + path + '/close', admin, {}, record.version);
    for (const kind of ['warning', 'preview']) {
      await api(200, 'PUT preferences', guest, { kind, enabled: true }, 2);
    }
    await api(200, 'PUT ' + path + '/records/' + admin.me.id, admin, { attended: true }, closed.version);
    assert.deepEqual((await api(200, 'GET inbox', guest)).items, []);
    await api(200, 'PUT study', admin, settings, 5);
    assert.deepEqual((await api(200, 'GET inbox', guest)).items, []);
    await api(200, 'PUT study', admin, strict, 6);
    const inbox = await api(200, 'GET inbox', guest);
    assert.deepEqual(inbox.items.map((event: { kind: string }) => event.kind), ['preview']);
  });

  const second = input();
  await pool.query('ALTER TABLE meeting ADD CONSTRAINT inject_failure CHECK (study_id=1)');
  await api(500, 'POST studies', admin, second);
  assert.equal((await pool.query('SELECT id FROM study')).rowCount, 1);
  await pool.query('ALTER TABLE meeting DROP CONSTRAINT inject_failure');
  const created = await api(201, 'POST studies', admin, second);
  assert.equal(created.meeting.round_no, 1);
  await api(409, 'POST studies', admin, second);
  assert.equal((await api(200, 'GET study', admin)).study.id, first.study.id);
  await api(404, 'POST members/' + created.study.admin_id + '/expel', admin, {}, 1);
  const another = await api(201, 'POST sessions', guest, { secret: secret(created.personal_link) });
  await api(401, 'GET study', guest);
  await api(422, 'POST sessions', another, { secret: 'x'.repeat(43) });
  assert.equal((await api(200, 'GET study', another)).study.id, created.study.id);

  const proof = await handle(new Request(url + 'csrf'), pool);
  const session = { secret: secret(guest.personal_link) };
  const web = await handle(new Request(url + 'sessions', {
    method: 'POST', headers: { origin, 'x-csrf-token': (await proof.json()).csrf,
      cookie: proof.headers.get('set-cookie')!.split(';')[0], 'content-type': 'application/json' },
    body: JSON.stringify(session),
  }), pool);
  assert.equal(web.status, 201);
  assert.equal((await web.json()).token, undefined);
  const webRequest = () => handle(new Request(url + 'study',
    { headers: { cookie: web.headers.get('set-cookie')!.split(';')[0] } }), pool);
  assert.equal((await webRequest()).status, 200);
  const device = await api(201, 'POST sessions', undefined, session);
  const target = 'POST members/' + guest.me.id;
  const next = await api(200, target + '/reissue', admin, {}, 2);
  assert.equal((await webRequest()).status, 401);
  await api(401, 'GET study', device);
  await api(422, 'POST sessions', undefined, session);
  const renewed = await api(201, 'POST sessions', undefined, { secret: secret(next.personal_link) });
  await api(204, target + '/expel', admin, {}, 3);
  await api(401, 'GET study', renewed);
  assert.equal((await api(200, 'GET members', admin)).items.length, 1);
  const left = await api(201, 'POST join', undefined, invitation);
  await api(204, 'POST me/leave', left, {}, 1);
  await api(401, 'GET study', left);
  await api(204, 'DELETE sessions/current', another);
  await api(401, 'GET study', another);
  await recover(first.study.id, pool);
  await api(401, 'GET study', admin);

  const expiring = await api(201, 'POST sessions', undefined, { secret: secret(created.personal_link) });
  await api(200, 'GET study', expiring);
  instant = expiring.expires_at * 1000;
  await api(401, 'GET study', expiring);

  instant += 61000;
  const preview = { kind: 'invite', secret: invitation.secret };
  for (let i = 0; i < 60; i++) await api(200, 'POST links/preview', undefined, preview);
  await api(429, 'POST links/preview', undefined, preview);
  // The rejected 61st attempt also counts against the 120 requests per IP.
  const differentLink = { ...preview, secret: 'x'.repeat(43) };
  for (let i = 0; i < 59; i++) await api(200, 'POST links/preview', undefined, differentLink);
  await api(429, 'POST links/preview', undefined, differentLink);
  instant += 60000;
  await api(200, 'POST links/preview', undefined, preview);
});
