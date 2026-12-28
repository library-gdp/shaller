import { updateRule } from '../domain/evaluation.ts';
import { accountSchemas as schemas } from '../../../../../packages/contracts/accounts.ts';
import type { PoolClient } from 'pg';
import { localDate } from '../domain/meeting.ts';
import { fail, match, validate, type Context, type Result, type Study } from './context.ts';
import { hashPassword, link, member, memberFields, secret, studyFields } from './credentials.ts';
import { issueRecovery } from './recovery.ts';
import { insertMeeting } from './meetings.ts';
import { notificationConditions, reconcile } from './social.ts';

type Settings = Omit<Study, 'id' | 'admin_id' | 'version' | 'rule_epoch' | 'zone'>;
type Creation = Pick<Study, 'name' | 'zone' | 'weekday' | 'start_min'> & {
  nickname: string; login_id: string; password: string;
};

export async function createStudy(db: PoolClient, input: unknown, now: number) {
  validate(schemas.studies, input);
  const data = input as Creation;
  try { localDate(now, data.zone); } catch { fail(422); }
  const hash = await hashPassword(data.password);
  const { rows: [study] } = await db.query<Study>(`
    INSERT INTO study(admin_id,name,zone,weekday,start_min)
    VALUES (nextval(pg_get_serial_sequence('member','id')),$1,$2,$3,$4) RETURNING ` + studyFields,
  [data.name, data.zone, data.weekday, data.start_min]);
  const { rows } = await db.query(`
    INSERT INTO member(id,study_id,nickname,joined_at,first_round,login_id,password_hash)
    VALUES($1,$2,$3,$4,1,$5,$6) ON CONFLICT (login_id) DO NOTHING RETURNING ` + memberFields,
  [study.admin_id, study.id, data.nickname, now, data.login_id, hash]);
  const me = rows[0] ?? fail(409, 'id_taken');
  const meeting = await insertMeeting(db, study, now, 1);
  return { study, meeting, me };
}

async function updateStudy(ctx: Context) {
  const { db, study, now } = ctx;
  match(ctx, study.version);
  validate(schemas.settings, ctx.body);
  const data = ctx.body as Settings;
  if (data.m > data.n) fail(422);
  const { rule_epoch } = updateRule(study, data);
  const before = rule_epoch !== study.rule_epoch ? await notificationConditions(db, study, now) : null;
  const { rows: [updated] } = await db.query<Study>(`
    UPDATE study SET name=$2,weekday=$3,start_min=$4,enabled=$5,n=$6,m=$7,rule_epoch=$8
    WHERE id=$1 RETURNING ` + studyFields,
  [study.id, data.name, data.weekday, data.start_min, data.enabled, data.n, data.m, rule_epoch]);
  if (before) await reconcile(db, updated, now, 'study:' + updated.id + ':' + updated.version, before);
  return updated;
}

function checkDay(value: string) {
  const date = new Date(value);
  if (value.startsWith('0000') || isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) fail(422);
}

export async function accounts(ctx: Context): Promise<Result | undefined> {
  const { db, me, admin, study, now, body, path, request, limit, cursor } = ctx;
  const action = request.method + ' ' + path;
  switch (action) {
    case 'GET study': return { data: { study, me, admin } };
    case 'GET members': {
      const { rows } = await db.query(`SELECT ` + memberFields + `,
        COALESCE(periods.resting, false) AS resting, COALESCE(periods.rests, '[]'::json) AS rests
        FROM member CROSS JOIN LATERAL (
          SELECT bool_or(first_day <= $2) AS resting,
            json_agg(json_build_object('first_day', first_day, 'last_day', last_day)
                     ORDER BY first_day, last_day) AS rests
          FROM rest WHERE member_id=member.id AND last_day >= $2
        ) periods
        WHERE study_id=$1 AND status='active' ORDER BY id LIMIT $3 OFFSET $4`,
      [study.id, localDate(now, study.zone).toString(), limit + 1, cursor]);
      return { data: { items: rows.slice(0, limit), next: rows.length > limit ? cursor + limit : null } };
    }
    case 'PUT study':
      if (!admin) fail(403);
      return { data: await updateStudy(ctx) };
    case 'GET study/invite':
    case 'POST study/invite':
    case 'POST study/invite/rotate': {
      if (!admin) fail(403);
      validate(schemas.empty, body);
      const { rows: [row] } = await db.query('SELECT invite_code FROM study WHERE id=$1', [study.id]);
      if (request.method === 'GET' || (row.invite_code && path === 'study/invite')) {
        return { data: { invite_link: row.invite_code && link('invite', row.invite_code), version: study.version } };
      }
      match(ctx, study.version);
      if (!row.invite_code && path === 'study/invite/rotate') fail(409);
      const value = secret();
      await db.query('UPDATE study SET invite_code=$2 WHERE id=$1', [study.id, value]);
      return { status: 201, data: { invite_link: link('invite', value), version: study.version + 1 } };
    }
    case 'PATCH me':
      match(ctx, me.version);
      validate(schemas.nickname, body);
      await db.query('UPDATE member SET nickname=$2 WHERE id=$1', [me.id, body.nickname]);
      return { data: { ...me, nickname: body.nickname, version: me.version + 1 } };
    case 'POST me/rest': {
      validate(schemas.rest, body);
      const { first_day, last_day } = body as Record<string, string>;
      checkDay(first_day);
      checkDay(last_day);
      if (first_day > last_day) fail(422);
      const { rows } = await db.query('INSERT INTO rest(member_id,first_day,last_day) VALUES ($1,$2,$3) RETURNING *',
        [me.id, first_day, last_day]);
      return { status: 201, data: rows[0] };
    }
    case 'DELETE sessions/current':
      validate(schemas.empty, body);
      await db.query('DELETE FROM session WHERE token_hash=$1', [ctx.tokenHash]);
      return { status: 204 };
  }

  const command = /^POST members\/([1-9]\d*)\/(expel|recovery)$/.exec(action);
  if (!command && action !== 'POST me/leave') return;
  if (command && !admin) fail(403);
  const id = command ? Number(command[1]) : me.id;
  if (!Number.isSafeInteger(id)) fail(404);
  const target = await member(db, study.id, id);
  if (target.status !== 'active') fail(404);
  validate(schemas.empty, body);
  match(ctx, target.version);
  if (command?.[2] === 'recovery') {
    if (id === study.admin_id) fail(403);
    return { status: 201, data: await issueRecovery(db, id) };
  }
  if (id === study.admin_id) fail(409, 'admin_required');
  await db.query(`UPDATE member SET status=$2,left_at=$3,password_hash=NULL,
    excluded_from=(SELECT round_no FROM meeting WHERE study_id=$4 AND closed_at IS NULL)
    WHERE id=$1`, [id, command ? 'expelled' : 'left', now, study.id]);
  await db.query('DELETE FROM account_recovery WHERE member_id=$1', [id]);
  await db.query('DELETE FROM session WHERE member_id=$1', [id]);
  return { status: 204 };
}
