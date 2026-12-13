/**
 * The single read model (architecture §The read model): one pure function over pi-longhaul's lesson
 * events. No store of its own (ADR-0001): the events are pi-longhaul's `compaction-state.lesson`
 * transcript entries and the `longhaul:lesson` bus events, and the projection is re-derived from
 * them on every session start and every event — derivation is cheap, so nothing is cached and
 * nothing drifts (MH-11).
 *
 * The projection has exactly one door (ADR-0004): the operator's rules live in the file every
 * harness reads (`AGENTS.md` by default), which `/lesson` appends to — the projection never reads
 * it, and a rule's provenance is the store's event history.
 *
 * The event shape and its one shape check live in bus.ts, next to the bus contract they answer to.
 */

import { isLessonEvent, type LessonEvent, type LessonEvidence } from "./bus.ts";

export type { LessonEvent, LessonEvidence } from "./bus.ts";

export type LessonStatus = "current" | "superseded" | "lifted";

export interface Lesson {
  id: string;
  text: string | undefined;
  quote: string | undefined;
  /** "rule" or "gotcha": pi-longhaul asks a listener for it before it retires a Lesson. */
  type: string | undefined;
  status: LessonStatus;
  /** The id that replaced this one, recorded by the supersede that names it. */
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
      // the events (F10) — the kept answer lives on pi-longhaul's query object, not here.
      status: "current",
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

  // Injection order: newest-first, ties broken by id for determinism. The renderer keeps the
  // projection's order and never re-sorts.
  const sorted = [...lessons].sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return Number(b.id.slice(1)) - Number(a.id.slice(1));
  });
  return { lessons: sorted, foreignRetirements };
}
