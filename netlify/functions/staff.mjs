import { createRouter, requireRole, rateLimit, json } from '../lib/http.mjs';
import { getDb } from '../lib/db.mjs';
import { HttpError, escRe, clean } from '../lib/util.mjs';
import { parsePayload, verifyCode } from '../../public/js/totp.js';

import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto; // older Node runtimes

const ROLES = ['volunteer', 'admin'];

async function personCard(db, p) {
  const team = await db.collection('teams').findOne({ tkey: p.tkey }, { projection: { rid: 1, size: 1 } });
  const room = team?.rid ? await db.collection('rooms').findOne({ rid: team.rid }, { projection: { name: 1 } }) : null;
  return { pid: p.pid, name: p.name, college: p.college, teamName: p.teamName, teamSize: team?.size, role: p.role, room: room?.name || null };
}

export default createRouter({
  'GET /api/staff/types': async (c) => {
    requireRole(c, ROLES);
    const db = await getDb();
    return { types: await db.collection('scan_types').find({ active: true }, { projection: { _id: 0 } }).sort({ order: 1 }).toArray() };
  },

  'POST /api/staff/scan': async (c) => {
    const s = requireRole(c, ROLES);
    const b = await c.json();
    const db = await getDb();
    await rateLimit(`scan:${s.email}`, 180, 60);
    const type = await db.collection('scan_types').findOne({ key: String(b.type || ''), active: true });
    if (!type) throw new HttpError(400, 'Pick what you are scanning for.');

    let p;
    if (b.manual) { // volunteer picked the person from search (no QR available)
      p = await db.collection('participants').findOne({ pid: String(b.pid || '') });
      if (!p) return { status: 'invalid', message: 'Person not found.' };
    } else {
      const parsed = parsePayload(b.payload);
      if (!parsed) return { status: 'invalid', message: 'This is not a valid pass QR.' };
      p = await db.collection('participants').findOne({ pid: parsed.pid });
      if (!p || !(await verifyCode(p.secret, parsed.code, Date.now()))) {
        return { status: 'invalid', message: 'Pass is expired or fake. Ask them to reopen their pass and scan again.' };
      }
    }
    const person = await personCard(db, p);
    if (type.requires) {
      const ok = await db.collection('scans').findOne({ pid: p.pid, type: type.requires }, { projection: { _id: 1 } });
      if (!ok) return { status: 'blocked', message: `Not checked in yet (${type.requires} first).`, person };
    }
    try {
      await db.collection('scans').insertOne({ pid: p.pid, type: type.key, at: new Date(), by: s.email, manual: !!b.manual });
      return { status: 'recorded', message: `${type.label} recorded`, person };
    } catch (e) {
      if (e?.code !== 11000) throw e;
      const prev = await db.collection('scans').findOne({ pid: p.pid, type: type.key }, { projection: { at: 1, by: 1 } });
      return { status: 'duplicate', message: `Already used for ${type.label}`, person, previous: prev ? { at: prev.at, by: prev.by } : null };
    }
  },

  'GET /api/staff/search': async (c) => {
    requireRole(c, ROLES);
    const q = clean(c.url.searchParams.get('q'), 60).toLowerCase();
    if (q.length < 2) return { results: [] };
    const db = await getDb();
    const results = await db.collection('participants')
      .find({ search: { $regex: escRe(q) } }, { projection: { pid: 1, name: 1, email: 1, college: 1, teamName: 1, role: 1, _id: 0 } }).limit(15).toArray();
    return { results };
  },

  'GET /api/staff/stats': async (c) => {
    requireRole(c, ROLES);
    const db = await getDb();
    const [total, rows] = await Promise.all([
      db.collection('participants').estimatedDocumentCount(),
      db.collection('scans').aggregate([{ $group: { _id: '$type', n: { $sum: 1 } } }]).toArray(),
    ]);
    return json({ total, counts: Object.fromEntries(rows.map((r) => [r._id, r.n])) });
  },
});
export const config = { path: '/api/staff/*' };
