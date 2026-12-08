export async function api(path, body, method) {
  const m = method || (body === undefined ? 'GET' : 'POST');
  let res;
  try {
    res = await fetch(path, { method: m, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-hk': '1' }, body: m === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw Object.assign(new Error('No connection. Check your internet and try again.'), { offline: true }); }
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 && !location.pathname.endsWith('/index.html') && location.pathname !== '/') { location.href = '/'; }
  if (!res.ok) throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function toast(msg, ms = 2600) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
export function show(el, kind, text) { el.className = 'msg ' + kind; el.textContent = text; el.classList.remove('hidden'); }
export const fmtTime = (d) => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export async function logout() {
  try { await api('/api/auth/logout', {}); } catch {}
  try { localStorage.removeItem('hk_pass_v1'); } catch {}
  location.href = '/';
}
