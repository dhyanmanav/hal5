import { HttpError } from './util.mjs';
import { getSession } from './session.mjs';
import { getDb } from './db.mjs';
import { randomUUID } from 'node:crypto';

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export const clientIp = (req) =>
  req.headers.get('x-nf-client-connection-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';

async function readJson(req, maxBytes) {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request is too large.');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON.'); }
}

const isDbDown = (e) => ['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoNotConnectedError', 'MongoTopologyClosedError'].includes(e?.name);

// routes: { 'GET /api/x': async (ctx) => Response | object }
export function createRouter(routes, { maxBody = 200_000 } = {}) {
  return async (req) => {
    const ref = randomUUID().slice(0, 8);
    try {
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const handler = routes[`${req.method} ${path}`];
      if (!handler) return json({ error: 'Not found' }, 404);
      if (req.method !== 'GET' && req.headers.get('x-hk') !== '1') throw new HttpError(403, 'Blocked request.');
      const ctx = {
        req, url, ref, ip: clientIp(req),
        json: () => readJson(req, maxBody),
        session: () => getSession(req),
      };
      const out = await handler(ctx);
      return out instanceof Response ? out : json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
      if (isDbDown(e)) { console.error(`[${ref}] db unavailable:`, e.name, e.message); return json({ error: 'Database is busy or unreachable. Please retry in a few seconds.', ref }, 503); }
      console.error(`[${ref}] unhandled:`, e?.stack || e);
      return json({ error: 'Something went wrong on our side. Please retry.', ref }, 500);
    }
  };
}

export function requireRole(ctx, roles) {
  const s = ctx.session();
  if (!s) throw new HttpError(401, 'Please sign in.');
  if (!roles.includes(s.role)) throw new HttpError(403, 'You do not have access to this.');
  return s;
}

// Organizer console: admin role AND the extra passcode has been entered this session.
export function requireAdmin(ctx) {
  const s = requireRole(ctx, ['admin']);
  if (!s.adm) throw new HttpError(403, 'Enter the organizer passcode to continue.', { needPasscode: true });
  return s;
}

// Atomic fixed-window limiter backed by MongoDB (TTL-cleaned).
export async function rateLimit(key, max, windowSec) {
  const db = await getDb();
  const bucket = Math.floor(Date.now() / (windowSec * 1000));
  const doc = await db.collection('rate').findOneAndUpdate(
    { _id: `${key}:${bucket}` },
    { $inc: { n: 1 }, $setOnInsert: { exp: new Date((bucket + 1) * windowSec * 1000 + 60_000) } },
    { upsert: true, returnDocument: 'after' },
  );
  if (doc.n > max) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
}
