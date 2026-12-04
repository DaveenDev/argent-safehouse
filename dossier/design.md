# Design: Argent Safehouse

Source of truth for Chameleon and anyone touching UI. Taken from the Ops Room as built
(`ops-room/style.css`, `render.js`) on 2026-11-18. Change the code and this file together.

## Character
A night-shift spy office: dark, quiet chrome around a warm, daylit pixel-art floor.
Monospace everywhere, uppercase tracked labels, one hot accent (amber). Calm until something
needs Clearance, then red is loud and unmistakable.

## Color tokens (CSS custom properties on `:root`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#101317` | Page background |
| `--stage` | `#14171b` | Behind the map canvas |
| `--panel` | `#171b20` | Side panel (Roster) |
| `--line` | `#262c34` | Borders and dividers |
| `--text` | `#e9e4d8` | Body text (warm off-white) |
| `--muted` | `#8d939c` | Labels, timestamps, secondary text |
| `--amber` | `#ffc857` | Brand accent: names, selection, hover, pressed, training |
| `--red` | `#ff5a4e` | Needs Clearance, alerts, offline |
| `--green` | `#57e389` | Live, done, on break |
| `--blue` | `#6cc6ff` | Git branch / Cover info |
| `--bar` | `#0d1013` | Header and Wire background |
| `--raised` | `#222831` | Buttons, hover/selected row, code, select |
| `--team-head` | `#1d2228` | Team card header |
| `--control-line` | `#333b45` | Button and select border |
| `--pop-line` | `#39414c` | Tooltip and popover border |
| `--overlay` | `13, 16, 19` | RGB triplet for glass overlays: `rgba(var(--overlay), 0.85-0.97)` |
| `--mono` | JetBrains Mono → ui-monospace → Cascadia Mono → Consolas | All type |

Dark only (`color-scheme: dark`). No light theme planned.

**Tactical / Kanban (holo) tokens:** `--holo-*` (accent, soft accent, line, glass, text, ok, alert) plus `--kb-col`, `--kb-card`, `--kb-line`, `--amber-rgb`, `--shadow-float`, `--shadow-drawer` live on `:root`. No raw colour is allowed outside `:root` in `style.css` (a test guards it and checks text tokens at 4.5:1). Add a token, never a hex.

**Icons:** inline SVG from `ops-room/icons.js` (currentColor, em-sized, `aria-hidden`, `focusable="false"`), never emoji. The sound button keeps one fixed aria-label plus `aria-pressed`.

### Measured contrast (WCAG)
| Text | on `--bg` | on `--panel` | on raised `#222831` |
|---|---|---|---|
| `--text` | 14.7 | 13.6 | 11.7 |
| `--muted` | 6.0 | 5.6 | 4.8 |
| `--amber` | 12.1 | 11.2 | 9.6 |
| `--red` | 6.1 | 5.6 | 4.8 |
| `--green` | 11.3 | 10.5 | 9.0 |
| `--blue` | 9.9 | 9.2 | 7.9 |

All pass 4.5:1. The Clearance badge uses `--bg` bold text on a `--red` fill (6.1).

## Type
One family (`--mono`), base `13px/1.4`.

| Step | Size | Used for |
|---|---|---|
| xs | 11px | **Only** uppercase tracked section labels (`.brand p`, HUD title, `.tac-detail h3`, `.tac-log h2`, `.tac-copy h2`, `.panel h2`, `.wire h2`, `.team-group h4`). Nothing readable is below 12px (a test enforces the list). |
| sm | 12px | Badges, meta lines, tooltip, Wire ticker |
| base | 13px | Body, rows |
| md | 14px | Brand title |

Headings: weight 700, tracked `0.14em`. Numbers that tick use `font-variant-numeric: tabular-nums`.

## Spacing and shape
- Spacing steps in use: 2, 4, 6, 8, 10, 12, 14, 16px. Stick to these.
- Page gutter 16px (header). Panel inner padding 10–14px.
- Radius: 3px (dots), 4px (code), 6px (buttons, small overlays), 8px (cards, popovers, camera bar), 10px (empty state), 999px (badges).
- Shadow only on floating things: `0 6px 24px rgba(0,0,0,0.45)`.

