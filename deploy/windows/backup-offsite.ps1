#Requires -Version 7
# Copies the encrypted restic repository to Google Drive (SPEC §6: the off-site copy). Run daily
# by the "Cairn off-site backup" task under the owner's account (backup-offsite-setup.ps1):
# the service can't see the Drive folder, which belongs to the signed-in user.
#   pwsh -File deploy\windows\backup-offsite.ps1
#   pwsh -File deploy\windows\backup-offsite.ps1 -Destination 'G:\My Drive\Cairn backup'
# The repository is encrypted, so Drive only ever holds ciphertext. The restic password stays in
# the password manager: without it the copy can't be restored. Drive keeps old versions of
# changed files, so a bad copy can be undone there.
param([string]$Destination)
. (Join-Path $PSScriptRoot 'common.ps1')
if (-not $Destination) { $Destination = $OffsiteDefault }

$log = Join-Path $BackupRoot '..\cairn-offsite.log'
function Write-Log([string]$line) {
  "$(Get-Date -Format s) $line" | Add-Content -Path $log
}

if (-not (Test-Path $BackupRepo)) { Write-Log "no repository at $BackupRepo"; exit 1 }
if (-not (Test-Path (Split-Path $Destination -Parent))) {
  Write-Log "Drive folder not found: $(Split-Path $Destination -Parent)"
  exit 1
}
if (-not (Test-OffsiteFolder $Destination)) {
  Write-Log "other files in $Destination"
  exit 1
}

# /MIR keeps the copy identical, including restic's pruned files. Robocopy exit codes below 8
# mean success (0 = nothing to copy, 1 = files copied, ...).
robocopy $BackupRepo $Destination /MIR /R:2 /W:5 /NP /NFL /NDL /NJH /NJS | Out-Null
$code = $LASTEXITCODE
Write-Log ($code -lt 8 ? "copied (robocopy $code)" : "failed (robocopy $code)")
exit ($code -lt 8 ? 0 : 1)
