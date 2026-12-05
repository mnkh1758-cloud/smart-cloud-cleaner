/**
 * GOAL 05 minimal package — zip + PATH-Node install script.
 * Does NOT download Node runtime (offline bundle = PARTIAL / NOT RUN).
 * Does NOT claim SmartCleaner_Setup.exe.
 * Output: dist/release/ only (do not commit binaries).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const RELEASE = path.join(APP_ROOT, 'dist', 'release');
const STAGING = path.join(APP_ROOT, 'dist', 'staging-min', 'SmartCleaner');

function log(...a) {
  console.log('[package-min]', ...a);
}
function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}
function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}
function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function copyDirFiltered(src, dest, filter) {
  mkdirp(dest);
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    const st = fs.statSync(from);
    if (!filter(from, name, st)) continue;
    if (st.isDirectory()) copyDirFiltered(from, to, filter);
    else {
      mkdirp(path.dirname(to));
      fs.copyFileSync(from, to);
    }
  }
}

const deny = new Set([
  'node_modules',
  'data',
  'logs',
  'reports',
  'dist',
  '.git',
  '.cursor',
]);

rmrf(path.dirname(STAGING));
mkdirp(STAGING);
copyDirFiltered(APP_ROOT, STAGING, (full, name) => {
  if (deny.has(name)) return false;
  if (name === '.env' || name.startsWith('.env.')) return false;
  if (name.endsWith('.sqlite') || name.endsWith('.sqlite-wal')) return false;
  if (full.includes(`${path.sep}testdata${path.sep}`)) {
    if (name.endsWith('.bin') || name.endsWith('.zip')) return false;
    if (/^g0[45]-/.test(name) || name === '.quarantine') return false;
  }
  return true;
});

for (const d of ['data', 'logs', 'reports']) {
  mkdirp(path.join(STAGING, d));
  fs.writeFileSync(path.join(STAGING, d, '.gitkeep'), '');
}
mkdirp(path.join(STAGING, 'testdata', 'images'));
fs.writeFileSync(path.join(STAGING, 'testdata', 'images', '.gitkeep'), '');

mkdirp(RELEASE);
fs.copyFileSync(
  path.join(__dirname, 'Install-SmartCleaner.ps1'),
  path.join(RELEASE, 'Install-SmartCleaner.ps1'),
);
fs.copyFileSync(
  path.join(__dirname, 'smoke-install.ps1'),
  path.join(RELEASE, 'smoke-install.ps1'),
);

const uninstallNotes = `Smart Cleaner — 最小パッケージ更新/アンインストール

プログラム: %LOCALAPPDATA%\\Programs\\SmartCleaner
データ: %LOCALAPPDATA%\\SmartCleaner
開発用: %LOCALAPPDATA%\\SmartCloudCleaner（上書き禁止）

起動条件: PATH 上の Node.js (>=22)
同梱 runtime / SmartCleaner_Setup.exe: 本配布では NOT RUN（ダウンロード未完了のため最小 zip）

アンインストール: インストール先フォルダを削除。データは確認後に %LOCALAPPDATA%\\SmartCleaner を削除。
署名: なし
実データ整理: 無効
`;
fs.writeFileSync(path.join(RELEASE, 'UPDATE-UNINSTALL.txt'), uninstallNotes, 'utf8');

const zipPath = path.join(RELEASE, 'SmartCleaner-portable.zip');
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
const tar = spawnSync('tar', ['-a', '-cf', zipPath, '-C', STAGING, '.'], {
  stdio: 'inherit',
});
if (tar.status !== 0) {
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path (Join-Path '${STAGING.replace(/'/g, "''")}' '*') -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit' },
  );
}
if (!fs.existsSync(zipPath)) throw new Error('zip failed');

const manifest = {
  createdAt: new Date().toISOString(),
  phase: 'GOAL-05',
  packageMethod: 'minimal-zip + Install-SmartCleaner.ps1 (PATH Node)',
  smartCleanerSetupExe: {
    status: 'NOT_RUN',
    reason:
      'Node runtime download / full Setup.exe packaging skipped (hung or too long)',
  },
  bundledNodeRuntime: {
    status: 'PARTIAL_NOT_RUN',
    reason: 'offline bundled runtime not included; requires Node on PATH',
  },
  portableZip: {
    path: zipPath,
    sha256: sha256File(zipPath),
    size: fs.statSync(zipPath).size,
  },
  installScript: path.join(RELEASE, 'Install-SmartCleaner.ps1'),
  smokeScript: path.join(RELEASE, 'smoke-install.ps1'),
  installDir: '%LOCALAPPDATA%\\Programs\\SmartCleaner',
  dataDir: '%LOCALAPPDATA%\\SmartCleaner',
  signed: false,
};
fs.writeFileSync(
  path.join(RELEASE, 'manifest.json'),
  JSON.stringify(manifest, null, 2),
  'utf8',
);
log(JSON.stringify(manifest, null, 2));
