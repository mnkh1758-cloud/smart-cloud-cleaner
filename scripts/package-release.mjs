/**
 * GOAL 05 FINAL packaging — one path only:
 * SmartCleaner_Setup.exe + SmartCleaner-payload.zip → one distribution ZIP.
 * Bundles Node runtime + prod node_modules (no Electron, no user npm install).
 * Output stays under dist/release/ (never commit binaries).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const DIST = path.join(APP_ROOT, 'dist');
const STAGING = path.join(DIST, 'staging', 'SmartCleaner');
const RELEASE = path.join(DIST, 'release');
const NODE_VERSION = process.env.SCC_BUNDLE_NODE || '22.21.1';
const NODE_ZIP_NAME = `node-v${NODE_VERSION}-win-x64.zip`;
const NODE_URL = `https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ZIP_NAME}`;
const SHASUMS_URL = `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`;
const CACHE = path.join(DIST, 'cache');
const DOWNLOAD_TIMEOUT_MS = Number(process.env.SCC_NODE_DL_TIMEOUT_MS || 180_000);
const DOWNLOAD_MAX_ATTEMPTS = Number(process.env.SCC_NODE_DL_ATTEMPTS || 3);

function log(...args) {
  console.log('[package]', ...args);
}

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

function copyFile(src, dest) {
  mkdirp(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

function copyDirFiltered(src, dest, filter) {
  mkdirp(dest);
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    const st = fs.statSync(from);
    if (!filter(from, name, st)) continue;
    if (st.isDirectory()) copyDirFiltered(from, to, filter);
    else copyFile(from, to);
  }
}

function sha256FileSync(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: false,
    ...opts,
  });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${r.status}`);
  }
}

function findCsc() {
  const candidates = [
    path.join(
      process.env.WINDIR || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    ),
    path.join(
      process.env.WINDIR || 'C:\\Windows',
      'Microsoft.NET',
      'Framework',
      'v4.0.30319',
      'csc.exe',
    ),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function httpGetBuffer(url, attempt = 1) {
  return new Promise((resolve, reject) => {
    const get = url.startsWith('https') ? https.get : http.get;
    const req = get(url, { timeout: DOWNLOAD_TIMEOUT_MS }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        httpGetBuffer(res.headers.location, attempt).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`GET ${url} → ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => {
      req.destroy(new Error(`timeout ${DOWNLOAD_TIMEOUT_MS}ms: ${url}`));
    });
    req.on('error', reject);
  }).catch(async (err) => {
    if (attempt >= DOWNLOAD_MAX_ATTEMPTS) throw err;
    log(`retry ${attempt}/${DOWNLOAD_MAX_ATTEMPTS} after`, err.message);
    await new Promise((r) => setTimeout(r, 1500 * attempt));
    return httpGetBuffer(url, attempt + 1);
  });
}

function downloadToFile(url, dest, attempt = 1) {
  return new Promise((resolve, reject) => {
    mkdirp(path.dirname(dest));
    const partial = `${dest}.partial`;
    if (fs.existsSync(partial)) fs.unlinkSync(partial);
    const file = createWriteStream(partial);
    const get = url.startsWith('https') ? https.get : http.get;
    const req = get(url, { timeout: DOWNLOAD_TIMEOUT_MS }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(partial);
        downloadToFile(res.headers.location, dest, attempt).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        file.close();
        try {
          fs.unlinkSync(partial);
        } catch {
          /* ignore */
        }
        reject(new Error(`download failed ${res.statusCode} ${url}`));
        return;
      }
      pipeline(res, file)
        .then(() => {
          fs.renameSync(partial, dest);
          resolve(dest);
        })
        .catch(reject);
    });
    req.on('timeout', () => {
      req.destroy(new Error(`timeout ${DOWNLOAD_TIMEOUT_MS}ms: ${url}`));
    });
    req.on('error', (err) => {
      try {
        file.close();
        fs.unlinkSync(partial);
      } catch {
        /* ignore */
      }
      reject(err);
    });
  }).catch(async (err) => {
    if (attempt >= DOWNLOAD_MAX_ATTEMPTS) {
      throw new Error(
        `Node download aborted after ${DOWNLOAD_MAX_ATTEMPTS} attempts: ${err.message}`,
      );
    }
    log(`download retry ${attempt}/${DOWNLOAD_MAX_ATTEMPTS}:`, err.message);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
    return downloadToFile(url, dest, attempt + 1);
  });
}

