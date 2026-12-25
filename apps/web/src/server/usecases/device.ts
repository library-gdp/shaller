import { socialSchemas } from '../../../../../packages/contracts/social.ts';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { fail, validate, type Context } from './context.ts';

function key() {
  const bytes = Buffer.from(process.env.PUSH_TOKEN_KEY ?? '', 'base64');
  if (bytes.length !== 32) throw new Error('Missing or malformed PUSH_TOKEN_KEY');
  return bytes;
}

// The fingerprint enables device handoff without decrypting every other session.
// Bind the ciphertext to this session and fingerprint.
function seal(token: string, session: Buffer, fingerprint: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.concat([session, fingerprint]));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([fingerprint, iv, cipher.getAuthTag(), data]);
}

export function openDevice(bytes: Buffer, session: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(32, 44));
  decipher.setAAD(Buffer.concat([session, bytes.subarray(0, 32)]));
  decipher.setAuthTag(bytes.subarray(44, 60));
  return Buffer.concat([decipher.update(bytes.subarray(60)), decipher.final()]).toString('utf8');
}

export async function registerDevice({ db, body, tokenHash, me }: Context) {
  validate(socialSchemas.device, body);
  const device = await db.query("SELECT FROM session WHERE token_hash=$1 AND platform='android' AND member_id=$2",
    [tokenHash, me.id]);
  if (!device.rowCount) fail(403);
  const token = body.push_token as string | null;
  let sealed: Buffer | null = null;
  if (token) {
    const fingerprint = createHash('sha256').update(token).digest();
    sealed = seal(token, tokenHash, fingerprint);
    // Different studies can register the same device concurrently.
    await db.query('SELECT pg_advisory_xact_lock($1::bigint)', [fingerprint.readBigInt64BE()]);
    await db.query(
      `UPDATE session SET push_token=NULL WHERE substring(push_token FROM 1 FOR 32)=$1
       AND token_hash<>$2`, [fingerprint, tokenHash]);
  }
  const result = await db.query(
    `UPDATE session SET push_token=$1 WHERE token_hash=$2 AND platform='android' AND member_id=$3`,
    [sealed, tokenHash, me.id]);
  if (!result.rowCount) fail(403);
  return { status: 204 };
}
