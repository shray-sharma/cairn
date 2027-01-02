# Cairn's server in Docker

For a Linux machine that's always on: a home server, a NAS, or a virtual machine in Proxmox. It needs an Intel or AMD processor (x64). On a Windows PC, use the installer instead.

One server is for one person: whoever runs the machine can open everything on it.

You use it in a browser on any computer, in Cairn's app on a Windows PC, and on an Android phone. Set it up on a computer first: the phone joins after that.

## Start it

1. Put [`compose.yaml`](compose.yaml) in a folder of its own, with a file named `.env` that says where the machine is on your home network:
   ```
   CAIRN_ADDRESS=192.168.1.50
   ```
   Your router should always give it that address.
2. Start it: `docker compose up -d`
3. Run `docker exec cairn pair`. It prints two links that work once, for 10 minutes.
4. Open the first one in a browser on the same machine, or the second one on another computer. Cairn then asks the first questions, and sets up backups and your phone.

If the machine has a firewall, let your home network reach TCP port 4182.

More devices: Settings > Devices in Cairn, or `docker exec cairn pair` again. It also prints a code for a phone's camera.

### In a browser

| Cairn is | Its address | |
|---|---|---|
| On the computer you're using | `http://localhost:4180` | |
| On another machine at home | `https://192.168.1.50:4182`, with your own `CAIRN_ADDRESS` | The browser warns you once, because Cairn makes its own certificate. Choose **Advanced**, then continue |
| Away from home | The address of Tailscale or your proxy, [below](#away-from-home) | |

A browser can't do everything the Windows app does. It has no break reminders, screen time or games. Check-ins come as a notification while Cairn is open in a tab, and otherwise only the phone asks. For shortcuts, have your system open the addresses in Settings > This browser.

### In the Windows app

Run Cairn's installer and tick **My server is on another machine**. Then paste the second link into Cairn.

## Update it

Cairn says so on your computer when there's a newer version for the server. Run this in the folder with `compose.yaml`:

```
docker compose up -d --pull always
```

It takes about a minute, and your entries, devices and backups stay as they are. Phones then get the new app from the server.

That never goes to 2.0 by itself: a new first number means that you have to do something, and the release says what.

**If a new version doesn't work for you,** go back to the one before, with its number in `.env`:

```
CAIRN_VERSION=1.7.0
```

Then `docker compose up -d`. It stays on that version until you take the line out again.

If `docker logs cairn` then says that the database was migrated by a newer build, the older version can't read it. The server made a copy right before it changed the database. This puts the newest copy back. What you wrote since then isn't in it, and stays in the folder `before-going-back`, next to the database:

```
docker compose down
docker compose run --rm --entrypoint /cairn/as-owner cairn sh -c 'cd /data/people/1 && mkdir before-going-back && mv cairn.db* before-going-back && cp "$(ls -t backups/pre-migrate/*.db | head -n 1)" cairn.db'
docker compose up -d
```

## Settings in `.env`

| | Default | |
|---|---|---|
| `CAIRN_ADDRESS` | none, it's required | The machine's address on your home network |
| `CAIRN_NAME` | `Home server` | The name your devices show |
| `CAIRN_DATA` | `cairn-data`, a Docker volume | Your entries and recordings. A folder works too, on a Linux drive: `./data` or `/mnt/ssd/cairn`. Not one on a Windows or network drive, which can damage the database |
| `CAIRN_BACKUPS` | `./backups` | Where encrypted backups go. Best on another drive |
| `CAIRN_VERSION` | `1`, the newest 1.x | One version to stay on, such as `1.7.0` |

A new, empty folder is given to user 1000, which the server runs as. If yours already has something in it, do that yourself: `sudo chown -R 1000:1000 <folder>`

`docker compose down` keeps your entries. `docker compose down -v` deletes them, if they're in the volume.

## Away from home

Port 4180 answers only on the machine itself, without encryption. Put something in front of it that adds that:

- **Tailscale** on the machine: `tailscale serve --bg 4180`
- **Your own proxy** with a certificate, to `http://127.0.0.1:4180`

Then enter that address in Cairn on a computer, in Settings > Devices. Your devices hear about it the next time they sync at home.

Don't open either port to the internet.

## Backups

Turn them on in Cairn on a computer, in Settings > Server. They're made every evening, encrypted, in the folder `CAIRN_BACKUPS`.

**Keep the recovery key.** Cairn shows it once, where you turn backups on. After that only the server has it:

```
docker exec cairn key
```

Without the key nobody can open a backup, and if the machine is gone, so is the server's copy.

## Memory

About 55 MB. Voice takes 1.5 GB and key points 3.7 GB while they work, and nothing in between. Both are off until you download them in Cairn.

## Other commands

| | |
|---|---|
| `docker exec cairn pair` | What connects a device: a link for this machine and one for others, a code for a camera, and a code to type |
| `docker exec cairn key` | The recovery key |
| `docker exec cairn cairn devices` | The connected devices |
| `docker exec cairn cairn revoke <id>` | Stops one from connecting |
| `docker logs cairn` | What the server did. Never what's in your entries |

## Working on the image

```
docker build -t cairn -f deploy/docker/Dockerfile .
node deploy/docker/test.ts --image cairn
```

The test starts the image like someone new would, and takes about a minute. `--from <older image>` also updates a server with something in it. `--extras` also downloads voice and key points (5 GB) and tries them. `--on me@host` uses the Docker of another machine over SSH.

GitHub does the same on a Linux machine: **Actions > Image > Run workflow**. That takes the code that was pushed, and publishes nothing. For a release it's started by `pnpm release` (`deploy/installer/README.md`), which publishes the image too.

Docker Desktop on Windows is fine for trying it. Its firewall rule can keep other devices out.

`pack.ts` puts the server together, with what the installer uses for that. `start` checks the folders and gives up root. `as-owner` runs a command as the user that owns the data. `publish.ts` is the image's part of a release. The licenses of what's in the image are in `/cairn/LICENSES.txt`. The versions of restic, whisper.cpp, ffmpeg and llama.cpp are the installer's: change them together (`deploy/installer/pack.ts`, `apps/server/src/voice-extra.ts`, `points-extra.ts`).
