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
import { writeFile } from "node:fs/promises";

import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { loadMemConfig, type LoadOptions, type MemConfig } from "./config.ts";
import { project, type Lesson, type LessonEvent } from "./projection.ts";
import { renderLessonsSection } from "./inject.ts";
import { registerLessonsTool } from "./tool.ts";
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
  /** Where /lesson writes; the real path writes LESSONS.md under cwd. */
  writeFile?: (path: string, text: string) => Promise<void>;
}

export interface MemRuntime {
  /** Load the config, scan earlier transcripts, read LESSONS.md, derive the projection. */
  load(): Promise<void>;
  /** A live `longhaul:lesson` bus event: re-derive the projection the `lessons` tool reads. */
  busEvent(event: BusLessonEvent): void;
  /** `/lesson <text>`: append the bullet to LESSONS.md and re-derive the projection. */
  addLesson(text: string): Promise<void>;
  /** Answer pi-longhaul's kept query in place when this host keeps Lessons for that cwd. */
  kept(query: LessonKeptQuery): void;
  /** Answer pi-longhaul's lesson-text query in place, for a Lesson of mem's own that is still current. */
  text(query: LessonTextQuery): void;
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
  /** The session's one render (item 13): set at load() from the scan's lessons, then frozen. */
  let rendered = "";

  function reproject(): void {
    lessons = project({ cwd, events, lessonsFile });
  }

  function render(): string {
    if (!config) return "";
    return renderLessonsSection(lessons, { level: config.level, maxChars: config.maxChars, perLessonChars: config.perLessonChars });
  }

  return {
    async load(): Promise<void> {
      const options = deps.loadConfig();
      cwd = options.cwd;
      config = loadMemConfig(options);
      // Off is cheap when idle (MH-10): no scan, no file read, nothing rendered.
      if (config.level !== "off") {
        const scan = await scanTranscripts(deps.reader ?? NOOP_READER);
        events.push(...(scan.events as readonly LessonEvent[]));
        lessonsFile = deps.lessonsText ?? (await readLessonsFile(join(cwd, config.lessonsFile), cwd));
      }
      reproject();
      rendered = render(); // the one render of the session: frozen from here on (item 13)
    },
    busEvent(event: BusLessonEvent): void {
      // shortcut: the bus carries loose JSON; project()'s validEvent is the shape check.
      events.push(event as LessonEvent);
      reproject(); // the tool's view is live; the frozen section is not re-rendered (item 13)
    },
    async addLesson(text: string): Promise<void> {
      if (!config) return;
      const path = join(cwd, config.lessonsFile);
      const base = lessonsFile ?? "";
      // The file is the user's: append one bullet, keep whatever else it holds (ADR-0002).
      const next = base.length === 0 || base.endsWith("\n") ? `${base}- ${text}\n` : `${base}\n- ${text}\n`;
      await (deps.writeFile ?? writeFile)(path, next);
      lessonsFile = next;
      reproject(); // the tool's view is live; the frozen section stays frozen (item 13)
    },
    kept(query: LessonKeptQuery): void {
      // Off answers nothing: the Lesson still goes out, but this host claims no keeper here.
      if (!config || config.level === "off") return;
      // And only for a cwd mem actually keeps: a query about another directory is not mem's to answer.
      if (query.cwd !== cwd) return;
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
      // Only a current Lesson: a superseded or lifted one is retired precisely because its words no
      // longer bind, and pi-longhaul checks the answer against what a later Lesson would carry.
      if (!lesson || lesson.status !== "current") return;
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
export function memFactory(pi: ExtensionAPI, deps: Partial<MemDeps> = {}): void {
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
      writeFile: deps.writeFile,
    });
    await runtime.load();
    const config = runtime.config();
    // The tool registers only when the level is not off: the plan's off-switch smoke counts zero
    // tool registrations, and a registered tool costs every session's prompt — its schema and
    // guideline on every request (MH-7, MH-10, review item 14).
    if (config && config.level !== "off") {
      registerLessonsTool(pi, () => ({ lessons: runtime?.lessons() ?? [], events: runtime?.events() ?? [] }));
    }
    for (const warning of config?.warnings ?? []) ctx.ui.notify(warning, "warning");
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
      const lesson = args.trim();
      if (lesson.length === 0) {
        ctx.ui.notify("usage: /lesson <the lesson, in your own words>", "warning");
        return;
      }
      await runtime.addLesson(lesson);
      ctx.ui.notify(`Added to ${runtime.config()?.lessonsFile} — later sessions will quote it`, "info");
    },
  });
}

export default function piLonghaulMemExtension(pi: ExtensionAPI): void {
  memFactory(pi);
}