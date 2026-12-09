# Smart Cleaner launcher (GOAL 02-F / GOAL 06 DESKTOP)
# Starts the localhost server, then a dedicated Edge app window (no URL bar).
# Does not attach to another install's data/port. Does not kill unrelated processes.
# ERR_CONNECTION_REFUSED happened when a browser opened 127.0.0.1 while this server was stopped.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$AppRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $AppRoot 'src\server.js'))) {
  $AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
  $AppRoot = Split-Path -Parent $AppRoot
}
$AppRoot = [System.IO.Path]::GetFullPath($AppRoot)
Set-Location $AppRoot

$Port = if ($env:SCC_PORT) { [int]$env:SCC_PORT } else { 8787 }
$HostAddr = '127.0.0.1'

function Show-LaunchNotice([string]$message) {
  try {
    $shell = New-Object -ComObject WScript.Shell
    [void]$shell.Popup($message, 0, 'Smart Cleaner', 48)
  } catch {
    Write-Host $message
  }
}

function Write-LaunchLog([string]$logDir, [string]$message) {
  try {
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
    $line = '{0} {1}' -f (Get-Date -Format 'o'), $message
    Add-Content -LiteralPath (Join-Path $logDir 'launcher.log') -Value $line -Encoding UTF8
  } catch {
    Write-Host $message
  }
}

