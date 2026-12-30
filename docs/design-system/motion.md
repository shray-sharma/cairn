# Motion

Motion in Cairn is there so nothing **jumps**: things arrive, leave and change size smoothly, so the eye can follow what happened. It never celebrates, bounces or asks for attention. If you notice the animation itself, it's too much.

Every feature is designed with these rules from the start, not polished afterwards. A change that adds, removes, opens, closes or reorders something on screen names its motion in the plan.

## Tokens

From `tokens.json` (`motion`): CSS `var(--duration-fast)` etc., Compose `CairnTokens.DurationFast` etc.

| Token | Value | Use |
|---|---|---|
| `duration-fast` | 120 ms | Hover, press, toggles, color and opacity; anything leaving |
| `duration-base` | 180 ms | Things appearing: popovers, menus, a new row, a page or tab |
| `duration-slow` | 240 ms | Size and position: a section opening or closing, a row collapsing as it leaves, reordering |
| `ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | The default: entering, expanding, moving |
| `ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | Leaving only |
| `ease-standard` | `cubic-bezier(0.4, 0, 0.2, 1)` | State changes on something that stays: color, check fill, a chevron turning |

Nothing in the UI takes longer than 240 ms. The one exception is the check-in pulse in the Glance window (below).

## Patterns

1. **State change** (hover, press, selected, checked, focus border): `duration-fast`, `ease-standard`, on color, background, border and opacity only. Never animate layout for a state change.
2. **Appear** (popover, menu, tooltip, a new row, a page): fade in with a 4 px rise, `duration-base`, `ease-out`. Popovers rise from the side they're anchored to.
3. **Leave** (a closed popover, a deleted row, a dismissed card): faster than appearing, `duration-fast` fade with `ease-in`, no movement. A row in a list also **collapses its height** over `duration-slow` so the rows below slide up instead of jumping. Update the data after the animation, not before.
4. **Open and close** (a fold, an expanded day, a note opening under a check-in): animate the height between 0 and its natural size over `duration-slow`, `ease-out`, with the content fading in. A chevron turns over `duration-fast`.
5. **Finishing something** (ticking a task, answering a check-in): the result shows first, then it leaves. A ticked task fills its circle and dims, stays put for a beat so the tick is visible, then leaves as in 3. Never remove a thing in the same frame it's acted on.
6. **Reorder** (drag, move up/down, auto sort): rows slide to their new place (`duration-slow`, `ease-out`) instead of swapping instantly.
7. **Page and tab switch** (Plan, History, Settings tabs): the new content fades in over `duration-base`. No slides between pages; the header stays still.
8. **Live values** (the recording level meter, timers): follow the value directly with a short linear transition (80 ms) or none. They're data, not motion.
9. **Pulse** (only a new check-in in the Glance window): opacity 1 → 0.7 → 1 over 1.6 s, twice, then still.

## Don'ts

- No bounce, overshoot or spring wobble. No scale-up "pop" on success.
- No motion that loops (except the pulse above, twice).
- No delays before something you asked for appears. A delay is only for letting a result be seen before it leaves (pattern 5).
- Don't animate what's off screen or what the user didn't cause (a background refresh replaces values in place, with no fade).

## Reduced motion

When Windows' "Animation effects" is off (or Android's "Remove animations"), every duration becomes 0, so things change instantly. The CSS sets the duration tokens to `0ms` under `prefers-reduced-motion: reduce`, which covers every transition that uses the tokens. Never hard-code a duration.

## Desktop (React)

Use the shared pieces in `apps/web/src/motion.tsx` rather than one-off CSS:

- `Collapse open={…}`: pattern 4. Animates height and fades the content; unmounts it once closed.
- `useLeaving()`: pattern 3 for list rows. `leave(id, then)` marks the row `is-leaving` (fade and collapse), then runs `then` (the data change) when the animation ends.
- `className="appear"`: pattern 2 on anything newly mounted.
- `useSlide()`: pattern 6. Give the list its ref and each row `data-slide={key}`; rows that moved slide from their old place (`ReorderList` in Settings: basics, late-night reasons).
- Transitions in `styles.css` use `var(--duration-…)` and `var(--ease-…)` only.

## Android (Compose)

- `AnimatedVisibility` with `fadeIn(tween(DurationBase, easing = EaseOut)) + expandVertically(…)` and `fadeOut(tween(DurationFast, easing = EaseIn)) + shrinkVertically(tween(DurationSlow))` for patterns 2 to 4.
- `Modifier.animateContentSize(tween(DurationSlow, easing = EaseOut))` for anything whose height changes.
- `animateItem()` in lazy lists for adding, removing and reordering rows.
- `animateColorAsState(tween(DurationFast, easing = EaseStandard))` for state changes.
- Read `Settings.Global.ANIMATOR_DURATION_SCALE`; at 0, Compose already skips animations.
