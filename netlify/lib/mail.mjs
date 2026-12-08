import { esc, newId, EMAIL_RE } from './util.mjs';

const provider = () => (process.env.EMAIL_PROVIDER || '').toLowerCase();
export function mailConfigured() {
  const p = provider();
  if (p === 'smtp') return !!process.env.SMTP_USER && !!process.env.SMTP_PASS;
  if (p === 'resend' || p === 'brevo') return !!process.env.EMAIL_API_KEY && !!process.env.EMAIL_FROM;
  if (p === 'console') return !!process.env.NETLIFY_DEV;
  return false;
}

function parseFrom(from) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from || '');
  return m ? { name: m[1].replace(/^"|"$/g, ''), email: m[2] } : { name: '', email: (from || '').trim() };
}
const eventName = () => process.env.EVENT_NAME || 'Hack a League 5.0';
const orgLine = () => [process.env.CLUB_NAME || 'IT Virtuoso', process.env.DEPT_NAME || 'Department of Computer Science and Engineering'].filter(Boolean).join(' · ');

export function wrapHtml(title, bodyHtml) {
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#14213d">
<div style="font-weight:700;font-size:15px;color:#2f5bea">${esc(eventName())}</div>
<div style="font-size:12px;color:#6b7690;margin-bottom:14px">${esc(orgLine())}</div>
<h2 style="margin:0 0 12px;font-size:20px">${esc(title)}</h2>${bodyHtml}
<p style="margin-top:28px;font-size:12px;color:#6b7690">You are receiving this because you registered for ${esc(eventName())}.</p></div>`;
}
export const textToHtml = (t) => `<p style="line-height:1.55;font-size:15px">${esc(t).replace(/\n/g, '<br>')}</p>`;

let transport = null;
export const _resetTransport = () => { transport = null; }; // used by tests; the connection is otherwise reused per warm container
async function smtpTransport() {
  if (!transport) {
    const { default: nodemailer } = await import('nodemailer');
    const port = Number(process.env.SMTP_PORT) || 465;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    });
  }
  return transport;
}
const smtpStatus = (e) => (e.code === 'EAUTH' ? 401 : /limit|quota|too many/i.test(e.message || '') ? 429 : ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNREFUSED', 'EDNS'].includes(e.code) ? 503 : 400);

// Throws an Error with .status on failure. Never logs secrets.
export async function sendEmail({ to, name, subject, html, text }) {
  const p = provider();
  if (p === 'console') { if (!process.env.NETLIFY_DEV) throw Object.assign(new Error('Email provider not configured'), { status: 503 }); console.log(`[mail:console] to=${to} subject=${subject}\n${text || html}`); return; }
  if (!mailConfigured()) throw Object.assign(new Error('Email provider not configured'), { status: 503 });
  if (p === 'smtp') {
    const f = process.env.EMAIL_FROM ? parseFrom(process.env.EMAIL_FROM) : { name: eventName(), email: process.env.SMTP_USER };
    try {
      await (await smtpTransport()).sendMail({ from: { name: f.name, address: f.email }, to: name ? { name, address: to } : to, subject, html, text });
    } catch (e) { transport = e.code === 'EAUTH' ? null : transport; throw Object.assign(new Error(`smtp: ${String(e.message).slice(0, 160)}`), { status: smtpStatus(e) }); }
    return;
  }
  const from = process.env.EMAIL_FROM;
  let res;
  if (p === 'resend') {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${process.env.EMAIL_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html, text }),
    });
  } else {
    const f = parseFrom(from);
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'api-key': process.env.EMAIL_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: f.name || undefined, email: f.email }, to: [{ email: to, name: name || undefined }], subject, htmlContent: html, textContent: text }),
    });
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw Object.assign(new Error(`${p} ${res.status}: ${body}`), { status: res.status });
  }
}

// One-time codes are sent directly (never queued) but still logged so they count towards the daily cap.
export async function sendOtpMail(db, to, code) {
  const job = { _id: newId(), kind: 'otp', to, subject: 'Your login code', status: 'sent', tries: 1, createdAt: new Date() };
  try {
    const { cap, reserve } = mailLimits();
    const since = new Date(Date.now() - 24 * 3600_000);
    const [otpSent, allSent] = await Promise.all([
      db.collection('mail_jobs').countDocuments({ kind: 'otp', status: 'sent', sentAt: { $gte: since } }),
      sentLast24h(db),
    ]);
    if (otpSent >= reserve || allSent >= cap) throw new Error('Daily login-code email limit reached. Try again later.');
    await sendEmail({
      to, subject: `Your login code: ${code}`,
      html: wrapHtml('Your login code', `<p style="font-size:15px">Use this code to sign in. It expires in 10 minutes.</p><p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:16px 0">${esc(code)}</p><p style="font-size:13px;color:#6b7690">If you did not ask for this, ignore this email.</p>`),
      text: `Your login code is ${code}. It expires in 10 minutes.`,
    });
    job.sentAt = new Date();
  } catch (e) { job.status = 'failed'; job.lastError = String(e.message).slice(0, 200); }
  await db.collection('mail_jobs').insertOne(job).catch(() => {});
  if (job.status === 'failed') throw new Error(job.lastError);
}

