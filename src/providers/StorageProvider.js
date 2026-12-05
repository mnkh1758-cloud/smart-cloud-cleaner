/**
 * Abstract storage provider.
 * Concrete providers must never delete/move/rename/upload in SCC-01 / GOAL 06.
 *
 * Design note (SCC-01-I / GOAL 06-C):
 * - OneDriveProvider: cloud sync root metadata
 * - LocalFolderProvider: arbitrary local folder / dedicated testdata
 * - GoogleDriveProvider: read-only Drive metadata via mock API
 *   (prefer drive.metadata.readonly; no write/delete; no content download)
 * Future UI folder picker should select a root and pass it to LocalFolderProvider
 * without coupling to OneDrive-specific APIs.
 */

export class StorageProvider {
  /** @returns {string} */
  get id() {
    throw new Error('not implemented');
  }

  /** @returns {string} */
  get displayName() {
    throw new Error('not implemented');
  }

  /** Detect root path if available */
  detectRoot() {
    throw new Error('not implemented');
  }

  /**
   * Enumerate metadata only. Must not read file contents.
   * @param {object} options
   * @param {(entry: object) => void} onEntry
   * @param {(progress: object) => void} [onProgress]
   */
  async enumerateMetadata(_options, _onEntry, _onProgress) {
    throw new Error('not implemented');
  }
}
