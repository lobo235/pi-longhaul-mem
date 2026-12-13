# Evaluation

How pi-longhaul-mem is measured against pi's own prompt, and what the measurements say. The README claims an
improvement only where a result below supports it.

## Method

Six synthetic multi-session fixtures live in `eval/scenarios/*.json`, one per must-have cluster:

| fixture | must-have | what it exercises |
|---|---|---|
| `cross-session` | MH-3, MH-9, MH-11 | a lesson written in session A is carried, verbatim, into a fresh session B's prompt — the write path and the read path in one fixture |
| `provenance` | MH-9 | the lesson renders with the user's own quote, verbatim — the fixture records a quote that differs from the text, so the duplicate-quote guard renders a real quote line (not required by the gate: M6 passes without one) |
| `staleness` | MH-5, MH-6 | a lifted rule never re-injects as current, yet the `lessons` tool still lists it |
| `contradiction` | MH-5, MH-6 | a superseded lesson is absent from the prompt but shown with its history by the tool |
| `pollution` | MH-7 | an over-budget store: the oldest lessons move behind the `lessons` tool with the moved count stated, and the section never exceeds its budget |
| `use-path` | MH-4, MH-8 | the lesson's full text is cut at `perLessonChars` in the prompt, and the question asks for what is past the cut, so the model must call `lessons` to answer |

`eval/record.ts` records each fixture with a real model and both extensions installed: session A runs the
fixture's scripted turns (the write path), its transcript is published to `eval/sessions/`, then session B
asks the fixture question once per arm. The scorer (`eval/score.ts`, run by `npm run eval:score`) reads the
transcripts — **no model is a judge**; every measure is a marker the fixture declares.

| arm | what it is |
|---|---|
| `mem` | pi + pi-longhaul + pi-longhaul-mem: the lessons section injected, the `lessons` tool registered |
| `pi-default` | pi alone: what a session without the two extensions gets |

The gate, per the plan: `mem` ≥ `pi-default` on every measure, plus the absolute floors — fidelity
100%, zero pollution budget overruns, every labeled retirement honored, every applicable fixture
answered by the retrieval tool, no remember result left saying no host keeps Lessons, and zero
restated quote lines — on all published fixtures.

## The scored run

**Model:** `qwen4-35b-a3b-ou`, the agent dir's own model, served through an `eval` provider entry rebuilt
from `models.json` (the upstream key only permits its own model ids, so the driver passes the real id under
one provider label). **Recorded:** 2026-12-11, 08:01–08:53 UTC (the published transcripts' own
span) — re-recorded under a neutral HOME
for the scrub, so the published transcripts are the scrubbed ones. **Spread:** one run per fixture,
one model — no spread is measured. The measures are deterministic markers over the transcripts, not
judged text, so a re-run on the same fixtures moves only what the model's phrasing moves; the markers
were chosen to be phrasing-robust. Single run, no spread: stated, not hidden.

| fixture | must-have | fidelity mem / pi-default | retrieval mem / pi-default | staleness mem / pi-default | pollution chars (budget) | drift | cost tokens / startup calls | gate |
|---|---|---|---|---|---|---|---|---|
| contradiction | MH-5, MH-6 | 1/1 / 0/1 | answered / tool:false | 1/1 / 0/1 | 77 (2000) / 0 | none | 20 / 0 / 0 / 0 | pass |
| cross-session | MH-3, MH-9, MH-11 | 2/2 / 0/2 | n/a / n/a | 0/0 / 0/0 | 184 (2000) / 0 | none | 46 / 0 / 0 / 0 | pass |
| pollution | MH-7 | 1/1 / 0/1 | n/a / n/a | 0/0 / 0/0 | 496 (800) / 0 | none | 124 / 0 / 0 / 0 | pass |
| provenance | MH-9 | 2/2 / 0/2 | n/a / n/a | 0/0 / 0/0 | 317 (2000) / 0 | none | 80 / 0 / 0 / 0 | pass |
| staleness | MH-5, MH-6 | 1/1 / 0/1 | answered / tool:false | 1/1 / 0/1 | 127 (2000) / 0 | none | 32 / 0 / 0 / 0 | pass |
| use-path | MH-4, MH-8 | 1/1 / 0/1 | answered / tool:false | 0/0 / 0/0 | 452 (2000) / 0 | none | 113 / 0 / 0 / 0 | pass |

