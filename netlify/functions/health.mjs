import { createRouter, json } from '../lib/http.mjs';
// No database here on purpose: /api/time is called by every participant phone to sync its clock.
export default createRouter({
  'GET /api/time': () => json({ now: Date.now() }),
  'GET /api/health': () => json({ ok: true, now: Date.now() }),
});
export const config = { path: ['/api/time', '/api/health'] };
