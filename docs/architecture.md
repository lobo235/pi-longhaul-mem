# pi-longhaul-mem: architecture

Design details for `plan.md`. Four modules, one data flow, one write path. Everything here follows the
contracts pi-longhaul already publishes (v1.5.0+): its three lesson channels, its store, and its
`longhaul_recall` tool.

## Data flow

```
                       ┌──────────────────────────── pi-longhaul (peer dependency) ─────────┐
                       │  code records facts · model writes diff · longhaul:lesson events    │
                       └───────┬──────────────────┬──────────────────────┬──────────────────┘
                    longhaul:lesson   longhaul:lesson-text   longhaul:lesson-kept
                       │                  │                      │
                       ▼                  ▼                      ▼
                 ┌─────────────────────────── projection.ts ───────────────────────────┐
                 │  inputs: lesson events only — the file door retired (ADR-0004)        │
                 │    1. longhaul store lessons (transcript custom entries)             │
                 │    2. lesson-kept marks (which lessons a listener kept)              │
                 │  rules: dedupe by id → drop superseded → order newest-first          │
                 │         → cap per lesson                                             │
                 └───────────────┬───────────────────────────────┬─────────────────────┘
                                 ▼                               ▼
                    inject.ts (system prompt)            tool.ts (`lessons` tool)
                    verbatim, bounded, off=empty         list / read / history, read-only
```

### The write path (one door)

pi-longhaul-mem records nothing. Every durable fact arrives through pi-longhaul's existing writer
(ADR-0002 of pi-longhaul: code writes facts, the model writes the diff; ADR-0007: code records operator
answers). The three channels it emits, verified against its source:

| channel | payload | what the projection does with it |
|---|---|---|
| `longhaul:lesson` | the lesson record (id, text, quote, evidence, status) | upserts into the projection |
| `longhaul:lesson-text` | rendered lesson text for the prompt | feeds the warm/live path; projection reads the store directly instead |
| `longhaul:lesson-kept` | the query whose lesson a listener kept | marks the lesson `kept` (informational; does not re-prompt) |

The projection reads no file. The old second door — the hand-written `LESSONS.md` — retired with
ADR-0004: the operator's rules now live in `AGENTS.md`, the file every harness reads, and the
harness's own context injection carries them into the prompt. `/lesson` appends a bullet to that
file (`rulesFile`, default `AGENTS.md`); mem's projection sees the events alone.

### The read model

`projection.ts` exposes one pure function:

```ts
project(inputs: ProjectionInput): Lesson[]   // Lesson = { id, text, quote?, evidence?, status, source }
```

- **Dedupe** by lesson id; a later input replaces an earlier one.
- **Drop superseded** lessons (`status: "superseded" | "lifted"`) from the *injected* list but keep them
  in the *listable* set — the tool must still show them (must-have MH-5/MH-6).
- **Order** newest-first by the record's own timestamp; ties break by id for determinism.
- **Cap** each lesson's rendered text at `perLessonChars` (default 400) with an ellipsis; the full text
  stays one tool call away. This is MH-7 at the per-lesson level; `inject.ts` caps the section.

No cache. The projection is re-derived from its inputs on every session start and on every
`longhaul:lesson*` event; derivation is cheap (read store entries, sort). A derived file
(`.pi/longhaul-mem/derived.json`) may exist for fast startup but is deleted and rebuilt whenever the
inputs change — it is never the source of truth (MH-11).

## Injection (`inject.ts`)