function Resolve-NodeExe {
  $bundled = Join-Path $AppRoot 'runtime\node.exe'
  if (Test-Path $bundled) { return $bundled }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Resolve-EdgeExe {
  $candidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
    (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  return $null
}

function Get-AppRootKey([string]$root) {
  $bytes = [Text.Encoding]::UTF8.GetBytes($root.TrimEnd('\').ToLowerInvariant())
  $sha = [Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  return ([BitConverter]::ToString($sha)).Replace('-', '').ToLowerInvariant()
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

function Get-ProfileEdge([string]$profileId) {
  $needle = '*' + $profileId + '*'
  @(Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and ($_.CommandLine -like $needle) })
}

function Get-AppEdge([string]$profileId) {
  @(Get-ProfileEdge $profileId | Where-Object { $_.CommandLine -like '*--app=*' })
}

function Open-EdgeApp([string]$edgeExe, [string]$edgeProfile, [int]$p) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $edgeExe
  $psi.Arguments = "--app=http://${HostAddr}:${p}/ --user-data-dir=""$edgeProfile"" --no-first-run --no-default-browser-check --disable-sync --disable-extensions --disable-session-crashed-bubble --window-size=1280,860"
  $psi.UseShellExecute = $true
  [void][System.Diagnostics.Process]::Start($psi)
}

function Wait-AppWindow([string]$profileId, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $apps = @(Get-AppEdge $profileId)
    if ($apps.Count -gt 0) {
      foreach ($edge in $apps) {
        $proc = Get-Process -Id $edge.ProcessId -ErrorAction SilentlyContinue
        if ($proc -and $proc.MainWindowHandle -ne 0) { return $true }
      }
    }
    Start-Sleep -Milliseconds 300
  }
  return ((@(Get-AppEdge $profileId)).Count -gt 0)
}

function Wait-AppWindowClosed([string]$profileId) {
  $quiet = 0
  while ($quiet -lt 3) {
    if ((@(Get-AppEdge $profileId)).Count -gt 0) { $quiet = 0 } else { $quiet++ }
    Start-Sleep -Milliseconds 400
  }
  foreach ($edge in @(Get-ProfileEdge $profileId)) {
    Stop-Process -Id $edge.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

function Stop-OwnedServer($proc, [int]$p, [string]$token) {
  if ($token) {
    try {
      Invoke-WebRequest -Uri "http://${HostAddr}:${p}/api/desktop/shutdown" -Method POST `
        -Headers @{ 'X-SCC-Shutdown' = $token } -UseBasicParsing -TimeoutSec 3 | Out-Null
    } catch {
      Write-Host "shutdown request: $($_.Exception.Message)"
    }
  }
  if (-not $proc) { return }
  $deadline = (Get-Date).AddSeconds(5)
  while (-not $proc.HasExited -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 200
  }
  if (-not $proc.HasExited) {
    $info = Get-CimInstance Win32_Process -Filter "ProcessId = $($proc.Id)" -ErrorAction SilentlyContinue
    if ($info -and $info.CommandLine -like '*server.js*') {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

if (-not (Test-Path (Join-Path $AppRoot 'package.json'))) {
  Show-LaunchNotice "Smart Cleaner のプログラムが見つかりません。インストールをやり直してください。"
  exit 1
}

$NodeExe = Resolve-NodeExe
if (-not $NodeExe) {
  Show-LaunchNotice "Smart Cleaner の実行プログラムが見つかりません。配布用のセットアップから入れ直してください。コマンドの入力は不要です。"
  exit 1
}

$installMarker = Join-Path $AppRoot 'install.marker'
$wantInstall = Test-Path $installMarker
if ($wantInstall) { $env:SCC_INSTALL_MODE = '1' }

$logDir = if ($wantInstall) {
  Join-Path $env:LOCALAPPDATA 'SmartCleaner\logs'
} else {
  Join-Path $AppRoot 'logs'
}
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$appKey = Get-AppRootKey $AppRoot
$profileId = 'scc-edge-' + $appKey.Substring(0, 16)
$edgeProfile = Join-Path $logDir $profileId
$edgeExe = Resolve-EdgeExe
$lockPath = Join-Path $logDir 'desktop-owner.json'
$mutex = New-Object System.Threading.Mutex($false, ("Local\SCCDesk_" + $appKey.Substring(0, 32)))
$mutexOwned = $false
$weStartedServer = $false
$nodeProc = $null
$shutdownToken = $null
$serverStopped = $false

try {
  try {
    $mutexOwned = $mutex.WaitOne(0)
  } catch [System.Threading.AbandonedMutexException] {
    $mutexOwned = $true
  }

  if (-not $mutexOwned) {
    $existing = Find-OwnRunningPort $Port
    if ($existing -and $edgeExe) {
      Write-LaunchLog $logDir "二重起動: 既存の画面を前面にします port=$existing"
      Open-EdgeApp $edgeExe $edgeProfile $existing
      exit 0
    }
    Show-LaunchNotice "Smart Cleaner はすでに起動しています。開いている画面を使ってください。アドレスを入力する必要はありません。"
    exit 0
  }

  Write-LaunchLog $logDir "launcher start root=$AppRoot node=$NodeExe"

  $found = Find-OwnRunningPort $Port
  if ($found) {
    $Port = $found
    Write-LaunchLog $logDir "既存の同一インスタンスに接続します port=$Port"
  } else {
    $foreign = Get-AppHealth $Port
    if ($foreign -and $foreign.ok -eq $true -and $foreign.app -eq 'Smart Cleaner' -and -not (Test-SameInstance $foreign)) {
      Write-LaunchLog $logDir "別インスタンスが :$Port を使用中 — ポートをずらします"
      $shift = 0
      do {
        $Port++
        $shift++
      } while ((Get-AppHealth $Port) -and $shift -lt 7)
      if ($shift -ge 7 -and (Get-AppHealth $Port)) {
        Show-LaunchNotice "Smart Cleaner の空きポートがありません。開いている Smart Cleaner を閉じてから、もう一度アイコンを押してください。"
        exit 1
      }
    }

    $shutdownToken = ([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
    $env:SCC_PORT = "$Port"
    $env:SCC_DESKTOP_WINDOW = '1'
    $env:SCC_SHUTDOWN_TOKEN = $shutdownToken
    $outLog = Join-Path $logDir 'launcher-stdout.log'
    $errLog = Join-Path $logDir 'launcher-stderr.log'
    Write-LaunchLog $logDir "サーバーを起動します port=$Port"
    $nodeProc = Start-Process -FilePath $NodeExe -ArgumentList @('src\server.js') `
      -WorkingDirectory $AppRoot -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    Remove-Item Env:\SCC_SHUTDOWN_TOKEN -ErrorAction SilentlyContinue
    $weStartedServer = $true

    $okPort = $null
    for ($i = 0; $i -lt 40; $i++) {
      Start-Sleep -Milliseconds 250
      $okPort = Find-OwnRunningPort $Port
      if ($okPort) { break }
    }
    if (-not $okPort) {
      $tail = ''
      if (Test-Path $errLog) {
        $tail = (Get-Content -LiteralPath $errLog -Tail 6 -ErrorAction SilentlyContinue) -join ' '
      }
      Write-LaunchLog $logDir "起動確認失敗 $tail"
      Show-LaunchNotice "Smart Cleaner を起動できませんでした。画面は開いていません。アドレスを自分で開く必要はありません。デスクトップのアイコンから、もう一度起動してください。"
      exit 1
    }
    $Port = $okPort
    Write-LaunchLog $logDir "起動完了 port=$Port"
  }

  if (-not $edgeExe) {
    Show-LaunchNotice "Smart Cleaner の画面を開くための Microsoft Edge が見つかりません。Windows の Edge を入れ直してから、アイコンをもう一度押してください。アドレスを自分で入力する必要はありません。"
    exit 1
  }

  @{
    ownerPid = $PID
    nodePid = $(if ($nodeProc) { $nodeProc.Id } else { 0 })
    port = $Port
    appRoot = $AppRoot
    profileId = $profileId
    startedByLauncher = [bool]$weStartedServer
  } | ConvertTo-Json | Set-Content -LiteralPath $lockPath -Encoding UTF8

  Open-EdgeApp $edgeExe $edgeProfile $Port
  if (-not (Wait-AppWindow $profileId 20)) {
    Write-LaunchLog $logDir "専用ウィンドウを確認できませんでした"
    Show-LaunchNotice "Smart Cleaner の画面を開けませんでした。アドレスを自分で開く必要はありません。アイコンから、もう一度起動してください。"
    exit 1
  }
  Write-LaunchLog $logDir "専用ウィンドウを表示しました port=$Port"
  Wait-AppWindowClosed $profileId
  Write-LaunchLog $logDir "専用ウィンドウを閉じました"
} catch {
  Write-LaunchLog $logDir ("起動エラー: " + $_.Exception.Message)
  Show-LaunchNotice "Smart Cleaner を起動できませんでした。アドレスを自分で開く必要はありません。デスクトップのアイコンから、もう一度起動してください。"
  exit 1
} finally {
  if ($mutexOwned -and $weStartedServer -and -not $serverStopped) {
    Stop-OwnedServer $nodeProc $Port $shutdownToken
    $serverStopped = $true
    Write-LaunchLog $logDir "起動したサーバーを停止しました port=$Port"
  }
  if ($mutexOwned -and (Test-Path -LiteralPath $lockPath)) {
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
  }
  if ($mutexOwned) {
    try { [void]$mutex.ReleaseMutex() } catch { }
  }
  if ($mutex) { $mutex.Dispose() }
}

exit 0
