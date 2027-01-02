# The installer

One file for a Windows 11 PC. It puts the server on it as a Windows service, and the desktop app, with one admin prompt. Running a newer one updates both, and so does **Update** in Cairn, which downloads it from this repo's releases. The same one again repairs them. The owner's own server doesn't use this: see `deploy/windows`.

**My server is on another machine** on its first page puts only the app on the PC: for a server in Docker (`deploy/docker`), or one on another PC. Without the pages it's `/S /APP`. An update keeps it that way, and the box isn't there on a PC that has a server. Steps 3 to 5 below are left out then.

## What it does

1. Refuses on anything older than Windows 11, and over a newer Cairn.
2. Takes `C:\Program Files\Cairn`, or the folder chosen with **Change** on the first page. An installed Cairn stays where it is.
3. Unpacks a complete server into `server-a` or `server-b`, whichever isn't in use.
4. Runs that server's `setup.mjs` (source: `apps/server/src/install`). It refuses if this PC has a Cairn server that was set up another way. Otherwise it stops the service, copies the databases, points the service and its firewall rule at the new folder, and waits until it answers. If it doesn't, the old folder and the copy come back.
5. Leaves a one-time key in `connect.json`. The app connects with it and deletes it.
6. Closes the app if it's open, and replaces it.

If setup fails, the installer shows its message and leaves the app as it was.

Its window is Cairn's own and not one of NSIS's: `window.nsh` draws it, with the colors and the mark that `look.ts` takes from `docs/design-system`.

Started by **Update** (with `/UPDATE`), it shows only its progress, and opens the app again at the end, also after a failure.

## Where things are on the PC

| Folder | What's in it |
|---|---|
| `C:\Program Files\Cairn` | The app, `uninstall.exe`, and one server folder: about 200 MB, twice that during an update. Or another folder, see below |
| `C:\ProgramData\Cairn` | `config.json` (the port, and the last version that worked). Only administrators can open what's in this folder, except the logs |
| `...\data\people\1` | `cairn.db`, recordings, copies from before database changes |
| `...\data\server` | What belongs to the server and not to one person: its certificate, and where backups go with their key |
| `...\data\before-update` | The databases from before the last three updates. `changed` in one of them is what a failed update had made of them |
| `...\logs` | `setup.log`, and the service's `cairn-server.out.log`, `.err.log` and `.wrapper.log`. The person who installed can read them |

The service is `cairn-server`, on port 4180 or the next free one of 4200, 4210 and so on (not 4190: no browser connects to it). It runs as LocalService. The port never changes after the first install that worked.

A server folder also has `restic.exe` for the backups, the program for voice in `voice`, the Android app in `phone`, and `google.json` with the Google client, if the installer was built with one. One that's entered in Settings > Calendar is in `...\data\server`. So is the last one an installer brought, once an update comes without (`google-kept.json`), and it's used until an installer brings one again.

**Phones** connect on the server's port + 2 (4182). Nothing listens there until a phone is first connected, unless the database came from another server with its phones. The firewall rule has the service's name as its id. It lets only that server's `node.exe` be reached, on that port, on networks Windows has as private, from the same network. If Windows refuses the rule, for example on a company's PC, everything but phones works, and `setup.log` says `no firewall rule`.

Removing Cairn in Windows' settings keeps `C:\ProgramData\Cairn`.

## Another folder

**Change** adds a `Cairn` folder to the one that's chosen: `D:\` gives `D:\Cairn`. Without the pages it's `/S /D=D:\Cairn`, with `/D=` last and without quotes. The data stays in `C:\ProgramData\Cairn`.

The service runs from this folder, and the next installer runs programs in it as an administrator. So nobody else may write to it. Program Files is like that already; `folder.ps1` makes the chosen one the same:

- Only administrators and Windows can change it, and nothing is taken over from the folder around it. It's made that way, so there's no moment when somebody could put a file in it.
- It has to be new or empty, on an NTFS or ReFS drive in the PC. Not on a USB or network drive, not behind a link, and not in `C:\Users`, `C:\Windows` or `C:\ProgramData`.
- An update looks at it again, and refuses if it belongs to someone else by now.
- **What's left:** whoever may rename the folder around it could put another one in its place. Windows doesn't allow that while the service runs.

