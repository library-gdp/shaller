import { updateRule } from '../domain/evaluation.ts';
import { accountSchemas as schemas } from '../../../../../packages/contracts/accounts.ts';
import type { PoolClient } from 'pg';
import { localDate } from '../domain/meeting.ts';
import { fail, match, validate, type Context, type Result, type Study } from './context.ts';
import { digest, link, member, memberFields, reissue, secret, studyFields } from './credentials.ts';
import { insertMeeting } from './meetings.ts';
import { notificationConditions, reconcile } from './social.ts';

type Settings = Omit<Study, 'id' | 'admin_id' | 'version' | 'rule_epoch' | 'zone'>;
type Creation = Settings & { nickname: string; zone: string; create_key: string };

function settings(input: unknown, create: true): Creation;
function settings(input: unknown, create: false): Settings;
function settings(input: unknown, create: boolean) {
  validate(create ? schemas.create : schemas.settings, input);
  const data = input as Creation;
  if (data.m > data.n || data.start_min >= data.end_min) fail(422);
  if (create) {
    try { localDate(0, data.zone); } catch { fail(422); }
  }
  return data;
}

export async function createStudy(db: PoolClient, input: unknown, now: number) {
  const data = settings(input, true);
  const value = secret();
  const { rows } = await db.query<Study>(`
    INSERT INTO study(admin_id,create_key,name,zone,weekday,start_min,end_min,lead_min,minimum,enabled,n,m)
    VALUES (nextval(pg_get_serial_sequence('member','id')),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (create_key) DO NOTHING RETURNING ` + studyFields,
  [data.create_key.toLowerCase(), data.name, data.zone, data.weekday, data.start_min, data.end_min,
    data.lead_min, data.minimum, data.enabled, data.n, data.m]);
  const study = rows[0] ?? fail(409, 'already_created');
  await db.query(`INSERT INTO member(id,study_id,nickname,joined_at,first_round,personal_hash)
                  VALUES($1,$2,$3,$4,1,$5)`, [study.admin_id, study.id, data.nickname, now, digest(value)]);
  const meeting = await insertMeeting(db, study, now, 1);
  return { study, meeting, personal_link: link('personal', value) };
}

async function updateStudy(ctx: Context) {
  const { db, study, now } = ctx;
  match(ctx, study.version);
  const data = settings(ctx.body, false);
  const { rule_epoch } = updateRule(study, data);
  const before = rule_epoch !== study.rule_epoch ? await notificationConditions(db, study, now) : null;
  const { rows: [updated] } = await db.query<Study>(`
    UPDATE study SET name=$2,weekday=$3,start_min=$4,end_min=$5,lead_min=$6,minimum=$7,enabled=$8,
      n=$9,m=$10,rule_epoch=$11 WHERE id=$1 RETURNING ` + studyFields,
  [study.id, data.name, data.weekday, data.start_min, data.end_min, data.lead_min, data.minimum,
    data.enabled, data.n, data.m, rule_epoch]);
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
    case 'POST studies':
      if (!admin) fail(403);
      return { status: 201, data: await createStudy(db, body, now) };
    case 'PUT study':
      if (!admin) fail(403);
      return { data: await updateStudy(ctx) };
    case 'POST study/invite': {
      if (!admin) fail(403);
      match(ctx, study.version);
      validate(schemas.empty, body);
      const value = secret();
      await db.query('UPDATE study SET invite_hash=$2 WHERE id=$1', [study.id, digest(value)]);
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

  const command = /^POST members\/([1-9]\d*)\/(expel|reissue)$/.exec(action);
  if (!command && action !== 'POST me/leave') return;
  if (command && !admin) fail(403);
  const id = command ? Number(command[1]) : me.id;
  if (!Number.isSafeInteger(id)) fail(404);
  const target = await member(db, study.id, id);
  if (target.status !== 'active') fail(404);
  validate(schemas.empty, body);
  match(ctx, target.version);
  if (command?.[2] === 'reissue') return { data: await reissue(db, target) };
  if (id === study.admin_id) fail(409, 'admin_required');
  await db.query(`UPDATE member SET status=$2,left_at=$3,personal_hash=NULL,
    excluded_from=(SELECT round_no FROM meeting WHERE study_id=$4 AND closed_at IS NULL)
    WHERE id=$1`, [id, command ? 'expelled' : 'left', now, study.id]);
  await db.query('DELETE FROM session WHERE member_id=$1', [id]);
  return { status: 204 };
}
