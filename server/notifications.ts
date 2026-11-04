import { randomUUID } from 'node:crypto';
import { rows, exec } from './db.ts';
import { sendEmail, type EmailData, type EmailKind } from './email.ts';
export async function queueEmail(userId: string, kind: EmailKind, data: EmailData, dedupe: string) {
  const [recipient] = await rows('SELECT google_sub FROM users WHERE id=?', [userId]);
  if (String(recipient?.google_sub).startsWith('phirmy-runtime-probe-')) return;
  await exec(
    'INSERT IGNORE INTO notifications(id,user_id,kind,dedupe_key,payload) VALUES (?,?,?,?,?)',
    [randomUUID(), userId, kind, dedupe, JSON.stringify(data)],
  );
}
export async function deliverNotifications() {
  if (process.env.MAIL_DISABLED === 'true') return;
  const [next] = await rows(
    "SELECT n.*,u.email,u.name FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.status='pending' AND n.next_attempt<=UTC_TIMESTAMP(3) AND u.suspended=FALSE ORDER BY n.created_at LIMIT 1",
  );
  if (!next) return;
  const data = typeof next.payload === 'string' ? JSON.parse(next.payload) : next.payload;
  try {
    await sendEmail(next.email, next.kind, { ...data, name: next.name });
    await exec("UPDATE notifications SET status='sent',attempts=attempts+1 WHERE id=?", [next.id]);
  } catch {
    await exec(
      "UPDATE notifications SET status=IF(attempts>=2,'failed','pending'),attempts=attempts+1,next_attempt=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE) WHERE id=?",
      [next.id],
    );
  }
}
