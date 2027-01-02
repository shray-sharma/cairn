<img src="docs/design-system/assets/Logo/cairn-app-icon.svg" width="72" alt="">

# Cairn

A planner, mood tracker and journal that you host yourself, for Windows, Linux and Android. What you write stays on your own computer and phone. There's no account to make.

![The plan for a day: picks, daily basics, the week's mood, the backlog and the calendar](apps/web/ui-tests/__screenshots__/plan.pw.ts/plan.png)

[What it does](#what-it-does) · [Where your data is](#where-your-data-is) · [Install it on Windows](#install-it) · [On Linux](#on-linux) · [If something's wrong](#if-somethings-wrong) · [Work on it](#work-on-it) · [License](#license)

## What it does

Cairn is made to be useful in a bad week too. Most things take one tap, what you missed doesn't turn red, and there are no streaks to lose.

- **Plan the day.** Pick a few tasks from your backlog. What you don't finish goes back there by itself. Tasks can repeat, and Google Calendar can show next to them.
- **Check in on your mood** at the times you choose, on the computer or the phone, whichever you're using. One tap is enough.
- **Tick your basics,** like brushing your teeth or going outside.
- **Keep a journal** by typing or talking. Your own server turns speech into text, and lists the key points of a long entry.
- **Take breaks.** On Windows, a reminder comes after a while at the desk, and can wait until your game is over.
- **Look back.** See your mood next to your screen time, basics, finished tasks and events, and search your journal and check-in notes.

| Check-in | Journal | History |
|---|---|---|
| <img src="apps/android/app/src/test/screenshots/checkin.png" width="250" alt="Today on the phone, with a check-in's five faces at the top"> | <img src="apps/android/app/src/test/screenshots/journal.png" width="250" alt="The journal on the phone, with key points and a search"> | <img src="apps/android/app/src/test/screenshots/history.png" width="250" alt="History on the phone, with a mood chart and a list of days"> |

On Windows, two shortcuts work from any app:

| Capture: `Ctrl+Alt+Space` | Glance: `Ctrl+Alt+G` | Last week, every Monday |
|---|---|---|
| Add a task without leaving what you're doing | Your day in a small window, for a second monitor | What the week was like, before you plan the next |
| <img src="apps/web/ui-tests/__screenshots__/setup.pw.ts/shortcut-capture.png" width="250" alt="The Capture window with two new tasks"> | <img src="apps/web/ui-tests/__screenshots__/glance.pw.ts/glance.png" width="250" alt="The Glance window with picks, basics, the agenda and screen time"> | <img src="apps/web/ui-tests/__screenshots__/daystart.pw.ts/week-review.png" width="250" alt="Last week's moods, basics, games and journal"> |

These pictures come from the tests. Everything in them is made up.

## Where your data is

Cairn has a small server that runs on your PC, or on a [Linux machine](#on-linux) of yours. On the PC, your entries are in a folder that only administrators can open. The phone keeps a copy of what it shows, so it works when the server is off, and syncs later over your home Wi-Fi.

Once a day, Cairn on your computer asks GitHub whether there's a new version. GitHub sees your IP address, and nothing from Cairn. You can turn that off in **Settings > This PC**, or in a browser in **Settings > Server**.

Anything else leaves your devices only if you turn it on:

| If you use | What leaves |
|---|---|
| Google Calendar | The events you add or change in Cairn go to Google |
| Voice and key points | Nothing about you. Their files are downloaded from Hugging Face and GitHub, and then run on your PC or server |
| Tailscale, to sync away from home | Tailscale sees which of your devices connect, and when. It can't read what they send |
| Unpack, which finds tasks in a text or a screenshot | That text or picture goes to Anthropic, with your own API key. It's off unless you set one up |
| [The off-site copy](deploy/installer/README.md#copy-the-backups-to-google-drive) of your backups | The encrypted backups go to your Google Drive, or another folder you choose |

**Settings > Server** lists everything that leaves your own server.

## Install it

**You need** a PC with Windows 11, or a [Linux machine with Docker](#on-linux). For the phone, Android 12 or newer, on the same Wi-Fi. There's no app for iPhone.

### On the PC

1. Download `Cairn-….exe` from the [newest release](https://github.com/shray-sharma/cairn/releases/latest) and open it. Windows can warn you, because it doesn't know Cairn: choose **More info**, then **Run anyway**.
2. Choose **Yes** when Windows asks for permission, then **Install**.
3. Open Cairn. It asks about your usual day, and what you skip is in Settings later.

If there's no **Run anyway**, Smart App Control is on. It blocks every app it doesn't know, and it can only be turned off for the whole PC, so think about whether you want that.

### On your phone

This comes at the end of the setup. Later, it's in **Settings > Devices > Add a device**.

1. Scan the code on the PC with the phone's camera. It works for 10 minutes.
2. Install Cairn from the page that opens, then go back to that page and tap **Connect**.
3. Allow notifications and battery use when Cairn asks. Without them, check-ins come late or not at all.

On a Samsung, turn off **Auto Blocker** first, in **Settings > Security and privacy**. You can turn it back on after, but it has to be off for each update.

### On Linux

The server runs in Docker, on the computer you use or on one that's always on, like a home server, a NAS or a virtual machine. It needs an Intel or AMD processor (x64). [deploy/docker](deploy/docker/README.md) has the compose file and the few steps.

Then you use Cairn in a browser, on any computer at home. A Mac works too, and so does the Windows app. Compared to Windows, a browser has:

| | In a browser |
|---|---|
| The day, calendar, journal, History and Settings | The same |
| Check-ins | A notification while Cairn is open in a tab. Otherwise your phone asks |
| Capture and Glance | In the page, and in a small window that can't stay on top. Your system's keyboard settings can open them |
| Break reminders, screen time and games | Only on Windows |

One server is for one person: whoever runs the machine can open everything on it.

### Worth setting up

All of it is in Settings on the PC, and it can wait.

- **Backups** (Server): choose a folder on another drive, and save the recovery key in your password manager. Backups are encrypted, and nobody can open one without the key.
- **Google Calendar** (Calendar): Cairn needs a Google client of your own for this, which is free. [How to get one](docs/google-calendar.md) has every step.
- **Voice and key points** (Journal): voice is a 750 MB download, and key points are 4.2 GB. Neither needs a graphics card. Key points use 3.7 GB of RAM while Cairn makes them.
- **Sync away from home** (Devices): this takes [Tailscale](https://tailscale.com), which is free for personal use.
- **Widgets:** on the phone, in Settings > This phone.

### Updating and removing

- **To update,** choose **Update** when Cairn on the PC says that there's a new version. Your data stays, and the phone then offers its own update. A [Linux server](deploy/docker/README.md#update-it) is updated with one command.
- **To remove it,** uninstall Cairn in Windows' settings. Your data stays in `C:\ProgramData\Cairn` until you delete that folder, and your backups stay too.
- **To move to a new PC,** [put a backup back](deploy/installer/README.md#put-a-backup-back-on-a-new-pc). That takes a few commands for now.

## If something's wrong

| What happens | What to do |
|---|---|
| The page with the app doesn't open on the phone | Use the same Wi-Fi as the PC, not a guest network. If a VPN is on, allow local network (LAN) access in its settings |
| The phone can't reach Cairn at home | Check that the PC is on and awake, then tap **Try again** in Settings > Server on the phone. A VPN can be the reason here too |
| Check-ins come late on the phone | Settings > This phone lists what isn't allowed yet |
| Nothing pops up on the PC | Turn on **Start with Windows** in Settings > This PC. Popups also wait while a game or a video is in full screen |
| A recording has no sound | Cairn names the microphone it uses. Choose another one in Windows' sound settings |
| You lost your phone | Remove it in Settings > Devices on the PC. It's signed out at once |
| Cairn on the PC lost its connection | Run the installer again. Your data stays |
| The browser warns about Cairn on a Linux machine | That's expected at home: Cairn makes its own certificate. Choose **Advanced**, then continue |

Logs are in `C:\ProgramData\Cairn\logs`, or in `docker logs cairn`. Your entries and tasks aren't in them.

## Work on it

| | |
|---|---|
| [docs/development.md](docs/development.md) | Setup, commands and where things are |
| [SPEC.md](SPEC.md) | How Cairn should behave, and why |
| [docs/design-system](docs/design-system/README.md) | How it should look |
| [deploy/installer](deploy/installer/README.md) | Building and testing the installer, and making a release |
| [deploy/docker](deploy/docker/README.md) | The server's Docker image |

The server is TypeScript (Hono and SQLite), the pages are React, in Tauri on Windows and in a browser elsewhere, and the Android app is Kotlin with Jetpack Compose.

## License

Copyright (C) 2026 shray-sharma

Cairn is free software under the [GNU Affero General Public License, version 3](LICENSE). You can use, change and share it. If you share a changed version, or let others use one over a network, you have to offer them its source under the same license. It comes without any warranty.

Parts by others keep their own licenses:

- [Inter](apps/android/licenses/Inter-OFL.txt), the typeface
- [Lucide](licenses/Lucide.txt), the icons
- [Tauri](licenses/Tauri.txt), whose installer script `deploy/installer/installer.nsi` is based on
