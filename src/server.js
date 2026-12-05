import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import {
  audit,
  countByLocality,
  getDb,
  getLatestScanSummary,
  listRecentFiles,
} from './db.js';
import { OneDriveProvider } from './providers/OneDriveProvider.js';
import { isScanning, runScan, runTestDataScan } from './scanner/runScan.js';
import {
  AUTO_SCAN_ON_START,
  ensureAppDirs,
  classifyScanRoot,
} from './safety/pathPolicy.js';
import { criticalSafetyChecklist } from './safety/criticalSafety.js';
import { blockDestructiveAction } from './safety/forbiddenActions.js';
import { buildL1Groups, listL1Groups } from './duplicates/l1.js';
import { buildExactHashGroups, listExactGroups } from './duplicates/exact.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroups,
} from './duplicates/imageSimilar.js';
import {
  addProtectRule,
  listProtectRules,
  removeProtectRule,
} from './protect/registry.js';
import {
  applyMockWebProtection,
  scanMockWebReferences,
} from './protect/webRefs.js';
import { buildCapacityReport, writeCapacityReport } from './report/capacity.js';
import { runTestdataEngine } from './engine/pipeline.js';
import { supportedImageExts } from './image/analyze.js';

ensureAppDirs();
getDb();

if (AUTO_SCAN_ON_START) {
  throw new Error('安全性違反: 起動時自動スキャンは禁止です');
}

const app = express();
const csrfToken = crypto.randomBytes(24).toString('hex');

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

function requireLocal(req, res, next) {
  const host = String(req.headers.host || '');
  if (!host.startsWith('127.0.0.1') && !host.startsWith('localhost')) {
    return res.status(403).json({ error: 'localhost 以外からのアクセスは拒否しました' });
  }
  return next();
}

function requireCsrf(req, res, next) {
  const token = req.get('x-csrf-token') || req.body?.csrfToken;
  if (token !== csrfToken) {
    return res.status(403).json({ error: 'CSRF トークンが不正です' });
  }
  return next();
}

app.use(requireLocal);
app.use(express.static(path.join(config.appRoot, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: config.appName,
    phase: config.phase,
    bind: `${config.host}:${config.port}`,
  });
});

app.get('/api/dashboard', (_req, res) => {
  const provider = new OneDriveProvider();
  const root = provider.detectRoot();
  const latest = getLatestScanSummary();
  let locality = [];
  let recent = [];
  let l1 = [];
  let l3 = [];
  let l4 = [];
  let capacity = null;
  if (latest?.id) {
    locality = countByLocality(latest.id);
    recent = listRecentFiles(latest.id, 30);
    l1 = listL1Groups(latest.id, 20);
    l3 = listExactGroups(latest.id, 20);
    l4 = listImageSimilarGroups(latest.id, 20);
    try {
      capacity = buildCapacityReport(latest.id);
    } catch {
      capacity = null;
    }
  }
  res.json({
    csrfToken,
    phase: config.phase,
    appName: config.appName,
    safety: {
      bind: '127.0.0.1 only',
      contentRead: false,
      hashing: 'testdata-only',
      imageAnalysis: 'testdata-only',
      imageFormats: supportedImageExts(),
      deleteMoveRename: false,
      google: false,
      autoScanOnStart: AUTO_SCAN_ON_START,
      writeRoots: ['data', 'logs', 'reports', 'testdata'],
      critical: criticalSafetyChecklist(),
    },
    provider: {
      id: provider.id,
      name: provider.displayName,
      root,
    },
    testDataDir: config.testDataDir,
    scanning: isScanning(),
    latestScan: latest || null,
    locality,
    recent,
    duplicates: { l1, l3, l4 },
    protectRules: listProtectRules(),
    capacity,
  });
});

