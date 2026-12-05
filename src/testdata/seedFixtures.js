import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { assertWritablePath, ensureAppDirs } from '../safety/pathPolicy.js';

/**
 * Create dedicated duplicate fixtures under testdata/ only.
 */
export function seedFixtures() {
  ensureAppDirs();
  const root = assertWritablePath(config.testDataDir, 'testdata');
  const dupDir = path.join(root, 'duplicates');
  fs.mkdirSync(dupDir, { recursive: true });

  const payload = Buffer.from('SCC-01 fixture payload v1\n', 'utf8');
  const other = Buffer.from('SCC-01 different payload\n', 'utf8');

  const files = [
    ['photo.jpg', payload],
    ['photo (1).jpg', payload],
    ['photo（2）.jpg', payload],
    ['photo - コピー.jpg', payload],
    ['unique.txt', other],
    ['nested/a/readme.txt', Buffer.from('nested-a\n')],
    ['nested/b/readme.txt', Buffer.from('nested-a\n')],
  ];

  for (const [rel, buf] of files) {
    const abs = path.join(dupDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
  }

  return { root: dupDir, files: files.map(([rel]) => path.join(dupDir, rel)) };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const r = seedFixtures();
  console.log(JSON.stringify(r, null, 2));
}
