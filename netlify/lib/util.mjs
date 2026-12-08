import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
export const randomCode = (n = 8) => { const b = randomBytes(n); let s = ''; for (let i = 0; i < n; i++) s += ALPHA[b[i] % ALPHA.length]; return s; };
export const newPid = () => randomCode(8);
export const newTid = () => 'T' + randomCode(6);
export const newSecret = () => randomBytes(20).toString('hex');
export const newId = () => randomBytes(8).toString('hex');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const normEmail = (v) => String(v ?? '').trim().toLowerCase().slice(0, 200);
export const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
export const searchText = (p) => [p.name, p.email, p.phone, p.college, p.teamName, p.pid, ...Object.values(p.extra || {})].join(' ').toLowerCase();
export const adminEmails = () => (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
