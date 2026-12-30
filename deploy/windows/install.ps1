#Requires -Version 7
#Requires -RunAsAdministrator
# First-time install of the Cairn server as a Windows service. Run from an admin terminal:
#   pwsh -File deploy\windows\install.ps1
# Safe to re-run after a failed attempt; never touches an existing database.
. (Join-Path $PSScriptRoot 'common.ps1')

if (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue) {
  throw "The $ServiceId service is already installed. Use update.ps1 to deploy a new version, or uninstall.ps1 first to reinstall."
}
Assert-Node

$winswLink = (Get-Command winsw -ErrorAction SilentlyContinue)?.Source
if (-not $winswLink) { throw "WinSW not found. Install it: winget install --id CloudBees.WindowsServiceWrapper --version 2.12.0.0" }
$winswItem = Get-Item $winswLink
$winsw = if ($winswItem.LinkTarget) { $winswItem.LinkTarget } else { $winswItem.FullName }

# Folders. Only admins, SYSTEM and the service account can read anything under $Root:
# it will hold mood history. The service (LocalService) can write only data\ and service\logs\.
foreach ($dir in $Root, $DataDir, $ServiceDir, $LogDir) {
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
}
Invoke-Checked 'icacls (root)' {
  icacls $Root /inheritance:r /grant:r "${SidAdmins}:(OI)(CI)F" "${SidSystem}:(OI)(CI)F" "${SidLocalService}:(OI)(CI)RX" | Out-Null
}
Invoke-Checked 'icacls (data)' { icacls $DataDir /grant "${SidLocalService}:(OI)(CI)M" | Out-Null }
Invoke-Checked 'icacls (logs)' { icacls $LogDir /grant "${SidLocalService}:(OI)(CI)M" | Out-Null }

# Secrets go here later (see .env.example). An empty file avoids Node's "not found" notice.
if (-not (Test-Path $EnvFile)) { New-Item -ItemType File -Path $EnvFile | Out-Null }

Publish-App $AppDir
Install-Runtime
Install-Restic
Install-Voice
Install-Llm

# WinSW: one renamed copy per service, with its XML next to it.
Copy-Item -Path $winsw -Destination $ServiceExe -Force
Write-ServiceXml

Invoke-Checked 'WinSW install' { & $ServiceExe install }
# Run as LocalService (no admin rights, no network credentials) instead of LocalSystem.
Invoke-Checked 'sc config' { sc.exe config $ServiceId obj= 'NT AUTHORITY\LocalService' password= '' | Out-Null }

if (Start-CairnService) {
  Write-Host "Installed. The server is running on http://127.0.0.1:$Port and starts at boot."
} else {
  Write-Host 'The service is installed but not running. Fix the error, then run update.ps1.'
  exit 1
}
