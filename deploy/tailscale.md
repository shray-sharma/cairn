# Tailscale

Tailscale is the way into the server from anywhere but home. The server listens on `127.0.0.1`, and `tailscale serve` terminates HTTPS on the machine's `*.ts.net` name and forwards to it. On the home network, phones can also connect directly (see Home network in `windows/README.md`). Nothing is exposed to the internet (never use `tailscale funnel`).

## Host (Windows, now)
1. Install and sign in: `winget install --id Tailscale.Tailscale`.
2. Tray icon → Preferences → **Run unattended**, so Tailscale is up at boot before anyone logs in.
3. In the tailnet admin console, enable **MagicDNS** and **HTTPS Certificates** (running `tailscale serve` the first time prints a link that enables Serve).
4. Forward HTTPS to the service (persists across reboots):
   ```powershell
   tailscale serve --bg --yes 4180
   ```
5. Check: `tailscale serve status` should show `https://<machine>.<tailnet>.ts.net` → `http://127.0.0.1:4180`, and `https://<machine>.<tailnet>.ts.net/healthz` returns `{"status":"ok"}` from any device on the tailnet. The first request after setup can take a few seconds while the certificate is issued.

To remove: `tailscale serve --https=443 off`.

## Phone
- Install Tailscale, sign in to the same tailnet.
- Android Settings → Network → VPN → Tailscale → **Always-on VPN** on.
- The app's server URL is `https://<machine>.<tailnet>.ts.net`.

## Mini PC (later, M6)
Same `tailscale serve` setup on the new host, then point the apps at its `*.ts.net` name.
