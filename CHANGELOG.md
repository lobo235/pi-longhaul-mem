# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **The eval driver's default model is now `homelab-ai`, the operator's Pi provider role name.**
  The provider moved to role names (ADR-0040): callers name a role, never a model, and the agent
  dir's `models.json` no longer lists the old model-name alias, so `node eval/record.ts` with no
  `--model` would have failed its lookup. The two pi-compat.json entries that named the alias follow
  suit; docs/evaluation.md and CHANGELOG history keep the old name as the record of what served
  then, and the published transcripts (recorded 2026-12-11 under the old name) stay valid unchanged.

## [v0.2.4] - 2026-12-22

### Changed

- **Verified against pi 1.11.0.** The vendored `@earendil-works/pi-coding-agent` moves from 1.10.0
  to 1.11.0; the pi-longhaul peer lock stays at 1.7.8 (the `^1.7.1` range now reaches 1.7.10, but no
  peer refresh was needed). The full battery re-ran green on the pair: typecheck, 143 unit tests,
  the four smoke scenarios on the packed package with real pi 1.11.0 and a fake model, the
  six-fixture eval gate, and check-pack. 1.11.0's changes are models, UI and path handling
  (decision/image model types, Radius defaults, Unicode-space paths, codemode wording); no extension
  API this package uses moved, so no source or test change was needed. See the new pi-compat.json
  entry for what was run.

## [v0.2.3] - 2026-12-14

### Changed

- **pi-longhaul peer lock refreshed from 1.7.7 to 1.7.8.** 1.7.8 is a compat-only release (the
  pi 1.10.0 devDependency, a pi-compat entry, release metadata); the `longhaul:lesson*` bus
  contract — the three channel names, LessonEvent/LessonBody v1, and the lesson-text/lesson-kept
  query shapes — is untouched, and the shipped `^1.7.1` range already covered it. The full battery
  re-ran green on the pair: typecheck, 143 unit tests, the four smoke scenarios on the packed
  package with real pi 1.10.0 and a fake model, the six-fixture eval gate, and check-pack. See the
  amended pi-compat.json entry for what was run.

## [v0.2.2] - 2026-12-14

### Changed

- **Verified against pi 1.10.0.** The vendored `@earendil-works/pi-coding-agent` moves from 1.9.0
  to 1.10.0 and the pi-longhaul peer lock refreshes from 1.7.5 to 1.7.7. The full battery re-ran
  green on the pair: typecheck, 143 unit tests, the four smoke scenarios on the packed package
  with real pi 1.10.0 and a fake model, the six-fixture eval gate, and check-pack. 1.10.0's one
  breaking change (codemode's `reachesTools` resolving through pending namespaces; late tool
  registration wanting `pi.registerPendingNamespace()`) does not touch this extension — `lessons`
  registers through `pi.registerTool` at session start, and nothing here uses codemode.
  pi-longhaul 1.7.6/1.7.7 only tighten which Lessons the peer sends; the bus contract is
  untouched. See the new pi-compat.json entry for what was run.

## [v0.2.1] - 2026-12-14

### Added

- `pi.image` gallery preview: the manifest points the Pi package gallery at the
  infographic (`.github/assets/infographic.png`, shipped in 0.1.1) through its tag URL, so
  pi-longhaul-mem shows a gallery preview the way pi-longhaul does.

### Fixed

- The npm publish path: 0.2.0's publish had been blocked by an E404 — the trusted-publisher
  connection carried a stale `repository_id` after the repo was deleted and re-created, so
  npm's OIDC lookup failed and the registry PUT 404'd. Re-creating the connection let the
  publish land. This release also ships the `release.yml` diagnostic that prints the OIDC
  claims on the publish path, so the next trust question is a readout instead of a hunt.

## [v0.2.0] - 2026-12-13

### Changed

- **The LESSONS.md door retired (ADR-0004).** The projection's second input is gone: `project()`
  consumes pi-longhaul's lesson events and nothing else — the file parse, the absorption merge,
  the `handwritten` status and source, the `H` lessons, and the load-time "bounded read skipped
  it" warning retire with it. MH-2 (one write path) is unconditional: one door, one projection.
- `/lesson <text>` survives, redirected: it appends the bullet to the rules file — `rulesFile`,
  default `AGENTS.md`, the file every harness reads (Claude Code, Codex, pi) — keeping every guard
  (O_APPEND, the tail byte read from the same fd, the symlink and `.git/` refusals, whitespace
  collapse). It no longer re-reads or re-projects: the rule reaches later sessions through the
  harness's own context injection, and this session already has it as the command's result.
- Config: `lessonsFile` is renamed to `rulesFile` (default `AGENTS.md`). A `lessonsFile` in a
  config is ignored with a warning naming ADR-0004.
