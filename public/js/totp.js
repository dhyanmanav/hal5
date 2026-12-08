// Rotating QR code logic. Shared by the browser (ID card) and the server (scan check).
// HMAC-SHA256 over a 30-second counter, 8 digits (same idea as authenticator apps).
export const STEP_SECONDS = 30;
export const CODE_DIGITS = 8;

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export const counterAt = (ms) => Math.floor(ms / 1000 / STEP_SECONDS);
export const secondsLeft = (ms) => STEP_SECONDS - (Math.floor(ms / 1000) % STEP_SECONDS);

async function hotp(secretHex, counter) {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', hexToBytes(secretHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint32(0, Math.floor(counter / 2 ** 32));
  dv.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await subtle.sign('HMAC', key, buf));
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** CODE_DIGITS).padStart(CODE_DIGITS, '0');
}

export const codeAt = (secretHex, ms) => hotp(secretHex, counterAt(ms));

// Accepts the current window and one either side (clock drift tolerance).
export async function verifyCode(secretHex, code, nowMs, drift = 1) {
  if (typeof code !== 'string' || code.length !== CODE_DIGITS) return false;
  const c = counterAt(nowMs);
  let ok = false;
  for (let d = -drift; d <= drift; d++) {
    const expected = await hotp(secretHex, c + d);
    let diff = 0;
    for (let i = 0; i < CODE_DIGITS; i++) diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (diff === 0) ok = true;
  }
  return ok;
}

export const makePayload = (pid, code) => `HK1.${pid}.${code}`;
export function parsePayload(s) {
  const m = /^HK1\.([A-Z0-9]{6,12})\.(\d{8})$/.exec(String(s || '').trim());
  return m ? { pid: m[1], code: m[2] } : null;
}
