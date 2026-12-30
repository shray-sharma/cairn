#Requires -Version 7
#Requires -RunAsAdministrator
# One-time backup setup. Run from an admin terminal after adding RESTIC_PASSWORD to
# %ProgramData%\cairn\.env:
#   pwsh -File deploy\windows\backup-setup.ps1
# Creates the encrypted restic repository on D:, gives the service access to it, and restarts
# the service so the first backup runs within a minute. The account you're signed in as gets to read
# it, for the off-site copy. Safe to re-run, also with a repository that came from another PC;
# never deletes anything.
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
  throw "The $ServiceId service is not installed. Run install.ps1 first."
}
if (-not (Resolve-Command 'restic')) {
  throw 'restic not found. Install it: winget install --id restic.restic'
}
Import-ResticPassword

# Only admins, SYSTEM, the service and your account can read the backups folder.
if (-not (Test-Path $BackupRoot)) { New-Item -ItemType Directory -Path $BackupRoot | Out-Null }
Invoke-Checked 'icacls (backups)' {
  icacls $BackupRoot /inheritance:r /grant:r "${SidAdmins}:(OI)(CI)F" "${SidSystem}:(OI)(CI)F" "${SidLocalService}:(OI)(CI)M" | Out-Null
}
# An elevated terminal still runs as the signed-in account, which makes the off-site copy.
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Invoke-Checked 'icacls (off-site copy)' { icacls $BackupRoot /grant "*${owner}:(OI)(CI)RX" | Out-Null }

Stop-Service -Name $ServiceId
Install-Restic
Write-ServiceXml

if (Test-Path (Join-Path $BackupRepo 'config')) {
  Write-Host "Repository already exists: $BackupRepo"
} else {
  Invoke-Checked 'restic init' { & $ResticExe init --quiet }
  Write-Host "Created the encrypted repository: $BackupRepo"
}
Remove-Item Env:RESTIC_PASSWORD

if (Start-CairnService) {
  Write-Host 'The first backup runs within a minute. Check it with backup-restore-test.ps1.'
} else {
  exit 1
}
