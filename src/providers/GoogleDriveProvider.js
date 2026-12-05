import { StorageProvider } from './StorageProvider.js';
import {
  DRIVE_METADATA_READONLY_SCOPE,
  MockGoogleDriveApi,
  DriveApiError,
} from './mockGoogleDriveApi.js';

const NATIVE_GOOGLE_MIME = /^application\/vnd\.google-apps\./;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

/**
 * Read-only Google Drive StorageProvider (GOAL 06 LIVE C).
 * Accepts MockGoogleDriveApi or DriveMetadataApi.
 * Prefer drive.metadata.readonly. Never write/delete. Never download content
 * for image-similar when cloud-only.
 */
export class GoogleDriveProvider extends StorageProvider {
  /**
   * @param {object|null} [api] MockGoogleDriveApi | DriveMetadataApi
   */
  constructor(api = null) {
    super();
    this.api = api || new MockGoogleDriveApi({ connected: false });
  }

  get id() {
    return 'google_drive';
  }

  get displayName() {
    return 'Googleドライブ';
  }

  get preferredScope() {
    return DRIVE_METADATA_READONLY_SCOPE;
  }

  detectRoot() {
    const status = this.api.getConnectionStatus?.() || {
      connected: false,
      status: 'unconnected',
      labelJa: '未接続',
      mock: true,
      scope: this.preferredScope,
    };
    // getConnectionStatus may be sync (mock) or we already resolved it
    const resolved =
      typeof status.then === 'function'
        ? { connected: false, status: 'unconnected', labelJa: '未接続', mock: true, scope: this.preferredScope }
        : status;
    return {
      path: null,
      exists: resolved.connected === true,
      fromEnv: false,
      connected: resolved.connected === true,
      status: resolved.status,
      labelJa: resolved.labelJa || (resolved.connected ? '接続済み' : '未接続'),
      mock: resolved.mock !== false,
      scope: resolved.scope || this.preferredScope,
    };
  }

  /** Async status for DriveMetadataApi (credential-backed). */
  async detectRootAsync() {
    const status = await Promise.resolve(this.api.getConnectionStatus());
    return {
      path: null,
      exists: status.connected === true,
      fromEnv: false,
      connected: status.connected === true,
      status: status.status,
      labelJa: status.labelJa || (status.connected ? '接続済み' : '未接続'),
      mock: status.mock !== false,
      scope: status.scope || this.preferredScope,
    };
  }

  /**
   * Map a Drive API file resource to the common metadata entry shape.
   * @param {object} file
   */
  mapDriveFile(file) {
    const mimeType = String(file.mimeType || '');
    const isDir = mimeType === FOLDER_MIME;
    const isShortcut = mimeType === SHORTCUT_MIME;
    const isNative =
      NATIVE_GOOGLE_MIME.test(mimeType) && !isDir && !isShortcut;
    const sizeRaw = file.size;
    const logicalSize =
      sizeRaw == null || sizeRaw === ''
        ? null
        : Number(sizeRaw);
    const sha256 =
      typeof file.sha256Checksum === 'string' && file.sha256Checksum
        ? String(file.sha256Checksum).toLowerCase()
        : null;
    const md5 =
      typeof file.md5Checksum === 'string' && file.md5Checksum
        ? String(file.md5Checksum).toLowerCase()
        : null;

    // Prefer SHA-256 when present; never invent a cross-algo digest.
    let checksumAlgo = null;
    let checksum = null;
    if (sha256) {
      checksumAlgo = 'sha256';
      checksum = sha256;
    } else if (md5) {
      checksumAlgo = 'md5';
      checksum = md5;
    }

    const parent =
      Array.isArray(file.parents) && file.parents.length
        ? file.parents[0]
        : 'root';
    const virtualPath = `gdrive:${file.id}/${file.name || 'unnamed'}`;

    return {
      path: virtualPath,
      name: file.name || 'unnamed',
      parentPath: `gdrive:${parent}`,
      isDir,
      logicalSize: Number.isFinite(logicalSize) ? logicalSize : null,
      onDiskSize: null,
      mtimeMs: file.modifiedTime
        ? Date.parse(file.modifiedTime) || null
        : null,
      attrRaw: null,
      // Drive API metadata is cloud-side; treat as online_only (no local hydrate)
      locality: isDir ? 'local' : 'online_only',
      reparse: false,
      recallOnDataAccess: false,
      error: null,
      provider: 'google_drive',
      remoteId: file.id,
      mimeType,
      isNativeGoogleDoc: isNative,
      isShortcut,
      shortcutTargetId: file.shortcutDetails?.targetId || null,
      checksumAlgo,
      checksum,
      // Expose both so callers can refuse MD5↔SHA mixing explicitly
      md5Checksum: md5,
      sha256Checksum: sha256,
    };
  }

