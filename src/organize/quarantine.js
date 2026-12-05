/**
 * Testdata-only quarantine organize (GOAL 04-E / GOAL 05-A harden).
 * Prefer quarantine under testdata/.quarantine/ over Recycle Bin.
 * Real-data paths are always refused. No Windows Recycle Bin integration.
 *
 * Safety (GOAL 05-A):
 * - Plans require SHA for keep + each remove (no path-only plans)
 * - keep SHA must equal every remove SHA (exact duplicate only)
 * - Pre-exec rehash before any move
 * - History integrity checks before execute/restore
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { audit } from '../db.js';
import {
  assertWritablePath,
  classifyScanRoot,
  resolveCanonicalUnder,
  requireResolvedRealpath,
} from '../safety/pathPolicy.js';
import { sha256File, sha256AllowedForPath } from '../hash/sha256.js';
import { isProtectedPath } from '../protect/registry.js';

const HISTORY_FILE = () =>
  path.join(config.dataDir, 'organize-history.json');

function quarantineRoot() {
  return path.join(config.testDataDir, '.quarantine');
}

function ensureUnderTestdata(abs) {
  const td = path.resolve(config.testDataDir);
  const prefix = td.endsWith(path.sep) ? td : td + path.sep;
  const resolved = path.resolve(abs);
  if (
    resolved.toLowerCase() === td.toLowerCase() ||
    resolved.toLowerCase().startsWith(prefix.toLowerCase())
  ) {
    // Prefer canonical when resolvable; refuse unresolved existing realpath.
    const canon = requireResolvedRealpath(resolved, 'organize');
    const under =
      resolveCanonicalUnder(td, canon) ||
      (canon.toLowerCase() === td.toLowerCase() ||
      canon.toLowerCase().startsWith(prefix.toLowerCase())
        ? canon
        : null);
    if (!under) {
      const err = new Error(
        '整理はテスト用データ配下のみです（実データの整理は拒否）',
      );
      err.code = 'ORGANIZE_REFUSE_NON_TESTDATA';
      throw err;
    }
    return under;
  }
  const err = new Error(
    '整理はテスト用データ配下のみです（実データの整理は拒否）',
  );
  err.code = 'ORGANIZE_REFUSE_NON_TESTDATA';
  throw err;
}

function assertNotProtected(filePath) {
  const prot = isProtectedPath(filePath);
  if (prot.protected) {
    const err = new Error(`保護対象のため隔離できません: ${filePath}`);
    err.code = 'ORGANIZE_PROTECTED';
    throw err;
  }
}

function normalizeSha(value) {
  const s = String(value || '')
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(s)) return null;
  return s;
}

function readHistory() {
  try {
    const file = assertWritablePath(HISTORY_FILE(), 'organize-history');
    if (!fs.existsSync(file)) return { plans: [], version: 1 };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.plans)) {
      return { plans: [], version: 1, integrity: 'reset_invalid' };
    }
    return { version: 1, ...raw, plans: raw.plans };
  } catch {
    return { plans: [], version: 1 };
  }
}

function writeHistory(data) {
  const file = assertWritablePath(HISTORY_FILE(), 'organize-history');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    plans: Array.isArray(data.plans) ? data.plans : [],
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
}

/**
 * Validate a stored plan shape (history integrity).
 * Rejects path-only / tampered / incomplete plans.
 */
