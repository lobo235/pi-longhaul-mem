/**
 * The `lessons` tool (architecture §The `lessons` tool): the model's use path beyond the injected
 * section (MH-4). Read-only — it writes nothing, ever — and it never fails a turn: unknown id,
 * empty store, missing operand all answer with one bounded line instead of an error page.
 *
 * The projection it reads is the same one the injection renders, so the tool shows exactly what
 * the session was given: superseded and lifted lessons listed, not hidden (MH-5); every version of
 * a lesson with its evidence, so a contradiction is visible rather than resolved (MH-6, MH-9).
 * `longhaul_recall` stays the per-lesson history door (MH-8): this tool is the directory view.
 */
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { ForeignRetirement, Lesson, LessonEvent } from "./projection.ts";

/** "N retirement(s) name(s) Lessons from another keeper; not applied" — the one sentence, both doors (item 15). */
export function foreignRetirementSentence(retirements: readonly ForeignRetirement[]): string {
  const n = retirements.length;
  return `${n} retirement${n === 1 ? "" : "s"} name${n === 1 ? "s" : ""} Lessons from another keeper; not applied`;
}

const PARAMETERS = Type.Object({
  mode: Type.Union([Type.Literal("list"), Type.Literal("read")], {
    description: "list: every lesson with id and status. read: one lesson's full text, quote and evidence (needs `id`).",
  }),
  id: Type.Optional(Type.String({ description: "read only: the lesson id, such as L3 or H1." })),
});

/**
 * Pure: the text the tool answers with. The projection's order (store newest-first, then the file)
 * is the listing order — what the model saw first, it finds first. `events` carries the raw lesson
 * events so read can show a lesson's history (MH-6); list does not need them.
 */
export function formatLessons(
  lessons: readonly Lesson[],
  mode: "list" | "read",
  id?: string,
  events: readonly LessonEvent[] = [],
  foreignRetirements: readonly ForeignRetirement[] = [],
): string {
  // Review item 3: a retirement naming another keeper's id is not applied — say so, once, under the
  // listing, so the model (and the person reading it) knows those rules came back, not that mem hid them.
  const foreignNote =
    foreignRetirements.length > 0
      ? `\nNote: ${foreignRetirementSentence(foreignRetirements)} (${[...new Set(foreignRetirements.map((r) => r.target))].sort().join(", ")}).`
      : "";
  if (lessons.length === 0) return `No lessons yet for this directory.${foreignNote}`;
  if (mode === "read" && id) {
    const lesson = lessons.find((l) => l.id === id);
    if (lesson) return readOne(lesson, id, events, lessons);
    // Unknown id: name it and the nearest ids — the failure posture, not an error page.
    const nearest = lessons.map((l) => l.id).slice(0, 5).join(", ");
    return `No lesson ${id}. Nearest: ${nearest}.${foreignNote}`;
  }
  return lessons.map((lesson) => `- [${lesson.id}] (${lesson.status}) ${lesson.text ?? "(evidence only)"}`).join("\n") + foreignNote;
}

/** One lesson in full: its words, its quote, its evidence, and its history — every version naming it. */
function readOne(lesson: Lesson, id: string, events: readonly LessonEvent[], lessons: readonly Lesson[]): string {
  const lines: string[] = [`[${lesson.id}] (${lesson.status}${lesson.source === "handwritten" ? ", handwritten" : ""})`, `Text: ${lesson.text ?? "(evidence only)"}`];
  if (lesson.quote) lines.push(`Quote: ${lesson.quote}`);
  if (lesson.evidence?.length) lines.push(`Evidence: ${lesson.evidence.map((e) => `${e.id} (${e.kind}): ${e.text}`).join("; ")}`);
  if (lesson.fix) lines.push(`Fix: ${lesson.fix.id}: ${lesson.fix.text}`);
  // History: every event that names this lesson, oldest first — the versions of it are visible,
  // never silently resolved (MH-6). A supersede event carries the id it replaced (event.supersedes)
  // and the words that replaced it; the id that did the replacing is resolved through those words,
  // so the model sees "L1 was superseded by L2", not a bare field echo.
  const history = events
    .filter((event) => event.supersedes === id || event.target === id)
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const event of history) {
    if (event.action === "supersede" && event.text) {
      const by = lessons.find((l) => l.id !== id && l.text === event.text)?.id;
      lines.push(`History: superseded by ${by ?? "an unnamed lesson"}: ${event.text}`);
    } else {
      lines.push(`History: retired: ${event.text ?? "no words of its own"}`);
    }
  }
  lines.push(`Recorded ${lesson.at} in ${lesson.cwd}.`);
  return lines.join("\n");
}

/**
 * The tool definition `pi.registerTool` takes. A factory so the runtime wiring (index.ts) passes
 * the session's current projection, and the unit tests pass a fixture one.
 */
export function lessonsToolDefinition(provide: () => { lessons: readonly Lesson[]; events: readonly LessonEvent[]; foreignRetirements?: readonly ForeignRetirement[] }): {
  name: string;
  label: string;
  description: string;
  promptGuidelines?: string[];
  parameters: typeof PARAMETERS;
  executionMode: "parallel";
  execute: (toolCallId: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: ExtensionContext) => Promise<{ content: { type: "text"; text: string }[]; details: { total: number } }>;
} {
  return {
    name: "lessons",
    label: "Lessons",
    description:
      "The durable lessons of this directory (from pi-longhaul's lesson events and this directory's LESSONS.md), injected into the prompt under a budget. list: every lesson with id and status — superseded and lifted included. read: one lesson's full text, the user quote and its evidence, with its history so a contradiction is visible. Read-only; writes nothing.",
    promptGuidelines: [
      "When the Lessons section is not enough, call `lessons` (mode=list, then mode=read with an id) for a lesson's full text, quote and evidence.",
    ],
    parameters: PARAMETERS,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const { mode, id } = params as { mode?: "list" | "read"; id?: string };
      const { lessons, events, foreignRetirements } = provide();
      const text = formatLessons(lessons, mode === "read" ? "read" : "list", id, events, foreignRetirements ?? []);
      return { content: [{ type: "text", text }], details: { total: lessons.length } };
    },
  };
}

export function registerLessonsTool(pi: ExtensionAPI, provide: () => { lessons: readonly Lesson[]; events: readonly LessonEvent[]; foreignRetirements?: readonly ForeignRetirement[] }): void {
  pi.registerTool(lessonsToolDefinition(provide));
}