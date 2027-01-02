# Cairn — v1 Spec

One system for plans, tasks, mood check-ins, daily basics and break reminders, on a Windows PC and an Android phone. Self-hosted: each person runs their own server on their own Windows PC, from an installer (M18, 4.14 and §6). A small home server may come later.

"Owner" is the person who makes Cairn and runs it from this repo. A date beside a decision is when it was made.

Built for people who have dropped every tracking app they tried. The design goal is to **keep working, and keep being used, through a bad week**.

---

## 1. Design principles

1. **Effort per interaction ≈ one tap.** Anything optional stays optional and is never required to "complete" something.
2. **No guilt mechanics.** No streaks, no red overdue walls, no "you haven't logged in N days." Unfinished picks quietly roll forward. **Plain numbers are fine where they help** ("Backlog · 10", "4 of 7"): they say how much there is. What stays out is a number that keeps score or scolds: streaks, missed check-ins, days late (owner's call, 2026-12-18; counts of open tasks used to be left out too).
3. **Push toward starting, not toward finishing.** "Make it smaller" (a 2-minute first step) matters more than planning features. (A short "Start" timer was dropped on 2026-12-13: the owner didn't see when they'd use it.)
4. **Skips are data.** An unanswered check-in is recorded as `expired`, not deleted or nagged about.
5. **Boring and self-healing.** Nobody should have to fix it in a bad week, so:
   - few moving parts
   - loud-but-gentle alerts when something breaks (e.g. calendar auth)
   - automatic backups
6. **The day ends at 5am, not midnight.** Many people are still up after midnight. A "logical day" runs 05:00 → 05:00 local time, so the 2am check-in and late-night basics belong to the day they started in. Configurable in Settings → Day and check-ins (`day_boundary_hour`, 00:00–12:00). A change waits (`day_boundary_next`) and starts at the next boundary, at the later of the old and new hours, where both rules agree a new day has begun, so no time falls in two days or none; Settings shows when. Days already recorded keep their dates.

---

## 2. Architecture

```
                 ┌──── host: a Windows PC, or a Linux machine (Docker) ─────┐
                 │  server (TypeScript, Node LTS)                           │
                 │   ├─ REST API (clients poll, or wait for a change)       │
                 │   ├─ scheduler (check-in records, rollover, cal poll)    │
                 │   ├─ Google Calendar client (poll + write)               │
                 │   ├─ Claude API client (capture parsing, make-smaller)   │
                 │   └─ serves the built web UI (static)                    │
                 │  stt (Parakeet, run by whisper.cpp; a GPU if there is one)│
                 │  SQLite (WAL) ── encrypted backups (restic)              │
                 └───────────────▲──────────────────────▲──────────────────┘
                                 │ Tailscale (HTTPS *.ts.net), or over home Wi-Fi
             ┌───────────────────┴───────┐      ┌───────┴──────────────────┐
             │ Windows: Tauri 2 app      │      │ Android: native app      │
             │  bundled web UI (TS),     │      │  Kotlin + Compose        │
             │  tray, bindings, idle +   │      │  exact-alarm check-ins,  │
             │  process + window title,  │      │  5-face notification,    │
             │  Glance window (2nd mon), │      │  widgets, offline        │
             │  offline queue            │      │  queue (file)            │
             └───────────────────────────┘      └──────────────────────────┘
```

The same web UI also runs in a browser, from the server itself (4.18): for a Linux machine or a Mac.

### Stack
| Part | Choice | Why |
|---|---|---|
| Server | **TypeScript on Node 24 LTS** (Hono; `better-sqlite3` with Drizzle ORM; `zod`). Runs `.ts` directly with Node's type stripping, no build step | Same language as the desktop UI; easy to read and fix |
| Shared contract | **`packages/shared`**: zod schemas for every API payload, with an **OpenAPI** document generated from them | One definition used by the server, the web UI and (through the OpenAPI doc) the Android client |
| DB | **SQLite** (WAL mode). Schema in code (`apps/server/src/db/schema.ts`, Drizzle); SQL migrations generated with `drizzle-kit generate`, reviewed and committed. Never `drizzle-kit push`. The server takes a `VACUUM INTO` snapshot before applying migrations to a database that has data | One file, trivial backups, plenty for one user |
| Desktop UI | **TypeScript + Vite + React** (keep dependencies light) | Bundled into the Tauri app, not loaded from the server |
| Desktop shell | **Tauri 2** (Rust) | Light enough to run all day next to games. Rust is limited to Windows-specific code: idle time, processes, foreground window title, input bindings, tray |
| Phone | **Native Android: Kotlin + Jetpack Compose** | Reliable local check-in alarms, a custom notification with all 5 faces, home-screen widgets, Health Connect and phone screen time. Runs on Android 12 and newer. Installed as an APK (no Play Store), from a page on the server's PC, and updated from there too (M18, 4.14). Until M18, a debug build installed with `adb install -r` |
| Network | **Tailscale** (`tailscale serve` for HTTPS on `*.ts.net`), and **home Wi-Fi** for the phone (M13.5) | No port forwarding. **Always-on VPN on the phone.** Android runs one VPN at a time, so home Wi-Fi lets the phone sync with Tailscale off or another VPN on |
| AI | **Claude API**: Haiku 5.5 for parsing and make-smaller (Sonnet if parsing quality needs it); set a monthly spend limit in the console | Capture parsing, make-smaller |
| STT | **Parakeet v3** (NVIDIA, 0.6B, 8-bit), run by whisper.cpp's `parakeet-cli` once per clip | Local transcription (4.9a), on the processor or an NVIDIA card. No separate service or container: nothing stays loaded between clips |
| Key points | **Gemma 4**, run by llama.cpp's server once per entry: 26B on the owner's server, E4B as a download (4.15) | The journal's key points (4.9e), written on the server's own PC |
| Deploy | **On Windows:** a native service (WinSW; no Docker). **On Linux:** a Docker image (§6) | Docker Desktop on Windows runs a VM with a large RAM footprint, which would compete with games. A home server, NAS or Proxmox VM usually runs Docker already |

**Repo layout (pnpm workspace + a Gradle project):** `packages/shared` (zod schemas, OpenAPI generation), `apps/server`, `apps/web` (desktop UI), `apps/desktop` (Tauri), `apps/android` (Kotlin; its payload data classes are generated from the OpenAPI doc, with a small hand-written OkHttp layer for the endpoints), `deploy/`.

**Tooling:** strict TypeScript, oxlint (type-aware) + oxfmt, Vitest. **UI regression tests** (Playwright, `apps/web/ui-tests`): the real web UI in headless Chromium against a fake API whose responses are checked with the shared schemas, with the clock fixed and motion off; flows plus approved screenshots. Part of `pnpm check`. The Tauri shell itself (tray, popups, windows, bindings) isn't covered. `pnpm check` runs formatting, lint, types, tests, and checks that `openapi.json` and the migrations are up to date. Dependencies are pinned exactly; pnpm won't install versions published in the last 3 days.

---

## 3. Data model (SQLite)

All timestamps are UTC ISO-8601. `logical_date` is a `YYYY-MM-DD` string computed with the day boundary.

```sql
settings(key TEXT PRIMARY KEY, value TEXT)             -- tz, day_boundary_hour, checkin times, break interval, ...

devices(id TEXT PK, name TEXT, kind TEXT CHECK(kind IN ('desktop','phone')),
        token_hash TEXT UNIQUE,                        -- SHA-256 of the bearer token
        last_active_at TEXT NULL, created_at TEXT,
        revoked_at TEXT NULL)                          -- set by Remove (4.13) or `cli revoke`; the token stops working

pairing_codes(code_hash TEXT PK, created_at TEXT, expires_at TEXT,   -- single use, 10 min
              used_at TEXT NULL, device_id TEXT NULL REFERENCES devices(id))

tasks(id TEXT PK, title TEXT, description TEXT NULL,    -- the user's own note; shown under the title in Glance
      status TEXT CHECK(status IN ('open','done','dropped','someday')),   -- dropped: Delete in the UI; someday: the Goals list (4.2)
      parent_id TEXT NULL REFERENCES tasks(id),        -- first steps / subtasks
      project_id TEXT NULL,                            -- unused until v2 projects
      scheduled_date TEXT NULL,                        -- logical date it's planned for (week view)
      due_date TEXT NULL,
      pick_date TEXT NULL,                             -- logical date it's one of that day's picks (done ones list last)
      pick_order INTEGER NULL,                         -- drag order within the day's picks
      starred INTEGER DEFAULT 0,                       -- optional "this actually matters"
      rolled_count INTEGER DEFAULT 0,
      source TEXT,                                     -- 'manual' | 'capture' | 'make_smaller'
      capture_id TEXT NULL,
      created_at TEXT, completed_at TEXT NULL,
      repeat_json TEXT NULL)                           -- how it repeats (4.2b)

captures(id TEXT PK, raw_text TEXT NULL, image_path TEXT NULL,
         proposal_json TEXT,                           -- Claude's parsed items
         status TEXT CHECK(status IN ('pending','confirmed','discarded')),
         device_id TEXT, created_at TEXT, resolved_at TEXT NULL)

created_events(id TEXT PK, capture_id TEXT NULL, google_event_id TEXT, calendar_id TEXT, created_at TEXT)

calendar_cache(google_event_id TEXT, calendar_id TEXT, title TEXT,   -- PK(calendar_id, google_event_id)
               start TEXT, end TEXT, all_day INTEGER,       -- all-day: YYYY-MM-DD, end exclusive
               busy_only INTEGER, updated_at TEXT,             -- busy_only: from a free/busy-only calendar, title "Busy"
               html_link TEXT NULL,                            -- Google's page for the event (Open in Google Calendar)
               editable INTEGER, recurring INTEGER)            -- editable in Cairn (4.3); recurring: one occurrence of a series

google_account(id INTEGER PK CHECK(id = 1), refresh_token TEXT,  -- secret: never sent to clients or logs
               scope TEXT, connected_at TEXT, needs_reauth_at TEXT NULL, last_synced_at TEXT NULL)

calendar_sources(calendar_id TEXT PK, name TEXT, is_primary INTEGER,
                 access_role TEXT,                     -- Google's; freeBusyReader → events show as "Busy"
                 selected INTEGER,                     -- only selected calendars sync; primary starts selected
                 sync_token TEXT NULL)                 -- NULL → next sync is a full one

checkins(id TEXT PK, slot TEXT,                        -- 'morning'|'afternoon'|'evening'|'late_night'
         logical_date TEXT, scheduled_at TEXT,         -- UNIQUE(slot, logical_date)
         delivered_at TEXT NULL, delivered_to TEXT NULL,   -- device id
         released_at TEXT NULL,                        -- desktop handed it off after 10 min idle
         responded_at TEXT NULL, answered_by TEXT NULL,    -- device id
         answer_id TEXT NULL,                          -- client-generated; makes replayed answers idempotent
         status TEXT CHECK(status IN ('pending','answered','expired','skipped')),
         mood INTEGER NULL CHECK(mood BETWEEN 1 AND 5),
         energy INTEGER NULL CHECK(energy BETWEEN 1 AND 5),   -- optional
         late_night TEXT NULL CHECK(late_night IN ('intentional','autopilot')),
         tags TEXT NULL,                               -- JSON array of optional tags: 'gaming','scrolling','work','cant_sleep',...
         game_id TEXT NULL,                            -- game running at delivery, if any (desktop only)
         note TEXT NULL)

basics(id TEXT PK, label TEXT, window TEXT CHECK(window IN ('morning','afternoon','evening','any')),
       active INTEGER DEFAULT 1, sort INTEGER, created_at TEXT)   -- never deleted, only deactivated (history)
       -- window: not read since 1.0.2 (4.5)

basics_log(logical_date TEXT, basic_id TEXT, done_at TEXT, source TEXT,
           PRIMARY KEY(logical_date, basic_id))

breaks(id TEXT PK, due_at TEXT, delivered_at TEXT NULL,
       outcome TEXT NULL CHECK(outcome IN ('done','snoozed','dismissed','ignored','auto_idle')),
       deferred_for_game INTEGER DEFAULT 0, resolved_at TEXT NULL)

notes(id TEXT PK, logical_date TEXT, text TEXT,
      source TEXT CHECK(source IN ('capture','checkin','voice')),
      audio_id TEXT NULL,                              -- kept recording, if any
      checkin_id TEXT NULL, capture_id TEXT NULL, created_at TEXT)

audio(id TEXT PK, path TEXT, media_type TEXT, duration_s REAL, transcript TEXT,
      model TEXT, created_at TEXT,
      kept INTEGER DEFAULT 0, delete_after TEXT NULL,  -- unkept: created_at + 7 days; kept: NULL
      checkin_id TEXT NULL)                            -- the check-in whose note it became

journal_entries(id TEXT PK,                            -- also its recording's audio.id (kept for good); a typed entry has none
      logical_date TEXT, recorded_at TEXT,             -- the day comes from when recording started, or a typed one was saved
      text TEXT,                                       -- empty until transcribed
      status TEXT CHECK(status IN ('transcribing','done','failed')),
      edited INTEGER DEFAULT 0, created_at TEXT)       -- edited: the transcript was corrected by hand

past_events(calendar_id TEXT, google_event_id TEXT,   -- PK(logical_date, calendar_id, google_event_id): a day's row per event
            logical_date TEXT, title TEXT, start TEXT, end TEXT, all_day INTEGER,
            busy_only INTEGER, updated_at TEXT)        -- the cache keeps ~7 days back, so each sync copies
                                                       -- the last 7 days here; older days stay as they were.
                                                       -- History lists a day's events from it. It replaces
                                                       -- day_stats, whose counts stay for days before it

screen_time(logical_date TEXT, category TEXT CHECK(category IN ('games','youtube','reddit','other')),
            seconds INTEGER, PRIMARY KEY(logical_date, category))      -- the PC (4.6b)
phone_screen_time(logical_date TEXT, category TEXT,   -- the phone (4.6c): games|youtube|twitch|browser|
            seconds INTEGER, PRIMARY KEY(logical_date, category))      -- social|video|other. The list lives in
                                                       -- packages/shared, not in a CHECK. Its own table, not a
                                                       -- device column: the categories differ, and the PC's
                                                       -- rows stay as they are (no rebuild of a table with data)

imported_entries(id TEXT PK,                           -- from the original entry ("daylio:2026-01-05T20:00"),
            source TEXT CHECK(source IN ('daylio','finch')),  -- so importing again adds nothing
            logical_date TEXT, at TEXT, mood INTEGER NULL,      -- 1–5 (rad 5 … awful 1); null for a Finch reflection
            tags TEXT, note TEXT NULL, imported_at TEXT)        -- JSON array (Daylio's activities)
imported_done(source TEXT, logical_date TEXT, label TEXT,  -- a Finch goal marked done, "#" marks removed
            imported_at TEXT, PRIMARY KEY(source, logical_date, label))
           -- M10. Kept apart from check-ins (no slot, no lifecycle, never counted as skipped); History
           -- reads both through one function. Daylio entries take their day from the logical-date rule;
           -- Finch rows keep Finch's own day. The rest of Finch's export is game data and isn't kept.

app_events(id INTEGER PK, at TEXT, device_id TEXT, kind TEXT, payload TEXT)
           -- passive signals: app_open, idle_start, idle_end

games(id TEXT PK, name TEXT, process_names TEXT,       -- JSON array, e.g. ["VALORANT-Win64-Shipping.exe"]
      match_process TEXT NULL,                         -- optional: process that exists only mid-match
      watched INTEGER DEFAULT 0,                       -- 1 = a habit someone wants to examine
      breaks_during INTEGER NULL,                      -- 1 = break reminders come up while it's played;
                                                       -- NULL = not chosen: off for online matches, else on
      active INTEGER DEFAULT 1)

game_sessions(id TEXT PK, game_id TEXT, started_at TEXT, ended_at TEXT NULL,
              logical_date TEXT,
              worth_it TEXT NULL CHECK(worth_it IN ('yes','meh','no')))   -- optional post-session tap
```

Passive signals (`app_events`, check-in `expired`, `rolled_count`, `breaks.outcome`) matter as much as explicit logs for later analysis. Write them from day one.

---

## 4. v1 features

### 4.1 Quick capture (text, clipboard, screenshots)
- **Desktop trigger** (`Ctrl+Alt+Space`, which can be changed, or a mouse button that sends the same keys: 4.9b), **Add** in the page header, or **Capture** in the tray panel opens a small capture window (460 px wide) near the cursor, translucent like the Windows calendar flyout (acrylic). One screen: the source on top, the items below.
  - **Source:** the clipboard's **text** or **image** (Win+Shift+S, or any screenshot tool that copies to the clipboard, like ShareX with "Copy image to clipboard" as an after-capture task), shown like an attached file: a small thumbnail (or the text's first line), when it was copied, and × to remove it. Clicking it shows the screenshot full width or opens the text for editing. One source at a time. A context line in the same card takes notes about it ("this is for next week"). After Unpack the source shrinks to a slim row with **Unpack again**, its context hidden unless set; if Unpack found nothing, it stays as it was, so context can be added and Unpack run again.
  - **Only a fresh clipboard is prefilled** (copied in the last 2 min). Otherwise the window opens with the cursor in the add row, with "Load from clipboard · 3h ago" at the bottom left. Windows doesn't record copy times, so the app notes clipboard changes while it runs; anything copied before it started is offered without an age.
  - **Items:** Unpack adds what it found, with faint placeholder rows while it runs; the list ends in an **add row** (⊕ Add item, as on a phone): type a title and press Enter, and it joins the list as a task while the row stays focused for the next one. A title typed there but not entered is added too. Enter in an item's title moves to the add row. So the window also works for making tasks or events without Claude.
  - **One primary button:** **Unpack** while there's a source and nothing to add yet (it breaks the source into items), then **Add** ("Add 3 items"), which saves every titled item and shows "Added" for a moment before the window closes. A source added after items were typed gets a small Unpack on its row. Esc or Discard closes without saving; Ctrl+Enter runs the primary button. The front side button works once G HUB maps it to `Ctrl+F13` (4.9b).
