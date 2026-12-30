# Toast

A short line at the bottom center of a window for a result that has just left the screen, with at most one way back.

- **Use it only when something disappears** and you might want it back: "Deleted" with **Undo**, or "Skipped" with **Undo** for a repeating task. A result you can already see gets no toast (copy rules: confirmations only where the result isn't visible). On the phone, "Added" has no action: it shows when what was added isn't on Today.
- **Look:** `surface-raised` fill, 1 px `border-strong`, `radius-md`, `secondary` text in `text`, height `size-control`. The action is a quiet small Button. No shadow: it sits inside the window.
- **Motion:** appears (pattern 2), stays 6 s, fades out over `duration-fast` (pattern 3), or right after its action is used. One at a time: a new one replaces the old.
- **A change that wasn't saved** (desktop): "Not saved: Book a haircut", with a warning icon, an `attention` border and a Close button. After more than one it has the latest and a count: "Not saved: Buy stamps and 1 more". It stays until it's closed or everything in it has been saved after all. It says what to do again, so it always names the thing.
- **Phone:** `Toast` in `Components.kt`, above the navigation bar. It stays longer when the phone's accessibility settings ask for it.
- **Desktop:** `useToast()` in `ui.tsx`; render its `toast` once per screen.
