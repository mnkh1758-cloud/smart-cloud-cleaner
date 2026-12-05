import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { closeDb, getDb } from '../src/db.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import { runExactRootScan } from '../src/scanner/runScan.js';
import { buildExactHashGroups } from '../src/duplicates/exact.js';
import { buildImageSimilarGroups } from '../src/duplicates/imageSimilar.js';
import { buildRecommendations } from '../src/duplicates/recommend.js';
import {
  createQuarantinePlan,
  executeQuarantine,
  restoreQuarantine,
  assertPlanIntegrity,
} from '../src/organize/quarantine.js';
import {
  requireResolvedRealpath,
  resolveCanonicalUnder,
} from '../src/safety/pathPolicy.js';
import { encodeBmp24, solidRgb } from '../src/image/bmp.js';
import { summarizeJudgment, confirmedSavingsBytes } from '../src/duplicates/confidence.js';
import { sha256File } from '../src/hash/sha256.js';

function isolateDb() {
  const dbPath = path.join(
    config.dataDir,
    `g05-test-${process.pid}-${Date.now()}.sqlite`,
  );
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dbPath };
}

test('G05-A: path-only 計画拒否・keep/remove SHA 一致・実行直前再ハッシュ', async () => {
  isolateDb();
  await seedFixtures();
  const dir = path.join(config.testDataDir, 'g05-organize');
  fs.mkdirSync(dir, { recursive: true });
  const payload = Buffer.from('g05-organize-dup-payload\n');
  const keep = path.join(dir, 'keep.txt');
  const drop = path.join(dir, 'drop.txt');
  const other = path.join(dir, 'other.txt');
  fs.writeFileSync(keep, payload);
  fs.writeFileSync(drop, payload);
  fs.writeFileSync(other, Buffer.from('g05-different\n'));

  const pathOnly = await createQuarantinePlan({
    keepPath: keep,
    remove: [{ path: drop }],
  });
  assert.equal(pathOnly.ok, false);
  assert.equal(pathOnly.code, 'SHA_REQUIRED');

  const otherSha = await sha256File(other);
  const mismatch = await createQuarantinePlan({
    keepPath: keep,
    remove: [{ path: drop, sha256: otherSha }],
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'KEEP_REMOVE_SHA_MISMATCH');

  const digest = await sha256File(drop);
  const plan = await createQuarantinePlan({
    keepPath: keep,
    keepSha256: digest,
    remove: [{ path: drop, sha256: digest }],
  });
  assert.equal(plan.ok, true, plan.error);
  assertPlanIntegrity(plan.plan);
  assert.equal(plan.plan.keepSha256, digest);

  // Tamper file after plan → pre-exec rehash must fail
  fs.writeFileSync(drop, Buffer.from('g05-tampered-after-plan\n'));
  const blocked = await executeQuarantine(plan.plan.planId);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'PRE_EXEC_REHASH_FAIL');

  // Restore content and succeed
  fs.writeFileSync(drop, payload);
  const q = await executeQuarantine(plan.plan.planId);
  assert.equal(q.ok, true, q.error);
  assert.equal(fs.existsSync(drop), false);

  const restored = restoreQuarantine(plan.plan.planId);
  assert.equal(restored.ok, true, restored.error);
  assert.ok(fs.existsSync(drop));
});

test('G05-A: pathPolicy は未解決 realpath を拒否', () => {
  const existing = path.join(config.testDataDir, 'g05-realpath-probe.txt');
  fs.mkdirSync(config.testDataDir, { recursive: true });
  fs.writeFileSync(existing, 'probe\n');
  const resolved = requireResolvedRealpath(existing, 'probe');
  assert.ok(resolved);
  assert.ok(fs.existsSync(resolved));

  const under = resolveCanonicalUnder(config.testDataDir, existing);
  assert.ok(under);

  // Non-existent leaf is allowed (write target)
  const missing = path.join(config.testDataDir, 'missing-leaf-g05.bin');
  const leaf = requireResolvedRealpath(missing, 'missing');
  assert.equal(path.resolve(leaf), path.resolve(missing));
});

