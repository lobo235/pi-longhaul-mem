# pi-longhaul-mem: plan and architecture

> Source of truth: this repository (the estate wiki carries a mirror, captured 2026-12-13).
> `architecture.md` holds the design details (module shapes, data model, event contracts, failure
> matrix).

pi-longhaul-mem is a pi extension that gives a session durable, cross-session memory: Lessons that
quote the user and a decision/dead-end ledger, injected into the system prompt on every later session and
fed by `pi-longhaul`'s `longhaul:lesson*` events. It installs alongside pi-longhaul and treats it as its
peer dependency — the same shape as the lessons-wiki extension, generalized.

This document is the plan: what is built, why it is shaped this way, how it is tested, and when it is done.
`architecture.md` holds the design details (module shapes, data model, event contracts, failure matrix).

## Context: the three briefs and what they asked for

| brief | verdict it reaches | what it means for us |
|---|---|---|
| `claude-memory-research-brief.md` | Claude Code and pi have the same **primitives** (hooks, tools, prompt injection, skills); the gap is **defaults, guidance, and enforcement** — Claude ships memory on by default with a schema, pi ships the machinery and no policy. | Do not build a new store. Build the policy layer on pi's own primitives, and make it on by default. |
| `codex-memory-research-brief.md` | Codex's durable-memory edge is **one write path** (codex owns it: the model never hand-writes) and **deterministic injection** (exact text, every run). Its cost is one write path and weak cross-session search. | One write path through longhaul's ledger; verbatim injection; `longhaul_recall` as the search escape hatch. |
| `agent-memory-systems-research-brief.md` | Memory is four jobs: extraction, storage, selection, use — every framework fails somewhere; the failure modes are named (staleness, promotion, contradiction, context pollution, retrieval). The must-have checklist is below. | The architecture answers each checklist item explicitly (see `architecture.md` §Must-haves). |

## Must-haves checklist (from the three briefs)

Scored in the testing section and enforced in code. Source: the systems brief's framework survey plus the
gaps named in the claude and codex briefs.

