#Requires -Version 7
# Deploys the repo's committed HEAD to the service from your own account, no admin needed
# (after deploy-setup.ps1 once). From the repo:
#   pnpm deploy:server                                   runs pnpm check first, then deploys
#   pwsh -File deploy\windows\deploy.ps1 -SkipChecks     deploys without the checks
#   pwsh -File deploy\windows\deploy.ps1 -Rollback       puts back the previous version
# Uncommitted work is never deployed. The database is never touched here: the server snapshots
# it before applying any migration, and a rollback after a migration needs that snapshot.
param(
  [switch]$SkipChecks,
  [switch]$Rollback
)
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
  throw "The $ServiceId service is not installed. Run install.ps1 from an admin terminal first."
}
# Without deploy-setup.ps1 the app folder isn't writable here: say so before stopping anything.
try {
  $probe = Join-Path $AppDir '.deploy-probe'
  Set-Content -LiteralPath $probe -Value '' -ErrorAction Stop
  Remove-Item -LiteralPath $probe
} catch {
  throw 'This account can''t deploy yet. Run once from an admin terminal: pwsh -File deploy\windows\deploy-setup.ps1'
}

if ($Rollback) {
  if (-not (Test-Path (Join-Path $PrevDir 'DEPLOYED_COMMIT'))) { throw 'There is no previous version to roll back to.' }
  Stop-Service -Name $ServiceId
  robocopy $PrevDir $AppDir /MIR /R:1 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Rollback copy failed (robocopy $LASTEXITCODE)." }
  if (Start-CairnService) {
    Write-Host "Rolled back to commit $(Get-Content (Join-Path $AppDir 'DEPLOYED_COMMIT'))."
    exit 0
  }
  exit 1
}

Assert-Node
if (-not $SkipChecks) {
  Push-Location $RepoRoot
  try {
    Invoke-Checked 'pnpm check' { pnpm check }
  } finally {
    Pop-Location
  }
}
if (-not (Publish-Release)) { exit 1 }
