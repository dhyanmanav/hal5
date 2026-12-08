import { createRouter, requireRole, rateLimit, json } from '../lib/http.mjs';
import { getDb, DEFAULT_SETTINGS } from '../lib/db.mjs';
import { HttpError, randomCode, newId, clean } from '../lib/util.mjs';

const PUBLIC_SETTINGS = ['eventName', 'tagline', 'clubName', 'department', 'venue', 'startsAt', 'contactPhone', 'whatsappLink', 'helpEmail', 'wifi', 'amenities', 'schedule'];

export default createRouter({
  // One round trip gives the phone everything it needs. The rotating QR itself is computed on the phone.
  'GET /api/me': async (c) => {
    const s = requireRole(c, ['participant']);
    const db = await getDb();
    const p = await db.collection('participants').findOne({ pid: s.pid });
    if (!p) throw new HttpError(401, 'Account not found. Ask the organizers.');
    const team = await db.collection('teams').findOne({ tkey: p.tkey });
    const [members, room, announcements, scans, types, settings] = await Promise.all([
      db.collection('participants').find({ tkey: p.tkey }, { projection: { name: 1, role: 1, joined: 1, _id: 0 } }).toArray(),
      team?.rid ? db.collection('rooms').findOne({ rid: team.rid }, { projection: { name: 1, notes: 1, _id: 0 } }) : null,
      db.collection('announcements').find({}, { projection: { title: 1, body: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(15).toArray(),
      db.collection('scans').find({ pid: p.pid }, { projection: { type: 1, at: 1, _id: 0 } }).toArray(),
      db.collection('scan_types').find({ active: true }, { projection: { key: 1, label: 1, _id: 0 } }).sort({ order: 1 }).toArray(),
      db.collection('settings').findOne({ _id: 'main' }),
    ]);
    const pub = {};
    for (const k of PUBLIC_SETTINGS) pub[k] = settings?.[k] ?? DEFAULT_SETTINGS[k] ?? '';
    return json({
      now: Date.now(),
      me: { pid: p.pid, name: p.name, email: p.email, college: p.college, role: p.role, secret: p.secret },
      team: { name: p.teamName, size: team?.size || members.length, members, inviteCode: p.role === 'leader' ? team?.inviteCode : undefined },
      room: room || null, announcements, scans, types, settings: pub,
    }, 200, { 'cache-control': 'private, no-store' });
  },

  'POST /api/me/regenerate-invite': async (c) => {
    const s = requireRole(c, ['participant']);
    const db = await getDb();
    const p = await db.collection('participants').findOne({ pid: s.pid });
    if (!p || p.role !== 'leader') throw new HttpError(403, 'Only the team leader can do this.');
    await rateLimit(`regen:${p.pid}`, 5, 3600);
    const inviteCode = randomCode(8);
    await db.collection('teams').updateOne({ tkey: p.tkey }, { $set: { inviteCode } });
    return { ok: true, inviteCode };
  },

  'POST /api/me/help': async (c) => {
    const s = requireRole(c, ['participant']);
    const message = clean((await c.json()).message, 600);
    if (message.length < 3) throw new HttpError(400, 'Write a short message first.');
    const db = await getDb();
    await rateLimit(`help:${s.pid}`, 5, 3600);
    const p = await db.collection('participants').findOne({ pid: s.pid }, { projection: { name: 1, email: 1, phone: 1, teamName: 1 } });
    await db.collection('help_requests').insertOne({ _id: newId(), pid: s.pid, name: p?.name, email: p?.email, phone: p?.phone, teamName: p?.teamName, message, status: 'open', createdAt: new Date() });
    return { ok: true };
  },
});
export const config = { path: ['/api/me', '/api/me/*'] };
