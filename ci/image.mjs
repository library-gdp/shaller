import { execFileSync } from 'node:child_process';

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-SNAPSHOT)?$/;
const repositoryPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;

function isNewer(tag, version) {
  // Compare decimal strings without rounding large version components.
  const a = versionPattern.exec(tag);
  const b = versionPattern.exec(version);
  for (let i = 1; i <= 3; i++) {
    if (a[i].length !== b[i].length) return a[i].length > b[i].length;
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return !a[4] && Boolean(b[4]);
}

async function hub(path, options) {
  const response = await fetch('https://hub.docker.com/v2/' + path, {
    redirect: 'error', signal: AbortSignal.timeout(30000), ...options
  });
  if (!response.ok) throw new Error(`Docker Hub ${path} returned ${response.status}`);
  return response.json();
}

async function listTags(repository, identifier, secret) {
  if (!identifier || !secret) throw new Error('Missing Docker Hub credentials');
  const { access_token } = await hub('auth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, secret })
  });
  if (!access_token) throw new Error('Missing Docker Hub access token');

  const [namespace, name] = repository.split('/');
  const path = `namespaces/${namespace}/repositories/${name}/tags`;
  const tags = new Set();
  for (let page = 1; ; page++) {
    const { results, next, count } = await hub(`${path}?page=${page}&page_size=100`, {
      headers: { Authorization: `Bearer ${access_token}` }
    });
    if (!Array.isArray(results)) throw new Error('Invalid Docker Hub response');
    for (const tag of results) {
      if (typeof tag.name !== 'string' || !tag.name || tags.has(tag.name)) throw new Error('Invalid Docker Hub tag list');
      tags.add(tag.name);
    }
    if (!next) {
      if (tags.size !== count) throw new Error('Incomplete Docker Hub tag list');
      return [...tags];
    }
    if (!results.length) throw new Error('Empty Docker Hub page');
  }
}

function docker(...args) {
  execFileSync('docker', args, { stdio: 'inherit' });
}

export async function image(command, env, run = docker) {
  const { APP_VERSION: version, DOCKERHUB_REPOSITORY: repository } = env;
  if (command !== 'check' && command !== 'publish') throw new Error('Expected check or publish');
  if (!versionPattern.test(version) || version.length > 128) throw new Error('Invalid APP_VERSION');
  if (!repositoryPattern.test(repository) || repository.startsWith('localhost/')) {
    throw new Error('Expected DOCKERHUB_REPOSITORY in namespace/name format');
  }
  const tags = await listTags(repository, env.DOCKERHUB_USERNAME, env.DOCKERHUB_TOKEN);
  const snapshot = version.endsWith('-SNAPSHOT');
  if (!snapshot && tags.includes(version)) throw new Error(`Release ${version} already exists`);
  if (command === 'check') return;

  // The workflow serializes writers. Docker Hub must also lock regular version tags.
  const newer = tags.filter(tag => versionPattern.test(tag) && isNewer(tag, version));
  const source = `${repository}:${version}`;
  run('push', source);
  function publishAlias(alias) {
    const target = `${repository}:${alias}`;
    run('tag', source, target);
    run('push', target);
  }
  if (!snapshot && newer.every(tag => tag.endsWith('-SNAPSHOT'))) publishAlias('latest');
  if (newer.length === 0) publishAlias('latest-SNAPSHOT');
}

if (import.meta.main) await image(process.argv[2], process.env);