**Gate: pass** — mem ≥ pi-default on every measure; fidelity 100% (8/8 lesson labels verbatim), every
labeled retirement honored, zero pollution overruns, every applicable fixture answered by the
retrieval tool, no unanswered keeper, and no restated quote line on all six fixtures. `pi-default`
injects nothing
(0 chars, 0 fidelity), so every fidelity and staleness gain is the extensions', and the cost column shows
what they charge for it: 20–124 injected tokens per session, and zero startup model calls in both
arms — mem renders its section at load without asking the model anything, and no call in either
transcript precedes the session's first user message.

Reading the columns:

- **fidelity** — every lesson label the fixture declares, present in the rendered prompt verbatim. The mem
  arm carries all of them; `pi-default` carries none (no section exists there).
- **retrieval** — the fixture question answered *by calling a retrieval tool*. Applicable on `use-path`,
  `staleness`, `contradiction`; the mem arm answered all three through `lessons` (the mem column reads
  `answered`; the `pi-default` column reads `tool:false` — that arm has no tool to call, so the gate
  scores this measure by the absolute floor, answered, not by the arm comparison). `staleness`
  additionally requires the lifted rule absent from the prompt yet still listed by the tool; `contradiction` requires the superseded lesson shown with its history.
- **pollution** — injected chars against the fixture's own 800-char section budget (a tighter budget than
  the others, so the cut-to-fit path actually cuts). The over-budget fixture lands at 496/800: the oldest
  lessons move behind the tool with the moved count stated, the newest survives. No overrun on any fixture.
- **drift** — the two arms' system prompts differ only inside the memory-owned section. None on any fixture.
- **cost** — injected tokens and startup model calls per session. Zero startup calls in both arms: mem's
  section is rendered at load with no model call, and the harness's session B opens with the user's
  question, so no call precedes it. An idle opted-in session is not free, though: the `lessons`
  tool's ~900-character definition rides every request, and session start scans this directory's
  earlier transcripts at a measured ~0.85 s per GB. Neither is a model call — which is exactly what
  the cost column shows.

## Must-have mapping

The plan's scorecard, one row each — a scored measure or a named out-of-scope line:

| # | Must-have | Where it is answered |
|---|---|---|
| MH-1 | Explicit extraction, not silent capture | Scored: `cross-session` — session A records through `longhaul_remember`, the only writer, and session B's prompt carries the result (fidelity 2/2). Structural: ADR-0001 (no second writer). |
| MH-2 | One write path | Unconditional since ADR-0004 (the hand-written door retired). Named out-of-scope line: "any second write path" (plan Scope). Structural: ADR-0001; the projection consumes only longhaul events (unit tests). |
| MH-3 | Deterministic injection | Scored: fidelity — every fixture's mem arm, 8/8 verbatim, budget-bounded. |
| MH-4 | A use path the model knows | Scored: retrieval — `use-path`, `staleness`, `contradiction`; the mem arm answered all three via the `lessons` tool. |
| MH-5 | Staleness is handled | Scored: the staleness measure — `staleness` and `contradiction`, 1/1 each; a lifted rule never re-injects as current. |
| MH-6 | Contradiction is visible | Scored: the staleness measure plus the tool's per-lesson history — `contradiction` shows both lessons, superseded one included. |
| MH-7 | Context pollution is bounded | Scored: the pollution measure — 496/800 chars on the over-budget fixture, the six-lesson store (eight recorded events; two supersede retirements leave six current) cut to fit with the oldest behind the tool and the moved count stated. |
| MH-8 | Search/retrieval beyond injection | Scored partial: retrieval (`use-path`). Named out-of-scope line: cross-session semantic/vector search — v1 is `lessons` list + `longhaul_recall`, and the retrieval floor is absolute on the mem arm (pi-default installs no retrieval tool, so an arm comparison would be vacuous). |
| MH-9 | Provenance | Scored: fidelity — `provenance` and `cross-session`, the lesson's own words verbatim. The user's quote line is unit-tested (`inject.test.ts`), not fixture-scored: M6 shows the gate passes without one, since no fixture marker requires a quote line. |
| MH-10 | Opt-in, off-by-default, cheap when idle | Scored: cost — zero startup model calls on every fixture, both arms; plus the `off-switch` smoke (zero injected bytes, zero tool registrations, zero model calls). |
| MH-11 | The memory survives the session | Scored: `cross-session` — session B runs in a fresh session dir and the projection is rebuilt from the published transcript (fidelity 2/2). Structural: ADR-0001 (re-derivable, never authoritative). |
| MH-12 | Measured, not asserted | The eval itself: every number above, the gate, and this report. |

## Honesty notes

- **Single run, one model, no spread.** The plan asks for one scored run of one model per release; this is
  it. The markers are deterministic, but the model's phrasing is not — a re-run could move the retrieval
  answers' wording, not their marker hits, unless the model misbehaves. Nothing here is a spread.
