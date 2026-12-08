// Router/auth smoke tests. These need no database: they check blocking, sessions and routing.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.SESSION_SECRET = 'x'.repeat(48);
const { signSession, verifySession } = await import('../netlify/lib/session.mjs');
const health = (await import('../netlify/functions/health.mjs')).default;
const admin = (await import('../netlify/functions/admin.mjs')).default;
const me = (await import('../netlify/functions/me.mjs')).default;
const staff = (await import('../netlify/functions/staff.mjs')).default;
const auth = (await import('../netlify/functions/auth.mjs')).default;
const R = (path, init = {}) => new Request('https://x.test' + path, init);

test('time endpoint works without DB', async () => {
  const r = await health(R('/api/time')); const j = await r.json();
  assert.equal(r.status, 200); assert.ok(Math.abs(j.now - Date.now()) < 2000);
});
test('unknown route is 404 JSON', async () => assert.equal((await admin(R('/api/admin/nope'))).status, 404));
test('POST without the x-hk header is blocked (CSRF guard)', async () => {
  const r = await auth(R('/api/auth/request-otp', { method: 'POST', body: '{}' }));
  assert.equal(r.status, 403);
});
test('protected routes reject anonymous users', async () => {
  assert.equal((await admin(R('/api/admin/participants'))).status, 401);
  assert.equal((await me(R('/api/me'))).status, 401);
  assert.equal((await staff(R('/api/staff/types'))).status, 401);
});
test('role separation: participant cannot reach admin or staff, volunteer cannot reach admin', async () => {
  const cookie = (p) => ({ headers: { cookie: 'hk_session=' + signSession(p) } });
  assert.equal((await admin(R('/api/admin/participants', cookie({ role: 'participant', pid: 'ABC' })))).status, 403);
  assert.equal((await staff(R('/api/staff/types', cookie({ role: 'participant', pid: 'ABC' })))).status, 403);
  assert.equal((await admin(R('/api/admin/overview', cookie({ role: 'volunteer', email: 'v@x.com' })))).status, 403);
});
test('session tokens: tamper and expiry are rejected', () => {
  const t = signSession({ role: 'admin', email: 'a@x.com' });
  assert.equal(verifySession(t).role, 'admin');
  const [body, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ role: 'admin', email: 'evil@x.com', exp: Date.now() + 1e9 })).toString('base64url');
  assert.equal(verifySession(forged + '.' + sig), null);
  assert.equal(verifySession(body + '.AAAA'), null);
  const realNow = Date.now; Date.now = () => realNow() + 400 * 3600_000;
  assert.equal(verifySession(t), null); Date.now = realNow;
});
test('missing database config gives a clean 503, not a crash', async () => {
  delete process.env.MONGODB_URI;
  const cookie = { headers: { cookie: 'hk_session=' + signSession({ role: 'admin', email: 'a@x.com', adm: true }) } };
  const r = await admin(R('/api/admin/overview', cookie)); const j = await r.json();
  assert.equal(r.status, 503); assert.match(j.error, /not configured/i);
});
