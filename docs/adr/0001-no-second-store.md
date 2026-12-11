# No second store: the projection is derived, never stored

pi-longhaul-mem gives a session durable cross-session memory without adding a store of its own. Every
durable fact already lives in pi-longhaul's record — `longhaul:lesson*` bus events and the
`compaction-state.lesson` transcript entries — and the user may add a hand-written `LESSONS.md`. The
extension is a **projection** over those inputs: one pure function re-derives the lesson list on every
session start and every bus event, and renders it under the budget. Nothing is cached as truth; a
derived file may exist for fast startup but is deleted and rebuilt whenever the inputs change
(MH-11: a corrupted cache is re-derivable, never authoritative).

## Considered options

- **A vector index beside the store** (semantic search over lesson text). It would outlive the
  transcript but carry its own lifecycle, privacy story and sync, and the systems brief's survey found
  exactly this cost paid — and mostly not repaid — at v1 scale. Rejected for v1; revisit when a store
  grows past what `lessons` list plus `longhaul_recall` can serve (the plan names it out of scope).
- **A SQLite or JSON side-file store.** One more write path to keep in step with pi-longhaul's ledger,
  and the codex brief's verdict is that one write path is the durable-memory edge. A side-file store is
  a second door, and the store forks.

## Consequences

The extension ships no database, no migration, and no cleanup job. Its whole surface is the event
contract with pi-longhaul (versioned: a future version's events are skipped, not fatal) plus one
optional file. The cost is search: cross-session semantic search is deliberately out of scope for v1,
so retrieval beyond injection is `lessons` list plus `longhaul_recall` (MH-8, partial).