async function fetchExpectedSha256() {
  log('fetching SHASUMS256.txt');
  const body = (await httpGetBuffer(SHASUMS_URL)).toString('utf8');
  const line = body.split(/\r?\n/).find((l) => l.trim().endsWith(NODE_ZIP_NAME));
  if (!line) {
    throw new Error(`SHASUMS256.txt missing entry for ${NODE_ZIP_NAME}`);
  }
  const sha = line.trim().split(/\s+/)[0].toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha)) {
    throw new Error(`invalid sha in SHASUMS: ${sha}`);
  }
  return sha;
}

async function ensureNodeZip() {
  mkdirp(CACHE);
  const zipPath = path.join(CACHE, NODE_ZIP_NAME);
  const metaPath = path.join(CACHE, `${NODE_ZIP_NAME}.sha256`);
  const expected = await fetchExpectedSha256();

  if (fs.existsSync(zipPath)) {
    const actual = sha256FileSync(zipPath);
    if (actual === expected) {
      log('reusing cached node zip (SHA-256 OK)', zipPath);
      fs.writeFileSync(metaPath, `${expected}\n`, 'utf8');
      return { zipPath, sha256: expected };
    }
    log('cached zip SHA mismatch — re-downloading');
    fs.unlinkSync(zipPath);
  }

  log('downloading', NODE_URL);
  await downloadToFile(NODE_URL, zipPath);
  const actual = sha256FileSync(zipPath);
  if (actual !== expected) {
    try {
      fs.unlinkSync(zipPath);
    } catch {
      /* ignore */
    }
    throw new Error(
      `Node zip integrity failed: expected ${expected}, got ${actual}`,
    );
  }
  // Size alone is never enough; SHA must match (enforced above).
  if (fs.statSync(zipPath).size < 1_000_000) {
    throw new Error('Node zip suspiciously small after SHA check');
  }
  fs.writeFileSync(metaPath, `${expected}\n`, 'utf8');
  log('node zip verified', expected);
  return { zipPath, sha256: expected };
}

function extractZip(zipPath, dest) {
  mkdirp(dest);
  const tar = spawnSync('tar', ['-xf', zipPath, '-C', dest], { stdio: 'inherit' });
  if (tar.status === 0) return;
  run('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`,
  ]);
}

function stageApp() {
  rmrf(STAGING);
  mkdirp(STAGING);

  const denyNames = new Set([
    'node_modules',
    'data',
    'logs',
    'reports',
    'dist',
    '.git',
    '.cursor',
  ]);

  copyDirFiltered(APP_ROOT, STAGING, (full, name) => {
    if (denyNames.has(name)) return false;
    if (name === '.env' || name.startsWith('.env.')) return false;
    if (
      name.endsWith('.sqlite') ||
      name.endsWith('.sqlite-wal') ||
      name.endsWith('.sqlite-shm')
    ) {
      return false;
    }
    if (full.includes(`${path.sep}testdata${path.sep}`)) {
      if (name.endsWith('.bin') || name.endsWith('.zip')) return false;
      if (
        /^g0[45]-scale/.test(name) ||
        name === 'g05-decode-100' ||
        name === 'g05-decode-1k'
      ) {
        return false;
      }
      if (name === '.quarantine') return false;
    }
    return true;
  });

  for (const d of ['data', 'logs', 'reports']) {
    mkdirp(path.join(STAGING, d));
    fs.writeFileSync(path.join(STAGING, d, '.gitkeep'), '');
  }
  mkdirp(path.join(STAGING, 'testdata', 'images'));
  fs.writeFileSync(path.join(STAGING, 'testdata', 'images', '.gitkeep'), '');

  const pkg = JSON.parse(
    fs.readFileSync(path.join(STAGING, 'package.json'), 'utf8'),
  );
  pkg.description = 'Smart Cleaner — packaged install (GOAL-05-FINAL)';
  fs.writeFileSync(
    path.join(STAGING, 'package.json'),
    JSON.stringify(pkg, null, 2),
    'utf8',
  );

  // Ship LICENSE note for bundled Node
  fs.writeFileSync(
    path.join(STAGING, 'THIRD_PARTY_NOTICES.txt'),
    [
      'Smart Cleaner distribution includes:',
      `- Node.js v${NODE_VERSION} (https://nodejs.org/) — see runtime/LICENSE / runtime/*.md`,
      '- npm packages listed in package.json dependencies (express, sharp, koffi, …)',
      '',
      'This package does not include developer databases, .env secrets, or personal photos.',
      'The desktop window uses Microsoft Edge already installed on Windows. Edge is not bundled.',
      '',
    ].join('\r\n'),
    'utf8',
  );
}

