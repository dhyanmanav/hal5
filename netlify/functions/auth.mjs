import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { createRouter, json, rateLimit } from '../lib/http.mjs';
import { getDb } from '../lib/db.mjs';
import { HttpError, EMAIL_RE, normEmail, adminEmails } from '../lib/util.mjs';
import { signSession, sessionCookie, clearCookie, getSession } from '../lib/session.mjs';
import { sendOtpMail } from '../lib/mail.mjs';
import { hashPassword, verifyPassword } from '../lib/password.mjs';
import { clearGoogleStateCookie, exchangeGoogleCode, readGoogleOAuthState, startGoogleOAuth } from '../lib/google-oauth.mjs';

const otpHash = (email, code) => createHmac('sha256', process.env.SESSION_SECRET || '').update(`${email}:${code}`).digest('hex');
const REDIRECT = { participant: '/me.html', volunteer: '/scan.html', admin: '/admin/' };
const PARTICIPANT_SESSION_HOURS = 24 * 30;
const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 128;

async function findStaff(db, email) {
  if (adminEmails().includes(email)) return { email, name: 'Admin', role: 'admin' };
  const s = await db.collection('staff').findOne({ email });
  return s ? { email, name: s.name || email, role: s.role === 'admin' ? 'admin' : 'volunteer' } : null;
}
function loginAs(req, payload) {
  const hours = payload.role === 'participant' ? PARTICIPANT_SESSION_HOURS : undefined;
  return json({ ok: true, role: payload.role, redirect: REDIRECT[payload.role] }, 200, { 'set-cookie': sessionCookie(req, signSession(payload, hours), hours) });
}
function loginRedirect(req, payload) {
  const hours = payload.role === 'participant' ? PARTICIPANT_SESSION_HOURS : undefined;
  const headers = new Headers({
    location: new URL(REDIRECT[payload.role], req.url).toString(),
    'cache-control': 'no-store',
  });
  headers.append('set-cookie', sessionCookie(req, signSession(payload, hours), hours));
  headers.append('set-cookie', clearGoogleStateCookie(req));
  return new Response(null, { status: 302, headers });
}
function googleErrorRedirect(req, reason, inviteCode = '') {
  const target = new URL('/', req.url);
  target.searchParams.set('google_error', reason);
  if (/^[A-Z0-9]{8}$/.test(inviteCode)) target.searchParams.set('code', inviteCode);
  const headers = new Headers({ location: target.toString(), 'cache-control': 'no-store' });
  headers.append('set-cookie', clearGoogleStateCookie(req));
  return new Response(null, { status: 302, headers });
}
const personPayload = (p) => ({ role: 'participant', pid: p.pid, name: p.name });
const validPassword = (password) => typeof password === 'string' && password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;
const memberInviteMatches = async (db, p, inviteCode) => {
  if (p.role !== 'member') return true;
  const code = String(inviteCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(code)) return false;
  return !!(await db.collection('teams').findOne({ tkey: p.tkey, inviteCode: code }, { projection: { _id: 1 } }));
};

