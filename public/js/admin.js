import { api, $, $$, esc, toast, show, fmtTime, logout } from './api.js';
import { guessMapping, FIELDS } from './mapper.js';

const view = $('#view'), msg = $('#msg');
const S = { people: [], columns: [], teams: [], rooms: [], settings: {} };
const TABS = [['dash', 'Overview'], ['import', 'Import'], ['people', 'People'], ['teams', 'Teams'], ['rooms', 'Rooms'], ['scans', 'Scans'], ['mail', 'Mail'], ['ann', 'Announcements'], ['help', 'Help desk'], ['sys', 'System']];
const post = (p, b) => api(p, b ?? {});
const err = (e) => show(msg, 'err', e.message);
const ok = (t) => { show(msg, 'ok', t); setTimeout(() => msg.classList.add('hidden'), 3500); };

$('#out').onclick = logout;
function start() {
  $('#tabs').innerHTML = TABS.map(([k, l]) => `<button class="tab" role="tab" data-t="${k}">${l}</button>`).join('');
  $$('#tabs .tab').forEach((b) => { b.onclick = () => go(b.dataset.t); });
  go(TABS.some(([k]) => k === location.hash.slice(1)) ? location.hash.slice(1) : 'dash');
}
// Second lock: the organizer passcode (admin APIs refuse to answer until it is entered).
function gateScreen(text) {
  $('#tabs').innerHTML = '';
  view.innerHTML = `<div class="card" style="max-width:420px"><h2>Organizer passcode</h2><p class="mute">You are signed in. Enter the organizer passcode to open the console.</p>
  <form id="gf"><label for="pc">Passcode</label><input id="pc" type="password" autocomplete="off" required autofocus><p><button class="btn" id="gb">Unlock</button></p></form></div>`;
  if (text) show(msg, 'info', text);
  $('#gf').onsubmit = async (e) => {
    e.preventDefault(); $('#gb').disabled = true;
    try { await post('/api/gate/unlock', { passcode: $('#pc').value }); location.reload(); }
    catch (er) { err(er); $('#gb').disabled = false; $('#pc').value = ''; }
  };
}
async function boot() {
  try { const st = await api('/api/gate/status'); if (!st.unlocked) return gateScreen(); start(); }
  catch (e) { if (e.status !== 401) err(e); }
}
async function go(t) {
  $$('#tabs .tab').forEach((b) => b.setAttribute('aria-selected', b.dataset.t === t)); msg.classList.add('hidden'); view.innerHTML = '<p class="mute">Loading…</p>'; location.hash = t;
  try { await ({ dash, import: importTab, people, teams, rooms, scans, mail, ann, help, sys }[t])(); } catch (e) { if (e.data?.needPasscode) return gateScreen('Your organizer session expired. Enter the passcode again.'); err(e); view.innerHTML = ''; }
}
async function loadPeople() { const r = await api('/api/admin/participants'); S.people = r.participants; S.columns = r.columns; }
const csv = (rows, cols) => [cols.map((c) => c.label), ...rows.map((r) => cols.map((c) => c.get(r)))].map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`).join(',')).join('\n');
function download(name, text, type = 'text/csv') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }

// ---------- generic searchable / sortable table ----------
function table(host, cols, rows, { csvName, pageSize = 100 } = {}) {
  const st = { q: '', f: {}, sort: null, dir: 1, page: 0, all: false };
  host.innerHTML = `<div class="row" style="margin-bottom:8px"><input class="grow" id="gq" placeholder="Search everything…" aria-label="Search all columns"><span class="mute" id="cnt"></span><button class="btn sm ghost" id="clr">Clear filters</button><button class="btn sm ghost" id="exp">Export CSV</button></div>
  <div class="tblwrap"><table><thead><tr>${cols.map((c, i) => `<th data-i="${i}">${esc(c.label)} <span class="mute" data-s="${i}"></span></th>`).join('')}</tr><tr class="filters">${cols.map((c, i) => `<th>${c.noFilter ? '' : `<input data-f="${i}" placeholder="filter" aria-label="Filter ${esc(c.label)}">`}</th>`).join('')}</tr></thead><tbody></tbody></table></div><div class="row" id="pg" style="margin-top:8px"></div>`;
  const body = $('tbody', host);
  const match = (v, f) => { v = String(v ?? '').toLowerCase(); f = f.toLowerCase(); return f.startsWith('=') ? v === f.slice(1) : f.startsWith('!') ? !v.includes(f.slice(1)) : v.includes(f); };
  function draw() {
    let out = rows.filter((r) => (!st.q || cols.some((c) => !c.noFilter && String(c.get(r) ?? '').toLowerCase().includes(st.q))) && Object.entries(st.f).every(([i, f]) => !f || match(cols[i].get(r), f)));
    if (st.sort != null) { const g = cols[st.sort].get; out = [...out].sort((a, b) => { const x = g(a) ?? '', y = g(b) ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * st.dir; }); }
    $('#cnt', host).textContent = `${out.length} of ${rows.length}`;
    const pages = Math.max(1, Math.ceil(out.length / pageSize)); st.page = Math.min(st.page, pages - 1);
    const slice = st.all ? out : out.slice(st.page * pageSize, (st.page + 1) * pageSize);
    body.innerHTML = slice.map((r, n) => `<tr data-n="${n}">${cols.map((c) => `<td>${c.html ? c.html(r) : esc(c.get(r))}</td>`).join('')}</tr>`).join('');
    cols.forEach((c, i) => { if (c.bind) $$('tbody tr', host).forEach((tr, n) => c.bind(tr, slice[n])); });
    $$('[data-s]', host).forEach((s) => { s.textContent = st.sort == s.dataset.s ? (st.dir > 0 ? '▲' : '▼') : ''; });
    $('#pg', host).innerHTML = out.length > pageSize ? `<button class="btn sm ghost" id="pp" ${st.page === 0 || st.all ? 'disabled' : ''}>Prev</button><span class="mute">Page ${st.all ? 1 : st.page + 1} of ${st.all ? 1 : pages}</span><button class="btn sm ghost" id="pn" ${st.page >= pages - 1 || st.all ? 'disabled' : ''}>Next</button><button class="btn sm ghost" id="pa">${st.all ? 'Paginate' : 'Show all'}</button>` : '';
    const g = (id, fn) => { const b = $(id, host); if (b) b.onclick = fn; };
    g('#pp', () => { st.page--; draw(); }); g('#pn', () => { st.page++; draw(); }); g('#pa', () => { st.all = !st.all; draw(); });
    host._out = out;
  }
  $('#gq', host).oninput = (e) => { st.q = e.target.value.toLowerCase(); st.page = 0; draw(); };
  $$('[data-f]', host).forEach((i) => { i.oninput = () => { st.f[i.dataset.f] = i.value; st.page = 0; draw(); }; });
  $$('thead tr:first-child th', host).forEach((th) => { th.onclick = () => { const i = +th.dataset.i; st.dir = st.sort === i ? -st.dir : 1; st.sort = i; draw(); }; });
  $('#clr', host).onclick = () => { st.q = ''; st.f = {}; $('#gq', host).value = ''; $$('[data-f]', host).forEach((i) => { i.value = ''; }); draw(); };
  $('#exp', host).onclick = () => download(csvName || 'export.csv', csv(host._out, cols.filter((c) => !c.noExport)));
  draw();
}

// ---------- tabs ----------
async function dash() {
  const [o, d] = await Promise.all([api('/api/admin/overview'), api('/api/admin/diagnostics')]);
  view.innerHTML = `<div class="stats"><div class="stat"><b>${o.participants}</b>participants</div><div class="stat"><b>${o.teams}</b>teams</div><div class="stat"><b>${o.joined}</b>signed in at least once</div><div class="stat"><b>${o.unplaced}</b>teams without a room</div><div class="stat"><b>${o.openHelp}</b>open help requests</div><div class="stat"><b>${o.queuedMail}</b>emails queued</div></div>
  <div class="card"><h2>Scans so far</h2><div class="stats">${Object.entries(o.scans).map(([k, n]) => `<div class="stat"><b>${n}</b>${esc(k)}</div>`).join('') || '<span class="mute">None yet.</span>'}</div></div>
  <div class="card"><h2>System check</h2><p>Database: <span class="pill ok">connected, ${d.dbPingMs} ms</span></p>
  <p>Login secret: ${pill(d.env.SESSION_SECRET)} Admin emails: ${pill(d.env.ADMIN_EMAILS)} Google login: ${pill(d.env.GOOGLE)} Email sending (${esc(d.env.EMAIL_PROVIDER)}): ${pill(d.env.EMAIL)}</p>
  <p class="mute">Emails sent in the last 24 hours: ${d.mail.sentLast24h} of ${d.mail.cap} allowed (${d.mail.reserve} kept free for login codes).</p></div>`;
}
const pill = (b) => `<span class="pill ${b ? 'ok' : 'bad'}">${b ? 'OK' : 'Missing'}</span>`;

async function importTab() {
  view.innerHTML = `<div class="card"><h2>Import the Unstop export</h2><p class="mute">Upload the .xlsx or .csv. Safe to repeat: people are matched by email, new ones are added, existing ones are updated, nobody is deleted.</p>
  <input type="file" id="file" accept=".xlsx,.xls,.csv"><div id="map"></div><div id="rep"></div></div>`;
  let rows = [], mapping = {};
  $('#file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const wb = window.XLSX.read(await f.arrayBuffer(), { type: 'array' });
      rows = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
      if (!rows.length) throw new Error('The first sheet is empty.');
      const headers = Object.keys(rows[0]); mapping = guessMapping(headers);
      const label = { name: 'Name *', email: 'Email *', phone: 'Phone', college: 'College', team: 'Team name', role: 'Role / leader column' };
      $('#map').innerHTML = `<p class="msg info">${rows.length} rows, ${headers.length} columns found in sheet "${esc(wb.SheetNames[0])}". Check the column matching:</p>
      <div class="row">${FIELDS.map((k) => `<div class="grow"><label>${label[k]}</label><select data-k="${k}"><option value="">(none)</option>${headers.map((h) => `<option ${mapping[k] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></div>`).join('')}</div>
      <p class="mute">One row per person. No team column means everyone becomes a solo team. With no role column, the first row of each team is the leader. All other columns are kept and searchable.</p>
      <p><button class="btn ghost" id="pv">Preview</button> <button class="btn" id="go" disabled>Import now</button></p>`;
      $$('#map select').forEach((s) => { s.onchange = () => { mapping[s.dataset.k] = s.value; $('#go').disabled = true; }; });
      $('#pv').onclick = () => run(true); $('#go').onclick = () => run(false);
    } catch (er) { err(er); }
  };
  async function run(dry) {
    try {
      const r = await post('/api/admin/import', { rows, mapping, dryRun: dry });
      $('#rep').innerHTML = `<div class="msg ${r.invalidCount ? 'info' : 'ok'}"><b>${dry ? 'Preview' : 'Imported'}:</b> ${r.valid} valid of ${r.rows} rows · ${r.newPeople} new · ${r.updatedPeople} updated · ${r.teams} teams${r.invalidCount ? ` · <b>${r.invalidCount} skipped</b>` : ''}</div>
      ${r.warnings.length ? `<div class="msg info">${r.warnings.map(esc).join('<br>')}</div>` : ''}
      ${r.invalid.length ? `<details open><summary>Skipped rows</summary>${r.invalid.map((i) => `<div class="mute">Row ${i.line}: ${esc(i.reason)} ${esc(i.name || i.email || '')}</div>`).join('')}</details>` : ''}`;
      if (dry) $('#go').disabled = false; else ok('Import finished.');
    } catch (er) { err(er); }
  }
}

