import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { createRouter, json, rateLimit } from '../lib/http.mjs';
import { getDb } from '../lib/db.mjs';
import { HttpError, EMAIL_RE, normEmail, adminEmails } from '../lib/util.mjs';
import { signSession, sessionCookie, clearCookie, getSession } from '../lib/session.mjs';
import { sendOtpMail } from '../lib/mail.mjs';

const otpHash = (email, code) => createHmac('sha256', process.env.SESSION_SECRET || '').update(`${email}:${code}`).digest('hex');
const REDIRECT = { participant: '/me.html', volunteer: '/scan.html', admin: '/admin/' };

async function findStaff(db, email) {
  if (adminEmails().includes(email)) return { email, name: 'Admin', role: 'admin' };
  const s = await db.collection('staff').findOne({ email });
  return s ? { email, name: s.name || email, role: s.role === 'admin' ? 'admin' : 'volunteer' } : null;
}
function loginAs(req, payload) {
  return json({ ok: true, role: payload.role, redirect: REDIRECT[payload.role] }, 200, { 'set-cookie': sessionCookie(req, signSession(payload)) });
}
const personPayload = (p) => ({ role: 'participant', pid: p.pid, name: p.name });

export default createRouter({
  'POST /api/auth/request-otp': async (c) => {
    const email = normEmail((await c.json()).email);
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    const db = await getDb();
    await rateLimit(`otp-ip:${c.ip}`, 20, 600);
    await rateLimit(`otp-em:${email}`, 5, 3600);
    const staff = await findStaff(db, email);
    const leader = staff ? null : await db.collection('participants').findOne({ email, role: 'leader' }, { projection: { _id: 1 } });
    if (staff || leader) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await db.collection('otps').updateOne({ _id: email }, { $set: { hash: otpHash(email, code), exp: new Date(Date.now() + 10 * 60_000), tries: 0 } }, { upsert: true });
      try { await sendOtpMail(db, email, code); } catch (e) { console.error('[otp mail failed]', e.message); }
    }
    // Same answer whether or not the email exists, so nobody can probe who registered.
    return { ok: true, message: 'If this email belongs to a team leader or staff member, a 6-digit code is on its way. Check spam too.' };
  },

  'POST /api/auth/verify-otp': async (c) => {
    const b = await c.json();
    const email = normEmail(b.email), code = String(b.code || '').trim();
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code.');
    const db = await getDb();
    await rateLimit(`ver-ip:${c.ip}`, 40, 600);
    await rateLimit(`ver-em:${email}`, 12, 3600);
    const doc = await db.collection('otps').findOneAndUpdate({ _id: email, exp: { $gt: new Date() }, tries: { $lt: 5 } }, { $inc: { tries: 1 } }, { returnDocument: 'after' });
    if (!doc) throw new HttpError(400, 'Code expired or too many wrong tries. Request a new code.');
    const a = Buffer.from(doc.hash), z = Buffer.from(otpHash(email, code));
    if (a.length !== z.length || !timingSafeEqual(a, z)) throw new HttpError(400, 'Wrong code.');
    await db.collection('otps').deleteOne({ _id: email });
    const staff = await findStaff(db, email);
    if (staff) return loginAs(c.req, { role: staff.role, email: staff.email, name: staff.name });
    const p = await db.collection('participants').findOne({ email, role: 'leader' });
    if (!p) throw new HttpError(400, 'Wrong code.');
    await db.collection('participants').updateOne({ pid: p.pid }, { $set: { joined: true, lastLogin: new Date() } });
    return loginAs(c.req, personPayload(p));
  },

  // Teammates: invite code from the team leader + the email they registered with.
  'POST /api/auth/join': async (c) => {
    const b = await c.json();
    const code = String(b.code || '').trim().toUpperCase(), email = normEmail(b.email);
    const fail = new HttpError(400, 'That invite code and email do not match. Check both with your team leader.');
    if (!/^[A-Z0-9]{8}$/.test(code) || !EMAIL_RE.test(email)) throw fail;
    const db = await getDb();
    await rateLimit(`join-ip:${c.ip}`, 30, 600);
    await rateLimit(`join-em:${email}`, 10, 3600);
    const team = await db.collection('teams').findOne({ inviteCode: code });
    const p = team && await db.collection('participants').findOne({ email, tkey: team.tkey });
    if (!p) throw fail;
    await db.collection('participants').updateOne({ pid: p.pid }, { $set: { joined: true, lastLogin: new Date() } });
    return loginAs(c.req, personPayload(p));
  },

  'GET /api/auth/session': (c) => {
    const s = getSession(c.req);
    if (!s) throw new HttpError(401, 'Not signed in.');
    return { role: s.role, name: s.name, redirect: REDIRECT[s.role] };
  },
  'POST /api/auth/logout': (c) => json({ ok: true }, 200, { 'set-cookie': clearCookie(c.req) }),
});
export const config = { path: '/api/auth/*' };
