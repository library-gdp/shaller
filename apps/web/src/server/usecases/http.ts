import { randomUUID } from 'node:crypto';
import { writeAudit, type Audit } from '../audit.ts';
import { log } from '../logging.ts';
import { responseSchemas } from '../../../../../packages/contracts/responses.ts';
import { pool, transaction } from '../db/index.ts';
import { accounts } from './accounts.ts';
import { ApiError, fail, responseJson, type Context, type Result } from './context.ts';
import { lockStudy, member, seconds } from './credentials.ts';
import { meetings } from './meetings.ts';
import { clearSession, credentials, csrf, exchange, identify } from './sessions.ts';
import { social } from './social.ts';

async function readBody(request: Request, path: string): Promise<Context['body']> {
  if (!request.body) return {};
  const type = request.headers.get('content-type') ?? '';
  const form = /^multipart\/form-data;/i.test(type) && /^meetings\/\d+\/materials$/.test(path);
  const maximum = (form ? 10 * 1024 * 1024 : 0) + 256 * 1024;
  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximum) {
      void reader.cancel();
      fail(413);
    }
    chunks.push(value);
  }
  if (!size) return {};
  const data = new Blob(chunks);
  try {
    if (form) {
      const entries = await new Response(data, { headers: { 'content-type': type } }).formData();
      const fields = Object.fromEntries(entries);
      if (Object.keys(fields).length !== Array.from(entries).length) fail(422);
      return fields;
    }
    if (!/^application\/json(?:;|$)/i.test(type)) fail(422);
    const body = JSON.parse(await data.text());
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(422);
    return body;
  } catch {
    fail(422);
  }
}

function page(value: string | null, fallback: number, min: number, max: number) {
  if (value === null) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) fail(422);
  return n;
}

function respond({ request, path }: Context, result: Result) {
  if (result instanceof Response) return result;
  if (result.status === 204) return new Response(null, { status: 204 });
  const route = path.replace(/\/(?:\d+|[\da-f-]{36})(?=\/|$)/gi, '/:id');
  const schema = responseSchemas[request.method + ' ' + route] ?? fail(500);
  return responseJson(schema, result.data, { status: result.status ?? 200 });
}

function failure(error: unknown): Response {
  if (error instanceof ApiError) return Response.json({ error: error.message }, { status: error.status });
  const code = (error as { code?: string })?.code;
  if (code === '22021' || code === '22P02') return failure(new ApiError(422));
  return Response.json({ error: 'internal' }, { status: 500 });
}

function auditEntry(ctx: Context): Audit | undefined {
  if (!ctx.admin || ctx.request.method === 'GET') return;
  const match = /^(study|study\/invite(?:\/rotate)?|me|me\/rest|me\/leave|members\/\d+\/(?:expel|recovery)|meetings\/\d+\/(?:records\/\d+|close|schedule)|posts\/[\da-f-]{36})$/i.exec(ctx.path);
  if (!match) return;
  const segments = ctx.path.split('/');
  const target = segments.length > 1 && ['members', 'meetings', 'posts'].includes(segments[0])
    ? segments[3] ?? segments[1] : String(segments[0] === 'me' ? ctx.me.id : ctx.study.id);
  return { time: ctx.now, study: ctx.study.id, actor: ctx.me.id,
    action: ctx.request.method + ' ' + ctx.path, target };
}

async function dispatch(request: Request, source: typeof pool, audit: (event: Audit) => void) {
  const { pathname, searchParams: query } = new URL(request.url);
  const path = pathname.slice('/api/v1/'.length);
  const { method } = request;
  if (method === 'OPTIONS') return new Response(null, { status: 204 });
  if (path === 'csrf' && method === 'GET') return csrf(request);
  const auth = credentials(request);
  const body = await readBody(request, path);
  return transaction(async db => {
    if (method === 'POST' && (path === 'sessions' || path === 'join' || path === 'studies'
        || path === 'invite/preview' || path === 'recovery/open' || path === 'recovery/finish')) {
      return exchange(db, request, auth, path, body);
    }
    const initial = await identify(db, auth, seconds());
    if (!initial || !auth.tokenHash) fail(401);
    const study = await lockStudy(db, initial.study_id);
    const now = seconds();
    const current = await identify(db, auth, now, true);
    if (current?.id !== initial.id) fail(401);
    const me = await member(db, study.id, current.id);
    const ctx: Context = {
      db, study, me, admin: study.admin_id === me.id, now, tokenHash: auth.tokenHash, request, path, body, query,
      limit: page(query.get('limit'), 30, 1, 100), cursor: page(query.get('cursor'), 0, 0, Number.MAX_SAFE_INTEGER - 100),
    };
    const event = auditEntry(ctx);
    if (event) audit(event);
    const expectedMember = request.headers.get('if-member');
    if ((method !== 'GET' || expectedMember !== null) && expectedMember !== String(me.id)) {
      fail(409, 'member_changed');
    }
    const result = await accounts(ctx) ?? await meetings(ctx) ?? await social(ctx) ?? fail(404);
    const response = respond(ctx, result);
    if (auth.platform === 'web' && (path === 'sessions/current' || path === 'me/leave')) {
      response.headers.set('Set-Cookie', clearSession());
    }
    return response;
  }, source);
}

// Log templates only. Arbitrary path segments and query strings can contain secrets.
function routeName(request: Request) {
  const route = new URL(request.url).pathname.slice('/api/v1/'.length)
    .replace(/\/(?:\d+|[\da-f-]{36})(?=\/|$)/gi, '/:id');
  const routes = ['csrf', 'sessions', 'studies', 'join', 'invite/preview', 'recovery/open', 'recovery/finish',
    'sessions/current', 'devices/current', 'me/leave', 'members/:id/expel', 'me/rest', 'me/rest/:id', 'posts/:id'];
  return routes.includes(route) || Object.hasOwn(responseSchemas, request.method + ' ' + route)
    ? '/api/v1/' + route : '/api/v1/unknown';
}

export async function handle(request: Request, source = pool): Promise<Response> {
  const started = performance.now();
  let event: Audit | undefined;
  const requestId = randomUUID();
  let response: Response;
  let error: unknown;
  try {
    response = await dispatch(request, source, entry => { event = entry; });
  } catch (cause) {
    error = cause;
    response = failure(cause);
  }
  response.headers.set('X-Request-Id', requestId);
  if (response.status >= 500) {
    log({ event: 'http.request', requestId, method: request.method, path: routeName(request),
      status: response.status, started, error });
  }
  if (event) await writeAudit(event, response.status);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Vary', 'Origin');
  const origin = request.headers.get('origin');
  if (origin && origin === process.env.ANDROID_ORIGIN) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Headers', 'Authorization, X-Platform, Content-Type, If-Match, If-Member');
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
    response.headers.set('Access-Control-Expose-Headers', 'Content-Disposition');
  }
  return response;
}
