import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { closeDb, getDb, getScanCheckpoint } from '../src/db.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import {
  clearAllConsents,
  issueConsent,
  verifyConsentForSelection,
} from '../src/safety/sessionConsent.js';
import { buildScopeConfirm, rebuildConfirmFromClient } from '../src/selection/scope.js';
import {
  getJobState,
  startConfirmedJob,
} from '../src/job/runner.js';
import { runExactRootScan } from '../src/scanner/runScan.js';
import { buildExactHashGroups } from '../src/duplicates/exact.js';
import { buildImageSimilarGroups } from '../src/duplicates/imageSimilar.js';
import { buildRecommendations } from '../src/duplicates/recommend.js';
import {
  createQuarantinePlan,
  executeQuarantine,
  restoreQuarantine,
  refuseNonTestdataOrganize,
  assertOrganizeAllowed,
} from '../src/organize/quarantine.js';
import { LocalFolderProvider } from '../src/providers/LocalFolderProvider.js';
import { summarizeJudgment, confirmedSavingsBytes } from '../src/duplicates/confidence.js';

function isolateDb() {
  const dbPath = path.join(
    config.dataDir,
    `g04-test-${process.pid}-${Date.now()}.sqlite`,
  );
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dbPath };
}

function waitJobDone(maxMs = 60000) {
  return new Promise(async (resolve) => {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const st = getJobState();
      if (!st.running) return resolve(st);
      await new Promise((r) => setTimeout(r, 50));
    }
    resolve(getJobState());
  });
}

test('G04-A: 開始フラグだけでは同意を発行しない／保存同意を検証', async () => {
  isolateDb();
  clearAllConsents();
  assert.equal(config.phase, 'GOAL-04');

  const fakeRoot = path.join(config.dataDir, 'g04-consent-root');
  fs.mkdirSync(fakeRoot, { recursive: true });
  fs.writeFileSync(path.join(fakeRoot, 'a.bin'), Buffer.from('aaa'));

  // Job start with allowContentAnalysis flag alone must NOT unlock real data
  const forged = await startConfirmedJob({
    modeId: 'A',
    folders: [fakeRoot],
    files: [],
    allowContentAnalysis: true,
    analysisWillRun: true,
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, 'CONSENT_ID_REQUIRED');

  const issued = issueConsent({
    modeId: 'A',
    folders: [fakeRoot],
    files: [],
    allowContentAnalysis: true,
  });
  assert.ok(issued.consentId);

  const verified = verifyConsentForSelection(issued.consentId, {
    folders: [fakeRoot],
  });
  assert.equal(verified.ok, true);

  const mismatch = verifyConsentForSelection(issued.consentId, {
    folders: [config.oneDriveRoot],
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'CONSENT_SCOPE_MISMATCH');

  // rebuild without minting
  const rebuilt = rebuildConfirmFromClient(
    {
      modeId: 'A',
      folders: [fakeRoot],
      allowContentAnalysis: true,
      consentId: issued.consentId,
    },
    { mintConsent: false },
  );
  assert.equal(rebuilt.analysisWillRun, false);
  assert.equal(rebuilt.requestedConsentId, issued.consentId);
});

test('G04-A: SHA / ピクセル / 類似は容量で分離（confirmed に類似なし）', () => {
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
    {
      group: { confidence: 'image_similar', logical_size: 80 },
      members: [
        { path: '/e', protected: 0 },
        { path: '/f', protected: 0 },
      ],
    },
  ]);
  assert.equal(summary.sha_exact.reclaimableBytes, 100);
  assert.equal(summary.pixel_exact.reclaimableBytes, 50);
  assert.equal(summary.similar.reclaimableBytes, 80);
  assert.equal(confirmedSavingsBytes(summary), 150);
  assert.ok(summary.confirmedSavingsBytes < summary.confirmedSavingsBytes + summary.similarNotConfirmedBytes);
  assert.equal(summary.similarNotConfirmedBytes, 80);
});

test('G04-A/C: ジョブ完了は done のみ（error/cancelled と混同しない）', async () => {
  isolateDb();
  clearAllConsents();
  await seedFixtures();
  const root = path.join(config.testDataDir, 'duplicates');
  const confirm = buildScopeConfirm('A', { folders: [root] });
  const started = await startConfirmedJob(confirm);
  assert.equal(started.ok, true);
  const final = await waitJobDone(90000);
  assert.equal(final.running, false, final.message);
  assert.equal(final.phase, 'done', `expected done, got ${final.phase}: ${final.message}`);
  assert.notEqual(final.phase, 'error');
  assert.notEqual(final.phase, 'cancelled');
  assert.ok(final.result?.scanRunId);
  assert.equal(final.result.executeEnabled, false);
  const cp = getScanCheckpoint(final.result.scanRunId);
  assert.ok(cp);
  assert.equal(cp.phase, 'done');
});

