#Requires -Version 7
#Requires -RunAsAdministrator
# One-time setup so your own account can deploy the server without admin (deploy.ps1, or
# `pnpm deploy:server`). Run from an admin terminal, signed in as the account that will deploy:
#   pwsh -File deploy\windows\deploy-setup.ps1
# That account gets: modify on app, app.prev and runtime, modify on the service config, read on
# the logs, and start/stop/query on this one service. .env and data\ stay admin- and
# service-only. Safe to re-run.
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
  throw "The $ServiceId service is not installed. Run install.ps1 first."
}

# An elevated terminal still runs as the signed-in account, so this is the deployer.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
Grant-Deployer $identity.User.Value
Write-Host "$($identity.Name) can now deploy without admin: pnpm deploy:server"
