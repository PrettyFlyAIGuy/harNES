# harNES Design System

**v1.0**. Derived from NES-01, the flagship cartridge. Implementation:
[`src/renderer/styles.css`](../src/renderer/styles.css)

---

## 0. What this is, and what it is not

This is not a design system invented for a website and retrofitted onto an app.
Every value in it is read out of the application: `src/systems/nes.ts` (the
flagship cartridge), `src/core/theme.ts` (the contract a cartridge satisfies)
and `src/renderer/styles.css` (how the chrome is actually drawn). Where this
document departs from the app for web use, it says so and says why (§12).

The system exists to make two things possible:

1. **Anyone can build a harNES surface** — a page, a panel, a screen — that
   looks like it came from the same machine.
2. **Anyone can build a cartridge** — a theme that swaps every color in the
   product without touching a single component rule.

### The governing rule

> Everything gamified carries real information. The fun is a skin over signal,
> never instead of it.

Every decision below answers to that sentence. A metaphor that does not carry a reading is decoration, and decoration does
not ship. It is why context is drawn as an HP bar (it depletes, it is visible,
running out has consequences), and why the tile about the Mac itself is called
MAC and says OK, BUSY or OVERLOADED.

---

## 1. The cartridge model

A theme is **data, not code**. `src/core/theme.ts` defines it as four things:

| Part | What it is |
|---|---|
| `palette` | 14 color roles, plus three optional group colors |
| `fonts` | 7 type roles |
| `glyphs` | 6 status glyphs |
| `copy` | 7 interface strings |

`systemToCssVars()` flattens the palette and fonts into CSS custom properties on
`:root`, named `--hn-<kebab-role>`. A cartridge swap rewrites those properties
and picks the sprite set the theme names. Component rules use these roles rather
than colors; the few literal colors left in the stylesheet are exceptions, and
new rules should not add to them.

Three cartridges ship. The name is what CONFIG shows; the id is what a saved
board keeps, and never changes:

| Id | Name | Character |
|---|---|---|
| `nes-01` | **DARK** | The flagship, NES-01 below. Near-black ground, NES 55-color set curated to 14 roles. |
| `nes-01l` | **LIGHT** | The flagship with the lamp on, NES-01L below. |
| `gb-01` | **HANDHELD** | GB-01 below. Four greens, no hue at all. The engine's proof, and the colorblind stress test. |

A user cartridge is a JSON file in `~/.harnes/systems/`. See §13.

---

## 2. Palette — fourteen roles

Roles, not colors. Below is NES-01; the *definition* column is the contract and
holds for every cartridge.

| Role | NES-01 | What it is for | Never |
|---|---|---|---|
| `bg` | `#101010` | The ground. Every surface sits on it. | Floating anything above it with a shadow. |
| `paper` | `#000000` | The ground at its purest, for a printed mark that needs its own field. | Using it as a second surface tier. |
| `text` | `#dcdcdc` | Primary ink — **and every window frame**. | Letting the frame carry a status color. |
| `textDim` | `#bcbcbc` | Quiet text: captions, metadata, secondary labels. | Dropping it to the ground's neighbor. It must stay readable. |
| `border` | `#7c7c7c` | A **track** and a rule: the unlit half of a gauge, the hairline between rows. | Setting text in it. |
| `accent` | `#3cbcfc` | Focus, links, the active pane. The hue that means "here". | Using it for a status. |
| `panelFill` | `#0058f8` | The second panel tier. **The only fill that may carry text**, and on DARK only large text (§3.4). | A third tier. There isn't one. |
| `workingFill` | `#00a800` | The lit half of a healthy gauge. | Text on it — 2.32:1. |
| `workingText` | `#58d854` | The word WORKING; a healthy gauge value. | As a fill. |
| `idle` | `#f8b800` | IDLE, stars, spell slot numbers, a gauge running down. | |
| `dangerFill` | `#f83800` | The alert frame, the lockup ring. | Text on it — 2.76:1. |
| `dangerText` | `#f87858` | Needs-you text, a critical gauge value. | |
| `selected` | `#f8d878` | The row you are on; the empty-state call. | Recoloring a frame to show selection. |
| `merc` | `#3cbcfc` | Mercenaries, and only mercenaries. | Anything that is a session. |

### 2.1 The two pairs people reverse

