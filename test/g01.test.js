import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import { runCriticalSafetyProbes } from '../src/safety/criticalSafety.js';
import {
  blockDestructiveAction,
  probeDestructiveActionsBlocked,
} from '../src/safety/forbiddenActions.js';
import { isUnder } from '../src/safety/pathPolicy.js';
import {
  applyMockWebProtection,
  mockWebRoot,
  scanMockWebReferences,
} from '../src/protect/webRefs.js';
import { isProtectedPath } from '../src/protect/registry.js';
import { runTestdataEngine } from '../src/engine/pipeline.js';
import { buildCapacityReport } from '../src/report/capacity.js';
import { confidenceBucket } from '../src/duplicates/confidence.js';

test('G01-A: 製品名 Smart Cleaner（工程タグは後続 Goal で更新可）', () => {
  assert.equal(config.appName, 'Smart Cleaner');
  assert.match(String(config.phase), /^GOAL-0[1234]$/);
});

test('G01-B: 破壊操作プローブは固定trueではない実判定', () => {
  assert.equal(probeDestructiveActionsBlocked(), true);
  const blocked = blockDestructiveAction('delete');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.status, 403);
  const probe = runCriticalSafetyProbes();
  assert.equal(probe.allPass, true, JSON.stringify(probe.results, null, 2));
  const b = probe.results.find((r) => r.id === 'B');
  assert.equal(b.ok, probe.checklist.B_destructiveActionsBlocked);
});

test('G01-E: 模擬Web参照保護のみ（unused は非保護・外出し参照拒否）', async () => {
  const seeded = await seedFixtures();
  assert.ok(fs.existsSync(seeded.mockWebRoot));
  assert.ok(isUnder(config.testDataDir, mockWebRoot()));

  // Escape attempt: relative path leaving mock-web must not become a protect target
  const escapeHtml = path.join(seeded.mockWebRoot, 'escape.html');
  fs.writeFileSync(
    escapeHtml,
    `<img src="../../../../OneDrive/must-not-protect.jpg" alt="x" />\n`,
    'utf8',
  );

  const scan = scanMockWebReferences();
  const paths = scan.protectedPaths.map((p) => p.path.toLowerCase());
  assert.ok(paths.some((p) => p.includes('logo.png')));
  assert.ok(paths.some((p) => p.includes('hero.jpg')));
  assert.ok(paths.some((p) => p.includes('bg.webp')));
  assert.ok(paths.some((p) => p.includes('style.css')));
  assert.ok(!paths.some((p) => p.includes('unused.png')));
  assert.ok(!paths.some((p) => p.includes('onedrive')));
  assert.ok(
    scan.missing.some((m) => /拒否|mock-web|欠落/i.test(m.error || '')),
  );

  const applied = applyMockWebProtection();
  // 再実行時は既存ルールで added=0 になり得るため、保護状態を正とする
  assert.ok(applied.added.length >= 1 || isProtectedPath(seeded.mockAssets.logo).protected);
  assert.ok(isProtectedPath(seeded.mockAssets.logo).protected);
  assert.ok(isProtectedPath(seeded.mockAssets.hero).protected);
  assert.ok(isProtectedPath(seeded.mockAssets.bg).protected);
  assert.equal(isProtectedPath(seeded.mockAssets.unused).protected, false);

  fs.unlinkSync(escapeHtml);
});

test('G01-D/F/G: エンジン統合・容量分離・判定バケット', async () => {
  await seedFixtures();
  const result = await runTestdataEngine({ maxEntries: 20000 });
  assert.ok(result.scanRunId);
  assert.ok(result.l1.built.groupCount >= 1);
  assert.ok(result.l3.built.groupCount >= 1);
  assert.ok(result.l4.built.groupCount >= 1);
  assert.ok(result.l4.built.analyzed >= 10);
  assert.ok(result.webProtect.refs >= 3);

  const report = buildCapacityReport(result.scanRunId);
  assert.ok(report.capacitySeparated);
  assert.ok(report.capacitySeparated.logicalBytes >= 0);
  assert.ok(report.capacitySeparated.reclaimable);
  assert.ok(typeof report.capacitySeparated.reclaimable.exact === 'number');
  assert.ok(typeof report.capacitySeparated.reclaimable.similar === 'number');
  assert.ok(typeof report.capacitySeparated.reclaimable.suspect === 'number');
  assert.ok(report.judgmentSummary);

  assert.equal(confidenceBucket('content_sha256'), 'sha_exact');
  assert.equal(confidenceBucket('image_exact'), 'pixel_exact');
  assert.equal(confidenceBucket('image_similar'), 'similar');
  assert.equal(confidenceBucket('name_size_suspect'), 'suspect');
  assert.ok(typeof report.capacitySeparated.reclaimable.confirmed === 'number');
});
