import { fail, match, validate, type Context, type Result } from './context.ts';
import { registerDevice } from './device.ts';
import { socialSchemas, kinds } from '../../../../../packages/contracts/social.ts';

export { notificationConditions, notifyJoined, notifyMeeting, reconcile } from './notifications.ts';

function page(ctx: Context, rows: unknown[]) {
  return { items: rows.slice(0, ctx.limit), next: rows.length > ctx.limit ? ctx.cursor + ctx.limit : null };
}

const posts = 'SELECT p.*, m.nickname FROM post p JOIN member m ON m.id=p.author_id WHERE p.study_id=$1';

async function getPost(ctx: Context, id: string) {
  const result = await ctx.db.query(posts + ' AND p.id=$2', [ctx.study.id, id]);
  return result.rows[0] ?? fail(404);
}

async function createPost(ctx: Context) {
  validate(socialSchemas.create, ctx.body);
  const { id, body, parent_id = null } = ctx.body as { id: string, body: string, parent_id?: string | null };
  const { db, study, me, now } = ctx;
  // Retry a committed comment even if its parent has since been deleted.
  const old = (await db.query('SELECT * FROM post WHERE study_id=$1 AND id=$2', [study.id, id])).rows[0];
  if (old) {
    if (old.author_id !== me.id || old.parent_id !== parent_id || old.body !== body) fail(409);
    return { data: await getPost(ctx, id) };
  }
  if (parent_id) {
    const parent = await getPost(ctx, parent_id);
    if (parent.parent_id !== null || parent.deleted_at !== null) fail(422);
  }
  const result = await db.query(
    `INSERT INTO post(id,study_id,author_id,parent_id,body,created_at)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [id, study.id, me.id, parent_id, body, now]);
  if (!result.rowCount) fail(409);
  return { status: 201, data: await getPost(ctx, id) };
}

async function preferences(ctx: Context) {
  const { me, db, body } = ctx;
  const rows = (await db.query(
    `SELECT k.kind, coalesce(p.enabled,true) enabled, coalesce(p.version,1) version
     FROM unnest($1::text[]) k(kind)
     LEFT JOIN preference p ON p.kind=k.kind AND p.member_id=$2`, [kinds, me.id])).rows;
  if (ctx.request.method === 'GET') return { data: { items: rows } };
  validate(socialSchemas.preference, body);
  match(ctx, rows.find(p => p.kind === body.kind).version);
  const result = await db.query(
    `INSERT INTO preference(member_id,kind,enabled,version) VALUES ($1,$2,$3,2)
     ON CONFLICT (member_id,kind) DO UPDATE SET enabled=excluded.enabled RETURNING kind,enabled,version`,
    [me.id, body.kind, body.enabled]);
  if (!body.enabled) {
    await db.query(
      `UPDATE delivery d SET state='failed' FROM notification n
       WHERE d.notification_id=n.id AND n.member_id=$1 AND n.kind=$2 AND d.state='pending'`,
      [me.id, body.kind]);
  }
  return { data: result.rows[0] };
}

export async function social(ctx: Context): Promise<Result | undefined> {
  const { path, db, study, request: { method }, body, me, limit, cursor } = ctx;
  if (path === 'preferences' && (method === 'GET' || method === 'PUT')) return preferences(ctx);
  if (path === 'devices/current' && method === 'PUT') return registerDevice(ctx);
  if (path === 'inbox' && method === 'GET') {
    const result = await db.query(
      `SELECT id,kind,target,created_at,invalid,version FROM notification
       WHERE member_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [me.id, limit + 1, cursor]);
    return { data: page(ctx, result.rows) };
  }
  if (path === 'posts' && method === 'POST') return createPost(ctx);
  if (path === 'posts' && method === 'GET') {
    const result = await db.query(posts +
      ' AND p.parent_id IS NULL ORDER BY p.created_at DESC,p.id DESC LIMIT $2 OFFSET $3',
    [study.id, limit + 1, cursor]);
    return { data: page(ctx, result.rows) };
  }
  const id = /^posts\/([^/]+)$/.exec(path)?.[1];
  if (!id || !['GET', 'PATCH', 'DELETE'].includes(method)) return;
  const post = await getPost(ctx, id);
  if (method === 'GET') {
    const comments = await db.query(posts + ' AND p.parent_id=$2 ORDER BY p.created_at,p.id LIMIT $3 OFFSET $4',
      [study.id, id, limit + 1, cursor]);
    return { data: { ...post, comments: page(ctx, comments.rows) } };
  }
  if (me.id !== post.author_id && !(ctx.admin && method === 'DELETE')) fail(403);
  match(ctx, post.version);
  if (post.deleted_at !== null) fail(409);
  if (method === 'DELETE') {
    await db.query("UPDATE post SET body='',deleted_at=$3 WHERE study_id=$1 AND id=$2", [study.id, id, ctx.now]);
    return { status: 204 };
  }
  validate(socialSchemas.edit, body);
  await db.query('UPDATE post SET body=$3 WHERE study_id=$1 AND id=$2', [study.id, id, body.body]);
  return { data: await getPost(ctx, id) };
}