Getting these backwards does not make a theme ugly. It makes it **unreadable**,
and on a dark cartridge the mistake is invisible in review.

**`border` vs `textDim`.** `border` is a *track* — it belongs near the ground.
`textDim` is *quiet text* — it must stay legible. On a dark system both are
grays. On a light one they want opposite ends of the ramp: swap them and every
empty meter reads as full, or every caption vanishes.

**`paper` vs `bg`.** `paper` is the ground in its purest form, used where a
printed mark needs its own field. Set it equal to `bg` unless your ground is
deliberately stepped back. NES-01 is the example: its ground is `#101010` and
its paper is pure black, so the lockup reads as a badge with its own paper
rather than a mark stamped on the panel. A logo is printed, not lit.

---

## 3. Contrast — measured, not assumed

Computed from the shipped hexes, NES-01 on its `#101010` ground.

| Pair | Ratio | Level | Permitted for |
|---|---|---|---|
| `text` on `bg` | **13.88:1** | AAA | Anything. |
| `selected` on `bg` | **13.67:1** | AAA | Selected row name, PRESS START. |
| `idle` on `bg` | **10.74:1** | AAA | IDLE, stars, spell slot numbers. |
| `workingText` on `bg` | **10.30:1** | AAA | WORKING. |
| `textDim` on `bg` | **10.02:1** | AAA | Captions, metadata. |
| `accent` / `merc` on `bg` | **8.87:1** | AAA | Focus, links, mercenary hue. |
| `dangerText` on `bg` | **7.08:1** | AAA | Needs-you text. |
| `workingFill` on `bg` | **5.98:1** | AA | Gauge fill — a shape. |
| `dangerFill` on `bg` | **5.04:1** | AA | Alert frame, lockup ring — a shape. |
| `border` on `bg` | **4.56:1** | AA | Rules and unlit track. Never text. |
| `text` on `panelFill` | **4.08:1** | Large only | Large or bold labels on a fill. The only fill with text. |
| `text` on `dangerFill` | **2.76:1** | Fails | **Forbidden.** |
| `text` on `workingFill` | **2.32:1** | Fails | **Forbidden.** |

### 3.1 The rule this table produced

**Saturated fills are shapes, not text grounds.** Bars, frames and rings, never
a field you set a sentence on. Exactly one fill carries text —
`panelFill` — which is why the second panel tier is the blue window and there is
no third tier.

This is also why the HUD counter windows sit on the **ground** rather than on
the blue fill: `MERCS` is the one counter whose color is load-bearing, and merc
cyan on the panel blue measures about 2.6:1. On the ground it reads at 8.87:1.

### 3.2 A cartridge with no spare hue

GB-01 has four values and cannot produce a second fill tier at all: its
`panelFill` is `#306230` and its ink `#0f380f` — 1.83:1. So it makes a second
tier the only way a four-value palette can: **by inverting value.** Ink becomes
ground, ground becomes ink, and the tier reads at 6.02:1 on the same four
greens.

> **General rule.** A second panel tier requires a fill that can carry text. A
> cartridge without one inverts instead of tinting.

The second tier measures 7.95:1 on NES-01L and 6.02:1 on GB-01, which pass AA.
On NES-01 it measures 4.08:1, which passes for large text only.

### 3.3 Where 3:1 is not required

The gauge's unlit **track** measures 4.56:1 against the ground on NES-01, but
only 1.85:1 on NES-01L and 1.20:1 on GB-01, and that is deliberate rather than
an oversight. The track is not a
control and does not identify one: the gauge's *lit* portion carries the
reading, and **the numeric value is printed beside it**. Nothing on the board
depends on perceiving the track. That is the same triple-encoding argument as
§5 — the value is never carried by one channel.

### 3.4 One measured shortfall, stated rather than hidden

On **NES-01**, `text` (`#dcdcdc`) on `panelFill` (`#0058f8`) measures **4.08:1**.
That clears AA for large text (3:1) and misses AA for normal text (4.5:1).

So, on every harNES surface:

1. **Never set a sentence on `panelFill` at body size.** Labels on it are at
   least 19px/700, or the text sits on the ground instead.
2. **Never set a sentence in `selected`.** It is for short emphasis: a row name,
   the empty-state call. Emphasis inside body copy is carried by ink and weight.

