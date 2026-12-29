import assert from 'node:assert/strict';
import test from 'node:test';
import { requestHandler, schedule } from '../apps/web/server.mjs';

test('ignore untrusted forwarding headers by default', () => {
  const req = {
    headers: {
      'x-forwarded-for': 'spoof', 'x-forwarded-proto': 'http',
      'x-real-ip': '192.0.2.1', forwarded: 'spoof',
      'x-shaller-ip': 'spoof', host: 'example.org'
    },
    socket: { remoteAddress: '::1' }
  };
  const res = new Headers();
  requestHandler(request => {
    assert.deepEqual(request.headers, { 'x-shaller-ip': '::1', host: 'example.org' });
  })(req, { setHeader: res.set.bind(res) });
  assert.equal(res.get('Referrer-Policy'), 'no-referrer');
});

test('only accept a single client IP from the configured reverse proxy', () => {
  for (const [peer, realIp, expected] of [
    ['192.0.2.10', '203.0.113.1', '203.0.113.1'],
    ['::ffff:192.0.2.10', '2001:db8::1', '2001:db8::1'],
    ['192.0.2.11', '203.0.113.1', '192.0.2.11'],
    ['192.0.2.10', '203.0.113.1, 203.0.113.2', '192.0.2.10'],
    ['192.0.2.10', undefined, '192.0.2.10'],
  ]) {
    const headers = { 'x-real-ip': realIp, 'x-forwarded-for': '203.0.113.9', 'x-shaller-ip': 'spoof' };
    const handle = requestHandler(req => req.headers, '192.0.2.10');
    assert.deepEqual(handle({ headers, socket: { remoteAddress: peer } }, { setHeader() {} }),
      { 'x-shaller-ip': expected });
  }
});

test('jobs run immediately, skip overlap, resume after failure and can stop', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = t.mock.method(console, 'error', () => {});
  const gate = Promise.withResolvers();
  let calls = 0;
  const stop = schedule(() => {
    if (++calls === 1) return gate.promise;
  });
  assert.equal(calls, 1);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 1);
  gate.reject(new Error('secret'));
  await Promise.resolve();
  const message = log.mock.calls[0].arguments[0];
  assert.equal(JSON.parse(message).result, 'failed');
  assert.doesNotMatch(message, /secret/);
  t.mock.timers.tick(59_999);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  stop();
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.equal(calls, 2);
});

test('live skips PostgreSQL, ready fails closed and never exposes driver details', async t => {
  const log = t.mock.method(console, 'error', () => {});
  let calls = 0;
  const route = requestHandler(assert.fail, undefined, async () => {
    if (++calls === 2) throw Object.assign(new Error('postgres://secret'), { code: '42703' });
  });
  for (const [path, code, status] of [['live', 200, 'live'], ['ready', 200, 'ready'], ['ready', 503, 'unavailable']]) {
    const headers = new Headers();
    let body;
    const response = { setHeader: headers.set.bind(headers), end: value => { body = value; }, statusCode: 200 };
    await route({ method: 'GET', url: '/api/health/' + path + '?secret', headers: {}, socket: {} }, response);
    assert.equal(response.statusCode, code);
    assert.deepEqual(JSON.parse(body), { status });
    assert.equal(headers.get('cache-control'), 'no-store');
    if (code === 503) {
      const message = log.mock.calls[0].arguments[0];
      assert.doesNotMatch(message, /secret/);
      assert.equal(JSON.parse(message).requestId, headers.get('x-request-id'));
      assert.equal(JSON.parse(message).postgres, '42703');
    }
  }
  assert.equal(calls, 2);
});