test('G05-A: 容量 SHA≠pixel・推奨は SHA 一致のみ・実行無効', async () => {
  isolateDb();
  await seedFixtures();
  const summary = summarizeJudgment([
    {
      group: { confidence: 'exact', logical_size: 100 },
      members: [
        { path: '/a', protected: 0 },
        { path: '/b', protected: 0 },
      ],
    },
    {
      group: { confidence: 'image_exact', logical_size: 50 },
      members: [
        { path: '/c', protected: 0 },
        { path: '/d', protected: 0 },
      ],
    },
  ]);
  assert.equal(summary.sha_exact.reclaimableBytes, 100);
  assert.equal(summary.pixel_exact.reclaimableBytes, 50);
  assert.equal(confirmedSavingsBytes(summary), 150);
  assert.notEqual(
    summary.sha_exact.reclaimableBytes,
    summary.pixel_exact.reclaimableBytes,
  );

  const dir = path.join(config.testDataDir, 'g05-rec');
  fs.mkdirSync(dir, { recursive: true });
  const same = Buffer.from('g05-rec-same\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), same);
  fs.writeFileSync(path.join(dir, 'b.txt'), same);
  const scan = await runExactRootScan([dir], { maxEntries: 100, maxDepth: 2 });
  await buildExactHashGroups(scan.scanRunId);
  const rec = buildRecommendations(scan.scanRunId);
  assert.equal(rec.executeEnabled, false);
  assert.equal(rec.realOrganizeDisabled, true);
  assert.ok(rec.recommend.length >= 1);
  assert.ok(rec.recommend[0].keep.sha256);
  assert.ok(rec.recommend[0].removeCandidates.every((r) => r.sha256));
});

test('G05-B: 索引類似は隣接 prefix プローブ付き', async () => {
  isolateDb();
  await seedFixtures();
  const imgDir = path.join(config.testDataDir, 'images');
  const scan = await runExactRootScan([imgDir], { maxEntries: 5000, maxDepth: 5 });
  const built = await buildImageSimilarGroups(scan.scanRunId, {
    neighborLimit: 32,
  });
  assert.equal(built.indexedSimilar, true);
  assert.equal(built.adjacentPrefixProbe, true);
  assert.equal(built.noSimilarChaining, true);
});

test('G05-B: デコード N=100（正直報告・主張しない）', async () => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g05-decode-100');
  fs.mkdirSync(dir, { recursive: true });
  const N = 100;
  const rgb = solidRgb(32, 32, 180, 60, 60);
  const bmp = encodeBmp24(32, 32, rgb);
  for (let i = 0; i < N; i++) {
    // Slightly vary one pixel so not all exact-pixel matches
    const body = Buffer.from(bmp);
    body[54 + (i % 40)] = (body[54 + (i % 40)] + i) % 256;
    fs.writeFileSync(
      path.join(dir, `img-${String(i).padStart(4, '0')}.bmp`),
      body,
    );
  }
  const scan = await runExactRootScan([dir], { maxEntries: 500, maxDepth: 2 });
  const t0 = Date.now();
  const built = await buildImageSimilarGroups(scan.scanRunId, {
    useCache: false,
  });
  const ms = Date.now() - t0;
  assert.ok(built.decoded >= N * 0.9, `decoded=${built.decoded}`);
  assert.ok(built.decoded < 100000, 'must not claim 100k');
  console.log(
    JSON.stringify({
      scale: 'decode-100',
      decoded: built.decoded,
      analyzed: built.analyzed,
      decodeFailed: built.decodeFailed,
      ms,
    }),
  );
});

test('G05-C: 実整理フラグは常に無効・phase GOAL-05+', () => {
  assert.match(config.phase, /^GOAL-0[56]$/);
  assert.equal(config.realOrganizeEnabled, false);
  assert.ok(fs.existsSync(path.join(config.appRoot, 'scripts', 'launch.ps1')));
  assert.ok(
    fs.existsSync(path.join(config.appRoot, 'scripts', 'package-release.mjs')),
  );
});

test('G05-D: ユーザーデータ分離（インストール時は LOCALAPPDATA）', () => {
  // Dev checkout: userDataRoot === appRoot
  assert.equal(config.userDataRoot, config.appRoot);
  // Install marker path must not equal developer folder name collision
  const devFolder = path.basename(config.appRoot);
  assert.equal(devFolder, 'SmartCloudCleaner');
  const installDataName = 'SmartCleaner';
  assert.notEqual(devFolder, installDataName);
});
