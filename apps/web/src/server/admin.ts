import { pool, transaction } from './db/index.ts';
import { fail, ApiError } from './usecases/context.ts';
import { lockStudy, member, seconds } from './usecases/credentials.ts';
import { issueRecovery } from './usecases/recovery.ts';

export async function recover(id: number, source = pool) {
  if (!Number.isSafeInteger(id) || id < 1) fail(422);
  return transaction(async db => {
    const study = await lockStudy(db, id);
    const admin = await member(db, id, study.admin_id);
    if (admin.status !== 'active') fail(409);
    return { study_id: id, admin_id: admin.id, ...await issueRecovery(db, admin.id) };
  }, source);
}

if (import.meta.main) {
  const [, , command, study] = process.argv;
  try {
    if (command !== 'recover') fail(422);
    const result = await recover(Number(study));
    console.error(JSON.stringify({ time: seconds(), actor: 'host', command,
      study: result.study_id, target: result.admin_id, status: 200 }));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof ApiError ? error.message : 'Administrator command failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