**To move Cairn,** uninstall it and install it in the other folder. The data stays. If the folder is gone, for example with its drive, running the installer again is enough.

## Build it

Once, make the key that signs the Android app. `keytool` asks for a new password:

```powershell
pnpm installer:key
```

It's in `%USERPROFILE%\.cairn\android-key.p12`, or where `CAIRN_ANDROID_KEY` says. **Keep a copy of the file and its password somewhere safe.** Without them, no phone can update its app any more.

And the key that signs updates, which also asks for a new password:

```powershell
pnpm installer:update-key
```

It's in `%USERPROFILE%\.cairn\update-key`, or where `CAIRN_UPDATE_KEY` says. **Keep a copy of this one and its password too.** Without them, no installed Cairn takes another update, and everybody has to download the installer again by hand. Its public half is `update-key.pub` in this folder. Commit it: it isn't secret, and every installer has it in it. Then:

```powershell
pnpm installer              # dist\installer\Cairn-1.0.0.exe
pnpm installer --test       # dist\installer\Cairn-Test-1.0.0.exe
pnpm installer --no-phone   # without the Android app
```

- The version is the one in the root `package.json`. Raise it for every installer you send.
- **Cairn Test** has its own folders, service (`cairn-test-server`), app and data, so it can be next to the real one.
- The Android app is built first, with Android Studio's Java and the newest installed build-tools. For Cairn, `apksigner` then asks for the key's password. Cairn Test has Android's debug key, so it asks nothing.
- The first build of Cairn writes the key's certificate to `android-certificate.txt`. Commit it: a later build with another key stops. It isn't secret.
- **Google Calendar** needs a Google client, from the repo's `.env`: see below. Without one, people enter their own in Settings > Calendar. The build says at the start and at the end which one it is.
- **Updates** are in it if `update-key.pub` is there, which the build says too. **Building your own Cairn from a changed copy?** Delete `update-key.pub` and `android-certificate.txt` and make both keys yourself, and change `REPOSITORY` in `updates.ts`. Otherwise Update would put this repo's version over yours.
- The build needs the exact Node, WinSW, restic and whisper.cpp whose SHA-256 are in `pack.ts`. After updating one, check the new file against its publisher and change the value there.
- **whisper.cpp** is `whisper-bin-x64.zip` from [its release b5907](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907), in `X:\cairn-tools\stt\download\whisper-cpu-b5907`. It runs Parakeet on the processor. `deploy/windows/common.ps1` takes the same zip on a PC without an NVIDIA card, so change its path there too. The Visual C++ files it needs are taken from Visual Studio's build tools.
- **Voice isn't in the installer.** Its model and ffmpeg are downloaded by the server when someone turns voice on; `apps/server/src/voice-extra.ts` has their addresses and SHA-256. **The ffmpeg build is deleted from GitHub in November 2028.** Before that, take the last build of a newer month and change its `name`, `url`, `size`, `sha256` and `disk` together. Servers that have the old one download the new one after their next update, and voice waits for that.
- **Key points aren't either.** `apps/server/src/points-extra.ts` has the addresses and SHA-256 of [llama.cpp b13304](https://github.com/ggml-org/llama.cpp/releases/tag/b13304), the build for processors, and of Gemma 4 E4B. They're updated the same way. Nothing says when they'd go: llama.cpp's builds and the model have no end date.
- It stops if your name, this PC's name or one of its paths is in any file, also inside the Android app. It names the file.
- Cairn's Android app is also left in `dist\phone`. Your own server isn't from an installer: the next `pnpm deploy:server` takes the app from there, and your phone updates from it.
- Tauri downloads NSIS the first time (`%LOCALAPPDATA%\tauri`).

### The Google client

An installer that you give to friends yourself can bring a client, so that they can connect a calendar without making one. A release never has it: Google lets an unverified app have 100 users in all. It's a second one: in the Google project your own server uses (`deploy/windows/README.md`), add another **Desktop app** client, and put it in `.env` at the root of the repo:

```
INSTALLER_GOOGLE_CLIENT_ID=
INSTALLER_GOOGLE_CLIENT_SECRET=
```

