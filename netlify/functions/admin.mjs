import { createRouter, requireAdmin } from '../lib/http.mjs';
import { getDb, DEFAULT_SETTINGS } from '../lib/db.mjs';
import { HttpError, newPid, newSecret, newId, clean, normEmail, EMAIL_RE, searchText, adminEmails } from '../lib/util.mjs';
import { rowsToPeople, teamKey } from '../../public/js/mapper.js';
import { rebuildTeams } from '../lib/teams.mjs';
import { allocate } from '../lib/alloc.mjs';
import { enqueue, processQueue, mailLimits, sentLast24h, mailConfigured } from '../lib/mail.mjs';

const admin = requireAdmin;
const audit = (db, s, action, detail = {}) => db.collection('audit').insertOne({ at: new Date(), by: s.email, action, detail }).catch(() => {});
const SETTING_KEYS = ['eventName', 'tagline', 'clubName', 'department', 'venue', 'startsAt', 'contactPhone', 'whatsappLink', 'helpEmail', 'wifi', 'amenities', 'schedule', 'ownCollege'];

async function audience(db, which, selfEmail) {
  if (which === 'me') return [{ email: selfEmail, name: 'Admin' }];
  if (which === 'staff') return (await db.collection('staff').find({}).toArray()).map((s) => ({ email: s.email, name: s.name })).concat(adminEmails().map((email) => ({ email, name: 'Admin' })));
  const filter = which === 'all' ? {} : { role: 'leader' };
  return db.collection('participants').find(filter, { projection: { email: 1, name: 1, _id: 0 } }).toArray();
}

