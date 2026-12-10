/**
 * Shared read-only grouping for the easy results screen.
 * Windows scan engine stays as-is. Mobile apps follow this contract.
 * Similar pairs are not merged into chains. Similar bytes are not deletable.
 */
import { hammingHex64 } from '../src/image/ahash.js';
import { normalizeFilename } from '../src/normalize/filename.js';

export const AHASH_THRESHOLD = 5;
export const DIM_TOLERANCE = 0.1;
export const NEIGHBOR_LIMIT = 32;
export const LARGE_BYTES = 50 * 1024 * 1024;

function shaOk(value) {
  const s = String(value || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(s) ? s : null;
}

function hash16(value) {
  const s = String(value || '').trim().toLowerCase();
  return /^[0-9a-f]{16}$/.test(s) ? s : null;
}

function knownSize(value) {
  return Number.isFinite(value) && value >= 0 ? Number(value) : null;
}

function dimsCompatible(a, b) {
  if (!a.width || !a.height || !b.width || !b.height) return false;
  const wr = Math.abs(a.width - b.width) / Math.max(a.width, b.width);
  const hr = Math.abs(a.height - b.height) / Math.max(a.height, b.height);
  return wr <= DIM_TOLERANCE && hr <= DIM_TOLERANCE;
}

function neighborKeys(file) {
  const prefix = file.ahash.slice(0, 4);
  const last = parseInt(prefix[3], 16);
  const keys = [`${file.colorBucket}|${prefix}`];
  if (last > 0) keys.push(`${file.colorBucket}|${prefix.slice(0, 3)}${(last - 1).toString(16)}`);
  if (last < 15) keys.push(`${file.colorBucket}|${prefix.slice(0, 3)}${(last + 1).toString(16)}`);
  return keys;
}

/**
 * @param {object[]} files
 */
export function groupFindings(files) {
  const unreadable = [];
  const usable = [];
  for (const raw of Array.isArray(files) ? files : []) {
    const name = String(raw?.name ?? '');
    const item = {
      id: String(raw?.id ?? ''),
      name,
      size: knownSize(raw?.size),
      sha256: shaOk(raw?.sha256),
      ahash: hash16(raw?.ahash),
      colorBucket: raw?.colorBucket == null ? null : String(raw.colorBucket),
      width: Number.isFinite(raw?.width) && raw.width > 0 ? Number(raw.width) : null,
      height: Number.isFinite(raw?.height) && raw.height > 0 ? Number(raw.height) : null,
      pixelSha256: shaOk(raw?.pixelSha256),
      readable: raw?.readable !== false,
      copySuspect: normalizeFilename(name).copy_suspect,
      kind: raw?.kind === 'video' ? 'video' : raw?.kind === 'image' ? 'image' : 'file',
    };
    if (!item.readable) unreadable.push({ id: item.id, name: item.name });
    else usable.push(item);
  }

  const exact = [];
  const bySha = new Map();
  for (const file of usable) {
    if (!file.sha256) continue;
    if (!bySha.has(file.sha256)) bySha.set(file.sha256, []);
    bySha.get(file.sha256).push(file);
  }
  for (const [sha, members] of bySha) {
    if (members.length < 2) continue;
    const keep = [...members].sort(
      (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'),
    )[0];
    const known = members.every((m) => m.size != null);
    exact.push({
      sha256: sha,
      keepId: keep.id,
      memberIds: members.map((m) => m.id),
      theoreticalExtraBytes: known ? members.reduce((sum, m) => sum + m.size, 0) - keep.size : null,
      copySuspect: members.some((m) => m.copySuspect),
    });
  }

  const visual = [];
  const byPixel = new Map();
  for (const file of usable) {
    if (!file.pixelSha256) continue;
    if (!byPixel.has(file.pixelSha256)) byPixel.set(file.pixelSha256, []);
    byPixel.get(file.pixelSha256).push(file);
  }
  for (const [pixel, members] of byPixel) {
    if (members.length < 2) continue;
    const shas = new Set(members.map((m) => m.sha256).filter(Boolean));
    if (shas.size === 1 && members.every((m) => m.sha256)) continue;
    const known = members.every((m) => m.size != null);
    visual.push({
      pixelSha256: pixel,
      memberIds: members.map((m) => m.id),
      referenceBytes: known ? members.reduce((sum, m) => sum + m.size, 0) - Math.max(...members.map((m) => m.size)) : null,
    });
  }

  const buckets = new Map();
  const indexed = [];
  for (const file of usable) {
    if (!file.ahash || file.colorBucket == null || !file.width || !file.height) continue;
    indexed.push(file);
    for (const key of neighborKeys(file)) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(file);
    }
  }
  const similar = [];
  const seen = new Set();
  for (const file of indexed) {
    const cand = new Map();
    for (const key of neighborKeys(file)) {
      for (const other of buckets.get(key) || []) {
        if (other.id <= file.id) continue;
        cand.set(other.id, other);
      }
    }
    const sorted = [...cand.values()].sort(
      (a, b) => hammingHex64(file.ahash, a.ahash) - hammingHex64(file.ahash, b.ahash) || a.id.localeCompare(b.id, 'en'),
    );
    let compared = 0;
    for (const other of sorted) {
      if (compared >= NEIGHBOR_LIMIT) break;
      compared += 1;
      if (file.sha256 && other.sha256 && file.sha256 === other.sha256) continue;
      if (file.pixelSha256 && other.pixelSha256 && file.pixelSha256 === other.pixelSha256) continue;
      if (!dimsCompatible(file, other)) continue;
      const distance = hammingHex64(file.ahash, other.ahash);
      if (distance > AHASH_THRESHOLD) continue;
      const pairKey = `${file.id}:${other.id}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      similar.push({ a: file.id, b: other.id, distance });
    }
  }

  const large = usable
    .filter((file) => file.size != null && (file.kind === 'video' || file.size >= LARGE_BYTES))
    .sort((a, b) => b.size - a.size)
    .slice(0, 8)
    .map((file) => ({ id: file.id, name: file.name, size: file.size, kind: file.kind }));

  return { exact, visual, similar, large, unreadable };
}