- **Why a second one:** everybody who has the installer can read its secret. Google expects that for apps on people's own computers: it only says "this is Cairn" and opens nobody's calendar. If it's ever misused, delete that client at Google and make another. Your own server's keeps working. Friends then need a new installer, and have to disconnect and connect again.
- **The build stops** if only one of the two is set, if the ID doesn't end in `.apps.googleusercontent.com`, or if it's the same as `GOOGLE_CLIENT_ID`, your own server's. It never prints the values.
- **Cairn Test** has the same client, but its **Disconnect** only forgets the sign-in. Cairn's also ends it at Google, which ends every sign-in of that account with the project: from Cairn Test, that would sign out your own Cairn.
- A `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in a server's own environment win over one that's entered in Settings, and that wins over the one it came with.

## Make a release

An installed Cairn asks for the newest release of this repo once a day. To make one:

1. Raise the version in the root `package.json`, commit and push.
2. ```powershell
   pnpm release
   ```
   It stops right away if something isn't ready: uncommitted or unpushed changes, a version that's already out, no key, or a private repo. Then it builds the installer, asks for the passwords of both keys (the Android key's near the start, the update key's at the end), checks that the signature fits `update-key.pub`, and uploads the installer, `latest.json` and the Android app as a **draft**. It needs GitHub's `gh`, signed in.

   After that GitHub builds the server's image for Docker with that Android app, and tries it on Linux, also as an update of the version before (`.github/workflows/image.yml`). That takes a few minutes, and `pnpm release` waits and says whether it works. The first time, it also asks you to make the image public.
3. Try the installer from `dist\installer`.
4. On GitHub, edit what's new. It starts as the commits since the last release. Then choose **Publish release**. From then on every installed Cairn offers it, and a minute later servers in Docker get it with their next update.

**If the image fails,** don't publish the draft: Cairn would tell people about a server update that isn't there. The page of the run says what's wrong. **Re-run failed jobs** there is enough if it was only the connection. Otherwise delete the draft, fix it, push, and run `pnpm release` again.

**If a release is bad,** delete it on GitHub, and the one before is the newest again. Whoever has the bad one stays on it, because Cairn never goes back, and the image for new servers doesn't either: release a fixed one with a higher version soon.

**For a new first number, such as 2.0.0,** a test asks you to change `compose.yaml`. Servers that exist already stay on 1.x until somebody chooses 2, so Settings > Server has to say how, and not only which command to run.

## Test it

```powershell
pnpm installer:try          # setup with the real server
pnpm installer:try --nsis   # and a small installer, "Cairn Try"
```

Neither needs admin rights or touches a real Cairn. They install, make a backup, repair, update, let an update fail, and uninstall, also with only the app. The service, the firewall, the folder permissions, the account, the Android app and the Google client are stand-ins there, so those need **Cairn Test** on a real PC:

```powershell
.\deploy\installer\test-install.ps1 -Installer .\dist\installer\Cairn-Test-1.0.0.exe -Edition 'Cairn Test' -Cleanup
```

This one needs an admin terminal. It installs, uses, repairs, breaks and uninstalls that edition for real, makes a temporary Windows account to check the permissions, and removes everything it made. It refuses to start where the edition is or was installed. GitHub can run it too, on a PC that has never had Cairn: **Actions > Installer > Run workflow**. That takes the code that was pushed.

**An update from inside Cairn Test,** with an address on this PC in place of GitHub and a key that's made for it:

```powershell
pnpm installer --test                                  # install this one
pnpm installer --test --as 1.99.0                      # and this is the update
node deploy/installer/try-update.ts                    # leave it running
```

Then Settings > This PC > **Check now** in Cairn Test.

What only a person can check: connecting a Google Calendar, the installer's windows, the app itself, a phone, and Windows' warnings on a friend's PC.

## A problem on a friend's PC

1. Ask for the message the installer showed, and for `C:\ProgramData\Cairn\logs`. The logs have no entries in them, and no keys.
2. `setup.log` has every step with its time. The last lines before `failed:` say where it stopped, and `no answer on port` why. If the server didn't start, the reason is in `cairn-server.err.log`.
3. Running the installer again is safe, also after a power cut. It carries on from where things are.
4. `(Start-Process .\Cairn-1.0.0.exe /S -Wait -PassThru).ExitCode` in an admin terminal installs without windows and shows 0 if it worked.
5. In an admin terminal, `Get-Service cairn-server` and `Invoke-RestMethod http://127.0.0.1:4180/healthz` show whether the server runs and answers.

