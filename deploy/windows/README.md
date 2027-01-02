# Windows service

This runs the server straight from the repo, for working on Cairn. To only use it, take the installer: see `../installer`.

The server runs as the `cairn-server` Windows service via [WinSW](https://github.com/winsw/winsw) 2.12. It starts at boot (before login), restarts on crash, and runs at below-normal priority as `LocalService`.

| Path | What |
|---|---|
| `%ProgramData%\cairn\app` | Deployed code: the committed `HEAD`, exported (never uncommitted work) |
| `%ProgramData%\cairn\app.prev` | The previous version, kept by each deploy for `deploy.ps1 -Rollback` |
| `%ProgramData%\cairn\data` | `cairn.db` and `backups\pre-migrate\` snapshots |
| `%ProgramData%\cairn\runtime\node.exe` | The service's own Node, copied from the active (nvm) Node 24 by install and update |
| `%ProgramData%\cairn\runtime\restic.exe` | The service's own restic, copied the same way |
| `%ProgramData%\cairn\runtime\voice\`, `runtime\ffmpeg.exe` | Voice: whisper.cpp's Parakeet program, its model and ffmpeg, copied from `X:\cairn-tools\stt` (see Voice) |
| `%ProgramData%\cairn\runtime\llm\` | Journal summaries: llama.cpp's server and its model, copied from `X:\cairn-tools\llm` (see Journal summaries) |
| `%ProgramData%\cairn\runtime\voice-cpu\` | In place of those two on a PC without an NVIDIA card (see Without an NVIDIA card) |
| `%ProgramData%\cairn\data\tls\home-network.pem` | The server's own certificate and key for the home network (see Home network) |
| `%ProgramData%\cairn\data\audio` | Voice clips (unkept ones are deleted after 7 days); backed up |
| `D:\Backup\Cairn\restic` | Encrypted restic repository (nightly backups, see below) |
| `%ProgramData%\cairn\service` | `cairn-server.exe` (WinSW), its XML, and `logs\` |
| `%ProgramData%\cairn\.env` | Secrets for the live service (see `.env.example`) |

Only admins, SYSTEM and the service can read `%ProgramData%\cairn`. After `deploy-setup.ps1`, your account can also change `app`, `app.prev`, `runtime` and the service config, read the logs, and start or stop this one service; `.env` and `data` stay closed to it. Ports: `4180` on this PC only (dev uses `4181`), `4182` for the home network.

## Prerequisites
- Node 24 active (`nvm use 24`). nvm's Node lives in your user profile, which the service can't read, so install and update copy `node.exe` into `runtime\`. After switching Node versions, deploy again.
- `winget install --id CloudBees.WindowsServiceWrapper --version 2.12.0.0`

## Deploying (no admin)

Once, from an admin terminal, signed in as the account that will deploy:
```powershell
pwsh -File deploy\windows\deploy-setup.ps1
```
Then, from a normal terminal in the repo:
```powershell
pnpm deploy:server
```
It runs `pnpm check`, then deploys the committed `HEAD` (uncommitted work never goes out), keeping the running version in `app.prev`. `-SkipChecks` skips the checks; `-Rollback` puts `app.prev` back:
```powershell
pwsh -File deploy\windows\deploy.ps1 -Rollback
```
A rollback after a migration also needs the database snapshot the server took in `data\backups\pre-migrate` (admin).

## Commands (admin PowerShell 7, from the repo root)

```powershell
pwsh -File deploy\windows\install.ps1
```
```powershell
pwsh -File deploy\windows\update.ps1
```
```powershell
pwsh -File deploy\windows\cairn.ps1 pair-code
```
```powershell
pwsh -File deploy\windows\uninstall.ps1
```

`pair-code` is for the first device: after that, Settings → Devices on any paired one has **Add a device**. `cairn.ps1` also takes `devices`, `revoke <device-id>` and `verify-db <file>`. `uninstall.ps1` leaves the app, data and logs in place.

## Home network
The phone syncs over home Wi-Fi when the PC is on it, and through Tailscale otherwise. The server listens on port `4182` with a certificate it makes itself, and tells paired devices its addresses and that certificate's hash; the phone accepts no other. Windows Firewall blocks the port until you run, once, from an admin terminal:
```powershell
pwsh -File deploy\windows\home-network-setup.ps1
```
On the phone, allow **Home Wi-Fi** in Cairn, Settings → This phone. `-Remove` closes the port again.

- The rule applies only to networks Windows has as **Private**, and only to devices on the same one.
- The phone learns a new PC address through Tailscale, so sync once with Tailscale on if the router gives the PC a different one.
- Deleting `home-network.pem` makes a new certificate at the next start; the phone picks it up through Tailscale. It isn't in the backups.

## Backups
The server backs up nightly at 20:00, and at startup if the last good backup is over 24 h old (retrying hourly). Each run takes a `VACUUM INTO` snapshot of the database (plus `data\audio` once it exists) and backs it up with restic, encrypted, to `D:\Backup\Cairn\restic`, a different disk from the live data. Retention: 14 daily, 8 weekly, 12 monthly. Results go to the service log and to `GET /api/alerts`, which the apps show.

Setup, once:
1. `winget install --id restic.restic`
2. Add `RESTIC_PASSWORD=<a long random password>` to `%ProgramData%\cairn\.env` (admin editor). **Keep a copy off this PC** (password manager): without it the backups can't be read.
3. Run, then wait a minute for the first backup:
   ```powershell
   pwsh -File deploy\windows\backup-setup.ps1
   ```
4. Test a restore (restores to a temp folder, checks the database, deletes the copy):
   ```powershell
   pwsh -File deploy\windows\backup-restore-test.ps1
   ```

**Off-site copy:** a daily task under your own account (not admin) mirrors the encrypted repository into Google Drive, `F:\Google Drive\Cairn backup` (Drive for Desktop in mirror mode). The service can't see your Drive folder, which is why it's a separate task. Each run appends a line to `D:\Backup\cairn-offsite.log`. Set up once (re-running replaces the task):
```powershell
pwsh -File deploy\windows\backup-offsite-setup.ps1
```
It checks first that the folder can be used, and that your account can read the backups (`backup-setup.ps1` gives it that). If Drive is somewhere else, name a folder in it:
```powershell
pwsh -File deploy\windows\backup-offsite-setup.ps1 -Destination 'G:\My Drive\Cairn backup'
```
The copy is a mirror, so anything else in that folder would be deleted. Both scripts refuse a folder with other files in it.

To restore from Drive, point restic at the Drive copy (`restic -r "F:\Google Drive\Cairn backup" snapshots`) with the same password.

## Voice

Recordings become text on this PC's GPU with NVIDIA's Parakeet, run by whisper.cpp: one process per clip, so nothing stays loaded between clips. `install.ps1` and `update.ps1` copy it into the runtime when these are present, and leave voice off otherwise:

- `X:\cairn-tools\stt\whisper\Release\`: the `whisper-bin-win-cuda-12.4.0-x64.zip` build from [whisper.cpp's releases](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907), unpacked (`parakeet-cli.exe` plus its DLLs)
- `X:\cairn-tools\stt\parakeet\ggml-parakeet-tdt-0.6b-v3-q8_0.bin`: the model, from `huggingface.co/ggml-org/parakeet-GGUF` (about 670 MB; copied again only when it changes)
- ffmpeg on the PATH (`winget install --id Gyan.FFmpeg`)

The service then gets `CAIRN_PARAKEET_BIN`, `CAIRN_PARAKEET_MODEL` and `CAIRN_FFMPEG_BIN`. For the dev server, set the same three in `.env`. With only the first, voice can be downloaded in Settings > Journal instead, as on a friend's server.

Up to 1.2.0 it was Whisper. Its files in `runtime\whisper` (about 3 GB) aren't used any more and can be deleted.

## Journal summaries

Each journal entry over 80 words gets a list of key points from a local model (SPEC 4.9e): the server starts llama.cpp's server on a loopback port for each entry, asks it once and stops it, so nothing stays loaded between entries, and it waits its turn with voice on the GPU. `install.ps1` and `update.ps1` copy it into the runtime when these are present, and leave summaries off otherwise:

- `X:\cairn-tools\llm\bin\`: the `llama-b13304-bin-win-cuda-12.4-x64.zip` and `cudart-llama-bin-win-cuda-12.4-x64.zip` builds from [llama.cpp's releases](https://github.com/ggml-org/llama.cpp/releases/tag/b13304), unpacked together
- `X:\cairn-tools\llm\download\gemma-4-26B-A4B-it-UD-Q4_K_M.gguf`: the model, from `huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF` (about 17 GB; copied again only when it changes). It doesn't fit the GPU's 10 GB, so llama.cpp keeps part of it in RAM; a summary takes about 20 s. To use another model, change `$LlmModelName` in `common.ps1`.

The service then gets `CAIRN_LLM_BIN` and `CAIRN_LLM_MODEL`. For the dev server, set the same two in `.env`. At each start, the server writes any summaries that are missing (entries from before summaries, or ones that failed). Without the two, key points can be downloaded in Settings > Journal if `CAIRN_PARAKEET_BIN` is set, as on a friend's server: a smaller model that runs without a graphics card.

## Without an NVIDIA card

`install.ps1`, `update.ps1` and `deploy.ps1` look for an NVIDIA card in Windows' list of devices; there's nothing to set. Without one they leave out the two sections above, also when those files are there, and set up only the program that runs Parakeet on the processor. Voice and key points are then downloaded in Settings > Journal, as on a friend's server (SPEC 4.15): 750 MB and 4.2 GB, with a smaller model for key points. They go into `data\extras`, which isn't in the backups.

It needs two things, and says so if one is missing. The server then runs without voice and key points until the next deploy:

- `cairn-tools\stt\download\whisper-cpu-b5907\whisper-bin-x64.zip` next to the repo: the build for processors from [whisper.cpp's releases](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907), the same file the installer is built with
- Visual C++'s files: `winget install --id Microsoft.VCRedist.2015+.x64`

ffmpeg isn't needed: it's part of the download.

## Moving the server to another PC

This sets the scripts up on the new PC too. To change to the installer on the way, which needs none of the programs below, see **Move here from the scripts** in `../installer/README.md`.

The drive with the backups moves along and stays `D:` (`$BackupRoot` in `common.ps1`). Never run the server on both PCs.

On the old PC:
1. Open Cairn on every device, so that nothing is waiting to be sent.
2. `uninstall.ps1` (admin). It keeps the data, so `install.ps1` brings the server back if the move doesn't work.
3. Remove the off-site task: `Unregister-ScheduledTask 'Cairn off-site backup'`
4. Copy `%ProgramData%\cairn\data` and `%ProgramData%\cairn\.env` (admin). They hold your entries and passwords, so delete the copies once everything works. Copy `dist\phone` too, and `whisper-bin-x64.zip` if the new PC has no NVIDIA card.

On the new PC:
1. Install PowerShell 7, Git, Node 24 with pnpm (`corepack enable pnpm`), WinSW, restic and Tailscale, and Visual C++'s files if it has no NVIDIA card.
2. Clone the repo, for example to `C:\cairn`. Put `dist\phone` in it, and the zip in `C:\cairn-tools`, in the folders named above.
3. Copy `data` and `.env` into a new folder `C:\ProgramData\cairn` **before** installing. Otherwise the server starts with an empty database.
4. From the repo, in an admin terminal of the account that will deploy:
   ```powershell
   pwsh -File deploy\windows\install.ps1
   pwsh -File deploy\windows\backup-setup.ps1
   pwsh -File deploy\windows\backup-restore-test.ps1
   pwsh -File deploy\windows\home-network-setup.ps1
   pwsh -File deploy\windows\deploy-setup.ps1
   ```
   `backup-setup.ps1` keeps the backups that are there, and lets the new PC's account read them.
5. `tailscale serve --bg --yes 4180` (see `../tailscale.md`). Then disconnect each app and connect it to the new address, the first with a code from `cairn.ps1 pair-code`.
6. Without an NVIDIA card, download voice and key points in Settings > Journal.
7. Sign in to Google Drive, then run `backup-offsite-setup.ps1`, not as admin, with `-Destination` if Drive isn't in `F:\Google Drive`.

To deploy there later: `git pull`, then `pwsh -File deploy\windows\deploy.ps1 -SkipChecks`. `pnpm deploy:server` runs the checks first, which need Rust and the rest of the development setup. For a new Android app, copy `dist\phone` over before that.

The old PC's backups stay in the repository for good, because restic clears old ones per PC.

## Google Calendar
Setup, once (free; no billing account needed):
1. At https://console.cloud.google.com, create a project and enable the **Google Calendar API**.
2. **Google Auth Platform**:
   - **Branding:** app name, support email, and a home page and privacy policy link (one public page is enough for both; add its domain under Authorized domains).
   - **Audience:** External, then **Publish app** so it says **In production**. In Testing, sign-in expires after 7 days. No need to submit for verification, and a failed check of the home page doesn't matter ("not registered to you": Google wants a domain of your own for that).
   - **Data Access:** add `calendar.readonly` and `calendar.events`.
   - **Clients:** create a **Desktop app** client.
3. Add `GOOGLE_CLIENT_ID=...` and `GOOGLE_CLIENT_SECRET=...` to `%ProgramData%\cairn\.env` (admin editor), then restart the service (`update.ps1` does).
4. In the desktop app: Settings → Calendar → **Connect**. Sign in in the browser that opens; it has to be on this PC, because Google sends it back to `127.0.0.1`. Past "Google hasn't verified this app", choose Advanced → Go to Cairn, then tick both boxes.

The refresh token is stored in the database (and so in the encrypted backups). If Google refuses it, the apps show "Calendar sync needs re-auth": Connect again.