async function people() {
  await loadPeople();
  const base = [
    { label: 'Name', get: (p) => p.name }, { label: 'Email', get: (p) => p.email }, { label: 'Phone', get: (p) => p.phone }, { label: 'College', get: (p) => p.college },
    { label: 'Team', get: (p) => p.teamName }, { label: 'Role', get: (p) => p.role }, { label: 'Team size', get: (p) => p.teamSize ?? '' }, { label: 'Room', get: (p) => p.room },
    { label: 'Signed in', get: (p) => (p.joined ? 'yes' : 'no') }, { label: 'Scans done', get: (p) => p.scanned }, { label: 'ID', get: (p) => p.pid },
  ];
  const extra = S.columns.map((k) => ({ label: k, get: (p) => p.extra?.[k] ?? '' }));
  const act = { label: '', noFilter: true, noExport: true, get: () => '', html: () => '<button class="btn sm ghost" data-e>Edit</button>', bind: (tr, p) => { $('[data-e]', tr).onclick = () => editPerson(p); } };
  view.innerHTML = '<div id="tb"></div>';
  table($('#tb'), [...base, ...extra, act], S.people, { csvName: 'participants.csv' });
}
function editPerson(p) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog"><h3>${esc(p.name)}</h3>${['name', 'email', 'phone', 'college'].map((k) => `<label>${k}</label><input name="${k}" value="${esc(p[k])}">`).join('')}
  <label>Move to team (type the exact team name)</label><input name="team" placeholder="${esc(p.teamName)}">
  <div class="row" style="margin-top:14px"><button class="btn" value="save">Save</button><button class="btn ghost" value="x">Close</button><button class="btn bad" value="del" style="margin-left:auto">Delete</button></div></form>`;
  d.querySelector('form').onsubmit = async (e) => {
    const v = e.submitter?.value, f = Object.fromEntries(new FormData(e.target));
    try {
      if (v === 'del') { if (!confirm(`Delete ${p.name} permanently?`)) return; await post('/api/admin/participant/delete', { pid: p.pid }); }
      else if (v === 'save') {
        await post('/api/admin/participant/update', { pid: p.pid, set: { name: f.name, email: f.email, phone: f.phone, college: f.college } });
        if (f.team.trim()) await post('/api/admin/participant/move', { pid: p.pid, teamName: f.team });
      } else return;
      ok('Saved'); people();
    } catch (er) { err(er); }
  };
  d.showModal();
}

async function teams() {
  const [t, r] = await Promise.all([api('/api/admin/teams'), api('/api/admin/rooms')]); S.rooms = r.rooms;
  const sel = (tm) => `<select data-r="${esc(tm.tid)}" style="padding:4px;min-width:110px"><option value="">(none)</option>${S.rooms.map((x) => `<option value="${esc(x.rid)}" ${x.rid === tm.rid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const cols = [
    { label: 'Team', get: (x) => x.name }, { label: 'College', get: (x) => x.college }, { label: 'Size', get: (x) => x.size }, { label: 'Joined', get: (x) => `${x.joined}/${x.size}` },
    { label: 'Leader', get: (x) => x.leaderName }, { label: 'Leader email', get: (x) => x.leaderEmail },
    { label: 'Room', get: (x) => x.room, html: sel, bind: (tr, x) => { $('select', tr).onchange = async (e) => { try { await post('/api/admin/team/room', { tid: x.tid, rid: e.target.value || null }); x.rid = e.target.value || null; x.room = S.rooms.find((y) => y.rid === x.rid)?.name || ''; toast('Room updated'); } catch (er) { err(er); } }; } },
    { label: 'Invite code', get: (x) => x.inviteCode }, { label: 'Members', get: (x) => x.members },
  ];
  view.innerHTML = '<div id="tb"></div>'; table($('#tb'), cols, t.teams, { csvName: 'teams.csv' });
}

async function rooms() {
  const [r, s] = await Promise.all([api('/api/admin/rooms'), api('/api/admin/settings')]); S.settings = s.settings;
  view.innerHTML = `<div class="card"><h2>Rooms</h2><form id="rf" class="row"><input name="name" placeholder="Room name (e.g. LH-101)" class="grow" required><input name="capacity" type="number" min="1" placeholder="Seats" style="width:100px" required>
  <select name="teamSize"><option value="any">Any team size</option><option value="3">Only 3-member teams</option><option value="4">Only 4-member teams</option><option value="2">Only 2-member teams</option></select><input name="notes" placeholder="Notes (floor, block)" class="grow"><button class="btn">Add room</button></form>
  <div class="tblwrap" style="margin-top:10px"><table><thead><tr><th>Room</th><th>Seats</th><th>Rule</th><th>Used</th><th>Teams</th><th></th></tr></thead><tbody>${r.rooms.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.capacity}</td><td>${x.teamSize === 'any' ? 'any' : x.teamSize + '-member only'}</td><td>${x.seatsUsed}</td><td>${x.teams}</td><td><button class="btn sm bad" data-d="${esc(x.rid)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="6" class="mute">No rooms yet.</td></tr>'}</tbody></table></div></div>
  <div class="card"><h2>Shuffle teams into rooms</h2><p class="mute">Whole teams are placed together and room rules are respected. Preview first, then apply. Move individual teams afterwards in the Teams tab.</p>
  <div class="row"><div class="grow"><label>Your college (name contains)</label><input id="own" value="${esc(S.settings.ownCollege || '')}"></div><div class="grow"><label>Mode</label><select id="mode"><option value="mix">Mix everyone evenly (shuffle)</option><option value="together">Keep my college's teams together</option></select></div>
  <div><label>Seed</label><input id="seed" style="width:110px" placeholder="auto"></div></div>
  <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" id="re" style="width:auto"> Also move teams that already have a room</label>
  <p class="row"><button class="btn ghost" id="pv">Preview</button><button class="btn" id="ap" disabled>Apply</button><button class="btn ghost bad" id="cl" style="color:#fff">Clear all rooms</button></p><div id="out"></div></div>`;
  $('#rf').onsubmit = async (e) => { e.preventDefault(); try { await post('/api/admin/rooms/save', Object.fromEntries(new FormData(e.target))); rooms(); } catch (er) { err(er); } };
  $$('[data-d]').forEach((b) => { b.onclick = async () => { if (confirm('Delete this room? Its teams become unassigned.')) { await post('/api/admin/rooms/delete', { rid: b.dataset.d }); rooms(); } }; });
  const opts = (seed) => ({ ownCollege: $('#own').value, mode: $('#mode').value, reassign: $('#re').checked, seed });
  let seed = null;
  $('#pv').onclick = async () => { seed = $('#seed').value.trim() || String(Math.floor(Math.random() * 1e6)); try { const a = await post('/api/admin/allocate', { opts: opts(seed), apply: false }); paint(a); $('#ap').disabled = false; } catch (er) { err(er); } };
  $('#ap').onclick = async () => { try { const a = await post('/api/admin/allocate', { opts: opts(seed), apply: true }); paint(a); ok('Rooms applied.'); $('#ap').disabled = true; } catch (er) { err(er); } };
  $('#cl').onclick = async () => { if (confirm('Remove every team from its room?')) { const x = await post('/api/admin/rooms/clear-assignments'); ok(`${x.cleared} teams unassigned.`); rooms(); } };
  function paint(a) {
    $('#out').innerHTML = `<div class="msg ${a.unassigned.length ? 'info' : 'ok'}">${a.applied ? 'Applied' : 'Preview'} (seed ${esc(seed)}): ${a.assignments.length} teams placed, ${a.unassigned.length} could not be placed.</div>
    <div class="tblwrap"><table><thead><tr><th>Room</th><th>Seats</th><th>Used after</th></tr></thead><tbody>${a.summary.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.capacity}</td><td>${x.used}</td></tr>`).join('')}</tbody></table></div>
    ${a.unassigned.length ? `<details open><summary>Not placed</summary>${a.unassigned.map((u) => `<div class="mute">${esc(u.name)} (${u.size}): ${esc(u.reason)}</div>`).join('')}</details>` : ''}`;
  }
}

