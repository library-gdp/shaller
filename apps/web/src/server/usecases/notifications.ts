import type { PoolClient } from 'pg';
import { localDate } from '../domain/meeting.ts';
import type { Context, Study } from './context.ts';
import { evaluation } from './meeting-queries.ts';

import type { Kind } from '../../../../../packages/contracts/social.ts';

// Caller holds the study lock. Only newly inserted inbox rows create push work.
async function emit(
  db: PoolClient, studyId: number, now: number, kind: Kind, key: string, target: string,
  audience: { only?: number, except?: number, unanswered?: number, restDay?: string } = {},
) {
  await db.query(
    `WITH added AS (
       INSERT INTO notification(member_id,kind,event_key,target,created_at)
       SELECT m.id,$3,$4,$5,$2 FROM member m
       LEFT JOIN preference p ON p.member_id=m.id AND p.kind=$3
       WHERE m.study_id=$1 AND m.status='active' AND p.enabled IS DISTINCT FROM false
         AND ($6::bigint IS NULL OR m.id=$6) AND m.id IS DISTINCT FROM $7::bigint
         AND NOT EXISTS (SELECT FROM participation a WHERE a.meeting_id=$8 AND a.member_id=m.id AND a.response IS NOT NULL)
         AND NOT EXISTS (SELECT FROM rest r WHERE r.member_id=m.id AND $9 BETWEEN r.first_day AND r.last_day)
       ON CONFLICT DO NOTHING RETURNING id, member_id
     )
     INSERT INTO delivery(notification_id,token_hash,next_at)
     SELECT a.id,s.token_hash,$2 FROM added a JOIN session s ON s.member_id=a.member_id
     WHERE s.platform='android' AND s.push_token IS NOT NULL AND s.expires_at>$2`,
    [studyId, now, kind, key, target, audience.only, audience.except, audience.unanswered, audience.restDay]);
}

export function notifyJoined(db: PoolClient, studyId: number, memberId: number, now: number) {
  return emit(db, studyId, now, 'joined', String(memberId), '/members/' + memberId, { except: memberId });
}

async function invalidate(db: PoolClient, ids: number[]) {
  if (!ids.length) return;
  await db.query('UPDATE notification SET invalid=true WHERE id=ANY($1)', [ids]);
  await db.query("UPDATE delivery SET state='failed' WHERE state='pending' AND notification_id=ANY($1)", [ids]);
}

async function retireSchedules(db: PoolClient, studyId: number) {
  const result = await db.query(
    `SELECT n.id FROM notification n JOIN member m ON n.member_id=m.id
     WHERE m.study_id=$1 AND n.kind IN ('reminder','unanswered') AND NOT n.invalid
     AND NOT EXISTS (SELECT FROM meeting a WHERE a.study_id=$1 AND a.closed_at IS NULL
       AND n.event_key=a.id::text || ':' || a.revision::text)`, [studyId]);
  await invalidate(db, result.rows.map(row => row.id));
}

export async function notifyMeeting(ctx: Context, kind: 'changed'|'signup'|'material', meetingId: number, key: string) {
  if (kind === 'changed') await retireSchedules(ctx.db, ctx.study.id);
  await emit(ctx.db, ctx.study.id, ctx.now, kind, key, '/meetings/' + meetingId);
}

export async function scheduledAlerts(db: PoolClient, studyId: number, now: number) {
  const { rows: [row] } = await db.query(
    `SELECT a.id,a.starts,a.deadline,a.revision,s.zone FROM meeting a JOIN study s ON s.id=a.study_id
     WHERE a.study_id=$1 AND a.closed_at IS NULL`, [studyId]);
  if (!row) return;
  const key = row.id + ':' + row.revision;
  const target = '/meetings/' + row.id;
  const due = (until: number) => until - 86400 <= now && now < until;
  if (due(row.starts)) {
    await emit(db, studyId, now, 'reminder', key, target, { restDay: localDate(row.starts, row.zone).toString() });
  }
  if (due(row.deadline)) {
    await emit(db, studyId, now, 'unanswered', key, target, { unanswered: row.id });
  }
}

export async function notificationConditions(
  db: PoolClient, study: Study, now: number,
  results?: Awaited<ReturnType<typeof evaluation>>,
) {
  const { rows: [open] } = await db.query('SELECT id FROM meeting WHERE study_id=$1 AND closed_at IS NULL', [study.id]);
  const desired = new Map<string, { member: number, kind: Kind, meeting: number }>();
  for (const row of results ?? await evaluation(db, study, now)) {
    const member = row.member_id;
    for (const meeting of row.warningRounds) {
      desired.set(member + ':warning:' + meeting, { member, kind: 'warning', meeting });
    }
    if (row.preview) desired.set(member + ':preview:' + open.id, { member, kind: 'preview', meeting: open.id });
  }
  return desired;
}

export async function reconcile(
  db: PoolClient, study: Study, now: number, versionKey: string,
  before: Awaited<ReturnType<typeof notificationConditions>>,
) {
  await retireSchedules(db, study.id);
  const results = await evaluation(db, study, now);
  const desired = await notificationConditions(db, study, now, results);
  const existing = await db.query(
    `SELECT n.id,n.member_id,n.kind,split_part(n.event_key,':',1) meeting
     FROM notification n JOIN member m ON m.id=n.member_id
     WHERE m.study_id=$1 AND n.kind IN ('warning','preview') AND NOT n.invalid`, [study.id]);
  const retired = existing.rows.filter(n => !desired.delete(n.member_id + ':' + n.kind + ':' + n.meeting));
  await invalidate(db, retired.map(n => n.id));
  // A muted condition may have no inbox row. Re-enabling does not make it new.
  for (const [key, { member, kind, meeting }] of desired) {
    if (before.has(key)) continue;
    await emit(db, study.id, now, kind, meeting + ':' + versionKey, '/meetings/' + meeting, { only: member });
  }
  return results;
}
