# Create Desktop shortcut (GOAL 03-F exception).
# Allowed even if Desktop is OneDrive-synced. Never overwrite existing .lnk.
# Does not change sync settings or move the app/DB to OneDrive.
$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
$Vbs = Join-Path $AppRoot 'scripts\SmartCleaner.vbs'
$Ico = Join-Path $AppRoot 'public\icons\app.ico'
$Desktop = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $Desktop 'Smart Cleaner.lnk'

Write-Host "Desktop: $Desktop"

$result = [ordered]@{
  created = $false
  held = $false
  reason = $null
  shortcutPath = $ShortcutPath
  desktop = $Desktop
  onedriveDesktop = $false
}

$odRoots = @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ }
foreach ($root in $odRoots) {
  $r = [IO.Path]::GetFullPath($root).TrimEnd('\')
  $t = [IO.Path]::GetFullPath($Desktop)
  if ($t.StartsWith($r + '\', [StringComparison]::OrdinalIgnoreCase) -or
      $t.Equals($r, [StringComparison]::OrdinalIgnoreCase)) {
    $result.onedriveDesktop = $true
  }
}
if ($Desktop -match '\\OneDrive') { $result.onedriveDesktop = $true }

if (-not (Test-Path $Vbs)) {
  $result.held = $true
  $result.reason = "ランチャーが見つかりません: $Vbs"
  $result | ConvertTo-Json -Compress
  exit 2
}

if (-not (Test-Path $Ico)) {
  $result.held = $true
  $result.reason = "アイコンが見つかりません: $Ico"
  $result | ConvertTo-Json -Compress
  exit 2
}

if (Test-Path -LiteralPath $ShortcutPath) {
  $result.held = $true
  $result.reason = '既存のショートカットを上書きしないため作成しませんでした'
  $result.created = $false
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
$sc.IconLocation = "$Ico,0"
$sc.Save()

$result.created = $true
$result.reason = if ($result.onedriveDesktop) {
  'GOAL 03 例外として OneDrive Desktop にショートカットを1つ作成しました（同期設定は変更なし）'
} else {
  'デスクトップにショートカットを作成しました'
}
$result | ConvertTo-Json -Compress
exit 0