---

## 4. Type

Seven roles, one job each, in six families: `label` and `micro` share Silkscreen.
All are OFL and bundled locally in the app.

| Role | Face | Sizes | Job |
|---|---|---|---|
| `display` | **Press Start 2P** | 16 / 24 / 32px | Logo, page and section headings. |
| `label` | **Silkscreen** | 8–16px, tracking 1–2px | Buttons, badges, tabs, card names, key hints. |
| `micro` | **Silkscreen** | 13px | Metadata under a name, captions, counts. |
| `numeral` | **Jersey 10** | 20 / 30 / 40px, line-height 1 | HUD counters, gauge values. Numbers only. |
| `body` | **IBM Plex Mono** | 15px / 1.7, measure 68ch | Anything longer than three words. |
| `terminal` | **JetBrains Mono** | 13–14px | Terminal content. The default. |
| `terminalPixel` | **VT323** | opt-in | The pixel terminal, behind a setting. |

### 4.1 Two hard rules

1. **Pixel faces only at integer multiples of their native grid.** Off-grid they
   mush, and fractional DPI or an Electron `zoomFactor` will find it.
2. **Line-height never below 1.5 on a pixel face.** Body copy runs 1.7. Pixel
   rows fuse without the leading.

### 4.2 The three-word limit

All-caps pixel type stops being readable at about three words. Anything longer
is set in `body`. This is not a stylistic preference — it is why the product has
a mono body face at all, and why no explanation anywhere in harNES is set in
Press Start 2P.

### 4.3 The terminal face is a setting, not a variant

Pixel faces lack box-drawing and Nerd Font glyphs and break xterm.js cell
metrics — and the agent's own TUI draws boxes, so a pixel terminal font visibly
corrupts the thing you read most. CONFIG ▸ TERMINAL ▸ TERMINAL FONT picks MONO
or PIXEL, and MONO is the default. **A cartridge may suggest a face; the user setting always wins.**

---

## 5. Status — triple encoding

> Color never carries a state on its own.

Red and green alone fail a colorblind reader outright. Every state is encoded
three times, and any one of the three is sufficient. A party card prints two of
them, the colored square and the word; the glyphs are for places with less room.

| State | Color | Glyph | Word |
|---|---|---|---|
| Working | `workingText` | `▶` | WORKING |
| Idle | `idle` | `z` | IDLE |
| Needs you | `dangerText` | `!` | HELP, or FAILED |
| Done | `textDim` | `✓` | DONE |
| Mercenary | `merc` | `⚔` | MERC |
| Focused | `selected` | `▶` | *(cursor + name)* |

**GB-01 is the test.** A cartridge with four greens and no hue cannot express a
state by color at all. If something stops being readable there, it was leaning
on hue somewhere it should not have been.

---

## 6. Space

An **8px rhythm**, because the hardware forced a tile grid and an 8-bit
interface that does not sit on its own grid is the most reliable tell there is.

`--s-half 4`, `--s1 8`, `--s2 16`, `--s3 24`, `--s4 32`, `--s5 48`,
`--s6 64`, `--s7 96`, `--s8 128`

**4px is the half-step** and is permitted only *inside* a component: the corner
notch, a chip's inner padding, the gap between two 2px strokes. Panel dimensions
and the gaps between panels land on the full grid.

> Size tokens are deliberately **not** emitted by `systemToCssVars()`. `var()`
> resolves where it is declared, not where it is used, so each surface
> redeclares its own scale. A cartridge changes color, not measure.

---

## 7. Shape

### 7.1 The corner is cut, never rounded

A `border-radius` is anti-aliased, and one soft curve in a pixel interface is
the thing that gives it away. The notch is a `clip-path`, which stays hard at
any zoom.

```css
--hn-notch: 4px;
--hn-stroke: 2px;

background: var(--hn-bg);
border: 2px solid var(--hn-text);
box-shadow: inset 0 0 0 2px var(--hn-border);
clip-path: polygon(
  4px 0, calc(100% - 4px) 0,
  100% 4px, 100% calc(100% - 4px),
  calc(100% - 4px) 100%, 4px 100%,
  0 calc(100% - 4px), 0 4px);
```

White outer stroke, gray inner stroke, ground fill: a classic RPG window.

