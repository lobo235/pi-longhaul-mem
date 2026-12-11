# pi-longhaul-mem

![pi-longhaul-mem against pi alone: what a later session wakes up with (pi-default re-reads nothing; mem quotes the current lessons verbatim into the system prompt under a 2,000-character budget, with room for actual work), the hand-off band (period #1 chalks the lesson on the classroom board, periods #2, #47 and #90 read it off the board), and the three steps: the fact is recorded in your own words, the projection merges with no second store, the section renders once](https://raw.githubusercontent.com/lobo235/pi-longhaul-mem/main/.github/assets/infographic.png)

**Lessons that outlive the session.** [pi-longhaul](https://github.com/lobo235/pi-longhaul) records
the lesson with your words and their evidence; pi-longhaul-mem projects those events — plus this
directory's `LESSONS.md` — into every later session's system prompt: verbatim, newest first, under a
hard budget, with a read-only `lessons` tool for the rest of the store. No second store. No
paraphrase.

```
pi install npm:pi-longhaul-mem
```

Peer dependency: pi-longhaul (the event source; verified against 1.7.1 and 1.7.4) — install both. The plan and
the architecture are the source of truth: [docs/plan.md](docs/plan.md) and
[docs/architecture.md](docs/architecture.md).

> Or set it up with your agent: tell it *"Read
> https://raw.githubusercontent.com/lobo235/pi-longhaul-mem/main/docs/setup-with-an-agent.md and
> follow it."* It checks your setup read-only, asks one question at a time, and changes nothing
> without showing you the diff.

## Measured

Six synthetic fixtures, two arms (`mem` = both extensions, `pi-default` = pi alone), the same model
and settings for both ([docs/evaluation.md](docs/evaluation.md)):

| over 12 sessions | pi-longhaul-mem | pi alone |
|---|---|---|
| lesson facts recovered, verbatim | **8 of 8** | 0 of 8 |
| section-budget overruns | **0 of 6 fixtures** | — |
| startup model calls (the section renders at load) | **0** | — |

## Opt in

pi-longhaul-mem is opt-in, and the switch is one file: **write `{}` to
`<pi agent dir>/pi-longhaul-mem.json`** (usually `~/.pi/agent/pi-longhaul-mem.json`, or wherever
`PI_CODING_AGENT_DIR` points). Its presence opts the session in, and an opted-in session injects
every current lesson at `full` — verbatim, newest-first, under a 2,000-character section budget.
With no file, the extension changes nothing: installing it is free, and a session that never wrote
a lesson pays nothing (no scan, no tool registration, no startup model calls). An optional
per-directory `.pi-longhaul-mem.json` only narrows what the user file allows — a quieter level or a
smaller budget applies; a raise is ignored with a warning. A folder can also switch mem off
entirely: export `PI_LONGHAUL_MEM=off` for it, or list it in the user file's `offFolders` (exact
match — a subdirectory or worktree keeps its own door).

## What it does

- **Injection.** Every session start, the projection re-derives the lesson list — pi-longhaul's
  lesson events from this directory's earlier transcripts, plus the directory's `LESSONS.md` — and
  renders a `## Lessons` section into the system prompt: the lesson's own words, its user quote,
  evidence ids, newest first. Superseded and lifted lessons drop from the prompt but the tool still
  lists them. The section is rendered once, at load, and frozen: a lesson recorded mid-session is
  in the conversation as the tool's own result, and the next session's prompt quotes it — the
  prefix cache survives the session.
- **The `lessons` tool.** Read-only: `list` shows every lesson with its status (including
  superseded and lifted), `read <id>` shows one lesson's full text, quote, evidence and history. It
  never fails a turn, and `longhaul_recall` stays the session-record search door.
- **`/lesson <text>`.** Your own door into the store: appends the lesson as a bullet to this
  directory's `LESSONS.md`, in your words, and the projection picks it up at once. Hand-editing the
  file works the same way — the file is repository text, not a database.
- **Handoff.** pi-longhaul-mem answers `longhaul:lesson-kept` with `true` for a cwd it keeps (OR
  semantics — load order is an accident) and `longhaul:lesson-text` with a current lesson's words.
  mem never stands down for another keeper; lessons-wiki yields to it — where mem is loaded and on,
  mem is the only injector, and its answers come from this directory's files.
- **No second store.** The projection is derived from pi-longhaul's events and the file on every
  start and every event; nothing is cached as truth. ADRs:
  [0001 no second store](docs/adr/0001-no-second-store.md),
  [0002 LESSONS.md merge semantics](docs/adr/0002-lessons-md-merge-semantics.md),
  [0003 injection level defaults](docs/adr/0003-injection-level-defaults.md).

## Configuration

`pi-longhaul-mem.json` keys (all optional; the file's presence is the opt-in):

| key | default | meaning |
|---|---|---|
| `level` | `full` (when configured) | `full` injects every current lesson; `minimal` only this directory's own LESSONS.md notes; `off` injects nothing and registers no tool |
| `maxChars` | `2000` | the injected section's hard budget; over-budget lessons move behind the `lessons` tool, newest kept |
| `perLessonChars` | `400` | each lesson's rendered text cap, with an ellipsis; the full text stays one tool call away |
| `lessonsFile` | `LESSONS.md` | this directory's hand-written file, resolved inside this directory |
| `offFolders` | — | folder paths where mem is off; exact match against the session's cwd |

## Evaluation

Six synthetic fixtures, two arms, five scored measures — fidelity, retrieval, staleness, pollution,
cost — and one gate: `mem` ≥ `pi-default` on every measure, fidelity 100%, zero budget overruns. Five
single-line mutants are applied to `src/` and the gate re-run against each, so the gate is shown to
fail as well as pass. Record with `npm run eval:record`, score with `npm run eval:score`; the scored
run and its model are reported in [docs/evaluation.md](docs/evaluation.md).

## Development

```
npm test        # typecheck + unit tests (node --test)
npm run smoke   # the plan's four smoke scenarios: real pi, fake model, no network
```

Conventions mirror pi-longhaul's: `node --test`, a typecheck gate, pi-compat entries naming what
was run. The must-have checklist (MH-1..MH-12) in the plan is the scorecard: every row maps to a
scored measure or a named out-of-scope line.

## License

MIT