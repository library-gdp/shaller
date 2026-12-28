import { settleDeadline } from './meetings.ts';
import type { PoolClient } from 'pg';
import { accountSchemas } from '../../../../../packages/contracts/accounts.ts';
import { sessionSchemas } from '../../../../../packages/contracts/responses.ts';
import { fail, responseJson, validate } from './context.ts';
import { digest, link, member, memberFields, origin, seconds, secret } from './credentials.ts';
import { notifyJoined } from './social.ts';

const cookieName = '__Host-shaller';
const csrfName = '__Host-shaller-csrf';

export function cookie(name: string, value: string, ttl: number) {
  return name + '=' + value + '; Path=/; Max-Age=' + ttl + '; Secure; HttpOnly; SameSite=Lax';
}

export const clearSession = () => cookie(cookieName, '', 0);

function readCookie(request: Request, name: string) {
  return request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
}

export function csrf(request: Request) {
  const current = readCookie(request, csrfName);
  const value = current?.match(/^[\w-]{43}$/) ? current : secret();
  return responseJson(sessionSchemas.csrf, { csrf: value }, { headers: { 'Set-Cookie': cookie(csrfName, value, 86400) } });
}

export function credentials(request: Request) {
  const source = request.headers.get('origin');
  const auth = request.headers.get('authorization');
  const android = auth !== null || request.headers.get('x-platform') === 'android';
  if (android) {
    if (source !== null && source !== process.env.ANDROID_ORIGIN) fail(403);
  } else if (request.method !== 'GET') {
    const proof = request.headers.get('x-csrf-token');
    if (source !== origin() || !proof || proof !== readCookie(request, csrfName)) fail(403);
  }
  const token = android ? auth?.match(/^Bearer ([\w-]{43})$/)?.[1] : readCookie(request, cookieName);
  return { tokenHash: token ? digest(token) : null, platform: android ? 'android' : 'web' };
}

type Credentials = ReturnType<typeof credentials>;

export async function identify(db: PoolClient, auth: Credentials, now: number, lock = false) {
  if (!auth.tokenHash) return;
  const { rows } = await db.query<{ study_id: number; id: number }>(`
    SELECT m.study_id,m.id FROM session s JOIN member m ON s.member_id=m.id
    WHERE s.token_hash=$1 AND s.platform=$2 AND s.expires_at>$3 AND m.status='active'` + (lock ? ' FOR UPDATE OF s' : ''),
  [auth.tokenHash, auth.platform, now]);
  return rows[0];
}

// Single server process. Cap retained keys even under a stream of invalid secrets.
const attempts = new Map<string, number>();
let reset = 0;
function throttle(key: string, maximum: number) {
  const now = seconds();
  if (now >= reset) {
    attempts.clear();
    reset = now + 60;
  }
  const count = attempts.get(key) ?? 0;
  if (count >= maximum || (!count && attempts.size >= 50000)) fail(429);
  attempts.set(key, count + 1);
}

export type Exchange = 'join' | 'sessions' | 'links/preview';

export async function exchange(db: PoolClient, request: Request, auth: Credentials,
                               path: Exchange, body: Record<string, unknown>) {
  throttle('ip:' + request.headers.get('x-shaller-ip'), 120);
  if (typeof body.secret !== 'string' || !/^[\w-]{43}$/.test(body.secret)) fail(422, 'invalid_link');
  const hash = digest(body.secret);
  throttle(hash.toString('hex'), 60);
  validate(accountSchemas[path], body);
  const invite = path === 'join' || body.kind === 'invite';
  const { rows: [target] } = await db.query<{ study_id: number; id?: number }>(invite
    ? 'SELECT id AS study_id FROM study WHERE invite_hash=$1 FOR UPDATE'
    : `SELECT m.study_id,m.id FROM member m JOIN study s ON s.id=m.study_id
       WHERE m.personal_hash=$1 AND m.status='active' FOR UPDATE OF s`, [hash]);
  // A personal link may have been revoked while waiting on the study row.
  const valid = !!target && (invite || !!(await db.query(
    'SELECT FROM member WHERE id=$1 AND personal_hash=$2', [target.id, hash])).rowCount);
  const now = seconds();
  const prior = await identify(db, auth, now);
  const same = !!prior && valid && (invite ? prior.study_id === target.study_id : prior.id === target.id);
  if (path === 'links/preview') return responseJson(sessionSchemas.preview, { valid, same });
  if (!valid) fail(422, 'invalid_link');
  if (invite && same) fail(409, 'already_joined');

  const personal = invite ? secret() : undefined;
  let me;
  if (personal) {
    await settleDeadline(db, target.study_id, now);
    const { rows } = await db.query(`
      INSERT INTO member(study_id,nickname,joined_at,first_round,personal_hash)
      SELECT study_id,$2,$3,round_no,$4 FROM meeting WHERE study_id=$1 AND closed_at IS NULL
      RETURNING ` + memberFields, [target.study_id, body.nickname, now, digest(personal)]);
    me = rows[0];
    await notifyJoined(db, target.study_id, me.id, now);
  } else {
    me = await member(db, target.study_id, target.id!);
  }
  const ttl = Number(process.env.SESSION_TTL_SECONDS ?? 2592000);
  if (!Number.isSafeInteger(ttl + now) || ttl <= 0) throw new Error('Invalid session TTL');
  const token = secret();
  const expires_at = now + ttl;
  if (auth.tokenHash) await db.query('DELETE FROM session WHERE token_hash=$1 AND platform=$2',
    [auth.tokenHash, auth.platform]);
  await db.query('INSERT INTO session(token_hash,member_id,expires_at,platform) VALUES ($1,$2,$3,$4)',
    [digest(token), me.id, expires_at, auth.platform]);
  const android = auth.platform === 'android';
  return responseJson(sessionSchemas[android ? 'android' : 'web'][path], {
    me, expires_at, ...(android && { token }),
    ...(personal && { personal_link: link('personal', personal) }),
  }, { status: 201, headers: android ? {} : { 'Set-Cookie': cookie(cookieName, token, ttl) } });
}
