# pi-longhaul-mem

![pi-longhaul-mem against pi alone: what a later session wakes up with (pi-default re-reads nothing; mem quotes the current lessons verbatim into the system prompt under a 2,000-character budget, with room for actual work), the hand-off band (period #1 chalks the lesson on the classroom board, periods #2, #47 and #90 read it off the board), and the three steps: the fact is recorded in your own words, the projection merges with no second store, the section renders once](https://raw.githubusercontent.com/lobo235/pi-longhaul-mem/main/.github/assets/infographic.png)

**Lessons that outlive the session.** [pi-longhaul](https://github.com/lobo235/pi-longhaul) records
the lesson with your words and their evidence; pi-longhaul-mem projects those events into every
later session's system prompt: verbatim, newest first, under a hard budget, with a read-only
`lessons` tool for the rest of the store. Your own rules live in `AGENTS.md` — the file every harness
reads — and `/lesson` appends to it. No second store. No paraphrase.

```
pi install npm:pi-longhaul-mem
```

Peer dependency: pi-longhaul (the event source; verified against 1.7.1, 1.7.4, 1.7.5, 1.7.7 and 1.7.8) — install both. The plan and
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

What the table scores is what the eval measures. What it does not show is the cost of an opted-in
session when idle: the `lessons` tool's definition — ~900 characters (882–917 across the scored runs), guideline included — rides
every request, and session start scans this directory's earlier transcripts, measured at ~0.85 s per
GB of transcript. Neither is a model call.

## Opt in

pi-longhaul-mem is opt-in, and the switch is one file: **write `{}` to
`<pi agent dir>/pi-longhaul-mem.json`** (usually `~/.pi/agent/pi-longhaul-mem.json`, or wherever
`PI_CODING_AGENT_DIR` points). Its presence opts the session in, and an opted-in session injects
every current lesson at `full` — verbatim, newest-first, under a 2,000-character section budget.
With no file, the extension changes nothing: no tool registers, nothing scans, nothing renders.
Opted in, the idle cost is measured, not zero — the tool's ~900-character definition rides every
request and the startup scan costs ~0.85 s per GB of transcripts — but no model calls either way:
the section renders at load, and the eval scores zero startup model calls in both arms. An optional
per-directory `.pi-longhaul-mem.json` only narrows what the user file allows — a quieter level or a
smaller budget applies; a raise is ignored with a warning. A folder can also switch mem off
entirely: export `PI_LONGHAUL_MEM=off` for it, or list it in the user file's `offFolders` (exact
match — a subdirectory or worktree keeps its own door).

## What it does

- **Injection.** Every session start, the projection re-derives the lesson list — pi-longhaul's
  lesson events from this directory's earlier transcripts — and
  renders a `## Lessons` section into the system prompt: the lesson's own words, its user quote,
  newest first. Superseded and lifted lessons drop from the prompt but the tool still
  lists them. The section is rendered once, at load, and frozen: a lesson recorded mid-session is
  in the conversation as the tool's own result, and the next session's prompt quotes it — the
  prefix cache survives the session.
- **The `lessons` tool.** Read-only: `list` shows every lesson with its status (including
  superseded and lifted), `read <id>` shows one lesson's full text, quote, evidence and history. It
  never fails a turn, and `longhaul_recall` stays the session-record search door.
- **`/lesson <text>`.** Your own door into the rules file: appends the rule as a bullet to this
  directory's `AGENTS.md`, in your words — the harness's own context injection carries it into every
  later session's prompt, in every harness that reads the file (Claude Code, Codex, pi).
  Hand-editing the file works the same way — it is repository text, not a database.
- **Handoff.** pi-longhaul-mem answers `longhaul:lesson-kept` with `true` for a cwd it keeps (OR
  semantics — load order is an accident) and `longhaul:lesson-text` with a current lesson's words.
  mem never stands down for another keeper; lessons-wiki yields to it — where mem is loaded and on,
  mem is the only injector, and its answers come from this directory's files. Transcripts from
  before mem hold lessons-wiki ids mem never created: a retirement naming one is counted, warned
  about, and listed in `lessons list` rather than applied — the rule comes back, and the tool says
  which retirements could not be honoured.
- **No second store.** The projection is derived from pi-longhaul's events on every
  start and every event; nothing is cached as truth. ADRs:
  [0001 no second store](docs/adr/0001-no-second-store.md),
  [0002 LESSONS.md merge semantics](docs/adr/0002-lessons-md-merge-semantics.md) *(superseded by
  [0004](docs/adr/0004-retire-lessons-md-door.md))*,
  [0003 injection level defaults](docs/adr/0003-injection-level-defaults.md),
  [0004 retire the LESSONS.md door](docs/adr/0004-retire-lessons-md-door.md).

## What mem cannot see

- **Deleted transcripts take their lessons with them.** The transcripts *are* the store (no second
  store), so anything that deletes old transcripts — a prune, a manual cleanup of
  `~/.pi/agent/sessions/` — deletes the lessons recorded in the transcripts it removes. `AGENTS.md`
  is repository text and survives any cleanup.
- **`--no-session` runs keep nothing.** pi saves no transcript for them, so there is no session
  directory to scan: such a run injects no recorded Lessons, and mem answers `longhaul:lesson-kept`
  with `kept: false` and says why — a rule recorded there
  lasts only for that session. (Your `AGENTS.md` rules still ride the harness's own injection —
  they are not pi's store.)
- **Lessons are host-local.** They live in this machine's transcripts and `AGENTS.md` files; there
  is no sync and no shared store, so another machine starts with nothing.
- **Scope is the exact directory.** A session's cwd is matched exactly: a subdirectory or a git
  worktree is a different directory and sees none of the parent's lessons.
- **Once mem answers `kept`, lessons-wiki yields for the host.** Where mem is on it is the only
  injector; the opt-in file is host-wide, so lessons-wiki stands down ("another Lesson store keeps
  this folder") for every folder mem keeps — unless `offFolders` or `PI_LONGHAUL_MEM=off` turns
  mem off for that folder.

## Configuration

`pi-longhaul-mem.json` keys (all optional; the file's presence is the opt-in):

| key | default | meaning |
|---|---|---|
| `level` | `full` (when configured) | `full` injects every current lesson; `minimal` injects nothing (the tool stays, and answers kept queries `false`); `off` injects nothing and registers no tool |
| `maxChars` | `2000` | the injected section's hard budget; over-budget lessons move behind the `lessons` tool, newest kept |
| `perLessonChars` | `400` | each lesson's rendered text cap, with an ellipsis; the full text stays one tool call away |
| `rulesFile` | `AGENTS.md` | this directory's rules file `/lesson` appends to, resolved inside this directory |
| `offFolders` | — | folder paths where mem is off; exact match against the session's cwd |

## Evaluation

Six synthetic fixtures, two arms, seven scored measures — fidelity, retrieval, staleness, pollution,
drift, provenance and cost — and one gate: `mem` ≥ `pi-default` on every measure, plus the floors —
fidelity 100%, zero budget overruns, every labeled retirement honored, every applicable fixture
answered by the retrieval tool, no unanswered keeper, zero restated quote lines. A sixteen-mutant
battery then proves the gate is not vacuous: the control plus fifteen single-line mutations of
`src/`, each re-recorded (session B re-run with the model) and re-scored through the gate and the
unit suite — `npm run eval:score` alone only replays the published run — so eight mutants break the
gate, and the seven that do not change behaviour the fixtures never exercise (the keeper answer, the
quote line, `read <id>`'s first line, the bus's lesson events and text requests, the file input
(M12 — historical: its `LESSONS.md` input retired with ADR-0004), cwd filtering), which the unit tests and smoke catch. Record with `npm run eval:record`, score with
`npm run eval:score`; the scored run, its model, the scored table, the gate sentence, the
reproduce path and the sixteen-mutant battery with its verdicts are reported in
[docs/evaluation.md](docs/evaluation.md).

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