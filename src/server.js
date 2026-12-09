import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { config } from './config.js';
import {
  audit,
  closeDb,
  countByLocality,
  getDb,
  getLatestScanSummary,
  listRecentFiles,
} from './db.js';
import { OneDriveProvider } from './providers/OneDriveProvider.js';
import { GoogleDriveProvider } from './providers/GoogleDriveProvider.js';
import { defaultMockDriveFiles } from './providers/mockGoogleDriveApi.js';
import {
  createMockConnectedDriveApi,
  DriveMetadataApi,
  sanitizeDriveFolderId,
  DRIVE_METADATA_READONLY_SCOPE,
} from './google/driveMetadataApi.js';
import { getSharedOAuthSession } from './google/desktopOAuth.js';
import { crossCompare } from './compare/crossCompare.js';
import {
  putSurvey,
  getSurvey,
  rejectClientHashPayload,
  clientSurveysAllowedForTest,
} from './compare/surveyStore.js';
import { isScanning, runScan, runTestDataScan } from './scanner/runScan.js';
import {
  AUTO_SCAN_ON_START,
  ensureAppDirs,
  classifyScanRoot,
} from './safety/pathPolicy.js';
import { criticalSafetyChecklist, runCriticalSafetyProbes } from './safety/criticalSafety.js';
import { blockDestructiveAction } from './safety/forbiddenActions.js';
import {
  requireLocalHost,
  requireLocalOrigin,
  createCsrfGuard,
} from './safety/httpGuard.js';
import { gateContentAnalysis, criticalSafetyAllowsAnalysis } from './safety/analysisGate.js';
import {
  readSafetyStatus,
  verifyArtificialReadSafety,
} from './safety/readOnlyPath.js';
import { buildL1Groups, listL1Groups } from './duplicates/l1.js';
import {
  buildExactHashGroups,
  listExactGroups,
  countExactGroups,
} from './duplicates/exact.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroups,
  listImageSimilarGroupsFiltered,
  countImageSimilarGroups,
} from './duplicates/imageSimilar.js';
import { buildRecommendations } from './duplicates/recommend.js';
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
import { listModes } from './selection/modes.js';
import { rebuildConfirmFromClient } from './selection/scope.js';
import {
  pickFolder,
  pickFiles,
  normalizeDroppedPaths,
} from './selection/nativePicker.js';
import { getHistory } from './selection/history.js';
import {
  getJobState,
  startConfirmedJob,
  requestCancel,
} from './job/runner.js';
import {
  buildThumbBuffer,
  buildThumbBufferByIds,
} from './thumbs/serve.js';
import { issueConsent } from './safety/sessionConsent.js';
import {
  createQuarantinePlan,
  executeQuarantine,
  restoreQuarantine,
  getOrganizeHistory,
  refuseNonTestdataOrganize,
} from './organize/quarantine.js';

ensureAppDirs();
getDb();

if (AUTO_SCAN_ON_START) {
  throw new Error('安全性違反: 起動時自動スキャンは禁止です');
}

const app = express();
const csrfToken = crypto.randomBytes(24).toString('hex');
const requireCsrf = createCsrfGuard(csrfToken);

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(requireLocalHost);
app.use(requireLocalOrigin);
app.use(express.static(path.join(config.appRoot, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: config.appName,
    tagline: config.productTagline,
    phase: config.phase,
    bind: `${config.host}:${config.port}`,
    appRoot: config.appRoot,
    userDataRoot: config.userDataRoot,
    realOrganizeEnabled: false,
    installMode: process.env.SCC_INSTALL_MODE === '1',
    desktopWindow: process.env.SCC_DESKTOP_WINDOW === '1',
  });
});

app.get('/api/read-safety/status', (_req, res) => {
  res.json({ ok: true, ...readSafetyStatus() });
});

