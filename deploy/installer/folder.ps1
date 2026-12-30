<#
  The folder for Cairn's programs, when it isn't the one in Program Files. The installer runs this
  with Windows' own PowerShell 5.1 (installer.nsi). On failure the exit code is 1, and the last line
  is the message for the person.

  Without a switch it only says whether Cairn could go there. -Make makes the folder. -Keep looks at
  the one of the Cairn that's installed. Both leave it as closed as a folder in Program Files:
  only administrators and Windows change what's in it. The service runs from there, and so does the
  next installer, with an administrator's rights.
#>
param(
  [Parameter(Mandatory)] [string] $Folder,
  [switch] $Make,
  [switch] $Keep,
  # For trying it without an administrator's rights: the folder belongs to whoever runs this
  [switch] $Mine
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# PowerShell 7 leaves its own module path here, and 5.1 can't load those modules.
$env:PSModulePath = "$PSHOME\Modules"

function Stop-With([string] $Message) {
  Write-Output $Message
  exit 1
}

# Files in the server's folder have paths of up to 80 characters, and Windows stops at 259.
$LongestFolder = 150
# Two servers and the app, as during an update
$NeededBytes = 500MB

function Get-Rights {
  $owner = 'BA'
  $more = ''
  if ($Mine) {
    $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $more = "(A;OICI;FA;;;$owner)"
  }
  # Full control for SYSTEM and administrators. Everyone else, apps in a sandbox too, reads and runs.
  "O:${owner}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)" +
  "(A;OICI;0x1200a9;;;AC)(A;OICI;0x1200a9;;;S-1-15-2-2)$more"
}

function New-Rights {
  $rights = New-Object Security.AccessControl.DirectorySecurity
  $rights.SetSecurityDescriptorSddlForm((Get-Rights))
  $rights
}

# The same rights always give the same text here, whatever order they were written in.
function Get-Text($Rights) { $Rights.GetSecurityDescriptorSddlForm('Owner,Access') -replace 'D:PAI', 'D:P' }

function Test-Closed { (Get-Text (Get-Acl -LiteralPath $Folder)) -eq (Get-Text (New-Rights)) }

function Test-Empty { -not (Get-ChildItem -LiteralPath $Folder -Force | Select-Object -First 1) }

function Test-In([string] $Parent) {
  $Parent -and "$Folder\".StartsWith("$($Parent.TrimEnd('\'))\", [StringComparison]::OrdinalIgnoreCase)
}

# A drive that's always there when Windows starts, and that knows who may change what
function Assert-Drive {
  $drive = New-Object IO.DriveInfo $Folder.Substring(0, 1)
  $fits = $drive.DriveType -eq 'Fixed' -and $drive.IsReady -and $drive.DriveFormat -in 'NTFS', 'ReFS'
  if ($fits) {
    $disk = Get-Partition -DriveLetter $Folder[0] -ErrorAction Ignore | Get-Disk -ErrorAction Ignore
    $fits = -not $disk -or $disk.BusType -notin 'USB', 'SD', '1394'
  }
  if (-not $fits) { Stop-With "Cairn can't be installed on $($drive.Name.TrimEnd('\')). Choose another drive." }
  $drive
}

# A link could lead somewhere else tomorrow
function Assert-NoLinks {
  for ($path = $Folder; $path; $path = [IO.Path]::GetDirectoryName($path)) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction Ignore
    if ($item -and $path.Length -gt 3 -and $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      Stop-With "$path is a link to another folder. Choose the folder itself."
    }
  }
}

try {
  if ($Folder -notmatch '^[A-Za-z]:\\[^\\]') { Stop-With 'Choose a folder on a drive of this PC.' }
  # Only what sc.exe, the service and restic are sure to take: no accents, and no % for variables
  if ($Folder -match '[^\x20-\x7e]|[%"]') {
    Stop-With 'Cairn can''t use this folder''s name. Choose one with only plain letters and numbers.'
  }
  if ($Folder.Length -gt $LongestFolder) { Stop-With 'This folder''s path is too long. Choose a shorter one.' }
  Assert-NoLinks

  if ($Keep) {
    if (Test-Closed) { exit 0 }
    $sid = [Security.Principal.SecurityIdentifier]
    $rights = Get-Acl -LiteralPath $Folder
    if ($rights.GetOwner($sid).Value -notin 'S-1-5-32-544', 'S-1-5-18', (New-Rights).GetOwner($sid).Value) {
      Stop-With "The folder $Folder belongs to another account on this PC. Nothing was changed."
    }
    $rights.SetSecurityDescriptorSddlForm((Get-Rights), 'Owner,Access')
    [IO.Directory]::SetAccessControl($Folder, $rights)
    if (-not (Test-Closed)) { throw 'it stayed open' }
    exit 0
  }

  foreach ($parent in $env:SystemRoot, $env:ProgramData, (Split-Path $env:PUBLIC)) {
    if (Test-In $parent) { Stop-With "Cairn can't be installed in $parent. Choose another folder." }
  }
  $drive = Assert-Drive
  # One that's closed already is from an install that was cut off. Nobody could put anything in it.
  $there = Test-Path -LiteralPath $Folder
  if ($there -and -not (Test-Closed)) {
    $isFolder = Test-Path -LiteralPath $Folder -PathType Container
    if (-not $isFolder -or -not (Test-Empty)) {
      Stop-With "There are other files in $Folder. Choose another folder."
    }
    if ($Make) { [IO.Directory]::Delete($Folder) }
  }
  if ($drive.AvailableFreeSpace -lt $NeededBytes) {
    Stop-With "$($drive.Name.TrimEnd('\')) is too full. Cairn needs 500 MB."
  }
  if ($Make) {
    # Closed from the start: afterwards, somebody could have put something in it.
    $null = [IO.Directory]::CreateDirectory($Folder, (New-Rights))
    if (-not (Test-Closed)) { Stop-With "There are other files in $Folder. Choose another folder." }
  }
} catch {
  Stop-With 'Cairn can''t use this folder. Choose another one.'
}
exit 0
