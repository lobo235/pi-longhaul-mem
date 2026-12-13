# Working on pi-longhaul-mem (for coding agents)

pi-longhaul-mem is a pi extension giving sessions durable cross-session memory: project lessons quoted
verbatim into later sessions' system prompts, fed by pi-longhaul's `longhaul:lesson*` events. The plan
and architecture are the source of truth in this repo — [docs/plan.md](docs/plan.md) and
[docs/architecture.md](docs/architecture.md). Read them before changing behaviour; the must-have
checklist (MH-1..MH-12) is the scorecard.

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
  `sessions/`, scored output in `score-out/` (gitignored)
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