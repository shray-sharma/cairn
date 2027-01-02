# Shared settings and helpers for the Windows service scripts. Dot-source it.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root       = Join-Path $env:ProgramData 'cairn'
$AppDir     = Join-Path $Root 'app'
# The version before the last deploy, for a rollback (deploy.ps1 -Rollback).
$PrevDir    = Join-Path $Root 'app.prev'
$DataDir    = Join-Path $Root 'data'
$ServiceDir = Join-Path $Root 'service'
$LogDir     = Join-Path $ServiceDir 'logs'
$ServiceId  = 'cairn-server'
$ServiceExe = Join-Path $ServiceDir "$ServiceId.exe"
$RuntimeDir = Join-Path $Root 'runtime'
$Port       = 4180
# HTTPS for phones on the home network (home-network-setup.ps1 opens the firewall for it).
$HomePort   = 4182
$HomeRuleName = 'cairn-home-network'
# The service runs its own copy of node.exe. nvm's Node lives in the user profile, which the
# service account can't read, and `nvm use` must never change what the service runs.
$NodeExe    = Join-Path $RuntimeDir 'node.exe'
# Same for restic (winget installs it in the user profile).
$ResticExe  = Join-Path $RuntimeDir 'restic.exe'
# Backups go to a different physical disk from the live data (C:) and the dev drive (F:).
$BackupRoot = 'D:\Backup\Cairn'
$BackupRepo = Join-Path $BackupRoot 'restic'
# Where the off-site copy goes, unless backup-offsite-setup.ps1 was given another folder.
$OffsiteDefault = 'F:\Google Drive\Cairn backup'
$EnvFile    = Join-Path $Root '.env'
$RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
# Voice (SPEC 4.9a): whisper.cpp's Windows CUDA build, which runs Parakeet too, and that model.
# Downloaded once into cairn-tools\stt next to the repo (too big for git), copied into the runtime
# like node and restic.
$SttSource    = Join-Path (Split-Path $RepoRoot -Parent) 'cairn-tools\stt'
$VoiceDir     = Join-Path $RuntimeDir 'voice'
$VoiceExe     = Join-Path $VoiceDir 'parakeet-cli.exe'
$VoiceModel   = Join-Path $VoiceDir 'ggml-parakeet-tdt-0.6b-v3-q8_0.bin'
$FfmpegExe    = Join-Path $RuntimeDir 'ffmpeg.exe'
# Journal summaries (SPEC 4.9e): llama.cpp's Windows CUDA build and a model, in cairn-tools\llm.
$LlmSource    = Join-Path (Split-Path $RepoRoot -Parent) 'cairn-tools\llm'
$LlmModelName = 'gemma-4-26B-A4B-it-UD-Q4_K_M.gguf'
$LlmDir       = Join-Path $RuntimeDir 'llm'
$LlmExe       = Join-Path $LlmDir 'llama-server.exe'
$LlmModel     = Join-Path $LlmDir $LlmModelName
# Without an NVIDIA card: only whisper.cpp's build for processors, the same zip that the friends'
# installer takes (deploy\installer\pack.ts). With it, the server offers voice and key points as
# downloads in Settings (SPEC 4.15). In a folder of its own, so the two builds never mix.
$VoiceCpuZip  = Join-Path $SttSource 'download\whisper-cpu-b5907\whisper-bin-x64.zip'
$VoiceCpuDir  = Join-Path $RuntimeDir 'voice-cpu'
$VoiceCpuExe  = Join-Path $VoiceCpuDir 'parakeet-cli.exe'
# What that and llama.cpp need of Visual C++. A new PC can be without them.
$VisualCpp    = 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll'

# Well-known SIDs, so the scripts work on any Windows display language.
$SidAdmins       = '*S-1-5-32-544'
$SidSystem       = '*S-1-5-18'
$SidLocalService = '*S-1-5-19'

# The active Node (nvm's) builds native modules and is copied as the service runtime, so both match.
function Assert-Node {
  $version = & node --version
  if ($version -notmatch '^v24\.') {
    throw "The service needs Node 24; the active Node is $version. Run 'nvm use 24'."
  }
}

# Copies the active node.exe to $RuntimeDir. Stop the service first if it's running.
function Install-Runtime {
  $source = (& node -p 'process.execPath').Trim()
  if (-not (Test-Path $RuntimeDir)) { New-Item -ItemType Directory -Path $RuntimeDir | Out-Null }
  Copy-Item -Path $source -Destination $NodeExe -Force
  Write-Host "Service runtime: Node $(& $NodeExe --version)"
}

