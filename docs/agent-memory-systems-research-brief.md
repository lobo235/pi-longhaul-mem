# Agent memory systems — research brief (literature survey + guidance for Pi)

**Researched:** 2026-12-10 (MST), on the research machine.
**Target:** the agent-memory literature (papers + empirical write-ups), and how a harness like **Pi** (v1.9.0, with the `pi-longhaul` 1.5.1 compactor installed) should use its memory system.
**Method:** (1) web survey of ten primary sources — MemGPT, Generative Agents, MemoryBank, A-MEM, Mem0, Zep/Graphiti, LongMemEval, the LLM-agent-memory survey, Letta's agent-memory and sleep-time write-ups, Anthropic's context-engineering post; (2) Pi's own docs (`compaction.md`, `how-pi-works.md`, `configuration.md`) and the pi-longhaul README/config/evaluation docs; (3) on-disk inspection of `~/.pi/agent` (settings, `longhaul.json`). Facts are tagged **[paper]** (arXiv abstract read this session), **[write-up]**, **[pi-docs]**, **[observed]** (this machine), or **[secondary]** (well-known from the source but not re-verified in this session's fetches).
**Companions:** [`claude-memory-research-brief.md`](./claude-memory-research-brief.md) and [`codex-memory-research-brief.md`](./codex-memory-research-brief.md) cover Claude Code and Codex respectively; this brief synthesizes the wider field and points back at both.

---

## 1. Executive summary

Agent memory is, in the field's own words, **context engineering**: what an agent "remembers" is whatever is in its context window at inference time, so a memory system is a set of strategies for deciding which tokens enter that window, how they are organized, and how they are refreshed. **[write-up]** (Letta; Anthropic)

Ten sources converge on the same anatomy. An effective agent memory system has **five jobs**, and LongMemEval's benchmark turns them into measurable abilities **[paper]**:

1. **Information extraction** — pull salient facts out of raw conversation into a durable form.
2. **Multi-session reasoning** — connect facts across sessions that never share a context window.
3. **Temporal reasoning** — know *when* things happened and which version of a fact is current.
4. **Knowledge updates** — supersede stale facts without rewriting history.
5. **Abstention** — say "I don't know / that was retired" instead of hallucinating.

Commercial assistants and long-context LLMs lose **~30% accuracy** on memorized information across sustained interactions — the baseline problem every design below attacks **[paper]** (LongMemEval).

The single most useful architectural pattern across the literature: **keep the full transcript as ground truth, maintain a small bounded in-context state that is *carried forward and verified* (never re-paraphrased), retrieve everything else by reference, and consolidate during idle time rather than in the interactive loop.** That is exactly the shape Pi + pi-longhaul already implement, and section 8 maps each literature component onto Pi's surface and names the gaps.

| System | Write path | Storage | Read path | Forgetting | Signature idea |
|---|---|---|---|---|---|
| MemGPT / Letta **[paper+write-up]** | Agent tool calls + sleep-time agent | In-context blocks + recall DB + archival DB | Tools paging data in/out | Eviction (~70%) + recursive summary | OS virtual memory for the context window |
| Generative Agents **[paper]** | Automatic observation logging | Natural-language memory stream | Recency × importance × relevance **[secondary]** | None explicit | Reflection synthesizes higher-level insights |
| MemoryBank **[paper]** | Continuous updates per exchange | User portrait + event logs + QA pairs | Similarity retrieval | Ebbinghaus forgetting curve | Time-and-importance-based decay/reinforcement |
| A-MEM **[paper]** | LLM generates structured notes | Zettelkasten note network (context, keywords, tags) | Link traversal + similarity | Memory evolution (notes update each other) | Dynamic linking; new memories rewrite old ones |
| Mem0 / Mem0g **[paper]** | Two-phase extract → consolidate (ADD/UPDATE/DELETE/NOOP) **[secondary]** | Vector store (+ graph variant) | Retrieval at query time | Operation-based deletion | Production pipeline; 91% lower p95 latency vs full-context |
| Zep / Graphiti **[paper]** | Ingestion into temporal KG | Temporally-aware knowledge graph | Graph + semantic retrieval | Edge invalidation, not deletion | Every fact carries validity intervals |
| LongMemEval **[paper]** | — (benchmark) | 500 questions in scalable chat histories | index → retrieve → read framework | — | The five memory abilities; 30% drop measured |
| Anthropic context engineering **[write-up]** | Harness policy | System prompt + tools + history + JIT loads | Agentic search / lightweight identifiers | Compaction | Context rot; attention budget; smallest high-signal set |
| Claude Code **[companion brief]** | Claude via file tools + protocol | `~/.claude/projects/*/memory/` markdown | Index file read at session start | Index cap; user edits files | Plain markdown, system-prompt protocol |
| Codex **[companion brief]** | Two LLM phases (extract → consolidate) | `memories/` folder (git repo) + sqlite index | Prompt injection + 4 memory tools **[secondary]** | Gating (idle hours, max unused) | Memory as a versioned document store |