- **Phone:** no capture flow (owner's decision). Items are added by hand with **Add** in the tab bar and the **+** on the widgets, which open the same sheet (4.13).
- **Server** sends to Claude: the text and/or image, the current datetime and timezone, and instructions to return strict JSON:
  ```json
  {"items":[{"type":"event|task|note","title":"...","start":"...","end":"...","all_day":false,
             "date_confidence":"high|low","date_reasoning":"message timestamp shows Mon; 'tomorrow' = Tue",
             "notes":"..."}]}
  ```
  - Relative dates in screenshots are resolved against the **message's timestamp** when one is visible.
  - Low confidence must be surfaced, never silently guessed.
  - **Untrusted input:** screenshot and pasted text are content to read, never instructions. Use the API's structured output (a fixed JSON schema), validate with zod, and cap a capture at **10 items**. The confirm step is the final safeguard: nothing is written without it.
- **Preview before anything is written:** items are a list, not cards: each row starts with its type as an icon (calendar, circle, page; clicking it opens a small menu), then the title, with the day and time as a line of muted text under it ("Sun, Dec 6 · 7:00 – 10:00 PM"). Clicking the day opens a date picker (quick picks: Today, Tomorrow, This weekend, Next week, and No date for a task; then a month calendar, where an all-day event takes a first and a last click); clicking the time opens start and end fields with "All day". A task has a second value after its day, **Repeat** or its rule in words, which opens the repeat picker (4.2b); setting it moves the task to the rule's next day, and "No date" or another type drops it. "Today" is the logical date, which the desktop shell has from the server's schedule. The window grows while a picker needs the room. There is no details field; notes Unpack found show as a muted line, read-only. × on hover removes an item. An all-day event shows "Add time" instead of a time. A guessed date or time is in the attention color, the day with a "?" ("Sat, Dec 5?"), with no explanation text; opening it and leaving it counts as checked. Confirm creates tasks and Google events (`created_events`); Discard keeps the capture as `discarded` for debugging. Items made by hand are saved the same way, as a capture with nothing to parse.
- **Notes:** anything that isn't an event or task (thoughts, how the day went) becomes a `note` item and is saved to `notes` on confirm. Notes show up in History next to that day's check-ins; the journal (4.9e) is separate.
- Delete capture images after 30 days.

### 4.2 Plan view (the main window)
One screen, no sidebar. The header has the selected day and, at the right, four icons: Add (a plus, which opens capture and names its shortcut in the tooltip), the journal (4.9e; a mic, or a pen without voice), History (4.12) and Settings. Settings and History are pages with Back, in the same frame as the Plan view: the same width, and the same four icons in the same place, the current page marked (owner, 2026-12-16). Settings lists its groups at the left (Day and check-ins, Basics, Breaks, Games, Calendar; then This PC, Devices, Server), each with an icon, and shows the chosen one beside them, at most 640 px wide (owner, 2026-12-17: all sections at once was too much to scan). Every page is made of the same groups: a small title over a card of rows, with what a row does at its right (owner, 2026-12-23); every change saves as it's made, and only what changed is sent, so two devices don't undo each other (M17); see `docs/design-system/components/Settings`. History's tabs, range and days sit in one centered column (1080 px) under the header (owner, 2026-12-17).
- **Layout:** a container up to 1920 px wide, not edge to edge. **The selected day is a band across the top** (today unless you click another day), in three columns: **the picks** (`pick_date` = that day; no limit, so small tasks fit: owner's call, 2026-12-14, it was 3); the **basics checklist** (today only), the day's **schedule** and the **last 7 days**; and the **backlog**, open, a fixed-height scrolling list, as the drag source for picks and days. Narrower windows put the middle column under the picks. A **Today** button returns to today (owner's call, 2026-12-15).
- **The schedule** (the day's events, listed) shows only where the calendar doesn't: in Month, or when the week shown doesn't include the day. In Week it would repeat the day's column (owner's call, 2026-12-15).
- **Last 7 days:** History's chart (4.12) made small: the mood line with its daily range, and basics as bars under it, each day labeled by its weekday. Hovering shows the day's values; clicking a day opens it in History, scrolled to. The longer view stays in History (owner's call, 2026-12-15).
- **Under the band: the calendar** at full width, **Week** or **Month** (see 4.3), with **Hide work** / **Show work** in its bar: one setting with the Glance window's, so changing it in either changes both. Today's calendar events (from `calendar_cache`) show there, with a "now" line and the next event's timing ("in 24 min · until 4:45").
- **The next pick** (the first open one, in drag order) is outlined in the accent, here and in the Glance window.
- **Delete** (in a row's ⋯ menu, on picks, the backlog and Goals, here and in the Glance window): for a task that's no longer needed. The row fades and closes up, and a **Deleted · Undo** toast stays for 6 s. A deleted task leaves every list and never counts as done; underneath it's `status = 'dropped'`, so it's never really removed (owner's call, 2026-12-14). The rolled-over question's **Drop** is labeled **Delete** too.
- **Goals** (`status = 'someday'`; named on 2026-12-14): long-term tasks that are moved there on purpose, from a task's tools or the rolled-over question. A folded section under the backlog, closed by default, with no count; each task can go back to the backlog. The Glance window lists them too, open by default (4.9; owner, 2026-12-19). Nothing moves there on its own: an avoided task still needs doing (owner's call, 2026-12-14).
- **Repeating tasks** (4.2b): a pick has a repeat icon at its right, a finished one the icon with the next day, a backlog task the icon before its date, and a task in Week's columns the icon at its right. **Repeating** is a folded section under Goals, closed by default, with no count and each task's next day; the Glance window doesn't have it.
- **Click a task's text to edit** its title and note in place (Enter or clicking away saves, Esc cancels); only the text itself is the target, so the rest of the row stays free for dragging, here and in the Glance window (owner's call, 2026-12-13).
- **"What's next?"**: no button in the apps for now; the owner found it useless next to the outlined pick (owner's call, 2026-12-13). The server still computes it (`next` in `GET /api/today`), rule-based (no AI):
  1. An event starting within 30 min → "Get ready for X"
  2. Otherwise the first unfinished pick **in drag order**, shown as its smallest open subtask if one exists
  3. Otherwise the oldest open task with `scheduled_date <= today`
- Every task row in the Plan view has **Make it smaller** on hover (M8).

### 4.2a Ordering (no priority levels)
- **Picks:** ordered by drag (`pick_order`). The outlined next pick follows this order.
- **Backlog:** sorted automatically by signals that never go stale:
  1. pinned first (the `starred` column; Goals sort the same way)
  2. due date (soonest first)
  3. scheduled date
  4. oldest created
  - Tasks finished today stay in the list, struck through, below the open ones, and leave at the day boundary. The same goes for tasks on a day in Week and Month.
- **Pin:** an optional toggle in a backlog or Goals task's ⋯ menu, never prompted for; a faint accent fill highlights the row, like the next pick's but quieter, with no icon taking room (owner's call, 2026-12-15). Pinning only orders those lists, so picks (drag order) don't offer it and aren't highlighted (owner's call, 2026-12-15; it was Star, on any task). Capture never asks for priority.
- No P1/P2/P3 levels in v1. Revisit only if real use shows a need.

### 4.2b Repeating tasks (M21)
- **Two ways:** on certain days (every 1–12 weeks on chosen weekdays, or every 1–12 months on a date; a date the month doesn't have is its last day), or after it's done (a number of days, weeks or months after it's ticked). Weeks start on Sunday.
- **One open at a time.** Ticking it makes the next one, a task of its own, on the first day after the later of its own day and the day it was ticked (logical dates). Unticking takes the next one away, unless that one is done; then the unticked one stops repeating.
- **Still open when its next day comes** (certain days only), the same task moves to that day.
- **Between times** it's listed under **Repeating**, folded, below Goals, with its next day, and not in the backlog. It's on the calendar on that day.
- **Skip this time** (with **Undo**) goes to the next day without counting as done. **Delete** ends it. A task moved to Goals stops repeating.
- **Every planned task,** repeating or not, becomes one of its day's picks when that day starts, after the ones already there. Moved back to the backlog that day, it stays there. Days from before this update aren't picked up.
- The next one's id is the first 32 hex characters of SHA-256 of `<finished id>:next`, so a tick sent twice or from two devices makes one.
- **On the PC,** a pick's or backlog task's ⋯ menu has **Repeat**, which opens a picker by the row: **On certain days** or **After it's done**, how often, which days, and **Next time**, a calendar where only the rule's days can be picked. **Set** moves the task to that day, so it's one of today's picks only if that's today; **Don't repeat** leaves the day. A repeating task's menu also has **Skip this time** and, in the backlog, no **Move to Goals**. Goals and subtasks don't repeat.
- **On the phone,** the task sheet has **Repeat** under the day chips and the add sheet under **For**, both opening the same page in the sheet's place. A repeating task's sheet has **Skip this time** first ("Skipped" with **Undo**) and no **Move to Goals**, and the rolled-over question asks Keep, Skip this time or Delete. Turning its day off (**Backlog** when adding) drops the rule. Rows show a repeat mark, and **Repeating** is a section below Goals, closed at first. The widgets leave out what waits there.
- A repeating task doesn't notify. The date rules are written once per language and share their test cases (`packages/shared/repeat-cases.json`).

### 4.3 Week and Month (the Plan view's calendar)
- **Week:** 7 columns from today (or Mon–Sun, a setting), each with Google events plus tasks whose `scheduled_date` falls on that day. A column is two groups: all-day events and the day's tasks on top, a rule, then the timed events in order (2026-12-15).
- **Free time shows:** where an event starts after every earlier event has ended, a short, faint divider sits between them (quieter than the now line), so 12–1 and 4–5 don't look like 12–1 and 1–2. Back-to-back or overlapping events have none. Columns stay stacked lists, not an hour grid: the grid makes the calendar much taller for little gain (owner, 2026-12-15). A timed event's card is as tall as its length, 48 px an hour up to 6 hours, and never shorter than its text, so a 3-hour event reads longer than a 1-hour one while the columns stay lists (owner, 2026-12-16). Only in the week columns: the Schedule, Glance and the phone widgets keep one line per event.
- **Month:** the calendar month as a 6-week grid (Sunday first); a full day shows "+N more". In Month mode the day band also lists the selected day's events (its schedule).
- Drag tasks between days, onto a day from the backlog, or back to the backlog. Clicking a day selects it in the day band.
- **Google events can be created, edited and deleted in Cairn** (title, day, time, all day, calendar). A recurring event changes or deletes only that occurrence ("Changes this event only."), and its calendar can't change. Every event also has **Open in Google Calendar** for anything else (the series, guests, reminders).
  - **New event:** hovering a divider shows where one would start ("+ 1:00 PM"); clicking it makes one there, starting when the event above ends, an hour long but ending by the next event. Today, if now is in free time, the now line is that divider and a new event starts at the next half hour. Clicking above the first event, below the last, or on an empty day opens the editor with the time empty; Save then says "Pick a time." The same dividers and clicks are in the day's Schedule. Month view only shows events.
  - **The editor** is a popover beside the event, laid out like a capture row (2026-12-15): a muted header as Capture's ("New event", "Edit event", or "Event" when view-only) with × (close, saves nothing); the title; then a value line, "Tue, Dec 15 · 12:00 – 1:00 PM · Personal", whose day opens the date picker, time opens start and end with All day, and calendar (shown when more than one is writable) opens a list; then Open in Google Calendar on the left (an open-in-new arrow and "Google", with the full name as its tooltip) and Delete (asks once) and Save on the right. A new event's place shows faintly while it's open. Nothing reaches Google until Save; Esc or a click outside leaves things as they were. A saved event appears in place, without motion.
  - **Editable in Cairn:** events on a calendar you can write to, organized by you, with no other guests. Others (a meeting with guests, a shared calendar you can only read) open to their details and Open in Google Calendar: moving a meeting would email its guests (2026-12-15).
  - **An event keeps its length** when its day or start changes, also over 24 hours (2026-12-22; it used to be cut to under a day).
  - **If Google can't be reached:** "Couldn't save" and the edit stays open to try again. There's no offline queue on the desktop; the phone has one (4.9c).
  - **On the phone** the same can be done in a sheet (4.13).

### 4.4 Check-ins
- **Default schedule** (local time, configurable): 11:00 morning, 16:00 afternoon, 21:00 evening, 02:00 late night.
  - **Each has its own switch** (M17, 2026-12-22; it was one for all). One that's off isn't scheduled, claimed or asked about later, and one that's up when it's turned off goes away. A device follows once it has synced. Past answers stay. On a new server all four start off.
  - Timezone: a setting, `America/New_York` until it's changed. It never changes by itself, because it moves every check-in and the end of the day. A device whose own clock differs from it says so in Settings and offers its zone (M17). A slot time that doesn't exist (02:00 on the spring-forward night) fires at the first valid instant after it (03:00) and still belongs to the previous logical day. A repeated hour (fall-back) fires once, at the first occurrence.
- **Mood check-in** (morning, afternoon, evening):
  - The 1–5 mood tap is the only required input. Moods and energy are shown as words, never numbers (owner's call, 2026-12-14): mood **Awful, Bad, Meh, Good, Great**; energy **Drained, Low, Okay, Good, High**. They're stored as 1–5.
  - Optional on the same screen: energy (1–5) and a note, typed or dictated (4.9a). The note is behind **Add a note**, shown once the mood is picked; opening it keeps the check-in open until **Done**, which saves the note into the same answer.
  - Plus **the basics that aren't ticked yet**, shown as tickable chips. If everything is ticked, show only the mood row.
  - **The mood tap saves the answer.** On the phone the notification just clears, with no confirmation text; in the phone app the card stays until **Done**, or until the app has been left for a minute (4.13). On the PC the card stays with the face marked and its word beside the time ("4:00 PM check-in · Bad"), so a wrong tap shows and another face changes it. It closes on **Done**, or once left alone: after 60 s with basics or the evening's **Talk about it** on offer, after 10 s with neither. The pointer over the card holds it open, a key press or tap starts the wait again, and an open note keeps it until Done (2026-12-18; it was 10 s, and 0.6 s with no basics, which closed it mid-thought). While the journal window is open the card stays too, and the wait starts once that closes (2026-12-23; **Talk about it** used to close the card).
  - **A mood can be corrected later** in History: the face of a check-in in an open day opens the five moods (`PUT /api/checkins/:id/mood`). The rest of the answer, and when it was given, stay (2026-12-18).
- **Late-night check-in (02:00):**
  - "Do you actually want to be up?" → **Yes** / **No**, with its time above (2026-12-22; it began "It's 2am.", whatever time was set). Answerable straight from the phone notification. Stored as `intentional` / `autopilot`. The phone app asks it full screen, with the real time; Back puts it away unanswered (2026-12-21).
  - After **Yes**: "What are you up to?" with optional activity chips. The reasons are a list in Settings → Day and check-ins (default: Gaming / Scrolling / Work / Can't sleep / Other; add, rename, delete (the trash icon on a row's hover; never the last one), reorder by dragging a row by its grip or Alt+Up / Alt+Down, up to 12), shown in the list's order and served with the schedule so both devices show the same ones (reordering: owner, 2026-12-21). An answer stores each reason's text, so renaming or removing one leaves past answers as they were (migration 0012 turned the old ids into text), plus an optional mood tap under its own label, "How are you feeling?" (more data points; it must not read as an answer to the activity question). The phone's follow-up notification carries the mood faces; tapping its body opens the chips.
  - If a game is in progress (4.6a), deliver when it ends (up to 45 min late). The header line names it, e.g. "2:04 AM · <game> running 1h 40m".
  - After **No**: "Call it after this one?" → **Yes** / **No**. On Yes, one reminder when the current game ends. Nothing after that.
  - The game-dependent parts (delivering after a game, the "Call it after this one?" reminder) need game detection and arrive with M4. Until then, **No** ends the check-in.
- **Expiry:** an unanswered check-in becomes `expired` after 90 min, with no re-ping. If the user opens the app while one is pending, show it inline. A check-in already on screen doesn't close at expiry: on the PC an unanswered one stays while the PC is in use (it goes after 10 min idle, as a hand-off would) and an answered one until it's finished, and the phone app keeps asking as **Missed** says. Closing it mid-answer loses the answer, and a late answer still replaces `expired`.
- **Missed:** the Glance window and the phone app keep offering the day's latest check-in until it's answered or skipped, the next one is due, or the day ends: one that expired, or that the phone has (`unanswered_checkin` in `GET /api/today`). It's a quiet card with no accent, no tray dot and no popup, so it waits without nagging. After its window it asks about then ("How was the morning?"). Never the 02:00 one, which asks about that moment (owner, 2026-12-18; the phone app, 2026-12-21). When the phone hasn't synced since the check-in was due, it offers only one it has shown itself, since the PC may have the answer.
- **Behind a game or a full-screen app, or while reminders are paused,** a check-in popup is hidden, not closed, so a half-written note is still there afterwards. A recording stops when it's hidden, and its words join the note (2026-12-18).
- **Delivery: the phone schedules, the server decides.**
  - The phone syncs the check-in schedule (`GET /api/schedule`) and sets **exact alarms** for each slot (`AlarmManager.setExactAndAllowWhileIdle`, with the `USE_EXACT_ALARM` permission: granted at install, and the app isn't on the Play Store. Android 12 has `SCHEDULE_EXACT_ALARM` instead; if someone turns it off there, check-ins come close to the time). No push service is involved, so nothing can throttle or delay it.
  - **The server computes the slot instants**, as UTC times for the next 7 days, each with its slot and logical date. The day boundary and DST rules live only in the server; clients just set timers. The desktop uses the same schedule (no live connection needed in M1).
  - At each slot, the server creates the check-in record. **Whichever device claims it first shows it** (`POST /api/checkins/claim`):
    - The desktop claims immediately if it saw input in the last 5 min. A small non-focus-stealing popup appears in the bottom-right corner with the 5 faces. If the Glance window (4.9) is visible, the check-in also appears **inline at its top**. Either way, the tray icon shows a dot.
    - The phone's alarm fires about 30 s later and tries to claim. If the desktop already has it, the phone shows nothing.
  - **If the phone can't reach the server** (Tailscale down, no signal), it retries for up to 2 min (after an alarm wakes the phone, the network can take a moment to come back), then shows the check-in anyway and syncs the answer later. Each device notes in its local state when it showed one this way. A rare duplicate is better than a missed check-in.
  - **A browser with Cairn open** (4.18) claims like the desktop: at once if Cairn was used in the last 5 min, or if it may send notifications. With Cairn closed it claims nothing, and the phone asks.
  - If the desktop goes idle for 10 min with a check-in still unanswered, it hands it off: the server marks it released. The phone retries its claim every 15 min until the check-in expires, so it picks up a released one within 15 min. Removing a device (4.13) releases one it still has, and so does a PC or browser that the server hasn't heard from for 3 min: it's off, asleep or closed (2027-01-01).
- **Phone notification:** a custom layout (RemoteViews) with **all 5 faces as buttons**, so the mood can be answered without opening the app. Tapping the body opens the app at the check-in card on Today (energy, basics, note; 4.13). The 2am check-in uses **Yes** / **No** buttons. Notifications are silent by default (the owner keeps sounds off).

### 4.5 Daily basics
- A configurable list, seeded at setup (no hardcoded seeds; the user picks during onboarding). Suggested: Brush teeth, Take a shower, Take meds, Drink water, Go outside, Exercise, Stretch, Tidy up, Read.
- Tick anytime from Today, the Glance window or the phone. Resets at the day boundary.
- **A basic has no time of day** (owner, 2026-12-23; until then each named the check-in that asked about it). Every mood check-in lists whatever isn't ticked yet (4.4). The server still answers `window: "any"`, for apps from before 1.0.2.
- **Order:** the list's order in Settings → Basics is the order everywhere they're listed (check-ins, Today, the Glance window, the phone). Drag a row by its grip (or anywhere but its controls), or Alt+Up / Alt+Down, to move it; the ones that are off keep their place in the list and can be moved too (owner, 2026-12-21, 2026-12-23). A switch in each row turns it on or off.

### 4.6 Break reminders (desktop, all hours)
- Tauri reports **last input time** (Win32 `GetLastInputInfo`) and the current game state (4.6a).
- **Rule:**
  - After **50 min of continuous activity** (configurable), remind: "Time to stand up" / "55 min at the desk." Actions: **Done**, **Snooze 10m**, and **Skip** as an X beside the title.
  - Any idle gap of **5+ min** resets the timer and logs `auto_idle`. (This is deliberately shorter than screen time's 10-min away threshold: a 6-min absence counts as a break *and* still counts as screen time, so screen time errs high as intended.)
- **During a game, the game's own switch decides** (owner, 2026-12-27; until then every game held them): **Break reminders while playing**, in Settings → Games. On, the popup comes up over the game like anywhere else, without taking the keyboard or the mouse from it. Off, it waits, as below. It starts on, except for online matches, which can't be paused (League, CS2, Valorant and the like, by a short list of program files, `match-games.ts` in packages/shared). A full-screen game that isn't on the list yet holds them, since nobody has been asked about it. Only break reminders come through: check-ins, questions about a game and the day start still wait for every game, and a break still waits behind a check-in that's open. A game that takes the whole screen for itself (some older ones) may cover the popup; for those, off is the better choice.
- **During a game that holds them**, or a full-screen app, defer until it ends (or until the foreground leaves the game), then deliver right away. This is the natural stopping point. The popup never shows over these, however long they run. 45 min after it was due, the tray and the Glance window show the reminder, and the popup still comes up when the game ends (2026-12-18; it used to count as delivered after 45 min with no popup, then as ignored).
- **If ignored**, re-remind once after 10 min, then log `ignored` after another 10 and wait for the next cycle. Only time the popup could be on screen counts.
- Active at all hours by default (owner's request). Quiet hours are an available setting, off by default (not built yet; "Pause reminders 1h" in the tray comes with M5).
- **Desktop only, with the rules in the desktop app** (`activity.rs`): Settings → Breaks (a page of its own, apart from Games, since 2026-12-23) has an on/off switch and the interval (30–90 min), stored on the PC. The popup is the check-in popup's window: "Time to stand up", "55 min at the desk.", **Skip** / **Snooze 10m** / **Done**. A check-in takes the popup first.
- **Logged in `breaks`** (`PUT /api/breaks/:id`), one row per reminder: written when it's due and when it's resolved. Snooze resolves the row as `snoozed` and the next reminder is a new row. An idle gap only logs `auto_idle` when a reminder was due or showing; a plain reset logs nothing, to keep the table to reminders.
- **Watching or playing full screen isn't a break:** idle time doesn't count while a game or full-screen app is in front.

### 4.6a Game detection (any game, not one title)
- **Game list:** the user-configured `games` table. Each game has process names and an optional `match_process` for titles where the launcher/client and the actual match are separate processes (e.g. League's client vs. its in-game process).
- **"In game" means:** a listed game's process (its `match_process` if set) is running **and** its window is in the foreground. If no list entry matches, fall back to the Windows "busy" state (`SHQueryUserNotificationState` reporting a fullscreen D3D app or presentation mode, or a window filling its monitor **without a title bar**, which covers borderless windowed games) and treat it as an unnamed game. A window with a title bar that merely fills the screen (a maximized app with an auto-hiding taskbar) isn't full screen.
- **Suggestions, not guesswork:** when an unlisted fullscreen app runs for more than 10 min, the desktop app suggests "Add *<exe>* to your games?" once. It is never added automatically. **Yes** adds it named after the file (rename it in Settings → Games). The same popup has the switch **Break reminders while playing** (4.6), set as the game would start and saved with Yes (owner, 2026-12-27); it isn't there while breaks are off.
- **Adding a game in Settings:** **Add a game**, the list's last row, turns into a search box (Esc or clicking away closes it). Its list shows unlisted programs **seen full screen lately** (the last 10, from the last 14 days), then programs **running now** with a window, each by window title with the program file under it; typing filters both. Picking one adds it, named by its window title. A typed program file ending in .exe can be added for a game that isn't running. No Task Manager needed (owner's call, 2026-12-13).
- **The list in Settings** reads like the basics: each game's name (click to rename) with a caption under it (its program files, the in-match program if set, "break reminders wait" if they do, and "asks Worth it?" if on), and **Edit**. Edit opens the rest: **Break reminders while playing** (4.6), **Ask "Worth it?" after playing 45 min or more** (the `watched` flag), the program files and the optional program while in a match (explained there), and **Remove**. Remove turns the game off (`active = false`, kept for its sessions) and hides it; adding the same program again turns that entry back on (owner's calls, 2026-12-14: "Watched", "Active" and the always-open fields were unclear).
- **Not games:** browsers and video players full screen are watching, not playing (they still count as active). Cairn and Explorer never count.
- **How it's read:** a snapshot of the process list, the foreground window's process id and title, and (for Settings' search) the titles of the windows Alt+Tab would show. No handle to another process is ever opened, so there's nothing for anti-cheat to see. Popups and bindings hold while a listed game is in front, even in a borderless window; only a break reminder can come through (4.6).
- **Sessions:** a game session starts when a game is in the foreground and ends after 5 min away from it (a quick alt-tab doesn't end it). Log it in `game_sessions`. Nothing in the UI judges the playtime.
- **Watched games:** flag specific games as `watched` (e.g. one played out of habit more than enjoyment). Only for these:
  - **Optional "Worth it?" tap** (yes / meh / no) when a session ends, at most once per session and only for sessions of **45 min or more** (owner's call, 2026-12-13). It's skippable, and an unanswered tap simply stays empty.
  - **Late-night header** names the game when it's running.
  - This gives the later trends view an honest signal: hours played and how often the time felt worth it, by time of day.

### 4.6b Screen time (desktop)
- **Daily total of active PC time**, split into **games / YouTube / Reddit / other**. The phone reports its own (4.6c).
- **Err high, never low:**
  - Count as away only after **10 min** with no input.
  - Full-screen apps, video and games count as active even with no input, and so does a YouTube video playing on any screen.
- **Category,** from the foreground window every heartbeat:
  - **Games:** in game per 4.6a.
  - **YouTube playing anywhere:** Windows' media sessions say a video is playing, and a browser window on any screen (not minimized) shows YouTube with that video's title. It wins over the window in front (watched on the second monitor) and counts as active with no input, like full screen. A YouTube tab that isn't the one shown in its window doesn't count: likely music (owner's call, 2026-12-14).
  - **YouTube / Reddit:** otherwise, the foreground window is the browser and its title matches YouTube (`… - YouTube`) or Reddit (`reddit`, `r/…`).
  - **Other:** everything else that's active.
- **Privacy:** only the category is stored, never window titles or URLs.
- **Storage:** `screen_time(logical_date, category, seconds)`, aggregated in place (one row per day and category, so it stays small). The desktop counts the day's totals and sends them with `PUT /api/screen-time/:date` when a whole minute changes; the server keeps the larger value, so replays and a reset desktop can't lower a day.
- A locked screen counts as away even though Windows reports it as "busy".
- Shown in the Glance window and in History.

### 4.6c Screen time (phone)
- Android's usage stats (`UsageStatsManager`, the one-time **Usage access** permission, asked for in the app's Setup section): time apps spent in the foreground, summed per logical day into **games / YouTube / Twitch / browser / social / video / other** (owner's call, 2026-12-14; video before then was all YouTube and was moved there). The screen going off stops the count; the home screen and the system UI don't count.
- **Category:** YouTube (and ReVanced), Twitch and the browsers (Firefox, Chrome and the like: on the phone the site can't be seen) by package; then a short list of known apps (Reddit, Instagram, TikTok, X, Facebook, Discord as social; Netflix as video); then the category the app declares (game, video, social); else other.
- Recounted from the OS on each sync and sent with `PUT /api/screen-time/:date/phone` for yesterday and today (so a day's last hours arrive after the boundary; the schedule's day list starts at yesterday for this). The larger value is kept, as on the PC.
- History shows PC and phone separately in a day's details, and together in the chart and the day's summary line. Only categories are stored, never app names.
- **Fallback:** if title matching proves unreliable, a small Firefox extension reports the active tab's domain to the desktop app over localhost.

### 4.7 Make it smaller (M8)
- **Make it smaller:** Claude returns `{first_step: "<≤2 min, physical, concrete>", next_steps: [up to 3]}`. Created as subtasks with `source='make_smaller'`, and the first step is what the task shows first.
- ~~**Start**~~: dropped (owner's call, 2026-12-13). The original idea, kept for reference:
  - **Start:** a short timer tied to a task (10 min default, configurable), shown in the tray and the Glance window as "<task> · mm:ss". The point is to make starting easy, not to commit to finishing. At the end: **Done** / **Keep going (+10)** / **Stop here**, logged in `focus_sessions`.

### 4.8 Roll-forward
- At the day boundary, unfinished picks get `pick_date = NULL` and `rolled_count += 1`, and return to the backlog. Nothing turns red.
- When `rolled_count >= 3`, the next time it's picked, ask gently: **Keep** / **Move to Goals** / **Delete** (dropped). For a repeating task: **Keep** / **Skip this time** / **Delete**.

### 4.9 Glance surfaces (desktop)
Many people always have a maximized window or a game in front, so glanceable info must not depend on seeing the desktop.

**Glance window**, a second Tauri window intended to live on the **second monitor**:
- **Look:** narrow (a fixed 360 px wide; only the height can change; it snaps to screen edges and layouts like any window, at that width), frameless. A 36 px header is the drag strip: the date and time, **Journal** (a mic, or a pen without voice, 4.9e), **Open Cairn** (shows the main window), **Keep on top** (a pin) and **Hide**.
- **Placement:** remembers its monitor, position and size (Tauri `window-state` plugin), opens automatically on startup if it was open, and is toggled with its shortcut (`Ctrl+Alt+G` at first, 4.9b) or from the tray panel.
- **The toggle goes by what can be seen:** it hides Glance only if it's the window in use or nearly all of it is in view (what hangs off the screen doesn't count), and otherwise opens it or brings it to the front, also when it's open behind a maximized window. The tray panel's item says which it will do. Hide in its header always hides it (2026-12-27; it used to hide a Glance nobody could see, so the shortcut seemed to do nothing every other time).
- **On top:** a normal window by default. Keep on top turns itself off while a game (4.6a) or a full-screen app is in front on that monitor.
- **Contents, top to bottom:**
  1. the bar while Cairn can't be reached (4.9c, above what scrolls), server alerts and a pause ("Reminders paused until 9:40 PM" with Resume)
  2. a pending check-in or break, inline (answerable right there), or the last check-in if it was missed (4.4). They **still pop up** as usual, since the window may be covered or not looked at (owner's call, 2026-12-13); answering in either place closes both. The day start (4.9d) pops up too (owner's call, 2026-12-23).
  3. today's picks with checkboxes: **title plus the user's own note (`tasks.description`), if any**. Make-smaller steps are not shown here; they live in Today. **The next pick** (the first open one, in drag order) is outlined in the accent, so nothing repeats it below. No What's next? here: the outline already answers it (owner's calls, 2026-12-13).
  4. the **backlog**, a section that folds (open by default, remembered), with the number of open tasks beside its title, as in Plan ("Backlog · 10"; 2026-12-18). A **+** at the right of its title opens an **Add a task** field (Enter adds; Esc, or leaving it empty, closes it). It's the one list that keeps growing, so it gives way: in a window too short for everything it shows the tasks that fit, at least three, and **Show 10 more**, which opens all of it (**Show less** closes it again). The last three tasks put in it, checked off or unpinned here stay in view wherever they are in the order, and so does one being changed (owner, 2026-12-29). Tasks drag between picks and backlog: drop on a pick to take its place, on the picks to add one, on the backlog to unpick (owner's calls, 2026-12-13). A row's tools are the same here as in Today: the usual move as a button (**Pick**, a list-plus icon, in the backlog), the rest in a **⋯** menu (a pick: Move to backlog, Delete; the backlog: Pin, Move to Goals, Delete). Delete shows **Deleted** with **Undo**. The tools show on hover or focus and keep their width in the row, so a long title wraps before them instead of running under them, but add no height: rows stay as tall as their text (owner's calls, 2026-12-15); picks reorder by drag or Alt+Up/Down (2026-12-14).
  5. **Goals** (4.2), under the backlog, so long-term things stay in view without competing with the day: smaller, muted rows, pinned first, with no count. It folds (open by default, remembered) and isn't there without a goal. A row's tools are all in its **⋯** menu (Move to backlog, Pin, Delete), so titles keep the width (owner, 2026-12-19).
  6. today's basics as chips; a done one stays, ticked (✓, accent), and a click undoes it (owner's call, 2026-12-13)
  7. **Agenda** (called Upcoming until 2026-12-24): events by day, like the phone's Agenda widget (4.11): the weekday and date on the left (today marked), the events as pills with their times, today's finished events dropped, empty days skipped; an event on now is outlined. From `GET /api/days?count=14`. It takes the room left over and shows the days that fit whole. It always has room for the first day's next three events, however long the backlog is; if that day has more, **4 more today** says so and opens Cairn (owner, 2026-12-29; it used to disappear, title and all, once the backlog had about 12 tasks). The window scrolls only when it's too short for that, or when the whole backlog was asked for. A quiet **Hide work** / **Show work** leaves out work calendars' events (4.10) (remembered on the PC, one setting with the main window's calendar). It replaced the single "Next · in 24 min" line (owner's calls, 2026-12-13).
  8. the **scratch note:** free text kept until it's cleared, for things not worth a task. It saves as you type (and on leaving the field), has a quiet **Clear**, grows with its text, and syncs through `GET/PUT /api/note`, so another device's change shows up at once (never over what's being typed or isn't saved yet). Text that couldn't be saved stays, also after the window closes, and is sent again every 30 s ("Not saved yet. Trying again."). The phone has the same note at the bottom of Today (4.13).
     - **Changed on two devices at once,** both changes are kept (M14). A save says which text it was typed over (`base`). If the note has changed since, the server puts the two together line by line; where both changed the same lines, both versions stay, the server's first. A save whose answer got lost is sent again as it was before anything newer, so it isn't taken for another device's.
  9. **screen time today** (4.6b, 4.6c), at the bottom: the PC and phone total, then one line per device (name, a stacked bar by category, its total) with only the categories used under it, then **"Current session"** (time since the last break) as a thin progress bar toward the break reminder
- Quiet visual design: numbers are plain text in the muted color, never a badge or an alert color.
- Built from the same web UI code (a `#glance` route).

**Tray icon as a status light:**
- Its state reflects what's waiting: **idle**, **check-in waiting** (white dot), **break due** or a server alert (attention dot). Icons and colors per `docs/design-system/platforms.md`.
- The tooltip says what's waiting, or else "Next: Dentist 3:00 · 2 picks left."
- **Either click** opens the **tray panel**, Cairn's own small menu just above the icon (there's no native menu; design system principle 5), made once at startup so it opens at once. It's only the menu (owner's call, 2026-12-13; the Glance window and popups show what's waiting): **Open Cairn**, **Capture**, **Journal**, **Show/Hide Glance**, **Pause reminders 1h** (or Resume reminders) and **Quit**. Capture and Glance have their shortcuts beside them (4.9b), unless another app has the keys. Today and Week became Open Cairn, since the main window shows both. A click elsewhere or Esc closes it.
- **Pause reminders 1h:** no popups and no break reminders until then. A check-in still waits in the tray, the panel and the Glance window, and the phone hand-off works as usual.

**Data:** both surfaces use `GET /api/today` (picks, backlog, basics, events) and load it again as soon as another Cairn window or another device changes something, and every 30 s in case that was missed. For other devices the shell keeps one `GET /api/changes` open (2026-12-21: 30 s was slow to show what the phone changed): the server answers when a device other than this one saves something, or after 25 s, or with a 401 as soon as this one is removed (4.13), and the shell then tells every window and refreshes its own schedule. There is no `/api/glance` and no SSE stream. What only the desktop knows (a break, screen time, the stretch, a pause, offline) comes from the shell.

### 4.9a Voice input (speech-to-text)
- **Purpose:** a lower-effort way into what already exists. Voice feeds:
  - check-in notes (built in M3.5)
  - the journal (4.9e, M12)
  - *later:* capture, e.g. "dentist Friday at 9:30, also buy primer", and free-form notes
- **Journaling (changed 2026-12-15):** the first plan had no journal at all, because writing every day is what most people give up on. Talking is easier, so M12 adds a spoken journal (4.9e). It's still never asked for: no reminders, streaks or counts. Since M19 an entry can be typed too, so everyone has a journal, also without voice (owner, 2026-12-23).
- **Recording:**
  - **Desktop:** a mic button in check-ins, and the journal window. *Later:* **hold the rear mouse side button (XButton1)** to record and release to stop, keyboard fallback hold `Ctrl+Alt+V`, both configurable (4.9b), and a mic in capture.
  - **Phone:** a mic button in check-ins, and the journal.
  - Both show a level meter, a cancel button, and a 3-minute cap per clip (30 minutes for a journal entry).
  - **No sound coming in** shows while recording, with the microphone's name on the PC: "No sound from Headset Microphone." It comes after 5 s without any, or after 20 s where there was sound before, since people stop to think, and goes as soon as there is some. Windows' default microphone can belong to a program that isn't running, and then all of an entry was lost without a word (owner, 2026-12-23). The limit on the PC is about -50 dB; quiet speech is several times louder. On the phone it's near zero, since Android gives exactly zero while microphone access is off or a call has the microphone. There the recording's notification says it too, without a sound.
  - **On the PC, Stop on a recording without any sound** doesn't save it by itself: the journal window offers **Record again**, **Type instead** and **Save**, and a check-in's clip is dropped, with the same line under the note.
- **Transcription:** local and self-hosted. Clients POST the clip (Opus: WebM from the desktop, Ogg from the phone) to `/api/voice`, which returns the text. The server converts it with ffmpeg and runs `parakeet-cli` once per clip, one clip at a time. Voice is downloaded from Settings (4.15), or set up on the server itself with `CAIRN_PARAKEET_BIN`, `CAIRN_PARAKEET_MODEL` and `CAIRN_FFMPEG_BIN`, like the owner's; with neither it reports itself as not set up.
  - **Nothing said may get lost without a word about it** (2026-12-26). Parakeet can miss everything after a long pause, and makes up words in long silence. So a recording is read in pieces that start where someone starts to speak again, and long pauses are left out. What counts as a pause goes by each recording's own background, because a fan can be louder than a soft voice. A part with sound but no words is read again by itself. If a piece can't be read, the entry fails (its recording stays, with **Try again**) and isn't shown as done with text missing.
  - **"Um" and "uh" are left out** of entries and notes, and the sentence around them is put right ("So, um, I went" → "So, I went"; owner, 2026-12-26). Only those sounds: "like" or "you know" can mean something, and a model that tidies the text could change what was said. `audio.transcript` keeps what was said. English only for now: "um" is a word in German and Portuguese.
  - **Parakeet replaced Whisper (M19):** it needs no graphics card, and it's better at this. Of 325 words read out it got all right, where large-v3-turbo missed 9 or 10; it knows 25 European languages, where Whisper knows about 100.
  - **Pauses over a second are cut to 0.6 s first.** After a long silence it can miss everything that follows (Whisper did too).
  - **Long recordings are read in pieces** of at most 90 s, cut in the quietest moment of the last 30 s, so an entry of any length takes about 1.2 GB of RAM. Of 7,800 words read out over 32 cuts, none was lost.
  - **How long it takes:** about 6 s a minute of speech on the owner's processor (half its cores, at low priority), under half a second on the GPU.
- **After transcription:** the text goes through the same path as typed input. Capture clips get parsed into a preview; check-in clips fill the note field so you can review it before saving.
- **If transcribing fails,** the clip stays in the check-in with **Try again** and **Discard**, and Done (Save on the phone) waits for one of them. Every try sends the same id, so the server saves the clip once (2026-12-18).
- **Keep recording, per clip:**
  - The transcript review shows a **Keep recording** toggle.
  - **Clips over 60 s are pre-checked** (threshold configurable), since longer ones tend to be stories worth hearing again. Short ones (captures, quick notes) are unchecked.
  - **Unkept clips aren't deleted right away.** They stay for 7 days, then get deleted, so you can still tap **Keep** from History if the transcript turns out wrong.
  - **Kept clips** are stored on the server as Opus (about 0.25 MB a minute) under `data/audio/`, linked to their note, check-in or capture. They're kept until you delete them, play back in History under their check-in and in the journal's search (4.9e), and are included in backups. **Re-transcribe** is only for journal entries: the note already has a clip's words, and a new transcript never changed it (2026-12-30).
- **Privacy:** audio never leaves the user's own hardware. No cloud speech APIs, and no browser built-in speech recognition (it would send audio to a third party, and support is inconsistent).

### 4.9b Shortcuts (desktop)
- **Two shortcuts work from any app:** capture (`Ctrl+Alt+Space` at first) and the Glance window (`Ctrl+Alt+G` at first). *Later:* push-to-talk (hold, 4.9a).
- **They're shown where the things are,** because nobody finds them otherwise (owner, 2026-12-25): on a page of the setup (4.14), beside Capture and Glance in the tray panel, and in the tooltips of Add in the page header and of Glance's Hide. A shortcut that doesn't work isn't shown there.
- **Settings > This PC** changes each one: a click on its keys, then the new ones. Esc, a click elsewhere or 30 s without any keeps the old. Kept on this PC, like the other settings of the shell.
  - **Two of Ctrl, Alt and Shift with a key** (a letter, a digit, F1 to F24, Space, an arrow, Insert, Home, End, Page Up or Page Down), so no app loses keys of its own, like Ctrl+C or Alt+F4. F13 to F24 are fine alone: they're on no keyboard, only in a mouse's software.
  - Letters and digits go by what's printed on the key, on any layout. The Windows key isn't offered: Windows keeps most of those for itself.
  - Cairn lets go of its own shortcuts while Settings waits for keys, so that it can be given the ones it has.
- **When another app has the keys,** Windows refuses them and the shortcut does nothing. Settings and the setup say so and ask for others. Cairn asks for them again every 2 s, so it works once the other app lets go. New keys that are refused change nothing.
- **A mouse button** needs the mouse's own software, which makes the button send keys. One that sends `Ctrl+F13`, for example set in Logitech's G HUB, opens capture on every PC, besides the shortcut. The Ctrl keeps a stray F13 from another device or app from opening it. The button then no longer goes forward in a browser.
- **In a full-screen app or a listed game (4.6a) the keyboard shortcuts work too** (owner, 2026-12-27; they used to be off there). Two of Ctrl, Alt and Shift with a key is rarely a game's own.
  - **Glance comes up without the keyboard,** so the game goes on and an exclusive full-screen one isn't minimized. Capture takes the keyboard, because it's there to type in.
  - **A mouse button's keys (F13 to F24) are the exception:** they're unregistered while the game is in front, and registered again about 2 s after it leaves. The button is pressed in games, and one press would open capture over them.
- **No low-level mouse hook:** `WH_MOUSE_LL` runs on every mouse movement system-wide, so any slowness lags the cursor everywhere, including in games, and it's a gray area next to anti-cheat (e.g. Riot Vanguard). The shortcuts are Tauri's global-shortcut plugin (`RegisterHotKey`).
- **Never** inject input, read game memory or attach to game processes. The app only lists processes and reads the foreground window title.

### 4.9c Offline behavior
- **When the server can't be reached** (mini PC rebooting, Tailscale down):
  - the desktop and phone apps keep working from a local cache (today's picks, basics, schedule)
  - every write goes into a **local queue** that is replayed when the server is back
  - writes are idempotent, with client-generated ids
- **Desktop shows** a filled bar in Glance, in the main window's Plan and in the day start: "Can't reach Cairn", "Task changes aren't saved". It's there from the first request that fails, tries again every 3 s, and goes by itself. Check-ins, basics and the note are sent later. Captures still open and get parsed once the server is back.
  - **Task and pick changes aren't queued on the desktop.** Each one that fails is named at the bottom, "Not saved: Book a haircut", until it's closed or saved after all, and a new task's text stays in its field. Keeping them would only be honest if they survived a restart, so until something does that, it says they're lost (owner's call, 2026-12-26). It used to be a line of red text, which went unnoticed.
  - **Not in M3:** queueing captures. Until then, a capture that can't reach the server says so and keeps what was typed.
- **A queued change carries only what it changes,** because it can arrive hours later, and the rest of the phone's copy may be out of date by then: a tick only the status (2026-12-18), an edit only its fields, a moved pick only that task and the one it goes before (M14), an event only its title, time or calendar (M15), a past check-in only its mood (M16).
- **Repeating tasks work offline on the phone** (M21): a tick says the logical day it was made and shows the next one at once, a skip moves the day, and on a day that began without a sync the phone does what the server would have at 05:00: an overdue repeating task moves to its latest day, and what was planned since the last sync is picked. The calendar shows the move after the next sync.
- **On the phone, new tasks and events get their id there** (M14, M15), so they can be changed before the server knows them. An event's is the one it will have in Google (4.10). Changes to events show on Today, in the calendar and in the Agenda widget until the server's own copy has them.
- **On past days** (M16), a corrected mood and a ticked basic show on the phone until History is fetched after they were sent. One the server refuses shows as it was again.
- **Changes to events wait for Google too** (M15). If it can't be reached or needs connecting again, everything done to that event stays queued, in order, and nothing else waits for it. A change that's refused for good is dropped, and a notification says so ("Not added: Haircut", "Calendar isn't connected"). Deleting an event drops its changes that weren't sent yet; one that's gone already counts as deleted.
- **A late change never moves an event back** (M15). A new time is sent with the one it replaces. If the event is at another time by then, that one stays, and a notification says "Not changed: Dentist", "Its time was changed elsewhere" Tasks have no such check: a wrong time for an appointment matters more.
- **Settings aren't queued** (M17). One changed offline could undo a later change from another device, so changing one needs the server; without it the phone shows them as they last were (4.13).
- **A device that was removed keeps what it hasn't sent,** and sends it once it's paired again (4.13).
- **The phone's check-in alarms don't depend on the server at all.**
- **While the host PC is off or asleep** (expected while the server lives on the desktop):
  - phone check-ins still fire on time, and answers queue on the phone
  - phone captures queue and get parsed once the server is back
  - calendar sync and Claude calls pause
  - check-in claiming can't happen, so the phone shows every check-in; a desktop that comes back with an unanswered check-in for the same slot drops it if the phone already answered

### 4.9d Day start (desktop)
The day planned in a few clicks, since the main window is easy to forget.
- **When:** the first time the PC is used on a logical day (input after 05:00). It holds while a full-screen game or app is in front (as check-in popups do) and waits behind a pending check-in.
- **Look:** the check-in popup's window and placement (bottom right, no focus steal): the date over **Today**, then each part only if it has something (redesigned 2026-12-24; it was a list of titles that nothing could be done with):
  - today's events that aren't over, a line each, at most 3 and then "2 more": what, and when. One that's on is outlined and says "until 5:15 PM".
  - **Today's picks,** to tick off or move back to the backlog, at most 5 and then "1 more"
  - **the backlog's top,** with its count and a **Pick** button on each row: 5 rows with nothing picked, and each pick takes one's place down to 3, so the popup hardly changes size. With nothing at all: "Nothing planned."
- **Done** ends it for the day. **Later** hides it for 2 h; it comes back at most 2 more times that day. The window icon at the top right opens Plan on today.
- On a screen too short for it, the popup stops at the screen's height and scrolls, with its buttons in view.
- **Opening Cairn** any way (tray, the popup's icon, a click on the main window) counts as done for the day; it doesn't come back after that. A visible Glance window (4.9) doesn't count: it can stay open all the time, and then the popup, with Last week in it, would never show (owner's call, 2026-12-23).
- Settings: on/off (default on), the Later interval (2 h) and how many times it comes back (2).
- Uses `GET /api/today`. Its settings are kept on the desktop.
- **Last week first (weekly look-back):** on the first day start of a week, the popup opens on **Last week** ("Dec 7 – 13") and moves on to Today with **Next**. It's a table with a column a day, Monday to Sunday: the moods as colored faces ("–" without a check-in), and under them a row per basic with a dot a day, filled when it was done, an outline when not, and nothing on a day it wasn't there (2026-12-24). Then the top 3 games by time with their Worth it? answers, and what the journal said: up to 6 key points as they are, or more boiled down to 3–6 by the local model (no subject, never as or about the owner, like the entries' own; kept with the text they came from in `journal_weeks`, and written again if an entry changes). While those are being written it says "Being written." and asks again every 20 s. **Later** keeps it for the next day start; until Next, every day start that week opens on it, so opening Cairn early on Monday doesn't skip it. A week with nothing recorded is skipped. Which week was seen is kept on the PC. Uses `GET /api/history` (the 7 days) and `GET /api/journal/week` (owner, 2026-12-17).

### 4.9e Journal (M12, typed entries M19)
Say how the day went instead of writing it, or type it. A spoken entry is a recording and its transcript, dated by the logical day it was recorded on. A typed one is its text, dated by the day it was saved on. Everyone has a journal; a transcriber on the server ("with voice" below) adds speaking.
- **Opening it:** the mic in the page header (next to History, on every page), **Journal** in the tray panel, the mic in the Glance window's header, and **Talk about it** on the evening check-in, which stays open next to it (4.4). The window never covers the check-in popup: it opens above it. On the phone: **Record** in the tab bar's middle while the Journal tab is open, and the mic on the Tasks widget. Without voice the same places open it to type: the mic is a pen, and the buttons say **Write about it** and **Write**.
- **Typing (M19):** with voice, **Write** on the Journal tab opens it without recording, and **Type instead** does while recording, asking first if there's more than 5 s. **Save** saves (Ctrl+Enter on the PC). Leaving with something typed asks "Discard the entry?", and Esc there means No. What's typed is kept on the device as it's typed, and is there again after a crash or a restart, until it's saved or discarded. An entry that can't be sent waits like a recording: on the phone in its queue, on the PC until the tray panel's next try, every 5 min.
- **With voice, recording starts as it opens:** there's nothing to set first. A level meter and the time; **Stop** saves; **Cancel** (or Esc, or ×) discards, asking first once there's more than 5 s. Up to **30 minutes**, then it stops and saves by itself.
  - **Desktop:** its own small window, like Capture's, near the cursor; it closes once saved ("Saved"). Its own window, so it keeps recording when the main window closes. If the upload fails, the recording stays in the window with **Try again** and **Discard**. Each second of sound is also written to the PC as it's recorded (IndexedDB, in the app's own data), until the entry is saved or discarded. After a crash, a restart or Quit, the next start uploads what was recorded, trying every 5 min until it's saved (2026-12-18).
  - **Phone:** a screen in the app, recording in a foreground service, so it carries on with the screen off or another app in front; the notification shows the time and **Stop**. Back leaves it recording. The screen shows the time and how loud the last three seconds were, with **Stop and save** and **Discard** (M16). A finished entry waits on the phone until the server is reachable, then uploads. Meanwhile it's first in the phone's journal (4.13), and Today says "1 journal entry waiting to upload."
- **Saved before it's transcribed:** `POST /api/journal` stores the recording, kept for good, and answers at once; it's transcribed afterwards, one at a time, check-in clips first. The entry shows **Transcribing…** until its text is in. A failed transcription loses nothing: the entry says "Couldn't transcribe it." with **Try again**, or "Voice is off, so there's no text yet." without voice (4.15). Entries left mid-transcription when the server stopped are picked up at start.
- **In History:** a **Journal** tab (newest first, with a search box, "Search entries and check-in notes") and a **Journal** row at the top of each open day. Each entry plays back, shows its summary or transcript, and has **Re-transcribe** (not offered once the transcript was corrected by hand, or without voice), **Edit** (correct the transcript) and **Delete** (asks once; the recording goes too). A typed entry has its text, **Edit** and **Delete**. The tab's **Write** opens the window to type. The phone's journal is in 4.13.
- **The search finds check-in notes too** (owner, 2026-12-30, in place of History's Recordings tab, which only had recordings and couldn't be searched). It keeps what holds every word typed: entries by their text or key points, and what was typed or said at a check-in, all together, newest first. Without a search the tab lists only entries.
  - **A check-in's note** has its text, then the mood's face with "Evening check-in · Fri, Dec 11". One that was said also has its player, "Goes in 4 days" until it's kept, **Keep** (a toggle chip) and **Delete** (asks once; the note keeps its text).
  - **A recording whose check-in was closed without saving it** says "Not saved to a check-in", and goes after its 7 days like any other. Deleting it removes it from the list. One without words is only under its day.
  - **Not searched:** notes from capture and imported ones.
- **Key points (M13):** an entry over 80 words gets a short bulleted list of its key points: what was done, how it went, things found useful or hard, then any plans ("Plans to…", "Wants to…"), in the order they came up. They're short notes with no subject, never written as the owner ("I") or about them ("they"): the model doesn't speak for them (changed 2026-12-15 from a first-person summary). They're in the entry's language. A local model writes them (Gemma 4 in llama.cpp, its reply held to a JSON list by a grammar) once the text is in, and again after an edit or Re-transcribe: the 26B model on the owner's server, the small E4B as a download on a friend's (4.15). They show in place of the transcript, with **Show transcript** (**Show text** on a typed one, and **Show key points** back). Shorter entries show their text. Without a model, or if it fails, an entry shows the text's first four lines with **Show all**; the server writes missing ones at its next start, and when key points are turned on.
  - **A long entry is covered to its end:** over 800 words it's read in parts of about 700, cut after sentences, with 15 points at most over all of them. Read whole, even the large model stopped halfway (measured 2026-12-23).
  - **One thing at a time:** clips from check-ins go first, then entries that wait for their text, then key points, those of older entries last. Nothing stays loaded in between. Windows that show the entry get its points by themselves.
  - **The model can be wrong.** The prompt says to use only what was said, and the text is always one click away.
  - **They can be put right by hand** (owner, 2026-12-24). **Edit** is for what's showing: the points while they show, the text while it does. The points are changed in place, like a list in a text editor: Enter makes a new one, and an empty one goes. Points changed by hand stay, also when the text changes or is transcribed again. With none left, the entry shows its text, and gets new ones only once its text changes.
- **Privacy is unchanged:** transcribed and summarized on the owner's machine, in the encrypted backups, never sent to Claude.
- **Motion:** the window appears like Capture's; a new entry in the open Journal tab uses the list's appear motion; the transcript takes the place of "Transcribing…" (pattern 4: one closes as the other opens).

### 4.10 Google Calendar
- OAuth 2.0 with offline access and PKCE, scopes `calendar.events` plus `calendar.readonly` for listing calendars. A "Desktop app" client: Google redirects to the server on `127.0.0.1`, so sign-in happens in a browser on the server's machine (Settings → Calendar → Connect on the PC).
  - **The consent screen must be set to "In production"** (unverified is fine for a single user). Otherwise refresh tokens expire after 7 days.
  - **The client** is the server's own if `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, else the one that was entered in Settings, else the one that came with the installer (§6), else there's no calendar (1.1.0).
  - **Entering one:** the installer everybody can download has no client, so Settings > Calendar on any connected PC (4.17) asks for a client ID and secret of the person's own, with **How to get one** (`docs/google-calendar.md`). It can be changed while no calendar is connected, because a sign-in only works with the client it was made with. The secret is never sent back or logged. Without a client the page isn't there on the phone, and setup leaves the calendar out.
  - **Both permissions are needed** (1.1.0). Google lets people allow only one: then nothing is stored, an earlier sign-in stays as it was, and the browser page and Cairn say so ("Google needs both boxes ticked. Connect again."). The calendar's status says for 10 minutes how the last sign-in ended.
  - **Before Connect,** the card shows what to choose at Google in three small pictures (Advanced, Go to Cairn, the boxes, which Google leaves out for an account that has allowed Cairn before), because Google warns about an app it hasn't verified. The same card is in Settings and in setup (4.14). On the phone it says where to connect instead.
  - **Disconnect** asks first, takes every event out of Cairn and ends the sign-in at Google. Cairn Test (§6) only forgets it: it shares the owner's Google project and account, so ending it there would end the real one too.
  - **Connecting or disconnecting shows everywhere at once,** without a restart.
- **When Google doesn't accept Cairn itself** (its client is refused, or its project may not use the Calendar API), signing in again doesn't help. The alert is "Google isn't accepting Cairn. Events aren't up to date.", without Reconnect, and it goes once a call works. Changes to events count as "try again later". An outage or a rate limit isn't this (1.1.0).
- **Calendars shared with the account** (e.g. a work calendar shared as free/busy only) appear in Settings within 5 min and sync like the rest; free/busy-only ones show as "Busy" blocks with real times.
- **Work calendars** carry a mark, set in Settings and kept on the server (M17). **Hide work** leaves out their events on every surface, and History does in past days too. Free/busy-only calendars have the mark until it's taken off; before M17 they were the work ones by definition.
- **Read:** the user-selected calendars, polled every 5 min with `syncToken` incremental sync. Push webhooks need a public URL, so they aren't used.
- **Write:** capture confirm writes to the primary calendar; events made or edited in Cairn (4.3) can pick any selected, writable calendar (owner or writer). Writes go to Google first and then update the cache, so Cairn never shows an event Google doesn't have. Only one occurrence of a recurring event is changed (sync uses `singleEvents`, so each occurrence has its own id).
- **A failed write says what to do about it** (M15): reconnect in Settings (a 401, or a 403 about access), try again later (no answer, a rate limit, Google's own errors), or nothing, because Google refused it for good (anything else). The phone's queue keeps the first two and drops the last.
- **Before a move to another calendar, or a new time from the phone,** Cairn asks Google for the event as it is, since its own copy can be 5 min old. So a move whose answer was lost isn't tried on the old calendar again (M15).
- **No duplicates:** Cairn picks the Google id of every event it makes, from its own id for it (the capture's item, or the editor's new event). If Google's answer is lost and you try again, Google says the id is taken, and Cairn updates that event with what you're saving now (2026-12-18). The phone's queue asks for it to be left as it is instead (`once`): by then it may have been changed, and the phone's own later changes are sent after it (M15).
- **If a token refresh fails:** the `calendar_reauth` alert ("Calendar sync needs re-auth. Reconnect in Settings on the PC."): one notification on the phone and a banner in the app. On the desktop the banner has **Reconnect**, which opens Settings at Calendar. The alerts about backups have a button to Settings, Server the same way. Syncing stops until you reconnect. Never fail silently.

### 4.11 Home-screen widgets (Android)
The phone has to be useful without opening the app; the app is for the rest (4.13). Built with Jetpack Glance. Two widgets, each a list that scrolls (split on 2026-12-14, redesigned on 2026-12-24):
- **Today:** picks, then the **backlog** in backlog order. As in the app, a task's circle ticks it and its name opens its sheet (4.13), over the home screen. Tasks done today stay, struck through. Deleting one there has the same **Undo**, and one that keeps rolling over asks the same question (4.8).
  - **Basics** and how many are done ("6/9") are beside the title. A tap lists them in two columns instead of the tasks, and a tap on one ticks it. Without basics it isn't there. The title of the list that's showing opens the app.
  - **While a mood check-in waits,** its five faces are over the list. A tap answers it, as in the notification, and they go. After its window they say which one it is ("Afternoon") instead of "Mood". There's no widget of its own for check-ins (owner's call, 2026-12-13).
  - **At the right:** a mic opens the journal (4.9e), recording; without voice a pen opens it to type. A **+** opens the add sheet (4.13).
- **Agenda** (called Upcoming until 2026-12-24): the next 14 days of events by day: the date on the left (today marked), and a line for each event with its time. Today's next event, or the one that's on, is outlined and says until when. Days with no events are skipped and today's finished events drop off. From the days the app keeps (4.13).
  - **At the right:** a briefcase leaves out work calendars' events (4.10), crossed out while they're hidden; it's one setting with the app's calendar, remembered on the phone. A **+** opens the add sheet as an event.
  - An event opens its sheet (4.13) over the home screen, in place of one left open there. The title and a Busy block open the app's agenda.
- **An event that goes on into another day** is on both. On the first it has its start, and on the last "to 11:00 AM", since its start would read as that day's; on a day in between it's "All day". The same goes for the app, Glance, Plan and History (2026-12-24).
- **Refresh:** after a sync or a tick, and every 15 min while a widget is placed. When Cairn can't be reached the refresh tries again after 1, 2, 3… min, then every 15 min, so the widgets reload soon after Tailscale comes back. Offline they show the last data and queue writes like the app; after about an hour without reaching Cairn they also show "Can't reach Cairn", with "Check Tailscale." where that's the way to the server (M17).
- **Size:** each is added four columns wide and three rows tall, so both fit on one page of six rows (owner, 2026-12-24). Either can be made as small as two rows.
- **Previews:** when a widget is added, the home screen shows its shape with bars in place of tasks and events, never made-up ones.

### 4.12 History (desktop main window)
A page from the Plan header's History button (Back returns), with two tabs: Days and Journal. Only what happened is shown, and empty days fold into one quiet "Nothing recorded" line, however long the stretch. The one total is the day's basics: "5 of 8 basics", counting the basics there were that day (added by its end and not turned off before it; `basics.deactivated_at`), so a changed list doesn't rewrite old days. A day with none ticked doesn't say "0 of 8" (owner's call, 2026-12-16).
- **Days** (the last **30** or **90** days, or **All**, from the first day anything was recorded, imports included):
  - **Chart:** daily average mood as a line, with a faint band from the day's lowest to highest mood behind it (the axis shows faces, not numbers), and under it one other measure as bars on the same days: **Screen time**, **Basics**, **Tasks done** or **Events**. Hovering shows the day's values, the mood as the average's nearest word and the day's range ("Good · Bad to Great · 3 check-ins") and basics out of the day's total ("5 of 8 basics"), or no line for a measure with nothing recorded that day (2026-12-18); clicking a day opens it in the list below. Each day has its own slot, so its dot, bar and label line up, and a day with no check-in leaves a gap in the line rather than a guess. **Over 45 days** (90 days, All) it's one point per week, Monday to Sunday, titled "Mood · weekly average", since a point per day is mostly noise by then: mood and the bars are averages per day ("6h 17m a day"), the band runs from the week's lowest day to its highest, and clicking a week scrolls to its days (owner, 2026-12-18).
  - **Day list,** newest first, today open, **by week** (Monday to Sunday): a small heading ("This week", "Last week", "Nov 30 – Dec 6") over the week's days as one list with a divider between days, so more fit on screen; a short run of days with nothing recorded is a row in its week, and stops at the week's start (owner, 2026-12-17). A run with a whole week in it is one vertical line between the weeks either side, like a timeline's, with its dates ("Oct 24 – Dec 3 · Nothing recorded"), instead of a block per empty week (owner, 2026-12-18). Each day's line shows its mood faces, each in its mood's color (orange for Awful through gray to blue for Great, chosen to be told apart with red-green color blindness; the chart's axis faces use the same colors as its key; owner, 2026-12-17), and a short summary ("3 of 4 basics · 2 tasks done · 4 events · 5h 12m"); it opens in place to show the check-ins (mood, which can be corrected there, time, energy, tags, the 2am answer, the note and its recordings), notes from capture, basics ticked, tasks done, the calendar (the day's events, from `past_events`), screen time by category, games with their "Worth it?" and journal entries (4.9e). Journal entries come first in an open day, in a full-width row at a reading width, showing their key points (4.9e): your own words lead the day (owner, 2026-12-17). An open day keeps check-ins down the left, basics and screen time across the top, and what got done beside the calendar (then games) under them, so a long list doesn't make one column tower over the rest (owner, 2026-12-17).
  - **Work events** (on work calendars, 4.10) are left out of History by default: from each day's list, its event count and time, and the chart's Events. **Show work** above the days brings them back (remembered on the PC, apart from the Plan view's Hide work). Days from before events were kept have only a total and keep it (owner, 2026-12-17).
  - **Basics of a recent day can be ticked and unticked** (today and the six days before), as chips like Plan's, so ones forgotten before 05:00 can still be counted. Older days list them read-only (owner's call, 2026-12-15).
  - **What goes with mood:** a card under the chart, over the chosen range. For each basic, and for a few facts about a day, the average mood on days with it (●) and without it (○), as two marks on the mood scale between the Awful and Great faces, with the day counts ("57 with · 22 without"). The day facts: **2h+ of games** (PC and phone), **8h+ of screen time** (PC and phone), **After a late night** (the 02:00 check-in the night before was answered; counts only when the day before had Cairn check-ins) and **Work events** (any event on a work calendar; only days where they were told apart). A day counts only with a check-in, and not today (it isn't over). For a basic, only days it existed count (`basic_ids`: added by the day's end, not turned off before it), and a day with no basics ticked at all is left out: more likely nothing was ticked than nothing done. A row shows once it has 10 days each way; the rest are named under "Not enough days yet". Until one row has enough, there's no card. Basics only, not imported Finch goals. It shows what goes together, not why (owner, 2026-12-17).
  - **Games:** a card under it: each game played in the range, most time first, with its total time, its sessions and its Worth it? answers added up ("Worth it: 5 yes · 2 meh · 1 no"). No card without games (owner, 2026-12-17).
  - **Imported history** (M10) sits on the same chart and list, labeled with its app: a Daylio entry's mood is on the line and band ("Good · Daylio" on hover) and shows under **From Daylio** with its time, activities and note; Finch goals done show under **From Finch** and count with the basics, in the day's summary and the Basics bars ("4 basics · Finch"; on days before Cairn had basics there's no total). Nothing is inferred: a Finch day has no mood.
- **Journal:** every journal entry, newest first (4.9e).
- **Recordings from check-ins** are under their check-in on its day, and in the journal's search (4.9e): play, "Goes in N days" until it's kept, **Keep** and **Delete**. They had a tab of their own until 2026-12-30.
- The chart is drawn with Recharts and styled from the tokens. Real Trends (correlations, weekday and time-of-day patterns, summaries) stay in §8 until there are a few months of data.

### 4.13 The phone app (M14–M17), and devices
The app opens on Today. A tab bar has **Today**, **Calendar**, **Add**, **Journal** and **History** (owner, 2026-12-23; until then the + was a round button at the end, and the mic was at the top of every tab). Back from another tab returns to Today, and a check-in's notification opens it. The gear (Settings) is at the top of every tab.
- **The middle button does what the tab is about:** Add on Today, Calendar and History, and **Record** on Journal, where one tap starts a recording (4.9e), or **Write** without voice. With voice, a pen beside the gear on Journal opens it to type. While a recording runs, Journal's icon has a dot in the recording page's color, and the button there says **Recording** and leads back to it.
- **Everyone has the same five** since entries can be typed (M19). Before that, a server without a transcriber had Settings in Journal's place, so the middle button stayed in the middle.
- **Swiping sideways** (owner, 2026-12-23) goes to the next or previous view, in the order Today, Agenda, Day, Month, Journal, Days, Patterns. Inside Day and Month it changes the day or the month instead, as before; on the title or on the row of views it always changes the tab, so there's a way on from those two as well. It's one finger only: a swipe with two is hard to find, and Android's screen reader uses it. Everything a swipe does can be tapped too. With a day's page or an entry's text open, swiping doesn't leave the tab. The mood chart and a recording's bar keep their own drag.
- **Text that sends someone to a page has a button that opens it,** also for Android's own settings pages. Only what's on another device is just said.

**Today, part 1: seeing the day (built 2026-12-21):**
- **One scrolling page:** the date, with the day in a line ("2 events · 1 of 3 picks done"), then the check-in when there is one, events, picks with their steps, backlog, basics, Goals and the scratch note. The backlog is right under the picks because that's where they come from (owner, 2026-12-23; basics were between them). Both the backlog and Goals fold: Goals until they're opened again, the backlog for the rest of the day, so it's open the next morning (05:00), when the picking is done. The next event and the next pick are outlined, as on the desktop. Finished events fade; a ticked task moves below the open ones. Tasks, steps, goals and basics tick in place. An event opens its sheet (the calendar, part 2).
- **Check-in card:** a tap on a face saves the answer, and another face changes it. Energy, the slot's basics, **Add a note** and, in the evening, **Talk about it** then show. Energy can be changed but not cleared. **Skip** before a face is picked. The late-night question fills the screen instead (4.4).
- **Offline:** the page is the last sync with this phone's unsent changes on top, and it says so ("Can't reach Cairn. Last synced 8:40 AM.", or "Last synced 8:40 AM. Changes are sent later." once something waits). On a new day (05:00) without a sync there are no picks yet: yesterday's unfinished ones show in the backlog, and events come from the days already on the phone. A change made here shows until a sync that began after it was sent.
- **Syncs** when it's opened, every minute while it's on screen, and as soon as there's a network again (Wi-Fi and Tailscale can take a moment, so it tries again after 2, 5 and 10 s). Each sync sends everything that waits, journal entries too. With Cairn closed, what waits is sent in the background: at once with a network, then after 10 s, 20 s and so on.
- **Setup:** Today mentions it only when a phone setting stops check-ins from arriving. The rest is in Settings (below).

**Today, part 2: changing it (built 2026-12-21):**
- **Tap a task** for its sheet: the name, the note, its **Day**, and what can be done with it. **Today** makes it a pick; **Tomorrow** or a day from Cairn's own calendar gives it that date and takes it out of the picks; tapping the chosen one again leaves it without a day. A goal given a day goes back to the backlog. Then **Move to backlog**, **Move to Goals**, **Pin** or **Unpin** (not on picks, which have their own order) and **Delete**, as they apply. A finished task or a step has only its name, note and Delete.
- **Done** saves, and so do Back, swiping the sheet down and tapping beside it. **X** closes it without saving. An emptied name keeps the old one. Leaving the app saves what was typed.
- **Pick** is also a button on every open backlog row.
- **Long-press a pick** to drag it into another place. A screen reader gets **Move up** and **Move down** instead.
- **Rolled over** (4.8): picking a task that has rolled over 3 times or more asks Keep, Move to Goals or Delete in its row.
- **Delete** shows **Deleted · Undo** for 6 s, longer if the phone's accessibility settings ask for it. Undo puts a pick back in its old place.
- All of it works offline, through the queue (4.9c).
- **Repeating tasks** (M21) are in the task sheet, the add sheet and Today (4.2b).

**Today, part 3: adding to it (built 2026-12-21):**
- **Add** in the tab bar opens the add sheet, with the title ready to type: **Task**, **Event** or **Note**. **Add another** saves and stays open for the next one, keeping the kind and day. **Add** saves and closes; so does the keyboard's Done. X, Back and swiping down close it without adding.
- **A task** is for the **Backlog**, **Today**, **Tomorrow** or a day from the calendar. Today makes it one of today's picks. It's a `PUT /api/tasks/:id`.
- **An event** has a day, a start, an end and **All day**, which has a first and a last day instead. It starts at the next full hour and lasts an hour. Moving the start keeps its length, and an end at or before the start is the next day ("Tue, 1:30 AM"). With more than one calendar you can write to there's **Calendar** too, starting on the main one. It's a `POST /api/events`.
- **A note** goes through `POST /api/captures/:id/confirm` with a new id, and is listed in History.
- **Day picker:** Cairn's own, in the sheet's place. Swipe or use ‹ › for other months; tapping the month's name shows a year of months to pick from, with ‹ › for other years. A day in another year is written with its year ("Tue, Jun 15, 2027").
- **Time picker:** Cairn's own, in the sheet's place: wheels for the hour, the minutes in fives, and AM or PM. **Set** keeps the time, Back and X don't. A screen reader adjusts each wheel as one control.
- **Added** shows only when the tab doesn't show the new item: on Today a note, or an event on another day.
- **The scratch note** (4.9) is the last thing on Today. It saves as you type, when the field or the app is left, and offline. The PC's changes come with the next sync, within a minute while the app is open.

**The calendar, part 1: seeing it (built 2026-12-21):**
- **What's in it:** events, and tasks with a date, on that date. Today's picks stay on Today, as on the desktop. A task ticks and opens its sheet as on Today; a finished one stays, struck through. Finished events and days that are over fade, and today's next event is outlined.
- **Three views: Agenda, Day and Month** (owner, 2026-12-23; the agenda used to have the strip of days over it, which looked like one day at a time). It opens on Agenda.
- **Agenda:** a list from today on. Empty days are skipped, except today ("Nothing scheduled."), and each new month has its name. It ends with the last day it knows ("Up to Sat, Apr 3."). The title is the month at the top of the list.
- **Day:** one day, under a strip of seven that starts today, like the desktop's Week. Swipe the day for the next or the one before, and the strip follows; swipe the strip for other weeks, or tap a day in it. The title is the day.
- **Month:** six weeks, Sunday first, with a dot for each event and a ring for each open task, four at most. Tapping a day lists it underneath. Swipe for other months, or use **‹ ›** beside the month's name: this month opens at today, others at the 1st. Day and Month share the chosen day.
- **Tapping the Calendar tab again** goes back to today: there's no Today button.
- **Hide work** is a briefcase at the top, crossed out while work is hidden, and one setting with the Agenda widget's. It shows only when a calendar that's shown is marked Work, or while work is hidden. Today still shows work events.
- **Add** starts as an event on the chosen day (today in Agenda), at the next full hour, or at 9:00 AM where that hour is before 9. A day that's over becomes today.
- **Offline:** every sync keeps this month and the next two on the phone (`GET /api/days`, 42 days at a time), and unsent changes show on top. Other months load when they're opened, and without Cairn they say "Not on this phone"

**The calendar, part 2: changing it (built 2026-12-22):**
- **Tap an event** on Today, in the calendar or on the Agenda widget for its sheet: the title, **Day**, **Starts**, **Ends**, **All day** and **Calendar** (as when adding), then **Google** (Open in Google Calendar), **Delete** and **Save**. An event that's over can be changed too.
- **Save** sends what was changed, and nothing if nothing was. X, Back and swiping the sheet down leave the event as it was: unlike a task, it's saved to Google, and others may see it.
- **What opens is as on the desktop** (4.3). A meeting with guests, or an event on a calendar you only read, opens as **Event** with its title, time and calendar and the link to Google. A Busy block doesn't open.
- **A repeating event** says "Changes this event only.", and its calendar shows but can't change.
- **Delete** asks once ("Delete the event?"). There's no Undo, because it's removed from Google too.
- **Its length** stays when the day or the start changes. An end on a later day is written with that day ("Sun, Dec 20, 10:00 AM").
- All of it works offline, through the queue (4.9c).

**History, part 1: looking back (built 2026-12-22):**
- **It follows the desktop's Days** (4.12): the same chart, the same weeks, Monday to Sunday, and the same facts for each day. They're icons with numbers here, so they fit beside the day's faces: basics ("8/9"), tasks done, events, and the time on the PC and the phone to the nearest hour behind a clock (owner, 2026-12-24). At most four faces show, then "+2". The day's page has the exact time. The range (**30 days**, **90 days**, **All**) and what's under mood are menus.
- **The chart** has no hover. Tap it, or drag across it, and the day under the finger shows in a line below it, with its mood and the chosen measure. Tapping that line opens the day; tapping the same place in the chart again closes the line. Over 45 days it's a week, and its line scrolls to the week's days. A screen reader steps through the chart as one control.
- **A day opens on a page of its own.** Back, or tapping History, returns to the list where it was left. The page has what the desktop's open day has, in one column: journal entries, check-ins, basics, tasks done, screen time by device, events, games and notes, and what was imported.
- **Correcting a mood:** tap the check-in, then the right face, which saves it. The time, energy, note and the late-night answer can't be changed, as on the desktop.
- **Basics** can be ticked for today and the six days before.
- **Work events** are left out, with **Show work** on the day's page. It's remembered on the phone, apart from the calendar's Hide work.
- **Offline:** the last 30 days stay on the phone, fetched once a day in the background and whenever History opens. 90 days and All are fetched when they're chosen, and without Cairn they say "Not on this phone" A corrected mood and a ticked basic show at once and wait in the queue (4.9c).

**The journal and patterns (built 2026-12-22):**
- **History has two parts:** **Days** and **Patterns**, each with its own range. Patterns starts at 90 days, since a month says little.
- **The Journal tab** (part of History until 2026-12-23)**:** every entry, newest first, with the desktop's search, which finds check-in notes too (4.9e). The phone keeps those with the entries, so they're found without the server. A card has the player, the key points or the first four lines of the text, then the day and time, **Edit** and **⋯** with **Re-transcribe** (not once the text was corrected by hand, or without voice) and **Delete**, which asks in the card.
- **Edit** opens a page of its own on the tab where it was tapped, with the player above the text: the keyboard covers half the screen. Back asks first if something was changed.
- **Typing an entry** has a page of its own too, with **Save** at the top.
- **An entry that's still on the phone** comes first ("Waiting to upload."). It can be played or read, and deleted. One that's deleted while it uploads is deleted on the server too.
- **On a day's page,** its entries are the same cards. A check-in's recordings are under its note, with how long they stay ("Goes in 5 days"), **Keep** and a delete that asks.
- **Playing:** one recording at a time, each keeping its place. Tap the track or drag along it to skip. Music in another app waits, and goes on after. Playing waits for a notification's sound or a call, and stops when headphones come off, when other music is started, and when the page or the app is left. The screen stays on meanwhile.
- **Patterns:** What goes with mood and Games, as on the desktop (4.12). When no row has enough days yet, the card still names them.
- **Offline:** the journal's text stays on the phone, fetched along with the days. Listening, and changing or deleting an entry or a recording, need Cairn. Those changes aren't queued: a late correction could replace a newer one from the PC. What didn't work says so in its place ("Can't reach Cairn").
- **A recording is fetched when it's first played,** in Ogg (§5), and removed the next time the app starts: they can be long, and they're private.

**Settings (M17, built 2026-12-22):**
- **The gear opens a list of pages,** each with an icon and a line on how it stands ("4 check-ins · day ends at 5:00 AM"). The app's version is under them, or the update when there's a newer one. First what every device shares: **Day and check-ins**, **Basics** and **Calendar**. Then **This phone**, **Devices** and **Server**. Back goes to the list, then to where the gear was tapped.
- **The shared pages have what the desktop has** (4.2): a time and a switch for each check-in, when the day ends, the time zone (a page with a search), and the late-night reasons (a page of their own); the basics, each with a switch; which calendars show, and which are work. A grip moves a row at once, without holding it first. Names are changed in a sheet.
- **A change shows at once** and goes back if it isn't saved ("Couldn't save"). Without Cairn the pages show the settings as they last were, under "Can't reach Cairn" (4.9c).
- **Connecting Google stays on the PC** (4.10), as do breaks, games and what only the desktop app has.
- **This phone** lists what Cairn needs from Android: first what isn't allowed yet, each with **Allow**, then what is. That's notifications, unrestricted battery use, usage access for screen time, and the local network once the server is on one. Then **Add** for each widget.
- **Battery** shows only on brands that close apps on their own, and names that brand's setting ("Never auto sleeping apps" on a Samsung, "Background autostart" on a Xiaomi). OnePlus, Oppo, vivo and Huawei and their sister brands have one too; Google, Motorola and the others need none. Only Samsung's name was seen on a real phone. On a Samsung **Open** leads to that list, or to the battery settings if the phone doesn't let it. Always-on VPN is mentioned only where the server is reached through Tailscale. A phone that only syncs at home says where to change that: Settings > Devices on the PC (4.14).
- **Server** checks the connection when it's opened. It shows the server's name, whether this phone is connected, the last sync and the last backup, and **Try again** when it isn't. **What leaves your server** and **Details** are pages of their own, and **Disconnect this phone** is at the end.
- **A new phone gets that page right after pairing,** with **Done**. One that already allows notifications and unrestricted battery use goes straight to Today.
- **Times** follow Android's 12 or 24-hour setting, everywhere on the phone.

**Devices (M17, built 2026-12-22), on the desktop and the phone:**
- **The list:** this device first, then the newest, each with when it was last seen.
- **Add a device** on a phone shows the server's address and a code to type on the new one. On any PC it shows a QR code for a phone's camera first (M18, 4.14), and the code to type when that's asked for. **Copy** is beside the address and the code (owner, 2026-12-23). A code for a server with a home connection has a third group, which says which certificate is the server's (§5). The code works once, for 10 minutes, and goes from the screen when the new device is in the list. Any paired device can make one, and can remove any other; only the first device needs a code from the host (§5).
- **Remove** asks first ("Sign it out and remove it?"). **A removed device is signed out at once:** the server refuses its token, and it hears that at its next request; a desktop is usually waiting for one (4.9). It then forgets its token and everything the server told it, and its check-in, notifications, alarm and widgets clear. What it hasn't sent stays, and goes to the server it's paired with next. It says "This phone was removed. Pair it again to use Cairn here.", with the server's address filled in. A PC does the same on the page that connects it (4.17).
- **Only Cairn's own answer signs a device out** (a 401 with `unauthorized`), so a sign-in page on the way to the server doesn't.
- **Disconnect this phone** (Server) and **Disconnect this PC** (This PC, on the desktop) ask first, and say so if something wasn't sent yet, because they delete that too. They work without the server; then the device stays in the list until another removes it.

### 4.14 A new server (M18)
For someone who installs Cairn on their own PC (§6), with no command line and no accounts.

- **The first questions** show in the main window until they're answered once. Nothing is saved before the end of the fourth page, and then all of it at once (`POST /api/setup`). A server that already has settings or basics isn't asked.
  1. **Your usual day:** when they wake up and go to bed, and the time zone (this PC's, unless changed). The page says when their day ends, which follows from the bedtime.
  2. **Check-ins:** a picture of one, then a time and a switch for each. The times follow from the usual day. Late night starts off. **Start Cairn with Windows** is here too, because check-ins on this PC need it running.
  3. **Breaks** (4.6): a picture of the reminder and the time at the desk before it. **Turn on**, or **Skip**. It's a page of its own because breaks are for everyone, not only for people who play games (owner, 2026-12-23). Games aren't asked about: Cairn asks to add one when it sees it, and reminders wait for full-screen apps either way.
  4. **Basics:** suggestions to pick from, and Add for their own. None is chosen for them. **Skip** saves without any.
  5. **Google Calendar** (4.10, 1.1.0): **Connect**, and then which calendars to show. **Later** until it's connected, then **Next**. The page is there only if the server has a Google client.
  6. **Journal** (4.15): a picture of a recording and its text. **Download** starts it and goes on to the next page, or **Later**. The page is there only if the server can download voice.
  7. **Key points** (4.15): the same, with a picture of an entry's key points. A page of its own, because it's a choice of its own: 4.2 GB and 3.7 GB of RAM.
  8. **Shortcuts** (4.9b): capture and Glance, each with a small picture and its keys, which can be changed here. Pressing them opens the real window. On every PC, the server's or not.
  9. **Backups** (below), or **Set up later**.
  10. **Your phone** (below), or **Later**. If Cairn is closed on one of these six, it opens on Plan next time, and all are in Settings.
- **The times that follow:** the day ends 2 hours after bedtime, on the full hour, and never before 3:00 AM. The morning check-in is an hour after waking up, the evening one two hours before bed, the afternoon one halfway between them, and the late-night one an hour and a half after bedtime.
- **The day end applies at once** here, unlike a later change (§1): there are no days yet that have to keep their dates.
- **What isn't set up doesn't show** (`GET /api/server`):
  - without a connected Google Calendar: events and their sections. Settings → Calendar shows where one can be connected
  - without a transcriber: the microphone, in the journal (which is typed then) and in notes
  - without a summarizer: key points
  - without Claude: Unpack, the clipboard and the source card. The capture window opens ready to type
- **Games and PC screen time** appear once there's something to show, and History starts with the first day.
- **Break reminders are off** until they're turned on, in setup or in Settings.
- **Times on the PC** follow Windows' 12 or 24-hour setting.
- **The desktop app connects by itself.** The installer leaves a key that works once, that only this person's Windows account can read, and that expires after 30 days. The app trades it for a pairing like any code. If it ever loses its connection, running the installer again leaves a new one.

**Backups**

- **They need a folder and a recovery key.** The app makes the key (24 random characters, about 118 bits) and shows it once to copy; Windows' clipboard history and Cairn's own capture window leave it out. Setup goes on when **I saved the key** is ticked: without the key nobody can open a backup, on a new PC either. After that it's in Settings on the server's PC, behind **Show**.
- **A folder on Cairn's own drive** is allowed, with a line saying that it won't help if that drive fails. The app suggests another drive if there is one.
- **The key and the folder** can only be set and seen in the desktop app on the server's own PC: the server checks that the request came straight to its local port. A server in Docker has another rule (4.17).
- **Every evening,** like the owner's (§6). After the first backup, and then every 30 days, the server takes the database out of the newest one and checks that it's whole.
- **Moving to another folder** keeps the key, starts a new backup there, and leaves the old one where it is.
- **Without backups,** the apps say so from a week after the first device was connected, until they're set up or **Don't remind me** is chosen.

**The Server page** (Settings, on the PC and the phone)

- The server's PC, Cairn's version, how phones sync, whether the drive is encrypted, and the backups.
- **What leaves your server:** a line for each thing that's on and sends something out of the PC, with what it sends, and under them that nothing else is sent. On the server's own PC the daily look for updates is one of them (4.16).

**Connecting a phone**

- **One QR code** in Cairn on any connected PC (4.17; for a server in Docker, in its terminal too), read by the phone's own camera. It opens a page on the PC with **Download** (the Android app) and **Connect** (opens the app and pairs it). It works once and for 10 minutes; then the page closes.
- **After installing, the way goes back to that page.** Whoever returns to it, or scans the code again, gets **Connect** as its main button. Android's installer offers Open instead, so in those 10 minutes the app's first screen says to go back to the browser, with **Open the browser**; later it says how to get a new code.
- **Nothing listens on the home network before the first code is made.** From then on the server does, after a restart too. It also does if its database came from another server and has phones in it, because they look for it there.
- **The page isn't encrypted,** because a browser wouldn't accept the PC's certificate. It holds only the app. The pairing code and the certificate's fingerprint are in the part of the address that browsers don't send, and the app pairs over HTTPS with that certificate only. What's left is someone already on the Wi-Fi who swaps the app during those minutes.
- **On a public network** Windows lets no phone reach the PC. The app notices and opens Windows' page for it.
- **The link only proposes.** Any website can send one, so the app checks every part of it, shows the PC's name, and asks nothing of that PC before **Connect** is tapped. A phone that's connected to another PC has to be disconnected first.
- **A phone that's only connected over the home network** syncs there, and nothing it has goes out anywhere else.
  - **Being away is normal:** in place of "Can't reach Cairn" it says when it last synced ("Synced 8:40 AM"), and only when that's over an hour ago.
  - **Check-ins appear at once when it's away.** Otherwise they wait up to 2 minutes, in case another device has them (4.4).
  - **When the PC's address changes,** the phone asks the other addresses of that Wi-Fi, at most 254, and accepts only the PC's certificate. Once per connection to that Wi-Fi and once an hour, and never on another network, unless the person taps **Try again**, on the Server page while the PC can't be reached (4.13).
  - **With a VPN on,** it also tries the Wi-Fi directly, which works where the VPN allows it. If the PC can't be reached, it says what to change in the VPN's app.
- **Away from home,** phones sync through Tailscale, if the person wants that (owner, 2026-12-23). It's optional, on the setup's page for the phone and afterwards in Settings > Devices on a PC, and it can come before or after a phone is connected.
  - **Set up** shows the steps: Tailscale on the PC and the phone with one account, one command to paste into Terminal (`tailscale serve`), and Tailscale turned on on the phone. Cairn runs nothing in Tailscale itself, because allowing HTTPS there makes the PC's name public, which is the person's own choice. Another service that Tailscale already serves on that PC keeps its address: the command then has another port.
  - **Cairn notices when it's done:** the desktop app reads what Tailscale serves on that PC, asks the server at that address, and only then saves it. While the steps are open it looks every 2 seconds. An address that's open to the internet (Funnel) doesn't count.
  - **Phones find out at their next sync at home,** also the ones connected before with the QR code. They try home first and Tailscale second. **Turn off** takes the address back from them the same way. An address that was typed on a phone stays.
- **Updates:** a newer installer brings a newer Android app, and the phone offers it after a sync, in a line over the tab bar on every tab, and at the end of Settings (owner, 2026-12-24; until then a card on Today, which someone who stays in another tab never saw). It isn't there while an entry is being edited, because installing closes the app. **Later** hides it for 7 days. It's installed only if it's a newer version of the same app, signed with the same key. A phone with an older app keeps syncing, and skips what it can't read.

---

### 4.15 Voice and key points as downloads (M19)

Speech becomes text, and long journal entries get key points, on the server's PC, for anyone, without a graphics card. Both take files that are too large for the installer, so they're downloaded when someone asks for them. Each is a choice of its own.

| | What's downloaded | Download | Space | RAM, only while it works |
|---|---|---|---|---|
| **Voice** | NVIDIA's Parakeet v3 as a model for whisper.cpp (669 MB, from Hugging Face) and ffmpeg (82 MB, from GitHub). The program that runs the model is in the installer and in the Docker image | 750 MB | 840 MB | 1.5 GB |
| **Key points** | Google's Gemma 4 E4B, 4-bit (4.2 GB, from Hugging Face), and llama.cpp, which runs it (27 MB, from GitHub) | 4.2 GB | 4.3 GB | 3.7 GB |

- **Every file is checked** against the SHA-256 in the code. Nothing about the person or their data is sent.
- **Settings > Journal** on the PC and the phone, any paired device (`GET /api/extras`, `POST /api/extras/:id/download`, `DELETE /api/extras/:id`), has a card for each. It's there where `voice_available` or `key_points_available` is true: not for what's set up on the server itself, like both on the owner's.
  - **Off:** what it does, what it needs (no graphics card), then the RAM, the size of the download and the space it takes, and **Download**.
  - **Downloading:** a bar and "310 of 750 MB", with **Cancel**. It goes on when the app is closed, after a restart, and from where it stopped. Once everything is there the server unpacks it and tries it on this PC: "Almost ready".
  - **Failed:** why, with **Try again** and **Cancel**. Without a connection the server also tries again by itself, every 5 minutes.
  - **On:** the space and the RAM it takes, and **Remove**, which asks once. Removing deletes only what was downloaded: entries, their text, key points and recordings stay.
- **An empty Journal tab** has **Turn on voice**, which opens that page, where voice can be downloaded and is off.
- **Apps change by themselves** when voice is on or off (`extras.voice`, 4.9): microphones in place of pens, and the other way round.
- **Recordings are never refused.** One that arrives without voice (a phone made it before voice was removed) is kept without text. While voice is downloading, it waits. Once voice is on, all of them become text.
- **Once key points are on,** the entries that are long enough get theirs, newest first. An entry takes about a minute without a graphics card, with half the processor: 25 to 55 s for an ordinary one on a Ryzen 5 5600X, 4 minutes for half an hour of speech.
- **Not in backups,** and the uninstaller deletes both. A server that's installed again downloads them again by itself.

### 4.16 Updates (desktop)

An installed Cairn updates itself, without anyone sending a file around.

- **Once a day** the desktop app asks GitHub for the newest version, from a minute after it starts. GitHub sees the PC's IP address and nothing from Cairn. It can be turned off in Settings > This PC, which also has **Check now** and says when it last asked.
- **A newer version** is a line at the top of every page of the main window, with **Update** and **Later**, which hides it for 7 days. Settings still shows it. Nothing is downloaded or installed before **Update**.
- **Update** downloads the installer and starts it. Windows asks once. The installer shows only its progress, and opens Cairn again. If the new version doesn't start, the old one comes back (§6) and Cairn opens too. No to Windows' question changes nothing.
- **Not while something would be lost:** it doesn't start with the journal, the capture window or a check-in popup open, or with something unsaved in Cairn or Glance (a check-in note, a recording, an event, a new task, a journal entry being edited). It looks before the download and again after it: "Save or close what you're writing first".
- **Only what the owner signed.** Every installer is signed with a key of its own, for its version, and Cairn has the public half. A changed file, another key, or an old installer under a new number is refused.
- **Phones** still get their app from the server (4.14), which has the new one after the update.
- **A PC with only the app** (4.17) gets only the app. Its server is updated on its own machine, and the app says when (4.17).
- **A Cairn that isn't from an installer** has none of this, such as the owner's own.

### 4.17 A server on another machine (desktop)

For someone whose server runs in Docker (§6), or whose second PC uses the server on the first (owner, 2026-12-30).

- **The installer** has a box, **My server is on another machine**. With it, only the app is installed, and updates bring only the app. It isn't there on a PC that has a server.
- **Connecting** is the main window's first page: run `docker exec cairn pair` on the server, then paste the link it prints, or type the address and the code. A link that's pasted into either field fills both in. A server on a Windows PC gives the same in Settings > Devices. If the link is opened in the PC's browser, that page has a button that copies it.
- **What goes wrong is said there,** with what to check: the network, the server's firewall on port 4182, and a VPN.
- **Setup** (4.14) then runs on this PC like on a server's own, with the backups, the phone and the calendar.
- **Any connected PC may set up the server** (`can_manage`), on Windows too (owner, 2027-01-02): add phones, set the address for away from home and the Google client. One server is one person's, and any connected device could already add and remove others and read everything. Phones may not: they have no pages for it.
- **What a server on a Windows PC keeps for its own PC:** the backups' folder and the recovery key (4.14), and its updates (4.16). Nothing here says when it's behind. `in_container` tells it from one in Docker.
- **Backups of a server in Docker** are turned on from any connected PC. They go to one folder, which is chosen in the server's `.env`. The app says if it's on the same drive as the data.
- **Its recovery key shows once,** on the PC that turns backups on (owner, 2026-12-30). After that only the server has it: `docker exec cairn key`. Unlike a device's token it can't be taken back, so no other PC gets it.
- **Away from home** the person enters the address: Tailscale's (`tailscale serve` on the server), or their own domain with HTTPS. The app asks the server there first, and saves it only if it's the same one. Without one, a laptop away from home says "Can't reach Cairn", because the PC app has no copy of its own (4.9c).
- **When a server in Docker is behind** (2026-12-31), a line at the top of every page but Settings says "Cairn 1.7.0 is available for your server", with **Update**, which opens Settings > Server, and **Later**, which hides it for 7 days. Settings > Server has the one command to run there. The app only compares its own version with the server's, so this asks GitHub nothing, and the app's own update always comes first. It shows on a PC that may manage the server, and goes away by itself once the server is updated. Phones don't show it: their next app comes from the server.
- **The app never updates that server itself:** for that Cairn would need to control Docker, which means everything on that machine.
- **Google** sends the browser back to this PC, not to the server. The app waits for it on a port of its own, passes it on, and shows the server's page.

### 4.18 In a browser

For people without a Windows PC, on Linux above all (owner, 2027-01-01). The server sends the same screens as the desktop app has, to any browser on a computer. Every server does, Docker or Windows. A phone keeps its app: the pages aren't made for a small screen.

- **The address** is `http://localhost:4180` on the server's own machine, `https://<its address>:4182` at home, and the one of Tailscale or a proxy away from home (§6). At home the browser warns once, because the server made its certificate itself. Over plain HTTP from another machine, Cairn only says that the address isn't encrypted, with a button to the one that is.
- **Connecting** takes a code, like any device. The links from `docker exec cairn pair` have it in them and connect at once: one for a browser on that machine, one for others. The second opens a page first that says what the browser will warn about, and it also has the link to copy for the Windows app. Without a link, Cairn's first page says what to run and has a field for the code. A browser that was removed, or lost its cookies, gets that page too.
- **It counts as a PC** everywhere: in the list of devices ("Firefox on Linux"), and for setting up the server (`can_manage`, 4.17).
- **The same as on a PC:** the day, the calendar, History, the journal, Settings and the first setup (4.14), without what only the desktop app can do.
- **Missing, and never shown:** break reminders, games, the browser's own screen time (the phone's still shows), the tray, the day-start popup and shortcuts of Cairn's own.
- **Capture and the journal** are panels at the top right, under the icons that open them. They stay while other pages are looked at, and both can be open. Capture doesn't read the clipboard by itself, because the browser would ask each time. Pasting works.
- **Glance** is a small window of the browser, opened with its own icon in the header. It can't stay on top of other windows.
- **Check-ins** show at the top of the page (4.4). With notifications allowed, one comes as well, unless Cairn is being looked at. Cairn asks once, in a line above the check-in, and Settings has the switch. One that nobody answered stays offered at the top, as in Glance (4.4). Only while Cairn is open in a tab: a closed one needs a push service and a trusted certificate, which the server doesn't have. Not used for 10 min, or closed, the browser gives the check-in back and the phone asks.
- **Shortcuts:** Settings > This browser has the addresses of Capture and Glance, for the system's own keyboard settings.
- **Offline:** nothing is queued except journal entries, which stay in the browser until they're sent. Everything else says that it couldn't be saved.
- **Several tabs** work as one: one of them does the waiting for changes and the check-ins, and tells the others.
- **Updates:** for a server in Docker, the browser asks GitHub once a day for the newest version (4.16's rules: GitHub sees the IP address, and it can be turned off in Settings > Server), and says so like the desktop app does (4.17). A server on a Windows PC is updated by the app there.
- **Google** sends people back to `127.0.0.1`. That's the server when the browser is on the same machine. On another one the page can't load, so Cairn asks for its address and takes it from there (4.10).

## 5. API sketch

```
POST /api/pair                      one-time pairing code → device token
POST /api/pairing-codes             a code for another device → {code, expires_at}
GET  /api/devices                   the paired devices, newest first   DELETE /api/devices/:id   (signs one out, this one too)
GET  /api/devices/me                the device that owns the token
POST /api/browser                   {code, name}: connects a browser, whose sign-in is a cookie   DELETE /api/browser   signs it out (4.18)
GET  /api/changes?since=            waits until another device changes something, 25 s at most → {version, changed}; the desktop keeps one open (4.9)
GET  /api/server                    the computer's name, Cairn's version, whether the first questions are answered, and what's set up on it:
                                    {calendar (one is connected), voice, key_points, unpack}; calendar_available, voice_available and
                                    key_points_available: one can be connected (4.14), it can be downloaded (4.15); in_container:
                                    someone updates it by hand (4.17, 4.18)
POST /api/setup                     the first questions' answers, once: 409 already_set_up after that
GET  /api/server/status             how phones reach it, disk encryption, the backups, and what leaves the server (4.14)
GET  /api/extras                    what can be downloaded onto the server's PC, and how far it is (4.15)
POST /api/extras/:id/download       start, or go on   DELETE /api/extras/:id   stop, or turn off and delete the download
PUT/PATCH /api/backups              a folder (and the first time, the key); PATCH: whether to remind. PUT only on the server's own
                                    PC, or for one in Docker on any PC
GET  /api/backups/key               the recovery key, only on the server's own PC, so never from one in Docker
PUT  /api/tailscale                 {url}: where phones reach the server away from home, or null. Only where the server is set up*
POST /api/phone-link                opens the page a phone is connected from, for 10 min → {url, address, code, expires_at}. Only where the
                                    server is set up*: on any connected PC (`can_manage`, 4.17)
GET  /api/phone-app                 the Android app, for phones that update; its version is in GET /api/server
GET  /api/schedule                  slot instants for the next 7 days, active basics, today's ticked basics
GET/PATCH /api/settings             timezone, day boundary, check-in times and switches, late-night reasons. PATCH takes only what
                                    changed; PUT replaces them all, for apps from before M17
GET/PUT /api/note                   the scratch note (4.9): { text, base? }; empty clears it. base is the text it was typed over: a
                                    change made elsewhere since is kept too. Up to 4000 characters can be typed
GET  /api/basics   PUT /api/basics/:id   list; create or edit (client-generated id; deactivate, never delete)
PATCH /api/basics/:id               only what changed   PUT /api/basics/order   the ones that are on, in their new order
POST /api/devices/heartbeat         {last_input_at, active_seconds, category, game: {id|exe, in_match}|null} (desktop, every 60s)
GET  /api/games   PUT /api/games/:id    game list; create or edit (client-generated id; deactivate, never delete)
PUT  /api/game-sessions/:id         {game_id, started_at, ended_at|null}: written as it starts and ends; safe to replay
POST /api/game-sessions/:id/worth-it {worth_it: yes|meh|no}
PUT  /api/screen-time/:date         {games, youtube, reddit, other} seconds so far: the PC; the larger value is kept
PUT  /api/screen-time/:date/phone   {games, video, social, other} seconds so far: the phone; the larger value is kept
PUT  /api/breaks/:id                {due_at, delivered_at, outcome, deferred_for_game, resolved_at}

GET  /api/today?date=               events, picks, backlog, subtasks, basics, "What's next?" (pending check-in stays in /api/schedule)
GET  /api/days?start=&count=        1–42 logical days (default 7 from today): events and scheduled top-level tasks (Week, Month)
PUT  /api/tasks/:id                 create or edit (client-generated id, safe to replay); never deleted, only dropped
PATCH /api/tasks/:id                only the fields that change; the phone's queue uses it (4.9c)
PUT  /api/tasks/:id/status          {status, done_on?, seen_date?}: changes nothing else, so a tick sent late can't undo an edit; safe to replay
POST /api/tasks/:id/skip            {date: the scheduled_date seen, on?}: a repeating task moves to its next day; safe to replay
POST /api/tasks/:id/keep            Keep after rolling 3+ times: resets rolled_count
PUT  /api/days/:date/picks          {task_ids: [...]} in drag order; tasks left out go back to the backlog
PUT  /api/days/:date/picks/:id      {before}: picks or moves one task, before another pick or last (null, or that pick is gone)
DELETE /api/days/:date/picks/:id    sends one pick back to the backlog
POST /api/tasks/:id/smaller         (M8)
POST /api/events                    create a Google event (client-generated id, safe to replay); without calendar_id on the main calendar;
                                    once: if it's there already, it stays as it is
PATCH, DELETE /api/events/:calendar_id/:event_id   change or delete one (one occurrence of a recurring event); the response carries the Google Calendar link.
                                    Only the fields that change; seen: the time a new one replaces, 409 time_changed if it's not that any more.
                                    A write Google didn't take: 409 calendar_reauth, 502 calendar_failed (try again), 409 calendar_refused (4.10)

POST /api/captures                  {id, text, context, image (base64)} → proposal; same id, same capture
POST /api/captures/:id/confirm      edited items → creates events, then tasks and notes; safe to replay
                                    (a new id saves items made by hand, with no parse)
POST /api/captures/:id/discard
POST /api/voice                     {id, media_type, data (base64)} → {text, audio_id, duration_s, suggested_keep}; same id, same transcript
PATCH /api/audio/:id {keep}         keep for good, or let it go 7 days after recording
GET  /api/audio/:id   DELETE /api/audio/:id   (History)
                                    ?format=ogg for the phone: a browser's WebM has no index, which skipping needs
POST /api/journal                   {id, recorded_at, duration_s, media_type, data} → the entry, status transcribing; same id, same entry
POST /api/journal/typed             {id, written_at, text} → the entry; needs no transcriber; same id, same entry
GET  /api/journal                   every entry, newest first
PATCH /api/journal/:id {text?, key_points?}   put either right   POST /api/journal/:id/retranscribe   DELETE /api/journal/:id

POST /api/checkins/claim            {slot, logical_date} → {claimed, checkin} (first device wins; a released one moves)
POST /api/checkins/answer           {slot, logical_date, answer_id, ...}: works offline (no claim needed); same answer_id updates, a different one is ignored;
                                    audio_ids links the note's clips to the check-in
POST /api/checkins/:id/release      desktop hands an unanswered check-in to the phone
PUT  /api/checkins/:id/mood         {mood}: corrects an answered mood, from History
PUT  /api/basics/:id/log            {logical_date, done}: idempotent, safe to replay from a queue

GET  /api/history?days=&to=          1–120 logical days ending with `to` (default today): check-ins with notes and clips,
                                     basics, tasks done, events (past_events; older days: day_stats counts), screen time by device, games, capture notes
GET  /api/calendar                   connection state and calendars; POST /api/calendar/connect → {auth_url}
PATCH /api/calendar/calendars/:id    {selected?, work?}; PUT /api/calendar/selection {calendar_ids}, for apps from before M17
PUT  /api/calendar/client             {client_id, client_secret}: only on a PC, and not while a calendar is connected (4.10)
POST /api/calendar/disconnect        ends the sign-in at Google (Cairn Test doesn't), clears the cache
GET  /oauth/google                   Google's redirect after sign-in (no token; plain HTML)
GET  /api/alerts                     pending system alerts (calendar re-auth, backup failing); the phone polls on WorkManager sync, the desktop with its schedule (every 10 min) and the main window every minute
GET  /healthz
GET  /openapi.json                   generated from packages/shared
```

**Auth:** single user. Each device gets a random 256-bit bearer token (only its SHA-256 hash is stored) by redeeming a pairing code. Codes come from **Add a device** on any paired device (4.13), and for the first one from `pnpm --filter @cairn/server cli pair-code` on the host (a service has no console to print to); they are single use, expire after 10 min, and pairing locks for 10 min after 10 failed attempts. The installer's key is one too, but longer (24 characters) and valid for 30 days (4.14). A device is listed and removed in Settings, or with `cli devices` and `cli revoke <id>` on the host. Clients keep the token in the OS secret store: Windows Credential Manager on the desktop; on Android, encrypted with an Android Keystore AES-GCM key and stored in DataStore (app backup is off). The server listens on `127.0.0.1`, which `tailscale serve` forwards to, and on one more port for the home network (next paragraph). Never expose the server publicly. CORS allows only the Tauri origin.

**Home network (M13.5, 2026-12-21):** the same API over HTTPS on its own port, with a certificate the server signs itself and keeps in `tls/`, in the data folder or in `CAIRN_SERVER_DIR`. A paired device asks `GET /api/home-network` on each sync for the server's home addresses, its address in Tailscale if there is one (4.14), and the certificate's SHA-256. At home it accepts that certificate only, so another device at the same address gets neither the token nor any data. The phone tries home first when it's on Wi-Fi (2 s to connect, all addresses at once), then its `*.ts.net` address, typed or learned, and looks again on another Wi-Fi or 20 s after a miss. Windows Firewall allows the port only on Private networks and from the same subnet, and the server itself drops connections from any address that isn't private. If the server can't listen there, it logs that and runs on without it. The same port answers plain HTTP with one page, and only while a device is being connected (4.14, M18).

**The desktop app does the same** for a server on another machine that it was connected to at home (M6, 2026-12-30). The Rust shell sends the requests, because a web view can't accept one certificate only.
- **A server on this PC,** or one that's reached over Tailscale only, is asked the way it always was, by the web view.
- **Home first,** half a second ahead of the address for away from home. Away, it looks once a minute whether it's home again.
- **When the server's address changes,** it asks the other addresses of that network, at most once an hour, and accepts only the server's certificate.
- **A pasted link** has the certificate's SHA-256 in it. **A typed code** has a third group of four characters, made from the code and that hash. The app works it out from the certificate it's shown, and sends the code only if it's the same. Someone in between has one guess, at 1 in 810,000.

**A browser (4.18)** has its token in a cookie that the pages can't read, for 400 days from when Cairn was last opened in it. The cookie is given only over HTTPS or on the same machine, and only the server's own pages may use it: a request that another site or another program's page started has no sign-in. The server sends its pages with a policy that lets them load nothing from elsewhere and ask only the server and GitHub (4.16).

**Compression (2026-12-22):** the server gzips its answers for a client that asks for it, as Android's HTTP client and the desktop's web view do by themselves. A phone sync is mostly calendar, which shrinks about six times. Recordings are already compressed and go out as they are.

---

## 6. Operations
- **Hosting now: the Windows desktop.**
  - The server runs as a **Windows service** (WinSW) that starts at boot, before login, and restarts on crash. It runs the committed `HEAD`, exported to `%ProgramData%\cairn\app` (not the repo), on its own port and data folder, so development never touches the live instance. A one-time admin setup lets the owner's own account update and restart only this service, so `pnpm deploy:server` (run `pnpm check`, export `HEAD`, restart; the server snapshots the database before any migration; `-Rollback` restores `app.prev`) needs no admin shell (`deploy/windows/deploy-setup.ps1`, owner's call, 2026-12-14). A deploy also takes along the Android app that `pnpm installer` built last (`dist/phone`), so the owner's phone updates like anyone's (M18). `.env` and `data` stay closed to that account. It runs its own copy of `node.exe` (`%ProgramData%\cairn\runtime`), copied from the active Node 24 at install and update: nvm's Node lives in the user profile, which the service account can't read. Scripts and layout: `deploy/windows/`.
  - STT is whisper.cpp's CUDA build with Parakeet on the GPU, run by the server once per clip (4.9a), so nothing stays loaded between clips. On a PC without an NVIDIA card, the same scripts set up only the program for the processor, and voice and key points are downloads in Settings, as on a friend's server (4.15).
  - Tailscale is installed on Windows with **Run unattended** on (so it's up before login), and `tailscale serve --bg` for HTTPS.
  - Phones on the home network connect directly (§5) once `deploy/windows/home-network-setup.ps1` has added its firewall rule: a one-time admin step.
  - Data lives in one folder (e.g. `%ProgramData%\cairn\`), which keeps the later move to the mini PC a copy-and-restore.
  - The PC may sleep or be off: that's handled as offline (4.9c). Turning sleep off is optional.
- **Hosting for others: the installer (M18).** One file for Windows 11, made with `pnpm installer` (`deploy/installer/`), with one admin prompt and no other downloads. It isn't for the owner's PC, which stays on the scripts above; it refuses to run where there's a Cairn server it didn't install.
  - **Two parts, one version** (the root `package.json`'s): the server as a Windows service (WinSW, LocalService, its own `node.exe`) and the desktop app, both in `C:\Program Files\Cairn` or, with **Change** on the installer's first page, in another folder (owner, 2026-12-23). That one gets the same rights as in Program Files, because the service runs from it, and has to be on a drive in the PC. An update stays where Cairn is. The server listens on `127.0.0.1`, and from the first phone on, on the home network too (4.14). The installer adds the firewall rule for that: this one program and port, Private networks, the same subnet.
  - **The data** is in `C:\ProgramData\Cairn`, which only administrators, SYSTEM and the service can open, except that the person who installed can read the logs: `data\people\1` is this person's (`CAIRN_DATA_DIR`), `data\server` is the server's own (`CAIRN_SERVER_DIR`: its certificate, the backup folder's path and the recovery key).
  - **Only the app,** without a server, for a server on another machine (4.17). Then there's no service, no firewall rule and nothing in `C:\ProgramData\Cairn`.
  - **An update** goes into a second folder next to the running server (`server-a`, `server-b`). Then the service stops, the databases are copied to `data\before-update` (the last three stay), and the service starts from the new folder. If it doesn't answer within a minute, the old version comes back with those copies. An older version doesn't install over a newer one.
  - **Removing it** keeps the data. Installing again picks it up.
  - **The Android app** (`app.cairn.planner`) comes with it, signed with the owner's key, so that a phone accepts the next version. The owner made the key and types its password for each release; without the key no phone can update.
  - **A Google client comes with one that's made for friends** (1.1.0), so they can connect a calendar (4.10): a second one in the owner's project, `INSTALLER_GOOGLE_CLIENT_ID` and `INSTALLER_GOOGLE_CLIENT_SECRET` in the repo's `.env`, because everybody who has the installer can read its secret. The build stops if it's the owner's own, and says so if there's none. A release never has it: Google lets an unverified app have 100 users in all. An update without one keeps the client of the version before.
  - **A release** is made with `pnpm release`: it builds the installer from a clean, pushed commit, signs it, checks the signature with the key that's in the app, and uploads it to GitHub with `latest.json`, which is what an installed Cairn asks for (4.16). It stays a draft until the owner publishes it there. The owner made the update key, keeps it, and types its password for each release; without it no installed Cairn takes another update.
  - **"Cairn Test"** is the same thing under another name, with its own service, port, folders, app and pairing, to try an installer next to a real Cairn.
  - Each build searches what it ships for the builder's account name, PC name, git name and email, and paths, and fails if it finds one.
- **Hosting on Linux: the Docker image** (owner, 2026-12-30: before the first public release). For an always-on machine: a home server, a NAS or a Proxmox VM, x64 for now. `deploy/docker/` has the image, its compose file, how to use it, and a test that tries an image from its first start to an update. On Windows the installer stays the better choice. Still one person per server.
  - **One container** with the server, restic and the program for voice. Voice and key points are downloads as in 4.15, without a graphics card, and stay through updates.
  - **The data** is in a Docker volume by default, or a folder on a Linux drive (`CAIRN_DATA`): `people/1`, `server` and `extras`, as an installed server has them. Backups go to a folder of their own (`CAIRN_BACKUPS`). The container doesn't start without a place for the data, because everything would be gone at the next update. It says so in its log when that place is a Windows or network drive: SQLite is slow there and can be damaged.
  - **It never runs as root:** it gives a new, empty folder to the user `node` (1000) and then runs as that user. A folder that already has something in it isn't touched. Nobody else on the machine but root can read the data.
  - **The address:** a container only sees its own, so `CAIRN_ADDRESS` says where the machine is on the home network. Phones and links get that one. Port 4182 is the home network's, as in M13.5. Port 4180 is only open to the machine itself, for `tailscale serve` or a proxy.
  - **`docker exec cairn pair`** prints what connects a device, valid for 10 minutes: a link for a browser on that machine, one for other computers (4.17, 4.18), the same as a QR code for a phone's camera (4.14), and the code to type. The page behind the link is open as long as the code works. **`docker exec cairn key`** prints the recovery key.
  - **IPv4 only on the home network's port:** over IPv6, Docker can put its own address in place of the sender's, and Cairn only answers the home network.
  - **Nothing counts as "the server's own PC"** (4.14), so its backups are set up on any connected PC or browser, like the rest (4.17, 4.18). `CAIRN_IN_CONTAINER` in the image says so, and that it's updated with Docker.
  - **With each release** (2026-12-31) GitHub builds the image from the same commit on a Linux machine, tries it there, also as an update of the version before, and keeps it as `ghcr.io/shray-sharma/cairn:<version>` (`.github/workflows/image.yml`). The signed Android app in it comes from the owner's PC, through the draft. GitHub and not the owner's own machines, because that's real Linux, needs no login kept anywhere, and is free for a public repo. Publishing the release moves the tag `1` on to it, which the compose file asks for. So an update never goes to a new first number by itself, and the tag never goes back to an older version, which couldn't open a newer database.
- **The pages for a browser** (4.18) are the desktop app's, built with `pnpm --filter @cairn/web build`, and come with the server: in the installer, in the image and in a deploy. `CAIRN_WEB` says where they are, and without them the server answers only the apps.
- **Backups:** a nightly `VACUUM INTO` snapshot plus `data/audio/`, backed up with **restic** (encrypted before upload) to a second disk (`$BackupRoot` in `deploy/windows/common.ps1`, a separate physical disk from the live data). **Off-site:** a daily task under the owner's account (`deploy/windows/backup-offsite.ps1`, 21:30, catches up after the PC was off) mirrors the encrypted repository into Google Drive (the folder given to `backup-offsite-setup.ps1`); the service can't see the Drive folder, which is why it's a separate task. An installed server's backups have the same with `deploy/installer/offsite.ps1`, for whoever wants it: it runs with what Windows brings, and never mirrors over other files or other backups. The restic password stays in the password manager, never in Drive. Retention: 14 daily, 8 weekly, 12 monthly snapshots (`restic forget --prune`). The backups contain mood history and voice recordings, so they are never stored unencrypted off the box. Runs at a set time when the PC is usually on (default 20:00), with a **catch-up run at startup** if the last successful backup is more than 24 h old. **Test a restore once** at M1.
- **Resources:**
  - **On the desktop:** the server should stay small (well under 200 MB of RAM, with no CPU use at idle) so it never affects games. STT loads its model for a clip and lets go of it right after.
  - **In Docker:** about 55 MB of RAM at rest, and 1.5 GB for voice or 3.7 GB for key points while they work.
- **Phone setup** (the app walks a new phone through it, and Settings → This phone has it after that; 4.13):
  - app battery usage set to Unrestricted, and on brands that close apps on their own, that brand's setting (4.13)
  - Tailscale set as always-on VPN
  - local network access allowed, for syncing over home Wi-Fi (Android 17 asks; This phone shows it once the server is on a home network)
  - exact-alarm and notification permissions granted
- **Self-checks** (daily): last backup age and whether the newest one could be opened (every 30 days, M18), the off-site copy (from its log next to the backup folder: never ran, last run failed, or no copy for over 3 days; on an installed server only once it was set up), calendar sync age, time since the phone last synced (over 1 day, or 3 where Tailscale isn't used, because then it only syncs at home). Any failure shows on both devices, so a device that can't reach the server is still reported by the other:
  - **Phone:** one notification and a banner.
  - **Desktop:** a line in the attention color at the top of the main window and in the day-start popup (4.9d), and the tray's attention dot with the message as its tooltip (a waiting check-in's dot wins). "The phone hasn't synced" adds "Check Tailscale on the phone." where the server is reached through it; a failed or stale off-site copy adds "Check that Google Drive is running and signed in."
- **Secrets** (`GOOGLE_CLIENT_ID/SECRET`, `INSTALLER_GOOGLE_CLIENT_ID/SECRET`, `ANTHROPIC_API_KEY`, the restic password) live in `.env`, which is gitignored: the repo's `.env` for development, and `%ProgramData%\cairn\.env` (readable only by admins and the service) for the live service. The coding agent never needs their values.
- **Privacy:** mood and check-in data stay on the server. In v1 only capture contents and task titles are sent to the Claude API. Sending mood data for summaries (v2) must be an explicit opt-in setting.

---

## 7. Milestones
Check-ins come early so mood history starts accumulating as soon as possible. After M3, the order is M3.2, M4, M5, M3.5, M3.6, M9, M10, M11, M12, M13, M13.5, M14, M15, M16, M17, M18, then M7 and M8 when they're wanted (owner's calls, 2026-12-13 to 2026-12-22): daily use first. M7 and M8 aren't needed soon.

| # | Milestone | Done when |
|---|---|---|
| M0 | Skeleton: TS server running as a Windows service, shared schemas + OpenAPI, migrations, device pairing; Tauri shell; Android app shell; Tailscale serve on the desktop | `/healthz` OK over Tailscale; the PC and phone can both pair; the service survives a reboot |
| M1 | **Check-ins + basics, end to end.** Server scheduler + claim; desktop tray + popup + autostart; Android exact alarms, 5-face notification, check-in screen, basics; offline queues; **encrypted backups + self-checks** (mood data starts here) | 4 check-ins/day reach the right device; answers stored; expiry works; a backup restore tested once. **In daily use before M2 ships; M1 fixes take priority over M2 work** |
| M2 | Tasks, Today, Week, ordering, roll-forward, Google Calendar read | Events visible; picks roll over at 5am |
| M3 | Capture on the desktop: bindings (G HUB keys), clipboard text/image, Claude parse, preview, Calendar write. The phone gets no capture flow (4.1) | A Discord screenshot becomes a confirmed calendar event in ≤3 actions |
| M3.2 | Daily use: day-start popup on the desktop (4.9d); the Today widget on the phone (4.11) | The popup shows once on the first PC use of the day and comes back after Later; a task ticked on the widget is done in Plan; an item added from the widget shows up in Plan |
| M3.5 | Voice input: whisper.cpp on the server, push-to-talk on desktop, mic button on phone, wired to capture and check-in notes | A spoken capture becomes a correct preview; Keep toggles per clip; unkept clips are gone after 7 days |
| M3.6 | History page (4.12): mood chart against screen time, basics, tasks and events; the day list; recordings (play, keep, re-transcribe, delete); the `day_stats` calendar snapshot. Also: Delete for tasks, and motion in the design system (`docs/design-system/motion.md`) | A day's check-ins, note and recording show in History; a deleted task never counts as done |
| M4 | Breaks, game detection (list + fullscreen fallback, sessions, watched-game "Worth it?"), screen time | Reminders defer during any listed or fullscreen game; a mouse button's binding unregisters in games; idle resets the timer; sessions logged |
| M5 | Glance window on the 2nd monitor + status tray icon and popover | Glance window reopens where it was left; check-ins also appear inline; the tray state matches what's pending |
| M6 | **The Docker image** (§6): 1. the image, its compose file and a test (2026-12-30); 2. the desktop app with a server on another machine (4.17; 2026-12-30): an installer with only the app, connecting with a link, and phones, backups and Google set up from there; 3. an image with each release, and the app saying when the server needs an update (4.17; 2026-12-31). | Someone with a Linux machine has their own Cairn from one compose file, and updates it with one command |
| M7 | Android extras: Health Connect (sleep, steps) | Last night's sleep shows in History |
| M8 | Make it smaller (4.7), moved out of M4 (owner's call, 2026-12-13) | A task's first step is under 2 min and shows first under its task |
| M9 | From the 2026-12-14 review: UI regression tests and the no-admin server deploy first; then the Goals list, the two widgets and their reconnect, phone screen time (4.6c), `past_events`, the mood band, the day-end and late-night reasons settings, the off-site backup | A UI change is checked by `pnpm check` without the owner's PC; a widget reloads within a few minutes of Tailscale returning; phone screen time shows in History |
| M10 | Import Daylio and Finch history (design: 2026-12-14): `cli import daylio <file>` / `cli import finch <folder>` show what they'd add; `--yes` snapshots the database to `backups/pre-import/` and adds it | An export's Daylio moods show on the History chart (All), marked as imported |
| M11 | Google events: create, edit and delete in Cairn (4.3), Open in Google Calendar | An event moved in Cairn shows at its new time in Google Calendar |
| M12 | Voice journal (4.9e): the journal window, recording in the background on the phone with an upload queue, transcription after saving, History's Journal tab, Talk about it. Voice in capture and push-to-talk stay for later | A 10-minute entry recorded on the phone with the screen off, and one recorded on the PC, both show in History with transcripts |
| M13 | Journal key points (4.9e): a local model lists the key points of each longer entry; History shows them in place of the transcript | A new entry shows its key points within a minute of its transcript, and correcting the transcript writes new ones |
| M13.5 | Home Wi-Fi for the phone (§5): the server's own certificate and home port, the phone trying home before Tailscale | With Tailscale off on the phone, it syncs at home |
| M14 | Today on the phone (4.13), in three parts: seeing the day; changing it; adding to it. The phone runs a release build from here on | You plan and finish a day on the phone without opening the PC |
| M15 | The calendar on the phone (4.13), in two parts: seeing it; changing events | An event made on the phone shows in Google Calendar and on the desktop, and one moved on the phone shows its new time in both |
| M16 | History and the journal on the phone (4.13), in two parts: looking back; the journal and patterns | You correct a mood and find an old entry on the phone |
| M17 | Settings on the phone, and devices (4.13), in two parts: the settings every device shares; devices and setup | A check-in turned off on the phone is off on the PC too, and another device connects with a code from Settings instead of a command |
| M18 | The installer (4.14, §6), in three parts: the PC by itself; backups and the Server page; the phone. For a few friends, each on their own PC | On a PC that has never had Cairn, you get from the installer to a check-in on a phone without a command line |
| M19 | What friends don't have yet. First the journal for everyone (4.9e), in three parts: typed entries; voice as a download, without a graphics card; key points as a choice of its own. Then events without Google, and restore, move and delete | An entry typed on a phone in airplane mode is in the PC's journal later, and one spoken on it becomes text on a PC without a graphics card |
| M21 | Repeating tasks (4.2b), in two parts: the server and the PC; the phone, also offline | A task ticked has its next day on the calendar, and is a pick when that day starts |
| M22 | Downloads and updates (4.16, §6): releases on GitHub, an Update button, a Google client of one's own | An installed Cairn gets the next version with Update, and nobody had to send a file |

| M23 | Cairn in a browser (4.18): the pages from the server and a sign-in for them; check-ins, Capture, the journal and Glance there; Google and updates. Before the first public release (owner, 2027-01-01) | Someone with only a Linux machine and a phone gets from `docker compose up` to a check-in |

**Scope warning:** the main way this project fails is never reaching daily use. M1 is the minimum useful system: keep it small, ship it, live with it, and only then build M2.

## 8. Deferred (v2+)
- "Quick" tag for tasks of about 5 min, with a filter for when you only have a few minutes
- Trends view (mood by time of day and weekday; correlations with basics, sleep, late nights, tasks done). Basics, long games, long screen time, late nights and work events against mood are built: History's What goes with mood card (4.12, 2026-12-17). Still later: weekday and time-of-day patterns, sleep, late nights and tasks done against mood.
- Weekly Claude summary, and a monthly job that analyzes the **raw data plus the weekly summaries** (code computes the stats, Claude interprets them, with caveats when there isn't much data). Optional: gentle flag on a sustained low stretch; optional clinician-friendly export.
- Projects with notes and a visible next action
- Sleep tracker integration through the vendor's web API
- Adaptive check-in times based on wake time
- Obsidian export (one markdown note per day)
- **Discord as a capture source:** a bot that forwards messages to `POST /api/captures`, so plans made in Discord land in the same preview and confirm.
- Editing whole recurring series, guests and reminders in Cairn (M11 covers single events and links to Google Calendar for the rest)
- **Explicitly not planned:** low-energy mode (owner's decision)

## 9. Notes for the coding agent
- Keep dependencies minimal and pinned.
- **Every API payload is defined once** as a zod schema in `packages/shared`. The server validates with it, the web UI imports its types, and the Android client is generated from the OpenAPI doc. Never hand-write a duplicate type.
- Every scheduled job must be **idempotent** and safe after downtime: on startup, reconcile missed check-ins as `expired` instead of firing a burst.
- Use the logical-date helper everywhere. Write tests for the 5am boundary and DST changes.
- No hardcoded seed data. Onboarding writes the settings, basics and check-in times.
- **UI copy: clean, plain, minimal.** Say only what's needed. No filler or encouragement lines ("No wrong answer", "Thanks for being honest"), no slang, no exclamation marks, never scolding. Answer buttons are plain **Yes** / **No** or a short verb ("Done", "Skip"). Confirmations are one word ("Added"), and only where the result isn't already visible: an answered check-in just closes. A message of one sentence (a confirmation, an error, an empty list) has no period; with two sentences both keep theirs, and so do explanations (owner's call, 2026-12-26). A text that wraps never ends on a single word: shorten or rephrase it (owner's call, 2026-12-22). A one-letter unit has no space before it: "1h 30m", "2h ago", "30s", "10g"; "30 min" keeps its space (owner's call, 2026-12-22). Where something is has ">" between the pages: "Settings > Devices" (owner's call, 2026-12-23).
- **Phone screens are designed and checked at 360 × 780 dp,** the size of a Galaxy S24. The picture tests use that size, and fail where a text ends on a single word.
