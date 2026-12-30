# Notification

How Cairn's Android notifications look inside the system shade, which Cairn doesn't control.

- **Android draws the card** (background, corners, font) in the phone's own light or dark style. Cairn supplies the parts that carry its identity:
  - the small icon (`cairn-glyph`, white on transparent)
  - the accent color (`setColor(accent)`), which Android darkens automatically on a light shade so it stays readable (shown here as a darker teal)
  - the five mood faces as image buttons
  - the words
- **Mood check-in:** title = the question; body = the five faces, 40 dp in a row 48 dp high (a little smaller while it's closed, where there's less room), gray in the shade's own text color, never colored by mood. Tapping the body opens the full check-in.
- **Late-night check-in:** its time beside the app's name, the question as the title, and two plain actions, **Yes** and **No**.
- **System alerts** (calendar re-auth, backup failing): one plain action naming the fix ("Fix", "Open").
- **Silent by default**, no badges or counts, no emoji, one notification per check-in (it replaces, never stacks).
- **Why not a colored background:** Android only colorizes notifications for media players and foreground services. Cairn's identity on the phone comes through the icon, the accent, the faces, the words and (in M7) the home-screen widget.
- **Desktop equivalents** are Cairn's own Popup windows, not Windows toasts (see Platforms).
