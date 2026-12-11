/**
 * pi-longhaul-mem: the durable-memory policy layer over pi-longhaul.
 *
 * Source of truth: docs/plan.md and docs/architecture.md. This is the wiring: it subscribes
 * pi-longhaul's three lesson channels at factory time (the lessons-wiki pattern, D54), builds the
 * projection at session_start from the live session's branch plus the transcript scan
 * (cross-session.ts), registers the `lessons` tool once the config is known (the plan's
 * off-switch smoke: off means zero tool registrations), and injects the rendered section — the
 * session's one render, frozen at load (item 13) — through `before_agent_start` by mutating
 * `systemPromptOptions.sections` in place (D55). A live bus event updates the tool's projection,
 * never the frozen section: the new lesson is already in the conversation as the tool's result.
 *
 * The extension records nothing: every durable fact arrives through pi-longhaul's writer, and
 * LESSONS.md is the user's own second door (ADR-0001/0002).
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { loadMemConfig, type LoadOptions, type MemConfig } from "./config.ts";
import { project, type ForeignRetirement, type Lesson, type LessonEvent } from "./projection.ts";
import { renderLessonsSection, visible } from "./inject.ts";
import { foreignRetirementSentence, registerLessonsTool } from "./tool.ts";
import {
  isLessonEvent,
  isLessonKeptQuery,
  isLessonTextQuery,
  LESSON_CHANNEL,
  LESSON_ENTRY_TYPE,
  LESSON_KEPT_CHANNEL,
  LESSON_TEXT_CHANNEL,
  type LessonEvent as BusLessonEvent,
  type LessonKeptQuery,
  type LessonTextQuery,
} from "./bus.ts";
import { createTranscriptReader, readLessonsFile, scanTranscripts, type Entry, type TranscriptReader } from "./cross-session.ts";
import { appendLessonBullet, READ_CAP } from "./bounded-read.ts";
import { lstat } from "node:fs/promises";

/** The system-prompt section name (pi's section names are `[a-z][a-z0-9_-]*`; wrapped as <lessons>). */
export const LESSONS_SECTION = "lessons";

// The scan is unbounded (F6b): every session of this cwd, any age — a lesson never expires. The
// reader streams and parses only marker lines, and the per-file extraction cache keeps warm
// starts cheap (P1-5/P1-6).

const NOOP_READER: TranscriptReader = {
  list: async () => [],
  open: async () => ({ getBranch: () => [] }),
};

/**
 * The wiring's injectable surface. Tests pass fakes; the real factory closes over the session's
 * ctx (cwd for the config, the session manager for the transcript reader) and reads LESSONS.md
 * from disk. `seedEvents` carries the live session's own branch lessons: a resumed session's past
 * lessons are in its branch, and the scan covers the same file, so the projection's content
 * dedupe is the guard — nothing is excluded, nothing is double-counted.
 */
export interface MemDeps {
  /** Resolved at load(): the config envelope for this session (cwd + home + file reads). */
  loadConfig: () => LoadOptions;
  reader?: TranscriptReader;
  /** LESSONS.md text override; the real path reads config.lessonsFile under cwd. */
  lessonsText?: string;
  seedEvents?: readonly BusLessonEvent[];
  /**
   * Whether this session's transcript is on disk (item 8). `--no-session` pi runs keep none, so a
   * recorded rule would last only for the session; the kept answer says so. Defaults to true: the
   * real wiring passes `ctx.sessionManager.getSessionFile() !== undefined`.
   */
  sessionFileExists?: boolean;
}

