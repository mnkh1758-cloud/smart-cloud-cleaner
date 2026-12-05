/**
 * Testdata-only thumbnail / compare image serving (GOAL 02-E).
 * Never serves raw absolute paths outside testdata.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { assertImageAnalysisAllowed } from '../safety/pathPolicy.js';
import { isSupportedImagePath } from '../image/analyze.js';

const MAX_EDGE = 480;

/**
 * Resolve a safe testdata image path from a client token.
 * Client may send absolute path only if it canonicalizes under testdata.
 */
export function resolveThumbPath(raw) {
  const abs = assertImageAnalysisAllowed(raw);
  if (!isSupportedImagePath(abs)) {
    throw new Error('画像以外は表示できません');
  }
  if (!fs.existsSync(abs)) {
    throw new Error('ファイルが見つかりません');
  }
  return abs;
}

export async function buildThumbBuffer(rawPath) {
  const abs = resolveThumbPath(rawPath);
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.bmp') {
    // Re-encode via sharp after reading — sharp may not love all BMPs; use raw decode path
    const { decodeImageBuffer } = await import('../image/decode.js');
    const buf = fs.readFileSync(abs);
    const { width, height, rgb } = await decodeImageBuffer(buf, abs);
    return sharp(rgb, { raw: { width, height, channels: 3 } })
      .resize({
        width: MAX_EDGE,
        height: MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
  }
  return sharp(abs, { failOn: 'error', limitInputPixels: 4096 * 4096 })
    .rotate()
    .resize({
      width: MAX_EDGE,
      height: MAX_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
}
