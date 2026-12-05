/**
 * Abstract storage provider.
 * Concrete providers must never delete/move/rename/upload in Phase 1.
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
