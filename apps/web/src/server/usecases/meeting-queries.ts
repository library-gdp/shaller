import { Temporal } from '@js-temporal/polyfill';
import type { PoolClient } from 'pg';
import { evaluate, type Rule } from '../domain/evaluation.ts';
import type { Meeting, Membership } from '../domain/meeting.ts';
import { fail, type Context, type Study } from './context.ts';

export type Row = Meeting & { id: number; version: number; current_count: number };

// The snapshot at the deadline and the live count use the same enrollment boundaries.
export const currentCount = `(SELECT count(*) FROM participation p JOIN member u ON u.id=p.member_id
  WHERE p.meeting_id=m.id AND p.response='yes' AND u.first_round<=m.round_no
    AND (u.excluded_from IS NULL OR u.excluded_from>m.round_no)) AS current_count`;

export async function detail({ db, study }: Context, id: number | null) {
  const { rows: [meeting] } = await db.query<Row>(
    `SELECT m.*, ${currentCount} FROM meeting m WHERE study_id=$1 AND
      CASE WHEN $2::bigint IS NULL THEN closed_at IS NULL ELSE id=$2 END`, [study.id, id]);
  if (!meeting) fail(404);
  const { rows: participants } = await db.query(
    `SELECT u.id AS member_id, u.nickname, u.status,
        u.first_round<=$3 AND (u.excluded_from IS NULL OR u.excluded_from>$3) AS enrolled,
        p.response, coalesce(p.signed_up,false) AS signed_up, p.title,
        coalesce(p.attended,false) AS attended, coalesce(p.presented,false) AS presented, p.version
     FROM member u LEFT JOIN participation p ON p.member_id=u.id AND p.meeting_id=$2
     WHERE u.study_id=$1 AND ((u.first_round<=$3 AND (u.excluded_from IS NULL OR u.excluded_from>$3))
       OR p.member_id IS NOT NULL) ORDER BY u.id`, [study.id, meeting.id, meeting.round_no]);
  const { rows: materials } = await db.query(
    'SELECT id,meeting_id,member_id,url,filename,created_at FROM material WHERE meeting_id=$1 ORDER BY created_at,id',
    [meeting.id]);
  return { ...meeting, participants, materials };
}

type Person = Membership & { member_id: number; nickname: string; status: string };
type Closed = Rule & { id: number; round_no: number; starts: number };
type Flags = { member_id: number; meeting_id: number; attended: boolean; presented: boolean };

export async function evaluation(db: PoolClient, study: Study, now: number, memberId: number | null = null) {
  const { rows: people } = await db.query<Person>(
    `SELECT id AS member_id,nickname,status,first_round,excluded_from FROM member
     WHERE study_id=$1 AND ($2::bigint IS NULL OR id=$2) ORDER BY id`, [study.id, memberId]);
  const { rows: rounds } = await db.query<Closed>(
    `SELECT id,round_no,starts,enabled,n,m,rule_epoch FROM meeting
     WHERE study_id=$1 AND closed_at IS NOT NULL ORDER BY round_no`, [study.id]);
  const ids = new Map(rounds.map(r => [r.round_no, r.id]));
  const { rows: flags } = await db.query<Flags>(
    `SELECT meeting_id,member_id,attended,presented FROM participation
     WHERE study_id=$1 AND (attended OR presented) AND ($2::bigint IS NULL OR member_id=$2)`,
    [study.id, memberId]);
  const records = new Map(flags.map(f => [`${f.member_id}:${f.meeting_id}`, f]));
  return people.map(person => {
    const { member_id, nickname, status } = person;
    const history = rounds.map(round => {
      const record = records.get(`${member_id}:${round.id}`);
      return { ...round, attended: !!record?.attended, presented: !!record?.presented };
    });
    const { daysSincePresentation, warningRounds, ...stats } = evaluate(person, history, study, study.zone, now);
    return { member_id, nickname, status, ...stats, days_since_presentation: daysSincePresentation,
      warningRounds: warningRounds.map(round => ids.get(round)!) };
  });
}

function page<T>({ cursor, limit }: Context, rows: T[]) {
  return { data: { items: rows.slice(0, limit), next: rows.length > limit ? cursor + limit : null } };
}

export function numericId(raw: string) {
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) fail(422);
  return Number(raw);
}

function boundary(raw: string | null, zone: string, inclusiveEnd = false) {
  if (raw === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) fail(422);
  try {
    const day = Temporal.PlainDate.from(raw).add({ days: Number(inclusiveEnd) });
    return day.toZonedDateTime(zone).epochMilliseconds / 1000;
  } catch {
    fail(422);
  }
}

export async function listing(ctx: Context) {
  const { path, db, study, query, now, cursor, limit } = ctx;
  if (path === 'stats') {
    const id = query.get('member_id');
    const stats = await evaluation(db, study, now, id === null ? null : numericId(id));
    if (id !== null && !stats.length) fail(404);
    return page(ctx, stats.slice(cursor, cursor + limit + 1).map(({ warningRounds, ...row }) => row));
  }
  const history = /^members\/(\d+)\/history$/.exec(path);
  if (!history && path !== 'meetings' && path !== 'talks') return;
  const from = boundary(query.get('from'), study.zone);
  const to = boundary(query.get('to'), study.zone, true);
  if (from !== null && to !== null && from >= to) fail(422);
  const range = 'm.study_id=$1 AND ($2::bigint IS NULL OR m.starts>=$2) AND ($3::bigint IS NULL OR m.starts<$3)';
  const args = [study.id, from, to, limit + 1, cursor];
  if (path === 'meetings') {
    const { rows } = await db.query(
      `SELECT m.* FROM meeting m WHERE ${range} ORDER BY round_no DESC LIMIT $4 OFFSET $5`, args);
    return page(ctx, rows);
  }
  const id = history ? numericId(history[1]) : null;
  if (id && !(await db.query('SELECT 1 FROM member WHERE study_id=$1 AND id=$2', [study.id, id])).rowCount)
    fail(404);
  const q = query.get('q')?.trim() ?? '';
  if (q.length > 512 || q.includes('\0')) fail(422);
  const filter = history
    ? 'p.member_id=$6 AND m.closed_at IS NOT NULL AND (p.attended OR p.presented)'
    : `(p.signed_up OR p.presented) AND (strpos(lower(coalesce(p.title,'')),lower($6))>0
        OR strpos(lower(u.nickname),lower($6))>0)`;
  const { rows } = await db.query(
    `SELECT p.meeting_id,m.round_no,m.starts,m.ends,m.closed_at,p.member_id,u.nickname,
        p.signed_up,p.title,p.attended,p.presented
     FROM meeting m JOIN participation p ON p.meeting_id=m.id JOIN member u ON u.id=p.member_id
     WHERE ${range} AND ${filter} ORDER BY m.round_no DESC,p.member_id LIMIT $4 OFFSET $5`,
    [...args, id ?? q]);
  return page(ctx, rows);
}