app.post('/api/scan', requireCsrf, async (req, res) => {
  if (isScanning()) {
    return res.status(409).json({ error: 'スキャン実行中です' });
  }
  try {
    const target = req.body?.target || 'onedrive';
    if (target === 'testdata') {
      audit('api_scan_testdata_requested', { by: 'ui' });
      const result = await runTestDataScan({
        maxEntries: Number(req.body?.maxEntries) || 50000,
        maxDepth: Number(req.body?.maxDepth) || config.maxDepth,
      });
      return res.json({ ok: true, ...result });
    }
    if (target === 'local_folder') {
      const root = req.body?.root;
      if (!root) return res.status(400).json({ error: 'root が必要です' });
      const classified = classifyScanRoot(root);
      audit('api_scan_local_requested', { by: 'ui', root: classified.abs });
      const result = await runScan({
        target: classified.kind === 'testdata' ? 'testdata' : 'local_folder',
        root: classified.abs,
        maxEntries: Number(req.body?.maxEntries) || config.maxEntries,
        maxDepth: Number(req.body?.maxDepth) || config.maxDepth,
      });
      return res.json({ ok: true, ...result });
    }
    audit('api_scan_requested', { by: 'ui' });
    const result = await runScan({
      target: 'onedrive',
      maxEntries: Number(req.body?.maxEntries) || config.maxEntries,
      maxDepth: Number(req.body?.maxDepth) || config.maxDepth,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/duplicates/l1', requireCsrf, (req, res) => {
  try {
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const built = buildL1Groups(scanRunId);
    const groups = listL1Groups(scanRunId, 50);
    res.json({ ok: true, built, groups });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/duplicates/sha256', requireCsrf, async (req, res) => {
  try {
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const run = getLatestScanSummary();
    const row = getDb().prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId) || run;
    if (!row) return res.status(400).json({ error: 'スキャンがありません' });
    const classified = classifyScanRoot(row.root_path);
    if (!classified.contentHashAllowed) {
      return res.status(403).json({
        error: 'SHA-256 は専用テストデータスキャンに対してのみ許可されています',
      });
    }
    const built = await buildExactHashGroups(scanRunId);
    const groups = listExactGroups(scanRunId, 50);
    res.json({ ok: true, built, groups });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.get('/api/protect', (_req, res) => {
  res.json({ rules: listProtectRules() });
});

app.post('/api/protect', requireCsrf, (req, res) => {
  try {
    const rule = addProtectRule({
      path: req.body?.path,
      label: req.body?.label,
      mode: req.body?.mode,
      note: req.body?.note,
    });
    res.json({ ok: true, rule });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.delete('/api/protect/:id', requireCsrf, (req, res) => {
  const ok = removeProtectRule(Number(req.params.id));
  if (!ok) return res.status(404).json({ error: '見つかりません' });
  res.json({ ok: true });
});

app.get('/api/protect/mock-web', (_req, res) => {
  try {
    const scan = scanMockWebReferences();
    res.json({ ok: true, scan });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/protect/mock-web', requireCsrf, (_req, res) => {
  try {
    const result = applyMockWebProtection();
    res.json({
      ok: true,
      added: result.added.length,
      refs: result.scan.protectedPaths.length,
      missing: result.scan.missing,
    });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.get('/api/report/capacity', (req, res) => {
  try {
    const scanRunId = Number(req.query.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const report = buildCapacityReport(scanRunId);
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/report/capacity', requireCsrf, (req, res) => {
  try {
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const written = writeCapacityReport(scanRunId);
    res.json({ ok: true, file: written.file, report: written.report });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/duplicates/image', requireCsrf, async (req, res) => {
  try {
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const row =
      getDb().prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId) ||
      getLatestScanSummary();
    if (!row) return res.status(400).json({ error: 'スキャンがありません' });
    const classified = classifyScanRoot(row.root_path);
    if (!classified.contentHashAllowed) {
      return res.status(403).json({
        error: '画像解析は専用テストデータスキャンに対してのみ許可されています',
      });
    }
    const built = await buildImageSimilarGroups(scanRunId, {
      threshold: req.body?.threshold,
    });
    const groups = listImageSimilarGroups(scanRunId, 50);
    res.json({ ok: true, built, groups });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/engine/run', requireCsrf, async (req, res) => {
  if (isScanning()) {
    return res.status(409).json({ error: 'スキャン実行中です' });
  }
  try {
    audit('api_engine_run', { by: 'ui' });
    const result = await runTestdataEngine({
      maxEntries: Number(req.body?.maxEntries) || 50000,
      threshold: req.body?.threshold,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/forbidden-actions/:action', requireCsrf, (req, res) => {
  const blocked = blockDestructiveAction(req.params.action);
  audit('blocked_action', { action: blocked.action });
  res.status(blocked.status).json({
    error: blocked.error,
    blocked: true,
  });
});

app.listen(config.port, config.host, () => {
  const url = `http://${config.host}:${config.port}/`;
  console.log(`${config.appName} ${config.phase}`);
  console.log(`管理画面: ${url}`);
  console.log(`DB: ${config.dbPath}`);
  console.log(
    'Bind: 127.0.0.1 のみ / 削除・改名なし / 起動時自動調査なし / SHA・画像は testdata のみ',
  );
  audit('server_start', {
    url,
    phase: config.phase,
    autoScanOnStart: AUTO_SCAN_ON_START,
  });
});
