/**
 * Win32 attribute helpers that do NOT open file contents.
 * Uses kernel32 via koffi (no PowerShell JSON round-trip).
 */

import koffi from 'koffi';

export const ATTR = {
  READONLY: 0x1,
  HIDDEN: 0x2,
  SYSTEM: 0x4,
  DIRECTORY: 0x10,
  ARCHIVE: 0x20,
  NORMAL: 0x80,
  TEMPORARY: 0x100,
  REPARSE_POINT: 0x400,
  COMPRESSED: 0x800,
  OFFLINE: 0x1000,
  NOT_CONTENT_INDEXED: 0x2000,
  ENCRYPTED: 0x4000,
  INTEGRITY_STREAM: 0x8000,
  NO_SCRUB_DATA: 0x20000,
  RECALL_ON_OPEN: 0x40000,
  PINNED: 0x80000,
  UNPINNED: 0x100000,
  RECALL_ON_DATA_ACCESS: 0x400000,
};

const INVALID_ATTR = 0xffffffff;
const INVALID_SIZE = 0xffffffff;

const kernel32 = koffi.load('kernel32.dll');
const GetFileAttributesW = kernel32.func('uint32 __stdcall GetFileAttributesW(str16 lpFileName)');
const GetCompressedFileSizeW = kernel32.func(
  'uint32 __stdcall GetCompressedFileSizeW(str16 lpFileName, _Out_ uint32 *lpFileSizeHigh)',
);
const GetLastError = kernel32.func('uint32 __stdcall GetLastError()');

export function decodeFlags(raw) {
  return {
    raw,
    isDirectory: (raw & ATTR.DIRECTORY) !== 0,
    reparse: (raw & ATTR.REPARSE_POINT) !== 0,
    offline: (raw & ATTR.OFFLINE) !== 0,
    pinned: (raw & ATTR.PINNED) !== 0,
    unpinned: (raw & ATTR.UNPINNED) !== 0,
    recallOnOpen: (raw & ATTR.RECALL_ON_OPEN) !== 0,
    recallOnDataAccess: (raw & ATTR.RECALL_ON_DATA_ACCESS) !== 0,
  };
}

/**
 * Classify locality without opening content.
 * SCC-01-C: stronger composite signals.
 * @returns {'local'|'online_only'|'unknown'}
 */
export function classifyLocality({ raw, logicalSize, onDiskSize }) {
  if (raw === null || raw === undefined || raw === INVALID_ATTR) return 'unknown';
  const flags = decodeFlags(raw);

  // Explicit cloud-recall / offline signals
  if (flags.recallOnDataAccess || flags.recallOnOpen) return 'online_only';
  if (flags.offline) return 'online_only';

  // null size is unknown — never coerce null→0 for locality math
  const hasLogical =
    logicalSize != null &&
    typeof logicalSize === 'number' &&
    Number.isFinite(logicalSize);
  const hasDisk =
    onDiskSize != null &&
    typeof onDiskSize === 'number' &&
    Number.isFinite(onDiskSize);

  // Classic Files On-Demand: logical > 0 but nothing on disk
  if (hasLogical && hasDisk && logicalSize > 0 && onDiskSize === 0) {
    return 'online_only';
  }

  // Sparse / partial placeholder: reparse+unpinned and on-disk much smaller than logical
  if (
    hasLogical &&
    hasDisk &&
    logicalSize > 4096 &&
    onDiskSize >= 0 &&
    onDiskSize < logicalSize &&
    onDiskSize / logicalSize < 0.05 &&
    (flags.reparse || flags.unpinned)
  ) {
    return 'online_only';
  }

  // Attribute ok but on-disk size unknown while reparse+unpinned → treat as unknown (do not hash)
  if (!hasDisk && (flags.reparse || flags.unpinned) && !flags.pinned) {
    return 'unknown';
  }

  return 'local';
}

function probeOneNative(filePath) {
  const raw = GetFileAttributesW(filePath);
  let win32Error = 0;
  let attr = raw;
  if (raw === INVALID_ATTR) {
    win32Error = GetLastError();
    attr = null;
  }

  const high = [0];
  const low = GetCompressedFileSizeW(filePath, high);
  let onDiskSize = null;
  if (low !== INVALID_SIZE || high[0] !== 0) {
    if (low === INVALID_SIZE && high[0] === 0) {
      onDiskSize = null;
    } else {
      onDiskSize = high[0] * 2 ** 32 + low;
    }
  }

  return {
    path: filePath,
    raw: attr,
    onDiskSize,
    win32Error,
    flags: attr != null ? decodeFlags(attr) : null,
  };
}

/**
 * Probe attributes for many paths. Does not read file contents.
 */
export function probePaths(paths) {
  return paths.map((p) => {
    try {
      return probeOneNative(p);
    } catch (err) {
      return {
        path: p,
        raw: null,
        onDiskSize: null,
        win32Error: 0,
        flags: null,
        error: String(err.message || err),
      };
    }
  });
}

export function probeOne(filePath) {
  return probePaths([filePath])[0];
}
