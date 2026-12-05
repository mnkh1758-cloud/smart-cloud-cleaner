/**
 * Thumbnail serving (GOAL 03-E).
 * Prefer scanRunId + fileId binding; absolute path only if under testdata / consent.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { assertImageAnalysisAllowed } from '../safety/pathPolicy.js';
import { withStableFileIdentity } from '../safety/fileIdentity.js';
import { isSupportedImagePath } from '../image/analyze.js';
import { getDb } from '../db.js';
import { criticalSafetyAllowsAnalysis } from '../safety/analysisGate.js';

const MAX_EDGE = 480;

/**
 * Resolve thumb from session/file ids (preferred).
 */
export function resolveThumbByIds(scanRunId, fileId) {
  if (!criticalSafetyAllowsAnalysis()) {
    throw new Error('重大安全チェック未通過のため画像を表示できません');
  }
  const sid = Number(scanRunId);
  const fid = Number(fileId);
  if (!sid || !fid) throw new Error('scanRunId と fileId が必要です');
  const row = getDb()
    .prepare(
      `SELECT id, path, scan_run_id, locality FROM files
       WHERE id = ? AND scan_run_id = ? AND is_dir = 0`,
    )
    .get(fid, sid);
  if (!row) throw new Error('ファイルが見つかりません');
  if (row.locality === 'online_only') {
    throw new Error('オンライン専用ファイルは表示しません');
  }
  return resolveThumbPath(row.path);
}

/**
 * Resolve a safe image path (testdata or active consent scope).
 */
export function resolveThumbPath(raw) {
  if (String(raw || '').startsWith('gdrive:')) {
    throw new Error('Googleドライブのサムネイル取得（内容DL）はしません');
  }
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
  return encodeThumb(abs);
}

export async function buildThumbBufferByIds(scanRunId, fileId) {
  const abs = resolveThumbByIds(scanRunId, fileId);
  return encodeThumb(abs);
}

async function encodeThumb(abs) {
  return withStableFileIdentity(abs, async (stablePath) => {
    const ext = path.extname(stablePath).toLowerCase();
    if (ext === '.bmp') {
      const { decodeImageBuffer } = await import('../image/decode.js');
      const buf = fs.readFileSync(stablePath);
      const { width, height, rgb } = await decodeImageBuffer(buf, stablePath);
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
    return sharp(stablePath, { failOn: 'error', limitInputPixels: 4096 * 4096 })
      .rotate()
      .resize({
        width: MAX_EDGE,
        height: MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
  });
}
