import { randomUUID } from 'node:crypto';
import { readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { hashPassword, verifyPassword } from '../apps/web/src/server/usecases/credentials.ts';
import { handle } from '../apps/web/src/server/usecases/http.ts';
import { writeAudit } from '../apps/web/src/server/audit.ts';
import { recover } from '../apps/web/src/server/admin.ts';
import { types } from '../apps/web/src/server/db/index.ts';
import { migrate } from '../apps/web/src/server/db/migrate.ts';
import { auditDir } from './fixtures/audit.ts';

const origin = 'https://study.example';
process.env.APP_ORIGIN = origin;
process.env.ANDROID_ORIGIN = 'https://localhost';
const url = origin + '/api/v1/';

test('an unsafe audit destination cannot expose records or change the request result', async t => {
  const target = join(auditDir, 'private');
  await writeFile(target, 'unchanged', { mode: 0o600 });
  await symlink(target, join(auditDir, '1970-01-01.jsonl'));
  const info = t.mock.method(console, 'info', () => {});
  const error = t.mock.method(console, 'error', () => {});
  await writeAudit({ time: 1, study: 10, actor: 20, action: 'POST members/30/recovery', target: '30' }, 201);
  assert.equal(await readFile(target, 'utf8'), 'unchanged');
  assert.equal(info.mock.callCount(), 0);
  assert.equal(error.mock.callCount(), 1);
  const record = JSON.parse(error.mock.calls[0].arguments[0]);
  assert.equal(record.event, 'audit.write_failed');
  assert.deepEqual(Object.keys(record).sort(), ['app', 'event', 'level', 'logType', 'schema', 'time']);
});

test('password verification uses a fresh salt and does not accept an unknown account', async () => {
  const password = '학습 모임 2026';
  const hash = await hashPassword(password);
  assert.notDeepEqual(hash, await hashPassword(password));
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword(password + ' ', hash), false);
  assert.equal(await verifyPassword(password), false);
});

test('web CSRF, app preflight and request boundary', async t => {
  const info = t.mock.method(console, 'info', () => {});
  const error = t.mock.method(console, 'error', () => {});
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
  assert.equal(info.mock.callCount() + error.mock.callCount(), 0);
});