export interface MemRuntime {
  /** Load the config, scan earlier transcripts, read LESSONS.md, derive the projection. */
  load(ctx?: { ui: { notify(text: string, level?: "error" | "info" | "warning"): void } }): Promise<void>;
  /** A live `longhaul:lesson` bus event: re-derive the projection the `lessons` tool reads. */
  busEvent(event: BusLessonEvent): void;
  /** `/lesson <text>`: append the bullet to LESSONS.md and re-derive the projection. A non-empty
   *  return is the reason nothing was written; empty means the bullet landed. */
  addLesson(text: string): Promise<string>;
  /** Answer pi-longhaul's kept query in place when this host keeps Lessons for that cwd. */
  kept(query: LessonKeptQuery): void;
  /** Answer pi-longhaul's lesson-text query in place, for a Lesson of mem's own that is still current. */
  text(query: LessonTextQuery): void;
  /** The retirements naming Lessons from another keeper (review item 3): counted, not applied. */
  foreignRetirements(): readonly ForeignRetirement[];
  /**
   * The rendered section, frozen at load() — the session's one render (item 13). Bus events update
   * the tool's projection, never this string: re-rendering mid-session would invalidate the
   * provider's prefix cache, and a new lesson already reaches the conversation as the tool's own
   * result. "" when off or nothing was eligible.
   */
  section(): string;
  lessons(): readonly Lesson[];
  events(): readonly LessonEvent[];
  config(): MemConfig | undefined;
}