**On the web the frame is drawn on a `::before` pseudo-element** rather than on
the box itself. Clipping the box also clips anything that overhangs it — and the
titled variant's entire point is a title that crosses the top border. See §12.

### 7.2 Elevation is forbidden

The NES separated surfaces with **borders, not elevation**. Panels stay on the
ground; border color and weight carry the hierarchy. `box-shadow` is permitted
for exactly two things: **inset** strokes, and the bevel that flips when a
button is pressed. No drop shadows, no blur, no translucency.

### 7.3 The frame never carries meaning

Every panel is drawn the same way and the frame is always `text`. Status moves
to the **content**: the chip, the label and the number are colored; the frame
is not. That is what makes a screen full of panels read as one machine instead
of a set of colored boxes.

The one exception, and it is the only one: a pane that **needs you** lights its
inner stroke in `dangerFill`. It is the single state worth interrupting the
reading for.

---

## 8. Components

These are the system's own names for its parts, for building a harNES surface
outside the app. In the app the same parts are `.ffwin` (window), `.rail-switch`
and `.rail-menu` (rail controls), `.pcard` (party card) and `.hk` (key hint): see
[`src/renderer/styles.css`](../src/renderer/styles.css) for their states.

| Component | Class | Rule |
|---|---|---|
| **Window** | `.hn-win` | The primitive container. Frame is always `text`. |
| **Titled window** | `.hn-win--titled` | Title sits *in* the top border, so the panel spends no vertical space naming itself. |
| **Second tier** | `.hn-win--blue` | `panelFill` ground for a callout that must interrupt. Inverts on a cartridge that cannot carry text on a fill. |
| **Counter** | `.hn-stat` | Label over value, centered, on the ground. Every dimension a multiple of 8. `ALERT` breaks the pattern only when non-zero. |
| **Button** | `.hn-btn` | Bevel by inset shadow; the bevel flips on press. Hover lights the inner stroke rather than filling the box. |
| **Gauge** | `.hn-gauge` | **Segmented, never smooth** — a continuous fill implies a precision the reading does not have. Value always printed beside it. |
| **Status chip** | `.hn-chip` | Color + glyph + word. Always all three. |
| **Cursor row** | `.hn-row` | Selection is the cursor and the name color, never a recolored border. The cursor's cell is always reserved so nothing shifts. |
| **Cartridge tile** | `.hn-cart` | Label art is palette *roles*, so a tile scoped to a cartridge shows its real colors with no per-theme rules. |
| **Key hint** | `.hn-key` | A key and what it does, set tight. |
| **Code** | `.hn-code` | `terminal` face, `border` frame, no fill change. |
| **Table** | `.hn-table` | Hairline rules in `border`; headers in `label`. |

### 8.1 Button states

`default`, `:hover` (inner stroke → `selected`), `:active` (bevel inverts),
`:focus-visible` (2px `accent` ring, 2px offset), `[disabled]` (border and ink
drop to `border`).

Focus is never color alone: the ring is a shape change as well as a hue.

### 8.2 Rail heads (the app)

Both rails (PARTY and QUEST LOG) open with the same head, and a new control in
either one follows these rules. The classes are in `src/renderer/styles.css`,
under "RAIL HEADS", and both heads use them; neither has a copy of its own.

- **Shape.** The title at the left (`.rail-title`, 14px, 2px tracking), the
  controls at the right, on one row. Every control is 20px tall, so each
  title row is 30px and the two line up across the window, top line and
  baseline. Under it a head may carry one full-width row of its own, in the
  flow, `--rail-first-gap` below the controls: the party's FIND, the quest
  log's scope.
- **The quest log's scope** (`.rail-scope`: P12 MOONSTONE, or ALL PANES) is
  that row: 10px dim label ink, one line cut with an ellipsis, never beside
  or under the title alone. It stands `--rail-first-gap` (14px) under the
  controls and the first panel stands the same 14px under it.
- **The quest log's counts** (`.qhead-counts`) take the switch's old place:
  a green square and the AT WORK number, a red "!" and the NEEDS YOU number,
  each with its own shape, faint at zero. The log has no switch: it always shows
  what is active, in two windows, NEEDS YOU (red inner stroke) then AT WORK.
  Every row carries its pane's framed tag and its kind (CLAUDE HELPER, CODEX
  JOB, SHELL), and a running row its clock at the status line's right end
  (`clockLabel`: `4M 12S`, `1H 16M`, `3D`, or `AT LEAST 4M 12S` when its
  start is not on record, or when it is not confirmed at work now: then it
  stands still at the last time it was. Left out under a minute, and on a
  RESTING teammate).