type Login = { me: { id: number }; token: string };
const secret = (link: string) => new URL(link).hash.split('=')[1];
const schedule = { name: 'study', weekday: 5, start_min: 120 };
const settings = { ...schedule, enabled: true, n: 5, m: 2 };
const password = 'fixture-password';
const input = () => ({ ...schedule, login_id: randomUUID(), password, zone: 'UTC', nickname: '운영자' });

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
    const result = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, action + ' ' + response.status + ' ' + result?.error);
    assert.doesNotMatch(JSON.stringify(result), /password_hash|invite_code|link_hash|reset_hash|fixture-password/);
    return result;
  }

  // Midnight in Seoul, still the previous day in UTC.
  let instant = Date.parse('2026-03-01T15:00:00Z');
  t.mock.method(Date, 'now', () => instant);
  const owner = { ...input(), zone: 'Asia/Seoul' };
  await api(422, 'POST studies', undefined, { ...owner, password: 'short' });
  await api(422, 'POST studies', undefined, { ...owner, login_id: 'two words' });
  await api(422, 'POST studies', undefined, { ...owner, zone: '+09:00' });
  await api(422, 'POST studies', undefined, { ...owner, enabled: false });
  const admin = await api(201, 'POST studies', undefined, owner);
  const first = await api(200, 'GET study', admin);
  assert.equal(first.admin, true);
  assert.equal(first.study.admin_id, admin.me.id);
  assert.equal(first.study.enabled, true);
  assert.equal(first.study.n, 3);
  assert.equal(first.study.m, 1);
  assert.equal((await api(200, 'GET meetings/current', admin)).round_no, 1);
  assert.equal((await api(200, 'GET members', admin)).items.length, 1);
  await api(409, 'POST studies', admin, input());
  await api(409, 'POST studies', undefined, owner);
  assert.equal((await pool.query('SELECT FROM study')).rowCount, 1);

  assert.equal((await api(200, 'GET study/invite', admin)).invite_link, null);
  const invite = await api(201, 'POST study/invite', admin, {}, 1);
  const ownerLogin = { login_id: owner.login_id, password };
  const signedIn = await api(201, 'POST sessions', undefined, ownerLogin);
  assert.deepEqual(await api(200, 'GET study/invite', signedIn), invite);
  assert.deepEqual(await api(200, 'POST study/invite', signedIn, {}, 2), invite);
  const info = t.mock.method(console, 'info', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const rotations = await Promise.all([1, 2].map(() => handle(new Request(url + 'study/invite/rotate', {
    method: 'POST', headers: { 'if-member': String(admin.me.id), 'if-match': '2', authorization: 'Bearer ' + admin.token },
  }), pool)));
  assert.deepEqual(rotations.map(r => r.status).sort(), [201, 409]);
  assert.equal(info.mock.callCount() + error.mock.callCount(), 0);
  info.mock.restore();
  error.mock.restore();
  const auditFile = join(auditDir, '2026-03-01.jsonl');
  assert.equal((await stat(auditFile)).mode & 0o777, 0o600);
  const audit = (await readFile(auditFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    .filter(entry => entry.action === 'POST study/invite/rotate');
  assert.deepEqual(audit.sort((a, b) => a.status - b.status), [201, 409].map(status => ({
    time: instant / 1000, study: first.study.id, actor: admin.me.id, action: 'POST study/invite/rotate',
    target: String(first.study.id), status,
  })));
  const session = { login_id: 'guest-id', password };
  const current = await rotations.find(r => r.status === 201)!.json();
  const invitation = { secret: secret(current.invite_link), nickname: 'guest', ...session };
  await api(422, 'POST join', undefined, { ...invitation, secret: secret(invite.invite_link) });
  const guest = await api(201, 'POST join', undefined, invitation);
  assert.equal((await api(200, 'GET study', guest)).admin, false);
  assert.equal((await api(200, 'GET meetings/current', guest)).round_no, 1);
  assert.deepEqual(await api(200, 'POST invite/preview', guest, { secret: invitation.secret }), { valid: true });
  await api(409, 'POST join', guest, { ...invitation, login_id: 'new' });
  await api(409, 'POST join', undefined, invitation);
  await api(409, 'POST join', undefined, { ...invitation, login_id: owner.login_id });
  await api(409, 'POST studies', guest, input());
  await api(403, 'GET study/invite', guest);
  await api(403, 'POST study/invite', guest, {}, 3);
  await api(403, 'POST study/invite/rotate', guest, {}, 3);
  await api(409, 'POST me/leave', admin, {}, 1);
  const hashes = (await pool.query('SELECT password_hash FROM member')).rows;
  assert.equal(hashes.length, 2);
  assert.notDeepEqual(hashes[0].password_hash, hashes[1].password_hash);
  assert.ok(!hashes.some(row => row.password_hash.includes(password)));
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
    const record = await api(200, 'PUT ' + path + '/records/' + guest.me.id, guest, { attended: true }, current.version);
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
  await api(500, 'POST studies', undefined, second);
  assert.equal((await pool.query('SELECT id FROM study')).rowCount, 1);
  await pool.query('ALTER TABLE meeting DROP CONSTRAINT inject_failure');
  const another = await api(201, 'POST studies', undefined, second);
  await api(409, 'POST join', another, invitation);
  await api(409, 'POST join', undefined, { ...invitation, login_id: second.login_id });
  assert.equal((await api(200, 'GET study', admin)).study.id, first.study.id);
  await api(404, 'POST members/' + another.me.id + '/expel', admin, {}, 1);
  await api(404, 'POST members/' + another.me.id + '/recovery', admin, {}, 1);
  await api(403, 'POST members/' + admin.me.id + '/recovery', admin, {}, 1);
  await api(403, 'POST members/' + admin.me.id + '/recovery', guest, {}, 1);
  const concurrent = await Promise.all([1, 2].map(() => handle(new Request(url + 'join', {
    method: 'POST', headers: { 'x-platform': 'android', 'content-type': 'application/json' },
    body: JSON.stringify({ ...invitation, login_id: 'additional' }),
  }), pool)));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409]);
  const additional = await concurrent.find(r => r.ok)!.json();
  await api(403, 'POST members/' + guest.me.id + '/recovery', additional, {}, 2);
  assert.equal((await api(200, 'GET members', admin)).items.length, 3);
  await api(401, 'POST sessions', undefined, { ...session, password: 'incorrect' });
  await api(401, 'POST sessions', undefined, { ...session, login_id: 'unknown' });

  const proof = await handle(new Request(url + 'csrf'), pool);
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
  assert.equal((await api(200, 'GET members/' + guest.me.id + '/history', device)).items[0].attended, true);
  const target = 'POST members/' + guest.me.id;
  const issue = async () => {
    const result = await api(201, target + '/recovery', admin, {}, 2);
    assert.equal(result.expires_at, instant / 1000 + 1800);
    return { secret: secret(result.recovery_link) };
  };
  const open = (status: number, body: object) => api(status, 'POST recovery/open', undefined, body);
  const finish = (status: number, reset_token: string, password?: string) =>
    api(status, 'POST recovery/finish', undefined, { reset_token, password });

  const expired = await issue();
  instant += 1800000;
  assert.deepEqual(await open(422, expired), { error: 'invalid_link' });
  const old = await issue();
  const single = await issue();
  const stored = (await pool.query('SELECT link_hash,reset_hash FROM account_recovery')).rows[0];
  assert.equal(stored.link_hash.length, 32);
  assert.equal(stored.reset_hash, null);
  await open(422, old);
  await api(422, 'POST sessions', undefined, single);
  const responses = await Promise.all([1, 2].map(() => handle(new Request(url + 'recovery/open', {
    method: 'POST', headers: { 'x-platform': 'android', 'content-type': 'application/json' },
    body: JSON.stringify(single),
  }), pool)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 422]);
  const grant = await responses.find(r => r.ok)!.json();
  assert.equal(grant.login_id, session.login_id);
  assert.equal(grant.token, undefined);
  assert.equal((await pool.query('SELECT link_hash FROM account_recovery')).rows[0].link_hash, null);
  await api(401, 'GET study', { ...guest, token: grant.reset_token });
  await finish(204, grant.reset_token);
  await finish(422, grant.reset_token, 'changed-pass');
  await open(422, single);
  const same = await api(201, 'POST sessions', undefined, session);
  assert.equal(same.me.id, guest.me.id);
  assert.equal((await webRequest()).status, 200);
  await api(200, 'GET study', device);
  const cancelled = await open(200, await issue());
  const nearExpiry = await issue();
  await finish(422, cancelled.reset_token, 'changed-pass');
  instant += 1799000;
  const tooLate = await open(200, nearExpiry);
  instant += 1000;
  await finish(422, tooLate.reset_token, 'changed-pass');

  const replacing = await issue();
  const reset = await open(200, replacing);
  await finish(422, replacing.secret, 'changed-pass');
  await finish(422, reset.reset_token, 'short');
  await finish(204, reset.reset_token, 'changed-pass');
  await finish(422, reset.reset_token, 'different-pass');
  await open(422, replacing);
  assert.equal((await webRequest()).status, 401);
  for (const previous of [device, guest, same]) await api(401, 'GET study', previous);
  await api(401, 'POST sessions', undefined, session);
  const newLogin = { ...session, password: 'changed-pass' };
  const renewed = await api(201, 'POST sessions', undefined, newLogin);
  assert.equal(renewed.me.nickname, 'new');
  const pending = await api(201, target + '/recovery', admin, {}, 3);
  await api(204, target + '/expel', admin, {}, 3);
  await open(422, { secret: secret(pending.recovery_link) });
  await api(401, 'GET study', renewed);
  await api(401, 'POST sessions', undefined, newLogin);
  await api(204, 'POST me/leave', additional, {}, 1);
  await api(401, 'GET study', additional);
  assert.equal((await api(200, 'GET members', admin)).items.length, 1);
  await api(204, 'DELETE sessions/current', another);
  await api(401, 'GET study', another);

  const host = await recover(first.study.id, pool);
  const operator = await open(200, { secret: secret(host.recovery_link) });
  assert.equal(operator.login_id, owner.login_id);
  await api(200, 'GET study', admin);
  await finish(204, operator.reset_token, 'renewed-password');
  await api(401, 'GET study', admin);
  await api(401, 'GET study', signedIn);
  const expiring = await api(201, 'POST sessions', undefined, { login_id: owner.login_id, password: 'renewed-password' });
  await api(200, 'GET study', expiring);
  instant = expiring.expires_at * 1000;
  await api(401, 'GET study', expiring);

  instant += 61000;
  for (let attempt = 0; attempt < 10; attempt++) {
    await api(401, 'POST sessions', undefined, { login_id: 'unknown', password });
  }
  await api(429, 'POST sessions', undefined, { login_id: 'unknown', password });
  instant += 61000;
  const preview = { secret: invitation.secret };
  for (let i = 0; i < 60; i++) await api(200, 'POST invite/preview', undefined, preview);
  await api(429, 'POST invite/preview', undefined, preview);
  // The rejected 61st attempt also counts against the 120 requests per IP.
  const differentLink = { ...preview, secret: 'x'.repeat(43) };
  for (let i = 0; i < 59; i++) await api(200, 'POST invite/preview', undefined, differentLink);
  await api(429, 'POST invite/preview', undefined, differentLink);
  instant += 60000;
  await api(200, 'POST invite/preview', undefined, preview);
});

