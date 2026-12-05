import crypto from 'node:crypto';
import fs from 'node:fs';
import { assertContentReadAllowed } from '../safety/pathPolicy.js';

/**
 * SHA-256 of a file. Hard-gated to dedicated test data only.
 * Never use on real OneDrive paths in SCC-01.
 */
export async function sha256File(filePath) {
  // pathPolicy refuses gdrive: / online cloud URLs; keep hard gate here too.
  if (String(filePath || '').startsWith('gdrive:')) {
    throw new Error('Googleドライブの SHA-256 内容取得は拒否します');
  }
  const abs = assertContentReadAllowed(filePath);
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(abs);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function sha256AllowedForPath(filePath) {
  try {
    assertContentReadAllowed(filePath);
    return true;
  } catch {
    return false;
  }
}
