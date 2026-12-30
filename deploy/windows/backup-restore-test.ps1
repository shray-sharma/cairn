#Requires -Version 7
#Requires -RunAsAdministrator
# Restores the latest backup to a temporary folder and checks the database in it, then deletes
# the temporary copy. Never touches the live data or the repository. From an admin terminal:
#   pwsh -File deploy\windows\backup-restore-test.ps1
. (Join-Path $PSScriptRoot 'common.ps1')

Import-ResticPassword
$restic = if (Test-Path $ResticExe) { $ResticExe } else { Resolve-Command 'restic' }
if (-not $restic) { throw 'restic not found. Install it: winget install --id restic.restic' }

Write-Host 'Snapshots:'
Invoke-Checked 'restic snapshots' { & $restic snapshots --tag cairn --compact }

$target = Join-Path ([IO.Path]::GetTempPath()) "cairn-restore-$(Get-Date -Format yyyyMMdd-HHmmss)"
try {
  # Restore only the snapshot folder: restoring its parents (C:\ProgramData, ...) would try to
  # set their metadata too.
  $nightly = Join-Path $DataDir 'backups\nightly'
  # C:\ProgramData\cairn\... is stored as /C/ProgramData/cairn/... (plain string replaces, no regex).
  $inSnapshot = '/' + $nightly.Replace(':', '').Replace('\', '/')
  Invoke-Checked 'restic restore' {
    & $restic restore "latest:$inSnapshot" --tag cairn --target $target --quiet
  }
  $db = Get-Item (Join-Path $target 'cairn.db') -ErrorAction SilentlyContinue
  if (-not $db) { throw 'The latest snapshot has no cairn.db.' }
  Write-Host "Restored: $($db.FullName)"
  Push-Location (Join-Path $AppDir 'apps\server')
  try {
    Invoke-Checked 'verify-db' { & $NodeExe src\cli.ts verify-db $db.FullName }
  } finally {
    Pop-Location
  }
  Write-Host 'Restore test passed.'
} finally {
  Remove-Item Env:RESTIC_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path $target) { Remove-Item -Recurse -Force $target }
}
