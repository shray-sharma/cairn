# ClipItem

A recorded clip from a check-in (History): a player, optionally its words, and a line of tools.

- **Player:** a Play/Pause IconButton, a thin track (4 px, `bg-sunken` with an `accent` fill, `radius-full`) that you click to seek, and the time in `caption` tabular figures ("0:12 / 1:05"). The fill follows playback directly, with no easing (motion pattern 8). Only one clip plays at a time.
- **Meta line:** where it came from and how long it stays, in `caption` `text-muted`: "Evening check-in · Fri, Dec 11 · Goes in 5 days". A kept one says nothing: the chip does.
- **Tools:** **Keep** as a Chip (a toggle, like basics), and Delete as a trash IconButton that asks once in place: "Delete the recording?" **Yes** / **No**. A deleted clip in a list leaves with motion pattern 3.
- **Under a check-in** the note already says what the clip says, so the transcript is left out and the clip sits on a `surface-raised` panel with `radius-md`.
- **Found by the journal's search** a check-in's note is a card like an entry: the player if it was said, its words in `body`, then the mood's face (20 px) and "Evening check-in · Fri, Dec 11" in the meta line. One said in several recordings has its words first and each clip on a panel under them.

**Phone** (`Player.kt`, `JournalCards.kt`):

- **Player:** Play and Pause in `text`, 48 dp to touch, the icon lined up with the words below it. The track is 4 dp in a 44 dp touch area, `bg-sunken` with an `accent` fill: tap it, or drag along it and let go. The time is `caption`. "Loading…" takes its place when fetching takes over 0.4 s.
- **A journal entry** is a card: the player (none for a typed one), its words in `body`, then a line with when it was in `caption`, **Edit**, and ⋯ (see IconMenu) for what isn't needed often. **Edit** opens what's showing. Key points are edited as the list they are, each a field without a box of its own (`PointsField`): on the PC inside one TextInput box, on the phone on the entry's own page. Delete asks in place of that line.
- **A check-in's clip** is on a `surface-raised` panel under its note: the player, then "Goes in 5 days", the **Keep** chip and the trash.
- **A check-in's note found by the search** is a card: the player, its words, the mood's face with where it's from, then the line of tools.
- **Recording** fills the page: a `lantern` dot with "Recording", the time at 44 sp, and 30 bars in `accent` for the last three seconds, 6 to 48 dp tall with the sound. They follow it directly (motion pattern 8).
