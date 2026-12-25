import type { Pool } from 'pg';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { openDevice } from '../usecases/device.ts';

type Sender = (token: string, id: string) => Promise<unknown>;

const sendFirebase: Sender = (token, id) => {
  const app = getApps()[0] ?? initializeApp();
  return getMessaging(app).send({
    token, data: { id }, notification: { title: 'Shaller', body: '새 알림이 있습니다.' },
    android: { notification: { tag: id } },
  });
};

const maxAttempts = 6; // first attempt and up to five retries

// Claim one delivery atomically. A crash leaves a short lease; a late result
// cannot overwrite a newer attempt or a cancellation.
async function claim(source: Pool, now: number) {
  const result = await source.query(
    `WITH candidate AS (
       SELECT d.notification_id,d.token_hash,s.push_token,
         (NOT n.invalid AND p.enabled IS DISTINCT FROM false AND m.status='active'
          AND s.expires_at>$1 AND s.platform='android' AND s.push_token IS NOT NULL
          AND d.attempts<$2
          AND (n.kind NOT IN ('reminder','unanswered') OR EXISTS (
            SELECT FROM meeting a JOIN study st ON st.id=a.study_id
            WHERE a.study_id=m.study_id AND a.closed_at IS NULL
            AND n.event_key=a.id::text || ':' || a.revision::text
            AND CASE WHEN n.kind='reminder' THEN a.starts>$1
              AND NOT EXISTS (SELECT FROM rest r WHERE r.member_id=m.id
                AND (to_timestamp(a.starts) AT TIME ZONE st.zone)::date BETWEEN r.first_day::date AND r.last_day::date)
            ELSE
              a.deadline>$1 AND NOT EXISTS (SELECT FROM participation r
                WHERE r.meeting_id=a.id AND r.member_id=m.id AND r.response IS NOT NULL) END
          ))) eligible
       FROM delivery d JOIN notification n ON d.notification_id=n.id
       JOIN session s ON s.token_hash=d.token_hash AND s.member_id=n.member_id
       JOIN member m ON m.id=s.member_id
       LEFT JOIN preference p ON p.member_id=m.id AND p.kind=n.kind
       WHERE d.state='pending' AND d.next_at<=$1
       ORDER BY d.next_at,d.notification_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
     )
     UPDATE delivery d SET state=CASE WHEN c.eligible THEN 'pending' ELSE 'failed' END,
         attempts=d.attempts+c.eligible::int,next_at=$1+300
     FROM candidate c WHERE d.notification_id=c.notification_id AND d.token_hash=c.token_hash
     RETURNING d.*,c.push_token`, [now, maxAttempts]);
  return result.rows[0];
}

export async function drain(source: Pool, clock: () => number, send: Sender = sendFirebase) {
  // Bound each pass so an ongoing backlog does not starve deadline checks.
  for (let count = 0; count < 100; count++) {
    const row = await claim(source, clock());
    if (!row) break;
    if (row.state === 'failed') continue;
    let state = 'sent';
    try {
      await send(openDevice(row.push_token, row.token_hash), String(row.notification_id));
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'messaging/invalid-registration-token' || code === 'messaging/registration-token-not-registered') {
        await source.query('UPDATE session SET push_token=NULL WHERE token_hash=$1 AND push_token=$2',
          [row.token_hash, row.push_token]);
        state = 'failed';
      } else {
        state = row.attempts >= maxAttempts ? 'failed' : 'pending';
      }
    }
    await source.query(
      `UPDATE delivery SET state=$1,next_at=$2 WHERE notification_id=$3 AND token_hash=$4 AND version=$5`,
      [state, clock() + 60 * 2 ** (row.attempts - 1), row.notification_id, row.token_hash, row.version]);
  }
}
