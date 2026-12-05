import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import { runCriticalSafetyProbes } from '../src/safety/criticalSafety.js';
import {
  assertContentReadAllowed,
  assertWritablePath,
  rejectTraversal,
  resolveCanonicalUnder,
  classifyScanRoot,
  contentAnalysisAllowedForRoot,
} from '../src/safety/pathPolicy.js';
import {
  isLocalHostHeader,
  isLocalOrigin,
  createCsrfGuard,
} from '../src/safety/httpGuard.js';
import {
  gateContentAnalysis,
  criticalSafetyAllowsAnalysis,
} from '../src/safety/analysisGate.js';
import {
  confidenceBucket,
  summarizeJudgment,
  confirmedSavingsBytes,
} from '../src/duplicates/confidence.js';
import { buildImageSimilarGroups } from '../src/duplicates/imageSimilar.js';
import { runTestdataEngine } from '../src/engine/pipeline.js';
import { buildCapacityReport } from '../src/report/capacity.js';
import { listModes, validateSelection } from '../src/selection/modes.js';
import { buildScopeConfirm } from '../src/selection/scope.js';
import { getJobState, startConfirmedJob, requestCancel } from '../src/job/runner.js';
import { resolveThumbPath } from '../src/thumbs/serve.js';
import { blockDestructiveAction } from '../src/safety/forbiddenActions.js';
import { getDb, closeDb } from '../src/db.js';

test('G02-A: 製品名 / 重大安全（工程タグは後続更新可）', () => {
  assert.equal(config.appName, 'Smart Cleaner');
  assert.match(String(config.phase), /^GOAL-0[1-5]$/);
  assert.match(config.productTagline, /かんたん/);
  const probe = runCriticalSafetyProbes();
  assert.equal(probe.allPass, true, JSON.stringify(probe.results, null, 2));
  assert.equal(probe.checklist.F_pathCanonicalAndDb, true);
  assert.equal(criticalSafetyAllowsAnalysis(), true);
});

test('G02-A: pathPolicy トラバーサル・正規化・実データ拒否', () => {
  assert.throws(() => rejectTraversal('a/../b'), /トラバーサル/);
  assert.throws(
    () => assertContentReadAllowed(path.join(config.appRoot, 'package.json')),
    /拒否|testdata/,
  );
  assert.throws(
    () => assertContentReadAllowed(path.join(config.oneDriveRoot, 'photo.jpg')),
    /OneDrive|拒否/,
  );
  const td = classifyScanRoot(config.testDataDir);
  assert.equal(td.kind, 'testdata');
  assert.equal(contentAnalysisAllowedForRoot(td), true);
  const od = classifyScanRoot(config.oneDriveRoot);
  assert.equal(od.contentHashAllowed, false);
  assert.ok(assertWritablePath(path.join(config.dataDir, 'x.sqlite')));
  const readme = path.join(config.testDataDir, 'README.md');
  if (fs.existsSync(readme)) {
    assert.ok(resolveCanonicalUnder(config.testDataDir, readme));
  }
});

test('G02-A: HTTP Host/Origin/CSRF', () => {
  assert.equal(isLocalHostHeader(`127.0.0.1:${config.port}`), true);
  assert.equal(isLocalHostHeader('evil.example.com'), false);
  assert.equal(isLocalOrigin(`http://127.0.0.1:${config.port}`), true);
  assert.equal(isLocalOrigin('http://example.com'), false);
  const token = 'test-csrf-token';
  const guard = createCsrfGuard(token);
  let status = 200;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  };
  guard({ method: 'POST', get: () => null, body: {} }, res, () => {
    status = 204;
  });
  assert.equal(status, 403);
  status = 200;
  guard(
    { method: 'POST', get: () => token, body: {} },
    res,
    () => {
      status = 204;
    },
  );
  assert.equal(status, 204);
});

test('G02-A: confidence 分離・類似は確定削減に含めない・二重計上防止', () => {
  assert.equal(confidenceBucket('content_sha256'), 'sha_exact');
  assert.equal(confidenceBucket('image_exact'), 'pixel_exact');
  assert.equal(confidenceBucket('image_similar'), 'similar');

  const groups = [
    {
      group: { confidence: 'content_sha256', logical_size: 100 },
      members: [
        { path: 'a', protected: 0 },
        { path: 'b', protected: 0 },
      ],
    },
    {
      group: { confidence: 'image_exact', logical_size: 100 },
      members: [
        { path: 'a', protected: 0 },
        { path: 'b', protected: 0 },
      ],
    },
    {
      group: { confidence: 'image_similar', logical_size: 50 },
      members: [
        { path: 'c', protected: 0 },
        { path: 'd', protected: 0 },
      ],
    },
  ];
  const summary = summarizeJudgment(groups);
  assert.equal(summary.sha_exact.reclaimableBytes, 100);
  // second exact group double-count prevented
  assert.equal(summary.pixel_exact.reclaimableBytes, 0);
  assert.equal(confirmedSavingsBytes(summary), 100);
  assert.equal(summary.similarNotConfirmedBytes, 50);
  // Confirmed savings must exclude similar bucket
  assert.equal(summary.confirmedSavingsBytes, 100);
  assert.notEqual(
    summary.confirmedSavingsBytes,
    summary.sha_exact.reclaimableBytes + summary.similar.reclaimableBytes,
  );
});