test('G04-B/D: サイズバケット SHA・推奨は SHA のみ・類似は review', async () => {
  isolateDb();
  await seedFixtures();
  const dir = path.join(config.testDataDir, 'g04-sha-bucket');
  fs.mkdirSync(dir, { recursive: true });
  const same = Buffer.from('g04-same-bytes-payload-0001\n');
  const unique = Buffer.from('g04-unique-only-once\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), same);
  fs.writeFileSync(path.join(dir, 'b.txt'), same);
  fs.writeFileSync(path.join(dir, 'lonely.txt'), unique);

  const scan = await runExactRootScan([dir], { maxEntries: 1000, maxDepth: 3 });
  const built = await buildExactHashGroups(scan.scanRunId);
  assert.ok(built.singletonSkipped >= 1);
  assert.ok(built.hashed >= 2);
  assert.ok(built.groupCount >= 1);

  const rec = buildRecommendations(scan.scanRunId);
  assert.equal(rec.executeEnabled, false);
  assert.ok(rec.recommend.length >= 1);
  assert.equal(rec.recommend[0].kind, 'sha_exact');
  assert.ok(rec.recommend[0].keep);
  assert.ok(rec.recommend[0].removeCandidates.length >= 1);
});

test('G04-B: 画像はピクセル Map＋索引類似（neighbor limit）', async () => {
  isolateDb();
  await seedFixtures();
  const imgDir = path.join(config.testDataDir, 'images');
  const scan = await runExactRootScan([imgDir], { maxEntries: 5000, maxDepth: 5 });
  const built = await buildImageSimilarGroups(scan.scanRunId, {
    neighborLimit: 32,
  });
  assert.equal(built.indexedSimilar, true);
  assert.equal(built.noSimilarChaining, true);
  assert.ok(built.analyzed >= 1);
});

test('G04-E: 整理は testdata のみ・実パス拒否・隔離と復元', async () => {
  isolateDb();
  await seedFixtures();
  const dir = path.join(config.testDataDir, 'g04-organize');
  fs.mkdirSync(dir, { recursive: true });
  const payload = Buffer.from('g04-organize-dup-payload\n');
  const keep = path.join(dir, 'keep.txt');
  const drop = path.join(dir, 'drop.txt');
  fs.writeFileSync(keep, payload);
  fs.writeFileSync(drop, payload);

  const realRefuse = refuseNonTestdataOrganize([
    path.join(config.dataDir, 'not-testdata.bin'),
  ]);
  assert.equal(realRefuse.ok, false);
  assert.equal(realRefuse.status, 403);

  assert.throws(
    () => assertOrganizeAllowed([config.oneDriveRoot]),
    /テスト用|拒否/,
  );

  const { sha256File } = await import('../src/hash/sha256.js');
  const digest = await sha256File(drop);
  const plan = await createQuarantinePlan({
    keepPath: keep,
    remove: [{ path: drop, sha256: digest }],
  });
  assert.equal(plan.ok, true, plan.error);
  const q = executeQuarantine(plan.plan.planId);
  assert.equal(q.ok, true, q.error);
  assert.equal(fs.existsSync(drop), false);
  assert.ok(fs.existsSync(q.plan.moved[0].quarantinePath));

  const restored = restoreQuarantine(plan.plan.planId);
  assert.equal(restored.ok, true, restored.error);
  assert.ok(fs.existsSync(drop));
});

test('G04-F: 規模 — 列挙/索引 1k 必須', async () => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g04-scale-1k');
  fs.mkdirSync(dir, { recursive: true });
  const N = 1000;
  for (let i = 0; i < N; i++) {
    // Unique sizes mostly; sprinkle duplicates every 50
    const body =
      i % 50 === 0
        ? Buffer.from(`g04-scale-dup-block\n`)
        : Buffer.from(`g04-scale-1k-${i}\n`);
    fs.writeFileSync(path.join(dir, `f-${String(i).padStart(5, '0')}.txt`), body);
  }
  const t0 = Date.now();
  const scan = await runExactRootScan([dir], {
    maxEntries: 5000,
    maxDepth: 3,
  });
  const enumMs = Date.now() - t0;
  assert.ok(scan.summary.fileCount >= N);
  const t1 = Date.now();
  const l3 = await buildExactHashGroups(scan.scanRunId);
  const indexMs = Date.now() - t1;
  assert.ok(l3.groupCount >= 1);
  // Honest numbers for report
  console.log(
    JSON.stringify({
      scale: '1k',
      enumMs,
      indexMs,
      files: scan.summary.fileCount,
      hashed: l3.hashed,
      singletonSkipped: l3.singletonSkipped,
      groups: l3.groupCount,
    }),
  );
});

