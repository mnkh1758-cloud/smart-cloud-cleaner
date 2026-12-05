# Smart Cleaner launcher (GOAL 02-F / GOAL 05-C / GOAL 06-A)
# Prefers bundled runtime\node.exe. Never attaches to another instance's data/port.
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $AppRoot 'src\server.js'))) {
  $AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
  $AppRoot = Split-Path -Parent $AppRoot
}
$AppRoot = [System.IO.Path]::GetFullPath($AppRoot)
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

function Get-AppHealth([int]$p) {
  try {
    $r = Invoke-WebRequest -Uri "http://${HostAddr}:${p}/api/health" -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -ne 200) { return $null }
    return ($r.Content | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Test-SameInstance($health) {
  if (-not $health -or $health.ok -ne $true -or $health.app -ne 'Smart Cleaner') { return $false }
  if (-not $health.appRoot) { return $false }
  $remote = [System.IO.Path]::GetFullPath([string]$health.appRoot).TrimEnd('\')
  $local = $AppRoot.TrimEnd('\')
  return ($remote -ieq $local)
}

function Find-OwnRunningPort([int]$start) {
  for ($p = $start; $p -lt ($start + 8); $p++) {
    $h = Get-AppHealth $p
    if (Test-SameInstance $h) { return $p }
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
$wantInstall = $false
if (Test-Path $installMarker) {
  $env:SCC_INSTALL_MODE = '1'
  $wantInstall = $true
}

$found = Find-OwnRunningPort $Port
if ($found) {
  $Port = $found
  Write-Host "既存の同一インスタンスに接続します: http://${HostAddr}:${Port}/"
} else {
  # Foreign Smart Cleaner on default port → shift away (do not share data/port)
  $foreign = Get-AppHealth $Port
  if ($foreign -and $foreign.ok -eq $true -and $foreign.app -eq 'Smart Cleaner' -and -not (Test-SameInstance $foreign)) {
    Write-Host "別インスタンスが :$Port を使用中 — ポートをずらします"
    $Port = $Port + 1
    while ((Get-AppHealth $Port) -and $Port -lt ($Port + 20)) { $Port++ }
    $env:SCC_PORT = "$Port"
  }

  Write-Host "サーバーを起動します（port=$Port）…"
  $logDir = if ($wantInstall) {
    Join-Path $env:LOCALAPPDATA 'SmartCleaner\logs'
  } else {
    Join-Path $AppRoot 'logs'
  }
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $outLog = Join-Path $logDir 'launcher-stdout.log'
  $errLog = Join-Path $logDir 'launcher-stderr.log'
  if ($wantInstall) { $env:SCC_INSTALL_MODE = '1' }
  $env:SCC_PORT = "$Port"
  Start-Process -FilePath $NodeExe -ArgumentList @('src\server.js') `
    -WorkingDirectory $AppRoot -WindowStyle Hidden `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null

  $okPort = $null
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    $okPort = Find-OwnRunningPort $Port
    if ($okPort) { break }
  }
  if (-not $okPort) {
    Write-Error "サーバー起動を確認できませんでした（別インスタンス誤結線を拒否）。logs を確認してください。"
    exit 1
  }
  $Port = $okPort
  Write-Host "起動完了: http://${HostAddr}:${Port}/"
}

Start-Process "http://${HostAddr}:${Port}/"
exit 0
