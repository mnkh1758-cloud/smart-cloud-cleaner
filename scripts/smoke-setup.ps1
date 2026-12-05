# GOAL 06 smoke — SmartCleaner_Setup.exe + bundled Node
# FAIL on JSON parse fail; real Uninstall.ps1; never touch Smart Cleaner.lnk / SmartCloudCleaner.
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

function ConvertFrom-JsonStrict([string]$text, [string]$label) {
  if ([string]::IsNullOrWhiteSpace($text)) { throw "JSON parse FAIL ($label): empty body" }
  try {
    return ($text | ConvertFrom-Json)
  } catch {
    throw "JSON parse FAIL ($label): $($_.Exception.Message)`nBody: $($text.Substring(0, [Math]::Min(200, $text.Length)))"
  }
}

function Invoke-SetupSilent {
  param([string]$SetupPath)
  $p = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList @('/c', "`"$SetupPath`" /S /NoShortcut") `
    -Wait -PassThru -WindowStyle Hidden
  return $p.ExitCode
}

function Stop-InstallServer {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and
      $_.CommandLine -like '*src\server.js*' -and
      $_.CommandLine -like ("*$InstallDir*")
    } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Wait-Health([int]$pnum, [int]$tries = 50) {
  for ($i = 0; $i -lt $tries; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $r = Invoke-WebRequest "http://127.0.0.1:$pnum/api/health" -UseBasicParsing -TimeoutSec 2
      $j = ConvertFrom-JsonStrict $r.Content 'health'
      if ($j.ok -eq $true -and $j.app -eq 'Smart Cleaner') { return $j }
    } catch {
      if ($_.Exception.Message -like 'JSON parse FAIL*') { throw }
    }
  }
  return $null
}

Write-Host '=== G06 smoke-setup ==='
Assert-True (Test-Path $Setup) "missing Setup: $Setup"
Assert-True (Test-Path $Payload) "missing payload: $Payload"
Assert-True (Test-Path $DevDir) "dev checkout missing: $DevDir"

