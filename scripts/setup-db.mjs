// Run once after setting MONGODB_URI:  npm run setup-db
// Creates indexes (incl. the unique one that blocks double scans) and default scan types/settings.
import { readFileSync, existsSync } from 'node:fs';
if (existsSync('.env')) for (const l of readFileSync('.env', 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const { getDb } = await import('../netlify/lib/db.mjs');
try {
  const db = await getDb();
  await db.command({ ping: 1 });
  const idx = await db.collection('scans').indexes();
  console.log('Connected to database:', db.databaseName);
  console.log('Scan uniqueness index present:', idx.some((i) => i.unique && i.key.pid === 1 && i.key.type === 1));
  console.log('Scan types:', (await db.collection('scan_types').find().toArray()).map((t) => t.key).join(', '));
  console.log('Setup complete.');
  process.exit(0);
} catch (e) { console.error('Setup failed:', e.message); process.exit(1); }
