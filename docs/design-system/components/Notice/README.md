# Notice

A filled bar for something that's wrong right now and makes what you do get lost. There's one use so far: the desktop can't reach the server.

- **Why it's loud:** a line of red text at the top of Glance went unnoticed while every tick failed (2026-12-26). It's the only filled `attention` surface, and it's gone as soon as the server is back.
- **Look:** `attention` fill with `bg` text and a line icon, a bold title and one line under it: "Can't reach Cairn", "Task changes aren't saved". The icon and the fill say it too, not only the color. No button: it goes by itself.
- **Where:** in Glance across the whole width under the header, above what scrolls. In the main window under the page's title, as wide as its words, and it stays in view while the page scrolls. In the day start popup above the picks.
- **With it:** each change that fails is named in a Toast.
- **Desktop:** `Notice` and `AwayNotice` in `ui.tsx`.
- **Not for** the server's alerts or the phone's sync line: nothing gets lost there, so those stay quiet lines.
