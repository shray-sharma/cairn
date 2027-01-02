<#
  The off-site copy of an installed server's backups: every evening they're copied to another
  folder, such as Google Drive's. Cairn's server can't do it, because that folder belongs to the
  person who is signed in. On the server's PC, as that person and not as an administrator:

    powershell -ExecutionPolicy Bypass -File offsite.ps1 -From 'D:\Cairn backup' -To 'G:\My Drive\Cairn backup'

  This checks both folders, leaves a copy of itself in %LOCALAPPDATA%\Cairn off-site copy, makes the
  task "Cairn off-site copy" and runs it once. Running it again replaces the task. The task runs the
  copy with -Run.

  Only Windows' own PowerShell 5.1 and robocopy are needed. Every run adds a line to
  <From>-offsite.log, which the server reads: Cairn says if a copy failed or is too old. The backups
  are encrypted, and the recovery key isn't copied.
#>
param(
  [Parameter(Mandatory)] [string] $From,
  [Parameter(Mandatory)] [string] $To,
  [switch] $Run,
  # How long to wait for a backup to end, in seconds
  [int] $Wait = 3600
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# PowerShell 7 leaves its own module path here, and 5.1 can't load those modules.
$env:PSModulePath = "$PSHOME\Modules"

$TaskName = 'Cairn off-site copy'
# A backslash before the closing quote would end up in the task's folder.
$From = $From.TrimEnd('\', '/')
$To = $To.TrimEnd('\', '/')
$log = "$From-offsite.log"

function Get-Hash([string] $File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash }

# Why the copy can't be made, or nothing. It's a mirror, which deletes everything else in the folder:
# so that has to be new, empty, or a copy of these same backups.
function Get-Problem {
  foreach ($folder in $From, $To) {
    if ($folder -notmatch '^([a-z]:|\\\\[^\\]+\\[^\\]+)\\[^\\]') {
      return "Give the whole path of a folder, such as 'D:\Cairn backup', not '$folder'."
    }
  }
  # An empty folder in place of the backups, as on a new drive, would empty the copy too.
  $config = Join-Path $From 'config'
  $snapshots = Join-Path $From 'snapshots'
  if (-not (Test-Path -LiteralPath $config -PathType Leaf -ErrorAction SilentlyContinue) -or
    -not (Get-ChildItem -LiteralPath $snapshots -ErrorAction SilentlyContinue | Select-Object -First 1)) {
    return "There's no backup in $From, or this account can't read it."
  }
  if ("$To\".StartsWith("$From\", [StringComparison]::OrdinalIgnoreCase)) {
    return 'The copy has to go into a folder outside of the backups.'
  }
  $parent = Split-Path $To -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    return "$parent isn't there. Is Google Drive running and signed in on this PC?"
  }
  if (-not (Test-Path -LiteralPath $To)) { return }
  if (-not (Get-ChildItem -LiteralPath $To -Force | Select-Object -First 1)) { return }
  $copied = Join-Path $To 'config'
  if (-not (Test-Path -LiteralPath $copied -PathType Leaf)) {
    return "There are other files in $To, and the copy would delete them. Give a new folder."
  }
  if ((Get-Hash $copied) -ne (Get-Hash $config)) {
    return "There are other backups in $To, and the copy would delete them. Give a new folder."
  }
}

function Get-LogLines { if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log } }
function Write-Log([string] $Line) {
  [IO.File]::AppendAllText($log, "$(Get-Date -Format s) $Line`r`n")
}

# restic has a file here while it makes a backup or clears old ones.
function Test-Busy {
  [bool] (Get-ChildItem -LiteralPath (Join-Path $From 'locks') -ErrorAction SilentlyContinue | Select-Object -First 1)
}

# After the PC was off, the server catches up on its backup just when this task does. Half of a backup
# is no use, so this waits until there's been no lock for 15 seconds: clearing old ones has its own.
function Wait-Backup {
  $end = (Get-Date).AddSeconds($Wait)
  $quiet = 0
  $needed = [Math]::Min(15, $Wait)
  while ($quiet -lt $needed) {
    if ((Get-Date) -ge $end -and (Test-Busy)) { return $false }
    Start-Sleep 1
    if (Test-Busy) { $quiet = 0 } else { $quiet++ }
  }
  return $true
}

if ($Run) {
  try {
    if (-not (Wait-Backup)) { Write-Log 'a backup was still running'; exit 1 }
    $problem = Get-Problem
    if ($problem) { Write-Log $problem; exit 1 }
    # /FFT and /DST: Google Drive's own drive rounds times, and every file would look new each day.
    # Below 8 it worked: 0 is nothing new, 1 is files copied.
    robocopy $From $To /MIR /FFT /DST /R:2 /W:5 /NP /NFL /NDL /NJH /NJS | Out-Null
    $code = $LASTEXITCODE
    if ($code -ge 8) { Write-Log "failed (robocopy $code)"; exit 1 }
    Write-Log "copied (robocopy $code)"
    exit 0
  } catch {
    Write-Log "failed ($($_.Exception.Message))"
    exit 1
  }
}

$problem = Get-Problem
if ($problem) { Write-Output $problem; exit 1 }
$folder = Join-Path $env:LOCALAPPDATA 'Cairn off-site copy'
$script = Join-Path $folder 'offsite.ps1'
New-Item -ItemType Directory -Force $folder | Out-Null
if ($PSCommandPath -ne $script) { Copy-Item -LiteralPath $PSCommandPath $script -Force }

# In conhost without a window, so that nothing flashes up over a game.
$powershell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$arguments = "--headless `"$powershell`" -NoProfile -NonInteractive -ExecutionPolicy Bypass " +
  "-File `"$script`" -From `"$From`" -To `"$To`" -Run"
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument $arguments
# After the backup at 20:00. If the PC was off or nobody was signed in, it runs as soon as it can.
$trigger = New-ScheduledTaskTrigger -Daily -At '21:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Description "Copies Cairn's encrypted backups to $To." -Force | Out-Null
Write-Output "Cairn's backups are copied to $To every day at 21:30. The first copy is running."
$before = @(Get-LogLines).Count
Start-ScheduledTask -TaskName $TaskName
do { Start-Sleep 1 } while ((Get-ScheduledTask -TaskName $TaskName).State -in 'Queued', 'Running')
$lines = @(Get-LogLines)
if ($lines.Count -eq $before) { Write-Output "It didn't run."; exit 1 }
Write-Output $lines[-1]
if ($lines[-1] -notmatch '^\S+ copied') { exit 1 }
