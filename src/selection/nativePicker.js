/**
 * Minimal Windows native picker bridge (GOAL 02-C).
 * Uses PowerShell + System.Windows.Forms — no Electron / elevated APIs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runPowershell(script) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(
      os.tmpdir(),
      `scc-picker-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`,
    );
    fs.writeFileSync(tmp, script, 'utf8');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { windowsHide: true },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      err += d.toString('utf8');
    });
    child.on('error', (e) => {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      reject(e);
    });
    child.on('close', (code) => {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      if (code !== 0 && !out.trim()) {
        reject(new Error(err || `picker exit ${code}`));
        return;
      }
      resolve(out.trim());
    });
  });
}

/**
 * Single folder picker (FolderBrowserDialog).
 * @returns {Promise<string|null>}
 */
export async function pickFolder({ description } = {}) {
  const desc = String(description || '調べるフォルダを選んでください').replace(
    /'/g,
    "''",
  );
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '${desc}'
$dlg.ShowNewFolderButton = $false
$r = $dlg.ShowDialog()
if ($r -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
}
`;
  const out = await runPowershell(script);
  return out || null;
}

/**
 * Multi-file OpenFileDialog.
 * @returns {Promise<string[]>}
 */
export async function pickFiles({ title, multiselect = true } = {}) {
  const t = String(title || 'ファイルを選んでください').replace(/'/g, "''");
  const multi = multiselect ? '$true' : '$false';
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = '${t}'
$dlg.Multiselect = ${multi}
$dlg.Filter = 'すべてのファイル (*.*)|*.*|画像 (*.jpg;*.jpeg;*.png;*.webp;*.bmp)|*.jpg;*.jpeg;*.png;*.webp;*.bmp'
$r = $dlg.ShowDialog()
if ($r -eq [System.Windows.Forms.DialogResult]::OK) {
  $dlg.FileNames | ForEach-Object { Write-Output $_ }
}
`;
  const out = await runPowershell(script);
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Validate dropped / pasted paths from UI (existence only; analysis gated elsewhere).
 */
export function normalizeDroppedPaths(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  const folders = [];
  const files = [];
  for (const raw of list) {
    const p = path.resolve(String(raw || '').trim());
    if (!p || !fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) folders.push(p);
    else if (st.isFile()) files.push(p);
  }
  return { folders, files };
}
