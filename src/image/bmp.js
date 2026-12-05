/**
 * Minimal 24-bit uncompressed BMP encode/decode (no external deps).
 * Used only for dedicated artificial fixtures under testdata/.
 */

function rowStride(width) {
  return (width * 3 + 3) & ~3;
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|Buffer} rgb top-left origin, length width*height*3
 */
export function encodeBmp24(width, height, rgb) {
  const stride = rowStride(width);
  const pixelBytes = stride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize, 0);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14); // DIB size
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bpp
  buf.writeUInt32LE(0, 30); // BI_RGB
  buf.writeUInt32LE(pixelBytes, 34);

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    const destRow = 54 + y * stride;
    for (let x = 0; x < width; x++) {
      const si = (srcY * width + x) * 3;
      const di = destRow + x * 3;
      buf[di] = rgb[si + 2]; // B
      buf[di + 1] = rgb[si + 1]; // G
      buf[di + 2] = rgb[si]; // R
    }
  }
  return buf;
}

/**
 * @returns {{ width: number, height: number, bpp: number, rgb: Buffer }}
 */
export function decodeBmp24(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 54 || buf.toString('ascii', 0, 2) !== 'BM') {
    throw new Error('BMP ではありません');
  }
  const offset = buf.readUInt32LE(10);
  const dib = buf.readUInt32LE(14);
  if (dib < 40) throw new Error('未対応の BMP ヘッダ');
  const width = buf.readInt32LE(18);
  let height = buf.readInt32LE(22);
  const bottomUp = height > 0;
  height = Math.abs(height);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  if (bpp !== 24 || compression !== 0) {
    throw new Error(`未対応 BMP: bpp=${bpp} compression=${compression}`);
  }
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) {
    throw new Error(`BMP 寸法が範囲外: ${width}x${height}`);
  }

  const stride = rowStride(width);
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const fileY = bottomUp ? height - 1 - y : y;
    const srcRow = offset + fileY * stride;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * 3;
      const di = (y * width + x) * 3;
      rgb[di] = buf[si + 2];
      rgb[di + 1] = buf[si + 1];
      rgb[di + 2] = buf[si];
    }
  }
  return { width, height, bpp, rgb };
}

/** Fill RGB buffer with a solid color. */
export function solidRgb(width, height, r, g, b) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
  }
  return rgb;
}

/** Checkerboard RGB (blockSize in pixels). */
export function checkerRgb(width, height, blockSize, c1, c2) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const use1 =
        (Math.floor(x / blockSize) + Math.floor(y / blockSize)) % 2 === 0;
      const c = use1 ? c1 : c2;
      const i = (y * width + x) * 3;
      rgb[i] = c[0];
      rgb[i + 1] = c[1];
      rgb[i + 2] = c[2];
    }
  }
  return rgb;
}
