import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './util.mjs';

const COOKIE = 'hk_session';
const secret = () => {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(503, 'Server is not configured (SESSION_SECRET missing or too short).');
  return s;
};
const mac = (data) => createHmac('sha256', secret()).update(data).digest('base64url');
const hours = () => Math.max(1, Number(process.env.SESSION_HOURS) || 168);

export function signSession(payload, hoursOverride) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + (hoursOverride || hours()) * 3600_000 })).toString('base64url');
  return `${body}.${mac(body)}`;
}
export function verifySession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const a = Buffer.from(sig || ''), b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
export function readCookie(req, name = COOKIE) {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
const isSecure = (req) => new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
export const sessionCookie = (req, token, hoursOverride) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${(hoursOverride || hours()) * 3600}${isSecure(req) ? '; Secure' : ''}`;
export const clearCookie = (req) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure(req) ? '; Secure' : ''}`;
export const getSession = (req) => verifySession(readCookie(req));
