# G06L-B Windows read-safety smoke — artificial data only (never picks real folders)
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
Set-Location $AppRoot
$Port = 8799
$env:SCC_PORT = "$Port"
# Do NOT set SCC_NAMED_REAL_FOLDER — real pick stays NOT RUN

Write-Host '=== G06L-B smoke-read-safety (artificial only) ==='

$node = (Get-Command node).Source
$proc = Start-Process -FilePath $node -ArgumentList @('src\server.js') `
  -WorkingDirectory $AppRoot -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $AppRoot 'logs\g06l-b-stdout.log') `
  -RedirectStandardError (Join-Path $AppRoot 'logs\g06l-b-stderr.log')

New-Item -ItemType Directory -Force -Path (Join-Path $AppRoot 'logs') | Out-Null

function Get-Json($url) {
  $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5
  if ([string]::IsNullOrWhiteSpace($r.Content)) { throw "empty body $url" }
  try { return ($r.Content | ConvertFrom-Json) }
  catch { throw "JSON parse FAIL $url : $($_.Exception.Message)" }
}

try {
  $health = $null
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $health = Get-Json "http://127.0.0.1:$Port/api/health"
      if ($health.ok) { break }
    } catch { }
  }
  if (-not $health -or -not $health.ok) { throw 'health failed' }
  if ($health.realOrganizeEnabled -ne $false) { throw 'realOrganize must be false' }

  $st = Get-Json "http://127.0.0.1:$Port/api/read-safety/status"
  if ($st.agentPicksRealFolders -ne $false) { throw 'agent must not pick folders' }
  if ($st.realFolderPick -ne 'NOT_RUN') { throw "expected NOT_RUN got $($st.realFolderPick)" }
  Write-Host "status realFolderPick=$($st.realFolderPick) phase=$($st.phase)"

  $dash = Get-Json "http://127.0.0.1:$Port/api/dashboard"
  $csrf = $dash.csrfToken
  if (-not $csrf) { throw 'csrf missing' }

  $body = '{}' 
  $verify = Invoke-WebRequest "http://127.0.0.1:$Port/api/read-safety/verify-artificial" `
    -Method POST -Body $body -ContentType 'application/json' `
    -Headers @{ 'x-csrf-token' = $csrf } -UseBasicParsing -TimeoutSec 60
  $vj = $verify.Content | ConvertFrom-Json
  if ($vj.ok -ne $true) { throw "verify failed: $($verify.Content)" }
  if ($vj.realFolderPick -ne 'NOT_RUN') { throw 'verify must keep realFolderPick NOT_RUN' }
  Write-Host "verify-artificial PASS sha=$($vj.sha256Verified) files=$($vj.metadataFiles)"
  Write-Host '=== smoke-read-safety PASS ==='
} finally {
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
}
exit 0
