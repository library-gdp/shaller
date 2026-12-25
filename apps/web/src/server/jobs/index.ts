import { pool, transaction } from '../db/index.ts';
import { settleDeadline } from '../usecases/meetings.ts';
import { scheduledAlerts } from '../usecases/notifications.ts';
import { drain } from './delivery.ts';

export async function runJobs(source = pool, clock = () => Math.floor(Date.now() / 1000)) {
  const { rows } = await source.query('SELECT study_id FROM meeting WHERE closed_at IS NULL');
  let failed = false;
  for (const { study_id } of rows) {
    try {
      await transaction(async db => {
        await db.query('SELECT id FROM study WHERE id=$1 FOR UPDATE', [study_id]);
        const now = clock();
        await settleDeadline(db, study_id, now);
        await scheduledAlerts(db, study_id, now);
      }, source);
    } catch {
      failed = true;
    }
  }
  await drain(source, clock);
  if (failed) throw new Error('Scheduled work failed');
}