# Resolves a winget-installed command (a symlink in the user profile) to its real file.
function Resolve-Command([string] $Name) {
  $source = (Get-Command $Name -ErrorAction SilentlyContinue)?.Source
  if (-not $source) { return $null }
  $item = Get-Item $source
  if ($item.LinkTarget) { return $item.LinkTarget }
  return $item.FullName
}

# Copies restic into $RuntimeDir if it's installed. Stop the service first if it's running.
function Install-Restic {
  $source = Resolve-Command 'restic'
  if (-not $source) {
    Write-Host 'restic is not installed; backups stay off. See deploy\windows\README.md.'
    return
  }
  if (-not (Test-Path $RuntimeDir)) { New-Item -ItemType Directory -Path $RuntimeDir | Out-Null }
  Copy-Item -Path $source -Destination $ResticExe -Force
  Write-Host "Service restic: $((& $ResticExe version) -split ' ' | Select-Object -Index 1)"
}

# Whether this PC has an NVIDIA card, also one without its driver. If Windows can't say, it counts as
# having one: a deploy must never take a PC's voice off its card because of that. Asked once, so a
# whole deploy goes by the same answer.
$NvidiaCard = $null
function Test-NvidiaCard {
  if ($null -eq $script:NvidiaCard) {
    try {
      $cards = Get-CimInstance Win32_PnPEntity -Filter "PNPClass = 'Display'" -ErrorAction Stop
      $script:NvidiaCard = @($cards | Where-Object DeviceID -like 'PCI\VEN_10DE&*').Count -gt 0
    } catch {
      Write-Warning "Couldn't look for an NVIDIA card: $($_.Exception.Message)"
      $script:NvidiaCard = $true
    }
  }
  return $script:NvidiaCard
}

# Unpacks the program that voice and key points are downloaded for, on a PC without an NVIDIA card.
# Stop the service first if it's running. Without it, both stay off.
function Install-VoiceCpu {
  if (-not (Test-Path $VoiceCpuZip)) {
    Write-Host "No NVIDIA card, and $VoiceCpuZip is missing; voice and key points stay off. See deploy\windows\README.md."
    return
  }
  $missing = @($VisualCpp | Where-Object { -not (Test-Path (Join-Path $env:SystemRoot "System32\$_")) })
  if ($missing) {
    Write-Host "No NVIDIA card, and Windows has no $($missing -join ', '); voice and key points stay off. Install Visual C++'s files, then deploy again: winget install --id Microsoft.VCRedist.2015+.x64"
    return
  }
  New-Item -ItemType Directory -Force -Path $VoiceCpuDir | Out-Null
  $files = 'parakeet-cli.exe', 'parakeet.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-*.dll' |
    ForEach-Object { "Release/$_" }
  # Windows' own, which reads zip files too.
  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $VoiceCpuZip -C $VoiceCpuDir --strip-components 1 @files
  if ($LASTEXITCODE -ne 0) {
    # Not a reason to leave the server stopped.
    Write-Warning "$VoiceCpuZip can't be unpacked; voice and key points may not work."
    return
  }
  Write-Host 'Service voice: no NVIDIA card, so voice and key points are downloads in Settings > Journal'
}

# Copies whisper.cpp's Parakeet program, its model and ffmpeg into $RuntimeDir if they're there. Stop
# the service first if it's running. Without them, voice stays off.
function Install-Voice {
  if (-not (Test-NvidiaCard)) {
    Install-VoiceCpu
    return
  }
  $bin = Join-Path $SttSource 'whisper\Release'
  $model = Join-Path $SttSource "parakeet\$(Split-Path $VoiceModel -Leaf)"
  $ffmpeg = Resolve-Command 'ffmpeg'
  if (-not (Test-Path (Join-Path $bin 'parakeet-cli.exe')) -or -not (Test-Path $model) -or -not $ffmpeg) {
    Write-Host 'parakeet-cli.exe, its model or ffmpeg is missing; voice stays off. See deploy\windows\README.md.'
    return
  }
  New-Item -ItemType Directory -Force -Path $VoiceDir | Out-Null
  Copy-Item -Path (Join-Path $bin 'parakeet-cli.exe') -Destination $VoiceDir -Force
  Copy-Item -Path (Join-Path $bin '*.dll') -Destination $VoiceDir -Force
  # The model is 670 MB: copy it only when it changed.
  $source = Get-Item $model
  $target = Get-Item $VoiceModel -ErrorAction SilentlyContinue
  if (-not $target -or $target.Length -ne $source.Length -or $target.LastWriteTimeUtc -ne $source.LastWriteTimeUtc) {
    Copy-Item -Path $model -Destination $VoiceModel -Force
  }
  Copy-Item -Path $ffmpeg -Destination $FfmpegExe -Force
  Write-Host "Service voice: $(Split-Path $VoiceModel -Leaf)"
}