export function assertPlanIntegrity(plan) {
  if (!plan || typeof plan !== 'object') {
    const err = new Error('履歴の計画が不正です');
    err.code = 'HISTORY_INTEGRITY';
    throw err;
  }
  if (!plan.planId || typeof plan.planId !== 'string') {
    const err = new Error('履歴の planId が不正です');
    err.code = 'HISTORY_INTEGRITY';
    throw err;
  }
  const keepSha = normalizeSha(plan.keepSha256);
  if (!keepSha) {
    const err = new Error('履歴に keep SHA がありません（path-only 拒否）');
    err.code = 'HISTORY_INTEGRITY';
    throw err;
  }
  if (!plan.keepPath || typeof plan.keepPath !== 'string') {
    const err = new Error('履歴の keepPath が不正です');
    err.code = 'HISTORY_INTEGRITY';
    throw err;
  }
  if (!Array.isArray(plan.remove) || plan.remove.length === 0) {
    const err = new Error('履歴の remove が不正です');
    err.code = 'HISTORY_INTEGRITY';
    throw err;
  }
  for (const item of plan.remove) {
    const sha = normalizeSha(item?.sha256);
    if (!item?.path || !sha) {
      const err = new Error('履歴に path-only / SHA 欠落があります');
      err.code = 'HISTORY_INTEGRITY';
      throw err;
    }
    if (sha !== keepSha) {
      const err = new Error('履歴の keep/remove SHA が一致しません');
      err.code = 'HISTORY_INTEGRITY';
      throw err;
    }
  }
  return { keepSha };
}

export function getOrganizeHistory() {
  return readHistory();
}

/**
 * Refuse helper for API / tests — non-testdata always blocked.
 */
export function assertOrganizeAllowed(paths) {
  const list = Array.isArray(paths) ? paths : [paths];
  for (const p of list) {
    try {
      const kind = classifyScanRoot(
        fs.existsSync(p) && fs.statSync(p).isDirectory()
          ? p
          : path.dirname(p),
      ).kind;
      if (kind !== 'testdata') {
        ensureUnderTestdata(p);
      } else {
        ensureUnderTestdata(p);
      }
    } catch (err) {
      if (err.code === 'ORGANIZE_REFUSE_NON_TESTDATA') throw err;
      if (err.code === 'REALPATH_UNRESOLVED') throw err;
      ensureUnderTestdata(p);
    }
  }
  return true;
}

/**
 * Rehash preflight: verify each candidate still matches expected SHA.
 */
export async function rehashPreflight(items) {
  const results = [];
  for (const item of items) {
    const abs = ensureUnderTestdata(item.path);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      results.push({
        path: abs,
        ok: false,
        reason: 'missing',
      });
      continue;
    }
    if (!sha256AllowedForPath(abs)) {
      results.push({ path: abs, ok: false, reason: 'hash_not_allowed' });
      continue;
    }
    const digest = await sha256File(abs);
    const expected = normalizeSha(item.expectedSha256 || item.sha256);
    if (!expected) {
      results.push({
        path: abs,
        ok: false,
        reason: 'sha_required',
        actual: digest,
      });
      continue;
    }
    if (digest.toLowerCase() !== expected) {
      results.push({
        path: abs,
        ok: false,
        reason: 'sha_mismatch',
        actual: digest,
        expected,
      });
      continue;
    }
    results.push({ path: abs, ok: true, sha256: digest.toLowerCase() });
  }
  const allOk = results.every((r) => r.ok);
  return { ok: allOk, results };
}

/**
 * Create a quarantine plan (does not move files yet).
 * Requires keepSha256 + per-remove sha256; keep and remove must match.
 * @param {{ keepPath: string, keepSha256?: string, remove: Array<{path:string, sha256?:string}>, scanRunId?: number, note?: string }} payload
 */
