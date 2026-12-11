/**
 * The single read model (architecture §The read model): one pure function over pi-longhaul's lesson
 * events and the project's hand-written LESSONS.md. No store of its own (ADR-0001): the events are
 * pi-longhaul's `compaction-state.lesson` transcript entries and the `longhaul:lesson` bus events,
 * and the projection is re-derived from them on every session start and every event — derivation is
 * cheap, so nothing is cached and nothing drifts (MH-11).
 *
 * The event shape and its one shape check live in bus.ts, next to the bus contract they answer to.
 */

import { isLessonEvent, type LessonEvent, type LessonEvidence } from "./bus.ts";

export type { LessonEvent, LessonEvidence } from "./bus.ts";

export type LessonStatus = "current" | "handwritten" | "superseded" | "lifted";

export interface Lesson {
  id: string;
  text: string | undefined;
  quote: string | undefined;
  /** "rule" or "gotcha": pi-longhaul asks a listener for it before it retires a Lesson. */
  type: string | undefined;
  status: LessonStatus;
  source: "store" | "handwritten";
  /** The id that replaced this one, recorded by the supersede that names it (ADR-0002's trail). */
  supersededBy: string | undefined;
  evidence: LessonEvidence[] | undefined;
  fix: { id: string; text: string } | undefined;
  at: string;
  cwd: string;
}

export interface ProjectionInput {
  cwd: string;
  /** `longhaul:lesson` events: the live bus events and the transcript's `compaction-state.lesson` entries. */
  events?: readonly LessonEvent[];
  /** The project's LESSONS.md, read as text. Its absence is the default state. */
  lessonsFile?: string;
}

/**
 * A retirement naming an id mem never created: transcripts from before mem hold lessons-wiki ids
 * (L9) (review item 3). The retirement is not applied — mem cannot retire what it does not hold —
 * but it is counted and named so `lessons list` can say so instead of the rule silently coming back
 * as current. `target` is the foreign id; `action` and `at` are the retiring event's.
 */
export interface ForeignRetirement {
  target: string;
  action: string;
  at: string;
}

/** The projection: the lessons list plus the retirements it could not apply. */
export interface Projection {
  lessons: Lesson[];
  foreignRetirements: ForeignRetirement[];
}

/**
 * The file carries no timestamps, so hand-written lessons — the user's own words, always current —
 * hold the newest timestamp in the projection. D32 ranks the file below the store's section in
 * injection order, and the renderer keeps the projection's order, so the sentinel is only the
 * `at` field the tool's read line shows; it never reorders anything.
 * shortcut: a sentinel instead of a real date; upgrade if LESSONS.md ever gains dates.
 */
const HANDWRITTEN_AT = "9999-12-31T23:59:59.999Z";

/** Conflict comparison: the same words with different whitespace are the same lesson (ADR-0002). */
const words = (text: string) => text.replace(/\s+/gu, " ").trim();

/** A bullet's surrounding quotes are the file's own punctuation, not part of the Lesson's words (F9b). */
const QUOTE_PAIRS: readonly [string, string][] = [
  ["\u{201C}", "\u{201D}"],
  ["\u{2018}", "\u{2019}"],
  ['"', '"'],
  ["'", "'"],
];

function stripQuotes(text: string): string {
  for (const [open, close] of QUOTE_PAIRS) {
    if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, text.length - close.length);
      return inner.includes(open) ? text.trim() : inner.trim();
    }
  }
  return text.trim();
}

/**
 * A LESSONS.md bullet is `- text` or `* text` with whitespace after the marker, so a thematic break
 * (`---`, `***`) and a bold label (`**Note:**`) are the file's own business, not Lessons (F9b). A
 * `>` line is the quote of the bullet above it, and only of a bullet without one yet.
 *
 * A fenced code block holds the file's own examples, so its bullets are not Lessons either (item
 * 11): `* * *` and `- - -` were being read as rules whose text is a row of dashes.
 */
function parseLessonsFile(contents: string | undefined): { text: string; quote: string | undefined }[] {
  if (!contents) return [];
  const bullets: { text: string; quote: string | undefined }[] = [];
  let fenced = false;
  for (const line of contents.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue; // a thematic break: * * *, - - -, ___
    const quote = /^\s*>(.*)$/.exec(line); // no \s* after >: it overlapped the capture (CodeQL polynomial-redos); the capture is .trim()ed below
    if (quote) {
      const last = bullets.at(-1);
      if (last && last.quote === undefined && quote[1]!.trim().length > 0) last.quote = quote[1]!.trim();
      continue;
    }
    const bullet = /^[-*]\s+(\S.*)$/.exec(line);
    if (bullet) bullets.push({ text: stripQuotes(bullet[1]!), quote: undefined });
  }
  return bullets.filter((bullet) => bullet.text.length > 0);
}