Before you put back an older copy from `before-update`, stop the service and move the current `cairn.db`, `cairn.db-wal` and `cairn.db-shm` away together.

## Put a backup back on a new PC

It needs the folder with the backups, the recovery key, and the same version of Cairn or a newer one. Turn the old PC off, or remove Cairn there, so that phones don't find both.

1. Install Cairn on the new PC. Open an admin terminal and fill in where the backups are:

   ```powershell
   $backups = 'D:\Cairn backup'
   $restic = (Get-Item 'C:\Program Files\Cairn\server-?\restic.exe').FullName
   $data = 'C:\ProgramData\Cairn\data'
   $restored = 'C:\ProgramData\Cairn\restored'
   ```

2. Take the newest backup out. Type the recovery key when restic asks for the password, in capitals and with the dashes. Nothing shows while you type.

   ```powershell
   & $restic -r $backups restore latest:/C/ProgramData/Cairn/data/people/1 --tag cairn --target $restored
   Get-Item "$restored\backups\nightly\cairn.db"
   ```

   Go on only if the second command shows the file.

3. Stop the server, and move its new, empty database away:

   ```powershell
   Stop-Service cairn-server
   New-Item -ItemType Directory "$data\before-restore"
   Move-Item "$data\people\1\cairn.db*" "$data\before-restore"
   ```

4. Put the database, the recordings and the certificate in place. If there never were recordings or a phone, `audio` or `tls` isn't there, and that's fine. Copy them, don't move them: a copy gets the permissions of the folder it's put in, which the server needs.

   ```powershell
   Copy-Item "$restored\backups\nightly\cairn.db" "$data\people\1"
   Copy-Item "$restored\audio" "$data\people\1" -Recurse -Force
   Copy-Item "$restored\backups\nightly\tls" "$data\server" -Recurse -Force
   Start-Service cairn-server
   ```

5. Run the installer again. The app on this PC isn't in the old database, and this connects it.
6. When everything is there, delete the restored copy. It isn't encrypted. `before-restore` can go too.

   ```powershell
   Remove-Item $restored -Recurse -Force
   ```

7. Set up backups again in Settings, in another folder. The old one only opens with the old key.

**Phones** that were connected still work, because the database knows them and the certificate is the same. On the same Wi-Fi as before they find the new PC by themselves, if its port is the same: `config.json` has it, and it's 4180 on nearly every PC. Connect a phone again if the port or the Wi-Fi is another one, or if the backup had no `tls`.

## Copy the backups to Google Drive

Cairn's backups are on a drive in the same PC. `offsite.ps1` in this folder, which isn't in the installer, copies them to another place every evening, for example to Google Drive's folder. They stay encrypted, and the recovery key isn't copied: without it, nobody can open the copy.

On the server's PC, signed in as the person whose Google Drive it is, and not in an admin terminal:

```powershell
powershell -ExecutionPolicy Bypass -File offsite.ps1 -From 'D:\Cairn backup' -To 'G:\My Drive\Cairn backup'
```

`-From` is the folder in Settings > Server. `-To` is a new folder, which the script makes. It copies once right away and says whether that worked. After that the task **Cairn off-site copy** does it every day at 21:30, or as soon as the PC is on and somebody is signed in.

- **It only goes one way.** Something deleted in Drive is there again the next evening, and the backups themselves aren't touched. Drive's own sync of a folder would delete them too.
- **It won't delete anything else.** It refuses a folder with other files or other backups in it, and it copies nothing if the backups are gone.
- **Cairn tells you** if a copy failed, or if there was none for 3 days. It reads that in `D:\Cairn backup-offsite.log`, next to the backups. Settings > Server then also lists the copy under what leaves your server.
- **After choosing another folder for the backups,** run it again with that one, and with a new folder for the copy.
- **To stop it,** remove the task and delete the log:

  ```powershell
  Unregister-ScheduledTask 'Cairn off-site copy' -Confirm:$false
  Remove-Item 'D:\Cairn backup-offsite.log'
  ```