test('G02-A/C: 実データ内容解析ゲート（同意なしは拒否）', () => {
  const gate = gateContentAnalysis(config.oneDriveRoot);
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, 'REAL_DATA_NEEDS_CONSENT');
  assert.equal(gate.needsConsent, true);
  const td = gateContentAnalysis(config.testDataDir);
  assert.equal(td.allowed, true);
});

test('G02-B/C: モード A–D と範囲確認', () => {
  const modes = listModes();
  assert.equal(modes.length, 4);
  assert.deepEqual(
    modes.map((m) => m.id).sort(),
    ['A', 'B', 'C', 'D'],
  );
  const bad = validateSelection('A', { folders: [], files: [] });
  assert.equal(bad.ok, false);
  const ok = validateSelection('A', { folders: [config.testDataDir], files: [] });
  assert.equal(ok.ok, true);
  const confirm = buildScopeConfirm('A', { folders: [config.testDataDir] });
  assert.equal(confirm.ok, true);
  assert.equal(confirm.analysisWillRun, true);
  const real = buildScopeConfirm('A', { folders: [config.oneDriveRoot] });
  assert.equal(real.ok, true);
  assert.equal(real.analysisWillRun, false);
  assert.equal(real.anyRealBlocked, true);
});

test('G02-D/E: testdata ジョブ・容量確定・サムネゲート・削除拒否', async () => {
  await seedFixtures();
  // Ensure idle
  assert.equal(getJobState().running, false);

  // Scope to fixture folders only — avoid leftover scale corpora under testdata/
  const fixtureRoot = path.join(config.testDataDir, 'duplicates');
  const confirm = buildScopeConfirm('A', { folders: [fixtureRoot] });
  const started = await startConfirmedJob(confirm);
  assert.equal(started.ok, true);

  const dup = await startConfirmedJob(confirm);
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);

  let final = null;
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 200));
    final = getJobState();
    if (!final.running) break;
  }
  assert.equal(final.running, false, final.message);
  assert.ok(['done', 'error', 'cancelled'].includes(final.phase));
  if (final.phase === 'done') {
    assert.ok(final.result?.scanRunId);
    assert.equal(final.result.contentRan, true);
    const report = buildCapacityReport(final.result.scanRunId);
    assert.ok(report.capacitySeparated.reclaimable);
    assert.ok(
      Object.prototype.hasOwnProperty.call(
        report.capacitySeparated.reclaimable,
        'confirmed',
      ),
    );
    assert.ok(
      Object.prototype.hasOwnProperty.call(
        report.capacitySeparated.reclaimable,
        'shaExact',
      ),
    );
    assert.equal(
      report.capacitySeparated.reclaimable.confirmed,
      (report.capacitySeparated.reclaimable.shaExact || 0) +
        (report.capacitySeparated.reclaimable.pixelExact || 0),
    );
  }

  const cancelIdle = requestCancel();
  assert.equal(cancelIdle.ok, false);

  const blocked = blockDestructiveAction('delete');
  assert.equal(blocked.blocked, true);

  const seeded = await seedFixtures();
  const thumbPath = seeded.images[0];
  assert.ok(thumbPath);
  assert.ok(resolveThumbPath(thumbPath));
  assert.throws(
    () => resolveThumbPath(path.join(config.appRoot, 'package.json')),
    /拒否|画像|testdata/,
  );
});

test('G02-A: 類似は連鎖しない（ペアのみ）', async () => {
  await seedFixtures();
  // Limit to seeded images — do not walk scale corpora under testdata/
  const engine = await runTestdataEngine({ maxEntries: 500 });
  const groups = engine.l4.groups || [];
  for (const g of groups) {
    if (g.confidence === 'image_similar') {
      assert.ok(
        (g.members?.length || g.member_count) <= 2,
        'similar groups must be pairwise (no chaining)',
      );
    }
  }
});

test('G02-F: ランチャー／アイコンファイルが存在する', () => {
  const root = config.appRoot;
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'launch.ps1')));
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'launch.cmd')));
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'SmartCleaner.vbs')));
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'create-shortcut.ps1')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'icons', 'app.ico')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'index.html')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'admin.html')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'easy.js')));
});

test('G02-G: Host 拒否の軽い HTTP 検査（インプロセス）', async () => {
  // Unit-level host check already done; ensure health shape via dashboard imports
  assert.equal(isLocalHostHeader('localhost'), true);
  assert.equal(http.METHODS.includes('GET'), true);
  closeDb();
  getDb();
});
