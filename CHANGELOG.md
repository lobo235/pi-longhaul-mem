# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
- The review pass (REVIEW.md): stable lesson ids — a lesson's timestamp, not its position; the bus
  answers pi-longhaul's lesson-text and kept queries in place; the transcript scan streams and has
  no session cap; renderer and budget fixes; `minimal` on a stable definition; the scope says
  "this directory", not "the project"; a per-folder off switch (`PI_LONGHAUL_MEM=off`,
  `offFolders`); the section renders once at load and bus events update only the tool's view, so
  the prefix cache survives the session; the tool registers only while mem keeps the cwd;
  shape checks at the bus boundary; lean surfaces — the renderer takes `Lesson`, the scan reuses
  pi's `parseSessionEntries`.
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