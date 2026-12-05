import crypto from 'node:crypto';
import fs from 'node:fs';
import { assertContentReadAllowed } from '../safety/pathPolicy.js';
import { withStableFileIdentity } from '../safety/fileIdentity.js';

/**
 * SHA-256 of a file. Hard-gated to dedicated test data / consented paths.
 * Before/after identity check refuses mid-read swaps.
 * Never use on real OneDrive paths without consent.
 */
export async function sha256File(filePath) {
  // pathPolicy refuses gdrive: / online cloud URLs; keep hard gate here too.
  if (String(filePath || '').startsWith('gdrive:')) {
    throw new Error('Googleドライブの SHA-256 内容取得は拒否します');
  }
  const abs = assertContentReadAllowed(filePath);
  return withStableFileIdentity(abs, (stablePath) =>
    new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(stablePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex')));
    }),
  );
}

export function sha256AllowedForPath(filePath) {
  try {
    assertContentReadAllowed(filePath);
    return true;
  } catch {
    return false;
  }
}
