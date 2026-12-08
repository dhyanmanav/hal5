// Bundles every Netlify function the way Netlify will (esbuild). Catches import/syntax errors before you push.
import { build } from 'esbuild';
import { readdirSync } from 'node:fs';
const files = readdirSync('netlify/functions').filter((f) => f.endsWith('.mjs')).map((f) => `netlify/functions/${f}`);
await build({ entryPoints: files, bundle: true, platform: 'node', format: 'esm', outdir: '.check-out', external: ['mongodb'], logLevel: 'error' });
console.log(`OK: ${files.length} functions bundle cleanly`);
