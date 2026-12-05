import crypto from 'node:crypto';
import fs from 'node:fs';
import { assertImageAnalysisAllowed } from '../safety/pathPolicy.js';
import { withStableFileIdentity } from '../safety/fileIdentity.js';
import { imageFingerprint } from './ahash.js';
import { decodeImageBuffer, isRasterImagePath, supportedImageExts } from './decode.js';

export function isSupportedImagePath(filePath) {
  return isRasterImagePath(filePath);
}

export { supportedImageExts };

/**
 * Analyze an image under testdata / consented paths only.
 * Before/after identity check; never downloads Google Drive content.
 * Supports artificial BMP / JPEG / PNG / WebP fixtures.
 */
export async function analyzeImageFile(filePath) {
  if (String(filePath || '').startsWith('gdrive:')) {
    throw new Error('Googleドライブ画像の内容解析（ダウンロード）は拒否します');
  }
  const abs = assertImageAnalysisAllowed(filePath);
  if (!isSupportedImagePath(abs)) {
    throw new Error(
      `未対応の画像形式（${supportedImageExts().join(', ')} のみ）: ${abs}`,
    );
  }
  return withStableFileIdentity(abs, async (stablePath) => {
    const buf = fs.readFileSync(stablePath);
    const decoded = await decodeImageBuffer(buf, stablePath);
    const { width, height, bpp, rgb, format } = decoded;
    const pixelSha256 = crypto.createHash('sha256').update(rgb).digest('hex');
    const fp = imageFingerprint(rgb, width, height);
    return {
      path: stablePath,
      format,
      width,
      height,
      bpp,
      pixelSha256,
      ahash: fp.ahash,
      colorBucket: fp.colorBucket,
      byteSha256: crypto.createHash('sha256').update(buf).digest('hex'),
      hasAlpha: Boolean(decoded.hasAlpha),
      exifBytes: Number(decoded.exifBytes) || 0,
      exifOverLimit: Boolean(decoded.exifOverLimit),
      skipSimilar: Boolean(decoded.skipSimilar),
    };
  });
}

export function imageAnalysisAllowedForPath(filePath) {
  try {
    assertImageAnalysisAllowed(filePath);
    return isSupportedImagePath(filePath);
  } catch {
    return false;
  }
}
