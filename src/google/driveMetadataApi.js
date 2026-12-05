/**
 * Drive metadata.readonly API adapter (GOAL 06 LIVE C).
 * Reused by GoogleDriveProvider — mock or credential-backed.
 * Never downloads content. Never writes/deletes.
 */
import {
  DRIVE_METADATA_READONLY_SCOPE,
  FORBIDDEN_DRIVE_SCOPES,
  DriveApiError,
  DriveAuthExpiredError,
  DriveRateLimitError,
  MockGoogleDriveApi,
  defaultMockDriveFiles,
} from '../providers/mockGoogleDriveApi.js';

const LIST_FIELDS =
  'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,sha256Checksum,parents,modifiedTime,shortcutDetails)';

/** Drive file/folder ids are opaque alphanumerics (plus _-). */
export function sanitizeDriveFolderId(raw) {
  if (raw == null || raw === '') return null;
  const id = String(raw).trim();
  if (!id || id === 'root') return id === 'root' ? 'root' : null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    const err = new Error('フォルダ ID の形式が不正です');
    err.code = 'BAD_FOLDER_ID';
    err.status = 400;
    throw err;
  }
  return id;
}

/**
 * Credential-backed metadata client. Uses fetch when live; refuses content DL.
 */
export class DriveMetadataApi {
  /**
   * @param {object} [options]
   * @param {() => Promise<string|null>} [options.getAccessToken]
   * @param {string} [options.scope]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {boolean} [options.mock=false]
   * @param {MockGoogleDriveApi} [options.mockApi]
   */
  constructor(options = {}) {
    this.getAccessToken = options.getAccessToken || (async () => null);
    this.scope = options.scope || DRIVE_METADATA_READONLY_SCOPE;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.mock = options.mock === true;
    this.mockApi =
      options.mockApi ||
      new MockGoogleDriveApi({
        connected: false,
        scope: this.scope,
        files: defaultMockDriveFiles(),
      });
    this._listCallCount = 0;
  }

  get preferredScope() {
    return DRIVE_METADATA_READONLY_SCOPE;
  }

  assertsReadOnlyScope() {
    if (this.scope !== DRIVE_METADATA_READONLY_SCOPE) {
      throw new DriveApiError(
        `許可されていないスコープです: ${this.scope}`,
        'FORBIDDEN_SCOPE',
        403,
      );
    }
    for (const bad of FORBIDDEN_DRIVE_SCOPES) {
      if (this.scope === bad) {
        throw new DriveApiError(
          '書き込み／削除スコープは拒否されます',
          'FORBIDDEN_SCOPE',
          403,
        );
      }
    }
    return true;
  }

  async getConnectionStatus() {
    if (this.mock) {
      return this.mockApi.getConnectionStatus();
    }
    const token = await this.getAccessToken();
    if (!token) {
      return {
        connected: false,
        status: 'unconnected',
        mock: false,
        scope: this.scope,
        labelJa: '未接続',
      };
    }
    return {
      connected: true,
      status: 'connected',
      mock: false,
      scope: this.scope,
      labelJa: '接続済み',
    };
  }

  setConnected(connected) {
    if (this.mock) this.mockApi.setConnected(connected);
  }

  /**
   * files.list metadata only.
   */
  async listFiles(params = {}) {
    this.assertsReadOnlyScope();
    this._listCallCount += 1;
    if (this.mock) {
      return this.mockApi.listFiles(params);
    }

    const token = await this.getAccessToken();
    if (!token) {
      throw new DriveApiError('Googleドライブに未接続です', 'UNCONNECTED', 401);
    }
    if (!this.fetchImpl) {
      throw new DriveApiError(
        'fetch が利用できません',
        'FETCH_UNAVAILABLE',
        500,
      );
    }

    const pageSize = Math.max(1, Math.min(Number(params.pageSize) || 100, 1000));
    const folderId = sanitizeDriveFolderId(params.folderId);
    // Folder-scoped list only — never broad unscoped crawl unless folderId omitted intentionally.
    // When folderId is set, restrict to direct children of that folder.
    let q = 'trashed=false';
    if (folderId && folderId !== 'root') {
      q = `'${folderId}' in parents and trashed=false`;
    } else if (folderId === 'root') {
      q = `'root' in parents and trashed=false`;
    }
    const qs = new URLSearchParams({
      pageSize: String(pageSize),
      fields: LIST_FIELDS,
      spaces: 'drive',
      q,
      supportsAllDrives: 'false',
    });
    if (params.pageToken) qs.set('pageToken', String(params.pageToken));

    const url = `https://www.googleapis.com/drive/v3/files?${qs.toString()}`;
    // Never log Authorization / token
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });

    if (res.status === 401) throw new DriveAuthExpiredError();
    if (res.status === 429) throw new DriveRateLimitError();
    if (!res.ok) {
      throw new DriveApiError(
        `Drive API エラー: HTTP ${res.status}`,
        'DRIVE_API_ERROR',
        res.status,
      );
    }
    const body = await res.json();
    return {
      files: Array.isArray(body.files) ? body.files : [],
      nextPageToken: body.nextPageToken || undefined,
      incompleteSearch: Boolean(body.incompleteSearch),
    };
  }

  /** Hard refuse — metadata.readonly must never hydrate bytes. */
  async downloadContent(_fileId) {
    throw new DriveApiError(
      'メタデータ専用のため内容ダウンロードはしません（クラウド専用の無断取得を拒否）',
      'CONTENT_DOWNLOAD_FORBIDDEN',
      403,
    );
  }

  async getMedia(fileId) {
    return this.downloadContent(fileId);
  }

  /** Refuse write / delete mutations. */
  async createFile() {
    throw new DriveApiError('書き込みは拒否されます', 'WRITE_FORBIDDEN', 403);
  }

  async deleteFile() {
    throw new DriveApiError('削除は拒否されます', 'DELETE_FORBIDDEN', 403);
  }

  async updateFile() {
    throw new DriveApiError('更新は拒否されます', 'WRITE_FORBIDDEN', 403);
  }
}

/**
 * Build a mock-connected DriveMetadataApi for surveys / UI demos.
 */
export function createMockConnectedDriveApi(options = {}) {
  const mockApi = new MockGoogleDriveApi({
    connected: true,
    scope: DRIVE_METADATA_READONLY_SCOPE,
    files: options.files || defaultMockDriveFiles(),
    pageSize: options.pageSize || 100,
  });
  return new DriveMetadataApi({
    mock: true,
    mockApi,
    scope: DRIVE_METADATA_READONLY_SCOPE,
  });
}

export {
  DRIVE_METADATA_READONLY_SCOPE,
  DriveApiError,
  DriveAuthExpiredError,
  DriveRateLimitError,
};
