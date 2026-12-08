import { api, $, show } from './api.js';
const params = new URLSearchParams(location.search);
if (params.get('code')) { $('#ic').value = params.get('code').toUpperCase().slice(0, 8); swap(2); }
api('/api/auth/session').then((s) => { location.href = s.redirect; }).catch(() => {});
function swap(n) { $('#p1').classList.toggle('hidden', n !== 1); $('#p2').classList.toggle('hidden', n !== 2); $('#t1').setAttribute('aria-selected', n === 1); $('#t2').setAttribute('aria-selected', n === 2); }
$('#t1').onclick = () => swap(1); $('#t2').onclick = () => swap(2);
let sent = false;
$('#f1').onsubmit = async (e) => {
  e.preventDefault(); const btn = $('#go'), m = $('#m1'); btn.disabled = true;
  try {
    if (!sent) {
      const r = await api('/api/auth/request-otp', { email: $('#em').value });
      sent = true; $('#codeRow').classList.remove('hidden'); $('#code').focus(); btn.textContent = 'Sign in'; show(m, 'info', r.message);
    } else {
      const r = await api('/api/auth/verify-otp', { email: $('#em').value, code: $('#code').value });
      location.href = r.redirect;
    }
  } catch (err) { show(m, 'err', err.message); } finally { btn.disabled = false; }
};
$('#f2').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/auth/join', { code: $('#ic').value, email: $('#em2').value }); location.href = r.redirect; }
  catch (err) { show($('#m2'), 'err', err.message); }
};
