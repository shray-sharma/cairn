# Logo

Cairn's mark is a cairn: a stack of uneven, flat stones like the ones hikers leave to mark a trail. The stones differ in width, thickness and tilt, and some overhang the one below; it should look stacked by hand, not drawn with a compass. It has four stones, so that they can still be told apart at 16 px.

- `cairn-app-icon.svg`: the full-color app icon, at every size. Three stones in tints of `accent`, each with a darker teal shadow that reaches the stone below, topped by one small `lantern` stone, on a `bg` rounded square (radius 112 on 512). For the taskbar, the Start menu, the Windows tray, the installer and the Android adaptive icon (stones as the foreground layer on a `bg` background layer). In the tray, a dot at the top right says that something is waiting (platforms.md).
- `cairn-glyph.svg`: the same stones in a single ink, drawn in black (#000000), a little thinner because there's no shadow to part them. Recolor the whole shape to one ink. For the Android notification icon (white; Android tints it) and the themed (monochrome) launcher icon.

Never redraw, stretch, outline or add text to the mark. After a change, run `node scripts/logo-vectors.ts` and `node scripts/desktop-icons.ts`.