export async function createQuarantinePlan(payload) {
  const keepPath = ensureUnderTestdata(payload.keepPath);
  const remove = (payload.remove || []).map((r) => ({
    path: ensureUnderTestdata(r.path || r),
    sha256: normalizeSha(r.sha256 || r.expectedSha256),
  }));
  if (!remove.length) {
    return { ok: false, status: 400, error: '隔離対象がありません' };
  }
  // No path-only plans: every remove needs SHA up front (or we hash keep and require match).
  for (const r of remove) {
    if (!r.sha256) {
      return {
        ok: false,
        status: 400,
        error: 'path-only の計画は拒否します（remove に SHA-256 が必要）',
        code: 'SHA_REQUIRED',
      };
    }
  }

  for (const r of remove) {
    assertNotProtected(r.path);
    if (
      path.resolve(r.path).toLowerCase() === path.resolve(keepPath).toLowerCase()
    ) {
      return { ok: false, status: 400, error: '残すファイルを隔離対象にできません' };
    }
  }
  assertNotProtected(keepPath);

  if (!fs.existsSync(keepPath) || !fs.statSync(keepPath).isFile()) {
    return { ok: false, status: 400, error: '残すファイルが見つかりません' };
  }
  if (!sha256AllowedForPath(keepPath)) {
    return { ok: false, status: 403, error: '残すファイルのハッシュ取得が拒否されました' };
  }

  const keepDigest = (await sha256File(keepPath)).toLowerCase();
  const providedKeep = normalizeSha(payload.keepSha256);
  if (providedKeep && providedKeep !== keepDigest) {
    return {
      ok: false,
      status: 409,
      error: '残すファイルの SHA が一致しません',
      code: 'KEEP_SHA_MISMATCH',
      expected: providedKeep,
      actual: keepDigest,
    };
  }

  // keep/remove must be exact SHA matches (safer recommend → organize)
  for (const r of remove) {
    if (r.sha256 !== keepDigest) {
      return {
        ok: false,
        status: 409,
        error: 'keep と remove の SHA が一致しません（完全一致のみ隔離可）',
        code: 'KEEP_REMOVE_SHA_MISMATCH',
        keepSha256: keepDigest,
        removeSha256: r.sha256,
        path: r.path,
      };
    }
  }

  const preflight = await rehashPreflight(
    remove.map((r) => ({ path: r.path, expectedSha256: r.sha256 })),
  );
  if (!preflight.ok) {
    return {
      ok: false,
      status: 409,
      error: '事前ハッシュ確認に失敗しました（内容が変わったか欠落）',
      code: 'PREFLIGHT_FAIL',
      preflight,
    };
  }

  const planId = crypto.randomBytes(8).toString('hex');
  const plan = {
    planId,
    createdAt: new Date().toISOString(),
    status: 'planned',
    scanRunId: payload.scanRunId || null,
    keepPath,
    keepSha256: keepDigest,
    remove: preflight.results.map((r) => ({
      path: r.path,
      sha256: r.sha256,
    })),
    note: payload.note || null,
    quarantineDir: path.join(quarantineRoot(), planId),
  };

  assertPlanIntegrity(plan);

  const hist = readHistory();
  hist.plans = [plan, ...(hist.plans || [])].slice(0, 50);
  writeHistory(hist);
  audit('organize_plan_created', { planId, count: plan.remove.length });
  return { ok: true, plan, preflight };
}

/**
 * Execute quarantine: rehash again, then move files into testdata/.quarantine/<planId>/.
 */
