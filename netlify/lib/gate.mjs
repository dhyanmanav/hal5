import { scryptSync, timingSafeEqual } from 'node:crypto';

// Second lock for the organizer console, on top of the emailed login code.
// The built-in passcode is stored only as a scrypt hash (never as plain text in the code).
// To change it without editing code, set ADMIN_PASSCODE in the Netlify environment variables.
const SALT = 'hackpass-admin-gate-v1';
const BUILT_IN_HASH = 'f42ef164fa81063c291a2d342f7c1c2c86271e8773ead615b6bf2e40413ecf9c';
const derive = (s) => scryptSync(String(s ?? ''), SALT, 32);

export function checkPasscode(input) {
  const expected = process.env.ADMIN_PASSCODE ? derive(process.env.ADMIN_PASSCODE) : Buffer.from(BUILT_IN_HASH, 'hex');
  const got = derive(input);
  return got.length === expected.length && timingSafeEqual(got, expected);
}
export const adminHours = () => Math.max(1, Number(process.env.ADMIN_SESSION_HOURS) || 24);
