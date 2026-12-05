/**
 * Mock Google Drive API client (GOAL 06-C).
 * Metadata-only; preferred scope is drive.metadata.readonly.
 * No real OAuth, no write/delete, no content download.
 */

export const DRIVE_METADATA_READONLY_SCOPE =
  'https://www.googleapis.com/auth/drive.metadata.readonly';

/** Scopes that must never be requested by this mock / provider. */
export const FORBIDDEN_DRIVE_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.scripts',
]);

export class DriveApiError extends Error {
  constructor(message, code = 'DRIVE_API_ERROR', status = 500) {
    super(message);
    this.name = 'DriveApiError';
    this.code = code;
    this.status = status;
  }
}

export class DriveAuthExpiredError extends DriveApiError {
  constructor(message = '認証の有効期限が切れました（モック）') {
    super(message, 'AUTH_EXPIRED', 401);
    this.name = 'DriveAuthExpiredError';
  }
}

export class DriveRateLimitError extends DriveApiError {
  constructor(message = 'リクエスト制限に達しました（モック）') {
    super(message, 'RATE_LIMIT', 429);
    this.name = 'DriveRateLimitError';
  }
}

/**
 * Built-in sample catalog for unit tests / UI mock.
 * Includes binary files, native Docs, shortcuts, and checksum-absent rows.
 */
export function defaultMockDriveFiles() {
  return [
    {
      id: 'bin-photo-1',
      name: 'vacation.jpg',
      mimeType: 'image/jpeg',
      size: '204800',
      md5Checksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      sha256Checksum: '1111111111111111111111111111111111111111111111111111111111111111',
      parents: ['root'],
      modifiedTime: '2024-01-10T00:00:00.000Z',
    },
    {
      id: 'bin-photo-2',
      name: 'vacation (1).jpg',
      mimeType: 'image/jpeg',
      size: '204800',
      md5Checksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      sha256Checksum: '1111111111111111111111111111111111111111111111111111111111111111',
      parents: ['root'],
      modifiedTime: '2024-01-11T00:00:00.000Z',
    },
    {
      id: 'bin-doc-pdf',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: '4096',
      md5Checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      // sha256 intentionally absent → 未確認 for SHA path
      parents: ['folder-a'],
      modifiedTime: '2024-02-01T00:00:00.000Z',
    },
    {
      id: 'native-doc-1',
      name: '企画メモ',
      mimeType: 'application/vnd.google-apps.document',
      // native Docs: no size / no checksum
      parents: ['root'],
      modifiedTime: '2024-03-01T00:00:00.000Z',
    },
    {
      id: 'native-sheet-1',
      name: '予算表',
      mimeType: 'application/vnd.google-apps.spreadsheet',
      parents: ['root'],
      modifiedTime: '2024-03-02T00:00:00.000Z',
    },
    {
      id: 'shortcut-1',
      name: 'shortcut-to-photo',
      mimeType: 'application/vnd.google-apps.shortcut',
      shortcutDetails: {
        targetId: 'bin-photo-1',
        targetMimeType: 'image/jpeg',
      },
      parents: ['root'],
      modifiedTime: '2024-04-01T00:00:00.000Z',
    },
    {
      id: 'folder-a',
      name: 'アルバム',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
      modifiedTime: '2024-01-01T00:00:00.000Z',
    },
    {
      id: 'bin-no-hash',
      name: 'cloud-only.bin',
      mimeType: 'application/octet-stream',
      size: '1024',
      // no md5 / sha256
      parents: ['root'],
      modifiedTime: '2024-05-01T00:00:00.000Z',
    },
  ];
}

/**
 * In-memory mock of Drive files.list + auth/rate-limit error paths.
 */
export class MockGoogleDriveApi {
  /**
   * @param {object} [options]
   * @param {boolean} [options.connected=false]
   * @param {boolean} [options.authExpired=false]
   * @param {boolean} [options.rateLimited=false]
   * @param {number} [options.pageSize=100]
   * @param {object[]} [options.files]
   * @param {string} [options.scope]
   */
  constructor(options = {}) {
    this.connected = options.connected === true;
    this.authExpired = options.authExpired === true;
    this.rateLimited = options.rateLimited === true;
    this.pageSize = Math.max(1, Number(options.pageSize) || 100);
    this.files = Array.isArray(options.files)
      ? options.files.map((f) => ({ ...f }))
      : defaultMockDriveFiles();
    this.scope = options.scope || DRIVE_METADATA_READONLY_SCOPE;
    this._listCallCount = 0;
  }