## Layout
- Desktop: header / (stage | right panel, 420px by default) / Wire (132px tall, hideable). The right panel has two tabs, Chat (default: the Handler's terminal with the prompt bar docked at the bottom) and Roster; drag its left edge to resize (320px to 60% of the window, remembered). Shell terminals live in a Terminal panel under the stage. Page doesn't scroll; panels scroll inside.
- ≤ 900px: one column, stage 62vh, right panel 72vh (min 420px) below it, page scrolls. < 768px: the Terminal panel is a full-screen sheet.
- Overlays on the stage sit in corners at 10px: camera (3D only) top-left, stats bottom-left, panel toggles (Wire, Terminal) bottom-right, notice top-center (52px down while the camera is shown).

## Components
- **Button:** raised bg, `--control-line` border, 6px radius, `4px 10px`. Hover and `aria-pressed="true"` → amber border (pressed also amber text). Disabled → 0.6 opacity.
- **Badge:** pill, 8px status dot. `.live` green glowing dot, `.off` red dot, `.alert` solid red pulsing.
- **Team card (Roster):** bordered card, header in `--team-head` with the Handler name in amber; rows below, operatives indented 22px.
- **Side tab:** uppercase 11px, tracked; selected = raised bg, amber bold. ARIA tablist with arrow keys; the Handler stream attaches only while Chat is selected.
- **Stage toggle:** same chrome as the camera buttons; aria-pressed = panel visible, constant aria-label, title flips Show/Hide. State in localStorage.
- **Row:** dot · name (700) · timer; meta line muted; state colored: clearance red bold, break green, training/watching amber, away muted.
- **Tooltip:** dark glass, amber title, two-column `dl`.
- **Wire ticker:** time muted, who amber, alert red, done green; new lines flash amber for 1.2s.
- **Empty state:** centered card, amber heading, muted body.

## The floor (pixel art, `render.js`)
- Procedural, 16px tiles, drawn at 1 art px then scaled with smoothing off (`image-rendering: pixelated`). No sprite packs.
- Floor palette is warm daylight (carpet greys, wood, marble, olive partitions, plants) and lives in `C` in `render.js`. The 3D view reuses it.
- Operative colors (`OP_COLORS`): handler `#2b2f36`, cartographer `#2f8f8a`, forger `#d9822b`, sweeper `#4f9a4a`, counterintel `#7d5ba6`, archivist `#b08d57`, courier `#3f6fb5`, chameleon `#c2569b`, tracker `#a8553a`. Unknown types get a hashed color from `PALETTE`.
- Also in code: **chameleon `#c2569b`** (magenta), **tracker `#a8553a`** (rust). Desk props: sketchbook (Chameleon), magnifying glass (Tracker).

## Motion
- Short and functional: pulse on alerts, 1.2s flash on new Wire lines, eased 3D camera.
- `prefers-reduced-motion: reduce` turns off the pulse and the flash. New animations must do the same.

## Accessibility rules
- Text contrast ≥ 4.5:1 against its actual background (check with the table above).
- Every control is a real `<button>`/`<input>` with a label or `aria-label`; icon buttons need `title` too. Roster rows are `div role="button" tabindex="0"` (Enter/Space toggles, `aria-pressed`, `aria-label`); the list is rebuilt every second, so focus is restored by `data-id`.
- Keyboard: everything clickable is reachable and has a visible focus ring (`:focus-visible`, 2px amber, 2px offset; inset on Roster rows). Camera keys (Q/E/+/-/0) don't overlap Enter/Space.
- Color is never the only signal: states also have words (the Roster shows the state label).
- Touch: under `@media (pointer: coarse)` every control is at least 44x44px (camera buttons, chip remove, rows, suggestions); desktop sizes stay compact.
- Live data: the Clearance badge sits in a persistent `role="status"` wrapper, `#conn` is a polite status, and the Wire ticker turns `aria-live="polite"` only after the first fill (no history read-out). Write text only when it changes.
- Roster and Kanban text is short and readable (`ops-room/a11y.js`): no shell commands or paths in labels, full text in a `title` only, aria-labels stay short.
- Canvases carry `role="img"` plus a counted summary ("5 agents: 2 working, 1 needs Clearance"); overlay canvases are `aria-hidden`.
- Dialogs (Accounts, detail, copy): `aria-modal`, Esc closes, focus moves in and returns to the opener, Tab stays inside (`ops-room/dialog.js`).

## Gaps
None known. (2026-11-18: badge contrast, focus ring, keyboard Roster rows, surface tokens and operative colors fixed.)
