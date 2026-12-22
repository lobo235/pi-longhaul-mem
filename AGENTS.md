# Working on pi-longhaul-mem (for coding agents)

pi-longhaul-mem is a pi extension giving sessions durable cross-session memory: project lessons quoted
verbatim into later sessions' system prompts, fed by pi-longhaul's `longhaul:lesson*` events. The plan
and architecture are the source of truth in this repo — [docs/plan.md](docs/plan.md) and
[docs/architecture.md](docs/architecture.md). Read them before changing behaviour; the must-have
checklist (MH-1..MH-12) is the scorecard. pi-longhaul is the peer dependency.

## Commands

```bash
npm ci                 # Node >= 22.19; installs the vendored pi as a devDependency
npm test               # typecheck + every src/, eval/ and scripts/ *.test.ts; must pass before any commit
npm run typecheck      # tsc --noEmit
npm run smoke          # the plan's four smoke scenarios: real pi, fake model, no network
npm run eval:record    # record the six fixtures with the real model (both arms)
npm run eval:score     # score the recorded transcripts; writes score-out/report.md
npm run check-pack     # what npm would publish: nothing test-only, nothing missing
```

## Layout

- `src/` — projection, render/inject, `lessons` tool, config (module shapes in docs/architecture.md)
- `eval/` — headless-pi eval harness: `scenarios/` fixtures, `record.ts` (records session A + session B
  per arm), `score.ts`/`run.ts` (scorer + gate, writes `score-out/report.md`); published transcripts in
  `sessions/`, scored output in `score-out/` (tracked: the gate's own evidence)
- `scripts/mem-smoke.ts` — the plan's four smoke scenarios (lesson-to-prompt, rules-file,
  off-switch, kept-event): real pi, fake model, no network
- `scripts/check-pack.ts` — the release-path pack check (mirrors pi-longhaul's)
- `.github/workflows/` — `ci.yml` (test matrix + smoke) and `release.yml` (tag → verify → npm
  trusted publishing → GitHub Release, mirroring pi-longhaul's)
- `docs/` — the plan, the architecture, the three research briefs, the eval write-up, and the
  agent setup path; `docs/adr/` — the four build-time ADRs
- `AGENTS.md` — this file: the operator's own rules for this repo, verbatim; `/lesson` appends to it,
  and every harness reads it (ADR-0004 retired the separate LESSONS.md door)
- `pi-compat.json` — pi versions verified against; add an entry per verification, with what was run

## Integration Surface & Consumers

What pi-longhaul-mem exposes, and who depends on it. The README's install and configuration sections
are the user-facing contract; this list adds who reads each part, so a change can update them in the
same piece of work.

**Exposes**

- The npm package `pi-longhaul-mem`: the pi extension entry `src/index.ts` (`package.json`
  `pi.extensions`) and the shipped files in `package.json` `files`. The TypeScript modules are not
  an importable API.
- The `longhaul:lesson*` bus contract it consumes from pi-longhaul: the three channel names,
  LessonEvent/LessonBody v1, and the lesson-text/lesson-kept query shapes.
- The `longhaul:lesson-kept` reply: `true` for a cwd pi-longhaul-mem keeps (the hand-off).
- The read-only `lessons` tool and the `/lesson` command, and their parameters.
- The config file `pi-longhaul-mem.json` in pi's agent dir (keys in the README's *Configuration*
  section); a per-directory `.pi-longhaul-mem.json` only narrows what the user file allows.
- The injected lesson section of the system prompt: its heading, verbatim rendering, and the
  2,000-character budget.
- `pi-compat.json`: the pi versions verified against, with what was run.

**Consumers**

- pi users who install both extensions; their sessions receive the lesson section.
- pi-longhaul: its bus contract is the event source; renaming a channel or reshaping
  LessonEvent/LessonBody is a change there and here at once.
- The eval harness (`eval/`) and the smoke scenarios (`scripts/mem-smoke.ts`): they drive the same
  surface and gate releases on it.
- Docs that describe the surface: README, `docs/plan.md`, `docs/architecture.md`,
  `docs/evaluation.md`, `docs/setup-with-an-agent.md`, `CHANGELOG.md`.

## Source of truth

- `docs/plan.md` — the plan: scope, the must-have checklist (MH-1..MH-12), the testing framework.
- `docs/architecture.md` — module shapes, data model, event contracts, failure matrix.
- `docs/adr/` — the build-time ADRs: 0001 no second store, 0002 LESSONS.md merge semantics
  (superseded by 0004), 0003 injection level defaults, 0004 retire the LESSONS.md door.