test('internal API errors log an opaque request ID and safe route, without user data', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const source = new pg.Pool();
  t.after(() => source.end());
  t.mock.method(source, 'connect', () => {
    throw Object.assign(new Error('secret'), { code: '42703', detail: 'secret' });
  });
  for (const [route, template] of [['sessions', 'sessions'], ['studies', 'studies'], ['secret', 'unknown'],
    ['meetings/123456/close', 'meetings/:id/close']]) {
    const response = await handle(new Request(url + route + '?secret', {
      method: 'POST', headers: { 'x-platform': 'android', cookie: 'secret', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    }), source);
    assert.deepEqual(await response.json(), { error: 'internal' });
    assert.equal(response.status, 500);
    const message = log.mock.calls.at(-1)!.arguments[0];
    assert.doesNotMatch(message, /secret|meetings\/123456|[\r\n]/);
    const event = JSON.parse(message);
    assert.equal(event.requestId, response.headers.get('x-request-id'));
    assert.equal(event.path, '/api/v1/' + template);
    assert.equal(event.event, 'http.request');
    assert.equal(event.level, 'error');
    assert.equal(event.logType, 'app');
    assert.equal(event.method, 'POST');
    assert.equal(event.status, 500);
    assert.ok(Number.isInteger(event.durationMs) && event.durationMs >= 0);
    assert.equal(event.category, 'postgres');
    assert.equal(event.postgres, '42703');
  }
  assert.equal(log.mock.callCount(), 4);
});
