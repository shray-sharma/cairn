# Cairn

Cairn is a personal planner and mood tracker on a Windows desktop app (Tauri + React), an Android app (Kotlin + Compose) and their notifications. This system keeps all of them looking and sounding like one product. It is built from the shipped desktop stylesheet (`apps/web/src/styles.css`), the v1 mockups and the app icon.

**One theme: dark.** Cairn is used late at night, often next to games, so v1 has no light theme. Every token here is the dark value. The one exception is the `tray-…-light` tokens, which color Windows tray icons on a light taskbar.

**The palette** is light in feel though dark in value: neutral graphite surfaces, one muted teal for what you act on, and color kept to small marks (an event tag, a guessed date) and the mood you pick. Nothing large is saturated. The lantern red stays in the app icon as identity, never as a warning.

## Principles

1. **Calm, not cheerful.** Low contrast between surfaces, one accent hue, no celebration. The app should feel like a quiet tool, not a coach.
2. **Facts, not verdicts.** Show what happened plainly, a low mood included, without alarm: no red for overdue or missed things. A number is fine where it helps ("Backlog · 10"), as plain muted text: no badges, and no counts of what was missed. `danger` is for real errors only.
3. **One obvious next action.** Each surface has at most one `accent` fill. Everything else is secondary or quiet.
4. **Same shapes everywhere.** A mood face, a basic chip or a task row looks the same in the Glance window, a popup, the phone and a notification, so nothing needs relearning.
5. **No native chrome.** Every control is drawn by Cairn: dropdowns (Select), time and date pickers (TimeInput, DatePicker), hover hints (Tip), right-click and tray menus, scrollbars. A system-drawn popup or menu looks like a different app. The only exceptions are what Windows owns outright: notifications and the taskbar.

## Voice and copy

Clean, plain, minimal. Say what's needed and stop.

- **Buttons:** Yes / No, or a short verb: Done, Skip, Start, Save, Add 2 items. Never "Let's go!" or "Yeah, I do".
- **Questions:** short and direct. "How's the afternoon?", "Do you actually want to be up?", "Call it after this one?"
- **Confirmations:** one word ("Added"), and only where the result isn't already visible. An answered check-in just closes.
- **Periods:** a message of one sentence has none: a confirmation, an error or an empty list ("Added", "Couldn't save", "No picks"). With two sentences both have theirs ("Can't reach Cairn. Last synced 8:40 AM."). Explanations, instructions and the server's alerts are text, and keep them.
- **Never:** encouragement lines ("No wrong answer"), thanks for answering, slang, exclamation marks, emoji, guilt ("You missed 3 check-ins").
- **Numbers and times:** "55 min", "7:42", "6h 12m", "30s": no space before a one-letter unit. Clock times in 12-hour format with AM/PM ("4:00 PM").
- **Where something is:** the pages with ">" between them: "Settings > Devices", never "Settings, Devices". A button that opens the page is better still.
- **Case:** sentence case everywhere. Overlines (section labels) are the only uppercase text.

## Color

Use tokens by role, never by hex.

| Layer | Token | Where |
|---|---|---|
| Ground | `bg` | Windows, screens, the Glance window |
| Raised | `surface` | Cards, popups, toasts, notifications |
| Controls | `surface-raised` | Inputs, secondary buttons |
| Lines | `border`, `border-strong`, `divider` | Decorative outlines and rules |
| Must-see lines | `border-control` | Input outlines and unchecked checkboxes |

