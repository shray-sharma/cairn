# Platforms

How the tokens land on each surface. `tokens.json` is the single source: generate platform files from it rather than copying values by hand.

## Desktop app (Tauri + React)

- **CSS custom properties named after the tokens**: `--bg`, `--surface`, `--text-muted`, `--accent-soft`, `--radius-lg`, `--space-4` and so on. Generate `apps/web/src/tokens.css` from `tokens.json`; components use only `var(--…)`.
- **One wrapper component per design-system component**, in `apps/web/src/ui.tsx`: `Button` (`kind`: primary, secondary, quiet, night; `size`: md, sm, touch), `IconButton`, `TextInput`, `Field`, `Checkbox` (`shape`: square, round), `Select`, `SearchSelect`, `Chip`, `Faces`, `SectionTitle`, `TaskRow` (`variant`: card, row, compact), `Toast` (`useToast`), `ScreenSplit`, `MoodFace`, `ProgressBar`; `ClipItem` and the History chart have their own files. Motion pieces (`Collapse`, `useLeaving`, `.appear`) are in `motion.tsx` (see `motion.md`). Screens use these with props and never style raw buttons or inputs; a new look is a new prop, styled in one CSS block per component.
- **Renames from the current `styles.css`:** `--surface-2` → `--surface-raised`, `--muted` → `--text-muted`, `--error` → `--danger`. All other names already match.
- **Inter** is bundled (`@fontsource-variable/inter` or the files), not loaded from Google at runtime: the app must work offline.
- **Focus:** 2 px `accent` outline, 1 px offset, on buttons, toggles and selects (`:focus-visible`). Text fields instead brighten their border to `text-muted`, with no ring: the caret already marks them, and a ring on every field being typed in is loud.
- **Windows Cairn draws itself** (popups, the capture window, the Glance window) use `surface` with a 1 px `border`, `radius-xl` and `shadow-popup`. Popups appear bottom-right, 16 px from the work-area edge, 360 px wide, and never take focus. The capture window is the one translucent surface: a Windows acrylic backdrop under `surface` at about 78% opacity, like the calendar flyout, with a hairline of `text` at 10%. Text sits on that tint, never on raw acrylic.
- **Native Windows notifications** (Action Center toasts) are only a fallback for when no Cairn window can show something, and for system alerts (calendar re-auth, a failed backup). Windows draws them in its own style: set the app name to "Cairn" and the app icon, and follow the copy rules. Don't try to color them.

**The installer's window** (`deploy/installer/window.nsh`) is 480 × 256 px on every page, so that it stays still. The mark at 56 px is at the left, then a `title` line, `body` text in `text-soft`, and the buttons at the bottom right. Its title bar has the color of `bg`. It has Segoe UI, because Inter isn't on a new PC.

## Tray icon (Windows)

The app icon itself (`cairn-app-icon.svg`), so it's the same Cairn as everywhere else (owner, 2026-12-30). Its square makes it read on a dark and a light taskbar, so there's one set. Made by `node scripts/desktop-icons.ts` from the SVG and tokens; don't hand-pick colors.

| State | Icon |
|---|---|
| Idle | The app icon |
| Check-in waiting | The stones shifted left + a `text` dot at the top right. Not `accent`: it's lost beside the stones |
| Break due, or a server alert | Same shape, `attention` dot |

The tooltip follows the copy rules: "Next: Dentist 3:00 · 2 picks left".

## Android app (Compose)

- **Turn off dynamic color** (Material You). Cairn's colors stay the same whatever the wallpaper.
- **Always dark:** apply the dark scheme even when the system is in light mode.
- **Material 3 color scheme mapping:**

| M3 role | Token |
|---|---|
| `background`, `surface` | `bg` |
| `surfaceContainer`, `surfaceContainerLow` | `surface` |
| `surfaceContainerHigh`, `surfaceContainerHighest` | `surface-raised` |
| `onBackground`, `onSurface` | `text` |
| `onSurfaceVariant` | `text-muted` |
| `primary` / `onPrimary` | `accent` / `on-accent` |
| `primaryContainer` / `onPrimaryContainer` | `accent-soft` / `accent-strong` |
| `secondaryContainer` / `onSecondaryContainer` | `event` / `event-text` |
| `tertiaryContainer` / `onTertiaryContainer` | `night` / `text` |
| `outline` | `border-control` |
| `outlineVariant` | `border` |
| `error` / `onError` | `danger` / `bg-sunken` |

  Roles M3 doesn't have (`attention`, `night-surface`, `night-border`, `divider`, the screen-time categories) go in a small `CairnColors` object provided through a `CompositionLocal`.