- **Picks between states** (FULL | COMPACT): `.rail-switch`. One 2px frame with
  every state printed inside it, divided by 2px lines, the chosen one filled.
  Printed, never cycled: a cycling control hides the options it is not on.
- **Opens a menu** (GROUPS ▾): `.rail-menu`. The switch's frame, height and
  type, with ▾ after its word; filled while its menu is open.
- **A plain window action** (HIDE): `.rail-mode`, an unframed word. HIDE is
  always last.
- **A feature's control** goes in `.rail-head-extra`, before HIDE, and uses
  the same classes, so removing the feature removes the control and nothing
  else moves.
- **Ink.** Frames and words are `--hn-ink-small` (the dim text, or the dark
  ink on Handheld), the text color on hover, a 2px `accent` ring on focus.
- **A control that orders or filters the list** (VIEW ▾) is a `.rail-menu` at
  the right end of the FIND row, inside FIND's frame, not in the title row.
  The party's title row has 272px of content, and PARTY, GROUPS ▾, one more
  framed menu and HIDE need about 297px, so a third control there would wrap
  HIDE. Its count is gold (`--hn-idle`) only at rest; while a view is on the
  button names it (FILTER n, STATUS, STATUS n) in the frame's own ink, so one
  number never means two things told apart only by color. Its menu uses the
  host's pop-up (`.rail-pop`), FIND's full width, right edges meeting.
- **FULL | COMPACT** is a `.rail-switch` on a row of its own under FIND, at
  its left (`.party-density`), 7px under FIND's frame. It is saved
  (Settings `partyDensity`, default FULL; a board saved under the old ROWS
  opens COMPACT). FIND's frame is the FIND row's own
  `::before` across both its cells, so VIEW ▾ sits inside it.

- **One line for the party's and the stage's first box.** FIND (the party's
  first framed object) and the stage frame share a top line. FIND is a row of
  the party head, `--rail-first-gap` under its title row. The stage and a
  folded rail's tab carry a hidden head (`RailHeadSpacer`,
  `.rail-head-spacer`), so their first box lands on the same line by the same
  rule. The quest log's first panel sits under its scope row by the same
  variable (`.quests > .rail-head`), never by a tuned margin, so it starts one
  scope row plus one gap (24px) below that line, on purpose: the space is
  worth more than the shared edge.
- **One gap under a head.** A head's controls stand `--rail-first-gap` (14px)
  above the box under them, the same distance as FIND to the first card: it is
  defined as the head's bottom padding plus the list's top padding
  (`--rail-head-pad-bottom` + `--rail-list-pad`). The heads start at
  `--col-top` (12px) under the top bar, which keeps the boxes' line where it
  was (48px under the bar) when the gap grew from 6px.
- **A first box shows its whole frame.** The quest log's head is sticky and
  opaque, so nothing may start under it: the first panel sits
  `--rail-list-pad` below the head's box (never a negative overlap), and all
  four sides of its 2px frame show at scrollTop 0. It scrolls away under the
  head as the log scrolls.
- **One edge for everything in a rail.** Cards, FIND, group bars, the selection
  bar and the dock share both edges; so do the quest log's head and panels. A
  rail's scrollbar never takes width from what it scrolls: the scroller keeps
  a stable gutter (`--rail-scrollbar`) and hangs it out past the column edge.
  Group lines and a summoned pair's bracket live in the list's own 20px left
  gutter, so neither moves a card.
- **One gap either side of the stage**: `--col-gap` (20px), frame to frame.

Inside a rail the same idea holds for clickable words that are not in a head
(RESULT ▾, OUTPUT ▾, DISMISS, CLEAR, COPY): dim, the text color on
hover, and a word that opens or folds carries its arrow after it. Gold is a
status color, never an action's.

### 8.2.1 The party list

One list. The rules are in `src/core/partyList.ts`.