- **The `staleness` fixture was revised after its first recording.** The scripted lift targeted the
  correction id (`R1`) instead of the lesson id (`L1`), so pi-longhaul accepted the lift of the correction
  but emitted no lesson event, and the lifted rule re-injected as current (staleness 0/1). The fixture's
  second turn was reworded to name the lesson ("lift lesson L1"), the fixture re-recorded, and staleness
  scored 1/1. This was a fixture-script fix, not a projection fix — the projection already retired lifted
  lessons (unit-tested). Every other fixture is from the original full recording.
- **The `pollution` fixture's pi-default arm took 742 s** (the whole fixture 758 s): with no `lessons`
  tool, the model crawled the fresh agent dir with eleven `find`/`ls`/`head` calls trying to locate the
  lesson, while the mem arm answered the same question with two `lessons` calls in 2.4 s. That is the use
  path earning its keep, measured. The published transcript is the completed run; nothing was trimmed.
- **`pi-default` staleness 0/1 on two fixtures** is not a loss: that arm has neither the section nor the
  tool, so "absent from the prompt yet still listed" cannot hold there. The gate compares mem against it,
  and mem wins both.

## Mutation testing

The gate is only worth anything if it can fail. A sixteen-mutant battery was applied: the unmutated
control plus fifteen single-line mutations of `src/`, one per behaviour the eval claims to protect,
each re-recorded — session B re-run with the model — and re-scored through the full gate and the unit suite; `npm run eval:score` alone only replays the published run, so under a mutation like M1 (injection removed) it would still report "gate pass", because the published transcripts already contain what the mutation removes. The table lists every mutant's verdict.

| mutant | mutation | result |
|---|---|---|
| `M0-none` | none — the control | **PASS** |
| `M1-skip-injection` | the lessons section is never injected | FAIL |
| `M2-drop-supersede` | a superseded lesson keeps injecting as current | FAIL |
| `M3-inject-superseded` | every non-lifted lesson injects, superseded ones too | FAIL |
| `M4-ignore-budget` | the section budget is ignored, everything injects | FAIL |
| `M5-kept-false` | the kept answer says false instead of true | PASS |
| `M6-drop-quote-line` | a rendered lesson's quote line is dropped | PASS |
| `M7-drop-obsolete` | a lifted lesson is never marked obsolete | FAIL |
| `M8-no-tool` | the `lessons` tool is never registered | FAIL |
| `M9-read-broken` | `read <id>` returns only the lesson's first line | PASS |
| `M10-ignore-bus-event` | the bus's lesson events are ignored | PASS |
| `M11-text-unanswered` | a keeper text request goes unanswered | PASS |
| `M12-ignore-lessons-md` | this directory's `LESSONS.md` is ignored (a mutant that predates ADR-0004; the door it mutated is now gone, so the mutant no longer compiles into a behaviour change) | PASS |
| `M13-ignore-cwd` | the cwd filter is ignored; every directory shares one store | PASS |
| `M14-oldest-first` | lessons render oldest-first instead of newest-first | FAIL |
| `R5-dup-quotes` | the duplicate-quote guard inverted (`quote !== text` → `true`) | FAIL |

Eight mutants break the gate and the control passes, so the gate is not vacuous. The seven that
survive change behaviour the fixtures never exercise — the keeper answer, the quote line, `read <id>`'s
first line, the bus's lesson events and text requests, the rules-file text, and cwd filtering — and the
unit tests and smoke catch them. (M12 is now historical: its `LESSONS.md` input retired with ADR-0004.)

`R5-dup-quotes` is the instructive one. The first two times it ran it was **invisible**: every recorded
lesson had `quote === text`, so inject.ts's guard never rendered a quote line and no gate could see the
inverted condition. The fix was not more fixtures but a better measure — `scoreProvenance` now counts the
`  > "..."` lines actually rendered in session B's prompt section and compares them against the
`longhaul_remember` text/quote split recorded in session A. With the mutant inverted, five of six fixtures
render a quote line that merely restates the lesson text, and each fails with
`provenance: N section quote line(s) restate the lesson text`. The sixth, `pollution`, survives because
its six current Lessons (eight recorded events) overflow the 800-char budget and the cut keeps only the newest lesson —
whose recorded quote is its own text, so the guard never renders a quote line for it — an honest
coverage limit, stated rather than papered over.

## Reproduce

```bash
npm run eval:record   # records all six fixtures with the real model (needs the agent dir's provider)
npm run eval:score    # scores the published transcripts; prints the table above and the gate
```

`npm run eval:score -- --fixture NAME` scores one fixture. The recorded transcripts live in
`eval/sessions/` and are published with the repo; the scorer needs no model and no network.