# Copies llama.cpp's server and the summary model into $RuntimeDir if they're there. Stop the
# service first if it's running. Without them, journal entries go without summaries.
function Install-Llm {
  # Without a card, the server downloads a smaller model itself (Install-VoiceCpu).
  if (-not (Test-NvidiaCard)) { return }
  $bin = Join-Path $LlmSource 'bin'
  $model = Join-Path $LlmSource "download\$LlmModelName"
  if (-not (Test-Path (Join-Path $bin 'llama-server.exe')) -or -not (Test-Path $model)) {
    Write-Host 'llama.cpp or its model is missing; journal summaries stay off. See deploy\windows\README.md.'
    return
  }
  New-Item -ItemType Directory -Force -Path $LlmDir | Out-Null
  Copy-Item -Path (Join-Path $bin 'llama-server.exe') -Destination $LlmDir -Force
  Copy-Item -Path (Join-Path $bin '*.dll') -Destination $LlmDir -Force
  # The model is 17 GB: copy it only when it changed, and drop any other model left from before.
  $source = Get-Item $model
  $target = Get-Item $LlmModel -ErrorAction SilentlyContinue
  if (-not $target -or $target.Length -ne $source.Length -or $target.LastWriteTimeUtc -ne $source.LastWriteTimeUtc) {
    Copy-Item -Path $model -Destination $LlmModel -Force
  }
  Get-ChildItem -Path $LlmDir -Filter *.gguf | Where-Object Name -ne $LlmModelName | Remove-Item -Force
  Write-Host "Service summaries: llama.cpp with $LlmModelName"
}

# The service's voice and summary settings, once Install-Voice and Install-Llm have put the
# files in place. With only the program, the server offers both as downloads.
function Get-VoiceEnv {
  if (-not (Test-NvidiaCard)) {
    if (-not (Test-Path $VoiceCpuExe)) { return '' }
    return "<env name=`"CAIRN_PARAKEET_BIN`" value=`"$VoiceCpuExe`" />"
  }
  $lines = @()
  if ((Test-Path $VoiceExe) -and (Test-Path $VoiceModel) -and (Test-Path $FfmpegExe)) {
    $lines += "<env name=`"CAIRN_PARAKEET_BIN`" value=`"$VoiceExe`" />"
    $lines += "<env name=`"CAIRN_PARAKEET_MODEL`" value=`"$VoiceModel`" />"
    $lines += "<env name=`"CAIRN_FFMPEG_BIN`" value=`"$FfmpegExe`" />"
  }
  if ((Test-Path $LlmExe) -and (Test-Path $LlmModel)) {
    $lines += "<env name=`"CAIRN_LLM_BIN`" value=`"$LlmExe`" />"
    $lines += "<env name=`"CAIRN_LLM_MODEL`" value=`"$LlmModel`" />"
  }
  return $lines -join "`n  "
}

# Writes the WinSW config from the template. Takes effect at the next service start.
function Write-ServiceXml {
  $xml = (Get-Content (Join-Path $PSScriptRoot 'cairn-server.xml.template') -Raw).
    Replace('__ROOT__', $Root).Replace('__NODE__', $NodeExe).Replace('__PORT__', "$Port").
    Replace('__HOME_PORT__', "$HomePort").
    Replace('__RESTIC__', $ResticExe).Replace('__BACKUP_REPO__', $BackupRepo).
    Replace('__VOICE_ENV__', (Get-VoiceEnv))
  Set-Content -Path (Join-Path $ServiceDir "$ServiceId.xml") -Value $xml -Encoding utf8
}

# Whether the off-site copy can go into a folder. It's mirrored, which deletes everything else there,
# so the folder has to be new, empty, or an earlier copy.
function Test-OffsiteFolder([string] $Folder) {
  if (-not (Test-Path -LiteralPath $Folder)) { return $true }
  if (-not (Get-ChildItem -LiteralPath $Folder -Force | Select-Object -First 1)) { return $true }
  return (Test-Path -LiteralPath (Join-Path $Folder 'config') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $Folder 'data') -PathType Container)
}

