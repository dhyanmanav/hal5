import { createRouter, requireRole, rateLimit, json } from '../lib/http.mjs';
import { HttpError } from '../lib/util.mjs';
import { signSession, sessionCookie } from '../lib/session.mjs';
import { checkPasscode, adminHours } from '../lib/gate.mjs';

// Separate API for the organizer passcode. Admin APIs refuse to work until this has been passed.
export default createRouter({
  'GET /api/gate/status': (c) => ({ unlocked: !!requireRole(c, ['admin']).adm }),

  'POST /api/gate/unlock': async (c) => {
    const s = requireRole(c, ['admin']);
    const { passcode } = await c.json();
    await rateLimit(`gate-em:${s.email}`, 6, 900);
    await rateLimit(`gate-ip:${c.ip}`, 25, 900);
    if (!checkPasscode(passcode)) throw new HttpError(401, 'Wrong passcode.');
    const token = signSession({ ...s, adm: true }, adminHours());
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(c.req, token, adminHours()) });
  },

  'POST /api/gate/lock': (c) => {
    const s = requireRole(c, ['admin']);
    const { adm, ...rest } = s;
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(c.req, signSession(rest)) });
  },
});
export const config = { path: '/api/gate/*' };
