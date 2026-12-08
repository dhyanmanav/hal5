// Removes imported people and everything tied to them, so you can import the real Unstop file.
// KEEPS: event details, staff/volunteers, scan types, rooms, announcements, sent-mail log.
// Usage:   node scripts/reset-data.mjs          (shows what it would do)
//          node scripts/reset-data.mjs --yes     (does it)
//          add --rooms to also delete rooms
import { readFileSync, existsSync } from 'node:fs';
if (existsSync('.env')) for (const l of readFileSync('.env', 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const args = process.argv.slice(2);
const { getDb } = await import('../netlify/lib/db.mjs');
try {
  const db = await getDb();
  const wipe = ['participants', 'teams', 'scans', 'help_requests', 'otps', 'rate'];
  if (args.includes('--rooms')) wipe.push('rooms');
  console.log(`Database: ${db.databaseName}`);
  if (!args.includes('--yes')) {
    for (const n of wipe) console.log(`  would delete ${await db.collection(n).countDocuments()} from ${n}`);
    console.log(`  would delete ${await db.collection('mail_jobs').countDocuments({ status: { $in: ['queued', 'sending', 'failed'] } })} unsent emails`);
    console.log('\nNothing was changed. Run again with --yes to do it.');
    process.exit(0);
  }
  for (const n of wipe) console.log(`${n}: ${(await db.collection(n).deleteMany({})).deletedCount} deleted`);
  console.log(`unsent emails: ${(await db.collection('mail_jobs').deleteMany({ status: { $in: ['queued', 'sending', 'failed'] } })).deletedCount} deleted`);
  console.log('Done. Now import your real Unstop file in the admin Import tab.');
  process.exit(0);
} catch (e) { console.error('Failed:', e.message); process.exit(1); }