async function scans() {
  const [o, t, l] = await Promise.all([api('/api/admin/overview'), api('/api/admin/scan-types'), api('/api/admin/scans')]);
  view.innerHTML = `<div class="stats">${t.types.map((x) => `<div class="stat"><b>${o.scans[x.key] || 0}</b>${esc(x.label)} ${x.active ? '' : '(off)'}</div>`).join('')}</div>
  <div class="card"><h2>Scan types</h2><form id="tf" class="row"><input name="key" placeholder="key (e.g. lunch)" required><input name="label" placeholder="Label shown to volunteers" class="grow"><input name="requires" placeholder="needs scan first (e.g. entry)"><input name="order" type="number" placeholder="order" style="width:90px"><label style="margin:0;font-weight:400"><input type="checkbox" name="inactive" style="width:auto"> turn off</label><button class="btn">Save</button></form>
  <p class="mute">Saving an existing key edits it. Each person can be scanned once per type.</p></div>
  <div class="card"><h2>Latest 100 scans</h2><div class="tblwrap"><table><thead><tr><th>Time</th><th>Who</th><th>Team</th><th>Type</th><th>By</th><th></th></tr></thead><tbody>${l.scans.map((x) => `<tr><td>${fmtTime(x.at)}</td><td>${esc(x.name)}</td><td>${esc(x.teamName)}</td><td>${esc(x.type)}${x.manual ? ' <span class="pill warn">manual</span>' : ''}</td><td>${esc(x.by)}</td><td><button class="btn sm ghost" data-p="${esc(x.pid)}" data-t="${esc(x.type)}">Undo</button></td></tr>`).join('') || '<tr><td colspan="6" class="mute">No scans yet.</td></tr>'}</tbody></table></div></div>`;
  $('#tf').onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { await post('/api/admin/scan-types/save', { ...f, active: !f.inactive }); scans(); } catch (er) { err(er); } };
  $$('[data-p]').forEach((b) => { b.onclick = async () => { if (confirm('Undo this scan so the person can be scanned again?')) { await post('/api/admin/scans/undo', { pid: b.dataset.p, type: b.dataset.t }); scans(); } }; });
}

