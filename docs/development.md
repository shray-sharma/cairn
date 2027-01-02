# Working on Cairn

`SPEC.md` is the source of truth. `CLAUDE.md` has the working rules, for people and coding agents.

## Setup (Windows)

Requires Node 24 (`.nvmrc`), Rust (MSVC toolchain), Android Studio, Tailscale. pnpm 12 (pinned in `package.json`) needs corepack 0.37 or later, which Node 24.24 bundles.

```powershell
corepack enable pnpm
pnpm install
pnpm hooks:install
```

## Common commands

| Command | What it does |
|---|---|
| `pnpm check` | Format check, token check, lint, typecheck, tests, OpenAPI and migration checks, `cargo fmt` and `clippy` |
| `pnpm fmt` | Format everything |
| `pnpm tokens` | Regenerate `tokens.css`, `CairnTokens.kt` and `cairn_tokens.xml` after editing `docs/design-system/tokens.json` |
| `node scripts/logo-vectors.ts` | Regenerate the Android notification and launcher icons after a logo change |
| `node scripts/desktop-icons.ts` | Regenerate the Windows app and tray icons after a logo or token change |
| `pnpm --filter @cairn/server dev` | Dev server on `127.0.0.1:4181`, data in `data/dev/`. Reads secrets (Google client) from the repo's `.env` if there is one |
| `pnpm --filter @cairn/desktop dev` | Desktop app with hot reload (pair it with the dev server, `http://127.0.0.1:4181`) |
| `pnpm --filter @cairn/web build` | The pages for a browser, which the dev server then has at `http://localhost:4181` |
| `pnpm --filter @cairn/desktop build` | Release build: `apps/desktop/src-tauri/target/release/cairn-desktop.exe`. Install by copying it to `%LOCALAPPDATA%\Programs\Cairn\` (quit Cairn first); Start with Windows points there |
| `pnpm --filter @cairn/server cli pair-code` | Print a one-time pairing code (10 min), for the first device. After that, Settings → Devices has **Add a device** |
| `pnpm --filter @cairn/server cli devices` | List paired devices |
| `pnpm --filter @cairn/server cli revoke <id>` | Disable a device's token |
| `pwsh -File deploy\windows\update.ps1` | Deploy the committed `HEAD` to the live service (admin; see `deploy/windows/README.md`) |
| `pnpm --filter @cairn/server db:generate` | Generate a migration after editing `src/db/schema.ts` |
| `pnpm --filter @cairn/shared openapi:gen` | Regenerate `packages/shared/openapi.json` after changing schemas or routes |
| `apps\android\gradlew.bat -p apps\android :app:testDebugUnitTest` | Android tests, on the PC (set `JAVA_HOME` to Android Studio's `jbr`). They compare each screen with its picture in `apps/android/app/src/test/screenshots`; differences go to `app/build/outputs/roborazzi` |
| The same with `-Pandroid12` | The tests on Android 12, the oldest version the app runs on. The first run downloads Robolectric's files for it (143 MB) |
| `apps\android\gradlew.bat -p apps\android :app:lintDebug` | Finds calls that Android 12 doesn't have, which the compiler lets through |
| `:app:testDebugUnitTest` with `-PupdateScreenshots` | Take the pictures again after an intended change. Look at every changed one before committing |
| `apps\android\gradlew.bat -p apps\android :app:assembleRelease` | Android release APK, the one for daily use. Same key as the debug build, so either installs over the other and stays paired |
| `adb install -r apps\android\app\build\outputs\apk\release\app-release.apk` | Install it on the USB-connected phone |
| `adb reverse tcp:4181 tcp:4181` | Let a debug build (`:app:assembleDebug`) on the phone reach the dev server: pair it with `http://127.0.0.1:4181` (debug builds only allow plain HTTP to that address) |
| `node deploy/docker/test.ts --image cairn` | Try a Docker image of the server, from its first start to an update, with `--on me@host` on another machine. See `deploy/docker/README.md` |

## Layout

- `packages/shared`: zod schemas and the route registry; `openapi.json` is generated from them
- `apps/server`: Hono API, SQLite via Drizzle, migrations in `drizzle/`
- `apps/web`: the UI (React + Vite), bundled into the Tauri app and served to browsers
- `apps/desktop`: the Tauri 2 shell (`src-tauri/`): window, tray, Credential Manager
- `apps/android`: the Android app (Kotlin + Compose, Gradle). API models are generated from `openapi.json` at build time
- `deploy/`: the installer (`deploy/installer/`), the Docker image (`deploy/docker/`), a Windows service that runs from the source (`deploy/windows/`) and Tailscale setup (`deploy/tailscale.md`)