export async function enqueue(db, recipients, { subject, body, campaign }) {
  const seen = new Set();
  const docs = [];
  for (const r of recipients) {
    const to = String(r.email || '').toLowerCase();
    if (!EMAIL_RE.test(to) || seen.has(to)) continue;
    seen.add(to);
    docs.push({ _id: newId(), kind: 'bulk', campaign, to, name: r.name || '', subject, body, status: 'queued', tries: 0, createdAt: new Date() });
  }
  for (let i = 0; i < docs.length; i += 500) await db.collection('mail_jobs').insertMany(docs.slice(i, i + 500), { ordered: false });
  return docs.length;
}

export const mailLimits = () => ({
  cap: Math.max(1, Number(process.env.MAIL_DAILY_CAP) || 90),
  reserve: process.env.MAIL_OTP_RESERVE === undefined || process.env.MAIL_OTP_RESERVE === '' || !Number.isFinite(Number(process.env.MAIL_OTP_RESERVE)) ? 25 : Math.max(0, Number(process.env.MAIL_OTP_RESERVE)),
});

export async function sentLast24h(db) {
  return db.collection('mail_jobs').countDocuments({ sentAt: { $gte: new Date(Date.now() - 24 * 3600_000) } });
}

// Sends queued mail while staying under the provider's daily cap (rolling 24h), leaving room for login codes.
export async function processQueue(db, { limit = 20 } = {}) {
  const jobs = db.collection('mail_jobs');
  await jobs.updateMany({ status: 'sending', lockAt: { $lt: new Date(Date.now() - 5 * 60_000) } }, { $set: { status: 'queued' } });
  const { cap, reserve } = mailLimits();
  const allowed = Math.max(0, cap - reserve - (await sentLast24h(db)));
  const n = Math.min(limit, allowed);
  let sent = 0, failed = 0, stoppedBy = n === 0 ? 'daily cap reached' : '';
  for (let i = 0; i < n; i++) {
    const job = await jobs.findOneAndUpdate(
      { status: 'queued', tries: { $lt: 3 } },
      { $set: { status: 'sending', lockAt: new Date() }, $inc: { tries: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!job) { stoppedBy = 'queue empty'; break; }
    try {
      await sendEmail({ to: job.to, name: job.name, subject: job.subject, html: wrapHtml(job.subject, textToHtml(job.body)), text: job.body });
      await jobs.updateOne({ _id: job._id }, { $set: { status: 'sent', sentAt: new Date() }, $unset: { lockAt: '' } });
      sent++;
    } catch (e) {
      failed++;
      await jobs.updateOne({ _id: job._id }, { $set: { status: job.tries >= 3 ? 'failed' : 'queued', lastError: String(e.message).slice(0, 200) }, $unset: { lockAt: '' } });
      if (e.status === 429 || e.status === 503 || e.status === 401 || e.status === 403) { stoppedBy = `provider said ${e.status}`; break; }
    }
  }
  return { sent, failed, stoppedBy };
}
