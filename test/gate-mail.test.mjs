import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
process.env.SESSION_SECRET = 'y'.repeat(48);
const { checkPasscode } = await import('../netlify/lib/gate.mjs');
const { signSession } = await import('../netlify/lib/session.mjs');
const gate = (await import('../netlify/functions/admin-gate.mjs')).default;
const admin = (await import('../netlify/functions/admin.mjs')).default;
const mail = await import('../netlify/lib/mail.mjs');
const R = (path, init = {}) => new Request('https://x.test' + path, init);
const ck = (p) => ({ headers: { cookie: 'hk_session=' + signSession(p) } });

test('passcode: built-in one works, wrong ones do not, env override replaces it', () => {
  delete process.env.ADMIN_PASSCODE;
  assert.ok(checkPasscode('itv2027'));
  for (const bad of ['itv2026', 'ITV2027', '', undefined, 'itv2027 ', 'x'.repeat(500)]) assert.ok(!checkPasscode(bad));
  process.env.ADMIN_PASSCODE = 'new-secret-123';
  assert.ok(checkPasscode('new-secret-123')); assert.ok(!checkPasscode('itv2027'));
  delete process.env.ADMIN_PASSCODE;
});

test('gate: admin APIs refuse a signed-in admin until the passcode flag is present', async () => {
  const noPass = await admin(R('/api/admin/overview', ck({ role: 'admin', email: 'a@x.com' })));
  assert.equal(noPass.status, 403); assert.equal((await noPass.json()).needPasscode, true);
  const withPass = await admin(R('/api/admin/overview', ck({ role: 'admin', email: 'a@x.com', adm: true })));
  assert.notEqual(withPass.status, 403, 'passes the guard (then fails only because no DB in this test)');
});
test('gate: status reflects the flag; non-admins and anonymous users are refused', async () => {
  assert.deepEqual(await (await gate(R('/api/gate/status', ck({ role: 'admin', email: 'a@x.com' })))).json(), { unlocked: false });
  assert.deepEqual(await (await gate(R('/api/gate/status', ck({ role: 'admin', email: 'a@x.com', adm: true })))).json(), { unlocked: true });
  assert.equal((await gate(R('/api/gate/status', ck({ role: 'volunteer', email: 'v@x.com' })))).status, 403);
  assert.equal((await gate(R('/api/gate/status', ck({ role: 'participant', pid: 'ABC' })))).status, 403);
  assert.equal((await gate(R('/api/gate/status'))).status, 401);
  assert.equal((await gate(R('/api/gate/unlock', { method: 'POST', body: '{}' }))).status, 403, 'CSRF header required');
});

function fakeSmtp({ pass }) {
  const got = { auth: null, from: null, rcpt: [], data: '' };
  const server = net.createServer((sock) => {
    let buf = '', inData = false;
    sock.write('220 localhost ESMTP\r\n');
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      for (;;) {
        if (inData) { const e = buf.indexOf('\r\n.\r\n'); if (e < 0) return; got.data = buf.slice(0, e); buf = buf.slice(e + 5); inData = false; sock.write('250 OK queued\r\n'); continue; }
        const nl = buf.indexOf('\r\n'); if (nl < 0) return;
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2); const u = line.toUpperCase();
        if (u.startsWith('EHLO') || u.startsWith('HELO')) sock.write('250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (u.startsWith('AUTH PLAIN')) { got.auth = Buffer.from(line.split(' ')[2] || '', 'base64').toString(); sock.write(got.auth.endsWith(pass) ? '235 2.7.0 Accepted\r\n' : '535 5.7.8 Username and Password not accepted\r\n'); }
        else if (u.startsWith('MAIL FROM')) { got.from = line; sock.write('250 OK\r\n'); }
        else if (u.startsWith('RCPT TO')) { got.rcpt.push(line); sock.write('250 OK\r\n'); }
        else if (u === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (u === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 OK\r\n');
      }
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, got, port: server.address().port })));
}

test('smtp provider: logs in, sends a branded email to the right person through a real SMTP conversation', async () => {
  const { server, got, port } = await fakeSmtp({ pass: 'app-pass-1234' });
  Object.assign(process.env, { EMAIL_PROVIDER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_USER: 'club@example.com', SMTP_PASS: 'app-pass-1234' });
  delete process.env.EMAIL_FROM;
  mail._resetTransport();
  assert.ok(mail.mailConfigured());
  try {
    await mail.sendEmail({ to: 'leader@college.edu', name: 'Asha', subject: 'Round 1 update', html: mail.wrapHtml('Round 1 update', mail.textToHtml('Report at 9 AM')), text: 'Report at 9 AM' });
  } finally { server.close(); }
  assert.match(got.auth, /club@example\.com/); assert.match(got.from, /club@example\.com/);
  assert.match(got.rcpt.join(' '), /leader@college\.edu/);
  assert.match(got.data, /Subject: Round 1 update/); assert.match(got.data, /Hack a League 5\.0/); assert.match(got.data, /IT Virtuoso/);
});
test('smtp provider: wrong app password is reported as an auth failure (status 401) so the queue stops', async () => {
  const { server, port } = await fakeSmtp({ pass: 'right' });
  Object.assign(process.env, { EMAIL_PROVIDER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_USER: 'club@example.com', SMTP_PASS: 'wrong' });
  mail._resetTransport();
  try { await assert.rejects(mail.sendEmail({ to: 'a@b.co', subject: 's', html: 'h', text: 't' }), (e) => e.status === 401); } finally { server.close(); }
});
test('mailConfigured: smtp needs user+password; unknown provider is not configured', () => {
  Object.assign(process.env, { EMAIL_PROVIDER: 'smtp', SMTP_USER: '', SMTP_PASS: '' });
  assert.ok(!mail.mailConfigured());
  process.env.EMAIL_PROVIDER = 'nonsense'; assert.ok(!mail.mailConfigured());
});

test('login-code mail: stops before sending when the reserved daily quota is exhausted', async () => {
  const oldCap = process.env.MAIL_DAILY_CAP, oldReserve = process.env.MAIL_OTP_RESERVE;
  Object.assign(process.env, { MAIL_DAILY_CAP: '100', MAIL_OTP_RESERVE: '0' });
  const inserted = [];
  const db = { collection: () => ({
    countDocuments: async () => 0,
    insertOne: async (job) => inserted.push(job),
  }) };
  try {
    await assert.rejects(mail.sendOtpMail(db, 'leader@college.edu', '123456'), /daily login-code email limit/i);
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].status, 'failed');
  } finally {
    if (oldCap === undefined) delete process.env.MAIL_DAILY_CAP; else process.env.MAIL_DAILY_CAP = oldCap;
    if (oldReserve === undefined) delete process.env.MAIL_OTP_RESERVE; else process.env.MAIL_OTP_RESERVE = oldReserve;
  }
});
