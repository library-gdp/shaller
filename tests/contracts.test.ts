import assert from 'node:assert/strict';
import test from 'node:test';
import { responseJson } from '../apps/web/src/server/usecases/context.ts';
import { errorSchema, responseSchemas, sessionSchemas, type Member } from '../packages/contracts/responses.ts';

const me: Member = {
  id: 2, study_id: 1, nickname: '회원', joined_at: 100, status: 'active', version: 1,
  first_round: 1, left_at: null, excluded_from: null,
};

test('member pages reject private fields and invalid cursors', async () => {
  const schema = responseSchemas['GET members']!;
  const item = { ...me, resting: false, rests: [{ first_day: '2026-02-01', last_day: '2026-02-02' }] };
  const page = { items: [item], next: null };
  assert.deepEqual(await responseJson(schema, page).json(), page);
  for (const invalid of [
    { ...page, items: [{ ...item, personal_hash: 'secret' }] },
    { ...page, items: [{ ...item, rests: [{ ...item.rests[0], member_id: 2 }] }] },
    { ...page, next: '3' },
  ]) assert.throws(() => responseJson(schema, invalid), { status: 500, message: 'internal' });
});

test('only Android receives tokens and only join issues a personal link', () => {
  const token = 'a'.repeat(43);
  const web = { me, expires_at: 200 };
  const android = { ...web, token };
  const join = { ...android, personal_link: 'https://example.org/#personal=' + token };
  responseJson(sessionSchemas.web.sessions, web);
  responseJson(sessionSchemas.android.sessions, android);
  responseJson(sessionSchemas.android.join, join);
  assert.throws(() => responseJson(sessionSchemas.web.sessions, android), { status: 500 });
  assert.throws(() => responseJson(sessionSchemas.android.sessions, join), { status: 500 });
  assert.throws(() => responseJson(sessionSchemas.android.join, android), { status: 500 });
});

test('errors and nested comments reject unexpected fields', () => {
  responseJson(errorSchema, { error: 'internal' });
  assert.throws(() => responseJson(errorSchema, { error: 'internal', secret: 'secret' }), { status: 500 });
  const schema = responseSchemas['GET posts/:id']!;
  const post = {
    id: crypto.randomUUID(), study_id: 1, author_id: me.id, nickname: me.nickname, body: '글',
    parent_id: null, created_at: 100, deleted_at: null, version: 1,
  };
  const reply = { ...post, id: crypto.randomUUID(), parent_id: post.id };
  const thread = { ...post, comments: { items: [reply], next: null } };
  responseJson(schema, thread);
  Object.assign(reply, { token_hash: 'secret' });
  assert.throws(() => responseJson(schema, thread), { status: 500 });
});
