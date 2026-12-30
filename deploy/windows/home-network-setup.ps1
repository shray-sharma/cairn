#Requires -Version 7
#Requires -RunAsAdministrator
# One-time setup so a paired phone can reach the server over home Wi-Fi, without Tailscale (SPEC §6).
# Adds a Windows Firewall rule. From an admin terminal:
#   pwsh -File deploy\windows\home-network-setup.ps1
#   pwsh -File deploy\windows\home-network-setup.ps1 -Remove     closes it again
# The rule covers only the server's own node.exe on one port, on networks Windows has as Private,
# from devices on the same network. Safe to re-run.
param([switch]$Remove)
. (Join-Path $PSScriptRoot 'common.ps1')

Remove-HomeNetworkRule
if ($Remove) {
  Write-Host 'The home network rule is removed. The phone uses Tailscale.'
  exit 0
}

New-NetFirewallRule -Name $HomeRuleName -DisplayName 'Cairn (home network)' `
  -Description 'Lets paired phones reach the Cairn server from this home network.' `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort $HomePort -Program $NodeExe `
  -Profile Private -RemoteAddress LocalSubnet | Out-Null
Write-Host "Devices on this home network can reach the server on port $HomePort."

# On a network Windows has as Public, the rule doesn't apply.
$public = Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public'
foreach ($network in $public) {
  Write-Warning "$($network.InterfaceAlias) is set to Public, so phones can't connect through it. If it's your home network, set it to Private in Settings > Network & internet."
}
if (-not (Get-NetTCPConnection -State Listen -LocalPort $HomePort -ErrorAction SilentlyContinue)) {
  Write-Host 'The server isn''t listening there yet. Deploy the current version: pnpm deploy:server'
}