- **Typography:** `headlineSmall` = page-title (28 sp), `titleLarge` = title, `titleMedium` = item, `bodyLarge` = body at 15 sp, `bodyMedium` = secondary, `bodySmall` = caption, `labelLarge` = item (M3 buttons use it), `labelMedium` = secondary (chips), `labelSmall` = overline. Bundle Inter as a font resource.
- **Shapes:** `extraSmall` 6 dp, `small` 8 dp, `medium` 12 dp, `large` 14 dp; chips and faces use `CircleShape`. M3 buttons default to a full pill whatever the theme says, so pass `radius-md` to buttons explicitly.
- **Tab bar** (`MainScreen.kt`): `surface` with a 1 dp `border` line on top, and five equal places: two tabs, Add, two tabs. The last two are Journal and History. Add is a button: the same pill filled with `accent`, its icon in `on-accent`, its label in `text`. On Journal it's a mic, "Record", or a pen, "Write", without voice. Each tab is a 20 dp icon in a 56 × 30 dp pill over a `caption` 500 label, `text-muted`; the chosen one is `accent-strong` on an `accent-soft` pill. What scrolls under it fades over 24 dp.
- **A line over the tab bar** (`UpdateLine`) is for news about Cairn itself that belongs to no tab, today only a newer version: the tab bar's `surface` with the same line on top, `body` text at the left, a secondary and a quiet Button at the right. It's the same on every tab and pushes nothing on them down. One at a time, and it can always be put off. **The PC has the same** (`.update-line`) at the top of the main window's pages, over the server's alerts: a box in `surface` with a `border` line, the text at the left, a secondary and a quiet Button at the right.
- **Views of a tab** (`Segments`: Agenda, Day, Month): they fill the row in equal parts. A menu beside them keeps its own width at the right.
- **A header icon that's switched on** (Hide work): the accent-soft pair with an `accent-border` line and an 8 dp radius, and a crossed-out icon, so it doesn't rest on color.
- **Calendar days** (`CalendarScreen.kt`): the chosen day has the accent-soft pair with a 12 dp radius. In the month, today is a filled `accent` circle. Under the number, 5 dp marks: a filled `event-text` dot for an event and a `text-muted` ring for a task, told apart by shape as well as color.
- **dp = px:** the token values are used as dp and sp one to one.
- **XML resources** (the adaptive-icon background, notification layouts) can't read Compose constants. Generate `res/values/cairn_tokens.xml` from `tokens.json` alongside the Kotlin file.

## Android notifications

Android draws the notification shade in the system's style (One UI light or dark), so a notification can't use Cairn's background. Keep it consistent through the icon, accent, shapes and words instead.

- **Small icon:** a vector drawable of `cairn-glyph.svg` (white on transparent; Android tints it). **Accent:** `setColor(accent)`, which colors the icon and app name.
- **Mood check-ins:** `DecoratedCustomViewStyle` with a custom layout: the question as the title (`title` copy, e.g. "How's the afternoon?"), then the five mood faces as image buttons in one row, 48 dp high. The faces (`res/drawable/face_1.xml` to `face_5.xml`) are drawn like the app's, 40 dp across or less where five don't fit. They're always gray: the eyes and mouth in the shade's text color, and the circle in the same color at 14%, so they read on a light and a dark shade. Tapping the body opens the full check-in screen.
- **Late-night check-in:** a standard notification with two actions, **Yes** and **No**, titled "Do you actually want to be up?", with its time as the sub-text beside the app's name.
- **Channels:** "Check-ins" (default importance), "Late night" (default importance) and "System" (low: calendar re-auth, backup problems). All silent by default with no vibration; the owner can turn sound on per channel in Android settings.
- **Copy rules apply in full:** no emoji, no exclamation marks, no counts of missed check-ins.

### What Android lets an app style

How the "styled" notifications in other apps are made, and which Cairn uses:

| Technique | Used by | Cairn |
|---|---|---|
| Accent color on the icon and app name (`setColor`) | Almost every app | Yes: `accent` |
| Colored background (`setColorized`) | Spotify, YouTube Music, Google Maps, call apps | No: Android only honors it for media players and foreground services, which check-ins aren't |
| Custom layout inside the system frame (`DecoratedCustomViewStyle`) | Fitness and weather apps, Samsung apps | Yes: the five faces |
| Large icon or big picture (a bitmap beside or below the text) | Messaging avatars, Duolingo, news apps | Optional: the app icon as the large icon on check-ins, for a touch of brand color in a light shade |
| Live Updates (progress or timer chip in the status bar) | Uber, Google Maps, food delivery | No (the Start timer was dropped) |
| Home-screen widget (fully custom, Cairn's colors) | Most apps with strong branding | Yes: the Today and Agenda widgets (SPEC 4.11) are where the full palette shows on the phone. Surface background with the home screen's own corners, text and accent tokens; circles as in the app, events are event-colored pills, and today's date is accent-strong |

## App icon

- **One drawing at every size,** from the 16 px tray to the phone (owner, 2026-12-30). `cairn-app-icon.svg`: four uneven, hand-stacked stones, three teal and a small `lantern` one on top, on `bg`, in a rounded square. Each stone's shadow fills the gap to the one below, which keeps them apart at 16 px.
- **Android adaptive icon:** background layer `bg`; foreground layer the stones inside the 66 dp safe zone. **Themed (monochrome) icon:** `cairn-glyph.svg`.
- **Windows:** an `.ico` with images from 16 to 256 px, made from the SVG by `node scripts/desktop-icons.ts`. Not on transparent: an `.ico` can't follow the taskbar theme, and `accent` alone disappears on a light taskbar.
