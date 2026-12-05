/**
 * Average hash (aHash) over RGB pixels — pure JS, no deps.
 * Returns 16-char hex (64 bits).
 */

function grayAt(rgb, width, x, y) {
  const i = (y * width + x) * 3;
  return (rgb[i] * 299 + rgb[i + 1] * 587 + rgb[i + 2] * 114) / 1000;
}

/** Box-sample RGB into 8x8 grayscale. */
export function sample8x8(rgb, width, height) {
  const out = new Float64Array(64);
  for (let ty = 0; ty < 8; ty++) {
    for (let tx = 0; tx < 8; tx++) {
      const x0 = Math.floor((tx * width) / 8);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / 8));
      const y0 = Math.floor((ty * height) / 8);
      const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / 8));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          sum += grayAt(rgb, width, x, y);
          n += 1;
        }
      }
      out[ty * 8 + tx] = n ? sum / n : 0;
    }
  }
  return out;
}

export function aHashFromRgb(rgb, width, height) {
  const samples = sample8x8(rgb, width, height);
  let avg = 0;
  for (let i = 0; i < 64; i++) avg += samples[i];
  avg /= 64;

  let bits = 0n;
  for (let i = 0; i < 64; i++) {
    if (samples[i] >= avg) bits |= 1n << BigInt(63 - i);
  }
  return bits.toString(16).padStart(16, '0');
}

/**
 * Coarse mean-color bucket (8 levels per channel).
 * Prevents solid-color images of different hues from matching via flat aHash.
 */
export function meanColorBucket(rgb) {
  const n = Math.floor(rgb.length / 3);
  if (n <= 0) return '000';
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    r += rgb[i * 3];
    g += rgb[i * 3 + 1];
    b += rgb[i * 3 + 2];
  }
  const q = (v) => Math.min(7, Math.floor(v / n / 32));
  return `${q(r)}${q(g)}${q(b)}`;
}

/** Combined fingerprint for similar matching. */
export function imageFingerprint(rgb, width, height) {
  return {
    ahash: aHashFromRgb(rgb, width, height),
    colorBucket: meanColorBucket(rgb),
  };
}

export function hammingHex64(a, b) {
  const x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  let v = x;
  while (v > 0n) {
    n += Number(v & 1n);
    v >>= 1n;
  }
  return n;
}