## Move here from the scripts

For a server that was set up with `deploy/windows` and moves to another PC with the installer. Nothing is deleted on the old PC, so it's the way back. Never run both servers at once.

**The old PC**

1. Open Cairn on every device, so that nothing is waiting to be sent.
2. In an admin terminal (PowerShell 7), remove the service and the task for the off-site copy. The data stays.

   ```powershell
   pwsh -File deploy\windows\uninstall.ps1
   Unregister-ScheduledTask 'Cairn off-site backup' -Confirm:$false
   ```

**The new PC**

3. Install Cairn, in the old server's version or a newer one. Do this before the data is there: the installer refuses a folder that already has some. Leave Cairn's setup pages alone.
4. In an admin terminal, make a folder for what's coming. Only administrators can open it.

   ```powershell
   $data = 'C:\ProgramData\Cairn\data'
   New-Item -ItemType Directory "$data\moved"
   ```

5. **From the old PC,** in an admin terminal, copy the database, the recordings and the certificate into it. With SSH, and the new PC's name in place of `new-pc`:

   ```powershell
   Set-Location C:\ProgramData\cairn\data
   $files = (Get-Item cairn.db*, audio, tls -ErrorAction SilentlyContinue).Name
   scp -r $files 'new-pc:C:/ProgramData/Cairn/data/moved'
   ```

   A USB drive works too. Delete them from it afterwards, because they aren't encrypted.

6. **On the new PC again,** put them in place. If there never were recordings or a phone, `audio` or `tls` isn't there, and that's fine.

   ```powershell
   Get-Item "$data\moved\cairn.db"
   Stop-Service cairn-server
   New-Item -ItemType Directory "$data\before-restore"
   Move-Item "$data\people\1\cairn.db*" "$data\before-restore"
   Copy-Item "$data\moved\cairn.db*" "$data\people\1"
   Copy-Item "$data\moved\audio" "$data\people\1" -Recurse -Force
   Copy-Item "$data\moved\tls" "$data\server" -Recurse -Force
   Start-Service cairn-server
   ```

   Go on past the first line only if it shows the file. A few seconds later the server answers:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:4180/healthz
   ```

7. Run the installer again. This connects the app on this PC.
8. For away from home: `tailscale serve --bg --yes 4180`, see `../tailscale.md`.

**The devices**

9. **The old PC's app** still looks for a server on its own PC. In Settings > This PC, choose **Disconnect**, and quit Cairn in the tray. Delete its folder (`%LOCALAPPDATA%\Programs\Cairn`), run the installer with **My server is on another machine** ticked, and connect it with a code. In Settings > This PC, turn **Start with Windows** off and on once, because Windows still has the old folder. Then remove the PC's old entry from the devices.

   A code comes from **Add a device** in Settings > Devices on the new PC, or from an admin terminal there, also over SSH:

   ```powershell
   $server = (Get-Item 'C:\Program Files\Cairn\server-?').FullName
   $env:CAIRN_DATA_DIR = "$data\people\1"
   $env:CAIRN_SERVER_DIR = "$data\server"
   & "$server\node.exe" "$server\app\dist\cli.mjs" pair-code
   ```

10. **Phones** still work, because the database knows them and the certificate is the same. On the same Wi-Fi they find the new PC by themselves.

**What was in `.env` or on the old PC's graphics card**

11. **Google Calendar:** enter the same client in Settings > Calendar. The sign-in works again with it.
12. **The address for away from home,** in Settings > Devices.
13. **Voice and key points:** download them in Settings > Journal. They run on the processor.
14. **Claude** isn't there on an installed server. Capture works without it: you type the event or task yourself.
15. **Backups:** on the new PC itself, choose a new folder in Settings > Server, and keep the new recovery key. The old backups stay as they are and only open with the old password. Then set up the copy to Google Drive, above, also in a new folder.

**When everything is there,** delete the copies on the new PC. They aren't encrypted:

```powershell
Remove-Item "$data\moved", "$data\before-restore" -Recurse -Force
```

**To go back,** stop the service on the new PC (`Stop-Service cairn-server`, and `Set-Service cairn-server -StartupType Disabled`), and run `deploy\windows\install.ps1` on the old one. What was entered in between is only on the new PC.