export function createMemRuntime(deps: MemDeps): MemRuntime {
  let config: MemConfig | undefined;
  let cwd = "";
  const events: LessonEvent[] = [...((deps.seedEvents ?? []) as readonly LessonEvent[])];
  let lessonsFile: string | undefined;
  let lessons: readonly Lesson[] = [];
  let foreignRetirements: readonly ForeignRetirement[] = [];
  /** The session's one render (item 13): set at load() from the scan's lessons, then frozen. */
  let rendered = "";

  function reproject(): void {
    const projection = project({ cwd, events, lessonsFile });
    lessons = projection.lessons;
    foreignRetirements = projection.foreignRetirements;
  }

  function render(): string {
    if (!config) return "";
    return renderLessonsSection(lessons, { level: config.level, maxChars: config.maxChars, perLessonChars: config.perLessonChars });
  }

  return {
    async load(ctx?: { ui: { notify(text: string, level?: "error" | "info" | "warning"): void } }): Promise<void> {
      const options = deps.loadConfig();
      cwd = options.cwd;
      config = loadMemConfig(options);
      // Off is cheap when idle (MH-10): no scan, no file read, nothing rendered.
      if (config.level !== "off") {
        const scan = await scanTranscripts(deps.reader ?? NOOP_READER);
        events.push(...(scan.events as readonly LessonEvent[]));
        lessonsFile = deps.lessonsText ?? (await readLessonsFile(join(cwd, config.lessonsFile), cwd));
        // Item 17: the file is there but the bounded read skipped it whole (over cap, a symlink, a
        // non-regular file) — its bullets reach no prompt and /lesson refuses too. Say so at load,
        // instead of the silence that made the user believe the file was being read.
        if (deps.lessonsText === undefined && lessonsFile === undefined) {
          try {
            // lstat, not stat: a dangling symlink exists as a link the bounded read refuses, and
            // stat() follows it to an ENOENT — the user would get no warning at all (re-review).
            await lstat(join(cwd, config.lessonsFile));
            ctx?.ui.notify(
              visible(`${config.lessonsFile} exists but the bounded read skipped it (over the ${READ_CAP / 1024} KiB cap, a symlink, or not a regular file); none of its bullets reach a prompt`),
              "warning",
            );
          } catch {
            /* absent: the normal first-run case, nothing to warn about */
          }
        }
      }
      reproject();
      rendered = render(); // the one render of the session: frozen from here on (item 13)
      // Review item 3: a retirement naming another keeper's id is not applied, but the user is told.
      // Off claims no keeper at all, so there is nothing to announce (re-review 10).
      if (config.level !== "off" && foreignRetirements.length > 0 && ctx) {
        ctx.ui.notify(foreignRetirementSentence(foreignRetirements), "warning");
      }
    },
    busEvent(event: BusLessonEvent): void {
      // shortcut: the bus carries loose JSON; project()'s validEvent is the shape check.
      events.push(event as LessonEvent);
      reproject(); // the tool's view is live; the frozen section is not re-rendered (item 13)
    },
    async addLesson(text: string): Promise<string> {
      if (!config) return "";
      const path = join(cwd, config.lessonsFile);
      // The file is the user's: APPEND one bullet and keep whatever else it holds (ADR-0002). The old
      // path rewrote `base + bullet` from the copy read at load(), so a file the bounded read
      // refused (a symlink out, an over-cap file, a non-regular file) became one line, and an edit
      // made after session start was lost. Appending makes every one of those cases keep its bytes.
      const notice = await appendLessonBullet(path, cwd, `- ${text}\n`);
      // Re-read rather than keep the string we wrote: the file on disk is the truth, and another
      // session may have written to it since load().
      lessonsFile = deps.lessonsText ?? (await readLessonsFile(path, cwd));
      reproject(); // the tool's view is live; the frozen section stays frozen (item 13)
      return notice;
    },
    kept(query: LessonKeptQuery): void {
      // Off answers nothing: the Lesson still goes out, but this host claims no keeper here.
      if (!config || config.level === "off") return;
      // And only for a cwd mem actually keeps: a query about another directory is not mem's to answer.
      if (query.cwd !== cwd) return;
      // At minimal mem injects no recorded rule, so a true answer would leave the rule reaching no
      // prompt (item 7). A false answer with a reason is the rule's other door: pi-longhaul shows
      // "not sent as a Lesson", and the rule is still kept for the session. An earlier listener's
      // true stands: flipping it would drop the Lesson (re-review 8).
      if (config.level === "minimal") {
        if (query.kept === undefined) {
          Object.assign(query, { kept: false, why: "minimal injects only this directory's own LESSONS.md notes; the rule reaches no prompt here" });
        }
        return;
      }
      // Item 8: --no-session pi runs keep no transcript, so a recorded rule lasts only for this
      // session. Say so, rather than claiming a keeper nothing will remember.
      if (deps.sessionFileExists === false) {
        if (query.kept === undefined) {
          Object.assign(query, { kept: false, why: "this session is not saved (--no-session); the rule lasts only for this session" });
        }
        return;
      }
      // OR semantics (the seam verdict): kept=true wins, so mem writes true and never a false; a
      // prior false is overwritten, a prior true is left as it is. Load order is an accident.
      // The answer lives on pi-longhaul's query object alone: the projection is a pure function of
      // the events and the file (F10), so a kept answer never re-renders anything.
      query.kept = true;
    },
    text(query: LessonTextQuery): void {
      // pi-longhaul reads the answer off this object right after emitting: a rule it cannot name is a
      // rule it cannot protect, so "obsolete a rule" goes through unchallenged (F5b).
      if (query.text !== undefined) return; // another listener already answered, and the first answer stands
      if (!config || config.level === "off") return;
      const lesson = lessons.find((candidate) => candidate.id === query.id);
      // A Lesson pi-longhaul can still retire: current, or handwritten because LESSONS.md holds the
      // same words (ADR-0002's absorption). Superseded and lifted are retired precisely because
      // their words no longer bind, and pi-longhaul checks the answer against what a later Lesson
      // would carry. Leaving an absorbed rule unanswered let an `obsolete` through unchecked and the
      // rule vanished from every prompt (item 2).
      if (!lesson || (lesson.status !== "current" && lesson.status !== "handwritten")) return;
      try {
        Object.assign(query, { text: lesson.text, type: lesson.type });
      } catch {
        /* a read-only field: the question stays unanswered */
      }
    },
    section(): string {
      return rendered;
    },
    lessons: () => lessons,
    events: () => events,
    foreignRetirements: () => foreignRetirements,
    config: () => config,
  };
}

