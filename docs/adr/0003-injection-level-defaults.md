# Injection level defaults: full for the opted-in, off for the uninstalled

The config file `pi-longhaul-mem.json` in pi's agent dir is the switch: its **presence** opts in, and
an opted-in session injects at `full` — every current lesson, verbatim, newest-first, under the
section budget. With no user file anywhere, the level is `off`: installing the extension changes
nothing until the user opts in, and an `off` session pays nothing (no scan, no tool registration, no
startup model calls). A project-level `.pi-longhaul-mem.json` only narrows what the user file already
allows — a quieter level or a smaller budget applies, a raise is ignored with a warning.

## Considered options

- **`off` by default even when installed** (configure-or-silent). Cheaper to reason about, but it
  reproduces the exact gap the claude brief names: machinery without defaults — a memory the user must
  remember to turn on is the pi gap this extension exists to fix. Rejected.
- **`minimal` by default** (the repository's own notes only). A middle setting that answers no brief:
  too quiet to fix the defaults gap, too loud to be the off-switch. Available as a level, not the
  default. Rejected as default.

## Consequences

The opt-in is one file and the README's one paragraph; the default for anyone who writes it is the
loud, honest one — every current lesson, verbatim. `off` is a real state with a smoke test behind it:
zero injected bytes, zero tool registrations, zero model calls logged (MH-10). The budgets
(`maxChars` 2000, `perLessonChars` 400) are defaults, measured in the eval rather than assumed
(MH-7, MH-12), and the project file can tighten them per repository.