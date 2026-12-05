# Self-extract smoke using PATH Node (not SmartCleaner_Setup.exe)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$installScript = Join-Path $here 'Install-SmartCleaner.ps1'
if (-not (Test-Path $installScript)) {
  $installScript = Join-Path $here 'Install-SmartCleaner.ps1'
}
# When run from dist/release, install script is sibling; from scripts/, zip is in dist/release
if (-not (Test-Path $installScript)) {
  throw "Install-SmartCleaner.ps1 not found near $here"
}
& $installScript

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\SmartCleaner'
$devDir = Join-Path $env:LOCALAPPDATA 'SmartCloudCleaner'
$devPkg = Join-Path $devDir 'package.json'
$devBefore = if (Test-Path $devPkg) { (Get-FileHash $devPkg -Algorithm SHA256).Hash } else { $null }

$env:SCC_INSTALL_MODE = '1'
$env:SCC_PORT = '8797'
$node = (Get-Command node).Source
$proc = Start-Process -FilePath $node -ArgumentList 'src\server.js' `
  -WorkingDirectory $installDir -PassThru -WindowStyle Hidden

$ok = $false
try {
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $r = Invoke-WebRequest 'http://127.0.0.1:8797/api/health' -UseBasicParsing -TimeoutSec 2
      $j = $r.Content | ConvertFrom-Json
      if ($j.ok -eq $true -and $j.app -eq 'Smart Cleaner') {
        Write-Host "SMOKE PASS phase=$($j.phase) installMode=$($j.installMode)"
        $ok = $true
        break
      }
    } catch { }
  }
  if (-not $ok) { throw 'health check failed' }
  if ($devBefore) {
    $devAfter = (Get-FileHash $devPkg -Algorithm SHA256).Hash
    if ($devAfter -ne $devBefore) { throw 'developer checkout changed' }
  }
  Write-Host "Developer untouched: $devDir"
} finally {
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
}
Write-Host '=== smoke PASS ==='
exit 0
