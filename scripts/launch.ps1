# Smart Cleaner launcher (GOAL 02-F / GOAL 05-C)
# Double-click entry: verify app → start server if needed → open UI
# Prefers bundled runtime\node.exe when present (packaged install).
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $AppRoot 'src\server.js'))) {
  $AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
  $AppRoot = Split-Path -Parent $AppRoot
}
Set-Location $AppRoot

$Port = if ($env:SCC_PORT) { [int]$env:SCC_PORT } else { 8787 }
$HostAddr = '127.0.0.1'

function Resolve-NodeExe {
  $bundled = Join-Path $AppRoot 'runtime\node.exe'
  if (Test-Path $bundled) { return $bundled }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Test-AppHealth([int]$p) {
  try {
    $r = Invoke-WebRequest -Uri "http://${HostAddr}:${p}/api/health" -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -ne 200) { return $false }
    $j = $r.Content | ConvertFrom-Json
    return ($j.ok -eq $true -and $j.app -eq 'Smart Cleaner')
  } catch {
    return $false
  }
}

function Find-RunningPort([int]$start) {
  for ($p = $start; $p -lt ($start + 5); $p++) {
    if (Test-AppHealth $p) { return $p }
  }
  return $null
}

Write-Host "Smart Cleaner launcher"
Write-Host "App root: $AppRoot"

if (-not (Test-Path (Join-Path $AppRoot 'package.json'))) {
  Write-Error "package.json が見つかりません: $AppRoot"
  exit 1
}

$NodeExe = Resolve-NodeExe
if (-not $NodeExe) {
  Write-Error "Node.js が見つかりません（runtime\node.exe または PATH 上の node）"
  exit 1
}
Write-Host "Node: $NodeExe"

# Packaged installs use per-user LOCALAPPDATA data (never overwrite developer DB).
$installMarker = Join-Path $AppRoot 'install.marker'
if (Test-Path $installMarker) {
  $env:SCC_INSTALL_MODE = '1'
}

$found = Find-RunningPort $Port
if ($found) {
  $Port = $found
  Write-Host "既存のサーバーに接続します: http://${HostAddr}:${Port}/"
} else {
  Write-Host "サーバーを起動します…"
  $logDir = if ($env:SCC_INSTALL_MODE -eq '1') {
    Join-Path $env:LOCALAPPDATA 'SmartCleaner\logs'
  } else {
    Join-Path $AppRoot 'logs'
  }
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $outLog = Join-Path $logDir 'launcher-stdout.log'
  $errLog = Join-Path $logDir 'launcher-stderr.log'
  $procEnv = @{ }
  if ($env:SCC_INSTALL_MODE -eq '1') {
    $procEnv['SCC_INSTALL_MODE'] = '1'
  }
  $startInfo = @{
    FilePath = $NodeExe
    ArgumentList = @('src\server.js')
    WorkingDirectory = $AppRoot
    WindowStyle = 'Hidden'
    RedirectStandardOutput = $outLog
    RedirectStandardError = $errLog
    PassThru = $true
  }
  # Propagate install mode to child process
  if ($env:SCC_INSTALL_MODE -eq '1') {
    $env:SCC_INSTALL_MODE = '1'
  }
  Start-Process @startInfo | Out-Null

  $okPort = $null
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    $okPort = Find-RunningPort $Port
    if ($okPort) { break }
  }
  if (-not $okPort) {
    Write-Error "サーバー起動を確認できませんでした。logs を確認してください。"
    exit 1
  }
  $Port = $okPort
  Write-Host "起動完了: http://${HostAddr}:${Port}/"
}

Start-Process "http://${HostAddr}:${Port}/"
exit 0
