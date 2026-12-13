# LESSONS.md merge semantics: the user's file wins, and is marked

> **Superseded by [ADR-0004](0004-retire-lessons-md-door.md)** (0.2.0): the file door itself
> retired. Absorption, file-wins-on-conflict, and the `handwritten` mark are all gone with it;
> operator rules live in `AGENTS.md`. Kept as the record of the decision it replaced.

`LESSONS.md` is the second door into the projection — the claude brief's finding is that users expect a
readable, editable file, and the codex brief's one-write-path verdict still holds because the file is
the *user's* hand, not a second model writer. Merge rule: a file bullet whose words a store lesson
already holds (whitespace-normalised) is absorbed into it — the store lesson keeps its id and its
retirement, takes the file's words, and is marked `handwritten` so the tool can show provenance. A
bullet nothing else holds becomes an `H` lesson of its own. In injection order the store's section
ranks first (evidence-checked), then the file's lessons; on conflict the file's words win.

## Considered options

- **Store-wins.** Defensible — the store carries evidence ids and verification — but it makes the
  user's own file lose to a machine record, and the file is the one the user can actually read and
  fix. Rejected.
- **Two-way merge with conflict resolution.** A diff-and-choose layer over the two doors. Rejected for
  v1: no conflict resolution worth its code — the realistic case is the same lesson written two ways,
  and absorption handles it with one comparison.

## Consequences

The file is parsed as text (bullets and `>` quotes, nothing else), so it stays hand-editable with no
schema. A broken or missing file is the default state, never an error. The `handwritten` mark is the
provenance trail: `lessons read <id>` shows whether the words came from the evidence-checked store or
the user's hand. The projection's merge table is unit-tested (ADR in the plan's build step 1).