# pi-longhaul-mem

Durable cross-session memory extension for pi: a projection over pi-longhaul's `longhaul:lesson*`
events, rendered into the system prompt, with a read-only `lessons` tool. Operator rules live in
`AGENTS.md` (ADR-0004 retired the separate `LESSONS.md` door); `/lesson` appends there. The plan and
architecture live in this repo. pi-longhaul is the peer dependency. Commands and
layout: `AGENTS.md`.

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
- `pi-compat.json` — pi versions verified against; add an entry per verification, with what was run.