import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertImageAnalysisAllowed } from '../safety/pathPolicy.js';
import { decodeBmp24 } from './bmp.js';
import { imageFingerprint } from './ahash.js';

const IMAGE_EXT = new Set(['.bmp']);

export function isSupportedImagePath(filePath) {
  return IMAGE_EXT.has(path.extname(filePath).toLowerCase());
}

/**
 * Analyze an image under testdata only. Real OneDrive paths are rejected.
 */
export function analyzeImageFile(filePath) {
  const abs = assertImageAnalysisAllowed(filePath);
  if (!isSupportedImagePath(abs)) {
    throw new Error(`SCC-02 は人工 BMP のみ対応: ${abs}`);
  }
  const buf = fs.readFileSync(abs);
  const { width, height, bpp, rgb } = decodeBmp24(buf);
  const pixelSha256 = crypto.createHash('sha256').update(rgb).digest('hex');
  const fp = imageFingerprint(rgb, width, height);
  return {
    path: abs,
    width,
    height,
    bpp,
    pixelSha256,
    ahash: fp.ahash,
    colorBucket: fp.colorBucket,
    byteSha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

export function imageAnalysisAllowedForPath(filePath) {
  try {
    assertImageAnalysisAllowed(filePath);
    return isSupportedImagePath(filePath);
  } catch {
    return false;
  }
}
