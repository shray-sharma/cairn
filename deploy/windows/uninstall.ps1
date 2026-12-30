#Requires -Version 7
#Requires -RunAsAdministrator
# Removes the Windows service and its firewall rule. Leaves the app, data, backups and logs in %ProgramData%\cairn.
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
  Write-Host 'The service is not installed.'
  exit 0
}
Stop-Service -Name $ServiceId -ErrorAction SilentlyContinue
Invoke-Checked 'WinSW uninstall' { & $ServiceExe uninstall }
Remove-HomeNetworkRule
Write-Host "Service removed. Data is still in $DataDir."