export function project(input: ProjectionInput): Projection {
  // This cwd's events, well-formed, deduped: the same event arrives live on the bus and from the
  // transcript. The key is also the tie-break below, so it is computed once per event.
  const keyOf = new Map<LessonEvent, string>();
  const seen = new Set<string>();
  const events: LessonEvent[] = [];
  for (const event of input.events ?? []) {
    if (!isLessonEvent(event) || event.cwd !== input.cwd) continue;
    const key = JSON.stringify([event.action, event.type, event.text, event.quote, event.evidence, event.fix, event.target, event.supersedes, event.at, event.transcriptId]);
    if (seen.has(key)) continue;
    seen.add(key);
    keyOf.set(event, key);
    events.push(event);
  }

  // L ids come from the event's own timestamp, not its position in the scan window (D124): a session
  // that ages out of the window leaves every surviving id alone, so a stored "supersede L<n>" still
  // retires the rule it named and a lifted rule stays lifted (F6). Digits only, because pi-longhaul's
  // guard is ^L\d+$ and the model reads these ids back to us. Two events in the same millisecond get
  // a numeric suffix, ordered by their own content so the minting does not depend on arrival order.
  const writers = events
    .filter((event) => event.action === "record" || event.action === "supersede")
    .sort((a, b) => (a.at !== b.at ? (a.at < b.at ? -1 : 1) : (keyOf.get(a)! < keyOf.get(b)! ? -1 : keyOf.get(a)! > keyOf.get(b)! ? 1 : 0)));
  const lessons: Lesson[] = [];
  const byId = new Map<string, Lesson>();
  const taken = new Set<string>();
  const idOfEvent = new Map<LessonEvent, string>();
  for (const event of writers) {
    const base = `L${Date.parse(event.at)}`; // isLessonEvent guarantees a parseable timestamp
    let id = base;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}${suffix}`;
    taken.add(id);
    idOfEvent.set(event, id);
    const lesson: Lesson = {
      id,
      text: event.text,
      quote: event.quote,
      type: event.type,
      // A store lesson is current until an event retires it: the projection is a pure function of
      // the events and the file (F10) — the kept answer lives on pi-longhaul's query object, not here.
      status: "current",
      source: "store",
      supersededBy: undefined,
      evidence: event.evidence,
      fix: event.fix,
      at: event.at,
      cwd: event.cwd,
    };
    lessons.push(lesson);
    byId.set(lesson.id, lesson);
  }

  // Retirements mark their target and never create a lesson of their own. A lift and an evidence
  // retirement are both action "obsolete" (pi-longhaul's liftBody); both retire the lesson. A
  // supersede also records the id that replaced its target, so the trail is read, not matched by text.
  const foreignRetirements: ForeignRetirement[] = [];
  for (const event of events) {
    if (event.action === "supersede" && event.supersedes) {
      const target = byId.get(event.supersedes);
      if (target) {
        target.status = "superseded";
        target.supersededBy = idOfEvent.get(event);
      } else {
        foreignRetirements.push({ target: event.supersedes, action: event.action, at: event.at });
      }
    } else if (event.action === "obsolete" && event.target) {
      const target = byId.get(event.target);
      if (target) target.status = "lifted";
      else foreignRetirements.push({ target: event.target, action: event.action, at: event.at });
    }
  }

  // LESSONS.md: the user's file, the second door. A bullet whose words a store lesson already holds
  // is absorbed into it — the store lesson keeps its id and its retirement (the tool must still show
  // that happened) but takes the file's words and is marked handwritten (ADR-0002: the file wins,
  // and the projection marks the merged entry so the tool can show provenance). A bullet nothing
  // else holds becomes an H lesson of its own.
  const fileLessons: Lesson[] = [];
  for (const bullet of parseLessonsFile(input.lessonsFile)) {
    const store = lessons.find((lesson) => lesson.text !== undefined && words(lesson.text) === words(bullet.text));
    if (store) {
      store.text = bullet.text;
      store.quote = bullet.quote;
      store.source = "handwritten";
      if (store.status === "current") store.status = "handwritten";
      continue;
    }
    fileLessons.push({
      id: `H${fileLessons.length + 1}`,
      text: bullet.text,
      quote: bullet.quote,
      type: undefined,
      status: "handwritten",
      source: "handwritten",
      supersededBy: undefined,
      evidence: undefined,
      fix: undefined,
      at: HANDWRITTEN_AT,
      cwd: input.cwd,
    });
  }

  // Injection order (D32): the store's section first — newest-first, ties broken by id for
  // determinism — then the file's lessons in file order. The file wins a conflict (ADR-0002, above),
  // but repository text ranks below the evidence-checked store lessons.
  const storeSection = [...lessons].sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return Number(b.id.slice(1)) - Number(a.id.slice(1));
  });
  return { lessons: [...storeSection, ...fileLessons], foreignRetirements };
}
