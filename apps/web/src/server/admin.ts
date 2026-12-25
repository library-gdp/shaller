import { readFileSync } from 'node:fs';
import { pool, transaction } from './db/index.ts';
import { createStudy } from './usecases/accounts.ts';
import { fail, ApiError } from './usecases/context.ts';
import { lockStudy, member, reissue, seconds } from './usecases/credentials.ts';

export async function initialize(input: unknown, source = pool) {
  return transaction(async db => {
    await db.query('LOCK TABLE study IN SHARE ROW EXCLUSIVE MODE');
    if ((await db.query('SELECT FROM study LIMIT 1')).rowCount) fail(409, 'already_initialized');
    return createStudy(db, input, seconds());
  }, source);
}

export async function recover(id: number, source = pool) {
  if (!Number.isSafeInteger(id) || id < 1) fail(422);
  return transaction(async db => {
    const study = await lockStudy(db, id);
    const admin = await member(db, id, study.admin_id);
    if (admin.status !== 'active') fail(409);
    return { study_id: id, admin_id: admin.id, ...await reissue(db, admin) };
  }, source);
}

if (import.meta.main) {
  const [, , command, study] = process.argv;
  try {
    const result = command === 'init' ? await initialize(JSON.parse(readFileSync(0, 'utf8')))
      : command === 'recover' ? await recover(Number(study)) : fail(422);
    console.error(JSON.stringify({ time: seconds(), actor: 'host', command,
      study: 'study' in result ? result.study.id : result.study_id,
      target: 'study' in result ? result.study.admin_id : result.admin_id, status: 200 }));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof ApiError ? error.message : 'Administrator command failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
