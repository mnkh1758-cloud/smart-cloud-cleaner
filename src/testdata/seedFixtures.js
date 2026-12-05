import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { assertWritablePath, ensureAppDirs } from '../safety/pathPolicy.js';
import {
  checkerRgb,
  encodeBmp24,
  solidRgb,
} from '../image/bmp.js';

/**
 * Create dedicated duplicate + artificial image fixtures under testdata/ only.
 */
export function seedFixtures() {
  ensureAppDirs();
  const root = assertWritablePath(config.testDataDir, 'testdata');
  const dupDir = path.join(root, 'duplicates');
  const imgDir = path.join(root, 'images');
  fs.mkdirSync(dupDir, { recursive: true });
  fs.mkdirSync(imgDir, { recursive: true });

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

  // SCC-02 artificial BMPs only (no personal photos)
  const red = solidRgb(64, 64, 220, 40, 40);
  const redNear = Buffer.from(red);
  // Change a few corner pixels — same color bucket, different pixel SHA
  redNear[0] = 200;
  redNear[1] = 30;
  redNear[2] = 30;
  const blue = solidRgb(64, 64, 40, 80, 220);
  const check = checkerRgb(64, 64, 8, [240, 240, 240], [20, 20, 20]);
  const checkNear = Buffer.from(check);
  checkNear[(10 * 64 + 10) * 3] = 180;
  // Horizontal vs vertical stripes — far aHash (distinct structure)
  const stripesH = Buffer.alloc(64 * 64 * 3);
  const stripesV = Buffer.alloc(64 * 64 * 3);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 3;
      const onH = y % 16 < 8 ? 240 : 20;
      const onV = x % 16 < 8 ? 240 : 20;
      stripesH[i] = stripesH[i + 1] = stripesH[i + 2] = onH;
      stripesV[i] = stripesV[i + 1] = stripesV[i + 2] = onV;
    }
  }

  const images = [
    ['red_a.bmp', encodeBmp24(64, 64, red)],
    ['red_b.bmp', encodeBmp24(64, 64, red)], // exact pixel twin
    ['red_near.bmp', encodeBmp24(64, 64, redNear)], // similar (same color bucket)
    ['blue.bmp', encodeBmp24(64, 64, blue)], // distinct hue bucket
    ['check_a.bmp', encodeBmp24(64, 64, check)],
    ['check_near.bmp', encodeBmp24(64, 64, checkNear)],
    ['stripes_h.bmp', encodeBmp24(64, 64, stripesH)],
    ['stripes_v.bmp', encodeBmp24(64, 64, stripesV)],
  ];

  for (const [rel, buf] of images) {
    fs.writeFileSync(path.join(imgDir, rel), buf);
  }

  return {
    root: dupDir,
    imageRoot: imgDir,
    files: files.map(([rel]) => path.join(dupDir, rel)),
    images: images.map(([rel]) => path.join(imgDir, rel)),
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const r = seedFixtures();
  console.log(JSON.stringify(r, null, 2));
}