async function mail() {
  const s = await api('/api/admin/mail/status');
  const c = s.counts;
  view.innerHTML = `<div class="stats"><div class="stat"><b>${c.queued || 0}</b>queued</div><div class="stat"><b>${c.sent || 0}</b>sent</div><div class="stat"><b>${c.failed || 0}</b>failed</div><div class="stat"><b>${s.sentLast24h}/${s.cap}</b>sent in last 24h</div></div>
  ${s.configured ? '' : '<div class="msg err">Email is not configured. Set EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM in Netlify (see README).</div>'}
  <div class="card"><h2>Write an email</h2><label>To</label><select id="aud"><option value="leaders">Team leaders (one per team)</option><option value="all">Everyone</option><option value="staff">Staff and volunteers</option><option value="me">Only me (test)</option></select>
  <label>Subject</label><input id="sub" maxlength="150"><label>Message</label><textarea id="body" style="min-height:140px"></textarea>
  <p class="mute">Emails are queued and sent automatically every 10 minutes, staying under your provider's daily limit (${s.cap} per 24h, ${s.reserve} kept free for login codes). Always send yourself a test first.</p>
  <p class="row"><button class="btn" id="send">Queue email</button><button class="btn ghost" id="now">Send queued now</button><button class="btn ghost" id="retry">Retry failed</button></p></div>
  ${s.failures.length ? `<div class="card"><h3>Recent failures</h3>${s.failures.map((f) => `<div class="mute">${esc(f.to)} (${esc(f.kind)}): ${esc(f.lastError)}</div>`).join('')}</div>` : ''}`;
  $('#send').onclick = async () => {
    const a = $('#aud').value; if (a !== 'me' && !confirm(`Queue this email for "${$('#aud').selectedOptions[0].text}"?`)) return;
    try { const r = await post('/api/admin/mail/send', { audience: a, subject: $('#sub').value, body: $('#body').value }); ok(`Queued ${r.queued} emails (about ${r.days} day(s) at your daily cap).`); mail(); } catch (e) { err(e); }
  };
  $('#now').onclick = async () => { try { const r = await post('/api/admin/mail/process'); ok(`Sent ${r.sent}, failed ${r.failed}. Stopped: ${r.stoppedBy || 'batch done'}.`); mail(); } catch (e) { err(e); } };
  $('#retry').onclick = async () => { try { const r = await post('/api/admin/mail/retry-failed'); ok(`${r.requeued} re-queued.`); mail(); } catch (e) { err(e); } };
}

