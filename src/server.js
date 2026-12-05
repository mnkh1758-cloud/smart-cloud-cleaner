import crypto from 'node:crypto';
import fs from 'node:fs';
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
import { isScanning, runOneDriveScan } from './scanner/runScan.js';

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.logsDir, { recursive: true });
getDb();

const app = express();
const csrfToken = crypto.randomBytes(24).toString('hex');

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

// Bind safety: refuse non-loopback Host headers for state-changing ops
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
  if (latest?.id) {
    locality = countByLocality(latest.id);
    recent = listRecentFiles(latest.id, 30);
  }
  res.json({
    csrfToken,
    phase: config.phase,
    safety: {
      bind: '127.0.0.1 only',
      contentRead: false,
      hashing: false,
      deleteMoveRename: false,
      google: false,
    },
    provider: {
      id: provider.id,
      name: provider.displayName,
      root,
    },
    scanning: isScanning(),
    latestScan: latest || null,
    locality,
    recent,
  });
});

app.post('/api/scan', requireCsrf, async (req, res) => {
  if (isScanning()) {
    return res.status(409).json({ error: 'スキャン実行中です' });
  }
  try {
    audit('api_scan_requested', { by: 'ui' });
    // Run async so UI can poll; for Phase 1 we await for simpler UX on small trees
    const result = await runOneDriveScan({
      maxEntries: Number(req.body?.maxEntries) || config.maxEntries,
      maxDepth: Number(req.body?.maxDepth) || config.maxDepth,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/forbidden-actions/:action', requireCsrf, (req, res) => {
  const action = req.params.action;
  audit('blocked_action', { action });
  res.status(403).json({
    error: `Phase 1 では「${action}」は禁止されています`,
  });
});

app.listen(config.port, config.host, () => {
  const url = `http://${config.host}:${config.port}/`;
  console.log(`${config.appName} Phase ${config.phase}`);
  console.log(`管理画面: ${url}`);
  console.log(`DB: ${config.dbPath}`);
  console.log('Bind: 127.0.0.1 のみ / 削除・改名・ハッシュ本格実行・Google 接続なし');
  audit('server_start', { url });
});