/** The live session's own branch lessons: `compaction-state.lesson` custom entries. */
function branchLessons(sessionManager: { getBranch(): Entry[] }): BusLessonEvent[] {
  const out: BusLessonEvent[] = [];
  for (const entry of sessionManager.getBranch()) {
    if (entry.type !== "custom" || entry.customType !== LESSON_ENTRY_TYPE) continue;
    if (isLessonEvent(entry.data)) out.push(entry.data);
  }
  return out;
}

/**
 * The extension factory. `deps` is the test seam; the default export calls it bare and the real
 * wiring closes over ctx at session_start.
 */
export function memFactory(pi: ExtensionAPI, deps: Omit<Partial<MemDeps>, "seedEvents"> = {}): void {
  let runtime: MemRuntime | undefined;

  // Factory-time bus subscriptions (the lessons-wiki pattern): pi-longhaul emits, we answer.
  pi.events.on(LESSON_CHANNEL, (data) => {
    if (isLessonEvent(data)) runtime?.busEvent(data);
  });
  pi.events.on(LESSON_KEPT_CHANNEL, (data) => {
    if (isLessonKeptQuery(data)) runtime?.kept(data);
  });
  pi.events.on(LESSON_TEXT_CHANNEL, (data) => {
    if (isLessonTextQuery(data)) runtime?.text(data);
  });

  pi.on("session_start", async (_event, ctx) => {
    const cwd = ctx.cwd;
    runtime = createMemRuntime({
      loadConfig: deps.loadConfig ?? (() => ({ cwd, homeDir: homedir(), agentDir: getAgentDir() })),
      reader: deps.reader ?? createTranscriptReader(ctx.sessionManager),
      lessonsText: deps.lessonsText,
      seedEvents: branchLessons(ctx.sessionManager),
      sessionFileExists: ctx.sessionManager.getSessionFile() !== undefined,
    });
    await runtime.load(ctx);
    const config = runtime.config();
    // The tool registers only when the level is not off: the plan's off-switch smoke counts zero
    // tool registrations, and a registered tool costs every session's prompt — its schema and
    // guideline on every request (MH-7, MH-10, review item 14).
    if (config && config.level !== "off") {
      registerLessonsTool(pi, () => ({ lessons: runtime?.lessons() ?? [], events: runtime?.events() ?? [], foreignRetirements: runtime?.foreignRetirements() ?? [] }));
    }
    for (const warning of config?.warnings ?? []) ctx.ui.notify(visible(warning), "warning");
  });

  pi.on("before_agent_start", async (event) => {
    // The section is frozen at load (item 13): bus events do not move it; this only injects it.
    const section = runtime?.section() ?? "";
    if (section) event.systemPromptOptions.sections[LESSONS_SECTION] = section;
  });

  // The user's own door into the store: `/lesson <text>` appends a bullet to LESSONS.md, in the
  // user's own words — the second door ADR-0002 already honours, now without hand-editing.
  pi.registerCommand("lesson", {
    description: "Add a lesson to this project's LESSONS.md, in your own words",
    handler: async (args, ctx) => {
      const level = runtime?.config()?.level;
      if (!runtime || level === undefined || level === "off") {
        ctx.ui.notify("pi-longhaul-mem is off for this project — /lesson records nothing", "warning");
        return;
      }
      // One call, one bullet: a newline inside the argument would split the bullet across lines —
      // and a stray fence in it would hide every later bullet (re-review 18). Collapse whitespace.
      const lesson = args.replace(/\s+/gu, " ").trim();
      if (lesson.length === 0) {
        ctx.ui.notify("usage: /lesson <the lesson, in your own words>", "warning");
        return;
      }
      const refusal = await runtime.addLesson(lesson);
      ctx.ui.notify(
        visible(refusal || `Added to ${runtime.config()?.lessonsFile ?? ""} — later sessions will quote it`),
        refusal ? "warning" : "info",
      );
    },
  });
}

export default function piLonghaulMemExtension(pi: ExtensionAPI): void {
  memFactory(pi);
}