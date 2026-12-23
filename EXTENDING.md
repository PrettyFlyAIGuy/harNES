# Extending harNES

Three things are pluggable: **agents**, **systems** (themes) and **sprite sets**.
Each has one registry, and nothing outside that registry imports a plugin by
name — so a fork that adds one touches its own file and a single line, and never
has to merge a change to the thing it plugs into. **Spells** need no code at all:
they are saved prompts you edit in the app.

The layering underneath all of it (`npm run lint:boundaries` enforces the exact
rules in `.dependency-cruiser.cjs`):

| layer | may import | may touch |
|---|---|---|
| `src/core` | nothing but `src/shared` | pure logic only — no `node:*`, no Electron |
| `src/agents`, `src/systems`, `src/sprites` | `@core`, `@shared` | data + pure functions |
| `src/main` | anything but the renderer | filesystem, PTYs, IPC |
| `src/renderer` | `@core`, `@shared`, the registries | DOM |

`src/core` is pure and stays pure. That is what lets the renderer import the
registries at all — see the filesystem port below, which exists entirely because
one adapter reached for `node:fs` and dragged it into the browser bundle.

---

## A theme, without writing code

Save a `.json` file in `~/.harnes/systems/` (make the folder if it is not there),
restart harNES, and pick it in CONFIG ▸ APPEARANCE ▸ THEME.

```json
{
  "id": "vw-01",
  "name": "VW-01",
  "about": "Vaporwave - a mall at night, in the colors the posters were printed in.",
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

Only `id`, `name` and `palette` are required. Fonts, glyphs and copy fall back to
the flagship, because a theme is something people write by hand and a validator
that demands every field is one nobody finishes.

`about` is one sentence naming what the theme is **looking at**, printed under
the THEME row in CONFIG while someone steps through the set (DARK, LIGHT and
HANDHELD ship). A name is a word or two; this is the only place the app can tell
them what they are choosing, so it is worth writing even though nothing breaks
without it.

**Two roles are easy to get backwards**, and getting them backwards is what makes
a theme unreadable rather than ugly:

- `border` is a **track** — the unlit half of a gauge, the hairline between rows.
  It belongs near the **ground**.
- `textDim` is **quiet text**. It must be **readable**.

On a dark system those are both grays and the mistake is invisible. On a light
one they want opposite ends of the ramp, and swapping them makes every empty
meter read as full or every caption vanish.

`paper` is the ground in its purest form, used where a printed mark needs its own
field. Set it equal to `bg` unless your ground is deliberately off-white — the
light system steps its ground back for eye comfort, and the lockup keeps its
white anyway, because a logo is printed rather than lit.

Everything is logged: which files loaded, which were rejected and why, and which
were dropped for colliding with a built-in. Built-ins always win — a broken
download must not be able to take the flagship away.

---

## An agent

One file in `src/agents/`, one line in `src/agents/index.ts`.

```ts
export const MYAGENT: AgentAdapter = {
  id: 'myagent',
  label: 'MY AGENT',
  identity: 'discover',      // or 'assign' — see below
  hiresSubagents: false,
  attachesPictures: false, // true only if the agent opens a picture whose path is pasted
  models: ['fast', 'deep'],  // offered in CONFIG; [] means "the agent decides"

  launch: ({ sessionId, resume, model }) => ({
    command: 'myagent',
    args: model ? ['--model', model] : [],
  }),

  locate: (ctx, fs) => { /* find this pane's session record */ return null },
  parse: (text) => ({ contextUsed: 0, contextWindow: 0 }),
}
```

**Every field of a reading is optional.** A missing one blanks its gauge instead
of breaking a pane, so a half-finished adapter is worth having — a brand-new one
is simply a terminal that works, which is the right place to start.

### `identity` is the decision that shapes everything else

- **`assign`** — the agent lets harNES name the session before it starts (Claude
  Code takes `--session-id`). Finding the record is a path join, and the pane gets
  a file **watcher**.
- **`discover`** — it does not, so `locate` has to search after the fact, usually
  by working directory and start time. Two panes opened on the same directory in
  the same second can be confused. That is a real cost, and it is in the contract
  rather than hidden in an implementation.

Only `assign` agents get a watcher. The watcher tails a path derived from an id
we chose and watches a sibling directory for subagents; pointing it at a path an
agent invented arms a file watch that can never fire.

Where the agent says more, declare `chats` as well (see `src/agents/codex.ts`):
its records, its lock files and the program that holds them. harNES then gives
each conversation to one pane at most, by proof first (`src/core/chatOwner.ts`),
and does not ask `locate`.

### `locate` gets a filesystem, it does not import one

```ts
interface FileSystemPort { list; mtime; head; join; home; codexHome? }
```

Five methods, injected, and an optional sixth for a Codex home that has been moved. An adapter that imports `node:fs` cannot be loaded by the
renderer — which needs the registry to render the agent picker — and cannot be
tested without a real disk. `src/agents/nodeFs.ts` is the only file in that
directory that touches one; tests hand `locate` a directory tree written in the
test file.

### `hiresSubagents`

Set this to `true` when the adapter supplies recorded helper activity in
`mercs`. The Quest Log uses it to distinguish an empty session from a reader
without delegation support. For status-only events, set `statusOnly` and
`tokensHidden` to `true` and `hasReport` to `false`.

---

## A sprite set

Register a `SpriteSet` in `src/sprites/index.ts` and reference it from a system by
`"sprites": "<id>"`. Bodies are `archetype → pose → ordered frames`, base64 PNGs,
bottom-aligned and at most 52 pixels tall. A standing body is up to 48 wide in the
`nes` set and 36 in the `gb` set.

The `palette` function travels **with the art**: a set drawn for hardware with no
hue needs a different coloring scheme than one with 54 colors, so the mercenary
tinter belongs to the set rather than being chosen beside it.

An id nothing has registered falls back to the flagship's art at **lookup**, not
at validation — a theme naming a set its author has not installed yet is still a
usable theme, which is exactly the state you are in while making one.

---

## Model → class

`familyFor` maps a model name to one of four families. Anthropic's tiers and
Codex's levels are named explicitly because people have learned them;
**everything else is hashed** across the four, so a new vendor's
models each keep one family with no table to maintain, though two can share one.

`registerFamilyRule('mycorp', 'opus')` if you want a particular mapping. The four
families are `fable`, `opus`, `sonnet` and `haiku`.

---

## Things that are deliberately not pluggable

- **`core/` importing a registry.** Core is pure. Where core needs to tolerate a
  value only a registry can validate — a system id, an agent id, a model name —
  it validates the *shape* and lets the registry resolve the meaning at the point
  of use. That is why `summonAgent` is a `string` and not a union.

## Before you open a PR

`npm run verify` runs the typecheck for **both** the renderer and main, plus the
tests. `npm run build` additionally catches a plugin that has reached for
something the browser cannot have — if you see `has been externalized for browser
compatibility`, an adapter is importing a Node module it should be taking as a
port.