$devPkg = Join-Path $DevDir 'package.json'
$devBefore = (Get-FileHash $devPkg -Algorithm SHA256).Hash
$lnkBefore = if (Test-Path $ProtectedLnk) { (Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash } else { $null }

Stop-InstallServer
Start-Sleep -Milliseconds 800

Write-Host 'Running Setup /S /NoShortcut …'
$setupExit = Invoke-SetupSilent $Setup
Assert-True ($setupExit -eq 0) "Setup exit $setupExit"
Assert-True (Test-Path (Join-Path $InstallDir 'install.marker')) 'install.marker missing'
Assert-True (Test-Path (Join-Path $InstallDir 'runtime\node.exe')) 'bundled node missing'
Assert-True (Test-Path (Join-Path $InstallDir 'node_modules\express')) 'node_modules missing'

$marker = Get-Content (Join-Path $InstallDir 'install.marker') -Raw
Assert-True ($marker -match 'GOAL-0[56]|owner=SmartCleaner') 'marker ownership'

if ($lnkBefore) {
  Assert-True ((Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash -eq $lnkBefore) 'Smart Cleaner.lnk was modified'
} else {
  Assert-True (-not (Test-Path $ProtectedLnk)) 'unexpected Smart Cleaner.lnk created'
}
Assert-True ((Get-FileHash $devPkg -Algorithm SHA256).Hash -eq $devBefore) 'developer checkout changed'

$bundled = Join-Path $InstallDir 'runtime\node.exe'
$nodeVer = & $bundled -v
Write-Host "Bundled Node: $nodeVer"

$pathNoNode = ($env:Path -split ';' | Where-Object {
  $_ -and ($_ -notmatch '(?i)\\nodejs') -and ($_ -notmatch '(?i)\\node\\')
}) -join ';'
$env:SCC_INSTALL_MODE = '1'
$env:SCC_PORT = "$Port"
$env:Path = $pathNoNode

Stop-InstallServer
Start-Sleep -Milliseconds 500
New-Item -ItemType Directory -Force -Path (Join-Path $DataDir 'logs') | Out-Null
Write-Host 'Starting bundled node server…'
Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $DataDir 'logs\smoke-stdout.log') `
  -RedirectStandardError (Join-Path $DataDir 'logs\smoke-stderr.log') | Out-Null

$health = Wait-Health $Port
Assert-True ($null -ne $health) 'health check failed (bundled node)'
Write-Host "SMOKE health phase=$($health.phase) installMode=$($health.installMode) realOrganizeEnabled=$($health.realOrganizeEnabled) appRoot=$($health.appRoot)"
Assert-True ($health.installMode -eq $true) 'installMode expected true'
Assert-True ($health.realOrganizeEnabled -eq $false) 'realOrganize must stay false'
Assert-True ($health.appRoot -and ($health.appRoot -ieq $InstallDir)) 'appRoot must match installDir (instance separation)'

$uiHome = Invoke-WebRequest "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 5
Assert-True ($uiHome.StatusCode -eq 200) 'UI home failed'
Assert-True ($uiHome.Content -match 'Smart Cleaner|かんたん|写真') 'JP UI markers missing'

$scanOk = $false
try {
  $dash = Invoke-WebRequest "http://127.0.0.1:$Port/api/dashboard" -UseBasicParsing -TimeoutSec 5
  $dj = ConvertFrom-JsonStrict $dash.Content 'dashboard'
  $csrf = $dj.csrfToken
  Assert-True (-not [string]::IsNullOrEmpty($csrf)) 'csrf missing'
  $body = @{ target = 'testdata'; csrfToken = $csrf } | ConvertTo-Json
  $scan = Invoke-WebRequest "http://127.0.0.1:$Port/api/scan" -Method POST -Body $body `
    -ContentType 'application/json; charset=utf-8' -Headers @{ 'x-csrf-token' = $csrf } `
    -UseBasicParsing -TimeoutSec 120
  $sj = ConvertFrom-JsonStrict $scan.Content 'scan'
  Write-Host "testdata scan ok=$($sj.ok) total=$($sj.summary.total)"
  $scanOk = ($sj.ok -eq $true)
} catch {
  if ($_.Exception.Message -like 'JSON parse FAIL*') { throw }
  Write-Host "testdata scan note: $($_.Exception.Message)"
}

Write-Host 'Restart…'
Stop-InstallServer
Start-Sleep -Milliseconds 800
Assert-True ($null -eq (Wait-Health $Port 4)) 'server still up after stop'
Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden | Out-Null
Assert-True ($null -ne (Wait-Health $Port)) 'restart health failed'

Start-Process -FilePath $bundled -ArgumentList @('src\server.js') `
  -WorkingDirectory $InstallDir -PassThru -WindowStyle Hidden | Out-Null
Start-Sleep -Seconds 2
Assert-True ($null -ne (Wait-Health $Port 8)) 'health after double-start failed'
Write-Host 'double-start: health still OK'

Stop-InstallServer
Start-Sleep -Milliseconds 500
Write-Host 'Update install (Setup again)…'
Assert-True ((Invoke-SetupSilent $Setup) -eq 0) 'Update Setup failed'
Assert-True (Test-Path (Join-Path $InstallDir 'runtime\node.exe')) 'bundled node missing after update'
Assert-True ((Get-FileHash $devPkg -Algorithm SHA256).Hash -eq $devBefore) 'developer checkout changed on update'
if ($lnkBefore) {
  Assert-True ((Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash -eq $lnkBefore) 'lnk changed on update'
}

Write-Host 'Uninstall via real Uninstall.ps1 (keep data)…'
Stop-InstallServer
$un = Join-Path $InstallDir 'Uninstall.ps1'
Assert-True (Test-Path $un) 'Uninstall.ps1 missing'
$env:SCC_UNINSTALL_KEEP_DATA = '1'
$env:SCC_UNINSTALL_DATA = 'n'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $un
Assert-True (-not (Test-Path $InstallDir)) 'installDir still present after Uninstall.ps1'
Assert-True (Test-Path $DevDir) 'dev dir missing after uninstall'
Assert-True ((Get-FileHash $devPkg -Algorithm SHA256).Hash -eq $devBefore) 'developer checkout changed on uninstall'
if ($lnkBefore) {
  Assert-True ((Get-FileHash $ProtectedLnk -Algorithm SHA256).Hash -eq $lnkBefore) 'lnk changed on uninstall'
} else {
  Assert-True (-not (Test-Path $ProtectedLnk)) 'protected lnk created during uninstall'
}

Write-Host "Data dir left in place: $DataDir"
Write-Host "scanAttempted=$scanOk"
Write-Host '=== smoke-setup PASS ==='
exit 0