- `level: "minimal"` injects nothing — the hand-written notes it rendered retired with the door;
  the tool stays registered and answers kept queries `false` with a one-line reason. `full` and
  `off` are unchanged.
- The `lessons` tool's description and `read <id>`'s id example drop the file's words ("and this
  directory's LESSONS.md", "or H1"); the idle-cost claim is re-measured against the new definition
  (951 → 913 serialized characters, still ~900).
- This repo's own rules moved from `LESSONS.md` into `AGENTS.md`; `LESSONS.md` is deleted, and
  `AGENTS.md` becomes the layout's rules file that `/lesson` appends to.

### Added

- ADR-0004 (docs/adr/0004-retire-lessons-md-door.md); ADR-0002 is marked superseded by it.
- The `rules-file` smoke scenario replaces `handwritten-file`: `/lesson` appends to `AGENTS.md`
  and the harness's own context injection carries the bullet into the next session's prompt.

### Notes

- The published eval run (2026-12-11, model qwen4-35b-a3b-ou) predates this release and is
  replayed, not re-recorded: its fixtures never seeded a `LESSONS.md`, so every scored measure is
  unchanged by the retirement — the only mutant that touched the file (M12) is now historical.

## [v0.1.2] - 2026-12-11

### Changed

- Verified against pi-longhaul **1.7.5**; the lock pins it (the `^1.7.1` range resolves to it),
  superseding the 1.7.4 pin — 1.7.5 refuses a credential in a Lesson's own text (SEC-001) and
  changes nothing on the bus contract, which stays byte-identical across 1.7.1..1.7.5.
- Coexistence, refined: a retirement naming a lessons-wiki id mem never created is counted, warned
  about, and listed by `lessons list` instead of applied — the rule comes back. At `minimal`, and on
  a `--no-session` run, mem answers the kept query `false` with a one-line reason instead of
  claiming a keeper nothing will remember.
- The `off-switch` smoke now also proves nothing listens on the bus when off: pi-longhaul's remember
  result must carry its "no keeper" sentence.
- Doc-claim corrections from the review pass: the recording window (08:01–08:53 UTC, the published
  transcripts' own span), the cost column's "zero startup calls" wording, the MH-7 pollution number
  (496/800, matching the table), the v0.1.1 changelog's `parseSessionEntries` line (the scan never
  used it) and its untracked `REVIEW.md` reference, and the README's injection bullet (the section
  renders no evidence ids — the `lessons` tool carries those).
- `release.yml`: `fetch-depth: 0` plus a `git merge-base --is-ancestor` check against
  `refs/remotes/origin/main` — the full ref, so a tag literally named `origin/main` no longer
  resolves ahead of the remote-tracking branch and lets an off-main commit publish.

### Fixed

- `/lesson` follows the reader's rules: a symlinked final component and an
  over-cap file are refused with a reason, the tail byte is read from the same fd the bullet is
  appended on, and whitespace in the argument is collapsed so one call is one bullet.
- The startup scan no longer hangs or goes quadratic: a fifo or directory named `*.jsonl` is skipped,
  and an unterminated line is kept as a chunk list joined once — one 300 MB line measured 17.6 s
  before, 0.23 s after.
- The absorbed-rule guard: a LESSONS.md rule pi-longhaul already holds is absorbed into the store
  lesson (whitespace-normalised) and keeps pi-longhaul's guard, so neither the rule nor its text
  reaches a prompt twice.
- The LESSONS.md parser: a fenced code block's bullets and `- - -` / `* * *` thematic breaks are not
  lessons.
- Evidence-checked retirements: an `obsolete` or `lift` carrying evidence retires its target, and a
  bus record's `evidence` must be an array.
- Escaped warnings: control and bidi characters (ESC, C1, U+202E) are stripped from every notify, so
  a cwd or `lessonsFile` carrying them no longer reaches the terminal raw.
- A `minimal` or `--no-session` answer no longer overwrites an earlier keeper's `kept: true`, so a
  lesson another store already keeps is not dropped.
- The foreign-retirement warning stays silent when mem is off (`offFolders`, `PI_LONGHAUL_MEM=off`),
  and a LESSONS.md the bounded read skips whole is warned about at load instead of silently.
- A project config aiming `lessonsFile` into `.git/` falls back to LESSONS.md with a warning.
- The eval is reproducible from a clone: `score-out/` is committed and `eval/record.ts` bakes a
  deterministic `/tmp` cwd, so `npm run eval:score` replays the published transcripts and the gate
  passes without re-recording.

### Security

- `/lesson` no longer rewrites LESSONS.md from a load-time copy: 0.1.1 appended with
  `writeFile(path, base + bullet)`, so when the load-time read had refused the file — a symlinked
  final component, or one over the 64 KiB cap — the file, or the symlink's target, was replaced by
  the single new bullet, and any edit made after session start was lost. 0.1.1 users should check
  their LESSONS.md. 0.1.2 opens once with `O_APPEND`, reads the tail byte from the same fd, and
  refuses a symlink or an over-cap file with a reason, so concurrent edits survive and the bullet
  lands where every session reads it back.

