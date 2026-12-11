/**
 * Renders the projection into the system prompt's `## Lessons` section (architecture §Injection).
 *
 * The verbatim rule: injected text is the lesson's own words — quote included, never paraphrased.
 * A renderer that rewrites is a bug, tested for in the unit tests (the codex brief's
 * deterministic-injection verdict; pi-longhaul's state-over-summary discipline). Rendering strips
 * control and bidi characters and escapes `<`, so a cloned repository's file cannot close pi's
 * wrapper around the section (SEC-003).
 *
 * The renderer keeps the projection's order — the store's section first, the file's below it (D32)
 * — and never re-sorts: file bullets carry a sentinel date, and a re-sort by date would lift
 * repository text above the evidence-checked store lessons (F9c).
 *
 * The section is bounded two ways, both measured in the eval rather than assumed (MH-7): each
 * lesson's text is cut at perLessonChars with an ellipsis — the full text stays one tool call away —
 * and the section is cut at maxChars by moving lessons behind the `lessons` tool, newest kept, the
 * moved count stated in one line. The label, the minimal pointer and the footer are reserved before
 * the fill, so the budget is hard (F10 measured 2033 and 2071 characters of a 2000 budget when they
 * were appended after the check). The fill stops at the first lesson that does not fit, so the
 * footer's "older" count stays true. The newest lesson always survives: cut to fit, never dropped.
 *
 * `minimal` is the repository's own notes: stable (the file is text, not a runtime event) and the
 * one door whose words are the user's own (F10). File entries are labelled "Repository notes", not
 * the user's (SEC-003).
 */
import type { Lesson } from "./projection.ts";

/** A lesson with words: the eligibility filter's narrowing, so the renderer never re-checks. */
export type RenderableLesson = Lesson & { text: string };

export interface RenderConfig {
  level: "off" | "minimal" | "full";
  maxChars: number;
  perLessonChars: number;
}

const HEADER = "## Lessons";
const TOOL = "`lessons` tool";
const REPO_LABEL = "Repository notes:";

/** Control and bidi characters render as nothing but move the eye: strip them (the review's SEC-003). */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
export const visible = (text: string) => text.replace(INVISIBLE, "");
/** A literal `<` would close pi's own wrapper around the section, so it is escaped — and `&` first. */
const escaped = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

export function renderLessonsSection(lessons: readonly Lesson[], config: RenderConfig): string {
  if (config.level === "off") return "";
  // Superseded and lifted lessons never inject (MH-5); they stay in the listable set for the tool.
  const eligible = lessons.filter(
    (lesson): lesson is RenderableLesson => lesson.text !== undefined && (lesson.status === "current" || lesson.status === "handwritten"),
  );
  const shown = config.level === "minimal" ? eligible.filter((lesson) => lesson.source === "handwritten") : eligible;
  if (shown.length === 0) return ""; // nothing eligible: no bare header

  const cut = (text: string) => (text.length > config.perLessonChars ? text.slice(0, config.perLessonChars) + "…" : text);
  const render = (text: string) => escaped(cut(visible(text)));
  const linesOf = (lesson: RenderableLesson) => {
    const text = render(lesson.text);
    const lines = [`- [${lesson.id}] ${text}`];
    if (lesson.quote) {
      const quote = render(lesson.quote);
      if (quote !== text) lines.push(`  > "${quote}"`); // a quote identical to the text doubles every rule
    }
    return lines; // a lesson's lines are one unit: they are never split by the budget
  };
  const sizeOf = (lines: readonly string[]) => lines.reduce((total, line) => total + 1 + line.length, 0); // newline + line

  // The fill sequence is the projection's contract (D32): the store's section first, then the
  // repository label and the file's lessons — grouped by source, never trusting the input's order
  // to be grouped, and never re-sorted by date (F9c).
  const repo = shown.some((lesson) => lesson.source === "handwritten");
  const items: Array<{ kind: "label" } | { kind: "lesson"; lesson: RenderableLesson }> = [];
  for (const lesson of shown) if (lesson.source !== "handwritten") items.push({ kind: "lesson", lesson });
  if (repo) items.push({ kind: "label" });
  for (const lesson of shown) if (lesson.source === "handwritten") items.push({ kind: "lesson", lesson });

  // Reserve before the fill: the label, the minimal pointer, and the footer at its worst-case count
  // (every lesson but the first behind the tool — the first is cut to fit, never dropped). A single
  // lesson never moves, so it reserves no footer.
  // shortcut: a budget below the header plus a bare id overflows the footer; such a budget is not real.
  const pointer = config.level === "minimal" ? `For the rest, ask the ${TOOL}.` : "";
  const worstFooter = shown.length >= 2 ? `(${shown.length - 1} older lessons behind the ${TOOL})` : "";
  const reserve =
    (repo ? 1 + REPO_LABEL.length : 0) + (pointer ? 1 + pointer.length : 0) + (worstFooter ? 1 + worstFooter.length : 0);
  const budget = config.maxChars - reserve;

  const out: string[] = [HEADER];
  let used = HEADER.length;
  let rendered = 0;
  let first = true;
  for (const item of items) {
    if (item.kind === "label") {
      // The label fits, or the repository moves behind the tool whole: a label with no lessons under
      // it would be the bare header's mirror, and the file's lessons are all after it, so the fill
      // stops here and their count lands in the footer.
      if (used + 1 + REPO_LABEL.length > budget) break;
      out.push(REPO_LABEL);
      used += 1 + REPO_LABEL.length;
      continue;
    }
    const lesson = item.lesson;
    const lines = linesOf(lesson);
    const size = sizeOf(lines);
    if (used + size <= budget) {
      out.push(...lines);
      used += size;
      rendered += 1;
      first = false;
      continue;
    }
    if (first) {
      // Over budget on the very first lesson: cut it to fit instead of dropping it.
      const room = budget - used - 1; // the newline before the line
      const prefix = `- [${lesson.id}] `.length;
      if (room >= prefix + 1) {
        const piece = render(lesson.text).slice(0, room - prefix - 1); // the ellipsis
        out.push(`- [${lesson.id}] ${piece}…`);
        used += 1 + prefix + piece.length + 1;
      } else if (room >= prefix) {
        out.push(`- [${lesson.id}]`);
        used += 1 + prefix;
      } // else: the budget cannot hold the header plus even a bare id; the footer states the rest
      rendered += 1; // the first lesson rendered or not, it is never "behind the tool"
      first = false;
      continue;
    }
    break; // the fill stops here: fitting a smaller lesson further down would make "older" a lie
  }

  const moved = shown.length - rendered;
  if (pointer) out.push(pointer);
  if (moved > 0) out.push(`(${moved} older lesson${moved === 1 ? "" : "s"} behind the ${TOOL})`);
  return out.join("\n");
}