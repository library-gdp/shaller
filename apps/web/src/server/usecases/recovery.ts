import type { PoolClient } from 'pg';
import { sessionSchemas } from '../../../../../packages/contracts/responses.ts';
import { fail, responseJson } from './context.ts';
import { digest, hashPassword, link, seconds, secret } from './credentials.ts';

// All issuers and consumers serialize with membership and session changes on the study row.
export async function issueRecovery(db: PoolClient, memberId: number) {
  const value = secret();
  const expires_at = seconds() + 30 * 60;
  await db.query(`INSERT INTO account_recovery (member_id, link_hash, expires_at) VALUES ($1,$2,$3)
    ON CONFLICT (member_id) DO UPDATE SET link_hash=excluded.link_hash, reset_hash=NULL,
      expires_at=excluded.expires_at`, [memberId, digest(value), expires_at]);
  return { recovery_link: link('recovery', value), expires_at };
}

async function lockTarget(db: PoolClient, field: 'link_hash' | 'reset_hash', hash: Buffer) {
  const { rows } = await db.query(`
    SELECT m.id, m.login_id FROM account_recovery r JOIN member m ON m.id=r.member_id
    JOIN study s ON s.id=m.study_id
    WHERE r.${field}=$1 AND r.expires_at>$2 AND m.status='active' FOR UPDATE OF s`, [hash, seconds()]);
  return rows[0] ?? fail(422, 'invalid_link');
}

export async function openRecovery(db: PoolClient, value: string) {
  const hash = digest(value);
  const target = await lockTarget(db, 'link_hash', hash);
  // Recheck after waiting for a concurrent issue, open or departure. Never extend the expiry.
  const reset_token = secret();
  const { rows } = await db.query(`UPDATE account_recovery SET link_hash=NULL, reset_hash=$3
    WHERE member_id=$1 AND link_hash=$2 AND expires_at>$4 RETURNING expires_at`,
  [target.id, hash, digest(reset_token), seconds()]);
  if (!rows.length) fail(422, 'invalid_link');
  return responseJson(sessionSchemas.recovery, { login_id: target.login_id, reset_token, expires_at: rows[0].expires_at });
}

export async function finishRecovery(db: PoolClient, token: string, password?: string) {
  const hash = digest(token);
  const target = await lockTarget(db, 'reset_hash', hash);
  const passwordHash = password === undefined ? null : await hashPassword(password);
  const result = await db.query(`DELETE FROM account_recovery
    WHERE member_id=$1 AND reset_hash=$2 AND expires_at>$3`, [target.id, hash, seconds()]);
  if (!result.rowCount) fail(422, 'invalid_link');
  if (passwordHash) {
    await db.query('UPDATE member SET password_hash=$2 WHERE id=$1', [target.id, passwordHash]);
    await db.query('DELETE FROM session WHERE member_id=$1', [target.id]);
  }
  return new Response(null, { status: 204 });
}
