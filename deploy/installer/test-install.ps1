#Requires -Version 7.0
<#
.SYNOPSIS
  Installs Cairn for real and checks everything the other tests only stand in for: the service and
  its account, the permissions, backups, a phone on the home network, a repair, a broken update and
  an uninstall. Only for a PC that never had this edition, such as the one GitHub lends
  (.github/workflows/installer.yml).

.DESCRIPTION
  Run it in an elevated PowerShell 7. It refuses where the edition is, or left anything behind.
  Without -Cleanup, Cairn stays installed at the end. Exit code: 0 all fine, 1 something failed,
  2 it refused.

.EXAMPLE
  .\test-install.ps1 -Installer .\Cairn-Test-1.0.0.exe -Edition 'Cairn Test' -Cleanup
#>
param(
  [Parameter(Mandatory)] [string] $Installer,
  [Parameter(Mandatory)] [ValidateSet('Cairn', 'Cairn Test')] [string] $Edition,
  # Installs in this folder, such as D:\Cairn, which has to be new or empty. Not in Program Files.
  [string] $Folder,
  # At the end, uninstalls and deletes the data folder and the backups this test made
  [switch] $Cleanup,
  # Copies the logs here before anything is cleaned up
  [string] $LogsTo
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# ---- What an install consists of ----

$Service = @{ 'Cairn' = 'cairn-server'; 'Cairn Test' = 'cairn-test-server' }[$Edition]
$Program = if ($Folder) { $Folder } else { Join-Path $env:ProgramFiles $Edition }
$Root = Join-Path $env:ProgramData $Edition
$Person = Join-Path $Root 'data\people\1'
$ServerData = Join-Path $Root 'data\server'
$ConnectFile = Join-Path $Root 'connect.json'
$UninstallKeys = @(
  "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$Edition"
  "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$Edition"
  "HKLM:\SYSTEM\CurrentControlSet\Services\EventLog\Application\$Service"
)
$Shortcuts = @('CommonPrograms', 'Programs') | ForEach-Object {
  Join-Path ([Environment]::GetFolderPath($_)) "$Edition.lnk"
}
$FirewallKey = 'HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules'

# ---- Output: nothing that's in $Secrets is ever shown ----

$Secrets = [Collections.Generic.List[string]]::new()
$Results = [Collections.Generic.List[object]]::new()

function Add-Secret([string] $Text) {
  if ($Text) { $Secrets.Add($Text) }
}

function Hide-Secret([string] $Text) {
  foreach ($secret in $Secrets) { $Text = $Text.Replace($secret, '***') }
  $Text
}

function Write-Line([string] $Text) { Write-Host (Hide-Secret $Text) }

function Add-Result([string] $Name, [string] $Result, [string] $Detail) {
  $Results.Add([pscustomobject]@{ Name = $Name; Result = $Result; Detail = (Hide-Secret $Detail) })
  Write-Line "[$Result] $Name$(if ($Detail) { ": $Detail" })"
}

# Runs one check. What it returns is shown next to its name; what it throws is why it failed.
# With -When $false it's skipped, because something it needs didn't work.
function Test-Step([string] $Name, [scriptblock] $Body, [bool] $When = $true) {
  if (-not $When) {
    Add-Result $Name 'skip' 'something it needs failed'
    return
  }
  try {
    $detail = @(& $Body) -join ', '
    if ($detail -like 'WARNING:*') { Add-Result $Name 'warn' $detail.Substring(8).Trim() }
    else { Add-Result $Name 'pass' $detail }
  } catch {
    # The line that asked, not the one in Assert
    $line = $_.ScriptStackTrace -split '\r?\n' -notmatch '^at Assert,' | Select-Object -First 1
    Add-Result $Name 'FAIL' "$($_.Exception.Message) (line $($line -replace '^.*\D(\d+)$', '$1'))"
  }
}

function Assert([bool] $Fine, [string] $Otherwise) {
  if (-not $Fine) { throw $Otherwise }
}

function Wait-Until([int] $Seconds, [scriptblock] $Done) {
  $end = [DateTime]::UtcNow.AddSeconds($Seconds)
  while ($true) {
    if (& $Done) { return $true }
    if ([DateTime]::UtcNow -ge $end) { return $false }
    Start-Sleep -Milliseconds 500
  }
}

# ---- What PowerShell can't do by itself ----

function Import-Helper {
  if ('CairnTest.Phone' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace CairnTest {
  public sealed class Answer {
    public int Status;
    public string Body;
  }

  public static class Phone {
    // As the Android app does: this one certificate, whatever its name and dates say.
    public static Answer Send(string method, string url, string body, string token, string sha256) {
      using var handler = new SocketsHttpHandler { UseProxy = false };
      handler.SslOptions.RemoteCertificateValidationCallback = (sender, cert, chain, errors) =>
        cert != null &&
        Convert.ToHexString(SHA256.HashData(cert.GetRawCertData())).ToLowerInvariant() == sha256;
      using var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(30) };
      using var request = new HttpRequestMessage(new HttpMethod(method), url);
      if (body != null) request.Content = new StringContent(body, Encoding.UTF8, "application/json");
      if (token != null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
      using var response = client.SendAsync(request).GetAwaiter().GetResult();
      return new Answer {
        Status = (int)response.StatusCode,
        Body = response.Content.ReadAsStringAsync().GetAwaiter().GetResult(),
      };
    }
  }

  public static class Account {
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LogonUserW(string user, string domain, string password, int type,
      int provider, out SafeAccessTokenHandle token);

    public static SafeAccessTokenHandle LogOn(string user, string password) {
      // 2: as if at the keyboard
      if (!LogonUserW(user, ".", password, 2, 0, out var token))
        throw new System.ComponentModel.Win32Exception();
      return token;
    }
  }
}
'@
}

function New-RandomText([string] $Alphabet, [int] $Length) {
  -join (1..$Length | ForEach-Object {
      $Alphabet[[Security.Cryptography.RandomNumberGenerator]::GetInt32($Alphabet.Length)]
    })
}

# ---- A normal user of this PC ----

function New-NormalUser {
  $name = "cairn$(New-RandomText '0123456789' 8)"
  $password = "aA1!$(New-RandomText 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' 28)"
  Add-Secret $password
  $user = ([ADSI]'WinNT://.,computer').Create('User', $name)
  $null = $user.SetPassword($password)
  $null = $user.SetInfo()
  try {
    # Users, whatever it's called in Windows' language
    $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545').
      Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]
    $null = ([ADSI]"WinNT://./$users,group").Add("WinNT://$env:COMPUTERNAME/$name")
    @{ Name = $name; Token = [CairnTest.Account]::LogOn($name, $password) }
  } catch {
    Remove-NormalUser @{ Name = $name; Token = $null }
    throw
  }
}

function Remove-NormalUser($User) {
  if ($User.Token) { $User.Token.Dispose() }
  $null = ([ADSI]'WinNT://.,computer').Delete('User', $User.Name)
}

# What a normal user gets when trying each of these. `ok` means it worked.
function Get-Access($Token, [object[]] $Tries) {
  $found = [Collections.Generic.List[string]]::new()
  [Security.Principal.WindowsIdentity]::RunImpersonated($Token, [Action] {
      foreach ($try in $Tries) {
        try {
          switch ($try.Do) {
            'list' { $null = [IO.Directory]::GetFileSystemEntries($try.Path) }
            'read' { [IO.File]::Open($try.Path, 'Open', 'Read', 'ReadWrite, Delete').Dispose() }
            'write' { [IO.File]::Open($try.Path, 'Open', 'Write', 'ReadWrite, Delete').Dispose() }
            'create' { [IO.File]::Open("$($try.Path)\cairn-test.tmp", 'CreateNew').Dispose() }
          }
          $found.Add('ok')
        } catch {
          $why = $_.Exception
          while ($why.InnerException) { $why = $why.InnerException }
          $found.Add($why.GetType().Name)
        }
      }
    })
  , $found.ToArray()
}

function Assert-Closed($User, [object[]] $Tries) {
  # First that they're there, so that a missing file doesn't pass for a closed one
  foreach ($try in $Tries) { Assert (Test-Path -LiteralPath $try.Path) "$($try.Path) isn't there" }
  # And that this account can do what any account can
  $control = @{ Do = 'read'; Path = "$env:SystemRoot\win.ini" }
  $access = Get-Access $User.Token (@($control) + $Tries)
  Assert ($access[0] -eq 'ok') "the normal user can't even read win.ini: $($access[0])"
  $open = for ($i = 0; $i -lt $Tries.Count; $i++) {
    if ($access[$i + 1] -ne 'UnauthorizedAccessException') {
      "$($Tries[$i].Do) $($Tries[$i].Path): $($access[$i + 1])"
    }
  }
  Assert (-not $open) "a normal user isn't refused: $($open -join '; ')"
  "$($Tries.Count) refused"
}

# ---- The server ----

# Status and Json of an answer. An error's code can be shown, the rest of an answer isn't.
function ConvertTo-Answer([int] $Status, [string] $Body) {
  $json = try { $Body | ConvertFrom-Json -Depth 20 -DateKind String } catch { $null }
  $code = if ($json -is [pscustomobject] -and $json.PSObject.Properties['error']) { $json.error }
  @{ Status = $Status; Json = $json; Text = $Body; Code = $code }
}

function Invoke-Api([string] $Method, [string] $Url, $Body, [string] $Token, [hashtable] $Headers = @{}) {
  $request = @{
    Method = $Method
    Uri = $Url
    NoProxy = $true
    SkipHttpErrorCheck = $true
    TimeoutSec = 180
    Headers = $Headers.Clone()
  }
  if ($Token) { $request.Headers.Authorization = "Bearer $Token" }
  if ($null -ne $Body) {
    $request.Body = $Body | ConvertTo-Json -Depth 20 -Compress
    $request.ContentType = 'application/json'
  }
  $answer = Invoke-WebRequest @request
  $text = if ($answer.Content -is [byte[]]) { '' } else { $answer.Content }
  ConvertTo-Answer $answer.StatusCode $text
}

function Invoke-Phone($Phone, [string] $Method, [string] $Path, $Body) {
  $text = if ($null -ne $Body) { $Body | ConvertTo-Json -Depth 20 -Compress } else { [NullString]::Value }
  $token = if ($Phone.Token) { $Phone.Token } else { [NullString]::Value }
  $answer = [CairnTest.Phone]::Send($Method, "$($Phone.Url)$Path", $text, $token, $Phone.Sha256)
  ConvertTo-Answer $answer.Status $answer.Body
}

function Assert-Status($Answer, [int] $Expected, [string] $What) {
  Assert ($Answer.Status -eq $Expected) "$What answered $($Answer.Status) $($Answer.Code), not $Expected"
}

function Test-Healthy([string] $Server) {
  try { (Invoke-Api GET "$Server/healthz").Json.status -eq 'ok' } catch { $false }
}

function Get-ListeningPort {
  [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
}

# Connects with connect.json's key, as the desktop app does. Returns the token.
function Connect-Desktop([string] $Server, [string] $Code) {
  $body = @{ code = $Code; name = 'PC'; kind = 'desktop' }
  $answer = Invoke-Api POST "$Server/api/pair" $body
  Assert-Status $answer 200 'connecting'
  Add-Secret $answer.Json.token
  $again = Invoke-Api POST "$Server/api/pair" $body
  Assert-Status $again 401 'the same key a second time'
  $answer.Json.token
}

# The answers to the first questions, with a check-in that's due within a minute or so.
function Initialize-Server([string] $Server, [string] $Token) {
  $info = Invoke-Api GET "$Server/api/server" $null $Token
  Assert-Status $info 200 'the server info'
  Assert (-not $info.Json.set_up) 'a new server says it is set up already'
  $soon = [DateTime]::UtcNow.AddMinutes(1).AddSeconds(5).ToString('HH:mm')
  $answer = Invoke-Api POST "$Server/api/setup" @{
    timezone = 'Etc/UTC'
    day_boundary_hour = 3
    checkin_times = @{ morning = $soon; afternoon = '15:00'; evening = '20:00'; late_night = '02:00' }
    checkins_on = @{ morning = $true; afternoon = $false; evening = $false; late_night = $false }
    basics = @(@{ id = 'basic-water'; label = 'Drink water' })
  } $Token
  Assert-Status $answer 200 'the first questions'
  Assert $answer.Json.set_up 'the server is not set up afterwards'
}

function Add-Entry([string] $Server, [string] $Token) {
  $task = Invoke-Api PUT "$Server/api/tasks/test-task-1" @{
    title = 'Water the plants'
    description = $null
    status = 'open'
    parent_id = $null
    scheduled_date = $null
    due_date = $null
    starred = $false
  } $Token
  Assert-Status $task 200 'a new task'
  $schedule = Invoke-Api GET "$Server/api/schedule" $null $Token
  Assert-Status $schedule 200 'the schedule'
  $slot = @($schedule.Json.slots)[0]
  Assert ($slot.slot -eq 'morning') 'the check-in is not in the schedule'
  $answer = Invoke-Api POST "$Server/api/checkins/answer" @{
    slot = $slot.slot
    logical_date = $slot.logical_date
    answer_id = 'test-answer-1'
    responded_at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    mood = 4
  } $Token
  Assert-Status $answer 200 'the check-in'
  Assert $answer.Json.accepted "the check-in's answer wasn't taken"
  @{ slot = $slot.slot; logical_date = $slot.logical_date }
}

function Assert-Entry([string] $Server, [string] $Token, $Checkin) {
  $today = Invoke-Api GET "$Server/api/today" $null $Token
  Assert-Status $today 200 'today'
  Assert $today.Text.Contains('Water the plants') 'the task is gone'
  $claim = Invoke-Api POST "$Server/api/checkins/claim" $Checkin $Token
  Assert-Status $claim 200 'the check-in'
  Assert ($claim.Json.checkin.status -eq 'answered' -and $claim.Json.checkin.mood -eq 4) "the check-in's answer is gone"
}

# ---- Backups ----

# As the app does it (apps/desktop/src-tauri/src/backups.rs): the person makes the folder and lets
# the service's account write in it.
function New-BackupFolder([string] $Path) {
  $null = New-Item -ItemType Directory -Path $Path
  $null = & "$env:SystemRoot\System32\icacls.exe" $Path /grant '*S-1-5-19:(OI)(CI)M'
  Assert ($LASTEXITCODE -eq 0) "icacls ended with $LASTEXITCODE"
}

function New-RecoveryKey {
  (1..6 | ForEach-Object { New-RandomText '23456789ABCDEFGHJKMNPQRSTVWXYZ' 4 }) -join '-'
}

# Sets the folder, and waits until there's a backup in it that could be opened again.
function Set-Backup([string] $Server, [string] $Token, [string] $Folder, [string] $Key) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $body = @{ folder = $Folder }
  if ($Key) { $body.key = $Key }
  $answer = Invoke-Api PUT "$Server/api/backups" $body $Token
  Assert-Status $answer 200 'setting the folder'
  $made = $watch.Elapsed.TotalSeconds
  $last = @{}
  $done = Wait-Until 600 {
    $last.Backups = (Invoke-Api GET "$Server/api/server/status" $null $Token).Json.backups
    $alerts = (Invoke-Api GET "$Server/api/alerts" $null $Token).Json.alerts
    $failed = @($alerts | Where-Object id -EQ 'backup_failed')
    if ($failed) { throw $failed[0].message }
    -not $last.Backups.running -and $last.Backups.last_at -and $last.Backups.checked_at
  }
  Assert $done "no backup and check after 10 minutes (backup: $([bool]$last.Backups.last_at), check: $([bool]$last.Backups.checked_at))"
  Assert ($last.Backups.state -eq 'on' -and $last.Backups.folder -eq $Folder) 'they go somewhere else'
  Assert (Test-Path -LiteralPath (Join-Path $Folder 'config')) 'the folder has no repository'
  Assert (@(Get-ChildItem -LiteralPath (Join-Path $Folder 'snapshots')).Count -gt 0) 'the folder has no backup'
  '{0:n0} s to set up, {1:n0} s with the backup and the check' -f $made, $watch.Elapsed.TotalSeconds
}

# ---- A phone ----

function Read-PhoneLink([string] $Url) {
  if ($Url -notmatch '^http://(\d+\.\d+\.\d+\.\d+):(\d+)/#([2-9A-HJKMNP-TV-Z]{8})\.([A-Za-z0-9_-]{43})$') {
    throw "the link isn't one"
  }
  $address, $port, $code, $hash = $Matches[1..4]
  Add-Secret $code
  $bytes = [Convert]::FromBase64String($hash.Replace('-', '+').Replace('_', '/') + '=')
  @{
    Page = "http://${address}:$port/"
    Url = "https://${address}:$port"
    Port = [int]$port
    Code = $code
    Sha256 = [Convert]::ToHexString($bytes).ToLowerInvariant()
    Token = $null
  }
}

# The open page and the app on it. $Apk is the file that should come, or nothing without one.
function Assert-PhonePage($Phone, [string] $Apk) {
  # A PC gets the link to paste, a phone the app. PowerShell says that it's on Windows.
  $onPc = Invoke-Api GET $Phone.Page
  Assert-Status $onPc 200 'the page on a PC'
  Assert $onPc.Text.Contains('id="copy"') 'the page on a PC has no Copy link'
  $page = Invoke-Api GET $Phone.Page -Headers @{ 'User-Agent' = 'Mozilla/5.0 (Linux; Android 16) Mobile' }
  Assert-Status $page 200 'the page'
  Assert $page.Text.Contains('id="connect"') 'the page has no Connect'
  Assert (-not $page.Text.Contains($Phone.Code)) 'the code is in the page'
  Assert-Status (Invoke-Api GET "$($Phone.Page)api/server") 404 'the API over plain HTTP'
  Assert ($page.Text.Contains('Download') -eq [bool]$Apk) "Download is $(if ($Apk) { 'missing' } else { 'there without an app' })"
  if (-not $Apk) { return 'without the Android app' }
  $file = Join-Path ([IO.Path]::GetTempPath()) "cairn-$([Guid]::NewGuid()).apk"
  try {
    Invoke-WebRequest "$($Phone.Page)cairn.apk" -OutFile $file -NoProxy
    Assert ((Get-FileHash $file).Hash -eq (Get-FileHash -LiteralPath $Apk).Hash) 'the app arrived changed'
    'the app is {0:n1} MB' -f ((Get-Item $file).Length / 1MB)
  } finally {
    Remove-Item $file -ErrorAction Ignore
  }
}

# Connects over HTTPS, with exactly the certificate from the link.
function Connect-Phone($Phone) {
  $wrong = $Phone.Clone()
  $wrong.Sha256 = '0' * 64
  $refused = try { $null = Invoke-Phone $wrong GET '/healthz'; $false } catch { $true }
  Assert $refused 'another certificate is accepted, so this test proves nothing'
  $answer = Invoke-Phone $Phone POST '/api/pair' @{ code = $Phone.Code; name = 'Phone'; kind = 'phone' }
  Assert-Status $answer 200 'connecting the phone'
  Add-Secret $answer.Json.token
  $Phone.Token = $answer.Json.token
  Assert-Phone $Phone
  $closed = Invoke-Api GET $Phone.Page
  Assert $closed.Text.Contains('This page has closed.') 'the page is still open'
  Assert-Status (Invoke-Api GET "$($Phone.Page)cairn.apk") 404 'the app on the closed page'
}

function Assert-Phone($Phone) {
  $home1 = Invoke-Phone $Phone GET '/api/home-network'
  Assert-Status $home1 200 'the phone'
  Assert ($home1.Json.certificate_sha256 -eq $Phone.Sha256) 'the server names another certificate'
  Assert (@($home1.Json.urls) -contains $Phone.Url) "the server doesn't name the link's address"
}

# ---- The install ----

function Get-Slot {
  $path = (Get-CimInstance Win32_Service -Filter "Name='$Service'")?.PathName
  foreach ($slot in 'a', 'b') {
    if ($path -eq "`"$Program\server-$slot\cairn-server.exe`"") { return $slot }
  }
  throw "the service's path isn't one of ours: $path"
}

function Invoke-Program([string] $File, [string[]] $Arguments, [int] $Seconds = 900) {
  $process = Start-Process $File $Arguments -PassThru
  # Without this the exit code is lost
  $null = $process.Handle
  Assert $process.WaitForExit($Seconds * 1000) "$(Split-Path $File -Leaf) wasn't done after $Seconds s"
  $process.ExitCode
}

function Install-Cairn {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  # Only the first install needs /D=. It goes last, and without quotes.
  $code = Invoke-Program $InstallerFile ($Folder ? @('/S', "/D=$Folder") : '/S')
  Assert ($code -eq 0) "the installer ended with $code"
  '{0:n0} s' -f $watch.Elapsed.TotalSeconds
}

function Uninstall-Cairn {
  # It copies itself to a temporary folder and goes on there, so its end isn't the end
  $null = Invoke-Program (Join-Path $Program 'uninstall.exe') '/S'
  $null = Wait-Until 120 { -not (Get-Leftover -Installed) }
  $left = Get-Leftover -Installed
  Assert (-not $left) "still there: $($left -join ', ')"
}

# What there is of this edition on this PC. With -Installed, only what an uninstall removes.
function Get-Leftover([switch] $Installed) {
  if (Get-Service $Service -ErrorAction Ignore) { "the service $Service" }
  $files = @($Program) + $Shortcuts + $UninstallKeys
  if (-not $Installed) { $files += $Root }
  foreach ($file in $files) { if (Test-Path -LiteralPath $file) { $file } }
  if ((Get-FirewallState).ContainsKey($Service)) { "the firewall rule $Service" }
}

function Read-ConnectFile {
  $found = Get-Content -LiteralPath $ConnectFile -Raw | ConvertFrom-Json
  Add-Secret $found.code
  Assert ($found.server_url -match '^http://127\.0\.0\.1:\d+$') 'connect.json has another address'
  @{ Server = $found.server_url; Port = ([uri]$found.server_url).Port; Code = $found.code }
}

function Assert-Service {
  $slot = Get-Slot
  $found = Get-CimInstance Win32_Service -Filter "Name='$Service'"
  Assert ($found.StartName -eq 'NT AUTHORITY\LocalService') "it runs as $($found.StartName)"
  Assert ($found.StartMode -eq 'Auto') "it starts $($found.StartMode)"
  Assert ($found.State -eq 'Running') "it's $($found.State)"
  $node = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object ExecutablePath -EQ "$Program\server-$slot\node.exe"
  Assert ($null -ne $node) "the slot's node.exe isn't running"
  $sid = (Invoke-CimMethod -InputObject @($node)[0] -MethodName GetOwnerSid).Sid
  Assert ($sid -eq 'S-1-5-19') "node.exe runs as $sid"
  "server-$slot"
}

# Nobody but the administrators, SYSTEM and one person, who may read and delete it.
function Assert-ConnectFile {
  $rules = (Get-Acl -LiteralPath $ConnectFile).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  $people = @($rules | Where-Object { $_.IdentityReference.Value -notin 'S-1-5-32-544', 'S-1-5-18' })
  Assert ($people.Count -eq 1) "$($people.Count) others may open it"
  $rights = [Security.AccessControl.FileSystemRights]'Read, Delete, Synchronize'
  Assert ($people[0].FileSystemRights -eq $rights) "the person's rights are $($people[0].FileSystemRights)"
  # The same choice as in apps/server/src/install/windows.ts
  $session = (Get-Process -Id $PID).SessionId
  $shell = Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" |
    Select-Object -First 1
  $person = if ($shell) { (Invoke-CimMethod -InputObject $shell -MethodName GetOwnerSid).Sid }
  if (-not $person) { $person = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
  Assert ($people[0].IdentityReference.Value -eq $person) 'it was given to someone else'
}

# ---- The firewall ----

# Every rule as Windows keeps it, by its id
function Get-FirewallState {
  $rules = @{}
  $key = Get-Item -LiteralPath $FirewallKey
  foreach ($name in $key.GetValueNames()) { $rules[$name] = [string]$key.GetValue($name) }
  $rules
}

function Compare-Firewall([hashtable] $Before) {
  $now = Get-FirewallState
  $changed = @($Before.Keys) + @($now.Keys) | Sort-Object -Unique |
    Where-Object { $_ -ne $Service -and $Before[$_] -cne $now[$_] } |
    ForEach-Object { "$_ ($($now[$_] ?? 'gone'))" }
  Assert (-not $changed) "other rules changed: $($changed -join ', ')"
}

function Assert-FirewallRule([int] $Port) {
  $rule = @(Get-NetFirewallRule -Name $Service)
  Assert ($rule.Count -eq 1) "there are $($rule.Count) rules"
  $ports = $rule[0] | Get-NetFirewallPortFilter
  $found = [ordered]@{
    Enabled = "$($rule[0].Enabled)"
    Direction = "$($rule[0].Direction)"
    Action = "$($rule[0].Action)"
    Profile = "$($rule[0].Profile)"
    Protocol = "$($ports.Protocol)"
    LocalPort = "$($ports.LocalPort)"
    RemotePort = "$($ports.RemotePort)"
    Program = "$(($rule[0] | Get-NetFirewallApplicationFilter).Program)"
    RemoteAddress = "$(($rule[0] | Get-NetFirewallAddressFilter).RemoteAddress)"
  }
  $wanted = @{
    Enabled = 'True'
    Direction = 'Inbound'
    Action = 'Allow'
    Profile = 'Private'
    Protocol = 'TCP'
    LocalPort = "$Port"
    RemotePort = 'Any'
    Program = "$Program\server-$(Get-Slot)\node.exe"
    RemoteAddress = 'LocalSubnet'
  }
  $wrong = foreach ($name in $found.Keys) {
    if ($found[$name] -ne $wanted[$name]) { "$name is $($found[$name]), not $($wanted[$name])" }
  }
  Assert (-not $wrong) ($wrong -join '; ')
  "port $Port"
}

# ---- Logs ----

function Show-Log {
  foreach ($log in Get-ChildItem -Path (Join-Path $Root 'logs') -Filter '*.log' -File -ErrorAction Ignore) {
    Write-Line "`n--- the last lines of $($log.Name)"
    Get-Content -LiteralPath $log.FullName -Tail 40 | ForEach-Object { Write-Line $_ }
  }
}

function Save-Log {
  if (-not $LogsTo) { return }
  $null = New-Item -ItemType Directory -Path $LogsTo -Force
  # Line by line through the same filter, although no key should be in them
  foreach ($log in Get-ChildItem -Path (Join-Path $Root 'logs') -Filter '*.log' -File -ErrorAction Ignore) {
    Get-Content -LiteralPath $log.FullName | ForEach-Object { Hide-Secret $_ } |
      Set-Content -LiteralPath (Join-Path $LogsTo $log.Name)
  }
  $Results | Format-List | Out-String -Width 300 | Set-Content -LiteralPath (Join-Path $LogsTo 'results.txt')
}

# ---- Refuse before anything else ----

$there = @(Get-Leftover)
if ($there) {
  Write-Host "$Edition is or was on this PC: $($there -join ', ')."
  Write-Host 'This test is only for a PC that never had it. Nothing was changed.'
  exit 2
}
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in an elevated PowerShell. Nothing was changed.'
  exit 2
}
if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) {
  Write-Host "There's no installer at $Installer. Nothing was changed."
  exit 2
}
$InstallerFile = (Resolve-Path -LiteralPath $Installer).ProviderPath