app.post('/api/read-safety/verify-artificial', requireCsrf, async (_req, res) => {
  try {
    const result = await verifyArtificialReadSafety();
    res.status(result.ok ? 200 : 500).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

app.get('/api/modes', async (_req, res) => {
  const oauth = getSharedOAuthSession();
  const status = await oauth.getStatus();
  res.json({
    modes: listModes(),
    google: {
      available: true,
      mock: status.mock !== false,
      connected: status.connected,
      status: status.status,
      labelJa: status.labelJa,
      scope: status.scope,
      note: '調べるだけ／無断ダウンロードしません。書き込み・削除なし。',
    },
  });
});

app.get('/api/google-drive/status', async (_req, res) => {
  const oauth = getSharedOAuthSession();
  const status = await oauth.getStatus();
  const gdrive = new GoogleDriveProvider();
  res.json({
    ok: true,
    provider: gdrive.id,
    displayName: gdrive.displayName,
    preferredScope: gdrive.preferredScope,
    connected: status.connected,
    status: status.status,
    labelJa: status.labelJa,
    mock: status.mock === true,
    scope: status.scope,
    clientConfigured: status.clientConfigured,
    backend: status.backend,
    safety: [
      '調べるだけです',
      '無断でダウンロードしません',
      '削除・移行ボタンはありません',
      status.connected
        ? status.mock
          ? 'お試し接続中（モック・メタデータのみ）'
          : '接続済み（メタデータのみ）'
        : '未接続（接続する＝実接続／お試し＝モック）',
    ],
    realOrganizeEnabled: false,
  });
});

/** Begin desktop OAuth (PKCE + state). Explicit mock flag — real is default. */
app.post('/api/google-drive/oauth/begin', requireCsrf, (req, res) => {
  try {
    const oauth = getSharedOAuthSession();
    const useMock = req.body?.mock === true;
    const started = oauth.beginAuthorize({ mock: useMock });
    res.json(started);
  } catch (err) {
    res.status(err.status || 400).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
    });
  }
});

/** Complete OAuth; rejects state mismatch. Never echoes tokens. */
app.post('/api/google-drive/oauth/complete', requireCsrf, async (req, res) => {
  try {
    const oauth = getSharedOAuthSession();
    const done = await oauth.completeAuthorize({
      state: req.body?.state,
      code: req.body?.code,
    });
    res.json(done);
  } catch (err) {
    res.status(err.status || 400).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || 'OAUTH_STATE_REJECT',
    });
  }
});

/**
 * Loopback OAuth callback (real path). Completes PKCE exchange server-side.
 * Tokens never appear in the HTML response or logs.
 */
app.get('/oauth/google/callback', async (req, res) => {
  const q = req.query || {};
  const errCode = q.error ? String(q.error) : null;
  if (errCode) {
    res.status(400).type('html').send(`<!doctype html><meta charset="utf-8">
<title>接続できませんでした</title>
<p>Googleドライブへの接続をキャンセルしたか、エラーです。</p>
<p><a href="/">スマートクリーナーにもどる</a></p>`);
    return;
  }
  try {
    const oauth = getSharedOAuthSession();
    await oauth.completeAuthorize({
      state: q.state,
      code: q.code,
    });
    res.status(200).type('html').send(`<!doctype html><meta charset="utf-8">
<title>接続しました</title>
<p>Googleドライブに接続しました（調べるだけ・内容はダウンロードしません）。</p>
<p><a href="/">スマートクリーナーにもどる</a></p>`);
  } catch (err) {
    res.status(err.status || 400).type('html').send(`<!doctype html><meta charset="utf-8">
<title>接続できませんでした</title>
<p>接続に失敗しました。もう一度お試しください。</p>
<p class="soft">${String(err.code || '')}</p>
<p><a href="/">スマートクリーナーにもどる</a></p>`);
  }
});

/**
 * Real connect begin. Shows setup when clientId missing — never invents GCP.
 * Returns authUrl for the browser when configured.
 */
app.post('/api/google-drive/connect', requireCsrf, async (req, res) => {
  try {
    const oauth = getSharedOAuthSession();
    const started = oauth.beginAuthorize({ mock: false });
    if (started.needsClientSetup || !started.authUrl) {
      return res.json({
        ok: true,
        connected: false,
        status: 'needs_client_setup',
        labelJa: '接続の準備が必要です',
        mock: false,
        needsClientSetup: true,
        clientConfigured: started.clientConfigured,
        authUrl: null,
        message:
          '実接続にはクライアント設定が必要です。お試し接続なら今すぐ使えます。GCP プロジェクトはこちらでは作成しません。',
        realOrganizeEnabled: false,
      });
    }
    res.json({
      ok: true,
      ...started,
      status: 'authorizing',
      labelJa: 'ブラウザで許可してください',
      message:
        process.env.SCC_DESKTOP_WINDOW === '1'
          ? '許可画面はいつものブラウザで開きます。許可すると、このアプリにもどります。'
          : 'ブラウザで許可すると、このアプリにもどります。',
      desktopWindow: process.env.SCC_DESKTOP_WINDOW === '1',
      realOrganizeEnabled: false,
    });
  } catch (err) {
    res.status(err.status || 400).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
    });
  }
});