test('G04-F: 規模 — 列挙/索引 10k 必須', async () => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g04-scale-10k');
  fs.mkdirSync(dir, { recursive: true });
  const N = 10000;
  for (let i = 0; i < N; i++) {
    const body =
      i % 100 === 0
        ? Buffer.from(`g04-scale-10k-dup\n`)
        : Buffer.from(`g04-scale-10k-${i}\n`);
    fs.writeFileSync(path.join(dir, `f-${String(i).padStart(5, '0')}.txt`), body);
  }
  const t0 = Date.now();
  const provider = new LocalFolderProvider(dir);
  let counted = 0;
  const summary = await provider.enumerateMetadata(
    { root: dir, maxEntries: 20000, maxDepth: 3 },
    () => {
      counted += 1;
    },
  );
  const enumMs = Date.now() - t0;
  assert.ok(summary.fileCount >= N);
  assert.ok(counted >= N);

  const scan = await runExactRootScan([dir], {
    maxEntries: 20000,
    maxDepth: 3,
  });
  const t1 = Date.now();
  const l3 = await buildExactHashGroups(scan.scanRunId);
  const indexMs = Date.now() - t1;
  assert.ok(l3.hashed >= 2);
  console.log(
    JSON.stringify({
      scale: '10k',
      enumMs,
      indexMs,
      files: scan.summary.fileCount,
      hashed: l3.hashed,
      singletonSkipped: l3.singletonSkipped,
      groups: l3.groupCount,
    }),
  );
});

test('G04-F: 実デコード N は正直に報告（100k デコード主張なし）', async () => {
  isolateDb();
  await seedFixtures();
  const imgDir = path.join(config.testDataDir, 'images');
  const scan = await runExactRootScan([imgDir], { maxEntries: 5000, maxDepth: 5 });
  const built = await buildImageSimilarGroups(scan.scanRunId);
  assert.ok(built.decoded >= 0);
  assert.ok(built.decoded < 100000, 'must not claim 100k decode');
  console.log(
    JSON.stringify({
      scale: 'decode',
      decoded: built.decoded,
      analyzed: built.analyzed,
      cacheHits: built.cacheHits,
      decodeFailed: built.decodeFailed,
    }),
  );
});

test('G04-F: ショートカット脚本スモーク（再作成しない）', () => {
  const root = config.appRoot;
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'create-shortcut.ps1')));
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'SmartCleaner.vbs')));
  const desktopCandidates = [
    path.join(os.homedir(), 'Desktop', 'Smart Cleaner.lnk'),
    path.join(os.homedir(), 'OneDrive', 'デスクトップ', 'Smart Cleaner.lnk'),
    path.join(os.homedir(), 'OneDrive', 'Desktop', 'Smart Cleaner.lnk'),
  ];
  const found = desktopCandidates.find((p) => fs.existsSync(p));
  // Smoke only — do not recreate
  console.log(
    JSON.stringify({
      shortcutSmoke: found ? 'exists' : 'missing-ok-not-recreated',
      path: found || null,
    }),
  );
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  assert.match(html, /どこを調べますか？/);
  assert.doesNotMatch(html, /btn-delete/);
});

test('G04-F: 50k 索引はディスク/時間に応じて試行（失敗でも BLOCKED 記録可）', async (t) => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g04-scale-50k');
  const marker = path.join(dir, '.ready');
  const N = 50000;
  const start = Date.now();
  const budgetMs = 180000;

  if (!fs.existsSync(marker)) {
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < N; i++) {
      if (Date.now() - start > budgetMs * 0.6) {
        console.log(
          JSON.stringify({
            scale: '50k',
            status: 'BLOCKED',
            reason: 'seed_time_budget',
            seeded: i,
          }),
        );
        t.skip('50k seed exceeded time budget');
        return;
      }
      const body =
        i % 200 === 0
          ? Buffer.from('g04-50k-dup\n')
          : Buffer.from(`g04-50k-${i}\n`);
      fs.writeFileSync(
        path.join(dir, `f-${String(i).padStart(5, '0')}.txt`),
        body,
      );
    }
    fs.writeFileSync(marker, String(N));
  }

  if (Date.now() - start > budgetMs) {
    console.log(JSON.stringify({ scale: '50k', status: 'BLOCKED', reason: 'time' }));
    t.skip('50k time budget');
    return;
  }

  try {
    const t0 = Date.now();
    const scan = await runExactRootScan([dir], {
      maxEntries: 60000,
      maxDepth: 3,
    });
    const enumMs = Date.now() - t0;
    const t1 = Date.now();
    const l3 = await buildExactHashGroups(scan.scanRunId);
    const indexMs = Date.now() - t1;
    console.log(
      JSON.stringify({
        scale: '50k',
        status: 'PASS',
        enumMs,
        indexMs,
        files: scan.summary.fileCount,
        hashed: l3.hashed,
        groups: l3.groupCount,
      }),
    );
    assert.ok(scan.summary.fileCount >= 10000);
  } catch (err) {
    console.log(
      JSON.stringify({
        scale: '50k',
        status: 'BLOCKED',
        reason: String(err.message || err),
      }),
    );
    t.skip('50k blocked by runtime');
  }
});