---

## 2. What "effective" means: the five memory abilities (LongMemEval)

LongMemEval is the field's reference benchmark: 500 curated questions embedded in freely scalable, timestamped user-assistant chat histories. Commercial assistants and long-context LLMs show a **30% accuracy drop** when memorized information must survive sustained interactions. Its unified framework decomposes long-term memory into three stages — **indexing, retrieval, reading** — and its experimental optimizations are directly transferable to harness design **[paper]**:

| Ability | What it demands | Harness implication |
|---|---|---|
| Information extraction | Find one fact hidden anywhere in history | Retriever must be lexical + semantic; store facts at fine granularity |
| Multi-session reasoning | Join facts from sessions that never co-occurred | Cross-session state, not per-session summaries, is the unit of memory |
| Temporal reasoning | Order events, resolve "as of when" | Timestamps on every record; time-aware query expansion |
| Knowledge updates | Use the *latest* value, know it changed | Explicit supersede/lift operations; validity over deletion |
| Abstention | Admit absence | The system must be able to say "retired / never stored" — recall tools that return "nothing found" are as important as ones that return facts |

LongMemEval's three optimizations map onto concrete mechanisms: **session decomposition** (index at message/fact granularity, not whole sessions), **fact-augmented key expansion** (index keys richer than raw text), and **time-aware query expansion** (queries rewritten with temporal anchors). Pi's `longhaul_recall` covers granularity via evidence ids (C/E/u/q numbering); the other two are the clearest retrieval-side gaps (section 7.4).

---

## 3. The components of an effective agent memory system

Synthesizing all ten sources into nine components. Each names the systems that implement it and Pi's counterpart.

### 3.1 The memory stream — transcript as ground truth
A complete, append-only natural-language record of experiences. Generative Agents' "memory stream" is the archetype **[paper]**; MemGPT's recall storage and Letta's recall memory are the same idea persisted **[write-up]**; Claude Code's session JSONL and Codex's rollout threads are harness instances **[companion briefs]**. Everything else in a memory system is an index over this stream, and **nothing should ever be destroyed** — Longhaul's formulation is the cleanest: *"Nothing lost, only retired"* **[observed]**.
**Pi:** session JSONL tree (messages, tool calls/results, compactions, branch events); original entries remain after compaction **[pi-docs]**.

### 3.2 Salience-weighted extraction and consolidation — the write pipeline
Raw observations are not memory; memory is what survives a salience filter. Generative Agents scores observations by recency, importance, and relevance before retrieval **[secondary]**. MemoryBank continuously updates a user portrait and event summaries **[paper]**. Mem0's production pipeline extracts candidate facts then applies ADD/UPDATE/DELETE/NOOP against existing memories **[secondary]**. Codex runs two LLM phases: per-rollout extraction, then a consolidation pass with INIT vs INCREMENTAL UPDATE modes **[companion brief]**. A-MEM gives each new memory a structured note (contextual description, keywords, tags) and links it into the network **[paper]**.
**Key lesson:** extraction and consolidation should be *separable* — extract eagerly and cheaply, consolidate on a schedule (see 3.5).
**Pi:** pi-longhaul splits this cleanly — **code** writes what code can see (commands + exit codes, errors, files read/modified, git branch/tree, learned values); the **model** writes only what code cannot know (rule labels, decisions and dead ends with evidence, now/next) as one verified JSON diff **[observed]**.