/** お試し = mock connect (labeled). Never hits Google network. */
app.post('/api/google-drive/connect-trial', requireCsrf, async (_req, res) => {
  try {
    const oauth = getSharedOAuthSession();
    const started = oauth.beginAuthorize({ mock: true });
    const done = await oauth.completeAuthorize({
      state: started.state,
      code: 'mock-code',
    });
    res.json({
      ...done,
      labelJa: '接続済み（お試し）',
      mock: true,
      message:
        'お試し接続しました（モック）。実アカウントにはつながっていません。調べるだけです。',
      realOrganizeEnabled: false,
    });
  } catch (err) {
    res.status(err.status || 400).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
    });
  }
});

app.post('/api/google-drive/disconnect', requireCsrf, async (_req, res) => {
  try {
    const oauth = getSharedOAuthSession();
    const result = await oauth.disconnect();
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err) });
  }
});

/**
 * Build a Drive survey from the correct API for the current auth mode.
 * Real auth → DriveMetadataApi (never silent mock fallback).
 * Mock auth → mock catalog only.
 */
async function buildGoogleDriveSurvey(options = {}) {
  const oauth = getSharedOAuthSession();
  const status = await oauth.getStatus();
  if (!status.connected) {
    return {
      ok: true,
      status: 'unconnected',
      labelJa: '未接続',
      surveyId: null,
      message: '先に接続してください',
    };
  }

  // Folder-scoped by default (root). Never broad unscoped crawl on real auth.
  const folderId =
    sanitizeDriveFolderId(options.folderId) ||
    (status.mock === true ? null : 'root');
  const pageSize = Number(options.pageSize) || 50;
  const maxEntries = Number(options.maxEntries) || 5000;
  let api;
  if (status.mock === true) {
    api = createMockConnectedDriveApi({
      pageSize,
      files: Array.isArray(options.mockFiles)
        ? options.mockFiles
        : defaultMockDriveFiles(),
    });
  } else {
    // Real path — refuse to invent mock data if token missing mid-flight
    const token = await oauth.getAccessToken();
    if (!token) {
      const err = new Error(
        '実接続なのにトークンがありません（モックへは切り替えません）',
      );
      err.code = 'REAL_AUTH_TOKEN_MISSING';
      err.status = 401;
      throw err;
    }
    api = new DriveMetadataApi({
      mock: false,
      scope: status.scope || DRIVE_METADATA_READONLY_SCOPE,
      getAccessToken: () => oauth.getAccessToken(),
    });
  }

  const gdrive = new GoogleDriveProvider(api);
  const files = [];
  const summary = await gdrive.enumerateMetadata(
    { maxEntries, pageSize, folderId },
    (e) => {
      if (!e.isDir) files.push(e);
    },
  );
  const surveyId = putSurvey(
    {
      provider: 'google_drive',
      complete: summary.complete === true,
      files,
      mock: status.mock === true,
      scope: status.scope || DRIVE_METADATA_READONLY_SCOPE,
      folderId: folderId || null,
    },
    {
      source: options.source || 'google_drive_survey',
      account: status.mock ? 'trial' : 'google',
      storage: 'google_drive',
      mock: status.mock === true,
      scope: status.scope || DRIVE_METADATA_READONLY_SCOPE,
      folderId: folderId || null,
    },
  );
  return {
    ok: true,
    status: 'surveyed',
    labelJa: summary.complete ? '調査完了' : '調査中…',
    surveyId,
    complete: summary.complete === true,
    fileCount: files.length,
    folderId: folderId || null,
    mock: status.mock === true,
    nativeDocCount: summary.nativeDocCount,
    shortcutCount: summary.shortcutCount,
    checksumAbsentCount: summary.checksumAbsentCount,
    message: status.mock
      ? 'お試し調査（モック）です。内容はダウンロードしていません。'
      : 'メタデータのみ取得しました。内容はダウンロードしていません。',
    realOrganizeEnabled: false,
  };
}