async function stageRuntime(nodeZip) {
  const extractTo = path.join(DIST, 'staging', '_node_extract');
  rmrf(extractTo);
  extractZip(nodeZip, extractTo);
  const entries = fs.readdirSync(extractTo);
  const nodeRoot = path.join(extractTo, entries[0]);
  const runtime = path.join(STAGING, 'runtime');
  mkdirp(runtime);
  for (const name of fs.readdirSync(nodeRoot)) {
    if (
      name === 'node.exe' ||
      name.endsWith('.dll') ||
      name.endsWith('.txt') ||
      name.endsWith('.md') ||
      name === 'LICENSE'
    ) {
      const from = path.join(nodeRoot, name);
      const st = fs.statSync(from);
      if (st.isFile()) copyFile(from, path.join(runtime, name));
    }
  }
  if (!fs.existsSync(path.join(runtime, 'node.exe'))) {
    throw new Error('runtime/node.exe missing after extract');
  }
  // Confirm bundled node version
  const ver = spawnSync(path.join(runtime, 'node.exe'), ['-v'], {
    encoding: 'utf8',
  });
  if (ver.status !== 0) throw new Error('bundled node.exe failed -v');
  const reported = String(ver.stdout || '').trim();
  log('bundled node version', reported);
  if (!reported.includes(NODE_VERSION)) {
    throw new Error(
      `bundled node version mismatch: got ${reported}, expected v${NODE_VERSION}`,
    );
  }
}

function npmInstallProd() {
  log('npm ci --omit=dev in staging');
  const r = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['ci', '--omit=dev'],
    { cwd: STAGING, stdio: 'inherit', shell: true, env: process.env },
  );
  if (r.status !== 0) {
    log('npm ci failed, trying npm install --omit=dev');
    run(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['install', '--omit=dev'],
      { cwd: STAGING, shell: true },
    );
  }
  // Sanity: required native/deps present
  for (const rel of [
    'node_modules/express',
    'node_modules/sharp',
    'node_modules/koffi',
  ]) {
    if (!fs.existsSync(path.join(STAGING, rel))) {
      throw new Error(`staging missing ${rel}`);
    }
  }
}

function zipPayload() {
  mkdirp(RELEASE);
  const zipPath = path.join(RELEASE, 'SmartCleaner-payload.zip');
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  const tar = spawnSync('tar', ['-a', '-cf', zipPath, '-C', STAGING, '.'], {
    stdio: 'inherit',
  });
  if (tar.status !== 0) {
    run('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path (Join-Path '${STAGING.replace(/'/g, "''")}' '*') -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ]);
  }
  return zipPath;
}

function compileSetup() {
  const csc = findCsc();
  if (!csc) throw new Error('csc.exe not found');
  const cs = path.join(__dirname, 'installer', 'SetupMain.cs');
  const out = path.join(RELEASE, 'SmartCleaner_Setup.exe');
  log('compiling', out);
  run(csc, [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    `/out:${out}`,
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    '/r:System.Windows.Forms.dll',
    cs,
  ]);
  return out;
}

