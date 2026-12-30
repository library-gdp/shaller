import test from 'node:test';
import assert from 'node:assert/strict';
import { accessLink, client } from '../packages/ui/api.ts';
import type { Platform } from '../packages/ui/platform.ts';

const platform: Platform = {
  origin: 'https://study.invalid',
  readToken: async () => 'android-session',
  writeToken: async () => {},
  onLink: () => () => {},
  onDevice: () => () => {},
  onPush: () => () => {},
  requestPush: async () => false,
  download: async () => {},
  share: async () => {},
  copy: async () => {},
  open: async () => {},
};

test('접속 링크는 지정한 종류와 길이의 조각만 해석한다', () => {
  const origin = platform.origin + '/';
  const secret = 'a'.repeat(41) + '-_';
  for (const kind of ['recovery', 'invite']) {
    assert.deepEqual(accessLink(origin + '#' + kind + '=' + secret), { kind, secret });
  }
  for (const suffix of ['?recovery=' + secret, '#invite=short', '#invite=' + secret + '&extra=1', '#admin=' + secret]) {
    assert.equal(accessLink(origin + suffix), null);
  }
});

test('웹 읽기와 수정은 같은 구성원에 묶고 수정에 CSRF와 버전을 보낸다', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    if (url.endsWith('/csrf')) return Response.json({ csrf: 'proof' });
    const headers = new Headers(init.headers);
    assert.equal(headers.get('If-Member'), '12');
    if (init.method === 'GET') return Response.json({ version: 4 });
    assert.equal(headers.get('X-CSRF-Token'), 'proof');
    assert.equal(headers.get('If-Match'), '4');
    assert.equal(init.body, JSON.stringify({ nickname: '한결' }));
    return new Response(null, { status: 204 });
  });
  const api = client(undefined, 12);
  assert.deepEqual(await api.get('study'), { version: 4 });
  assert.equal(await api.send('PATCH', 'me', { nickname: '한결' }, 4), undefined);
  assert.deepEqual(calls, ['/api/v1/study', '/api/v1/csrf', '/api/v1/me']);
});

test('Android는 앱 세션만 전송하고 다른 구성원으로 바뀌면 화면을 초기화한다', async t => {
  let resets = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, platform.origin + '/api/v1/posts');
    assert.equal(init.credentials, 'omit');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('X-Platform'), 'android');
    assert.equal(headers.get('Authorization'), 'Bearer android-session');
    assert.equal(headers.get('If-Member'), '7');
    return Response.json({ error: 'member_changed' }, { status: 409 });
  });
  const api = client(platform, 7, () => true, () => { resets++; });
  await assert.rejects(api.get('posts'), { status: 409, code: 'member_changed' });
  assert.equal(resets, 1);
});

test('세션 교체 뒤 도착한 응답과 이전 화면에서 시도한 저장을 버린다', async t => {
  let active = true;
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    active = false;
    return Response.json({ nickname: '이전 구성원' });
  });
  const api = client(undefined, 8, () => active);
  await assert.rejects(api.get('study'), { code: 'obsolete' });
  await assert.rejects(api.send('POST', 'posts', {}), { code: 'obsolete' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('버전 충돌은 그대로 전달하고 세션 만료 때만 다시 접속한다', async t => {
  let resets = 0;
  let status = 409;
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status }));
  const api = client(platform, 7, () => true, () => { resets++; });
  await assert.rejects(api.send('PUT', 'study', {}, 2), { status: 409 });
  assert.equal(resets, 0);
  status = 401;
  await assert.rejects(api.get('study'), { status: 401 });
  assert.equal(resets, 1);
});

test('참여 폼을 작성하는 사이 교체된 초대는 운영자에게 새 링크를 요청하도록 안내한다', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'invalid_link' }, { status: 422 }));
  const api = client(platform);
  await assert.rejects(api.send('POST', 'join', {}), { status: 422, message: /운영자에게 새 초대 링크/ });
  await assert.rejects(api.send('POST', 'recovery/open', {}), { status: 422, code: 'invalid_link' });
});