/**
 * Enumerate Drive metadata into a server-side survey (no content download).
 * Real auth never silently falls back to mock.
 */
app.post('/api/google-drive/survey', requireCsrf, async (req, res) => {
  try {
    const result = await buildGoogleDriveSurvey({
      folderId: req.body?.folderId,
      pageSize: req.body?.pageSize,
      maxEntries: req.body?.maxEntries,
      mockFiles: req.body?.mockFiles,
      source: 'google_drive_survey',
    });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
      labelJa: '未確認',
    });
  }
});

/**
 * OneDrive (or local sync-folder) metadata survey → surveyStore for compare.
 * Metadata only; never opens content. Scope = named root only (no expand).
 */
app.post('/api/onedrive/survey', requireCsrf, async (req, res) => {
  try {
    const body = req.body || {};
    const provider = new OneDriveProvider();
    const detected = provider.detectRoot();
    const root = body.rootPath
      ? path.resolve(String(body.rootPath))
      : detected.path;
    if (!root || (!detected.exists && !body.rootPath)) {
      const surveyId = putSurvey(
        {
          provider: 'onedrive',
          complete: false,
          files: [],
          mock: false,
        },
        {
          source: 'onedrive_survey_missing',
          account: 'local',
          storage: 'onedrive',
          mock: false,
          rootPath: root || null,
        },
      );
      return res.json({
        ok: true,
        status: 'incomplete',
        labelJa: 'ワンドライブが見つかりません',
        surveyId,
        complete: false,
        fileCount: 0,
        message: 'ワンドライブの場所が見つからないため、比較は未確認になります。',
      });
    }

    // Bound enumeration — selection/root only, never whole disk.
    const files = [];
    const summary = await provider.enumerateMetadata(
      {
        root,
        maxEntries: Number(body.maxEntries) || 5000,
        maxDepth: Number(body.maxDepth) || 8,
      },
      (e) => {
        if (!e.isDir) {
          files.push({
            id: e.path,
            path: e.path,
            name: e.name,
            logicalSize: e.logicalSize,
            locality: e.locality,
            checksumAlgo: null,
            checksum: null,
            isDir: false,
          });
        }
      },
    );
    const surveyId = putSurvey(
      {
        provider: 'onedrive',
        complete: summary.truncated !== true,
        files,
        mock: false,
        rootPath: root,
      },
      {
        source: 'onedrive_survey',
        account: 'local',
        storage: 'onedrive',
        mock: false,
        rootPath: root,
      },
    );
    res.json({
      ok: true,
      status: 'surveyed',
      labelJa: summary.truncated ? '調査中…（上限）' : '調査完了',
      surveyId,
      complete: summary.truncated !== true,
      fileCount: files.length,
      rootPath: root,
      message: 'ワンドライブの一覧だけ調べました。中身は開いていません。',
      realOrganizeEnabled: false,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
      labelJa: '未確認',
    });
  }
});

/**
 * Session-based cross-compare. Rejects client-supplied hash payloads.
 * Uses leftSurveyId / rightSurveyId from server store.
 * Real Drive auth never silently falls back to mock catalog.
 */