- **NEEDS YOU** heads the list while a pane is in it: `NEEDS YOU n`, in the
  danger color, a rule, then a framed **NEXT ⌘G** at the right. A pane is in
  it when its card says HELP, FAILED or DONE (a reply you have not looked at),
  or when one of its quests needs you: a row under the quest log's NEEDS
  YOU (ended, its agent not told and no longer at work, and not looked at a day
  ago: core/questView), the tally's `attention`, the same number the card prints
  as "! n". A WORKING pane stays out, unless something waits that its agent
  will never hear about or can't answer: a quest left by a `/clear`, or a job
  that is NEEDS INPUT. Longest wait first. Every card here has the red frame
  (`.in-needs`, DONE too) and is the list's one card size: a full card under
  FULL, the compact card under COMPACT, because two
  sizes in one list read as inconsistent. No waiting time is
  shown anywhere, card, tooltip or top bar: it is kept for the order alone,
  from when the pane began to need you (Session `statusSince`, or the oldest
  helper row's end). A card here
  for its helpers alone, its agent not at work, keeps its own word and its
  last line reads "! 2 QUESTS NEED YOU" in red (a quest is any row of the
  quest log: helper, shell or job); the status row then leaves
  out its "! n", said once. "! n" is the running cluster's first item, so
  it always shows. The rail is one width, 312px. When a row cannot hold every
  count and mark at once, whole items drop, never part of one, in one order
  for both sizes: the shared-folder mark first, then the
  shell count, the merc counter. NO PROMPTS or NO SANDBOX, a safety label at the
  row's right end, never drops, nor does "! n". A pane in NEEDS YOU is not drawn again in
  its place.
- **The `P12` slot** stands before the name on every pane's card, FULL and
  COMPACT, small and in the same ink: YOUR TURN and the quest log name panes by
  it, and two panes can share a project name.
- **A terminal whose agent has exited** and left a quest that needs you is in
  NEEDS YOU as the plain terminal card, with the red frame and the red
  "! 1 QUEST NEEDS YOU" line. Never as an agent: no harness mark, class, model
  or CTX, because no agent is running there.
- **CLOSED PANES**: one card for all the quests that need you whose pane is
  closed or unknown, in its place by the oldest of them. The terminal card's
  look, red frame, "! 2 QUESTS NEED YOU" beside the seat; no status word, slot,
  star or drag, since it is no pane. Pressing it, or reaching it with NEXT,
  opens the quest log on those rows. So with no filter on, the NEEDS YOU number,
  its cards and YOUR TURN's count are the same list (App's `turn`).
