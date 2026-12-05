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
import { encodeRaster } from '../image/decode.js';

/**
 * Create dedicated duplicate + artificial image + mock-web fixtures under testdata/ only.
 */
export async function seedFixtures() {
  ensureAppDirs();
  const root = assertWritablePath(config.testDataDir, 'testdata');
  const dupDir = path.join(root, 'duplicates');
  const imgDir = path.join(root, 'images');
  const mockDir = path.join(root, 'mock-web');
  const mockAssets = path.join(mockDir, 'assets');
  fs.mkdirSync(dupDir, { recursive: true });
  fs.mkdirSync(imgDir, { recursive: true });
  fs.mkdirSync(mockAssets, { recursive: true });

  const payload = Buffer.from('GOAL01 fixture payload v1\n', 'utf8');
  const other = Buffer.from('GOAL01 different payload\n', 'utf8');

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

  // Artificial images (no personal photos)
  const red = solidRgb(64, 64, 220, 40, 40);
  const redNear = Buffer.from(red);
  redNear[0] = 200;
  redNear[1] = 30;
  redNear[2] = 30;
  const blue = solidRgb(64, 64, 40, 80, 220);
  const check = checkerRgb(64, 64, 8, [240, 240, 240], [20, 20, 20]);
  const checkNear = Buffer.from(check);
  checkNear[(10 * 64 + 10) * 3] = 180;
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

  const bmpImages = [
    ['red_a.bmp', encodeBmp24(64, 64, red)],
    ['red_b.bmp', encodeBmp24(64, 64, red)],
    ['red_near.bmp', encodeBmp24(64, 64, redNear)],
    ['blue.bmp', encodeBmp24(64, 64, blue)],
    ['check_a.bmp', encodeBmp24(64, 64, check)],
    ['check_near.bmp', encodeBmp24(64, 64, checkNear)],
    ['stripes_h.bmp', encodeBmp24(64, 64, stripesH)],
    ['stripes_v.bmp', encodeBmp24(64, 64, stripesV)],
  ];

  for (const [rel, buf] of bmpImages) {
    fs.writeFileSync(path.join(imgDir, rel), buf);
  }

  // JPEG / PNG / WebP twins of the same red RGB (exact pixel after decode)
  const redJpeg = await encodeRaster('jpeg', 64, 64, red);
  const redPng = await encodeRaster('png', 64, 64, red);
  const redWebp = await encodeRaster('webp', 64, 64, red);
  const redNearJpeg = await encodeRaster('jpeg', 64, 64, redNear);
  const bluePng = await encodeRaster('png', 64, 64, blue);
  const blueWebp = await encodeRaster('webp', 64, 64, blue);

  const rasterImages = [
    ['red_a.jpg', redJpeg],
    ['red_twin.png', redPng],
    ['red_twin.webp', redWebp],
    ['red_near.jpg', redNearJpeg],
    ['blue.png', bluePng],
    ['blue.webp', blueWebp],
  ];
  for (const [rel, buf] of rasterImages) {
    fs.writeFileSync(path.join(imgDir, rel), buf);
  }

  // Mock web project (artificial only — not real HP)
  const logoPng = await encodeRaster('png', 32, 32, solidRgb(32, 32, 30, 144, 255));
  const heroJpg = await encodeRaster('jpeg', 48, 32, solidRgb(48, 32, 255, 180, 40));
  const bgWebp = await encodeRaster('webp', 40, 40, solidRgb(40, 40, 240, 240, 245));
  const unusedPng = await encodeRaster('png', 16, 16, solidRgb(16, 16, 90, 90, 90));

  fs.writeFileSync(path.join(mockAssets, 'logo.png'), logoPng);
  fs.writeFileSync(path.join(mockAssets, 'hero.jpg'), heroJpg);
  fs.writeFileSync(path.join(mockAssets, 'bg.webp'), bgWebp);
  fs.writeFileSync(path.join(mockAssets, 'unused.png'), unusedPng);

  fs.writeFileSync(
    path.join(mockDir, 'style.css'),
    `/* mock-web fixture — not a real homepage */
body { background: url("./assets/bg.webp") no-repeat; }
.logo { content: url('./assets/logo.png'); }
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(mockDir, 'index.html'),
    `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <title>Mock Web Fixture</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <img src="assets/logo.png" alt="logo" />
  <img src="./assets/hero.jpg" alt="hero" />
  <!-- unused.png is intentionally not referenced -->
</body>
</html>
`,
    'utf8',
  );

  return {
    root: dupDir,
    imageRoot: imgDir,
    mockWebRoot: mockDir,
    files: files.map(([rel]) => path.join(dupDir, rel)),
    images: [...bmpImages, ...rasterImages].map(([rel]) =>
      path.join(imgDir, rel),
    ),
    mockAssets: {
      logo: path.join(mockAssets, 'logo.png'),
      hero: path.join(mockAssets, 'hero.jpg'),
      bg: path.join(mockAssets, 'bg.webp'),
      unused: path.join(mockAssets, 'unused.png'),
    },
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const r = await seedFixtures();
  console.log(JSON.stringify(r, null, 2));
}
