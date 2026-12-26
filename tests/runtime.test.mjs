import assert from 'node:assert/strict';
import test from 'node:test';
import { directHandler, schedule } from '../apps/web/server.mjs';

test('only the socket supplies the client address', () => {
  const req = {
    headers: {
      'x-forwarded-for': 'spoof', 'x-forwarded-proto': 'http',
      'x-real-ip': 'spoof', forwarded: 'spoof',
      'x-shaller-ip': 'spoof', host: 'example.org'
    },
    socket: { remoteAddress: '::1' }
  };
  const res = new Headers();
  directHandler(request => {
    assert.deepEqual(request.headers, { 'x-shaller-ip': '::1', host: 'example.org' });
  })(req, { setHeader: res.set.bind(res) });
  assert.equal(res.get('Referrer-Policy'), 'no-referrer');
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
  assert.deepEqual(log.mock.calls[0].arguments, ['Scheduled work failed']);
  t.mock.timers.tick(59_999);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  stop();
  await Promise.resolve();
  t.mock.timers.tick(60_000);
  assert.equal(calls, 2);
});
