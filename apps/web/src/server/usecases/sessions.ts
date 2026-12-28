import { createStudy } from './accounts.ts';
import { finishRecovery, openRecovery } from './recovery.ts';
import type { PoolClient } from 'pg';
import { accountSchemas } from '../../../../../packages/contracts/accounts.ts';
import { sessionSchemas } from '../../../../../packages/contracts/responses.ts';
import { fail, responseJson, validate } from './context.ts';
import { digest, hashPassword, lockStudy, member, memberFields, origin, seconds, secret, verifyPassword } from './credentials.ts';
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

async function login(db: PoolClient, id: string, password: string) {
  throttle('login:' + digest(id).toString('hex'), 10);
  const { rows: [account] } = await db.query(
    "SELECT id, study_id, password_hash FROM member WHERE login_id=$1 AND status='active'", [id]);
  if (!await verifyPassword(password, account?.password_hash)) fail(401, 'invalid_credentials');
  // A reset or departure can commit while we verify the password.
  await lockStudy(db, account.study_id);
  const current = await db.query(
    "SELECT FROM member WHERE id=$1 AND password_hash=$2 AND status='active'", [account.id, account.password_hash]);
  if (!current.rowCount) fail(401, 'invalid_credentials');
  return member(db, account.study_id, account.id);
}

async function join(db: PoolClient, body: Record<string, unknown>) {
  const hash = await hashPassword(body.password as string);
  const { rows: [study] } = await db.query('SELECT id FROM study WHERE invite_code=$1 FOR UPDATE', [body.secret]);
  if (!study) fail(422, 'invalid_link');
  const now = seconds();
  const { rows } = await db.query(`
    INSERT INTO member(study_id,nickname,joined_at,first_round,login_id,password_hash)
    SELECT study_id,$2,$3,round_no,$4,$5 FROM meeting WHERE study_id=$1 AND closed_at IS NULL
    ON CONFLICT (login_id) DO NOTHING RETURNING ` + memberFields,
  [study.id, body.nickname, now, body.login_id, hash]);
  const me = rows[0] ?? fail(409, 'id_taken');
  await notifyJoined(db, study.id, me.id, now);
  return me;
}

export type Exchange = 'studies' | 'join' | 'sessions' | 'invite/preview' | 'recovery/open' | 'recovery/finish';

export async function exchange(db: PoolClient, request: Request, auth: Credentials,
                               path: Exchange, body: Record<string, unknown>) {
  throttle('ip:' + request.headers.get('x-shaller-ip'), 120);
  if (path !== 'studies') validate(accountSchemas[path], body);
  const value = body.secret ?? body.reset_token;
  if (typeof value === 'string') throttle(digest(value).toString('hex'), 60);
  if (path === 'invite/preview') {
    const result = await db.query('SELECT FROM study WHERE invite_code=$1', [body.secret]);
    return responseJson(sessionSchemas.preview, { valid: !!result.rowCount });
  }
  if (path === 'recovery/open') return openRecovery(db, body.secret as string);
  if (path === 'recovery/finish') return finishRecovery(db, body.reset_token as string, body.password as string | undefined);
  if (await identify(db, auth, seconds())) fail(409, 'already_logged_in');
  const me = path === 'studies' ? (await createStudy(db, body, seconds())).me
    : path === 'join' ? await join(db, body)
    : await login(db, body.login_id as string, body.password as string);
  const now = seconds();
  const ttl = Number(process.env.SESSION_TTL_SECONDS ?? 2592000);
  if (!Number.isSafeInteger(ttl + now) || ttl <= 0) throw new Error('Invalid session TTL');
  const token = secret();
  const expires_at = now + ttl;
  await db.query('INSERT INTO session(token_hash,member_id,expires_at,platform) VALUES ($1,$2,$3,$4)',
    [digest(token), me.id, expires_at, auth.platform]);
  const android = auth.platform === 'android';
  return responseJson(sessionSchemas[android ? 'android' : 'web'], {
    me, expires_at, ...(android && { token }),
  }, { status: 201, headers: android ? {} : { 'Set-Cookie': cookie(cookieName, token, ttl) } });
}