### 3.3 Bounded in-context state — the working set
Whatever is not in the context window does not exist for the model. MemGPT/Letta's answer is **memory blocks**: label + description + value + character limit, pinned in context, editable via tools **[write-up]**. Codex's answer is a strict `MEMORY.md` format with T-lines injected at prompt build **[companion brief]**. Claude Code's answer is a `MEMORY.md` index plus topic files read on demand **[companion brief]**. Anthropic's framing: find the *smallest possible set of high-signal tokens*; context is a finite resource with diminishing returns ("context rot", attention budget) **[write-up]**.
**Hard requirement from the literature:** the state must be **bounded** — same size at compaction 90 as at compaction 1 — or it competes with the work.
**Pi:** pi-longhaul's session state renders under fixed caps (~3.4k tokens; `hardChars: 13500` default) with per-section caps, however long the session runs **[observed]**. Pi's own compaction summary is the counter-example the extension was built against: it is rewritten as prose every time and grows with the session **[observed]**.

### 3.4 Retrieval — by score, by reference, or by agent
Three retrieval styles appear:
- **Scored retrieval**: recency (exponential decay) × importance (LLM-rated) × relevance (embedding similarity) — Generative Agents **[secondary]**; MemoryBank's forgetting-curve weighting **[paper]**.
- **Reference retrieval (just-in-time)**: keep lightweight identifiers (file paths, stored queries, links) and load data at runtime with tools; the field's convergence point for coding agents **[write-up]** (Anthropic).
- **Agentic retrieval**: the agent queries, filters, and iterates itself (Claude Code's database analysis; Zep's graph traversal) **[write-up][paper]**.
LongMemEval adds the reading-side requirements: fine-grained indexing, richer keys, time-aware query expansion **[paper]**.
**Pi:** reference retrieval is native (read/grep/`@path`, and the state's own recall hints: `longhaul_recall: span N | commands <pattern> | …`); scored retrieval is absent; there is no embedding index anywhere in the stack **[observed]**.

### 3.5 Reflection and consolidation during idle time
Generative Agents' **reflection**: when accumulated importance crosses a threshold, the agent synthesizes higher-level insights and writes them back into the stream **[paper][secondary]**. Letta's **sleep-time compute**: a second agent does memory editing asynchronously during downtime; the primary agent loses its memory-editing tools; memory becomes "learned context" instead of "raw context", a Pareto improvement in latency and quality **[write-up][paper 2504.13171]**. Codex gates its consolidation phase on idle hours and thread state **[companion brief]**.
**Lesson:** memory writes in the interactive loop cost latency and quality; move them off the critical path.
**Pi:** no native idle-time agent; the closest surfaces are `session_before_compact`/`session_before_tree` extension hooks, background tasks (`bg_run`/`bg_heartbeat`), and pi-longhaul's **Lessons** (marked at compaction time, emitted on the event bus for a later session) **[pi-docs][observed]**.

### 3.6 Forgetting, eviction, and retirement
MemGPT pages data out of the context window on pressure **[paper]**. Letta evicts ~70% of messages before summarizing, recursively **[write-up]**. MemoryBank implements the Ebbinghaus forgetting curve: strength decays with time and is reinforced on recall **[paper]**. Longhaul's variant is the most harness-friendly: **retire, never delete** — anything that no longer fits stays on the transcript and the model fetches it back with a recall tool **[observed]**.
**Lesson:** forgetting should be reversible while the transcript lives, and decay should be *reinforced by use* (recalled facts stay hot).
**Pi:** compaction is the eviction mechanism (cut at user-message boundaries, keep recent ~20k tokens); pi-longhaul's retired spans + `longhaul_recall` make eviction reversible **[pi-docs][observed]**.

### 3.7 Knowledge updates and invalidation
The hardest ability in LongMemEval. Zep's temporal KG gives every fact validity intervals and invalidates edges instead of deleting them **[paper]**. Mem0's UPDATE/DELETE operations version facts **[secondary]**. MemoryBank reinforces or weakens on each interaction **[paper]**. Pi-longhaul's primitives are the leanest version of the same idea: a correction is **lifted** (kept in the ledger with its lifting message bound to it), a dead end is recorded with its working fix, a superseded Lesson is marked obsolete — all append-only, all traceable to the message that caused them **[observed]**.
**Lesson:** "the rule changed" must be a first-class event, not a paraphrase of the rule.

### 3.8 Verification and grounding
Most systems trust the model's memory writes. The exceptions are instructive: pi-longhaul checks every diff before accepting — a correction must quote one of the user's messages (substring, ≥12 chars), every evidence id (C/E/u/q) must exist, every list is bounded; a format slip is retried once with a note **[observed]**. Codex's consolidation format enforces T-line structure and strict MEMORY.md shape **[companion brief]**. Anthropic's guidance — prompts at the *right altitude*, minimal canonical examples, tools with unambiguous contracts — is the same principle applied to instructions rather than memories **[write-up]**.
**Lesson:** unverified memory writes compound; verified ones don't.

### 3.9 Budget and determinism
Mem0's headline result is an efficiency result: 91% lower p95 latency and >90% token savings versus full-context, at higher accuracy on LOCOMO **[paper]**. Zep: up to 18.5% accuracy gain on LongMemEval with 90% latency reduction **[paper]**. Longhaul's measured comparison against Pi's own compaction (76 compactions over 6 sessions, same local 27B model): standing rules still in force **220/227 vs 187/227**; values needed again **8/9 vs 6/9**; withdrawn rules dropped **32/33 vs 31/33**; goal kept **76/76 vs 76/76**; median compaction time **10 s vs 54 s**; mean output tokens **918 vs 5,063** **[observed]** (pi-longhaul `docs/evaluation.md`).
**Lesson:** a deterministic, code-written majority with a verified model-written minority is both cheaper and more faithful than "ask the model to summarize everything".

---

## 4. System-by-system survey (condensed)

**MemGPT → Letta** (arXiv 2310.08560; letta.com blog). Virtual context management: the context window is RAM, external storage is disk, and the LLM manages its own paging via function calls. Memory tiers: **core** (in-context blocks: label/description/value/char-limit, pinned, editable), **recall** (full searchable history, auto-persisted), **archival** (explicitly stored processed knowledge in vector/graph stores). Sleep-time compute (arXiv 2504.13171) splits the agent in two: the primary agent keeps conversing without memory-editing tools; a sleep-time agent (often a *stronger* model, run at a configurable frequency) rewrites the learned context asynchronously, readable "anytime". Reported Pareto improvement on AIME/GSM.

**Generative Agents** (arXiv 2304.03442). A memory stream stores the complete record of experiences in natural language; retrieval scores observations by recency × importance × relevance **[secondary]**; **reflection** periodically synthesizes higher-level insights from accumulated memories and writes them back. Ablations show observation, planning, and reflection each contribute critically to believable behavior.

**MemoryBank** (arXiv 2305.10250). Long-term companion memory: user portrait + event log + conversation summaries, continuously updated; an Ebbinghaus-forgetting-curve mechanism decays memory strength over time and reinforces it on recall, so unused memories fade and used ones persist.

**A-MEM** (arXiv 2502.12110). Zettelkasten for agents: every memory is a note with contextual description, keywords, and tags; on insertion the system finds related historical memories and links them; **memory evolution** lets new notes trigger updates to the attributes of old ones, so the network refines itself. Outperforms SOTA baselines across six foundation models.

**Mem0 / Mem0g** (arXiv 2504.19413). Production memory layer: dynamic extraction, consolidation, and retrieval of salient facts; a graph variant captures relational structure. On LOCOMO it beats six baseline categories (incl. full-context and RAG); 26% relative improvement over OpenAI's memory on LLM-as-a-Judge; 91% lower p95 latency and >90% token cost vs full-context.

**Zep / Graphiti** (arXiv 2501.13956). A temporally-aware knowledge graph engine synthesizing conversational and business data while maintaining historical relationships; beats MemGPT on DMR (94.8% vs 93.4%) and gains up to 18.5% on LongMemEval with 90% lower latency. The temporal-validity model is the strongest answer to "knowledge updates".

**LongMemEval** (arXiv 2410.10813). The benchmark (section 2): five abilities, 500 questions, 30% accuracy drop for commercial assistants; index → retrieve → read framework; three transferable optimizations.

**Survey** (Zhang et al., arXiv 2404.13501). Systematic review of LLM-agent memory mechanisms: what memory is for, how it is designed and evaluated, and open directions. Its well-known framing — memory sources (within- vs cross-trajectory), forms (textual vs parametric), and operations (write, read, manage & forget) — matches the component list in section 3 **[secondary]**.

**Anthropic: Effective context engineering** (2025-09-29). Context rot and the attention budget: n² pairwise attention stretched thin as context grows; treat context as a finite resource; curate the smallest high-signal token set; system prompts at the right altitude; lean, unambiguous tools; **just-in-time retrieval via lightweight identifiers** instead of pre-loading; for long horizons, compaction, structured note-taking, and sub-agent architectures **[secondary for the last three]**.

**Claude Code and Codex** see the companion briefs. One line each for orientation: Claude Code keeps memory as plain markdown manipulated with ordinary file tools under a system-prompt protocol; Codex runs a two-phase LLM pipeline into a git-versioned `memories/` folder with a sqlite index. Both are *file-based semantic memory*; both leave retrieval to the model's own file tools.

---

## 5. Numbers worth remembering

| Claim | Number | Source |
|---|---|---|
| Accuracy drop of commercial assistants / long-context LLMs on sustained-interaction memory | ~30% | LongMemEval **[paper]** |
| Mem0 vs full-context: p95 latency / token cost | −91% / >−90% | Mem0 paper **[paper]** |
| Mem0 vs OpenAI memory (LOCOMO, LLM-as-judge) | +26% relative | Mem0 paper **[paper]** |
| Zep vs MemGPT (DMR) | 94.8% vs 93.4% | Zep paper **[paper]** |
| Zep on LongMemEval | up to +18.5% acc, −90% latency | Zep paper **[paper]** |
| Longhaul vs pi compaction: rules still in force (76 compactions) | 220/227 vs 187/227 | pi-longhaul evaluation **[observed]** |
| Longhaul vs pi compaction: values needed again | 8/9 vs 6/9 | pi-longhaul evaluation **[observed]** |
| Longhaul vs pi compaction: compaction time (median) | 10 s vs 54 s | pi-longhaul evaluation **[observed]** |
| Longhaul vs pi compaction: output tokens (mean) | 918 vs 5,063 | pi-longhaul evaluation **[observed]** |
| Longhaul state size cap | ~3.4k tokens rendered; `hardChars` 13,500 default | config.example.json **[observed]** |

---

## 6. Design axes where the systems disagree

| Axis | Pole A | Pole B | Who sits where |
|---|---|---|---|
| **Who writes memory** | The agent itself (MemGPT tools, Claude auto-memory) | The harness/code (Longhaul's code-written ledger, Codex's scheduled phases) | A→B as systems mature; verification follows the shift to code |
| **When memory is written** | Inline, every turn (MemGPT) | Background / idle time (sleep-time agents, Codex's idle-hour gating, Longhaul at compaction) | B wins on latency; A wins on freshness |
| **Where memory lives** | In-context blocks (MemGPT/Letta) | External store: files (Claude, Codex), vector/graph DB (Mem0, Zep) | Hybrid is standard: small in-context state + external truth |
| **Structure** | Fixed schema (T-lines, memory blocks, KG edges) | Free-form markdown (Claude topic files, A-MEM notes are semi-structured) | Schema buys verifiability; free-form buys adaptability |
| **Forgetting** | Decay curves (MemoryBank), eviction (MemGPT/Letta) | Explicit retirement with recall (Longhaul), edge invalidation (Zep) | Retire-with-recall is the safest for harnesses |
| **Verification** | Trust the model (most systems) | Check every write (Longhaul's quote/evidence validation, Codex's format) | Verification is what makes carried state trustworthy |
| **Cross-session scope** | Per-project files (Claude, Codex) | Per-project lessons/wiki (Longhaul lessons, estate wiki) | Cross-session is the current frontier; both poles are file/bus-based |

---

## 7. Pi's memory surface — inventory [observed + pi-docs]

### 7.1 Native to Pi (v1.9.0)
- **Session transcript**: JSONL tree of messages, tool calls/results, model changes, compactions, branch events. Context is reconstructed from the active branch; compaction inserts a summary entry that *replaces older messages in subsequent requests* while the original entries remain in the tree. Sessions resume by id; the working directory never changes.
- **Compaction** (`docs/compaction.md`): auto-triggers when `contextTokens > contextWindow − reserveTokens` (default reserve **16,384**; this machine overrides to **32,768**); keeps recent **20,000** tokens (`keepRecentTokens`); cuts at user-message boundaries (split-span handling exists); serialization truncates tool results to 2,000 chars and omits thinking blocks; the summary format is Goal / Constraints & Preferences / Progress / Key Decisions / Next Steps / Critical Context + read/modified file lists; repeated compactions pass the previous summary as iterative context; overflow/length recovery does one compact-and-retry. Branch summarization (`/tree`) preserves context across navigation. Hooks: `session_before_compact`, `session_compact_failed`, `session_before_tree`; extensions can substitute their own summarizer and store custom `details`.
- **Context files**: `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD` discovered from the agent dir, the working directory, and its parents; override replaces only in the same directory; loaded regardless of project trust.
- **Skills**: descriptions in context, full instructions loaded on demand (procedural memory, human-written).
- **Todo tool**, sessions/resume, extension API, MCP gateway.
- **What is *not* native**: any cross-session fact store, any retrieval index, any idle-time consolidation. Pi's own compaction summary is session-local and gets rewritten each time.

### 7.2 pi-longhaul 1.5.1 (installed here) [observed]
A compactor extension that replaces Pi's compaction with **carried state**:
- **Code-written ledger**: every command with its exit code, errors, files read/modified, five read-only git commands for branch/tree/last-test, learned values — all written by code from the transcript, no model involved.
- **Model-written diff, verified**: one JSON diff call per span for what code cannot know (rule labels, decisions/dead ends with evidence, now/next); corrections must quote the user's message, evidence ids must exist, lists are bounded; one retry on format slip; on total model failure the span still closes from the code-written parts; on any throw Longhaul steps aside and Pi's own compaction finishes the job.
- **Rendered state** (≤ ~3.4k tokens, per-section caps): Objective (Goal/Request/Done when/Done gate), Constraints & corrections (verbatim, R-ids, lifts bound to lifting messages), World (branch, tree, last test, open errors), Files, Learned values, Work log (one line per span), Decisions & dead ends (append-only, with evidence), Now/Resume with recall hints.
- **Tools**: `longhaul_remember` (kinds: correction, lift, decision, dead-end, done-when, obsolete; rejections explain why; `lesson: true` marks a Lesson, ≤5 new per session, emitted as `longhaul:lesson` on the event bus — **enabled on this machine** via `~/.pi/agent/longhaul.json`) and `longhaul_recall` (span / commands / errors / decisions / dead-ends / corrections / files / message / output; paged; 4,000-char cap).
- **Requirements**: ≥32k context window, Node ≥22.19, git ≥2.26 for the snapshot.

### 7.3 Other memory surfaces on this machine [observed]
- **Home wiki MCP server** (articles, projects, coordination, decisions) — the estate's cross-session semantic store.
- **Marshal fabric** — peer-session messaging (shared state between concurrent agents, not persistent memory per se).
- **Skills directories** (`~/.claude/skills`, `~/.pi/agent/skills`, `~/.agents/skills`) — procedural memory, human/agent-curated.
- **Background tasks** (`bg_run`/`bg_heartbeat`, `.pi/tasks`) — the idle-time compute channel.

### 7.4 Component → Pi mapping

| Literature component (sec. 3) | Pi native | pi-longhaul | Gap |
|---|---|---|---|
| Memory stream / transcript | Session JSONL tree | Folds state from it | None |
| Salient write pipeline | — (compaction summary only) | `longhaul_remember` verified diff | No automatic fact extraction beyond code-visible ledger (by design) |
| Bounded in-context state | Compaction summary (rewritten, grows) | Carried state, ~3.4k cap | None — this is Longhaul's job |
| Retrieval | read/grep/`@path` + recall hints | `longhaul_recall` | No embedding/semantic index; lexical only; no time-aware query expansion |
| Reflection / sleep-time | Extension hooks, bg tasks | Lessons at compaction time | No dedicated idle consolidation agent |
| Forgetting | Compaction eviction | Retire + recall | None |
| Knowledge updates | — | lift / obsolete / supersede | None |
| Verification | — | Quote + evidence checks | None |
| Cross-session memory | Context files, skills | Lessons (event bus) | Lesson *delivery* depends on the chosen keeper extension; no built-in per-project MEMORY.md store |
| Abstention | — | Recall returns "nothing found" | Discipline is prompt-level, not enforced |

---

## 8. How a harness like Pi should use its memory system

Guidance derived from sections 3–7, ordered by leverage. Pi + Longhaul already satisfies most of it; the list names what to protect and what to add.

1. **Treat the transcript as the recall store; compaction is eviction, not memory.** Never rewrite history; summarize forward only. Pi's tree already guarantees the original entries survive — every design choice below should keep that true.
2. **Keep the in-context state small, bounded, and carried — not rewritten.** The state at compaction 90 must be the same size as at compaction 1 (Longhaul's ~3.4k cap). A summary that is re-paraphrased every compaction loses rules, evidence, and exact values; the measured gap (220/227 vs 187/227 rules) is the cost.
3. **Write only what code cannot know, and verify it.** Commands, exit codes, files, branch/tree, and learned values belong to code. The model writes rules, decisions, dead ends, and now/next — and every quote and evidence id is checked before acceptance. Unverified memory writes compound errors; verified ones don't.
4. **Corrections live in the user's own words.** A standing rule is copied verbatim from the user's message and stays until explicitly lifted; a lift is bound to the message that caused it. Paraphrase is where rules die.
5. **Retrieval is by reference, and narrow before you widen.** Keep identifiers (evidence ids, paths, span numbers, queries) in the state; fetch with tools at need; search the smallest tree that can hold the answer. Just-in-time beats pre-loading (Anthropic), and a recall tool that honestly returns "nothing found" is the abstention mechanism LongMemEval asks for.
6. **Consolidate off the critical path.** Memory work belongs in idle time: `session_before_compact` hooks, background/heartbeat tasks, sleep-time-style secondary agents (Letta's pattern — give the consolidator a *stronger* model and let it run asynchronously). The interactive loop pays for answers, not for bookkeeping. Pi's closest native hook is `session_before_compact`; the estate wiki and bg tasks are the natural sleep-time surfaces here.
7. **Forget by retirement, with recall as rehydration.** Decay curves (MemoryBank) are elegant but harnesses do better with explicit retirement: spans close, items go cold, the transcript keeps everything, and recall brings it back. Reinforce-on-recall falls out for free — recalled ids get cited again.
8. **Updates are first-class events.** "The rule changed" is a lift; "this approach died" is a dead end with its working fix; "this Lesson no longer holds" is an obsolete marker. All append-only, all traceable. This is Pi-longhaul's answer to Zep's temporal validity, at one tenth the infrastructure.
9. **Cross-session memory needs a keeper and a format.** Lessons emitted on the event bus need an extension that stores them per project and shows them to the next session; per-project context files (`AGENTS.md`) and a git-backed memory folder (Codex's pattern) are the file-based alternatives. Whatever the keeper, the format must be **bounded, typed, and verifiable** — a lessons ledger with evidence, not prose.
10. **Evaluate on the five abilities, plus the overnight metrics.** LongMemEval's five (extraction, multi-session, temporal, updates, abstention) are the acceptance criteria for any memory change; pi-longhaul's evaluation (rules-in-force, values-again, lifts-honored, compaction time/tokens over chained compactions) is the regression harness for the compactor itself. Re-run both after any change to state shape, caps, or the diff prompt.

**What Pi should *not* copy:** the vector/graph database layer (Mem0/Zep) is the right answer for large conversational corpora, but a coding harness whose ground truth is the filesystem and transcript gets further with lexical recall + reference retrieval; the embedding index is the first upgrade only if recall queries start missing exact-string facts.

---

## 9. Open questions / not pinned down

- Generative Agents' exact scoring constants (recency decay factor 0.995, reflection trigger threshold 150) are **[secondary]** — recalled from the paper body, not re-verified in this session's fetches.
- The Anthropic post's long-horizon sections (compaction, structured note-taking, sub-agent architectures) were partially truncated on fetch; cited from training knowledge **[secondary]**.
- Mem0's internal ADD/UPDATE/DELETE/NOOP operation set is **[secondary]** (abstract confirms extract/consolidate/retrieve, not the operation names).
- Pi + Longhaul have not been run against LongMemEval itself; the 30%-drop baseline applies to chat assistants, not to this stack.
- Whether Pi's `session_before_compact` hook is the intended home for a sleep-time consolidator, or whether that belongs to a separate extension, is unsettled in the ecosystem.
- Lesson *delivery* (which extension consumes `longhaul:lesson` and how next sessions see it) is configurable here but has no canonical Pi-core answer.

---

## Sources

- MemGPT: Towards LLMs as Operating Systems — https://arxiv.org/abs/2310.08560
- Sleep-time Compute (Letta) — https://arxiv.org/abs/2504.13171 ; blog: https://www.letta.com/blog/sleep-time-compute/
- Letta: Agent Memory — https://www.letta.com/blog/agent-memory/
- Generative Agents: Interactive Simulacra of Human Behavior — https://arxiv.org/abs/2304.03442
- MemoryBank: Enhancing LLMs with Long-Term Memory — https://arxiv.org/abs/2305.10250
- A-MEM: Agentic Memory for LLM Agents — https://arxiv.org/abs/2502.12110
- Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory — https://arxiv.org/abs/2504.19413
- Zep: A Temporal Knowledge Graph Architecture for Agent Memory — https://arxiv.org/abs/2501.13956
- LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory — https://arxiv.org/abs/2410.10813 ; https://github.com/xiaowu0162/LongMemEval
- A Survey on the Memory Mechanism of LLM-based Agents — https://arxiv.org/abs/2404.13501
- Anthropic: Effective context engineering for AI agents — https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Pi compaction reference — `…/pi-coding-agent/docs/compaction.md` ; context files — `docs/configuration.md` ; how Pi works — `docs/how-pi-works.md`
- pi-longhaul — README, `config.example.json`, `docs/evaluation.md` (v1.5.1, `~/.pi/agent/npm/node_modules/pi-longhaul`)
- Companion briefs: `docs/claude-memory-research-brief.md`, `docs/codex-memory-research-brief.md`