## [v0.1.1] - 2026-12-11

### Added

- `/lesson <text>`: the user's door into the store without hand-editing — appends the lesson as a
  bullet to this directory's LESSONS.md (the handwritten file the projection already reads,
  ADR-0002) and re-derives the projection, so the `lessons` tool shows it at once. Off records
  nothing; empty args report the usage.
- The infographic: `.github/assets/infographic.png` with its HTML source — the measured comparison,
  the classroom-blackboard hand-off band, and the three steps, in pi-longhaul's visual language.
- Agent-assisted setup: `docs/setup-with-an-agent.md`, plus the README hero image and install path.

### Changed

- Verified against pi-longhaul 1.7.1 and 1.7.4. The lock pins **1.7.4** — the version a fresh
  `npm install` resolves from the `^1.7.1` devDependency range — so CI tests what an install gets;
  the peer range stays `*`. The bus contract is byte-identical across 1.7.1..1.7.4 (the three
  `longhaul:lesson*` channels, `LessonEvent`/`LessonBody` v1, the text/kept query shapes); 1.7.2-1.7.4
  only hardened pi-longhaul's internal validation.
- The mutation battery is **five** mutants plus the unmutated `M0` control, not six — the labels skip
  `M4`, and counting the table's rows is what made README and docs/evaluation.md read as six.
- The review pass: stable lesson ids — a lesson's timestamp, not its position; the bus
  answers pi-longhaul's lesson-text and kept queries in place; the transcript scan streams and has
  no session cap; renderer and budget fixes; `minimal` on a stable definition; the scope says
  "this directory", not "the project"; a per-folder off switch (`PI_LONGHAUL_MEM=off`,
  `offFolders`); the section renders once at load and bus events update only the tool's view, so
  the prefix cache survives the session; the tool registers only while mem keeps the cwd;
  shape checks at the bus boundary; lean surfaces — the renderer takes `Lesson`.
- Coexistence replaces the one-keeper-per-cwd stand-down: mem never stands down — a lessons-wiki
  brief no longer silences it — and lessons-wiki yields instead, standing down for the session
  when mem answers `lesson-kept` with `true`. The bus answers above cover lesson-text and kept.

## [v0.1.0] - 2026-12-10

### Added

- Repository scaffold: package manifest, TypeScript config, MIT license, CI (typecheck + unit tests).
- The pure core (build step 1): `config.ts` (per-field precedence, degrade-don't-block), `projection.ts`
  (one pure `project()` over pi-longhaul lesson events and LESSONS.md — dedupe, L/H ids, retirements,
  file-wins merge, injection order), `inject.ts` (verbatim `## Lessons` rendering under per-lesson and
  section budgets; off/minimal/full levels).
- Injection wiring and the `lessons` tool (build step 2): `before_agent_start` renders the section;
  the model-callable `lessons` tool (mode `list` / `read <id>`) answers over the projection and
  the store — read-only, never fails a turn, unknown ids answered with the nearest ones.
- Handoff (build step 3): `longhaul:lesson-kept` consumption with OR semantics (mem answers only with
  `true`, so load order cannot lose); one-keeper-per-cwd stand-down when lessons-wiki briefed the cwd
  (brief found on the live branch or in an earlier transcript); takeover behaviour documented in
  README and the architecture article.
- Eval harness (build step 4): six synthetic fixtures in `eval/scenarios/`, a recording driver
  (`eval/record.ts` — session A with both extensions, session B per arm), a transcript-reading scorer
  (`eval/score.ts` — fidelity, retrieval, staleness, pollution + drift, cost; no model as judge), a
  gated runner (`eval/run.ts` — mem ≥ pi-default everywhere, fidelity 100%, zero budget overruns),
  and `docs/evaluation.md` from the scored run.
- README opt-in paragraph, and the three ADRs committed to the repo (`docs/adr/`) and the wiki:
  ADR-0001 no second store, ADR-0002 LESSONS.md merge semantics, ADR-0003 injection level defaults.
- The done-gate smoke grew into the plan's four smoke scenarios (`npm run smoke`, real pi, fake
  model, no network): lesson-to-prompt (a lesson recorded in a session is carried verbatim into a
  second session's prompt), handwritten-file (LESSONS.md alone renders), off-switch (level off:
  zero injected bytes, zero tool registrations), kept-event (the kept query marks a lesson kept and
  the `lessons` tool shows it).
- Release path mirroring pi-longhaul's: `.github/workflows/release.yml` (tag push → verify → npm
  trusted publishing → GitHub Release) and `scripts/check-pack.ts` / `npm run check-pack` (what npm
  would publish: nothing test-only, nothing missing).