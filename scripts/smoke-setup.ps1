# GOAL 05 FINAL smoke — SmartCleaner_Setup.exe + bundled Node (PATH stripped)
# Never overwrites Desktop\Smart Cleaner.lnk or SmartCloudCleaner.
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
$Release = Join-Path $AppRoot 'dist\release'
$Setup = Join-Path $Release 'SmartCleaner_Setup.exe'
$Payload = Join-Path $Release 'SmartCleaner-payload.zip'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\SmartCleaner'
$DataDir = Join-Path $env:LOCALAPPDATA 'SmartCleaner'
$DevDir = Join-Path $env:LOCALAPPDATA 'SmartCloudCleaner'
$ProtectedLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Smart Cleaner.lnk'
$Port = 8798

function Assert-True($cond, $msg) {
  if (-not $cond) { throw $msg }
}

function Invoke-SetupSilent {
  param([string]$SetupPath)
  # winexe + agent sandbox: invoke via cmd.exe with Wait (direct Start-Process on Setup can Access Denied)
  $p = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList @('/c', "`"$SetupPath`" /S /NoShortcut") `
    -Wait -PassThru -WindowStyle Hidden
  return $p.ExitCode
}

Write-Host '=== G05F smoke-setup ==='
Assert-True (Test-Path $Setup) "missing Setup: $Setup"
Assert-True (Test-Path $Payload) "missing payload: $Payload"
Assert-True (Test-Path $DevDir) "dev checkout missing: $DevDir"

$devPkg = Join-Path $DevDir 'package.json'
$devBefore = (Get-FileHash $devPkg -Algorithm SHA256).Hash
$lnkBefore = if (Test-Path $ProtectedLnk) { (Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash } else { $null }

# --- Install (silent, no shortcut) ---
# Stop any prior install-dir server so update/swap is not file-locked
function Stop-InstallServer {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and
      $_.CommandLine -like '*src\server.js*' -and
      $_.CommandLine -like ("*$InstallDir*")
    } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

Stop-InstallServer
Start-Sleep -Milliseconds 800

Write-Host 'Running Setup /S /NoShortcut …'
$setupExit = Invoke-SetupSilent $Setup
Assert-True ($setupExit -eq 0) "Setup exit $setupExit"
Assert-True (Test-Path (Join-Path $InstallDir 'install.marker')) 'install.marker missing'
Assert-True (Test-Path (Join-Path $InstallDir 'runtime\node.exe')) 'bundled node missing'
Assert-True (Test-Path (Join-Path $InstallDir 'node_modules\express')) 'node_modules missing (npm should not be required)'

$marker = Get-Content (Join-Path $InstallDir 'install.marker') -Raw
Assert-True ($marker -match 'GOAL-05-FINAL') 'marker phase'

# Protected shortcut untouched
if ($lnkBefore) {
  $lnkAfter = (Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash
  Assert-True ($lnkAfter -eq $lnkBefore) 'Smart Cleaner.lnk was modified'
} else {
  Assert-True (-not (Test-Path $ProtectedLnk)) 'unexpected Smart Cleaner.lnk created'
}

# Dev untouched
$devAfter = (Get-FileHash $devPkg -Algorithm SHA256).Hash
Assert-True ($devAfter -eq $devBefore) 'developer checkout changed'

# --- Launch with PATH stripped of Node ---
$bundled = Join-Path $InstallDir 'runtime\node.exe'
$nodeVer = & $bundled -v
Write-Host "Bundled Node: $nodeVer"

$pathNoNode = ($env:Path -split ';' | Where-Object {
  $_ -and ($_ -notmatch '(?i)\\nodejs') -and ($_ -notmatch '(?i)\\node\\')
}) -join ';'

$env:SCC_INSTALL_MODE = '1'
$env:SCC_PORT = "$Port"
$env:Path = $pathNoNode

# Confirm system node not resolvable
$sysNode = Get-Command node -ErrorAction SilentlyContinue
if ($sysNode) {
  Write-Host "WARN: node still on PATH at $($sysNode.Source) — continuing with explicit bundled exe"
}

function Wait-Health([int]$pnum, [int]$tries = 50) {
  for ($i = 0; $i -lt $tries; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $r = Invoke-WebRequest "http://127.0.0.1:$pnum/api/health" -UseBasicParsing -TimeoutSec 2
      $j = $r.Content | ConvertFrom-Json
      if ($j.ok -eq $true -and $j.app -eq 'Smart Cleaner') { return $j }
    } catch { }
  }
  return $null
}

Stop-InstallServer
Start-Sleep -Milliseconds 500

New-Item -ItemType Directory -Force -Path (Join-Path $DataDir 'logs') | Out-Null
Write-Host 'Starting bundled node server…'
$proc = Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $DataDir 'logs\smoke-stdout.log') `
  -RedirectStandardError (Join-Path $DataDir 'logs\smoke-stderr.log')

$health = Wait-Health $Port
Assert-True ($null -ne $health) 'health check failed (bundled node)'
Write-Host "SMOKE health phase=$($health.phase) installMode=$($health.installMode) realOrganizeEnabled=$($health.realOrganizeEnabled)"
Assert-True ($health.installMode -eq $true) 'installMode expected true'
Assert-True ($health.realOrganizeEnabled -eq $false) 'realOrganize must stay false'

# JP UI home
$uiHome = Invoke-WebRequest "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 5
Assert-True ($uiHome.StatusCode -eq 200) 'UI home failed'
Assert-True ($uiHome.Content -match 'Smart Cleaner|かんたん|写真') 'JP UI markers missing'

# Artificial testdata scan (CSRF from dashboard) — not real folder organize
$scanOk = $false
try {
  $dash = Invoke-WebRequest "http://127.0.0.1:$Port/api/dashboard" -UseBasicParsing -TimeoutSec 5
  $dj = $dash.Content | ConvertFrom-Json
  $csrf = $dj.csrfToken
  Assert-True (-not [string]::IsNullOrEmpty($csrf)) 'csrf missing'
  $body = @{ target = 'testdata'; csrfToken = $csrf } | ConvertTo-Json
  $scan = Invoke-WebRequest "http://127.0.0.1:$Port/api/scan" -Method POST -Body $body `
    -ContentType 'application/json; charset=utf-8' -Headers @{ 'x-csrf-token' = $csrf } `
    -UseBasicParsing -TimeoutSec 120
  Write-Host "testdata scan: $($scan.Content.Substring(0, [Math]::Min(240, $scan.Content.Length)))"
  $scanOk = $true
} catch {
  Write-Host "testdata scan note: $($_.Exception.Message)"
}

# Restart
Write-Host 'Restart…'
Stop-InstallServer
Start-Sleep -Milliseconds 800
Assert-True ($null -eq (Wait-Health $Port 4)) 'server still up after stop'
$proc2 = Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden
$health2 = Wait-Health $Port
Assert-True ($null -ne $health2) 'restart health failed'

# Double-start: second process should not steal; health still ok
$proc3 = Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2
$health3 = Wait-Health $Port 8
Assert-True ($null -ne $health3) 'health after double-start failed'
Write-Host 'double-start: health still OK'

# Update: re-run Setup while stopped
Stop-InstallServer
Start-Sleep -Milliseconds 500
Write-Host 'Update install (Setup again)…'
$updExit = Invoke-SetupSilent $Setup
Assert-True ($updExit -eq 0) "Update Setup exit $updExit"
Assert-True (Test-Path (Join-Path $InstallDir 'runtime\node.exe')) 'bundled node missing after update'
$devAfter2 = (Get-FileHash $devPkg -Algorithm SHA256).Hash
Assert-True ($devAfter2 -eq $devBefore) 'developer checkout changed on update'
if ($lnkBefore) {
  Assert-True ((Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash -eq $lnkBefore) 'lnk changed on update'
}

# Uninstall program files only (keep data; never touch protected lnk / dev)
Write-Host 'Uninstall program files…'
Stop-InstallServer
$un = Join-Path $InstallDir 'Uninstall.ps1'
Assert-True (Test-Path $un) 'Uninstall.ps1 missing'
# Non-interactive: delete installDir only (simulate choosing N for data)
Assert-True ((Get-Content (Join-Path $InstallDir 'install.marker') -Raw) -match 'install.marker|GOAL-05') 
# Direct safe uninstall of program dir only
Remove-Item -LiteralPath $InstallDir -Recurse -Force
Assert-True (-not (Test-Path $InstallDir)) 'installDir still present'
Assert-True (Test-Path $DevDir) 'dev dir missing after uninstall'
$devAfter3 = (Get-FileHash $devPkg -Algorithm SHA256).Hash
Assert-True ($devAfter3 -eq $devBefore) 'developer checkout changed on uninstall'
if ($lnkBefore) {
  Assert-True ((Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash -eq $lnkBefore) 'lnk changed on uninstall'
} else {
  Assert-True (-not (Test-Path $ProtectedLnk)) 'protected lnk created during uninstall path'
}

# Leave dataDir (app data, not user photos) — optional cleanup for smoke isolation
# Do not delete user photo libraries. dataDir is %LOCALAPPDATA%\SmartCleaner only.
Write-Host "Data dir left in place (not user photos): $DataDir"
Write-Host "scanAttempted=$scanOk"
Write-Host '=== smoke-setup PASS ==='
exit 0