function zipDistribution(setupPath, zipPath) {
  const bundle = path.join(RELEASE, 'SmartCleaner_Setup_Bundle.zip');
  if (fs.existsSync(bundle)) fs.unlinkSync(bundle);
  // One handoff ZIP: Setup.exe + payload sibling
  const tar = spawnSync(
    'tar',
    [
      '-a',
      '-cf',
      bundle,
      '-C',
      RELEASE,
      path.basename(setupPath),
      path.basename(zipPath),
      'README-INSTALL.txt',
    ],
    { stdio: 'inherit' },
  );
  if (tar.status !== 0) {
    run('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -LiteralPath @('${setupPath.replace(/'/g, "''")}','${zipPath.replace(/'/g, "''")}','${path.join(RELEASE, 'README-INSTALL.txt').replace(/'/g, "''")}') -DestinationPath '${bundle.replace(/'/g, "''")}' -Force`,
    ]);
  }
  return bundle;
}

function writeInstallReadme() {
  const p = path.join(RELEASE, 'README-INSTALL.txt');
  fs.writeFileSync(
    p,
    [
      'Smart Cleaner — 正式配布（GOAL 06 DESKTOP）',
      '',
      '同梱物:',
      '  SmartCleaner_Setup.exe     … インストーラ（管理者権限不要）',
      '  SmartCleaner-payload.zip   … プログラム本体 + 同梱 Node + node_modules',
      '',
      '手順:',
      '  1. このフォルダ（または Bundle ZIP を展開した場所）で Setup を実行',
      '  2. プログラム: %LOCALAPPDATA%\\Programs\\SmartCleaner',
      '  3. データ: %LOCALAPPDATA%\\SmartCleaner',
      '  4. 起動: デスクトップの「Smart Cleaner (配布版)」または scripts\\SmartCleaner.vbs',
      '     アドレスの入力は不要です。専用の画面が開きます。',
      '',
      '注意:',
      '  - npm install は不要です',
      '  - 開発用 %LOCALAPPDATA%\\SmartCloudCleaner は変更しません',
      '  - デスクトップの既存「Smart Cleaner.lnk」は上書きしません',
      '  - コード署名なし（SmartScreen 警告の可能性あり）',
      '  - 実ファイル整理 API は無効です',
      '',
    ].join('\r\n'),
    'utf8',
  );
  return p;
}

function writeManifest({ setupPath, zipPath, bundlePath, nodeSha256 }) {
  const manifest = {
    createdAt: new Date().toISOString(),
    phase: 'GOAL-06-DESKTOP',
    packageMethod: 'SmartCleaner_Setup.exe + payload → one Bundle ZIP',
    nodeVersion: NODE_VERSION,
    nodeZipSha256: nodeSha256,
    setup: {
      path: setupPath,
      sha256: sha256FileSync(setupPath),
      size: fs.statSync(setupPath).size,
    },
    payload: {
      path: zipPath,
      sha256: sha256FileSync(zipPath),
      size: fs.statSync(zipPath).size,
    },
    distributionBundle: {
      path: bundlePath,
      sha256: sha256FileSync(bundlePath),
      size: fs.statSync(bundlePath).size,
    },
    installDir: '%LOCALAPPDATA%\\Programs\\SmartCleaner',
    dataDir: '%LOCALAPPDATA%\\SmartCleaner',
    refusesDevOverwrite: '%LOCALAPPDATA%\\SmartCloudCleaner',
    desktopShortcutPolicy:
      'Never overwrite Smart Cleaner.lnk; optional Smart Cleaner (配布版).lnk',
    signed: false,
    note: 'コード署名なし。SmartScreen 警告の可能性あり。巨大バイナリは git に入れない。',
  };
  const out = path.join(RELEASE, 'manifest.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2), 'utf8');
  log('manifest', out);
  return manifest;
}

async function main() {
  log('APP_ROOT', APP_ROOT);
  mkdirp(CACHE);
  mkdirp(RELEASE);
  stageApp();
  const { zipPath: nodeZip, sha256: nodeSha256 } = await ensureNodeZip();
  await stageRuntime(nodeZip);
  npmInstallProd();
  const zipPath = zipPayload();
  const setupPath = compileSetup();
  writeInstallReadme();
  const bundlePath = zipDistribution(setupPath, zipPath);
  const manifest = writeManifest({
    setupPath,
    zipPath,
    bundlePath,
    nodeSha256,
  });
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