async function ann() {
  const { items } = await api('/api/admin/announcements');
  view.innerHTML = `<div class="card"><h2>Post an announcement</h2><p class="mute">Shows on every participant's pass page.</p><label>Title</label><input id="t" maxlength="120"><label>Message</label><textarea id="b"></textarea>
  <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" id="em" style="width:auto"> Also email team leaders</label><p><button class="btn" id="pub">Post</button></p></div>
  <div class="card"><h2>Posted</h2>${items.map((a) => `<p><b>${esc(a.title)}</b> <span class="mute">${fmtTime(a.createdAt)}</span> <button class="btn sm ghost" data-id="${esc(a._id)}">Delete</button><br>${esc(a.body).replace(/\n/g, '<br>')}</p>`).join('') || '<p class="mute">Nothing yet.</p>'}</div>`;
  $('#pub').onclick = async () => { try { const r = await post('/api/admin/announcements/create', { title: $('#t').value, body: $('#b').value, email: $('#em').checked, audience: 'leaders' }); ok(r.queued ? `Posted. ${r.queued} emails queued.` : 'Posted.'); ann(); } catch (e) { err(e); } };
  $$('[data-id]').forEach((b) => { b.onclick = async () => { await post('/api/admin/announcements/delete', { id: b.dataset.id }); ann(); }; });
}

