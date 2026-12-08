import { api, $, esc, logout, fmtTime } from './api.js';

const typeSel = $('#type'), resBox = $('#result'), video = $('#v'), canvas = $('#c'), ctx = canvas.getContext('2d', { willReadFrequently: true });
let types = [], busy = false, last = { payload: '', at: 0 };
$('#out').onclick = logout;
api('/api/auth/session').then((s) => { if (s.role === 'admin') $('#adminLink').hidden = false; });

function beep(ok) {
  try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain(); o.frequency.value = ok ? 880 : 220; g.gain.value = 0.08; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.12 : 0.35)); } catch {}
  try { navigator.vibrate?.(ok ? 60 : [120, 60, 120]); } catch {}
}
function showResult(r) {
  const p = r.person;
  resBox.className = 'result ' + r.status;
  resBox.innerHTML = `<b>${esc(r.status === 'recorded' ? 'OK' : r.status === 'duplicate' ? 'ALREADY USED' : r.status === 'blocked' ? 'NOT ALLOWED' : 'INVALID')}</b>
    <div>${esc(r.message)}</div>${p ? `<p style="margin:.6em 0 0;font-size:1.25rem"><b style="display:inline">${esc(p.name)}</b><br>${esc(p.teamName || '')} · ${esc(p.college || '')}${p.room ? '<br>Room: ' + esc(p.room) : ''}</p>` : ''}
    ${r.previous ? `<div class="mute" style="color:#fff">First scanned ${fmtTime(r.previous.at)}</div>` : ''}`;
  beep(r.status === 'recorded');
}
async function send(body) {
  if (busy) return; busy = true;
  try { showResult(await api('/api/staff/scan', { type: typeSel.value, ...body })); stats(); }
  catch (e) { showResult({ status: 'invalid', message: e.offline ? 'No connection. Reconnect and scan again, or use search below.' : e.message }); }
  finally { setTimeout(() => { busy = false; }, 700); }
}
async function stats() {
  try { const s = await api('/api/staff/stats'); $('#stat').textContent = `${s.counts[typeSel.value] || 0} of ${s.total} done for this`; } catch {}
}
(async () => {
  try {
    types = (await api('/api/staff/types')).types;
    typeSel.innerHTML = types.map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`).join('');
    const saved = localStorage.getItem('hk_scan_type'); if (saved && types.some((t) => t.key === saved)) typeSel.value = saved;
    typeSel.onchange = () => { localStorage.setItem('hk_scan_type', typeSel.value); stats(); resBox.className = 'hidden'; };
    stats(); setInterval(stats, 60_000);
  } catch (e) { $('#cam').className = 'msg err'; $('#cam').textContent = e.message; }
})();

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
    video.srcObject = stream; await video.play(); $('#cam').classList.add('hidden'); loop();
  } catch { $('#cam').className = 'msg err'; $('#cam').textContent = 'Camera is blocked or unavailable. Allow camera access in the browser, or use search below.'; }
}
function loop() {
  if (video.readyState === video.HAVE_ENOUGH_DATA && !busy) {
    const w = Math.min(640, video.videoWidth), h = Math.round(w * video.videoHeight / video.videoWidth);
    canvas.width = w; canvas.height = h; ctx.drawImage(video, 0, 0, w, h);
    const code = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
    if (code && code.data.startsWith('HK1.') && !(code.data === last.payload && Date.now() - last.at < 4000)) { last = { payload: code.data, at: Date.now() }; send({ payload: code.data }); }
  }
  setTimeout(() => requestAnimationFrame(loop), 110);
}
startCamera();

$('#sb').onclick = search; $('#q').onkeydown = (e) => { if (e.key === 'Enter') search(); };
async function search() {
  const q = $('#q').value.trim(); if (q.length < 2) return;
  try {
    const { results } = await api('/api/staff/search?q=' + encodeURIComponent(q));
    $('#found').innerHTML = results.length ? results.map((p) => `<div class="row" style="padding:8px 0;border-bottom:1px solid #e8ecf4"><div class="grow"><b>${esc(p.name)}</b> ${p.role === 'leader' ? '<span class="pill">Leader</span>' : ''}<br><span class="mute">${esc(p.teamName)} · ${esc(p.college)}</span></div><button class="btn sm" data-pid="${esc(p.pid)}">Mark</button></div>`).join('') : '<p class="mute">No match.</p>';
    $('#found').querySelectorAll('button[data-pid]').forEach((b) => { b.onclick = () => send({ manual: true, pid: b.dataset.pid }); });
  } catch (e) { $('#found').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
}
