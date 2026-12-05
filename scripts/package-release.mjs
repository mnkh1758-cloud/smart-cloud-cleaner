/**
 * GOAL 05 packaging — one path: Portable payload + SmartCleaner_Setup.exe
 * - Bundles Node runtime + app (no Electron)
 * - Excludes developer DB / personal data / node_modules rebuilds into staging
 * - Writes dist/release/ locally (do not commit binaries)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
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
const CACHE = path.join(DIST, 'cache');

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

function download(url, dest) {
  return new Promise((resolve, reject) => {
    mkdirp(path.dirname(dest));
    const file = createWriteStream(dest);
    const get = url.startsWith('https') ? https.get : http.get;
    const req = get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(dest);
        download(res.headers.location, dest).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`download failed ${res.statusCode} ${url}`));
        return;
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(dest)));
    });
    req.on('error', reject);
  });
}

function sha256FileSync(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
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

async function ensureNodeZip() {
  const zipPath = path.join(CACHE, NODE_ZIP_NAME);
  if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 1_000_000) {
    log('cached node zip', zipPath);
    return zipPath;
  }
  log('downloading', NODE_URL);
  await download(NODE_URL, zipPath);
  return zipPath;
}

function extractZip(zipPath, dest) {
  mkdirp(dest);
  // Prefer tar (Windows 10+), fallback to PowerShell Expand-Archive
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

  copyDirFiltered(APP_ROOT, STAGING, (full, name, st) => {
    if (denyNames.has(name)) return false;
    if (name === '.env' || name.startsWith('.env.')) return false;
    if (name.endsWith('.sqlite') || name.endsWith('.sqlite-wal') || name.endsWith('.sqlite-shm')) {
      return false;
    }
    // Skip huge generated scale fixtures; keep structure via README/.gitkeep
    if (full.includes(`${path.sep}testdata${path.sep}`)) {
      if (name.endsWith('.bin') || name.endsWith('.zip')) return false;
      if (/^g0[45]-scale/.test(name) || name === 'g05-decode-100' || name === 'g05-decode-1k') {
        return false;
      }
      if (name === '.quarantine') return false;
    }
    return true;
  });

  // Fresh empty writable dirs in staging (not developer DB)
  for (const d of ['data', 'logs', 'reports']) {
    mkdirp(path.join(STAGING, d));
    fs.writeFileSync(path.join(STAGING, d, '.gitkeep'), '');
  }
  mkdirp(path.join(STAGING, 'testdata', 'images'));
  fs.writeFileSync(path.join(STAGING, 'testdata', 'images', '.gitkeep'), '');

  // Production package.json note
  const pkg = JSON.parse(
    fs.readFileSync(path.join(STAGING, 'package.json'), 'utf8'),
  );
  pkg.description = 'Smart Cleaner — packaged install (GOAL-05)';
  fs.writeFileSync(
    path.join(STAGING, 'package.json'),
    JSON.stringify(pkg, null, 2),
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
  // Minimal portable runtime: node.exe + required dlls/licenses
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
}

function zipPayload() {
  mkdirp(RELEASE);
  const zipPath = path.join(RELEASE, 'SmartCleaner-payload.zip');
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  const stagingParent = path.dirname(STAGING);
  // zip contents of SmartCleaner folder as root entries
  const tar = spawnSync(
    'tar',
    ['-a', '-cf', zipPath, '-C', STAGING, '.'],
    { stdio: 'inherit' },
  );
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

function writeManifest(setupPath, zipPath) {
  const manifest = {
    createdAt: new Date().toISOString(),
    phase: 'GOAL-05',
    packageMethod: 'portable-node + Setup.exe (payload zip)',
    nodeVersion: NODE_VERSION,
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
    installDir: '%LOCALAPPDATA%\\Programs\\SmartCleaner',
    dataDir: '%LOCALAPPDATA%\\SmartCleaner',
    refusesDevOverwrite: '%LOCALAPPDATA%\\SmartCloudCleaner',
    signed: false,
    note: 'コード署名なし。SmartScreen 警告の可能性あり。',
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
  const nodeZip = await ensureNodeZip();
  await stageRuntime(nodeZip);
  npmInstallProd();
  const zipPath = zipPayload();
  const setupPath = compileSetup();
  const manifest = writeManifest(setupPath, zipPath);
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
