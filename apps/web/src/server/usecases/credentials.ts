import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { fail, type Member, type Study } from './context.ts';

export const memberFields = 'id,study_id,nickname,joined_at,status,left_at,first_round,excluded_from,version';
export const studyFields = 'id,admin_id,name,zone,weekday,start_min,enabled,n,m,rule_epoch,version';
export const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest();
export const seconds = () => Math.floor(Date.now() / 1000);

export function origin() {
  const url = new URL(process.env.APP_ORIGIN!);
  if (url.protocol !== 'https:') throw new Error('APP_ORIGIN must use HTTPS');
  return url.origin;
}

export function link(kind: 'recovery' | 'invite', value: string) {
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

// The first 16 bytes are a fresh salt. Use the asynchronous KDF off the event loop.
export function hashPassword(password: string, salt: Buffer = randomBytes(16)): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(Buffer.concat([salt, key]));
    });
  });
}

export async function verifyPassword(password: string, stored?: Buffer) {
  // Run the same work for an unknown or inactive ID.
  const candidate = await hashPassword(password, stored?.subarray(0, 16));
  return stored?.length === candidate.length && timingSafeEqual(candidate, stored);
}
