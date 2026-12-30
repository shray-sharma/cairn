# Cairn

A personal planner and mood tracker: one system for plans, tasks, mood check-ins, daily basics and break reminders. It has a Windows desktop app (Tauri), an Android app (Kotlin) and a self-hosted TypeScript server. Single user. **`SPEC.md` is the source of truth. Read it before planning any work.** **Visual design (colors, type, spacing, components, notifications, icons) follows `docs/design-system/`**: start with its README.md, then platforms.md. `tokens.json` there is the single source for styling tokens: generate the CSS variables and the Compose theme from it, never hand-copy hex values. SPEC wins on behavior, the design system on look.

## How to work here
- **Build milestones in order** (SPEC §7). Before each milestone, propose a short plan and wait for approval.
- **Keep M1 small.** The project succeeds only if it reaches daily use. Don't build ahead of the current milestone, and don't gold-plate.
- **Disagree early.** If the spec seems wrong or unclear, say so in the plan instead of silently deviating. When a decision changes, propose the SPEC.md edit with the code change.
- **Ask before adding a dependency.** Keep dependencies few and pinned.
- **Check UI changes with the UI tests, not the owner's PC.** `pnpm --filter @cairn/web ui` runs Playwright against a fake API (`apps/web/ui-tests`, part of `pnpm check`; first time: `pnpm --filter @cairn/web ui:install`). Add or extend a test with each UI change. After an intended visual change, run `ui:update`, look at every changed screenshot, and commit them. A route the UI starts calling needs a handler in `mock-api.ts`. The PC is only for what the browser can't show: the tray, popups, window behavior, bindings, and the phone.

## Environment
- **Development and the server are on Windows 11** (PowerShell 7, Git Bash available). Write scripts that work on Windows; don't assume a Unix toolchain beyond what Git Bash provides.
- **Package managers:** pnpm for TypeScript, Cargo for the Tauri side, Gradle (via Android Studio's SDK) for `apps/android`.

## Hard rules
- **Never read, print or commit secrets.** `.env` holds them and is gitignored; `.env.example` lists the names. If you need a value, ask the owner to set it.
- **Never delete or overwrite user data** (the SQLite database, `data/audio/`, backups) in scripts or migrations without an explicit, separate approval.
- **The desktop app must not interfere with games:**
  - no input injection, no reading game memory, no attaching to game processes
  - the keyboard shortcuts stay on in games, but Glance never takes the keyboard from one, and a mouse button's binding unregisters while a game is in the foreground (SPEC 4.9b)
- **Every API payload is defined once,** as a zod schema in `packages/shared` (SPEC §9). No hand-written duplicate types; the Android client is generated from the OpenAPI doc.
- **Every date-dependent rule uses the logical-date helper** (the day ends at 05:00 local). Test the boundary and DST changes.
- **No seed data.** Example names, events or tasks never go in migrations or fixtures that ship.
- **This repo is public.** Nothing about a real person goes into it: no real entries, tasks, calendars, recordings or screenshots, nothing about anyone's health, and no email addresses. Examples and test data are made up. The same goes for commit messages.

## UI copy
Clean, plain, minimal (SPEC §9). Say only what's needed. No filler or encouragement lines, no slang, no exclamation marks, never scolding. Buttons are **Yes** / **No** or a short verb. Confirmations are one word ("Added"), and only where the result isn't already visible: an answered check-in just closes. A message of one sentence has no period ("Couldn't save", "No picks"); two sentences keep theirs, and so do explanations.