  /** @returns {string} */
  get preferredScope() {
    return DRIVE_METADATA_READONLY_SCOPE;
  }

  /** True when scope is metadata.readonly and not a write scope. */
  assertsReadOnlyScope() {
    if (this.scope !== DRIVE_METADATA_READONLY_SCOPE) {
      throw new DriveApiError(
        `許可されていないスコープです: ${this.scope}`,
        'FORBIDDEN_SCOPE',
        403,
      );
    }
    for (const bad of FORBIDDEN_DRIVE_SCOPES) {
      // Exact match only (metadata.readonly contains the substring "drive")
      if (this.scope === bad || String(this.scope).includes('drive.write')) {
        throw new DriveApiError(
          '書き込み／削除スコープは拒否されます',
          'FORBIDDEN_SCOPE',
          403,
        );
      }
    }
    return true;
  }

  /**
   * Connection label for JP UI.
   * @returns {{ connected: boolean, status: string, mock: true, scope: string, labelJa: string }}
   */
  getConnectionStatus() {
    if (!this.connected) {
      return {
        connected: false,
        status: 'unconnected',
        mock: true,
        scope: this.scope,
        labelJa: '未接続',
      };
    }
    if (this.authExpired) {
      return {
        connected: false,
        status: 'auth_expired',
        mock: true,
        scope: this.scope,
        labelJa: '未接続',
      };
    }
    return {
      connected: true,
      status: 'mock_connected',
      mock: true,
      scope: this.scope,
      labelJa: 'モック接続',
    };
  }

  setConnected(connected) {
    this.connected = Boolean(connected);
  }

  setAuthExpired(expired) {
    this.authExpired = Boolean(expired);
  }

  setRateLimited(limited) {
    this.rateLimited = Boolean(limited);
  }

  /**
   * Paginated files.list mock.
   * @param {{ pageToken?: string|null, pageSize?: number }} [params]
   */
  async listFiles(params = {}) {
    this.assertsReadOnlyScope();
    this._listCallCount += 1;

    if (!this.connected) {
      throw new DriveApiError('Googleドライブに未接続です', 'UNCONNECTED', 401);
    }
    if (this.authExpired) {
      throw new DriveAuthExpiredError();
    }
    if (this.rateLimited) {
      throw new DriveRateLimitError();
    }

    const pageSize = Math.max(
      1,
      Math.min(Number(params.pageSize) || this.pageSize, this.pageSize),
    );
    const start = params.pageToken
      ? Number.parseInt(String(params.pageToken), 10) || 0
      : 0;
    if (start < 0 || start > this.files.length) {
      throw new DriveApiError('不正な pageToken です', 'BAD_PAGE_TOKEN', 400);
    }

    let pool = this.files;
    if (params.folderId) {
      const folderId = String(params.folderId);
      pool = this.files.filter((f) => {
        const parents = Array.isArray(f.parents) ? f.parents : [];
        return parents.includes(folderId);
      });
    }
    const slice = pool.slice(start, start + pageSize);
    const next = start + pageSize;
    return {
      files: slice,
      nextPageToken: next < pool.length ? String(next) : undefined,
      incompleteSearch: false,
    };
  }

  /**
   * Content download is intentionally unavailable (cloud-only / metadata scope).
   * Image-similar must never hydrate Drive bytes via this client.
   */
  async downloadContent(_fileId) {
    throw new DriveApiError(
      'メタデータ専用のため内容ダウンロードはしません（クラウド専用の無断取得を拒否）',
      'CONTENT_DOWNLOAD_FORBIDDEN',
      403,
    );
  }

  /** Alias refused for image-similar pipelines. */
  async getMedia(_fileId) {
    return this.downloadContent(_fileId);
  }
}