# The folder for the off-site copy, from what was given to backup-offsite-setup.ps1. Says why if it
# can't be used: the task itself can only write to its log.
function Resolve-OffsiteFolder([string] $Destination) {
  $folder = ($Destination ? $Destination : $OffsiteDefault).TrimEnd('\', '/')
  if (-not [IO.Path]::IsPathFullyQualified($folder)) {
    throw "Give the whole path of a folder, such as 'G:\My Drive\Cairn backup', not '$Destination'."
  }
  $parent = Split-Path $folder -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    throw "$parent isn't there. Is Google Drive running and signed in on this PC? For another folder, add -Destination '<folder>'."
  }
  if (-not (Test-OffsiteFolder $folder)) {
    throw "There are other files in $folder, and the copy would delete them. Give a new folder, such as '$folder\Cairn backup'."
  }
  # Without rights to the folder, Test-Path fails instead of saying no.
  if (-not (Test-Path (Join-Path $BackupRepo 'config') -ErrorAction SilentlyContinue)) {
    throw "This account can't read a backup in $BackupRepo. Run backup-setup.ps1 from an admin terminal first."
  }
  return $folder
}

# Closes the server to the home network. Admin only.
function Remove-HomeNetworkRule {
  Get-NetFirewallRule -Name $HomeRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

# Puts RESTIC_PASSWORD from the service's .env into this process only, for admin restic commands.
# The value is never printed.
function Import-ResticPassword {
  $line = Get-Content $EnvFile -ErrorAction SilentlyContinue |
    Where-Object { $_ -match '^\s*RESTIC_PASSWORD\s*=\s*\S' } | Select-Object -Last 1
  if (-not $line) {
    throw "RESTIC_PASSWORD is not set in $EnvFile. Add it (notepad `"$EnvFile`"), and keep a copy somewhere safe off this PC."
  }
  $value = ($line -split '=', 2)[1].Trim()
  if ($value.Length -ge 2 -and $value[0] -eq $value[-1] -and $value[0] -in '"', "'") {
    $value = $value.Substring(1, $value.Length - 2)
  }
  $env:RESTIC_PASSWORD = $value
  $env:RESTIC_REPOSITORY = $BackupRepo
}

function Invoke-Checked([string] $What, [scriptblock] $Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)." }
}

# Exports the committed HEAD (never uncommitted work) into $Target and installs production dependencies.
function Publish-App([string] $Target) {
  $sha = (git -C $RepoRoot rev-parse --short HEAD).Trim()
  if (git -C $RepoRoot status --porcelain) {
    Write-Warning "The repo has uncommitted changes. They are not deployed; deploying commit $sha."
  }
  # Empty the folder rather than replace it: it keeps its permissions, which let the owner's
  # account deploy without admin (deploy-setup.ps1).
  if (Test-Path $Target) {
    Get-ChildItem -LiteralPath $Target -Force | Remove-Item -Recurse -Force
  } else {
    New-Item -ItemType Directory -Path $Target | Out-Null
  }

  $zip = Join-Path ([IO.Path]::GetTempPath()) "cairn-$sha.zip"
  Invoke-Checked 'git archive' { git -C $RepoRoot archive --format=zip -o $zip HEAD }
  Expand-Archive -Path $zip -DestinationPath $Target
  Remove-Item $zip
  Set-Content -Path (Join-Path $Target 'DEPLOYED_COMMIT') -Value $sha

  # The Android app that `pnpm installer` built last, for the phone to update from this server.
  $phone = Join-Path $RepoRoot 'dist\phone'
  if (Test-Path -LiteralPath $phone) {
    $dist = New-Item -ItemType Directory -Path (Join-Path $Target 'dist')
    Copy-Item -LiteralPath $phone -Destination $dist -Recurse
  }

  Push-Location $Target
  try {
    # Cairn's pages for a browser. What builds them doesn't stay.
    Invoke-Checked 'pnpm install' {
      pnpm install --frozen-lockfile --ignore-scripts --filter '@cairn/web...'
    }
    Invoke-Checked 'the pages' { pnpm --filter '@cairn/web' build --logLevel warn }
    foreach ($folder in 'node_modules', 'apps\web\node_modules', 'packages\shared\node_modules') {
      $modules = Join-Path $Target $folder
      if (Test-Path -LiteralPath $modules) { Remove-Item -LiteralPath $modules -Recurse -Force }
    }

    # Copy, don't hard-link: a hard link to the store (in the user profile) keeps the store's
    # permissions, which the service account can't read.
    Invoke-Checked 'pnpm install' {
      pnpm install --prod --frozen-lockfile --package-import-method=copy --filter '@cairn/server...'
    }
  } finally {
    Pop-Location
  }
  Write-Host "Prepared commit $sha in $Target"
}

function Wait-Healthy([int] $Seconds = 30) {
  for ($i = 0; $i -lt $Seconds; $i++) {
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/healthz" -TimeoutSec 2
      if ($r.status -eq 'ok') { return $true }
    } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}

# Starts the service and waits for /healthz. On failure prints the error log and returns $false.
function Start-CairnService {
  try {
    Start-Service -Name $ServiceId
  } catch {
    Write-Warning "The service did not start: $($_.Exception.Message)"
    Show-LogHint
    return $false
  }
  if (Wait-Healthy) { return $true }
  Write-Warning '/healthz did not answer within 30 s.'
  Show-LogHint
  return $false
}

function Show-LogHint {
  $errLog = Join-Path $LogDir "$ServiceId.err.log"
  if (Test-Path $errLog) {
    Write-Host "Last lines of ${errLog}:"
    Get-Content $errLog -Tail 15 | ForEach-Object { Write-Host "  $_" }
  }
  Write-Host "Logs: $LogDir (cairn-server.out.log, cairn-server.err.log, cairn-server.wrapper.log)"
}

# Mirrors the running version into $PrevDir before a deploy replaces it. Stop the service first.
function Save-Previous {
  if (-not (Test-Path (Join-Path $AppDir 'DEPLOYED_COMMIT'))) { return }
  robocopy $AppDir $PrevDir /MIR /R:1 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Saving the previous version failed (robocopy $LASTEXITCODE)." }
}

# The whole deploy, shared by update.ps1 (admin) and deploy.ps1 (the owner's account): stop the
# service, refresh the runtime and its config, keep the running version in app.prev, export HEAD,
# start again. The database is never touched: the server snapshots it before any migration.
# Returns $true once /healthz answers.
function Publish-Release {
  Stop-Service -Name $ServiceId
  Install-Runtime
  Install-Restic
  Install-Voice
  Install-Llm
  Write-ServiceXml
  Save-Previous
  # To the console, not the output: this function's only output is its result.
  Publish-App $AppDir | Out-Host
  if (Start-CairnService) {
    Write-Host "Deployed commit $(Get-Content (Join-Path $AppDir 'DEPLOYED_COMMIT'))."
    return $true
  }
  Write-Host 'The previous version is in app.prev. If no migration ran, roll back with: pwsh -File deploy\windows\deploy.ps1 -Rollback'
  return $false
}

# Lets one account (by SID) deploy without admin: modify the app, app.prev and runtime folders and
# the service config, read the logs, and start, stop and query only this service. Nothing else
# under $Root: .env and data\ stay admin- and service-only. Safe to re-run.
function Grant-Deployer([string] $Sid) {
  foreach ($dir in $AppDir, $PrevDir, $RuntimeDir) {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    Invoke-Checked "icacls ($dir)" { icacls $dir /grant "*${Sid}:(OI)(CI)M" | Out-Null }
  }
  Invoke-Checked 'icacls (service config)' {
    icacls (Join-Path $ServiceDir "$ServiceId.xml") /grant "*${Sid}:M" | Out-Null
  }
  Invoke-Checked 'icacls (logs)' { icacls $LogDir /grant "*${Sid}:(OI)(CI)RX" | Out-Null }

  # Service rights: query config (CC) and status (LC), start (RP), stop (WP), interrogate (LO),
  # read its security (RC). Added to the service's own descriptor, before any audit part.
  $sddl = ((sc.exe sdshow $ServiceId) -join '').Trim()
  if ($LASTEXITCODE -ne 0 -or -not $sddl.StartsWith('D:')) { throw "Couldn't read the service's permissions: $sddl" }
  if ($sddl -notmatch [regex]::Escape(";;;$Sid)")) {
    $ace = "(A;;CCLCRPWPLORC;;;$Sid)"
    $at = $sddl.IndexOf('S:')
    $sddl = if ($at -ge 0) { $sddl.Insert($at, $ace) } else { $sddl + $ace }
    Invoke-Checked 'sc sdset' { sc.exe sdset $ServiceId $sddl | Out-Null }
  }
}
