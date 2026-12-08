import { api, $, show } from './api.js';
const params = new URLSearchParams(location.search);
const googleErrors = {
  not_configured: 'Google sign-in is not configured yet. Use email sign-in or ask the organizer to finish setup.',
  invalid_state: 'That Google sign-in link expired or could not be verified. Please try again.',
  cancelled: 'Google sign-in was cancelled.',
  failed: 'Google sign-in could not be completed. Please try again.',
  unregistered: 'This email is not registered for the event or approved for staff access. Use your registration email or ask an organizer to add your staff email.',
  unavailable: 'Google sign-in is temporarily unavailable. Please try again or use email sign-in.',
};
if (googleErrors[params.get('google_error')]) show($('#googleMsg'), 'err', googleErrors[params.get('google_error')]);
api('/api/auth/session').then((s) => { location.href = s.redirect; }).catch(() => {});
function swap(n) { $('#p1').classList.toggle('hidden', n !== 1); $('#p2').classList.toggle('hidden', n !== 2); $('#t1').setAttribute('aria-selected', n === 1); $('#t2').setAttribute('aria-selected', n === 2); }
$('#t1').onclick = () => swap(1); $('#t2').onclick = () => swap(2);
$('#setupToggle').onclick = () => $('#setup').classList.toggle('hidden');
$('#f1').onsubmit = async (e) => {
  e.preventDefault(); const btn = $('#go'); btn.disabled = true;
  try { const r = await api('/api/auth/password-login', { email: $('#em').value, password: $('#pass').value }); location.href = r.redirect; }
  catch (err) { show($('#m1'), 'err', err.message); } finally { btn.disabled = false; }
};
let setupCodeSent = false;
$('#setup').onsubmit = async (e) => {
  e.preventDefault(); const btn = $('#setupGo'); btn.disabled = true;
  try {
    if (!setupCodeSent) {
      const r = await api('/api/auth/request-otp', { email: $('#setupEmail').value });
      setupCodeSent = true;
      $('#setupCodeRow').classList.remove('hidden');
      $('#setupCode').required = true; $('#newPass').required = true;
      $('#setupCode').focus(); btn.textContent = 'Create account';
      show($('#m1'), 'info', `${r.message} If it does not arrive shortly, the daily email limit may have been reached.`);
    } else {
      const r = await api('/api/auth/verify-otp', {
        email: $('#setupEmail').value, code: $('#setupCode').value,
        password: $('#newPass').value,
      });
      location.href = r.redirect;
    }
  } catch (err) { show($('#m1'), 'err', err.message); } finally { btn.disabled = false; }
};
let staffCodeSent = false;
$('#staffForm').onsubmit = async (e) => {
  e.preventDefault(); const btn = $('#staffGo'); btn.disabled = true;
  try {
    if (!staffCodeSent) {
      const r = await api('/api/auth/request-otp', { email: $('#staffEmail').value });
      staffCodeSent = true; $('#staffCodeRow').classList.remove('hidden');
      $('#staffCode').required = true; $('#staffCode').focus(); btn.textContent = 'Sign in';
      show($('#staffMsg'), 'info', `${r.message} If it does not arrive shortly, the daily email limit may have been reached.`);
    } else {
      const r = await api('/api/auth/verify-otp', { email: $('#staffEmail').value, code: $('#staffCode').value });
      location.href = r.redirect;
    }
  } catch (err) { show($('#staffMsg'), 'err', err.message); } finally { btn.disabled = false; }
};