- **Text:** `text` for anything you act on, `text-muted` for supporting text, `text-subtle` only for done or past items, `text-soft` for chip and secondary-button labels.
- **Accent (muted teal):** primary button fill (`accent` + `on-accent` text), focus rings, checkmarks, progress. Selected or done states use the soft pair: `accent-soft` fill, `accent-border` outline, `accent-strong` text.
- **Lantern (red):** identity only: the app icon's top stone, the cover, the glow around the 02:00 check-in. Fills and large shapes, never small text, never a button and never a state. Because Cairn's red means "Cairn", it can't also mean "wrong": errors use the lighter rose `danger`, always with an icon and words.
- **Events (blue):** calendar items only: `event` fill with `event-text`.
- **Night (plum):** the 02:00 check-in only: `night-surface` popup with a `night-border` outline, and the `night` fill on the choice that leads somewhere.
- **Attention (amber):** something needs you but nothing is wrong (offline, re-auth, pending dot). It's a filled bar only in a Notice, while changes get lost.
- **Screen-time categories:** `cat-games`, `cat-youtube`, `cat-reddit`, `cat-twitch`, `cat-social`, `cat-video`, `cat-other`, always with a text label next to the swatch. The phone's Browser uses `cat-reddit`.

**Mood colors (picked and recorded answers only).** A mood that was picked or recorded shows in its color: `mood-1` (Awful, orange), `mood-2` (Bad, light amber), `mood-3` (Meh, gray), `mood-4` (Good, light blue), `mood-5` (Great, blue). Orange to blue, not red to green, because red against green is the pair that red-green color blindness hides; checked with a deuteranopia simulation, the closest two moods stay well apart. Every face keeps its mouth too, so color is never the only cue. The faces you answer with (MoodPicker, notifications) are gray until one is picked, so the question never leads the answer (owner, 2026-12-17 and 2026-12-22).

Contrast: every text token meets 4.5:1 on `surface` and `bg`. `border` and `border-strong` don't meet 3:1, so they are decorative only: a control outlined with them must also be recognizable by its fill or label.

## Typography

One family: **Inter** (Google Fonts; bundle it in both apps). Fallbacks: Segoe UI on Windows, Roboto on Android.

| Style | Size / line | Weight | Use |
|---|---|---|---|
| `page-title` | 26/32 | 600 | One per screen (28 on phone) |
| `title` | 18/24 | 600 | Popup questions, notification titles |
| `item` | 15/22 | 500 | Task titles, primary buttons |
| `body` | 14/20 | 400 | Default (15 on phone) |
| `secondary` | 13/18 | 400 | Supporting lines, chips |
| `caption` | 12/16 | 400 | Timestamps, legends; the minimum size |
| `overline` | 11/14 | 500, +0.08em, uppercase | Section labels in `text-muted` |
| `numeric` | 22/28 | 600, tabular figures | Timers, totals |

Only three weights: 400, 500, 600.

## Spacing and shape

- **4 px grid.** `space-4` (16) pads cards and the Glance window, `space-5` (20) pads popups, `space-6` (24) separates sections on full screens.
- **Radii grow with the container:** `radius-sm` inputs, `radius-md` buttons, `radius-lg` cards and rows, `radius-xl` popups, `radius-full` chips and faces.
- **Depth:** surfaces are separated by color steps, not shadows. `shadow-popup` is only for desktop windows that float over other apps.
- **Hit targets:** at least `size-touch` (44) on phone; 32–36 on desktop for chips and small buttons.

## Iconography

- **Line icons**, 2 px stroke, round caps and joins, at 16 px (20 in nav and notifications), drawn in the current text color. Use Lucide (`lucide-react` on desktop, the Lucide Android set or Material Symbols Rounded at weight 400 on phone) and pick the closest match so both apps read the same.
- **No emoji** anywhere in the UI or notifications. The ✓ glyph on ticked chips is a text character, not an emoji.
- **Mood faces** are the product's one custom icon set: see the MoodPicker component.
- **App icon and glyph:** see the Logo assets. The full-color icon is for launchers, the taskbar and the Windows tray; the single-color glyph is for the Android notification icon and themed icons.

## Motion

Nothing jumps: things arrive, leave and change size smoothly, and every feature is designed with that in mind from the start. Short and functional: 120 ms for state changes and leaving, 180 ms for appearing, 240 ms for size and position, never longer (except the Glance check-in pulse). No bounce, no celebration. Reduce-motion makes everything instant. Tokens, the nine patterns and how to build them on each platform: **`motion.md`**.

## Platform notes

The **Platforms** section maps these tokens to CSS custom properties, the Compose theme, Android notifications and Windows popups and tray icons.
