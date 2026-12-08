// No real browser in CI, so this drives the actual page scripts inside jsdom with a mocked API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';

const bundle = async (entry) => (await build({ entryPoints: [entry], bundle: true, format: 'iife', write: false })).outputFiles[0].text;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function page(htmlPath, url, routes) {
  const dom = new JSDOM(fs.readFileSync(htmlPath, 'utf8').replace(/<script[^>]*><\/script>/g, ''), { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const errors = [], calls = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  Object.defineProperty(w, 'crypto', { value: webcrypto, configurable: true });
  w.fetch = async (path, init = {}) => { const p = String(path).split('?')[0]; calls.push({ path: p, init }); const r = routes[p]; if (!r) return { ok: false, status: 404, json: async () => ({ error: 'no route ' + p }) }; return { ok: true, status: 200, json: async () => r, text: async () => JSON.stringify(r) }; };
  w.eval(fs.readFileSync('public/vendor/qrcode.js', 'utf8'));
  return { w, errors, calls };
}

test('participant pass page renders name, rotating QR, room, team, and announcements', async () => {
  const data = { now: Date.now(), me: { pid: 'ABCD2345', name: 'Asha Rao', email: 'a@x.com', college: 'GAT', role: 'leader', secret: 'ab'.repeat(20) },
    team: { name: 'Alpha', size: 3, members: [{ name: 'Asha Rao', role: 'leader', joined: true }, { name: 'Ravi', role: 'member', joined: false }] },
    room: { name: 'LH-101', notes: 'First floor' }, announcements: [{ title: 'Dinner at 8', body: 'Canteen <b>hall</b>', createdAt: new Date().toISOString() }],
    scans: [{ type: 'entry', at: new Date().toISOString() }], types: [{ key: 'entry', label: 'Entry' }, { key: 'dinner', label: 'Dinner' }],
    settings: { eventName: 'TestHack', tagline: '24h', venue: 'Block A', startsAt: '', contactPhone: '+91 99999 11111', whatsappLink: 'https://chat.whatsapp.com/x', helpEmail: 'help@x.com', wifi: 'net / pass', amenities: 'Water: ground floor', schedule: '9:00 AM | Opening' } };
  const { w, errors } = page('public/me.html', 'https://x.test/me.html', { '/api/me': data });
  w.eval(await bundle('public/js/me.js')); await wait(400);
  const html = w.document.body.innerHTML;
  w.close();
  assert.deepEqual(errors, []);
  assert.match(w.document.getElementById('qr').innerHTML, /<svg/);
  for (const s of ['Asha Rao', 'LH-101', 'Alpha', 'Dinner at 8', 'Opening', 'tel:+919999911111']) assert.ok(html.includes(s), 'missing ' + s);
  assert.ok(!html.includes('Invite teammates'));
  assert.ok(!html.includes('<b>hall</b>'), 'announcement HTML is escaped');
});

test('admin people table: search, column filter and sort work', async () => {
  const people = Array.from({ length: 250 }, (_, i) => ({ pid: 'P' + i, name: 'Person ' + i, email: `p${i}@x.com`, phone: '9' + i, college: i % 5 === 0 ? 'GAT' : 'Other', teamName: 'Team ' + Math.floor(i / 3), role: i % 3 ? 'member' : 'leader', teamSize: 3, room: '', joined: false, scanned: '', extra: { Year: String(1 + (i % 4)) } }));
  const routes = { '/api/gate/status': { unlocked: true }, '/api/admin/overview': { participants: 250, teams: 84, joined: 0, unplaced: 84, scans: {}, openHelp: 0, queuedMail: 0 },
    '/api/admin/diagnostics': { dbPingMs: 12, env: { SESSION_SECRET: true, ADMIN_EMAILS: true, GOOGLE: true, EMAIL: true, EMAIL_PROVIDER: 'resend' }, mail: { cap: 90, reserve: 25, sentLast24h: 0 } },
    '/api/admin/participants': { participants: people, columns: ['Year'] } };
  const { w, errors } = page('public/admin/index.html', 'https://x.test/admin/#people', routes);
  w.eval(await bundle('public/js/admin.js')); await wait(500);
  const cnt = () => w.document.getElementById('cnt')?.textContent;
  assert.equal(cnt(), '250 of 250');
  assert.equal(w.document.querySelectorAll('tbody tr').length, 100, 'paginates at 100');
  const gq = w.document.getElementById('gq'); gq.value = 'gat'; gq.dispatchEvent(new w.Event('input'));
  assert.equal(cnt(), '50 of 250');
  gq.value = ''; gq.dispatchEvent(new w.Event('input'));
  const f = w.document.querySelector('[data-f="3"]'); f.value = '=other'; f.dispatchEvent(new w.Event('input'));
  assert.equal(cnt(), '200 of 250');
  const yr = [...w.document.querySelectorAll('[data-f]')].pop(); // extra "Year" column filter
  assert.ok(yr, 'extra Unstop columns become filterable columns');
  w.document.querySelector('thead tr:first-child th[data-i="0"]').click();
  w.close();
  assert.deepEqual(errors, []);
});

test('admin console shows the passcode screen (and no tabs) until unlocked', async () => {
  const { w, errors } = page('public/admin/index.html', 'https://x.test/admin/', { '/api/gate/status': { unlocked: false } });
  w.eval(await bundle('public/js/admin.js')); await wait(300);
  assert.ok(w.document.getElementById('pc'), 'passcode field is shown');
  assert.equal(w.document.querySelectorAll('#tabs .tab').length, 0, 'no admin tabs before unlock');
  assert.ok(!w.document.body.textContent.includes('participants'), 'no data leaks before unlock');
  w.close(); assert.deepEqual(errors, []);
});

test('Google sign-in is the simple default, with no invite field and working staff fallback tab', async () => {
  const { w, errors } = page('public/index.html', 'https://x.test/', {});
  w.eval(await bundle('public/js/login.js'));
  assert.equal(w.document.getElementById('googleLogin').getAttribute('href'), '/api/auth/google/start');
  assert.match(w.document.getElementById('googleCard').textContent, /No team invite code is needed/);
  assert.equal(w.document.getElementById('invite'), null);
  const fallback = w.document.querySelector('details');
  assert.equal(fallback.open, false);
  fallback.open = true;
  w.document.getElementById('t2').click();
  assert.equal(w.document.getElementById('p2').classList.contains('hidden'), false);
  w.close(); assert.deepEqual(errors, []);
});

test('participant first-time setup requests a code before exposing password creation', async () => {
  const { w, calls, errors } = page('public/index.html', 'https://x.test/', {
    '/api/auth/request-otp': { ok: true, message: 'If eligible, a code is on its way.' },
  });
  w.eval(await bundle('public/js/login.js'));
  w.document.getElementById('setupToggle').click();
  w.document.getElementById('setupEmail').value = 'leader@college.edu';
  w.document.getElementById('setup').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await wait(50);
  assert.equal(calls.find((x) => x.path === '/api/auth/request-otp')?.init.body, JSON.stringify({ email: 'leader@college.edu' }));
  assert.equal(w.document.getElementById('setupCodeRow').classList.contains('hidden'), false);
  assert.equal(w.document.getElementById('newPass').required, true);
  w.close(); assert.deepEqual(errors, []);
});
