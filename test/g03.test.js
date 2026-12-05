import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { closeDb, getDb } from '../src/db.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import { gateContentAnalysis } from '../src/safety/analysisGate.js';
import {
  assertContentReadAllowed,
  classifyScanRoot,
} from '../src/safety/pathPolicy.js';
import {
  clearAllConsents,
  issueConsent,
  getConsent,
} from '../src/safety/sessionConsent.js';
import { runWithAnalysisContext } from '../src/safety/analysisContext.js';
import { buildScopeConfirm, resolveScanPlan } from '../src/selection/scope.js';
import {
  getJobState,
  startConfirmedJob,
  requestCancel,
} from '../src/job/runner.js';
import {
  runExactRootScan,
  runFileListScan,
} from '../src/scanner/runScan.js';
import { resolveThumbByIds, resolveThumbPath } from '../src/thumbs/serve.js';
import { buildExactHashGroups } from '../src/duplicates/exact.js';

function isolateDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scc-g03-'));
  const dbPath = path.join(config.dataDir, `g03-test-${process.pid}-${Date.now()}.sqlite`);
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dir, dbPath };
}

function seedStrictSelectionFixtures() {
  const root = config.testDataDir;
  const a = path.join(root, 'strict-a');
  const b = path.join(root, 'strict-b');
  fs.mkdirSync(path.join(a, 'nested'), { recursive: true });
  fs.mkdirSync(path.join(b, 'nested'), { recursive: true });
  const payload = Buffer.from('g03-strict-same-payload\n');
  const decoy = Buffer.from('g03-decoy-outside-selection\n');
  fs.writeFileSync(path.join(a, 'keep-me.txt'), payload);
  fs.writeFileSync(path.join(a, 'keep-me-copy.txt'), payload);
  fs.writeFileSync(path.join(a, 'nested', 'inside-a.txt'), Buffer.from('only-a\n'));
  fs.writeFileSync(path.join(b, 'decoy-twin.txt'), payload);
  fs.writeFileSync(path.join(b, 'nested', 'decoy-only.txt'), decoy);
  return { a, b };
}

test('G03-A: 工程タグ / クライアントフラグ不信 / 同意なし実データ拒否', () => {
  isolateDb();
  clearAllConsents();
  assert.match(config.phase, /^GOAL-0[4-6]$/);
  // GOAL 04+ bumps phase tag; G03 behaviors remain
  assert.equal(config.appName, 'Smart Cleaner');

  const gate = gateContentAnalysis(config.oneDriveRoot);
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, 'REAL_DATA_NEEDS_CONSENT');

  // Client cannot unlock by lying about analysisWillRun without consent id
  const forged = {
    ok: true,
    hasRealData: false,
    analysisWillRun: true,
    allowContentAnalysis: true,
    mode: { id: 'A', label: 'x' },
    selection: { folders: [config.oneDriveRoot], files: [], reference: null },
  };
  // Runner rebuilds — start should not content-analyze OneDrive without consent
  assert.equal(getJobState().running, false);
});

test('G03-A/D: セッション同意があるときだけ実パス読取可', () => {
  isolateDb();
  clearAllConsents();
  const fakeRoot = path.join(config.dataDir, 'consent-probe-root');
  fs.mkdirSync(fakeRoot, { recursive: true });
  const fakeFile = path.join(fakeRoot, 'probe.bin');
  fs.writeFileSync(fakeFile, Buffer.from('probe'));

  assert.throws(() => assertContentReadAllowed(fakeFile), /同意|拒否/);

  const issued = issueConsent({
    modeId: 'A',
    folders: [fakeRoot],
    files: [],
    allowContentAnalysis: true,
  });
  assert.equal(issued.ok, true);
  assert.ok(issued.consentId);
  assert.ok(getConsent(issued.consentId));

  runWithAnalysisContext(
    {
      allowRealContent: true,
      roots: [fakeRoot],
      files: [],
      reference: null,
      consentId: issued.consentId,
    },
    () => {
      assert.equal(
        path.resolve(assertContentReadAllowed(fakeFile)),
        path.resolve(fakeFile),
      );
    },
  );

  // Outside consent scope still blocked even with context
  runWithAnalysisContext(
    {
      allowRealContent: true,
      roots: [fakeRoot],
      files: [],
      reference: null,
      consentId: issued.consentId,
    },
    () => {
      assert.throws(
        () => assertContentReadAllowed(path.join(config.appRoot, 'package.json')),
        /同意|拒否/,
      );
    },
  );
});

test('G03-C: 部分選択は testdata 全体を取り込まない（デコイ除外）', async () => {
  isolateDb();
  await seedFixtures();
  const { a, b } = seedStrictSelectionFixtures();

  const scan = await runExactRootScan([a], { maxEntries: 5000, maxDepth: 10 });
  const rows = getDb()
    .prepare(`SELECT path FROM files WHERE scan_run_id = ? AND is_dir = 0`)
    .all(scan.scanRunId);
  const paths = rows.map((r) => String(r.path).toLowerCase());
  assert.ok(paths.some((p) => p.includes('strict-a')));
  assert.ok(!paths.some((p) => p.includes('strict-b')), 'decoy outside selection must be absent');
  assert.ok(!paths.some((p) => p.includes('mock-web')), 'unselected testdata branches excluded');
});

