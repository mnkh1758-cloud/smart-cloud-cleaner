/**
 * Generate a simple app PNG + ICO under public/icons (GOAL 02-F).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const size = 256;
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1a6fb5"/>
      <stop offset="100%" stop-color="#0f4f86"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" rx="28" fill="url(#g)"/>
  <rect x="48" y="64" width="160" height="128" rx="12" fill="#e8f3ff"/>
  <rect x="68" y="88" width="52" height="52" rx="6" fill="#9cc7f5"/>
  <rect x="136" y="88" width="52" height="52" rx="6" fill="#4ea0e0"/>
  <rect x="68" y="152" width="120" height="16" rx="4" fill="#1a6fb5"/>
</svg>`;

const png256 = await sharp(Buffer.from(svg)).png().toBuffer();
const png48 = await sharp(png256).resize(48, 48).png().toBuffer();
const png32 = await sharp(png256).resize(32, 32).png().toBuffer();
const png16 = await sharp(png256).resize(16, 16).png().toBuffer();

fs.writeFileSync(path.join(outDir, 'app.png'), png256);

/** Minimal multi-size ICO from PNG buffers */
function pngToIco(pngBuffers) {
  const count = pngBuffers.length;
  const headerSize = 6 + count * 16;
  let offset = headerSize;
  const entries = [];
  for (const buf of pngBuffers) {
    const meta = {};
    // IHDR width/height for PNG
    meta.width = buf[16] << 24 || buf[19]; // simplified: read from sharp we know sizes
    entries.push({ buf, offset });
    offset += buf.length;
  }
  // Use known sizes in order passed
  const sizes = [16, 32, 48, 256];
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  let o = 6;
  let dataOffset = headerSize;
  const chunks = [header];
  for (let i = 0; i < count; i++) {
    const w = sizes[i] >= 256 ? 0 : sizes[i];
    const h = sizes[i] >= 256 ? 0 : sizes[i];
    header.writeUInt8(w, o);
    header.writeUInt8(h, o + 1);
    header.writeUInt8(0, o + 2);
    header.writeUInt8(0, o + 3);
    header.writeUInt16LE(1, o + 4);
    header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(pngBuffers[i].length, o + 8);
    header.writeUInt32LE(dataOffset, o + 12);
    o += 16;
    dataOffset += pngBuffers[i].length;
    chunks.push(pngBuffers[i]);
  }
  return Buffer.concat(chunks);
}

const ico = pngToIco([png16, png32, png48, png256]);
fs.writeFileSync(path.join(outDir, 'app.ico'), ico);
console.log('Wrote', path.join(outDir, 'app.ico'));