export default createRouter({
  // ---------- overview & diagnostics ----------
  'GET /api/admin/overview': async (c) => {
    admin(c); const db = await getDb();
    const [participants, teams, joined, scans, open, queued] = await Promise.all([
      db.collection('participants').estimatedDocumentCount(), db.collection('teams').estimatedDocumentCount(),
      db.collection('participants').countDocuments({ joined: true }),
      db.collection('scans').aggregate([{ $group: { _id: '$type', n: { $sum: 1 } } }]).toArray(),
      db.collection('help_requests').countDocuments({ status: 'open' }), db.collection('mail_jobs').countDocuments({ status: 'queued' }),
    ]);
    const unplaced = await db.collection('teams').countDocuments({ rid: null });
    return { participants, teams, joined, unplaced, scans: Object.fromEntries(scans.map((r) => [r._id, r.n])), openHelp: open, queuedMail: queued };
  },

  'GET /api/admin/diagnostics': async (c) => {
    admin(c);
    const started = Date.now(); const db = await getDb(); await db.command({ ping: 1 });
    const { cap, reserve } = mailLimits();
    return {
      dbPingMs: Date.now() - started, db: process.env.MONGODB_DB || 'hackpass',
      env: { SESSION_SECRET: (process.env.SESSION_SECRET || '').length >= 32, ADMIN_EMAILS: adminEmails().length > 0, GOOGLE: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI), EMAIL: mailConfigured(), EMAIL_PROVIDER: process.env.EMAIL_PROVIDER || '(not set)', SITE_URL: !!process.env.SITE_URL },
      mail: { cap, reserve, sentLast24h: await sentLast24h(db) },
      counts: Object.fromEntries(await Promise.all(['participants', 'teams', 'rooms', 'scans', 'staff', 'mail_jobs', 'announcements', 'help_requests'].map(async (n) => [n, await db.collection(n).estimatedDocumentCount()]))),
    };
  },

  // ---------- participants & teams ----------
  'GET /api/admin/participants': async (c) => {
    admin(c); const db = await getDb();
    const [people, teams, rooms, scans] = await Promise.all([
      db.collection('participants').find({}, { projection: { secret: 0, passwordHash: 0, googleSub: 0, search: 0, _id: 0 } }).toArray(),
      db.collection('teams').find({}, { projection: { tkey: 1, tid: 1, rid: 1, size: 1, _id: 0 } }).toArray(),
      db.collection('rooms').find({}, { projection: { rid: 1, name: 1, _id: 0 } }).toArray(),
      db.collection('scans').find({}, { projection: { pid: 1, type: 1, _id: 0 } }).toArray(),
    ]);
    const tmap = new Map(teams.map((t) => [t.tkey, t])), rmap = new Map(rooms.map((r) => [r.rid, r.name]));
    const smap = new Map();
    for (const s of scans) { if (!smap.has(s.pid)) smap.set(s.pid, []); smap.get(s.pid).push(s.type); }
    const colCount = {};
    const out = people.map((p) => {
      const t = tmap.get(p.tkey);
      for (const k of Object.keys(p.extra || {})) colCount[k] = (colCount[k] || 0) + 1;
      return { ...p, tid: t?.tid, teamSize: t?.size, room: t?.rid ? rmap.get(t.rid) || '' : '', scanned: (smap.get(p.pid) || []).join(',') };
    });
    return { participants: out, columns: Object.entries(colCount).sort((a, b) => b[1] - a[1]).map(([k]) => k) };
  },

  'GET /api/admin/teams': async (c) => {
    admin(c); const db = await getDb();
    const [teams, rooms, people] = await Promise.all([
      db.collection('teams').find({}, { projection: { _id: 0 } }).sort({ name: 1 }).toArray(),
      db.collection('rooms').find({}, { projection: { rid: 1, name: 1, _id: 0 } }).toArray(),
      db.collection('participants').find({}, { projection: { tkey: 1, role: 1, name: 1, email: 1, joined: 1, _id: 0 } }).toArray(),
    ]);
    const rmap = new Map(rooms.map((r) => [r.rid, r.name])), by = new Map();
    for (const p of people) { if (!by.has(p.tkey)) by.set(p.tkey, []); by.get(p.tkey).push(p); }
    return { teams: teams.map((t) => { const m = by.get(t.tkey) || [], l = m.find((x) => x.role === 'leader'); return { ...t, room: t.rid ? rmap.get(t.rid) || '' : '', joined: m.filter((x) => x.joined).length, leaderName: l?.name, leaderEmail: l?.email, members: m.map((x) => x.name).join(', ') }; }) };
  },

  'POST /api/admin/import': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    if (!Array.isArray(b.rows) || !b.rows.length) throw new HttpError(400, 'No rows to import.');
    if (b.rows.length > 5000) throw new HttpError(400, 'Too many rows (limit 5000).');
    if (!b.mapping?.email || !b.mapping?.name) throw new HttpError(400, 'Map at least the Name and Email columns.');
    const { people, invalid, warnings, teamCount } = rowsToPeople(b.rows, b.mapping);
    const existing = new Set((await db.collection('participants').find({ email: { $in: people.map((p) => p.email) } }, { projection: { email: 1 } }).toArray()).map((x) => x.email));
    const report = { dryRun: !!b.dryRun, rows: b.rows.length, valid: people.length, newPeople: people.filter((p) => !existing.has(p.email)).length, updatedPeople: people.filter((p) => existing.has(p.email)).length, teams: teamCount, invalid: invalid.slice(0, 100), invalidCount: invalid.length, warnings: warnings.slice(0, 50) };
    if (b.dryRun) return report;
    const now = new Date();
    for (let i = 0; i < people.length; i += 500) {
      await db.collection('participants').bulkWrite(people.slice(i, i + 500).map((p) => ({
        updateOne: {
          filter: { email: p.email },
          update: {
            $set: { name: p.name, phone: p.phone, college: p.college, teamName: p.teamName, tkey: p.tkey, role: p.role, extra: p.extra, search: searchText(p), updatedAt: now },
            $setOnInsert: { pid: newPid(), secret: newSecret(), joined: false, createdAt: now },
          },
          upsert: true,
        },
      })), { ordered: false });
    }
    report.teams = await rebuildTeams(db);
    await audit(db, s, 'import', { valid: people.length, new: report.newPeople });
    return report;
  },

  'POST /api/admin/participant/update': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const set = {};
    if (b.set?.name !== undefined) set.name = clean(b.set.name, 120);
    if (b.set?.phone !== undefined) set.phone = clean(b.set.phone, 40);
    if (b.set?.college !== undefined) set.college = clean(b.set.college, 160);
    if (b.set?.email !== undefined) { set.email = normEmail(b.set.email); if (!EMAIL_RE.test(set.email)) throw new HttpError(400, 'Invalid email.'); }
    if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to update.');
    const p = await db.collection('participants').findOne({ pid: String(b.pid) });
    if (!p) throw new HttpError(404, 'Participant not found.');
    const merged = { ...p, ...set };
    set.search = searchText(merged);
    const update = { $set: set };
    if (set.email && set.email !== p.email) update.$unset = { googleSub: '' };
    try { await db.collection('participants').updateOne({ pid: p.pid }, update); } catch (e) { if (e.code === 11000) throw new HttpError(409, 'Another participant already uses that email.'); throw e; }
    await rebuildTeams(db); await audit(db, s, 'participant.update', { pid: p.pid, fields: Object.keys(set) });
    return { ok: true };
  },

  'POST /api/admin/participant/move': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const name = clean(b.teamName, 120); if (!name) throw new HttpError(400, 'Team name required.');
    const p = await db.collection('participants').findOne({ pid: String(b.pid) });
    if (!p) throw new HttpError(404, 'Participant not found.');
    const tkey = teamKey(name), exists = await db.collection('participants').findOne({ tkey });
    await db.collection('participants').updateOne({ pid: p.pid }, { $set: { teamName: exists?.teamName || name, tkey, role: exists ? 'member' : 'leader', search: searchText({ ...p, teamName: exists?.teamName || name }) } });
    await rebuildTeams(db); await audit(db, s, 'participant.move', { pid: p.pid, to: name });
    return { ok: true };
  },

  'POST /api/admin/participant/delete': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const r = await db.collection('participants').deleteOne({ pid: String(b.pid) });
    await db.collection('scans').deleteMany({ pid: String(b.pid) });
    await rebuildTeams(db); await audit(db, s, 'participant.delete', { pid: b.pid });
    return { ok: true, deleted: r.deletedCount };
  },

  // ---------- rooms ----------
  'GET /api/admin/rooms': async (c) => {
    admin(c); const db = await getDb();
    const [rooms, used] = await Promise.all([
      db.collection('rooms').find({}, { projection: { _id: 0 } }).sort({ name: 1 }).toArray(),
      db.collection('teams').aggregate([{ $match: { rid: { $ne: null } } }, { $group: { _id: '$rid', seats: { $sum: '$size' }, teams: { $sum: 1 } } }]).toArray(),
    ]);
    const u = new Map(used.map((x) => [x._id, x]));
    return { rooms: rooms.map((r) => ({ ...r, seatsUsed: u.get(r.rid)?.seats || 0, teams: u.get(r.rid)?.teams || 0 })) };
  },
  'POST /api/admin/rooms/save': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const name = clean(b.name, 60), capacity = Math.floor(Number(b.capacity));
    if (!name || !(capacity > 0 && capacity < 5000)) throw new HttpError(400, 'Room needs a name and a seat capacity.');
    const teamSize = b.teamSize === 'any' || b.teamSize === '' || b.teamSize == null ? 'any' : Number(b.teamSize);
    if (teamSize !== 'any' && !(teamSize >= 1 && teamSize <= 10)) throw new HttpError(400, 'Team size must be a number or "any".');
    const rid = b.rid ? String(b.rid) : 'R' + newId().slice(0, 6).toUpperCase();
    await db.collection('rooms').updateOne({ rid }, { $set: { name, capacity, teamSize, notes: clean(b.notes, 200) } }, { upsert: true });
    await audit(db, s, 'room.save', { rid, name }); return { ok: true, rid };
  },
  'POST /api/admin/rooms/delete': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    await db.collection('teams').updateMany({ rid: String(b.rid) }, { $set: { rid: null } });
    await db.collection('rooms').deleteOne({ rid: String(b.rid) }); await audit(db, s, 'room.delete', { rid: b.rid }); return { ok: true };
  },
  'POST /api/admin/rooms/clear-assignments': async (c) => {
    const s = admin(c); const db = await getDb();
    const r = await db.collection('teams').updateMany({ rid: { $ne: null } }, { $set: { rid: null } }); await audit(db, s, 'rooms.clear', { n: r.modifiedCount }); return { ok: true, cleared: r.modifiedCount };
  },
  'POST /api/admin/allocate': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const [teams, rooms] = await Promise.all([
      db.collection('teams').find({}, { projection: { tid: 1, name: 1, college: 1, size: 1, rid: 1, _id: 0 } }).toArray(),
      db.collection('rooms').find({}, { projection: { _id: 0 } }).toArray(),
    ]);
    if (!rooms.length) throw new HttpError(400, 'Add rooms first.');
    const o = b.opts || {};
    const res = allocate(teams, rooms, { seed: Number.isFinite(Number(o.seed)) && o.seed !== '' ? Number(o.seed) : undefined, reassign: !!o.reassign, ownCollege: clean(o.ownCollege, 80), mode: o.mode === 'together' ? 'together' : 'mix' });
    if (b.apply) {
      const ops = res.assignments.map((a) => ({ updateOne: { filter: { tid: a.tid }, update: { $set: { rid: a.rid } } } }));
      if (o.reassign) ops.push(...res.unassigned.map((u) => ({ updateOne: { filter: { tid: u.tid }, update: { $set: { rid: null } } } })));
      if (ops.length) await db.collection('teams').bulkWrite(ops, { ordered: false });
      await audit(db, s, 'allocate.apply', { assigned: res.assignments.length, unassigned: res.unassigned.length });
    }
    return { applied: !!b.apply, ...res };
  },
  'POST /api/admin/team/room': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const rid = b.rid ? String(b.rid) : null;
    if (rid && !(await db.collection('rooms').findOne({ rid }))) throw new HttpError(404, 'Room not found.');
    await db.collection('teams').updateOne({ tid: String(b.tid) }, { $set: { rid } }); await audit(db, s, 'team.room', { tid: b.tid, rid }); return { ok: true };
  },

  // ---------- scans ----------
  'GET /api/admin/scan-types': async (c) => { admin(c); const db = await getDb(); return { types: await db.collection('scan_types').find({}, { projection: { _id: 0 } }).sort({ order: 1 }).toArray() }; },
  'POST /api/admin/scan-types/save': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const key = clean(b.key, 24).toLowerCase().replace(/[^a-z0-9_-]/g, ''); if (!key) throw new HttpError(400, 'Key needed (letters/numbers).');
    const requires = clean(b.requires, 24).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    await db.collection('scan_types').updateOne({ key }, { $set: { label: clean(b.label, 40) || key, requires: requires === key ? '' : requires, active: b.active !== false, order: Number(b.order) || 50 } }, { upsert: true });
    await audit(db, s, 'scantype.save', { key }); return { ok: true };
  },
  'GET /api/admin/scans': async (c) => {
    admin(c); const db = await getDb(); const type = c.url.searchParams.get('type');
    const rows = await db.collection('scans').find(type ? { type } : {}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(100).toArray();
    const people = await db.collection('participants').find({ pid: { $in: rows.map((r) => r.pid) } }, { projection: { pid: 1, name: 1, teamName: 1, _id: 0 } }).toArray();
    const pm = new Map(people.map((p) => [p.pid, p]));
    return { scans: rows.map((r) => ({ ...r, name: pm.get(r.pid)?.name, teamName: pm.get(r.pid)?.teamName })) };
  },
  'POST /api/admin/scans/undo': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const r = await db.collection('scans').deleteOne({ pid: String(b.pid), type: String(b.type) }); await audit(db, s, 'scan.undo', { pid: b.pid, type: b.type }); return { ok: true, deleted: r.deletedCount };
  },

  // ---------- mail & announcements ----------
  'POST /api/admin/mail/send': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const subject = clean(b.subject, 150), body = String(b.body || '').slice(0, 5000).trim();
    if (!subject || !body) throw new HttpError(400, 'Subject and message are required.');
    const list = await audience(db, ['leaders', 'all', 'staff', 'me'].includes(b.audience) ? b.audience : 'leaders', s.email);
    const queued = await enqueue(db, list, { subject, body, campaign: newId() });
    await audit(db, s, 'mail.queue', { audience: b.audience, queued });
    const { cap, reserve } = mailLimits();
    return { ok: true, queued, perDay: Math.max(1, cap - reserve), days: Math.ceil(queued / Math.max(1, cap - reserve)) };
  },
  'GET /api/admin/mail/status': async (c) => {
    admin(c); const db = await getDb();
    const rows = await db.collection('mail_jobs').aggregate([{ $match: { kind: 'bulk' } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray();
    const failures = await db.collection('mail_jobs').find({ status: 'failed' }, { projection: { to: 1, lastError: 1, kind: 1, _id: 0 } }).sort({ createdAt: -1 }).limit(8).toArray();
    return { counts: Object.fromEntries(rows.map((r) => [r._id, r.n])), sentLast24h: await sentLast24h(db), ...mailLimits(), configured: mailConfigured(), failures };
  },
  'POST /api/admin/mail/process': async (c) => { admin(c); const db = await getDb(); return processQueue(db, { limit: 25 }); },
  'POST /api/admin/mail/retry-failed': async (c) => { admin(c); const db = await getDb(); const r = await db.collection('mail_jobs').updateMany({ kind: 'bulk', status: 'failed' }, { $set: { status: 'queued', tries: 0 } }); return { ok: true, requeued: r.modifiedCount }; },

  'GET /api/admin/announcements': async (c) => { admin(c); const db = await getDb(); return { items: await db.collection('announcements').find({}).sort({ createdAt: -1 }).limit(50).toArray() }; },
  'POST /api/admin/announcements/create': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb();
    const title = clean(b.title, 120), body = String(b.body || '').slice(0, 2000).trim();
    if (!title || !body) throw new HttpError(400, 'Title and message are required.');
    await db.collection('announcements').insertOne({ _id: newId(), title, body, createdAt: new Date(), by: s.email });
    let queued = 0;
    if (b.email) queued = await enqueue(db, await audience(db, b.audience === 'all' ? 'all' : 'leaders', s.email), { subject: title, body, campaign: newId() });
    await audit(db, s, 'announcement.create', { title, queued }); return { ok: true, queued };
  },
  'POST /api/admin/announcements/delete': async (c) => { const s = admin(c); const b = await c.json(); const db = await getDb(); await db.collection('announcements').deleteOne({ _id: String(b.id) }); await audit(db, s, 'announcement.delete', { id: b.id }); return { ok: true }; },

  // ---------- help inbox, staff, settings ----------
  'GET /api/admin/help': async (c) => { admin(c); const db = await getDb(); return { items: await db.collection('help_requests').find({}).sort({ status: -1, createdAt: -1 }).limit(100).toArray() }; },
  'POST /api/admin/help/resolve': async (c) => { const s = admin(c); const b = await c.json(); const db = await getDb(); await db.collection('help_requests').updateOne({ _id: String(b.id) }, { $set: { status: b.reopen ? 'open' : 'resolved' } }); await audit(db, s, 'help.resolve', { id: b.id }); return { ok: true }; },

  'GET /api/admin/staff': async (c) => { admin(c); const db = await getDb(); return { staff: await db.collection('staff').find({}, { projection: { _id: 0 } }).toArray(), envAdmins: adminEmails() }; },
  'POST /api/admin/staff/add': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb(); const email = normEmail(b.email);
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Invalid email.');
    await db.collection('staff').updateOne({ email }, { $set: { name: clean(b.name, 80), role: b.role === 'admin' ? 'admin' : 'volunteer' } }, { upsert: true });
    await audit(db, s, 'staff.add', { email, role: b.role }); return { ok: true };
  },
  'POST /api/admin/staff/remove': async (c) => { const s = admin(c); const b = await c.json(); const db = await getDb(); await db.collection('staff').deleteOne({ email: normEmail(b.email) }); await audit(db, s, 'staff.remove', { email: b.email }); return { ok: true }; },

  'GET /api/admin/settings': async (c) => { admin(c); const db = await getDb(); return { settings: (await db.collection('settings').findOne({ _id: 'main' })) || DEFAULT_SETTINGS }; },
  'POST /api/admin/settings': async (c) => {
    const s = admin(c); const b = await c.json(); const db = await getDb(); const set = {};
    for (const k of SETTING_KEYS) if (typeof b.settings?.[k] === 'string') set[k] = b.settings[k].slice(0, 2000);
    await db.collection('settings').updateOne({ _id: 'main' }, { $set: set }, { upsert: true }); await audit(db, s, 'settings.save'); return { ok: true };
  },

  // ---------- backup & audit ----------
  'GET /api/admin/backup': async (c) => {
    const s = admin(c); const db = await getDb(); const out = { exportedAt: new Date().toISOString() };
    for (const n of ['participants', 'teams', 'rooms', 'scans', 'scan_types', 'staff', 'announcements', 'help_requests', 'settings']) out[n] = await db.collection(n).find({}).toArray();
    await audit(db, s, 'backup');
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="backup-${Date.now()}.json"`, 'cache-control': 'no-store' } });
  },
  'GET /api/admin/audit': async (c) => { admin(c); const db = await getDb(); return { items: await db.collection('audit').find({}).sort({ at: -1 }).limit(100).toArray() }; },
}, { maxBody: 4_000_000 });
export const config = { path: '/api/admin/*' };