async function help() {
  const { items } = await api('/api/admin/help');
  view.innerHTML = `<div class="card"><h2>Help requests</h2>${items.map((h) => `<div style="padding:10px 0;border-bottom:1px solid #e8ecf4"><span class="pill ${h.status === 'open' ? 'warn' : 'ok'}">${esc(h.status)}</span> <b>${esc(h.name)}</b> · ${esc(h.teamName)} · ${esc(h.phone)} · ${esc(h.email)} <span class="mute">${fmtTime(h.createdAt)}</span><br>${esc(h.message)}<br><button class="btn sm ghost" data-id="${esc(h._id)}" data-re="${h.status === 'open' ? '' : '1'}">${h.status === 'open' ? 'Mark resolved' : 'Reopen'}</button></div>`).join('') || '<p class="mute">No requests.</p>'}</div>`;
  $$('[data-id]').forEach((b) => { b.onclick = async () => { await post('/api/admin/help/resolve', { id: b.dataset.id, reopen: !!b.dataset.re }); help(); }; });
}

async function sys() {
  const [st, se, au] = await Promise.all([api('/api/admin/staff'), api('/api/admin/settings'), api('/api/admin/audit')]);
  const f = se.settings, F = [['eventName', 'Event name'], ['tagline', 'Tagline'], ['clubName', 'Club name'], ['department', 'Department'], ['venue', 'Venue'], ['startsAt', 'Start time (text)'], ['contactPhone', 'Organizer phone'], ['whatsappLink', 'WhatsApp link'], ['helpEmail', 'Help email'], ['wifi', 'Wi-Fi details'], ['ownCollege', 'Your college name (for room shuffle)']];
  view.innerHTML = `<div class="card"><h2>Event details shown to participants</h2><form id="sf">${F.map(([k, l]) => `<label>${l}</label><input name="${k}" value="${esc(f[k] || '')}">`).join('')}
  <label>Amenities (one per line)</label><textarea name="amenities">${esc(f.amenities || '')}</textarea><label>Schedule (one per line: time | what)</label><textarea name="schedule" placeholder="9:00 AM | Opening ceremony">${esc(f.schedule || '')}</textarea><p><button class="btn">Save details</button></p></form></div>
  <div class="card"><h2>Staff and volunteers</h2><p class="mute">They sign in with an email code, same as leaders. Volunteers see only the scanner.</p><form id="af" class="row"><input name="email" type="email" placeholder="email" class="grow" required><input name="name" placeholder="name" class="grow"><select name="role"><option value="volunteer">Volunteer</option><option value="admin">Admin</option></select><button class="btn">Add</button></form>
  ${st.envAdmins.map((e) => `<p>${esc(e)} <span class="pill">admin (from settings)</span></p>`).join('')}${st.staff.map((x) => `<p>${esc(x.email)} ${esc(x.name || '')} <span class="pill">${esc(x.role)}</span> <button class="btn sm ghost" data-rm="${esc(x.email)}">Remove</button></p>`).join('')}</div>
  <div class="card"><h2>Backup</h2><p class="mute">Download everything as one file. Do this before the event and again after check-in. The file contains personal data and pass secrets, so store it safely.</p><button class="btn" id="bk">Download backup</button></div>
  <div class="card"><h2>Recent admin actions</h2>${au.items.map((a) => `<div class="mute">${fmtTime(a.at)} · ${esc(a.by)} · ${esc(a.action)}</div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div>`;
  $('#sf').onsubmit = async (e) => { e.preventDefault(); try { await post('/api/admin/settings', { settings: Object.fromEntries(new FormData(e.target)) }); ok('Saved.'); } catch (er) { err(er); } };
  $('#af').onsubmit = async (e) => { e.preventDefault(); try { await post('/api/admin/staff/add', Object.fromEntries(new FormData(e.target))); sys(); } catch (er) { err(er); } };
  $$('[data-rm]').forEach((b) => { b.onclick = async () => { await post('/api/admin/staff/remove', { email: b.dataset.rm }); sys(); }; });
  $('#bk').onclick = async () => { try { const r = await fetch('/api/admin/backup', { credentials: 'same-origin' }); if (!r.ok) throw new Error('Backup failed'); download(`backup-${new Date().toISOString().slice(0, 16)}.json`, await r.text(), 'application/json'); } catch (er) { err(er); } };
}

boot();