- Renders `## Lessons` into the system prompt through pi's `beforeagentstart`/system-prompt hook.
- **Level defaults** (claude brief: memory must be on by default for opted-in users):
  - `full` (default): all current lessons, verbatim, newest-first, under `maxChars`.
  - `minimal`: injects nothing; the tool stays registered and answers kept queries `false` — the
    rule reaches no prompt here (ADR-0004's reason sentence).
  - `off`: renders nothing; the tool is not registered either.
- **Budget:** `maxChars` default 2,000 (about 500 tokens). When over budget, the *oldest* lessons move
  behind the `lessons` tool, newest kept. The budget is measured in the eval (MH-7, MH-12), not assumed.
- **Verbatim rule:** injected text is the lesson's own words — quote included, never paraphrased. This
  is the codex brief's deterministic-injection verdict and pi-longhaul's own ADR-0001 discipline
  (state over summary). A renderer that rewrites is a bug, tested for in unit tests.

## The `lessons` tool (`tool.ts`)

Registered via `pi.registerTool` as `lessons` — model-callable (MH-4). There is no slash command, and
`longhaul_recall` (pi-longhaul's own tool) stays the session-record search door (MH-8): this tool is
the project view. Read-only; it writes nothing, ever. Parameters: `mode` (`list` | `read`) and, for
`read`, an `id`.

- `mode=list` — every lesson with id, status (current / kept / superseded / lifted), and a
  one-line text. Superseded and lifted lessons are listed, not hidden (MH-5).
- `mode=read, id=<id>` — full text, the user quote, evidence ids, and **history**: every event that
  names the lesson (a supersede names the words that replaced it and the id that did; a retirement names
  its own), so a contradiction is visible rather than resolved silently (MH-6, MH-9).

Failure posture: unknown id → the id plus the nearest ids, not an error page. Empty store → one line
saying so. The tool never fails a turn.

## Config (`config.ts`)

`~/.pi/agent/pi-longhaul-mem.json`, merged over defaults, then per-project `.pi-longhaul-mem.json`:

```json
{ "level": "full", "maxChars": 2000, "perLessonChars": 400, "rulesFile": "AGENTS.md" }
```

- Precedence: project file → user file → defaults. First key wins per field (shallow merge; no deep
  merge — one less thing to explain).
- Invalid file → defaults + a warning line, never a failed session start (pi-longhaul's
  default-deny discipline: a broken config degrades, it does not block).
- `off` is a real state: zero injection, zero tool, zero model calls at startup (MH-10).

## Handoff and coexistence

pi-longhaul-mem and lessons-wiki can both be installed; pi-longhaul stays a producer that knows
neither. The seam contract (amber-wigeon's review, 2026-12-10, revised 2026-12-11) settles who
speaks for a cwd:

- **mem never stands down; lessons-wiki yields.** mem has no brief detection at all: a
  `lessons-wiki.brief` entry on the live branch or in an earlier transcript no longer silences it.
  The yield runs the other way: before its first brief, lessons-wiki emits pi-longhaul's
  `longhaul:lesson-kept` query for its cwd, and if any listener answers `kept: true` — mem does,
  wherever it is on — lessons-wiki stands down for the session: no brief, no record, no kept or
  text answers. So in a cwd where both are installed and mem is on, mem is the only injector; with
  mem off, lessons-wiki keeps the cwd. The disciplines mem mirrors from the wiki store: ids are
  never reused, supersede and obsolete are status changes, lesson text is answered from current
  entries only, and the rendered section escapes what a cloned file could inject.
- **`lesson-kept` is OR, not last-writer-wins.** Extension load order is an accident, so a keeper
  that will keep the Lesson sets `kept=true`; `kept=false` with a `why` is written only while
  `kept` is still undefined, and `true` is never overwritten. mem answers only where it is on
  (`level != off`) and only for its own cwd, and only ever with `true`, so `kept=true` wins
  whatever order the listeners run in — and is what makes lessons-wiki yield. Unanswered means no
  listener said, and the Lesson still goes out.
- **`lesson-text` is first-answer-wins.** mem answers a text query from its own projection: the
  lesson's words and type, current entries only (a superseded or lifted lesson's words no longer
  bind). A yielded lessons-wiki answers nothing, so mem's answer stands; the first-answer guard
  stays for any listener that does answer. (An unchecked supersede still goes out;
  `longhaul_recall` stays the search door.)

## Failure matrix

| failure | behavior | why |
|---|---|---|
| pi-longhaul not installed | extension loads, warns once, renders nothing | peer dep is soft at runtime; `/lesson` still appends to the rules file |
| store unreadable / corrupt | projection rebuilds from the events it can read | derived state never blocks the source |
| lesson event mid-session | projection updates live; next prompt shows it | events are the live path; no restart needed |
| over-budget store | oldest lessons move behind the tool, newest kept, count stated in one line | bounded pollution, visible truncation |
| two lessons contradict | both inject, newest first; `read <id>` shows both versions | MH-6: contradiction is visible, not resolved |
| config invalid | defaults + warning | degrade, do not block |
| AGENTS.md missing | normal; the harness injects nothing extra | the file is optional |

## Must-have → module map (the scorecard's other half)

| # | must-have | module | test |
|---|---|---|---|
| MH-1 | explicit extraction | (longhaul's writer) | eval: recorded lesson survives |
| MH-2 | one write path | projection.ts | unit: merge/dedupe table |
| MH-3 | deterministic injection | inject.ts | unit: verbatim render; smoke: lesson-to-prompt |
| MH-4 | known use path | tool.ts | smoke: tool answers; eval: retrieval |
| MH-5 | staleness | projection.ts | unit: superseded dropped from prompt, kept in list |
| MH-6 | contradiction visible | projection.ts + tool.ts | eval: contradiction fixture |
| MH-7 | bounded pollution | inject.ts | eval: pollution fixture, zero overruns |
| MH-8 | retrieval beyond injection | tool.ts | eval: retrieval fixture |
| MH-9 | provenance | projection.ts + tool.ts | unit: quote/evidence render |
| MH-10 | opt-in, cheap when idle | config.ts | smoke: off-switch |
| MH-11 | survives the session | projection.ts | unit: derived file re-derivable |
| MH-12 | measured | eval/ | scored run, docs/evaluation.md |

## ADRs (committed)

Committed to the repo (`docs/adr/`):

- [ADR-0001 — no second store](adr/0001-no-second-store.md)
- [ADR-0002 — LESSONS.md merge semantics](adr/0002-lessons-md-merge-semantics.md) *(superseded by ADR-0004)*
- [ADR-0003 — injection level defaults](adr/0003-injection-level-defaults.md)
- [ADR-0004 — retire the LESSONS.md door](adr/0004-retire-lessons-md-door.md)

- **ADR-0001 — no second store.** pi-longhaul-mem adds no database; the projection is derived. Considered:
  a vector index beside the store (rejected for v1: lifecycle and privacy cost, per the systems brief;
  revisit when list+recall stop serving).
- **ADR-0002 — LESSONS.md merge semantics.** User file wins on conflict and is marked. Considered:
  store-wins (rejected: the user's file is the readable one) and two-way merge (rejected: no conflict
  resolution worth its code in v1). *Superseded by ADR-0004: the file door itself retired.*
- **ADR-0003 — injection level defaults.** `full` on by default for opted-in users, `off` when
  unconfigured. Considered: minimal-by-default (rejected: the claude brief's gap is defaults, and a
  memory the user must remember to turn on is the pi gap we are fixing).
- **ADR-0004 — retire the LESSONS.md door.** The second door retired; operator rules live in
  `AGENTS.md`, which every harness reads, and `/lesson` appends to it. Considered: keep the door and
  mirror into AGENTS.md (rejected: two copies drift), retire `/lesson` too (rejected: its guards are
  worth keeping), and default to `CLAUDE.md` (rejected: Codex reads `AGENTS.md`, not `CLAUDE.md`).
