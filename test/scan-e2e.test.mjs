// Renders a real rotating-QR payload to pixels and decodes it with the same jsQR build the scanner page uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { codeAt, makePayload, parsePayload, verifyCode } from '../public/js/totp.js';

const g = {}; g.window = g; g.self = g; vm.createContext(g);
vm.runInContext(fs.readFileSync('public/vendor/qrcode.js', 'utf8'), g);
const jsqrCtx = { module: { exports: {} } }; jsqrCtx.exports = jsqrCtx.module.exports; vm.createContext(jsqrCtx);
vm.runInContext(fs.readFileSync('public/vendor/jsQR.js', 'utf8'), jsqrCtx);
const jsQR = typeof jsqrCtx.jsQR === 'function' ? jsqrCtx.jsQR : jsqrCtx.module.exports;

test('QR made by the pass page is readable by the scanner library and verifies on the server side', async () => {
  const secret = 'c3'.repeat(20), now = Date.now();
  const payload = makePayload('ABCD2345', await codeAt(secret, now));
  const qr = g.qrcode(0, 'M'); qr.addData(payload); qr.make();
  const n = qr.getModuleCount(), scale = 6, quiet = 4, size = (n + quiet * 2) * scale;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c))
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) { const i = (((r + quiet) * scale + y) * size + (c + quiet) * scale + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  const out = jsQR(px, size, size);
  assert.ok(out, 'jsQR decoded the image');
  assert.equal(out.data, payload);
  const parsed = parsePayload(out.data);
  assert.equal(parsed.pid, 'ABCD2345');
  assert.ok(await verifyCode(secret, parsed.code, now + 20_000));
  assert.ok(!(await verifyCode(secret, parsed.code, now + 200_000)), 'old screenshot stops working');
});
