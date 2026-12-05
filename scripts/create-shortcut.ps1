# Create Desktop shortcut only when safe (GOAL 02-F).
# Hold if Desktop is OneDrive-synced or shortcut would overwrite.
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
$Vbs = Join-Path $AppRoot 'scripts\SmartCleaner.vbs'
$Ico = Join-Path $AppRoot 'public\icons\app.ico'
$Desktop = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $Desktop 'Smart Cleaner.lnk'

Write-Host "Desktop: $Desktop"

function Test-PathUnderOneDrive([string]$p) {
  $od = @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ }
  foreach ($root in $od) {
    if (-not $root) { continue }
    $r = [IO.Path]::GetFullPath($root).TrimEnd('\')
    $t = [IO.Path]::GetFullPath($p)
    if ($t.StartsWith($r + '\', [StringComparison]::OrdinalIgnoreCase) -or
        $t.Equals($r, [StringComparison]::OrdinalIgnoreCase)) {
      return $true
    }
  }
  # Known CloudFiles reparse / status
  try {
    $item = Get-Item -LiteralPath $Desktop -Force
    if ($item.Attributes.ToString() -match 'ReparsePoint') {
      # Heuristic: desktop under user profile OneDrive folder names
      if ($Desktop -match '\\OneDrive') { return $true }
    }
  } catch {}
  if ($Desktop -match '\\OneDrive') { return $true }
  return $false
}

$result = [ordered]@{
  created = $false
  held = $false
  reason = $null
  shortcutPath = $ShortcutPath
  desktop = $Desktop
}

if (-not (Test-Path $Vbs)) {
  $result.held = $true
  $result.reason = "ランチャーが見つかりません: $Vbs"
  $result | ConvertTo-Json -Compress
  exit 2
}

if (Test-PathUnderOneDrive $Desktop) {
  $result.held = $true
  $result.reason = 'デスクトップが OneDrive 同期配下のためショートカット作成を保留しました'
  $result | ConvertTo-Json -Compress
  exit 0
}

if (Test-Path $ShortcutPath) {
  $result.held = $true
  $result.reason = '既存のショートカットを上書きしないため保留しました'
  $result | ConvertTo-Json -Compress
  exit 0
}

$w = New-Object -ComObject WScript.Shell
$sc = $w.CreateShortcut($ShortcutPath)
$sc.TargetPath = 'wscript.exe'
$sc.Arguments = '"' + $Vbs + '"'
$sc.WorkingDirectory = $AppRoot
$sc.WindowStyle = 1
$sc.Description = 'Smart Cleaner — かんたん写真・ファイル整理'
if (Test-Path $Ico) { $sc.IconLocation = "$Ico,0" }
$sc.Save()

$result.created = $true
$result.reason = 'デスクトップにショートカットを作成しました'
$result | ConvertTo-Json -Compress
exit 0
