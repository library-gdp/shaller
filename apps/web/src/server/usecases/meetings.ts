import { meetingSchemas as schemas } from '../../../../../packages/contracts/meetings.ts';
import type { PoolClient } from 'pg';
import {
  assessDeadline, canRecord, canSignUp, closeMeeting, decide, newMeeting, type Decision, type Meeting,
} from '../domain/meeting.ts';
import { fail, match, validate, type Context, type Result, type Study } from './context.ts';
import { attach, download } from './materials.ts';
import { currentCount, detail, listing, numericId, type Row } from './meeting-queries.ts';
import { notificationConditions, notifyMeeting, reconcile } from './social.ts';

export { evaluation } from './meeting-queries.ts';

async function insert(db: PoolClient, studyId: number, m: Meeting) {
  const { rows: [row] } = await db.query<Meeting & { id: number; version: number }>(
    `INSERT INTO meeting (study_id,round_no,starts,ends,deadline,weekday,start_min,end_min,lead_min,minimum)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [studyId, m.round_no, m.starts, m.ends, m.deadline, m.weekday, m.start_min, m.end_min, m.lead_min, m.minimum]);
  return row;
}

export function insertMeeting(db: PoolClient, study: Study, after: number, roundNo: number) {
  return insert(db, study.id, newMeeting(study, after, roundNo));
}

// Caller holds the study lock. Run before the command savepoint so conflicts retain the snapshot.
export async function settleDeadline(db: PoolClient, studyId: number, now: number) {
  const { rows: [row] } = await db.query<Row>(
    `SELECT m.*, ${currentCount} FROM meeting m
     WHERE study_id=$1 AND closed_at IS NULL AND decision='pending' AND deadline<=$2`, [studyId, now]);
  if (!row) return;
  const snapshot = assessDeadline(row, now, row.current_count);
  await db.query('UPDATE meeting SET deadline_count=$2,decision=$3 WHERE id=$1',
    [row.id, snapshot.deadline_count, snapshot.decision]);
}

async function changeSchedule(ctx: Context, meeting: Row) {
  const { body, study, db, now } = ctx;
  let action: Decision;
  if (body.kind === 'change') {
    validate(schemas.change, body);
    const { rows: [prior] } = await db.query(
      'SELECT starts FROM meeting WHERE study_id=$1 AND round_no=$2', [study.id, meeting.round_no - 1]);
    action = { kind: 'change', starts: body.starts as number, ends: body.ends as number,
      previousStarts: prior?.starts ?? null };
  } else {
    validate(schemas.decision, body);
    if (body.kind === 'proceed' && meeting.decision !== 'required') fail(409);
    action = { kind: body.kind as 'proceed' | 'carry' };
  }
  let result;
  try {
    result = decide(meeting, study.zone, action, now, meeting.current_count);
  } catch (error) {
    if (error instanceof RangeError) fail(422);
    throw error;
  }
  const { starts, ends, deadline, revision, decision, deadline_count } = result.meeting;
  await db.query(
    `UPDATE meeting SET starts=$2,ends=$3,deadline=$4,revision=$5,decision=$6,deadline_count=$7 WHERE id=$1`,
    [meeting.id, starts, ends, deadline, revision, decision, deadline_count]);
  if (result.resetResponses) {
    await db.query('UPDATE participation SET response=NULL WHERE meeting_id=$1 AND response IS NOT NULL', [meeting.id]);
  }
  if (meeting.revision !== revision) await notifyMeeting(ctx, 'changed', meeting.id, `${meeting.id}:${revision}`);
}

async function close(ctx: Context, meeting: Row) {
  const { db, study, now } = ctx;
  validate(schemas.close, ctx.body);
  if (meeting.decision === 'required') fail(409, 'decision_required');
  const result = closeMeeting(meeting, study, now, meeting.current_count);
  const { closed_at, enabled, n, m, rule_epoch } = result.closed;
  const before = await notificationConditions(db, study, now);
  const { rows: [closed] } = await db.query(
    'UPDATE meeting SET closed_at=$2,enabled=$3,n=$4,m=$5,rule_epoch=$6 WHERE id=$1 RETURNING *',
    [meeting.id, closed_at, enabled, n, m, rule_epoch]);
  const next = await insert(db, study.id, result.next);
  const results = await reconcile(db, study, now, `meeting:${meeting.id}:${closed.version}`, before);
  const evaluation = results.map(({ warningRounds, ...row }) => row);
  return { data: { closed, next, evaluation } };
}

async function participate(ctx: Context, meeting: Row, action: string, targetId?: string) {
  const { db, me, admin, study, body, now } = ctx;
  const memberId = targetId ? numericId(targetId) : me.id;
  const before = meeting.closed_at !== null ? await notificationConditions(db, study, now) : null;
  const keys = [meeting.id, memberId, study.id];
  if (action === 'response') {
    validate(schemas.response, body);
    await db.query(
      `INSERT INTO participation (meeting_id,member_id,study_id,response) VALUES ($1,$2,$3,$4)
       ON CONFLICT (meeting_id,member_id) DO UPDATE SET response=excluded.response`, [...keys, body.response]);
  } else if (action === 'signup') {
    validate(schemas.signup, body);
    if (!canSignUp(meeting, now)) fail(409);
    const title = (body.title as string | null)?.trim() || null;
    const previous = await db.query(
      'SELECT 1 FROM participation WHERE meeting_id=$1 AND member_id=$2 AND signed_up', [meeting.id, memberId]);
    await db.query(
      `INSERT INTO participation (meeting_id,member_id,study_id,signed_up,title) VALUES ($1,$2,$3,true,$4)
       ON CONFLICT (meeting_id,member_id) DO UPDATE SET signed_up=true,title=excluded.title`, [...keys, title]);
    if (!previous.rowCount) await notifyMeeting(ctx, 'signup', meeting.id, `${meeting.id}:${memberId}`);
  } else {
    validate(schemas.records, body);
    const { rows: [target] } = await db.query(
      'SELECT first_round,excluded_from FROM member WHERE id=$1 AND study_id=$2', [memberId, study.id]);
    if (!target) fail(404);
    if (!canRecord(meeting, target, { admin, self: memberId === me.id })) fail(403);
    await db.query(
      `INSERT INTO participation (meeting_id,member_id,study_id,attended,presented)
       VALUES ($1,$2,$3,coalesce($4,false),coalesce($5,false))
       ON CONFLICT (meeting_id,member_id) DO UPDATE
       SET attended=coalesce($4,participation.attended),presented=coalesce($5,participation.presented)`,
      [...keys, body.attended, body.presented]);
  }
  // A single meeting version guards all its dependent writes, including newly inserted rows.
  const { rows: [updated] } = await db.query('UPDATE meeting SET version=version+1 WHERE id=$1 RETURNING version',
    [meeting.id]);
  if (before) await reconcile(db, study, now, `meeting:${meeting.id}:${updated.version}`, before);
}

export async function meetings(ctx: Context): Promise<Result | undefined> {
  const { path, request, db, study } = ctx;
  if (request.method === 'GET') {
    const file = /^materials\/([\da-f-]+)$/i.exec(path);
    if (file) return download(ctx, file[1]);
    const read = /^meetings\/(current|\d+)$/.exec(path);
    if (read) return { data: await detail(ctx, read[1] === 'current' ? null : numericId(read[1])) };
    return listing(ctx);
  }
  const write = /^meetings\/(\d+)\/(response|signup|records\/(\d+)|decision|close|materials)$/.exec(path);
  if (!write) return;
  const [, rawId, action, target] = write;
  const method = target || action === 'response' || action === 'signup' ? 'PUT' : 'POST';
  if (request.method !== method) return;
  const id = numericId(rawId);
  const { rows: [meeting] } = await db.query<Row>(
    `SELECT m.*, ${currentCount} FROM meeting m WHERE id=$1 AND study_id=$2`, [id, study.id]);
  if (!meeting) fail(404);
  if (action === 'materials') return attach(ctx, meeting);
  if ((action === 'decision' || action === 'close') && !ctx.admin) fail(403);
  match(ctx, meeting.version);
  if (!target && meeting.closed_at !== null) fail(409);
  if (action === 'close') return close(ctx, meeting);
  if (action === 'decision') await changeSchedule(ctx, meeting);
  else await participate(ctx, meeting, action, target);
  return { data: await detail(ctx, id) };
}
