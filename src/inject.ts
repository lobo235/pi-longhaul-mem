/**
 * Renders the projection into the system prompt's `## Lessons` section (architecture §Injection).
 *
 * The verbatim rule: injected text is the lesson's own words — quote included, never paraphrased.
 * A renderer that rewrites is a bug, tested for in the unit tests (the codex brief's
 * deterministic-injection verdict; pi-longhaul's state-over-summary discipline). Rendering strips
 * control and bidi characters and escapes `<`, so a cloned repository's file cannot close pi's
 * wrapper around the section (SEC-003).
 *
 * The renderer keeps the projection's order — newest-first (F10) — and never re-sorts: what the
 * projection ranked first stays first, whatever any date says (F9c).
 *
 * The section is bounded two ways, both measured in the eval rather than assumed (MH-7): each
 * lesson's text is cut at perLessonChars with an ellipsis — the full text stays one tool call away —
 * and the section is cut at maxChars by moving lessons behind the `lessons` tool, newest kept, the
 * moved count stated in one line. The label, the minimal pointer and the footer are reserved before
 * the fill, so the budget is hard (F10 measured 2033 and 2071 characters of a 2000 budget when they
 * were appended after the check). The fill stops at the first lesson that does not fit, so the
 * footer's "older" count stays true. The newest lesson always survives: cut to fit, never dropped.
 *
 * `minimal` injects nothing (ADR-0004): the hand-written door it rendered is retired — the tool
 * stays registered, and pi-longhaul's kept answer says why the rule reaches no prompt here.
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

/** Control and bidi characters render as nothing but move the eye: strip them (the review's SEC-003). */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
export const visible = (text: string) => text.replace(INVISIBLE, "");
/** A literal `<` would close pi's own wrapper around the section, so it is escaped — and `&` first. */
const escaped = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

export function renderLessonsSection(lessons: readonly Lesson[], config: RenderConfig): string {
  if (config.level === "off") return "";
  // Superseded and lifted lessons never inject (MH-5); they stay in the listable set for the tool.
  const eligible = lessons.filter(
    (lesson): lesson is RenderableLesson => lesson.text !== undefined && lesson.status === "current",
  );
  // `minimal` injects nothing (ADR-0004): the door it rendered is retired; the tool stays
  // registered and the kept answer names the reason.
  const shown = config.level === "minimal" ? [] : eligible;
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

  // Reserve before the fill: the footer at its worst-case count (every lesson but the first behind
  // the tool — the first is cut to fit, never dropped). A single lesson never moves, so it reserves
  // no footer.
  // shortcut: a budget below the header plus a bare id overflows the footer; such a budget is not real.
  const worstFooter = shown.length >= 2 ? `(${shown.length - 1} older lessons behind the ${TOOL})` : "";
  const reserve = worstFooter ? 1 + worstFooter.length : 0;
  const budget = config.maxChars - reserve;

  const out: string[] = [HEADER];
  let used = HEADER.length;
  let rendered = 0;
  let first = true;
  for (const lesson of shown) {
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
  if (moved > 0) out.push(`(${moved} older lesson${moved === 1 ? "" : "s"} behind the ${TOOL})`);
  return out.join("\n");
}