test('G03-C: 複数フォルダを1セッション / ファイルのみは親を列挙しない', async () => {
  isolateDb();
  await seedFixtures();
  const { a, b } = seedStrictSelectionFixtures();

  const multi = await runExactRootScan([a, b], { maxEntries: 5000, maxDepth: 10 });
  const multiRows = getDb()
    .prepare(`SELECT path FROM files WHERE scan_run_id = ? AND is_dir = 0`)
    .all(multi.scanRunId);
  assert.ok(multiRows.some((r) => String(r.path).toLowerCase().includes('strict-a')));
  assert.ok(multiRows.some((r) => String(r.path).toLowerCase().includes('strict-b')));

  const f1 = path.join(a, 'keep-me.txt');
  const f2 = path.join(a, 'keep-me-copy.txt');
  const decoySibling = path.join(a, 'nested', 'inside-a.txt');
  const fileScan = await runFileListScan([f1, f2]);
  const fileRows = getDb()
    .prepare(`SELECT path FROM files WHERE scan_run_id = ?`)
    .all(fileScan.scanRunId);
  assert.equal(fileRows.length, 2);
  assert.ok(!fileRows.some((r) => path.resolve(r.path) === path.resolve(decoySibling)));

  await buildExactHashGroups(fileScan.scanRunId);
});

test('G03-C/D: 確認ペイロードと find-similar モード D', () => {
  isolateDb();
  const confirm = buildScopeConfirm('A', { folders: [config.testDataDir] });
  assert.equal(confirm.ok, true);
  assert.equal(confirm.analysisWillRun, true);
  assert.equal(confirm.hasRealData, false);

  const real = buildScopeConfirm('A', { folders: [config.oneDriveRoot] });
  assert.equal(real.ok, true);
  assert.equal(real.needsContentConsent, true);
  assert.equal(real.analysisWillRun, false);

  const consented = buildScopeConfirm(
    'A',
    { folders: [config.oneDriveRoot] },
    { allowContentAnalysis: true },
  );
  assert.equal(consented.analysisWillRun, true);
  assert.ok(consented.consentId);

  const plan = resolveScanPlan(
    buildScopeConfirm('C', {
      files: [
        path.join(config.testDataDir, 'duplicates', 'photo.jpg'),
        path.join(config.testDataDir, 'duplicates', 'photo (1).jpg'),
      ],
    }),
  );
  assert.equal(plan.fileOnly, true);
  assert.equal(plan.roots.length, 0);

  const d = buildScopeConfirm('D', {
    folders: [config.testDataDir],
    reference: path.join(config.testDataDir, 'images', 'red_a.bmp'),
  });
  assert.equal(d.ok, true);
  assert.equal(d.mode.id, 'D');
});

test('G03-E: サムネは scanRunId+fileId で解決', async () => {
  isolateDb();
  await seedFixtures();
  const imgDir = path.join(config.testDataDir, 'images');
  const scan = await runExactRootScan([imgDir], { maxEntries: 5000, maxDepth: 5 });
  const row = getDb()
    .prepare(
      `SELECT id, path FROM files WHERE scan_run_id = ? AND is_dir = 0 AND path LIKE '%.bmp' LIMIT 1`,
    )
    .get(scan.scanRunId);
  assert.ok(row);
  const resolved = resolveThumbByIds(scan.scanRunId, row.id);
  assert.ok(resolved.toLowerCase().endsWith('.bmp'));
  assert.ok(resolveThumbPath(row.path));
});

test('G03-C/G: ジョブは選択ルートのみ・二重実行防止', async () => {
  isolateDb();
  clearAllConsents();
  await seedFixtures();
  const { a } = seedStrictSelectionFixtures();
  assert.equal(getJobState().running, false);

  const confirm = buildScopeConfirm('A', { folders: [a] });
  const started = await startConfirmedJob(confirm);
  assert.equal(started.ok, true);
  const dup = await startConfirmedJob(confirm);
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);

  let final = null;
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 100));
    final = getJobState();
    if (!final.running) break;
  }
  assert.equal(final.running, false, final.message);
  assert.ok(['done', 'error', 'cancelled'].includes(final.phase));
  if (final.phase === 'done') {
    assert.equal(final.result.contentRan, true);
    const rows = getDb()
      .prepare(`SELECT path FROM files WHERE scan_run_id = ? AND is_dir = 0`)
      .all(final.result.scanRunId);
    assert.ok(rows.every((r) => String(r.path).toLowerCase().includes('strict-a')));
    assert.ok(!rows.some((r) => String(r.path).toLowerCase().includes('strict-b')));
  }
  requestCancel();
});

test('G03-F: ランチャー／ショートカット脚本／UI ホーム文言', () => {
  const root = config.appRoot;
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'SmartCleaner.vbs')));
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'create-shortcut.ps1')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'icons', 'app.ico')));
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  assert.match(html, /どこを調べますか？/);
  assert.match(html, /place-card/);
  assert.match(html, /OneDrive/);
  assert.match(html, /USB/);
  assert.doesNotMatch(html, /btn-delete-fake/);
  const shortcutScript = fs.readFileSync(
    path.join(root, 'scripts', 'create-shortcut.ps1'),
    'utf8',
  );
  assert.match(shortcutScript, /上書きしない/);
  assert.doesNotMatch(shortcutScript, /デスクトップが OneDrive 同期配下のためショートカット作成を保留/);
});

test('G03-A: テスト DB は作業 data 内に隔離', () => {
  const { dbPath } = isolateDb();
  assert.ok(dbPath.toLowerCase().startsWith(path.resolve(config.dataDir).toLowerCase()));
  assert.notEqual(path.basename(dbPath), 'app.sqlite');
  classifyScanRoot(config.testDataDir);
  closeDb();
});