Import-Helper
# In the person's own folder, where the service has no rights, and on the drive itself
$mark = New-RandomText '0123456789' 8
$folders = @(
  Join-Path ([Environment]::GetFolderPath('MyDocuments')) "$Edition backup $mark"
  Join-Path "$env:SystemDrive\" "$Edition backup $mark"
)
$firewall = Get-FirewallState
$server = $token = $checkin = $phone = $user = $firstCode = $null
$port = 0
$installed = $false
$backedUp = $false

try {
  # ---- Install ----
  Test-Step 'installs silently' {
    Install-Cairn
    $script:installed = $true
    $script:installedAt = [DateTime]::UtcNow
  }
  Test-Step 'the service runs as LocalService and starts with Windows' { Assert-Service } $installed
  Test-Step 'connect.json is for the person only' { Assert-ConnectFile } $installed
  Test-Step 'the server answers' {
    $found = Read-ConnectFile
    Assert (Test-Healthy $found.Server) 'no answer'
    $script:server = $found.Server
    $script:port = $found.Port
    $script:firstCode = $found.Code
    "port $port"
  } $installed
  $running = $null -ne $server
  Test-Step 'the firewall rule is as intended' { Assert-FirewallRule ($port + 2) } $running
  Test-Step 'no other firewall rule changed' { Compare-Firewall $firewall } $installed
  Test-Step 'makes a normal user for this test' { $script:user = New-NormalUser } $installed
  Test-Step 'a normal user can''t see the data' {
    Assert-Closed $user @(
      @{ Do = 'list'; Path = $Root }
      @{ Do = 'list'; Path = $Person }
      @{ Do = 'read'; Path = "$Person\cairn.db" }
      @{ Do = 'read'; Path = "$Root\config.json" }
      @{ Do = 'read'; Path = $ConnectFile }
      @{ Do = 'create'; Path = "$Root\data" }
    )
  } ($null -ne $user)
  Test-Step 'a normal user can''t change the program' {
    $slot = "$Program\server-$(Get-Slot)"
    Assert-Closed $user @(
      @{ Do = 'create'; Path = $Program }
      @{ Do = 'create'; Path = $slot }
      @{ Do = 'create'; Path = "$slot\app\dist" }
      @{ Do = 'write'; Path = "$slot\node.exe" }
      @{ Do = 'write'; Path = "$slot\cairn-server.exe" }
      @{ Do = 'write'; Path = "$slot\cairn-server.xml" }
      @{ Do = 'write'; Path = "$slot\app\dist\main.mjs" }
    )
  } ($null -ne $user)

  # ---- Use it ----
  Test-Step 'the app''s key connects once' {
    $script:token = Connect-Desktop $server $firstCode
    Remove-Item -LiteralPath $ConnectFile
  } $running
  Test-Step 'answers the first questions' { Initialize-Server $server $token } ($null -ne $token)
  Test-Step 'keeps a task and a check-in' {
    $script:checkin = Add-Entry $server $token
    Assert-Entry $server $token $checkin
  } ($null -ne $token)

  # ---- Backups: restic as LocalService ----
  Test-Step 'makes a backup in the person''s folder and opens it again' {
    New-BackupFolder $folders[0]
    $key = New-RecoveryKey
    Add-Secret $key
    Set-Backup $server $token $folders[0] $key
    $same = Invoke-Api GET "$server/api/backups/key" $null $token
    Assert ($same.Status -eq 200 -and $same.Json.key -ceq $key) "the server doesn't give the key back"
    $script:backedUp = $true
  } ($null -ne $token)
  Test-Step 'a normal user can''t read the recovery key' {
    Assert-Closed $user @(
      @{ Do = 'read'; Path = "$ServerData\backup.key" }
      @{ Do = 'read'; Path = "$ServerData\backups.json" }
    )
  } ($backedUp -and $null -ne $user)
  Test-Step 'moves backups to another folder' {
    New-BackupFolder $folders[1]
    Set-Backup $server $token $folders[1]
    Assert (Test-Path -LiteralPath (Join-Path $folders[0] 'config')) 'the old folder was changed'
  } $backedUp

  # ---- A phone ----
  Test-Step 'gives a phone a link, and only then listens' {
    Assert (($port + 2) -notin (Get-ListeningPort)) "port $($port + 2) was open before"
    $answer = Invoke-Api POST "$server/api/phone-link" $null $token
    if ($answer.Status -eq 409 -and $answer.Code -eq 'no_network') {
      return 'WARNING: this PC has no home network, so nothing about phones was tried'
    }
    Assert-Status $answer 200 'the link'
    $script:phone = Read-PhoneLink $answer.Json.url
    Assert ($phone.Port -eq $port + 2) "it's port $($phone.Port)"
    Assert ($phone.Port -in (Get-ListeningPort)) "port $($phone.Port) isn't open"
  } ($null -ne $token)
  Test-Step 'shows the page, with the app' {
    $apk = "$Program\server-$(Get-Slot)\phone\cairn.apk"
    if (Test-Path -LiteralPath $apk) { return Assert-PhonePage $phone $apk }
    $null = Assert-PhonePage $phone
    'WARNING: this installer has no Android app'
  } ($null -ne $phone)
  Test-Step 'connects a phone with the link''s certificate' { Connect-Phone $phone } ($null -ne $phone)
  $phoneWorks = $null -ne $phone -and $null -ne $phone.Token

  # ---- The disk ----
  Test-Step 'knows whether the disk is encrypted' {
    $last = @{}
    # It's read a minute after the server starts
    $seconds = [Math]::Max(1, 150 - ([DateTime]::UtcNow - $installedAt).TotalSeconds)
    $known = Wait-Until $seconds {
      $last.Value = (Invoke-Api GET "$server/api/server/status" $null $token).Json.disk_encrypted
      $null -ne $last.Value
    }
    if ($known) { "$($last.Value)" } else { "WARNING: Windows doesn't tell the service" }
  } ($null -ne $token)

  # ---- Restart ----
  Test-Step 'is the same after a restart' {
    Restart-Service $Service -Force
    Assert (Wait-Until 60 { Test-Healthy $server }) "it didn't answer within a minute"
    Assert-Entry $server $token $checkin
    Assert ((Invoke-Api GET "$server/api/server/status" $null $token).Json.backups.state -eq 'on') 'backups are off'
  } ($null -ne $checkin)
  Test-Step 'listens for the phone again after a restart' {
    Assert (Wait-Until 20 { ($port + 2) -in (Get-ListeningPort) }) "port $($port + 2) isn't open"
    Assert-Phone $phone
  } $phoneWorks

  # ---- Repair ----
  $repaired = $false
  Test-Step 'installs over itself (repair)' {
    $before = Get-Slot
    $took = Install-Cairn
    $now = Get-Slot
    Assert ($now -ne $before) "it's still server-$before"
    Assert (-not (Test-Path -LiteralPath "$Program\server-$before")) "server-$before is still there"
    $null = Assert-Service
    $found = Read-ConnectFile
    Assert ($found.Port -eq $port) "the port is now $($found.Port)"
    Assert ($found.Code -cne $firstCode) 'connect.json has the old key'
    $null = Connect-Desktop $server $found.Code
    Remove-Item -LiteralPath $ConnectFile
    $script:repaired = $true
    "$took, now server-$now"
  } $running
  Test-Step 'has everything after the repair' { Assert-Entry $server $token $checkin } ($repaired -and $null -ne $checkin)
  Test-Step 'the firewall rule follows the repair' { Assert-FirewallRule ($port + 2) } $repaired
  Test-Step 'the phone still works after the repair' {
    Assert (Wait-Until 20 { ($port + 2) -in (Get-ListeningPort) }) "port $($port + 2) isn't open"
    Assert-Phone $phone
  } ($repaired -and $phoneWorks)

  # ---- A broken update ----
  Test-Step 'goes back when an update doesn''t start' {
    # What the installer does, with a server that ends at once
    $good = Get-Slot
    $bad = if ($good -eq 'a') { 'b' } else { 'a' }
    $dir = "$Program\server-$bad"
    Copy-Item -LiteralPath "$Program\server-$good" -Destination $dir -Recurse
    try {
      Set-Content -LiteralPath "$dir\app\dist\main.mjs" -Value 'process.exit(1);'
      $options = $env:NODE_OPTIONS
      $env:NODE_OPTIONS = $null
      try {
        $said = & "$dir\node.exe" "$dir\app\dist\setup.mjs" install --program $Program --slot $bad
        $code = $LASTEXITCODE
      } finally {
        $env:NODE_OPTIONS = $options
      }
      Assert ($code -eq 1) "setup ended with $code"
      $message = @($said)[-1]
      Assert ($message -like '*the old one is back*') "setup said: $message"
      Assert ((Get-Slot) -eq $good) 'the service runs from the broken folder'
      $null = Assert-Service
      Assert (Test-Healthy $server) "the old version doesn't answer"
      Assert-Entry $server $token $checkin
    } finally {
      # As the installer does afterwards. Never the folder the service runs from.
      if ((Get-Slot) -ne $bad) { Remove-Item -LiteralPath $dir -Recurse -Force }
    }
    $message
  } ($repaired -and $null -ne $checkin)
  Test-Step 'the firewall rule is right after going back' { Assert-FirewallRule ($port + 2) } $repaired

  # ---- Uninstall, and once more ----
  $removed = $false
  Test-Step 'uninstalls, and leaves the data' {
    Uninstall-Cairn
    foreach ($file in "$Person\cairn.db", "$Root\config.json") {
      Assert (Test-Path -LiteralPath $file) "$file is gone"
    }
    Assert (-not (Test-Path -LiteralPath $ConnectFile)) 'connect.json is still there'
    Assert (-not (Test-Healthy $server)) 'something still answers'
    $script:removed = $true
  } $running
  Test-Step 'the uninstall left all other firewall rules' { Compare-Firewall $firewall } $removed
  $back = $false
  Test-Step 'finds the data when it''s installed again' {
    $took = Install-Cairn
    $found = Read-ConnectFile
    Assert ($found.Port -eq $port) "the port is now $($found.Port)"
    Assert-Entry $server $token $checkin
    Assert ((Invoke-Api GET "$server/api/server/status" $null $token).Json.backups.state -eq 'on') 'backups are off'
    $script:back = $true
    $took
  } ($removed -and $null -ne $checkin)
  Test-Step 'the phone works after that too' {
    Assert (Wait-Until 20 { ($port + 2) -in (Get-ListeningPort) }) "port $($port + 2) isn't open"
    Assert-Phone $phone
    Assert-FirewallRule ($port + 2)
  } ($back -and $phoneWorks)
} catch {
  # Only a mistake in this script itself gets here
  Add-Result 'the test itself' 'FAIL' "$($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
} finally {
  if ($user) { Test-Step 'removes the normal user' { Remove-NormalUser $user } }
  if ($Results.Result -contains 'FAIL') { Show-Log }
  Save-Log
  if ($Cleanup) {
    # All of it is from this test: it refused to start where anything was there before.
    Test-Step 'cleans up' {
      if (Test-Path -LiteralPath "$Program\uninstall.exe") { Uninstall-Cairn }
      if (Get-Service $Service -ErrorAction Ignore) { throw 'the service is still there, so its data stays' }
      foreach ($folder in @($Root) + $folders) {
        if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
      }
      $left = Get-Leftover
      Assert (-not $left) "still there: $($left -join ', ')"
    }
  } else {
    Write-Host "`n$Edition is still installed, its data is in $Root, and the backups of this test are in:"
    $folders | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Write-Host "  $_" }
  }
}

$count = $Results | Group-Object Result -AsHashTable -AsString
Write-Host "`n$Edition`: $(@($count['pass']).Where({ $_ }).Count) passed"
foreach ($kind in 'warn', 'skip', 'FAIL') {
  foreach ($result in @($count[$kind]).Where({ $_ })) {
    Write-Host "  [$kind] $($result.Name): $($result.Detail)"
  }
}
exit $(if ($count.ContainsKey('FAIL')) { 1 } else { 0 })
