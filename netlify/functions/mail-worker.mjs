import { getDb } from '../lib/db.mjs';
import { processQueue } from '../lib/mail.mjs';

// Runs every 10 minutes on Netlify. Sends queued mail while staying under the daily cap.
export default async () => {
  try {
    const db = await getDb();
    const queued = await db.collection('mail_jobs').countDocuments({ status: 'queued' });
    if (!queued) return;
    console.log('[mail-worker]', JSON.stringify(await processQueue(db, { limit: 20 })));
  } catch (e) { console.error('[mail-worker] failed:', e.message); }
};
export const config = { schedule: '*/10 * * * *' };
