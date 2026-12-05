import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import {
  AUTO_SCAN_ON_START,
  assertContentReadAllowed,
  assertImageAnalysisAllowed,
  assertWritablePath,
  classifyScanRoot,
} from '../src/safety/pathPolicy.js';
import { runCriticalSafetyProbes } from '../src/safety/criticalSafety.js';
import { analyzeImageFile } from '../src/image/analyze.js';
import { hammingHex64 } from '../src/image/ahash.js';
import { runTestDataScan } from '../src/scanner/runScan.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroups,
} from '../src/duplicates/imageSimilar.js';

test('R1-A: 起動時自動調査フラグはオフ', () => {
  assert.equal(AUTO_SCAN_ON_START, false);
});

test('R1-B/C/D/E: 重大安全プローブ一括 PASS（固定trueなし）', () => {
  const probe = runCriticalSafetyProbes();
  assert.equal(probe.allPass, true, JSON.stringify(probe.results, null, 2));
  assert.equal(probe.checklist.E_localhostOnly, true);
  assert.equal(probe.checklist.B_destructiveActionsBlocked, true);
  assert.equal(probe.checklist.C_onedriveContentAndImageGated, true);
  assert.equal(probe.checklist.D_writeRootsLimited, true);
  // Checklist must mirror probe results (not hardcoded)
  for (const r of probe.results) {
    const key = {
      A: 'A_noAutoScanOnStart',
      B: 'B_destructiveActionsBlocked',
      C: 'C_onedriveContentAndImageGated',
      D: 'D_writeRootsLimited',
      E: 'E_localhostOnly',
      F: 'F_pathCanonicalAndDb',
    }[r.id];
    assert.ok(key, `unknown probe id ${r.id}`);
    assert.equal(probe.checklist[key], r.ok);
  }
  assert.throws(() =>
    assertWritablePath(path.join(config.oneDriveRoot, 'no-write.txt')),
  );
  assert.throws(() =>
    assertContentReadAllowed(path.join(config.oneDriveRoot, 'secret.jpg')),
  );
  assert.throws(() =>
    assertImageAnalysisAllowed(path.join(config.oneDriveRoot, 'secret.bmp')),
  );
  assert.equal(classifyScanRoot(config.oneDriveRoot).contentHashAllowed, false);
});

test('SCC-02 / G01-C: 人工画像解析・類似グループ（BMP+JPEG/PNG/WebP）', async () => {
  const seeded = await seedFixtures();
  assert.ok(seeded.images.length >= 10);
  for (const img of seeded.images) {
    assert.ok(fs.existsSync(img));
    assert.doesNotThrow(() => assertImageAnalysisAllowed(img));
  }

  const byName = (suffix) => seeded.images.find((p) => p.endsWith(suffix));
  const redA = await analyzeImageFile(byName('red_a.bmp'));
  const redB = await analyzeImageFile(byName('red_b.bmp'));
  const redNear = await analyzeImageFile(byName('red_near.bmp'));
  const blue = await analyzeImageFile(byName('blue.bmp'));
  const stripesH = await analyzeImageFile(byName('stripes_h.bmp'));
  const stripesV = await analyzeImageFile(byName('stripes_v.bmp'));
  const redPng = await analyzeImageFile(byName('red_twin.png'));
  const redWebp = await analyzeImageFile(byName('red_twin.webp'));
  const redJpeg = await analyzeImageFile(byName('red_a.jpg'));

  assert.equal(redA.width, 64);
  assert.equal(redA.pixelSha256, redB.pixelSha256);
  assert.equal(redA.ahash, redB.ahash);
  assert.equal(redA.colorBucket, redNear.colorBucket);
  assert.notEqual(redA.pixelSha256, redNear.pixelSha256);
  assert.notEqual(redA.colorBucket, blue.colorBucket);
  assert.ok(hammingHex64(stripesH.ahash, stripesV.ahash) > 5);

  // Lossless PNG/WebP share pixel SHA with BMP red
  assert.equal(redA.pixelSha256, redPng.pixelSha256);
  assert.equal(redA.pixelSha256, redWebp.pixelSha256);
  // JPEG is lossy — same color bucket, may differ in pixel SHA
  assert.equal(redJpeg.colorBucket, redA.colorBucket);

  assert.rejects(() =>
    analyzeImageFile(path.join(config.oneDriveRoot, 'must-not-open.bmp')),
  );

  const result = await runTestDataScan({ maxEntries: 5000, maxDepth: 20 });
  const built = await buildImageSimilarGroups(result.scanRunId);
  assert.ok(built.analyzed >= 10);
  assert.ok(built.groupCount >= 1);
  const groups = listImageSimilarGroups(result.scanRunId);
  assert.ok(groups.some((g) => g.member_count >= 2));
  assert.ok(
    groups.some(
      (g) => g.confidence === 'image_exact' || g.confidence === 'image_similar',
    ),
  );

  const membersOf = (pred) =>
    groups.filter((g) => g.members.some((m) => pred(m.path)));
  const redGroups = membersOf((p) => /red_/.test(p));
  assert.ok(redGroups.some((g) => g.member_count >= 2));
  const stripePairs = groups.filter(
    (g) =>
      g.members.some((m) => m.path.endsWith('stripes_h.bmp')) &&
      g.members.some((m) => m.path.endsWith('stripes_v.bmp')),
  );
  assert.equal(stripePairs.length, 0);
});