app.post('/api/compare/cross', requireCsrf, async (req, res) => {
  try {
    const body = req.body || {};
    rejectClientHashPayload(body);

    let left = null;
    let right = null;

    if (body.leftSurveyId) {
      left = getSurvey(body.leftSurveyId);
      if (!left) {
        return res.status(404).json({
          ok: false,
          error: 'leftSurveyId が見つかりません',
          code: 'SURVEY_NOT_FOUND',
        });
      }
    }
    if (body.rightSurveyId) {
      right = getSurvey(body.rightSurveyId);
      if (!right) {
        return res.status(404).json({
          ok: false,
          error: 'rightSurveyId が見つかりません',
          code: 'SURVEY_NOT_FOUND',
        });
      }
    }

    // Test-only escape hatch — disabled outside tests / explicit env
    if (
      body.allowClientSurveysForTest === true &&
      clientSurveysAllowedForTest()
    ) {
      if (!left && body.left) left = body.left;
      if (!right && body.right) right = body.right;
    }

    const oauth = getSharedOAuthSession();
    const status = await oauth.getStatus();

    if (!right) {
      if (!status.connected) {
        return res.json({
          ok: true,
          status: 'unconnected',
          labelJa: '未接続',
          mock: true,
          message:
            'Googleドライブは未接続です。調べるだけ／無断ダウンロードしません。',
          compare: null,
          realOrganizeEnabled: false,
          deleteMigrateEnabled: false,
        });
      }
      const built = await buildGoogleDriveSurvey({
        folderId: body.folderId,
        pageSize: body.pageSize,
        maxEntries: body.maxEntries,
        source: 'compare_auto_right',
      });
      if (!built.surveyId) {
        return res.json({
          ok: true,
          status: built.status || 'unconnected',
          labelJa: built.labelJa || '未接続',
          mock: status.mock === true,
          message: built.message,
          compare: null,
          realOrganizeEnabled: false,
          deleteMigrateEnabled: false,
        });
      }
      right = getSurvey(built.surveyId);
      right.surveyId = built.surveyId;
    }

    if (!left) {
      // Prefer prior OneDrive survey id from body; else build scoped OD survey
      if (body.buildOneDriveSurvey === true) {
        const od = new OneDriveProvider();
        const detected = od.detectRoot();
        if (detected.exists) {
          const files = [];
          const summary = await od.enumerateMetadata(
            {
              root: detected.path,
              maxEntries: Number(body.maxEntries) || 5000,
              maxDepth: Number(body.maxDepth) || 6,
            },
            (e) => {
              if (!e.isDir) {
                files.push({
                  id: e.path,
                  path: e.path,
                  name: e.name,
                  logicalSize: e.logicalSize,
                  locality: e.locality,
                  checksumAlgo: null,
                  checksum: null,
                });
              }
            },
          );
          const leftId = putSurvey(
            {
              provider: 'onedrive',
              complete: summary.truncated !== true,
              files,
              mock: false,
              rootPath: detected.path,
            },
            {
              source: 'compare_auto_left_onedrive',
              account: 'local',
              storage: 'onedrive',
              mock: false,
              rootPath: detected.path,
            },
          );
          left = getSurvey(leftId);
          left.surveyId = leftId;
        }
      }
      if (!left) {
        const leftId = putSurvey(
          {
            provider: body.leftProvider || 'onedrive',
            complete: false,
            files: [],
            mock: false,
          },
          {
            source: 'compare_auto_left_incomplete',
            account: 'local',
            storage: body.leftProvider || 'onedrive',
            mock: false,
          },
        );
        left = getSurvey(leftId);
        left.surveyId = leftId;
      }
    }

    const compare = crossCompare(left, right);
    res.json({
      ok: true,
      status: 'compared',
      labelJa: compare.bothSurveysComplete
        ? '比較結果（削除・移行なし）'
        : '調査中…（未確認あり）',
      mock: status.mock === true,
      message: '調べるだけです。無断でダウンロードしません。サーバー側調査のみ使用。',
      leftSurveyId: left.surveyId || left.id || null,
      rightSurveyId: right.surveyId || right.id || null,
      leftMeta: {
        storage: left.storage || left.provider,
        mock: left.mock === true,
        account: left.account || null,
      },
      rightMeta: {
        storage: right.storage || right.provider,
        mock: right.mock === true,
        account: right.account || null,
        scope: right.scope || null,
      },
      compare,
      realOrganizeEnabled: false,
      deleteMigrateEnabled: false,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      ok: false,
      error: String(err.message || err),
      code: err.code || null,
    });
  }
});

app.get('/api/history', (_req, res) => {
  res.json(getHistory());
});

app.get('/api/job', (_req, res) => {
  res.json(getJobState());
});

app.post('/api/job/cancel', requireCsrf, (_req, res) => {
  res.json(requestCancel());
});

