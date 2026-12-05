/**
 * Local image decode for testdata only.
 * BMP: pure JS. JPEG / PNG / WebP: sharp (free local OSS, no network/API).
 */
import path from 'node:path';
import sharp from 'sharp';
import { decodeBmp24 } from './bmp.js';

const RASTER_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const BMP_EXT = new Set(['.bmp']);

export function supportedImageExts() {
  return ['.bmp', '.jpg', '.jpeg', '.png', '.webp'];
}

export function isRasterImagePath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return RASTER_EXT.has(ext) || BMP_EXT.has(ext);
}

/**
 * @param {Buffer} buf
 * @param {string} filePath used for format selection
 * @returns {Promise<{ width: number, height: number, bpp: number, rgb: Buffer, format: string }>}
 */
export async function decodeImageBuffer(buf, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (BMP_EXT.has(ext)) {
    const { width, height, bpp, rgb } = decodeBmp24(buf);
    return {
      width,
      height,
      bpp,
      rgb,
      format: 'bmp',
      hasAlpha: false,
      exifBytes: 0,
      exifOverLimit: false,
      skipSimilar: false,
    };
  }
  if (!RASTER_EXT.has(ext)) {
    throw new Error(`未対応の画像形式: ${ext || '(なし)'}`);
  }

  // Metadata first (EXIF size limit; matching ignores EXIF content)
  const meta = await sharp(buf, {
    failOn: 'error',
    limitInputPixels: 4096 * 4096,
  }).metadata();
  const exifLen = meta.exif ? meta.exif.length : 0;
  const MAX_EXIF = 64 * 1024;
  const exifOverLimit = exifLen > MAX_EXIF;
  const hasAlpha = Boolean(meta.hasAlpha);

  const { data, info } = await sharp(buf, {
    failOn: 'error',
    limitInputPixels: 4096 * 4096,
  })
    .removeAlpha()
    .toColorspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.channels < 3) {
    throw new Error(`チャンネル数が不足: ${info.channels}`);
  }
  if (info.width > 4096 || info.height > 4096) {
    throw new Error(`寸法が範囲外: ${info.width}x${info.height}`);
  }

  let rgb = data;
  if (info.channels > 3) {
    // Flatten to RGB (drop extra channels)
    rgb = Buffer.alloc(info.width * info.height * 3);
    for (let i = 0, j = 0; i < info.width * info.height; i++) {
      const s = i * info.channels;
      rgb[j++] = data[s];
      rgb[j++] = data[s + 1];
      rgb[j++] = data[s + 2];
    }
  }

  return {
    width: info.width,
    height: info.height,
    bpp: 24,
    rgb,
    format: ext.replace('.', ''),
    hasAlpha,
    exifBytes: exifLen,
    exifOverLimit,
    /** Similar matching skipped when alpha present or EXIF over limit */
    skipSimilar: hasAlpha || exifOverLimit,
  };
}

/**
 * Encode RGB buffer to JPEG / PNG / WebP for artificial fixtures.
 */
export async function encodeRaster(format, width, height, rgb) {
  const pipeline = sharp(rgb, {
    raw: { width, height, channels: 3 },
  });
  if (format === 'jpeg' || format === 'jpg') {
    return pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  }
  if (format === 'png') {
    return pipeline.png({ compressionLevel: 6 }).toBuffer();
  }
  if (format === 'webp') {
    // Lossless so artificial twins can match BMP/PNG pixel SHA in tests
    return pipeline.webp({ lossless: true, effort: 2 }).toBuffer();
  }
  throw new Error(`encode 未対応: ${format}`);
}