export default createRouter({
  'GET /api/auth/google/start': (c) => {
    try { return startGoogleOAuth(c.req, c.url.searchParams.get('invite') || ''); }
    catch (e) {
      if (e instanceof HttpError && e.status === 503) return googleErrorRedirect(c.req, 'not_configured');
      throw e;
    }
  },

  'GET /api/auth/google/callback': async (c) => {
    const state = readGoogleOAuthState(c.req);
    if (!state) return googleErrorRedirect(c.req, 'invalid_state');
    const inviteCode = state.invite || '';
    if (c.url.searchParams.has('error')) return googleErrorRedirect(c.req, 'cancelled', inviteCode);
    const code = c.url.searchParams.get('code');
    if (!code || code.length > 2048) return googleErrorRedirect(c.req, 'failed', inviteCode);

    try {
      await rateLimit(`google-callback:${c.ip}`, 30, 900);
      const identity = await exchangeGoogleCode(code, state);
      const db = await getDb();
      const staff = await findStaff(db, identity.email);
      if (staff) return loginRedirect(c.req, { role: staff.role, email: staff.email, name: staff.name });

      const p = await db.collection('participants').findOne({ email: identity.email, role: { $in: ['leader', 'member'] } });
      if (!p) return googleErrorRedirect(c.req, 'unregistered', inviteCode);
      if (p.googleSub && p.googleSub !== identity.sub) return googleErrorRedirect(c.req, 'account_mismatch', inviteCode);
      if (!p.googleSub && !(await memberInviteMatches(db, p, inviteCode))) {
        return googleErrorRedirect(c.req, 'invite_required', inviteCode);
      }
      const linked = await db.collection('participants').updateOne(
        { pid: p.pid, $or: [{ googleSub: { $exists: false } }, { googleSub: identity.sub }] },
        { $set: { googleSub: identity.sub, joined: true, lastLogin: new Date() } },
      );
      if (linked.matchedCount !== 1) return googleErrorRedirect(c.req, 'account_mismatch', inviteCode);
      return loginRedirect(c.req, personPayload(p));
    } catch (e) {
      if (e?.code === 11000) return googleErrorRedirect(c.req, 'account_mismatch', inviteCode);
      console.error(`[${c.ref}] Google sign-in failed:`, e?.message || e);
      return googleErrorRedirect(c.req, 'unavailable', inviteCode);
    }
  },

  'POST /api/auth/request-otp': async (c) => {
    const email = normEmail((await c.json()).email);
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    const db = await getDb();
    await rateLimit(`otp-ip:${c.ip}`, 20, 600);
    await rateLimit(`otp-em:${email}`, 5, 3600);
    const staff = await findStaff(db, email);
    const participant = staff ? null : await db.collection('participants').findOne(
      { email, role: { $in: ['leader', 'member'] }, passwordHash: { $exists: false } },
      { projection: { _id: 1 } },
    );
    if (staff || participant) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await db.collection('otps').updateOne({ _id: email }, { $set: { hash: otpHash(email, code), exp: new Date(Date.now() + 10 * 60_000), tries: 0 } }, { upsert: true });
      try { await sendOtpMail(db, email, code); } catch (e) { console.error('[otp mail failed]', e.message); }
    }
    // Same answer whether or not the email exists, so nobody can probe who registered.
    return { ok: true, message: 'If this email belongs to a participant setting up an account or a staff member, a 6-digit code is on its way. Check spam too.' };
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
    const staff = await findStaff(db, email);
    if (staff) {
      const consumed = await db.collection('otps').deleteOne({ _id: email, hash: doc.hash, exp: { $gt: new Date() } });
      if (consumed.deletedCount !== 1) throw new HttpError(400, 'Code has already been used. Request a new code.');
      return loginAs(c.req, { role: staff.role, email: staff.email, name: staff.name });
    }
    const p = await db.collection('participants').findOne({ email, role: { $in: ['leader', 'member'] } });
    if (!p) throw new HttpError(400, 'Code is invalid or expired.');
    if (p.passwordHash) throw new HttpError(400, 'This account already has a password. Sign in with your email and password.');
    const password = b.password;
    if (!validPassword(password)) throw new HttpError(400, `Choose a password with ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`);
    if (!(await memberInviteMatches(db, p, b.inviteCode))) throw new HttpError(400, 'Ask your team leader for the current invite code before setting up your account.');
    const consumed = await db.collection('otps').deleteOne({ _id: email, hash: doc.hash, exp: { $gt: new Date() } });
    if (consumed.deletedCount !== 1) throw new HttpError(400, 'Code has already been used. Request a new code.');
    const passwordHash = await hashPassword(password);
    const result = await db.collection('participants').updateOne(
      { pid: p.pid, passwordHash: { $exists: false } },
      { $set: { passwordHash, joined: true, lastLogin: new Date() } },
    );
    if (result.modifiedCount !== 1) throw new HttpError(400, 'This account was already set up. Sign in with your email and password.');
    return loginAs(c.req, personPayload(p));
  },

  'POST /api/auth/password-login': async (c) => {
    const b = await c.json();
    const email = normEmail(b.email), password = b.password;
    if (!EMAIL_RE.test(email) || typeof password !== 'string' || password.length > PASSWORD_MAX_LENGTH) {
      throw new HttpError(400, 'Enter the email and password you used to set up your account.');
    }
    const db = await getDb();
    await rateLimit(`pass-ip:${c.ip}`, 30, 900);
    await rateLimit(`pass-em:${email}`, 10, 900);
    const p = await db.collection('participants').findOne({ email, role: { $in: ['leader', 'member'] } });
    if (!p?.passwordHash || !(await verifyPassword(password, p.passwordHash))) {
      throw new HttpError(401, 'Email or password is incorrect.');
    }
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
