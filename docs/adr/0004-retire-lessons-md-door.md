# Retire the LESSONS.md door: operator rules live in AGENTS.md, read by every harness

`LESSONS.md` was the projection's second door (ADR-0002): the user's hand, absorbed into store
lessons, marked `handwritten`, fed by `/lesson`. The operator's finding (2026-12-13): only
pi-longhaul-mem reads that file — a Claude Code or Codex session in the same folder never sees
those rules, because the door is pi-exclusive. The rules belong where every harness reads:
`AGENTS.md` (and `CLAUDE.md`, which can import it). So the door retires and mem projects from one
source only: pi-longhaul's lesson events.

## The decision

1. **The projection loses its second input.** `project()` consumes lesson events and nothing else:
   the file parse, the absorption merge, the `handwritten` status and source, the `H` lessons, the
   load-time "bounded read skipped it" warning, and `readLessonsFile` all retire. A lesson's
   provenance is the store's event history — there is no second hand to mark.
2. **`/lesson` survives, redirected.** It appends the operator's bullet to the rules file — the
   file every harness reads — keeping the append's guards (O_APPEND, the tail read, the symlink and
   `.git/` refusals, whitespace collapse: one call, one bullet). The command no longer re-reads or
   re-projects: the rule reaches later sessions through the harness's native injection, and the
   running session already has it as the command's result. The config key follows the semantics:
   `rulesFile` (default `AGENTS.md`); a `lessonsFile` in a config warns once that it is ignored and
   names this ADR. The `.git/` and inside-repo guards stay — the append target is still repository
   text.
3. **The operator's own rules move.** This repo's `LESSONS.md` bullets move verbatim into
   `AGENTS.md`, and `LESSONS.md` is deleted; `/lesson`'s target line in `AGENTS.md`'s layout
   description follows the new key.
4. **`minimal` keeps its meaning, with a new reason sentence.** It injected only this directory's
   handwritten notes; with the door gone it injects nothing while the tool stays registered and
   answers kept queries `false` — "minimal injects no recorded Lessons; the rule reaches no prompt
   here". Off is unchanged: off means off (no tool, no scan, no render, and `/lesson` records
   nothing).
5. **MH-2's exception retires.** "One write path" named the handwritten file as its second
   exception; the projection now has exactly one door. The rules file is a harness surface, not a
   projection input — MH-2 becomes unconditional for mem, and the evaluation scorecard row, the
   `M12-ignore-lessons-md` mutant's meaning, and the tool's description (one of the two sources it
   names) all follow.

## Considered options

- **Keep the door and mirror the rules into AGENTS.md too.** Two copies drift the moment either is
  edited, and the drift is exactly the complaint — a rule the other harnesses never see. Rejected.
- **Retire `/lesson` as well.** The operator can hand-edit `AGENTS.md`; but the command's guards
  (one bullet, collapsed whitespace, an explicit refusal notice, the off-switch) are worth keeping,
  and they already exist. Rejected — keep the command, redirect the write.
- **Store-only: `/lesson` records into pi-longhaul's store instead of a file.** Then the rule's
  lifecycle gains evidence and retirement — but Claude Code and Codex see no store, so the original
  complaint returns in a new shape. Rejected.
- **Target `CLAUDE.md` by default.** Codex reads `AGENTS.md`, not `CLAUDE.md`; `AGENTS.md` is the
  file every harness reads (Claude Code reads both, and `CLAUDE.md` can import it). Rejected as the
  default; `rulesFile` lets a user point elsewhere and accept the older visibility trade-off.

## Consequences

Every harness sees the operator's rules — the decision's whole point — and mem's projection becomes
a pure function of the events alone (F10's "events and the file" loses the file). The trade,
recorded honestly: rules in the file lose the store lifecycle — no supersede, no retirement through
mem, the operator edits the file. ADR-0002 is superseded (absorption, file-wins-on-conflict, and
the `handwritten` mark retire with it); ADR-0001 is strengthened, not touched — the second door was
the only second write path, and it is gone. This is a MINOR release (0.2.0): the config key renames,
`minimal`'s reason sentence changes, the tool's description and the smoke's second scenario change,
and the ~900-char idle-cost claim is re-measured against the new description.
