# DPAPI helper — stdin payload only; mode via SCC_DPAPI_MODE (protect|unprotect)
# Never logs secrets. CurrentUser scope.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$mode = $env:SCC_DPAPI_MODE
$payload = [Console]::In.ReadToEnd()
if ($mode -eq 'protect') {
  $bytes = [Text.Encoding]::UTF8.GetBytes([string]$payload)
  $prot = [System.Security.Cryptography.ProtectedData]::Protect(
    $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($prot))
} elseif ($mode -eq 'unprotect') {
  $b64 = ([string]$payload).Trim()
  $prot = [Convert]::FromBase64String($b64)
  $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $prot, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))
} else {
  throw 'SCC_DPAPI_MODE must be protect or unprotect'
}