- **YOUR TURN**, the top bar's fixed-width tile, reads the same list: the
  count in the danger color, the longest wait's `P#` and name (`2 P2
  TIDEPOOL`; no `P#` for an entry without a slot); the name ellipsizes. ALL
  CLEAR, dim, when nothing needs you. Pressing it is NEXT. Only the quest log
  prints running timers (`clockLabel` in core/questView) and only it redraws
  each second (App's `TickingQuestRail`); the party list and the top bar redraw
  when a count changes.
- **In a narrow window** the top bar gives way in order (core/hudFit): UPTIME
  goes, YOUR TURN narrows from 264 to 212px, then WORKING goes. YOUR TURN is
  never cut off.
- **NEXT** (and ⌘G) opens the longest wait; pressed again it opens the one
  after the pane you are viewing. It never scrolls the list or changes the view.
- **PARTY**, a dim heading with a rule and no count, stands over the rest,
  only while NEEDS YOU is there. With nothing needing you there is no heading.
- **Below it, your order**: favorites, groups, ungrouped, through VIEW's sort
  and FIND, as before. A pane never moves because its status changed, except
  into and out of NEEDS YOU.
- **COMPACT**: every pane, NEEDS YOU included, working or quiet, is the compact
  card (`.pcard.compact`): the sprite
  in a 46px lane on the left, then three lines, 20/16/18px: harness mark,
  `P12` slot, name, the star in the corner; status square and word, then the
  counts (>_ n, merc marks, the Summons mark, "! n", NO PROMPTS); the peek, or topic, or the red helpers line,
  the row's full width. No card prints an age, in either size. Branch and a feature's strip run under it, full
  width. No model chip, CTX bar or helper band. The pane you are viewing
  keeps its gold frame. 6px between cards.
- **Group bars**: open, the arrow, the name, `n PANES` smaller and dimmer (so
  it is never read as a helper count), ⋯. Shut, the same plus what it hides:
  `n WORKING` and the mercs at work with the card's merc mark, leaving out
  the panes pulled up into NEEDS YOU (they still count in `n PANES`); nothing
  more when all is quiet. The name is cut, never the counts. The loose panes'
  heading reads `UNGROUPED n PANES` in the same dim style.

### 8.2.2 The MAC tile

One tile and one panel for one question: is the Mac all right, and if not, what
is causing it? The rules are in `src/features/load/mac.ts`.

- **The tile says a word, never a number**: OK (faint), BUSY, OVERLOADED, LOW
  MEMORY, FILES FILLING UP. Amber, then red. It is as wide as its word,
  because the bar has no room to spare in a narrow window.
- **The panel answers three questions in order**: how is the Mac, who is using
  it, what can I do. The last is left out when nothing would help.
- **Three gauges, one scheme**: twenty blocks, then FINE, HIGH or FULL, then the
  number. FULL is said only when it is full.
- **The list adds up.** Shares are of the whole Mac and their sum is the
  PROCESSOR gauge. Time that no process list accounts for is its own row,
  "Programs too quick to name", never spread over the others.
- **One place for the Mac's state.** The status area carries no warning about
  it. In a low window the list folds rows into "n more" before the advice under
  it would leave the screen.
- **Names and numbers are set in the terminal face**, labels and buttons in the
  label face.

### 8.3 Shortcut hints

Every printed shortcut is one size and style: the label face at 13px
(`--hn-hint-size`, the size most hints already used: the footer's chords and
the stage zoom), no tracking, and the drawn ⌘ (`CmdKey`), never the system
glyph. The class is `.hk`. That covers FIND's ⌘F, the footer's chords, the
spell bar's ⌘1 to ⌘6 and SPELLS ⌘K, NEXT's ⌘G, EJECT's ⌘W, a summon's ⌘L and the zoom's
⌘− ⌘+. Color stays the context's (gold on EJECT, the spell bar's idle amber,
dim in the footer). Tooltips are text and are not hints.

---

## 9. Motion

A **budget**, not a palette.

- **One** blinking element on screen at a time, at about 1Hz.
- `steps()` timing only. Nothing eases, because nothing on this hardware could.
- No CRT curvature, no flicker, no parallax, no scroll-linked effects.
- Scanlines, if ever used: ≤5% opacity, chrome only, **never** over terminal
  content or a screenshot, and behind a toggle.
- Everything animated stops under `prefers-reduced-motion: reduce` — and the
  interface must still be complete. The blink is emphasis, never the message.

Battle animations in the app are on the same budget: motion is rationed by
measurement, and postures (which are state, not motion) are free.

---

## 10. The lockup

**A ring, not a solid pill.** Stroke, field and ink are three separate roles:

| Part | Role |
|---|---|
| Ring | `dangerFill` |
| Field | `paper` |
| Ink | `text`, with `NES` in `dangerFill` |

Because the field is not load-bearing, the same construction works on any
ground. On NES-01L it inverts by itself into the console's own colorway:
white field, black `har`, orange `NES`. No special case is written for it.

- The cap is **stepped**, not radiused.
- The descriptor (`AGENT CONSOLE`) is **centered and set narrower than the
  ring** — never justified to it. A racetrack's bounding box is wider than its
  apparent width because the caps curve away, so letters aligned to the box read
  as overhanging the silhouette even when they measure flush. Letter-spacing
  does the work justification used to.
- **Clear space:** one cap-height of the wordmark on all four sides.
- **Minimum size:** 14px wordmark. Below that the stepped cap stops resolving.

**Never** recolor the ring to a status hue, round the caps, set the wordmark
in any face but Press Start 2P, justify the descriptor to the ring, place the
lockup on a ground with less than 4.5:1 against the field, or add a drop shadow,
gradient or outline.

---

## 11. Voice

Every game word maps to a real thing, and the mapping is fixed.

