// Router/auth smoke tests. These need no database: they check blocking, sessions and routing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
process.env.SESSION_SECRET = 'x'.repeat(48);
const { signSession, verifySession } = await import('../netlify/lib/session.mjs');
const health = (await import('../netlify/functions/health.mjs')).default;
const admin = (await import('../netlify/functions/admin.mjs')).default;
const me = (await import('../netlify/functions/me.mjs')).default;
const staff = (await import('../netlify/functions/staff.mjs')).default;
const auth = (await import('../netlify/functions/auth.mjs')).default;
const { startGoogleOAuth, readGoogleOAuthState, exchangeGoogleCode } = await import('../netlify/lib/google-oauth.mjs');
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
test('Google OAuth binds the callback to signed state, nonce, PKCE, and the member invite', () => {
  const previous = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'].map((k) => process.env[k]);
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    GOOGLE_REDIRECT_URI: 'https://x.test/api/auth/google/callback',
  });
  try {
    const r = startGoogleOAuth(R('/api/auth/google/start'), 'a1b2c3d4');
    assert.equal(r.status, 302);
    const authorize = new URL(r.headers.get('location'));
    assert.equal(authorize.searchParams.get('client_id'), 'test-client-id');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('nonce')?.length, 43);
    const cookie = r.headers.get('set-cookie').split(';', 1)[0];
    const callback = R('/api/auth/google/callback?state=' + encodeURIComponent(authorize.searchParams.get('state')), { headers: { cookie } });
    const state = readGoogleOAuthState(callback);
    assert.equal(state.invite, 'A1B2C3D4');
    assert.equal(readGoogleOAuthState(R('/api/auth/google/callback?state=wrong', { headers: { cookie } })), null);
    assert.equal(state.verifier.length, 43);
  } finally {
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'].forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i];
    });
  }
});
test('Google OAuth accepts only a verified identity with the configured audience and matching nonce', async () => {
  const previous = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'].map((k) => process.env[k]);
  const oldFetch = globalThis.fetch;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  publicJwk.kid = 'test-key';
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    GOOGLE_REDIRECT_URI: 'https://x.test/api/auth/google/callback',
  });
  let claims = {};
  const makeToken = () => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
    return `${header}.${payload}.${signature}`;
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes('/certs')) {
      return { ok: true, headers: new Headers({ 'cache-control': 'max-age=300' }), json: async () => ({ keys: [publicJwk] }) };
    }
    return { ok: true, json: async () => ({ id_token: makeToken() }) };
  };
  try {
    const state = { verifier: 'test-verifier', nonce: 'valid-nonce' };
    claims = {
      aud: 'test-client-id', iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 60,
      iat: Math.floor(Date.now() / 1000),
      nonce: 'valid-nonce', sub: 'google-subject', email: 'Leader@College.edu', email_verified: 'true', name: 'Leader',
    };
    assert.deepEqual(await exchangeGoogleCode('test-code', state), {
      email: 'leader@college.edu', sub: 'google-subject', name: 'Leader',
    });
    claims.nonce = 'wrong-nonce';
    await assert.rejects(exchangeGoogleCode('test-code', state), /identity does not match/i);
    claims.nonce = 'valid-nonce'; claims.email_verified = 'false';
    await assert.rejects(exchangeGoogleCode('test-code', state), /identity does not match/i);
  } finally {
    globalThis.fetch = oldFetch;
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'].forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i];
    });
  }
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
