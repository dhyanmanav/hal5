import { api, esc, toast, logout, fmtTime } from './api.js';
import { codeAt, makePayload, secondsLeft, counterAt, STEP_SECONDS } from './totp.js';

const app = document.getElementById('app');
const CACHE = 'hk_pass_v1';
let data = null, offset = 0, lastCounter = -1, lastSync = Date.now();
let screenLock = null;

async function keepScreenAwake() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    screenLock = await navigator.wakeLock.request('screen');
    screenLock.addEventListener('release', () => { screenLock = null; });
  } catch { /* Device/browser policy may not allow a screen wake lock. */ }
}

function lines(t) { return String(t || '').split('\n').map((s) => s.trim()).filter(Boolean); }
function row(label, v) { return v ? `<p class="mute"><b>${esc(label)}</b> ${esc(v)}</p>` : ''; }

async function load() {
  const t0 = Date.now();
  try {
    data = await api('/api/me');
    offset = data.now - (t0 + Date.now()) / 2;
    try { localStorage.setItem(CACHE, JSON.stringify(data)); } catch {}
  } catch (e) {
    if (e.status === 401) return;
    let cached = null; try { cached = JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch {}
    if (!cached) { app.innerHTML = `<div class="msg err">${esc(e.message)}</div><p><button class="btn" id="retry">Try again</button></p>`; document.getElementById('retry').onclick = () => location.reload(); return; }
    data = cached; offset = 0; // offline: show the last saved pass (QR still rotates from the saved secret)
    toast('Offline: showing your saved pass');
  }
  render();
}

function render() {
  const { me, team, room, announcements, scans, types, settings: s } = data;
  const done = new Map(scans.map((x) => [x.type, x.at]));
  const sched = lines(s.schedule).map((l) => { const [a, ...b] = l.split('|'); return b.length ? `<tr><td><b>${esc(a.trim())}</b></td><td>${esc(b.join('|').trim())}</td></tr>` : `<tr><td colspan="2">${esc(l)}</td></tr>`; }).join('');
  const phone = s.contactPhone.replace(/[^+\d]/g, '');
  const join = team.inviteCode ? `${location.origin}/?code=${team.inviteCode}` : '';
  app.innerHTML = `
  <section class="pass"><div class="pass-top"><b style="font-size:1.2rem">${esc(s.eventName)}</b><br><small>${esc(s.tagline)}</small><br><small>${esc([s.clubName, s.department].filter(Boolean).join(' · '))}</small></div>
    <div class="pass-body">
      <div class="qrbox" id="qr" role="img" aria-label="Your entry QR code"></div>
      <div class="ring"><i id="ring"></i></div><div class="mute" id="secs">&nbsp;</div>
      <p class="big" style="margin:.6em 0 0">${esc(me.name)}</p>
      <p class="mute" style="margin:0">${esc(team.name)} · ${esc(me.college)}</p>
      <div class="stamp"><span class="pill">${esc(me.role === 'leader' ? 'Team leader' : 'Member')}</span>
        ${types.map((t) => `<span class="pill ${done.has(t.key) ? 'ok' : ''}">${esc(t.label)}${done.has(t.key) ? ' ✓' : ''}</span>`).join('')}</div>
      <p class="mute" style="margin-top:12px">Show this screen at every counter. The code changes every ${STEP_SECONDS} seconds. This page will keep the screen awake where supported; set brightness manually if needed.</p>
    </div></section>
  <section class="card"><h2>Your room</h2>${room ? `<p class="big">${esc(room.name)}</p>${room.notes ? `<p class="mute">${esc(room.notes)}</p>` : ''}` : '<p class="mute">Not assigned yet. Organizers will announce it here.</p>'}</section>
  ${announcements.length ? `<section class="card"><h2>Announcements</h2>${announcements.map((a) => `<p><b>${esc(a.title)}</b><br>${esc(a.body).replace(/\n/g, '<br>')}<br><span class="mute">${fmtTime(a.createdAt)}</span></p>`).join('<hr style="border:0;border-top:1px solid #e8ecf4">')}</section>` : ''}
  <section class="card"><h2>Your team (${team.members.length}${team.size && team.size !== team.members.length ? ' of ' + team.size : ''})</h2>
    ${team.members.map((m) => `<p style="margin:.2em 0">${esc(m.name)} ${m.role === 'leader' ? '<span class="pill">Leader</span>' : ''} <span class="pill ${m.joined ? 'ok' : ''}">${m.joined ? 'Joined' : 'Not joined yet'}</span></p>`).join('')}
    ${team.inviteCode ? `<hr style="border:0;border-top:1px solid #e8ecf4"><p><b>Invite teammates</b><br><span class="mute">They open the link, or enter this code and their registered email.</span></p>
      <p class="big" id="icode" style="letter-spacing:3px">${esc(team.inviteCode)}</p>
      <div class="row"><button class="btn sm" id="copy">Copy link</button><a class="btn sm ghost" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('Join our team pass for ' + s.eventName + ': ' + join)}">Share on WhatsApp</a><button class="btn sm ghost" id="regen">New code</button></div>` : ''}
  </section>
  ${sched ? `<section class="card"><h2>Schedule</h2><table>${sched}</table></section>` : ''}
  <section class="card"><h2>Amenities</h2>${lines(s.amenities).map((l) => `<p style="margin:.2em 0">${esc(l)}</p>`).join('') || '<p class="mute">Ask at the help desk.</p>'}${row('Wi-Fi:', s.wifi)}${row('Venue:', s.venue)}</section>
  <section class="card"><h2>Contact the organizers</h2>
    <div class="row">${phone ? `<a class="btn" href="tel:${esc(phone)}">Call</a>` : ''}${s.whatsappLink ? `<a class="btn ghost" target="_blank" rel="noopener" href="${esc(/^https?:\/\//.test(s.whatsappLink) ? s.whatsappLink : '#')}">WhatsApp</a>` : ''}${s.helpEmail ? `<a class="btn ghost" href="mailto:${esc(s.helpEmail)}">Email</a>` : ''}</div>
    <label for="hm">Or send a message to the help desk</label><textarea id="hm" maxlength="600" placeholder="What do you need help with?"></textarea>
    <p><button class="btn" id="hs">Send</button></p></section>
  <p><button class="btn ghost" id="out">Sign out</button> <button class="btn ghost" id="ref">Refresh</button></p>
  <p class="mute" style="text-align:center">${esc([s.clubName, s.department].filter(Boolean).join(' · '))}</p>`;

  document.getElementById('out').onclick = logout;
  document.getElementById('ref').onclick = () => { lastCounter = -1; load(); };
  document.getElementById('hs').onclick = async () => {
    const ta = document.getElementById('hm');
    try { await api('/api/me/help', { message: ta.value }); ta.value = ''; toast('Sent. An organizer will reach out.'); } catch (e) { toast(e.message, 4000); }
  };
  const copy = document.getElementById('copy');
  if (copy) {
    copy.onclick = async () => { try { await navigator.clipboard.writeText(join); toast('Link copied'); } catch { toast(join, 6000); } };
    document.getElementById('regen').onclick = async () => {
      if (!confirm('Old invite code will stop working. Teammates who already joined stay signed in. Continue?')) return;
      try { const r = await api('/api/me/regenerate-invite', {}); data.team.inviteCode = r.inviteCode; render(); } catch (e) { toast(e.message, 4000); }
    };
  }
  lastCounter = -1; keepScreenAwake(); tick();
}

async function tick() {
  if (!data) return;
  const now = Date.now() + offset, c = counterAt(now);
  const left = secondsLeft(now);
  const ring = document.getElementById('ring'), secs = document.getElementById('secs');
  if (ring) { ring.style.width = ((left / STEP_SECONDS) * 100).toFixed(1) + '%'; secs.textContent = `New code in ${left}s`; }
  if (c !== lastCounter) {
    lastCounter = c;
    const code = await codeAt(data.me.secret, now);
    const qr = window.qrcode(0, 'M'); qr.addData(makePayload(data.me.pid, code)); qr.make();
    const box = document.getElementById('qr'); if (box) box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  }
}
setInterval(tick, 500);
document.addEventListener('visibilitychange', async () => { // resync the clock when the tab comes back, at most every 10 minutes
  if (document.visibilityState !== 'visible') return;
  keepScreenAwake();
  if (Date.now() - lastSync < 600_000) return;
  try { const t0 = Date.now(); const r = await api('/api/time'); offset = r.now - (t0 + Date.now()) / 2; lastSync = Date.now(); } catch {}
});
load();
