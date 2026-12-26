import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { fail, type Member, type Study } from './context.ts';

export const memberFields = 'id,study_id,nickname,joined_at,status,left_at,first_round,excluded_from,version';
export const studyFields = 'id,admin_id,name,zone,weekday,start_min,end_min,lead_min,minimum,enabled,n,m,rule_epoch,version';
export const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest();
export const seconds = () => Math.floor(Date.now() / 1000);

export function origin() {
  const url = new URL(process.env.APP_ORIGIN!);
  if (url.protocol !== 'https:') throw new Error('APP_ORIGIN must use HTTPS');
  return url.origin;
}

export function link(kind: 'personal' | 'invite', value: string) {
  return origin() + '/#' + kind + '=' + value;
}

export async function lockStudy(db: PoolClient, id: number) {
  const { rows } = await db.query<Study>('SELECT ' + studyFields + ' FROM study WHERE id=$1 FOR UPDATE', [id]);
  return rows[0] ?? fail(404);
}

export async function member(db: PoolClient, study: number, id: number) {
  const { rows } = await db.query<Member>('SELECT ' + memberFields + ' FROM member WHERE study_id=$1 AND id=$2', [study, id]);
  return rows[0] ?? fail(404);
}

export async function reissue(db: PoolClient, target: Member) {
  const value = secret();
  await db.query('UPDATE member SET personal_hash=$2 WHERE id=$1', [target.id, digest(value)]);
  await db.query('DELETE FROM session WHERE member_id=$1', [target.id]);
  return { personal_link: link('personal', value) };
}
