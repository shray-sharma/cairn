# Tip

The hover hint on icon buttons and the occasional explanation ("Already 3 picks", "Guessed. Check it."). Never the system tooltip (`title`), which Windows draws in its own style.

- Set `data-tip` on the element; one shared Tip per window shows it (`chrome.ts`).
- `caption` type in `text` on `surface-raised`, 1 px `border-strong`, `radius-sm`, `shadow-popup`, 4 × 8 px padding, at most 240 px wide. Centered under the element, 6 px away, or above it when there's no room.
- Appears after 600 ms of hovering; any press, key, scroll or leaving hides it. It never takes the pointer.

**Right-click menu** (also `chrome.ts`): nothing outside text fields, since the page's own menu (Back, Reload, Print) means nothing here. In a text field: Cut, Copy, Paste and Select all in the IconMenu popover, each with its shortcut in `caption` `text-subtle`; unavailable ones in `text-subtle`.