app.post('/api/pick/folder', requireCsrf, async (_req, res) => {
  try {
    const folder = await pickFolder();
    res.json({ ok: true, folder });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/pick/files', requireCsrf, async (req, res) => {
  try {
    const files = await pickFiles({
      multiselect: req.body?.multiselect !== false,
    });
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/paths/normalize', requireCsrf, (req, res) => {
  try {
    const normalized = normalizeDroppedPaths(req.body?.paths || []);
    res.json({ ok: true, ...normalized });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/scope/confirm', requireCsrf, (req, res) => {
  try {
    const confirm = rebuildConfirmFromClient(req.body);
    res.json(confirm);
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/consent', requireCsrf, (req, res) => {
  try {
    const result = issueConsent({
      modeId: req.body?.modeId,
      folders: req.body?.folders || [],
      files: req.body?.files || [],
      reference: req.body?.reference || null,
      allowContentAnalysis: req.body?.allowContentAnalysis === true,
    });
    if (!result.ok) {
      return res.status(result.status || 400).json(result);
    }
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

app.post('/api/job/start', requireCsrf, async (req, res) => {
  // Always rebuild server-side; never trust client analysis flags alone
  const started = await startConfirmedJob(req.body || {});
  if (!started.ok) {
    return res.status(started.status || 400).json(started);
  }
  res.json(started);
});

app.get('/api/thumb', async (req, res) => {
  try {
    let buf;
    if (req.query.scanRunId && req.query.fileId) {
      buf = await buildThumbBufferByIds(req.query.scanRunId, req.query.fileId);
    } else if (req.query.path) {
      // Legacy path form — still gated to testdata / consent scope
      buf = await buildThumbBuffer(String(req.query.path));
    } else {
      return res
        .status(400)
        .json({ error: 'scanRunId+fileId（推奨）または path が必要です' });
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(buf);
  } catch (err) {
    res.status(403).json({ error: String(err.message || err) });
  }
});

app.get('/api/results', (req, res) => {
  try {
    const scanRunId = Number(req.query.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.json({ ok: true, empty: true });
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const referencePath = req.query.reference || null;
    const l1 = listL1Groups(scanRunId, limit);
    const l3 = listExactGroups(scanRunId, limit, offset);
    const l4Page = listImageSimilarGroupsFiltered(scanRunId, {
      limit,
      offset,
      referencePath,
    });
    let capacity = null;
    try {
      capacity = buildCapacityReport(scanRunId);
    } catch {
      capacity = null;
    }
    const recommendations = buildRecommendations(scanRunId, {
      shaLimit: limit,
      reviewLimit: limit,
    });
    res.json({
      ok: true,
      scanRunId,
      page: { limit, offset },
      totals: {
        l3: countExactGroups(scanRunId),
        l4: countImageSimilarGroups(scanRunId),
        l4Filtered: l4Page.total,
      },
      duplicates: { l1, l3, l4: l4Page.groups },
      recommendations,
      capacity,
      protectRules: listProtectRules(),
      deleteEnabled: false,
      executeEnabled: false,
      organizeTestdataOnly: true,
    });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.get('/api/recommendations', (req, res) => {
  try {
    const scanRunId = Number(req.query.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    res.json({ ok: true, ...buildRecommendations(scanRunId) });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

/** Testdata-only organize APIs — real paths refused (GOAL 04-E). */
app.get('/api/organize/history', (_req, res) => {
  res.json({ ok: true, ...getOrganizeHistory() });
});

app.post('/api/organize/plan', requireCsrf, async (req, res) => {
  try {
    const keepPath = req.body?.keepPath;
    const remove = req.body?.remove || [];
    const check = refuseNonTestdataOrganize([
      keepPath,
      ...remove.map((r) => r.path || r),
    ]);
    if (!check.ok) return res.status(check.status).json(check);
    const result = await createQuarantinePlan({
      keepPath,
      remove,
      scanRunId: req.body?.scanRunId,
      note: req.body?.note,
    });
    if (!result.ok) return res.status(result.status || 400).json(result);
    res.json(result);
  } catch (err) {
    res.status(403).json({
      error: String(err.message || err),
      code: err.code || 'ORGANIZE_REFUSE',
    });
  }
});

app.post('/api/organize/quarantine', requireCsrf, async (req, res) => {
  try {
    // Real organize remains disabled; testdata quarantine only (GOAL 05).
    if (config.realOrganizeEnabled) {
      return res.status(403).json({
        error: '実データ整理は無効です',
        code: 'REAL_ORGANIZE_DISABLED',
      });
    }
    const planId = req.body?.planId;
    if (!planId) return res.status(400).json({ error: 'planId が必要です' });
    const result = await executeQuarantine(planId);
    if (!result.ok) return res.status(result.status || 400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.post('/api/organize/restore', requireCsrf, (req, res) => {
  try {
    const planId = req.body?.planId;
    if (!planId) return res.status(400).json({ error: 'planId が必要です' });
    const result = restoreQuarantine(planId);
    if (!result.ok) return res.status(result.status || 400).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.get('/api/dashboard', async (_req, res) => {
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
  const crit = criticalSafetyChecklist();
  res.json({
    csrfToken,
    phase: config.phase,
    appName: config.appName,
    tagline: config.productTagline,
    safety: {
      bind: '127.0.0.1 only',
      contentRead: false,
      hashing: 'testdata-or-consented-session',
      imageAnalysis: 'testdata-or-consented-session',
      imageFormats: supportedImageExts(),
      deleteMoveRename: false,
      google: 'metadata-readonly-oauth-pkce',
      autoScanOnStart: AUTO_SCAN_ON_START,
      writeRoots: ['data', 'logs', 'reports', 'testdata'],
      critical: crit,
      analysisGateOpen: criticalSafetyAllowsAnalysis(),
      realDataAnalysis: 'consent-gated-verify-on-start',
      onlineOnly: 'held-no-content-read',
      organize: 'testdata-quarantine-only',
      executeInEasyUi: false,
    },
    provider: {
      id: provider.id,
      name: provider.displayName,
      root,
    },
    googleDrive: await (async () => {
      const gd = new GoogleDriveProvider();
      const oauth = getSharedOAuthSession();
      const st = await oauth.getStatus();
      return {
        id: gd.id,
        name: gd.displayName,
        root: {
          path: null,
          exists: st.connected,
          connected: st.connected,
          status: st.status,
          labelJa: st.labelJa,
          mock: st.mock !== false,
          scope: st.scope,
        },
        preferredScope: gd.preferredScope,
      };
    })(),
    testDataDir: config.testDataDir,
    scanning: isScanning(),
    job: getJobState(),
    latestScan: latest || null,
    locality,
    recent,
    duplicates: { l1, l3, l4 },
    protectRules: listProtectRules(),
    capacity,
    history: getHistory(),
  });
});

app.post('/api/scan', requireCsrf, async (req, res) => {
  if (isScanning() || getJobState().running) {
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
      const gate = gateContentAnalysis(classified.abs);
      audit('api_scan_local_requested', {
        by: 'ui',
        root: classified.abs,
        contentAllowed: gate.allowed,
      });
      const result = await runScan({
        target: classified.kind === 'testdata' ? 'testdata' : 'local_folder',
        root: classified.abs,
        maxEntries: Number(req.body?.maxEntries) || config.maxEntries,
        maxDepth: Number(req.body?.maxDepth) || config.maxDepth,
      });
      return res.json({
        ok: true,
        ...result,
        contentAnalysis: gate,
      });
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
    if (!criticalSafetyAllowsAnalysis()) {
      return res.status(403).json({
        error: '重大安全チェック未通過のため内容解析をブロックしました',
      });
    }
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const run = getLatestScanSummary();
    const row = getDb().prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId) || run;
    if (!row) return res.status(400).json({ error: 'スキャンがありません' });
    const gate = gateContentAnalysis(row.root_path, 'SHA-256', {
      consentId: req.body?.consentId,
    });
    if (!gate.allowed) {
      return res.status(403).json({
        error: gate.reason,
        code: gate.code || 'REAL_DATA_NEEDS_CONSENT',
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
    if (!criticalSafetyAllowsAnalysis()) {
      return res.status(403).json({
        error: '重大安全チェック未通過のため内容解析をブロックしました',
      });
    }
    const scanRunId = Number(req.body?.scanRunId) || getLatestScanSummary()?.id;
    if (!scanRunId) return res.status(400).json({ error: 'scanRunId がありません' });
    const row =
      getDb().prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId) ||
      getLatestScanSummary();
    if (!row) return res.status(400).json({ error: 'スキャンがありません' });
    const gate = gateContentAnalysis(row.root_path, '画像解析', {
      consentId: req.body?.consentId,
    });
    if (!gate.allowed) {
      return res.status(403).json({
        error: gate.reason,
        code: gate.code || 'REAL_DATA_NEEDS_CONSENT',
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

/** Dev/testdata engine — disabled in packaged install (strip personal/dev APIs). */
app.post('/api/engine/run', requireCsrf, async (req, res) => {
  if (process.env.SCC_INSTALL_MODE === '1') {
    return res.status(403).json({
      error: 'インストール版では開発用エンジン API は無効です',
      code: 'DEV_API_STRIPPED',
    });
  }
  if (isScanning() || getJobState().running) {
    return res.status(409).json({ error: 'スキャン実行中です' });
  }
  if (!criticalSafetyAllowsAnalysis()) {
    return res.status(403).json({
      error: '重大安全チェック未通過のためエンジンをブロックしました',
    });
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

/** Explicit delete UI endpoint — always blocked (no working delete). */
app.post('/api/delete', requireCsrf, (_req, res) => {
  const blocked = blockDestructiveAction('delete');
  audit('blocked_action', { action: 'delete', via: '/api/delete' });
  res.status(403).json({
    error: '削除はできません（安全のため無効です）',
    blocked: true,
    detail: blocked.error,
  });
});

/**
 * Google sign-in must leave the dedicated window.
 * Only https://accounts.google.com/ is allowed, and only when the desktop launcher set the flag.
 */
function googleAuthUrlOrNull(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'accounts.google.com') return null;
  if (url.username || url.password) return null;
  return url.toString();
}

app.post('/api/desktop/open-browser', requireCsrf, (req, res) => {
  if (process.env.SCC_DESKTOP_WINDOW !== '1') {
    return res.status(404).json({ error: 'not found' });
  }
  const url = googleAuthUrlOrNull(req.body?.url);
  if (!url) {
    return res.status(400).json({
      error: '許可画面として開けるアドレスではありません',
      blocked: true,
    });
  }
  if (process.platform !== 'win32') {
    return res.status(400).json({ error: 'この起動方法は Windows 専用です' });
  }
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
  res.json({ ok: true, opened: true });
});

/** Launcher-only stop. Token is never accepted from the page. */
app.post('/api/desktop/shutdown', (req, res) => {
  const expected = process.env.SCC_SHUTDOWN_TOKEN || '';
  if (!expected) return res.status(404).json({ error: 'not found' });
  const got = req.get('x-scc-shutdown') || '';
  if (got !== expected) {
    return res.status(403).json({ error: '終了できません', blocked: true });
  }
  res.json({ ok: true, stopping: true });
  setTimeout(() => {
    try {
      requestCancel();
    } catch {
      /* no running job */
    }
    try {
      closeDb();
    } catch {
      /* already closed */
    }
    process.exit(0);
  }, 150);
});

function listenWithPortFallback(startPort, attempts = 5) {
  let port = startPort;
  let left = attempts;
  let settled = false;
  const tryListen = () => {
    const server = app.listen(port, config.host, () => {
      settled = true;
      config.port = port;
      const url = `http://${config.host}:${port}/`;
      console.log(`${config.appName} ${config.phase}`);
      console.log(`かんたん画面: ${url}`);
      console.log(`詳細画面: ${url}admin.html`);
      console.log(`DB: ${config.dbPath}`);
      console.log(
        'Bind: 127.0.0.1 のみ / 削除・改名なし / 起動時自動調査なし / 実データ内容解析はセッション同意時のみ',
      );
      audit('server_start', {
        url,
        phase: config.phase,
        port,
        autoScanOnStart: AUTO_SCAN_ON_START,
        critical: runCriticalSafetyProbes().allPass,
      });
    });
    server.on('error', (err) => {
      if (settled) return;
      if (err && err.code === 'EADDRINUSE' && left > 1) {
        left -= 1;
        port += 1;
        console.warn(`ポート使用中のため ${port} を試します…`);
        tryListen();
      } else {
        console.error(err);
        process.exit(1);
      }
    });
  };
  tryListen();
}

listenWithPortFallback(config.port);
