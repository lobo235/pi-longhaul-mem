# pi-longhaul-mem

Durable cross-session memory extension for pi: a projection over pi-longhaul's `longhaul:lesson*`
events, rendered into the system prompt, with a read-only `lessons` tool. Operator rules live in
`AGENTS.md` (ADR-0004 retired the separate `LESSONS.md` door); `/lesson` appends there. The plan and
architecture live in this repo. pi-longhaul is the peer dependency. Commands and
layout: `AGENTS.md`.

## Source of truth

- `docs/plan.md` — the plan: scope, the must-have checklist (MH-1..MH-12), the testing framework.
- `docs/architecture.md` — module shapes, data model, event contracts, failure matrix.
- `docs/adr/` — the build-time ADRs: 0001 no second store, 0002 LESSONS.md merge semantics
  (superseded by 0004), 0003 injection level defaults, 0004 retire the LESSONS.md door.
- `pi-compat.json` — pi versions verified against; add an entry per verification, with what was run.