export async function executeQuarantine(planId) {
  const hist = readHistory();
  const plan = (hist.plans || []).find((p) => p.planId === planId);
  if (!plan) {
    return { ok: false, status: 404, error: '計画が見つかりません' };
  }
  if (plan.status === 'quarantined') {
    return { ok: true, plan, already: true };
  }
  if (plan.status === 'restored') {
    return { ok: false, status: 409, error: '復元済みの計画は再隔離できません' };
  }

  try {
    assertPlanIntegrity(plan);
  } catch (err) {
    return {
      ok: false,
      status: 409,
      error: String(err.message || err),
      code: err.code || 'HISTORY_INTEGRITY',
    };
  }

  ensureUnderTestdata(plan.keepPath);

  // Pre-exec rehash: keep + remove must still match stored SHAs
  const rehashItems = [
    { path: plan.keepPath, expectedSha256: plan.keepSha256 },
    ...plan.remove.map((r) => ({
      path: r.path,
      expectedSha256: r.sha256,
    })),
  ];
  const preExec = await rehashPreflight(rehashItems);
  if (!preExec.ok) {
    audit('organize_pre_exec_rehash_failed', {
      planId,
      results: preExec.results.filter((r) => !r.ok),
    });
    return {
      ok: false,
      status: 409,
      error: '実行直前の再ハッシュに失敗しました（内容変更または欠落）',
      code: 'PRE_EXEC_REHASH_FAIL',
      preflight: preExec,
    };
  }

  const qDir = assertWritablePath(
    path.join(quarantineRoot(), plan.planId),
    'quarantine',
  );
  fs.mkdirSync(qDir, { recursive: true });

  const moved = [];
  try {
    for (const item of plan.remove) {
      const src = ensureUnderTestdata(item.path);
      assertNotProtected(src);
      if (!fs.existsSync(src)) {
        throw new Error(`隔離元がありません: ${src}`);
      }
      const destName = `${moved.length.toString().padStart(3, '0')}_${path.basename(src)}`;
      const dest = path.join(qDir, destName);
      fs.renameSync(src, dest);
      moved.push({
        originalPath: src,
        quarantinePath: dest,
        sha256: item.sha256,
      });
    }
  } catch (err) {
    // Best-effort rollback of partial moves
    for (const m of moved.reverse()) {
      try {
        if (!fs.existsSync(m.originalPath) && fs.existsSync(m.quarantinePath)) {
          fs.renameSync(m.quarantinePath, m.originalPath);
        }
      } catch {
        /* ignore */
      }
    }
    audit('organize_quarantine_failed', {
      planId,
      error: String(err.message || err),
    });
    return {
      ok: false,
      status: 500,
      error: String(err.message || err),
    };
  }

  plan.status = 'quarantined';
  plan.quarantinedAt = new Date().toISOString();
  plan.moved = moved;
  writeHistory(hist);
  audit('organize_quarantined', { planId, count: moved.length });
  return { ok: true, plan };
}

/**
 * Restore quarantined files to original paths.
 */
export function restoreQuarantine(planId) {
  const hist = readHistory();
  const plan = (hist.plans || []).find((p) => p.planId === planId);
  if (!plan) {
    return { ok: false, status: 404, error: '計画が見つかりません' };
  }
  try {
    assertPlanIntegrity(plan);
  } catch (err) {
    return {
      ok: false,
      status: 409,
      error: String(err.message || err),
      code: err.code || 'HISTORY_INTEGRITY',
    };
  }
  if (plan.status !== 'quarantined' || !Array.isArray(plan.moved)) {
    return {
      ok: false,
      status: 409,
      error: '隔離済みの計画のみ復元できます',
    };
  }

  const restored = [];
  try {
    for (const m of plan.moved) {
      const dest = ensureUnderTestdata(m.originalPath);
      const src = assertWritablePath(m.quarantinePath, 'quarantine');
      if (!fs.existsSync(src)) {
        throw new Error(`隔離先がありません: ${src}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (fs.existsSync(dest)) {
        throw new Error(`復元先に既にファイルがあります: ${dest}`);
      }
      fs.renameSync(src, dest);
      restored.push(dest);
    }
  } catch (err) {
    audit('organize_restore_failed', {
      planId,
      error: String(err.message || err),
    });
    return { ok: false, status: 500, error: String(err.message || err) };
  }

  plan.status = 'restored';
  plan.restoredAt = new Date().toISOString();
  writeHistory(hist);
  audit('organize_restored', { planId, count: restored.length });
  return { ok: true, plan, restored };
}

/** Refuse real-data organize in one place for APIs. */
export function refuseNonTestdataOrganize(paths) {
  try {
    assertOrganizeAllowed(paths);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      status: 403,
      error: String(err.message || err),
      code: err.code || 'ORGANIZE_REFUSE_NON_TESTDATA',
    };
  }
}
