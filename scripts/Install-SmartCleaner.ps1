# Smart Cleaner minimal install (GOAL 05) — uses Node on PATH
# Does NOT bundle Node. Offline runtime = NOT RUN / PARTIAL.
# SmartCleaner_Setup.exe is NOT produced by this path.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
# Prefer sibling zip in dist/release when script is copied there
$zip = Join-Path $here 'SmartCleaner-portable.zip'
if (-not (Test-Path $zip)) {
  $zip = Join-Path (Split-Path -Parent $here) 'dist\release\SmartCleaner-portable.zip'
}
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\SmartCleaner'
$dataDir = Join-Path $env:LOCALAPPDATA 'SmartCleaner'
$devDir = Join-Path $env:LOCALAPPDATA 'SmartCloudCleaner'
if ($installDir -eq $devDir) { throw 'dev overwrite refused' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js が PATH にありません（同梱 runtime はこの最小パッケージでは未同梱）'
}
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dataDir 'data') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dataDir 'logs') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dataDir 'reports') | Out-Null
if (-not (Test-Path $zip)) { throw "zip missing: $zip" }

# Clear previous program files only (never touch $devDir)
Get-ChildItem -LiteralPath $installDir -Force -ErrorAction SilentlyContinue |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

Expand-Archive -LiteralPath $zip -DestinationPath $installDir -Force

Push-Location $installDir
try {
  if (-not (Test-Path (Join-Path $installDir 'node_modules\express'))) {
    Write-Host 'npm install --omit=dev …'
    & npm.cmd install --omit=dev
    if ($LASTEXITCODE -ne 0) { throw "npm install failed: $LASTEXITCODE" }
  }
} finally {
  Pop-Location
}

@(
  'GOAL-05-min'
  'PATH-Node'
  "installDir=$installDir"
  "dataDir=$dataDir"
) | Set-Content -Path (Join-Path $installDir 'install.marker') -Encoding UTF8

@(
  'アンインストール: フォルダ削除 ' + $installDir
  'データ: ' + $dataDir
  '開発用 ' + $devDir + ' は触らないこと。'
  '同梱 Node runtime: 未同梱（PATH の node を使用）。'
  'SmartCleaner_Setup.exe: 本最小パッケージには含まれません。'
  '署名: なし'
) | Set-Content -Path (Join-Path $installDir 'UNINSTALL.txt') -Encoding UTF8

Write-Host "Installed to $installDir (data $dataDir)"
Write-Host 'Launch: scripts\SmartCleaner.vbs (requires node on PATH)'
