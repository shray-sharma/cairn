#Requires -Version 7
#Requires -RunAsAdministrator
# Deploys the repo's committed HEAD to the service from an admin terminal:
#   pwsh -File deploy\windows\update.ps1
# After deploy-setup.ps1, `pnpm deploy:server` (deploy.ps1) does the same without admin; this
# stays for when that isn't set up. The service is stopped while the new version installs (pnpm
# links packages with absolute paths, so it must install in its final folder). The previous
# version is kept in app.prev. The database is never touched here; the server snapshots it
# before applying any migrations (data\backups\pre-migrate).
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
  throw "The $ServiceId service is not installed. Run install.ps1 first."
}
Assert-Node

$stale = Join-Path $Root 'app.new'   # Left by older versions of this script.
if (Test-Path $stale) { Remove-Item -Recurse -Force $stale }

if (-not (Publish-Release)) { exit 1 }