| # | Must-have | Where it is answered |
|---|---|---|
| MH-1 | **Explicit extraction, not silent capture** — memory is written when something worth remembering happened, by a defined writer. | pi-longhaul's lesson/decision recording is that writer (ADR-0002: code writes facts, the model writes the diff). pi-longhaul-mem adds no second writer for the durable store. |
| MH-2 | **One write path** — every durable fact enters through exactly one door, so the store cannot fork. | `longhaul:lesson*` / `longhaul:lesson-kept` events → one projection module. Unconditional since ADR-0004: the hand-written `LESSONS.md` door retired, so the projection has exactly one input. (The operator's rules live in `AGENTS.md`, a harness surface — not a projection input.) |
| MH-3 | **Deterministic injection** — exact known text injected every session, no retrieval luck for the core; bounded by size. | System-prompt section rendered from the projection under a hard token budget; newest/strongest first, rest behind `lessons`. |
| MH-4 | **A use path the model knows** — the model can pull the full store when the injection is not enough. | The `lessons` tool (list/read) + `longhaul_recall` for per-lesson history. Both registered unconditionally. |
| MH-5 | **Staleness is handled** — lifted rules retire, superseded lessons are marked, nothing re-injects a withdrawn rule as new. | Lifts (`supersedes`) and retirements are longhaul's; the projection drops superseded text and marks lifted lessons. |
| MH-6 | **Contradiction is visible, not silent** — conflicting lessons both surface, newest first, or the conflict is recorded. | The projection never silently picks; the tool shows history per lesson (every version, with evidence). |
| MH-7 | **Context pollution is bounded** — memory cannot crowd out the work. | Token caps at every level: per-lesson, per-section, per-prompt. Measured in the eval, not assumed. |
| MH-8 | **Search/retrieval beyond injection** — the rest of the store is findable. | `longhaul_recall` (session record) + the `lessons` tool's list (project lessons); cross-session semantic search is deliberately out of scope for v1 (see Scope). |
| MH-9 | **Provenance** — every lesson carries its user quote and evidence id, and shows them. | Longhaul's data model already requires this (v1.5.0: "Lessons quote the user and keep what still holds"); the injection renders the quote. |
| MH-10 | **Opt-in, off-by-default, cheap when idle** — a session that never wrote a lesson pays nothing. | Config gate + empty projection renders nothing; zero model calls at startup. |
| MH-11 | **The memory survives the session** — entries are part of the durable record, not a side file that drifts. | Lessons live in the longhaul store (transcript custom entries + store); the projection is rebuilt from them, so a corrupted cache is re-derivable. |
| MH-12 | **Measured, not asserted** — every claim about memory quality has a number behind it. | The eval harness scores injection fidelity, recall, and cost against `pi-default`, the same way pi-longhaul's scorer does. |

## Architecture summary

Four modules, one data flow (details in `architecture.md`):

```
pi session ── pi-longhaul (peer dep) ── emits longhaul:lesson / lesson-text / lesson-kept
                                          │
                    pi-longhaul-mem  [projection]  ← reads longhaul store lessons
                                          │          (the file door retired, ADR-0004)
                                          ▼
                                    [render]  bounded, verbatim, newest first
                                          │
                       system prompt section  +  `lessons` tool (list/read)
```

- **projection.ts** — the single read model. Consumes the three longhaul channels, dedupes,
  orders, caps. Rebuildable at any time from its inputs; no cache of its own beyond a derived
  file it can delete and re-render.
- **inject.ts** — renders the projection into a system-prompt section under `maxChars`, honoring
  `off`/`minimal`/`full` levels (claude brief's "defaults" ask: on by default at `full` for opted-in users).
- **tool.ts** — the `lessons` command/tool: list project lessons with status, read one lesson with its
  full history and evidence, and `--why`-style provenance. Pure read; writes nothing.
- **config.ts** — the opt-in surface: `~/.pi/agent/pi-longhaul-mem.json` plus per-project overrides.
  Defaults chosen so installing both extensions changes nothing until a session writes a lesson.

## Scope

**In (v1):** projection + injection + `lessons` tool + config; the hand-written `LESSONS.md` merge
(retired in 0.2.0, ADR-0004); handoff
(`longhaul:lesson-kept` consumption; coexistence with lessons-wiki); eval harness with three
scored questions;
smoke tests against a fake model (no network); README.

**Out (v1), named so they are not forgotten:**
- Cross-session semantic/vector search over lesson text (MH-8 partial: `longhaul_recall` + list only).
  Upgrade when a store grows past what list+recall can serve.
- Auto-promotion of session lessons into project lessons without human review. Lessons are recorded
  by longhaul's writer already; promotion is a future curation surface.
- Any second write path. The codex brief's one-write-path verdict wins: pi-longhaul-mem writes no
  durable store of its own.
- Memory for other agents (the codex/claude comparison targets); this is pi's policy layer, full stop.

## Testing framework

Three layers, all headless, all runnable in CI without a key except the eval.

**1. Unit (no pi, no model).** Pure functions over fixtures: projection merge/dedupe/order/cap;
render under budget; config precedence. Table-driven, like pi-longhaul's `test/`. `npm test`.

**2. Smoke (fake model, no network).** Reuse pi-longhaul's `scripts/smoke-harness.ts` pattern: a fake
OpenAI-compatible server on loopback, fresh agent dir and transcript, allowlisted env. The smokes answer
the integration question: *do a lesson event, a hand-written rules-file bullet, and a config flip
produce the
injected text and the tool answer we expect, in a real pi run?* Scenarios:
- `lesson-to-prompt`: emit `longhaul:lesson` via a scripted session → next session's system prompt
  contains the verbatim quote.
- `rules-file`: `/lesson` appends to AGENTS.md → the harness's own context injection carries it
  into the next session's prompt (ADR-0004).
- `off-switch`: config off → zero injected bytes, zero tool registrations, zero model calls logged.
- `kept-event`: `longhaul:lesson-kept` marks a lesson kept (no re-prompt), the tool shows it.

**3. Eval (headless pi, real model — the must-have scorecard).** This is the brief's "measure against
must-haves" made concrete, and it copies pi-longhaul's evaluation contract: published synthetic sessions,
a scorer that reads transcripts, arms compared against `pi-default`.

- **Sessions:** six synthetic multi-session fixtures in `eval/sessions/`, each exercising one must-have
  cluster: staleness (lifted rule reappears), contradiction (two lessons, one wins), provenance (quote
  rendering), pollution (over-budget store), use-path (model must call `lessons` to answer),
  cross-session (lesson written in session A, used in session B). Recorded with a scripted driver that
  runs pi headless (`--mode json`) over both sessions per fixture.
- **Scoring, per arm (`mem` = both extensions, `pi-default` = pi alone):**
  - `fidelity` — every lesson label present in the rendered prompt, verbatim (MH-3, MH-9).
  - `retrieval` — the model answers the fixture question by calling `lessons`/`longhaul_recall` (MH-4, MH-8).
  - `staleness` — a lifted lesson absent from the prompt but still listed by the tool (MH-5, MH-6).
  - `pollution` — injected chars within budget, and a transcript diff showing no drift (MH-7).
  - `cost` — injected tokens and startup model calls per session (MH-10, MH-12).
- **Gate:** `mem` ≥ `pi-default` on every measure, plus the absolute floor — `fidelity` 100% on the
  published fixtures, `pollution` zero budget overruns. One run of one model per release, reported in
  `docs/evaluation.md`, same honesty rules as pi-longhaul's (single runs, spreads named, no overclaiming).

The eval answers the briefs' questions directly: extraction (does the recorded lesson survive into the
prompt), selection (does the budget pick the right lessons), use (does the model retrieve), staleness,
contradiction, provenance — each with a number.

## Build order

1. **Scaffold** — package.json (peer dep on pi-longhaul, pi-compat), tsconfig, test runner, lint. The
   repo layout mirrors pi-longhaul's: `src/`, `test/`, `eval/`, `scripts/`, `docs/`.
2. **Projection + render + config** (unit-tested first; the pure core).
3. **Injection + lessons tool** (smoke-tested against the fake model).
4. **Handoff** — `lesson-kept` consumption; coexistence behavior documented.
5. **Eval harness** — fixtures, scorer, first scored run; `docs/evaluation.md` written from the run.
6. **README + ADRs** — one ADR per decision that a reader would question (ADR-0001: no second store;
   ADR-0002: LESSONS.md merge semantics, superseded by ADR-0004; ADR-0003: injection level defaults;
   ADR-0004: retire the LESSONS.md door).

Each step lands with its tests; nothing ships red. Step 5's fixtures are the acceptance gate for the
whole plan: the must-have table is the scorecard, and `docs/evaluation.md` is the receipt.

## Done when

- Both extensions installed, one lesson recorded in a session, a second session's prompt carries it
  verbatim — proven by a smoke, not by a claim.
- `npm test`, the smokes, and one scored eval run all pass on the published fixtures.
- The must-have table above maps 1:1 to a scored measure or a named out-of-scope line.
- README explains the opt-in in one paragraph; the eval report names its model and spread.