  /**
   * Metadata-only enumeration via mock paginated list.
   * Does not download file bytes.
   */
  async enumerateMetadata(options = {}, onEntry, onProgress) {
    this.api.assertsReadOnlyScope();
    const maxEntries = options.maxEntries ?? 50000;
    const pageSize = options.pageSize ?? this.api.pageSize;
    const folderId = options.folderId || null;

    let total = 0;
    let fileCount = 0;
    let dirCount = 0;
    let localCount = 0;
    let onlineOnlyCount = 0;
    let unknownCount = 0;
    let errorCount = 0;
    let skippedContentCount = 0;
    let nativeDocCount = 0;
    let shortcutCount = 0;
    let checksumAbsentCount = 0;
    let pageToken = null;
    let pages = 0;
    let truncated = false;
    let complete = true;

    try {
      do {
        const page = await this.api.listFiles({ pageToken, pageSize, folderId });
        pages += 1;
        for (const raw of page.files || []) {
          if (total >= maxEntries) {
            truncated = true;
            complete = false;
            break;
          }
          const entry = this.mapDriveFile(raw);
          if (entry.isDir) {
            dirCount += 1;
            localCount += 1;
          } else {
            fileCount += 1;
            if (entry.locality === 'online_only') {
              onlineOnlyCount += 1;
              skippedContentCount += 1;
            } else if (entry.locality === 'unknown') {
              unknownCount += 1;
              skippedContentCount += 1;
            } else {
              localCount += 1;
            }
            if (entry.isNativeGoogleDoc) nativeDocCount += 1;
            if (entry.isShortcut) shortcutCount += 1;
            if (!entry.isDir && !entry.checksum) checksumAbsentCount += 1;
          }
          onEntry(entry);
          total += 1;
        }
        if (truncated) break;
        pageToken = page.nextPageToken || null;
        if (onProgress) {
          onProgress({
            total,
            fileCount,
            dirCount,
            localCount,
            onlineOnlyCount,
            unknownCount,
            errorCount,
            skippedContentCount,
            pages,
            nativeDocCount,
            shortcutCount,
            checksumAbsentCount,
          });
        }
      } while (pageToken);
    } catch (err) {
      errorCount += 1;
      complete = false;
      if (
        err instanceof DriveApiError &&
        (err.code === 'UNCONNECTED' || err.code === 'AUTH_EXPIRED')
      ) {
        throw err;
      }
      if (err instanceof DriveApiError && err.code === 'RATE_LIMIT') {
        throw err;
      }
      throw err;
    }

    return {
      root: folderId ? `gdrive:${folderId}` : 'gdrive:root',
      folderId: folderId || null,
      total,
      fileCount,
      dirCount,
      localCount,
      onlineOnlyCount,
      unknownCount,
      errorCount,
      skippedContentCount,
      truncated,
      complete: complete && !truncated,
      pages,
      nativeDocCount,
      shortcutCount,
      checksumAbsentCount,
      provider: this.id,
      scope: this.preferredScope,
    };
  }

  /**
   * Hard refuse content download — cloud-only image-similar must not hydrate.
   */
  async readContentForImageSimilar(_remoteId) {
    return this.api.downloadContent(_remoteId);
  }
}
