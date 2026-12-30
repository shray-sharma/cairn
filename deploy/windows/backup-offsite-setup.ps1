#Requires -Version 7
# One-time setup for the off-site copy (backup-offsite.ps1). Run as the owner, not as admin:
#   pwsh -File deploy\windows\backup-offsite-setup.ps1
#   pwsh -File deploy\windows\backup-offsite-setup.ps1 -Destination 'G:\My Drive\Cairn backup'
# Registers a daily task at 21:30, after the 20:00 backup. If the PC was off then, it runs as
# soon as it can. Safe to re-run: it replaces the task, with the folder given this time.
param([string]$Destination)
. (Join-Path $PSScriptRoot 'common.ps1')

$folder = Resolve-OffsiteFolder $Destination
$script = Join-Path $PSScriptRoot 'backup-offsite.ps1'
$pwsh = (Get-Command pwsh).Source
$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -File `"$script`""
if ($Destination) { $arguments += " -Destination `"$folder`"" }
$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At '21:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName 'Cairn off-site backup' -Action $action -Trigger $trigger `
  -Settings $settings -Description 'Copies the encrypted Cairn backup to Google Drive.' -Force | Out-Null
"Registered `"Cairn off-site backup`" (daily 21:30), to $folder."