| Says | Means | Because |
|---|---|---|
| PARTY | Your live sessions | A group you manage together, and it persists. |
| MERC | A subagent | Hired for one job, paid off at the end. Not a party member. |
| QUEST LOG | Subagents, Codex jobs and background commands | Open jobs, each with a result when it closes. |
| CARTRIDGE | A project — and a theme | Both are swappable things you load into the machine. |
| STAGE | The focused pane | One thing is downstage; the rest are on the board. |
| SUMMON | Bring in a partner agent to review | You are calling a second member to one pane's side. |
| SPELL | A saved prompt | Pick from a list, cast at a target. The game already taught it. |
| CTX | Context remaining | It depletes, it is visible, running out has consequences. It is HP. |

**Copy rules.** Labels are upper-case and short — one or two words, because that
is what a pixel face can hold. Buttons name the action, not the object
(`EJECT`, not `SESSION`). Numbers always sit beside their label, never
alone. Empty states invite rather than apologize: `PRESS START`.

**Never invent a game word for a thing with no game behavior.** The MAC tile
and its panel use plain words (PROCESSOR, MEMORY, OPEN FILES): they are readings
of the Mac, and dressing them up would be the exact failure the governing rule
forbids.

---

## 12. What changes off-app

Four deliberate departures, each with a reason.

1. **The frame is a pseudo-element.** In the app, `.ffwin` puts the border and
   `clip-path` on the box. On the web the titled window needs a title that
   overhangs the top border, and clipping the box clips the title away. The
   frame moves to `::before` with `isolation: isolate` on the parent. The
   rendered result is identical.
2. **Counter windows sit on the ground, not on `panelFill`.** Driven by
   measurement — see §3.1.
3. **The site ships three fonts, not all of them.** The app bundles every face; a
   page should not send files it does not use. Both serve their own, so no font
   service sees anyone.
4. **A responsive scale exists.** The app is a desktop window with a minimum
   size, and its top bar adapts as the window narrows. The site runs 360px to 2560px, so `display` type uses `clamp()` between the documented
   sizes rather than sitting at one. The 8px rhythm is unchanged.

Everything else — every color, every role, every glyph, every corner, every
weight — is the app's.

---

## 13. Making a cartridge

Save a `.json` file in `~/.harnes/systems/` (make the folder if it is not there),
restart harNES, and pick the theme in CONFIG ▸ APPEARANCE ▸ THEME. No build, no
fork, no code.

```json
{
  "id": "vw-01",
  "name": "VW-01",
  "sprites": "nes",
  "palette": {
    "bg": "#1a1033", "paper": "#1a1033",
    "text": "#f8e8ff", "textDim": "#b08cd8", "border": "#4a2f7a",
    "accent": "#ff77e9", "panelFill": "#3a1f6a",
    "workingFill": "#00e5c0", "workingText": "#5cffe4", "idle": "#ffcc66",
    "dangerFill": "#ff3d7f", "dangerText": "#ff8fb3",
    "selected": "#ffcc66", "merc": "#77d9ff"
  }
}
```

Only `id`, `name` and `palette` are required. Fonts, glyphs and copy fall back
to the flagship, because a theme is something people write by hand and a
validator that demands every field is one nobody finishes.

**A checklist before you ship one:**

- [ ] `border` sits near the ground; `textDim` is comfortably readable. (§2.1)
- [ ] `textDim` on `bg` reaches 4.5:1.
- [ ] `text` on `panelFill` reaches 4.5:1, or you keep the text on it large
      (§3.4), or you have inverted the second tier instead (§3.2).
- [ ] `merc` is distinct from `accent` at a glance, or "not a session" stops
      reading.
- [ ] `selected` on `bg` reaches 4.5:1 — or you have accepted that it may only
      carry short labels at ≥19px/700.
- [ ] Every state in §5 is still tellable with the hue removed.
- [ ] `paper` equals `bg` unless your ground is deliberately stepped back.

A built-in always keeps its id, and every load is logged — which files
loaded, which were rejected and why. A broken download must not be able to take
the flagship away.

Full contract: [`EXTENDING.md`](../EXTENDING.md).

---

## 14. Sources

| Claim | Source in this repo |
|---|---|
| Palette, fonts, glyphs, copy | `src/systems/nes.ts` |
| Role definitions and the `paper` rationale | `src/core/theme.ts` |
| Light cartridge reasoning | `src/systems/nesLight.ts` |
| Four-green cartridge reasoning | `src/systems/gb.ts` |
| Frame, notch, lockup, counter construction | `src/renderer/styles.css` |
| Cartridge authoring contract | `EXTENDING.md` |
