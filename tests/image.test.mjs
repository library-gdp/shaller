import assert from 'node:assert/strict';
import test from 'node:test';
import { image } from '../ci/image.mjs';

const env = {
  APP_VERSION: '0.0.33', DOCKERHUB_REPOSITORY: 'shaller/server',
  DOCKERHUB_USERNAME: 'builder', DOCKERHUB_TOKEN: 'test-pat'
};

function mockHub(t, ...pages) {
  const count = pages.flat().length;
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url === 'https://hub.docker.com/v2/auth/token') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { identifier: 'builder', secret: 'test-pat' });
      return Response.json({ access_token: 'test-token' });
    }
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    const page = Number(new URL(url).searchParams.get('page'));
    assert.equal(url, 'https://hub.docker.com/v2/namespaces/shaller/repositories/server/tags?page=' + page + '&page_size=100');
    const tags = pages[page - 1];
    if (tags instanceof Response) return tags;
    return Response.json({ count, results: tags.map(name => ({ name })), next: page < pages.length ? 'next' : null });
  });
}

test('reject invalid versions and non-Hub destinations before network access', async t => {
  const fetch = mockHub(t, []);
  for (const APP_VERSION of ['v0.0.1', '1.2', '01.2.3', '1.2.3-rc', '1.2.3-snapshot', '1.2.3\n', '1.2.' + '1'.repeat(125)]) {
    await assert.rejects(image('check', { ...env, APP_VERSION }), /APP_VERSION/);
  }
  for (const DOCKERHUB_REPOSITORY of ['registry.example/server', 'localhost/server', 'repo', 'a/b:latest', 'org/../b']) {
    await assert.rejects(image('check', { ...env, DOCKERHUB_REPOSITORY }), /DOCKERHUB_REPOSITORY/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('check is read-only and publish checks all pages again before pushing', async t => {
  const calls = [];
  const run = (...args) => calls.push(args);
  const fetch = mockHub(t, []);
  await image('check', env, run);
  fetch.mock.restore();
  mockHub(t, ['latest'], [env.APP_VERSION]);
  for (const command of ['check', 'publish']) {
    await assert.rejects(image(command, env, run), /already exists/);
  }
  assert.deepEqual(calls, []);
});

test('registry errors and incomplete pagination block publication', async t => {
  for (const failure of [new Response(null, { status: 403 }), Response.json({ count: 10, results: [], next: null })]) {
    const fetch = mockHub(t, ['latest'], failure);
    await assert.rejects(image('publish', env, assert.fail), /Docker Hub/);
    fetch.mock.restore();
  }
});

for (const [version, existing, aliases] of [
  ['0.0.33', [], ['latest', 'latest-SNAPSHOT']],
  ['0.0.33', ['0.0.33-SNAPSHOT'], ['latest', 'latest-SNAPSHOT']],
  ['0.0.33-SNAPSHOT', ['0.0.33-SNAPSHOT', 'latest'], ['latest-SNAPSHOT']],
  ['0.0.33-SNAPSHOT', ['0.0.33'], []],
  ['0.0.33', ['0.0.32', '0.0.34-SNAPSHOT'], ['latest']],
  ['0.10.0-SNAPSHOT', ['latest-SNAPSHOT', '0.9.99', 'unrelated'], ['latest-SNAPSHOT']],
  ['1.2.3', ['1.10.0'], []],
  ['1.2.3-SNAPSHOT', ['2.0.0-SNAPSHOT'], []]
]) {
  test(`publish ${version} with existing tags [${existing}]`, async t => {
    mockHub(t, existing);
    const calls = [];
    await image('publish', { ...env, APP_VERSION: version }, (...args) => calls.push(args));
    const source = 'shaller/server:' + version;
    assert.deepEqual(calls, [
      ['push', source],
      ...aliases.flatMap(alias => [['tag', source, 'shaller/server:' + alias], ['push', 'shaller/server:' + alias]])
    ]);
  });
}
