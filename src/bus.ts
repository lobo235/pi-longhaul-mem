/**
 * The bus contract with pi-longhaul, typed here so the guards never disagree with the
 * producer's (the bus carries JSON with no types, and pi-longhaul's own types live in its
 * package — a peer we cannot lean on for shape checks at runtime).
 *
 * Mirrors pi-longhaul's src/lessons.ts: the channel names, the `longhaul:lesson` event, and
 * the two queries a listener answers by mutating the object in place. The one rule the whole
 * module exists for: a malformed listener payload is skipped, never thrown — the bus is
 * fan-out, and one bad frame must not stop the others.
 */

/** The three channels pi-longhaul emits, and the transcript entry type its lessons ride on. */
export const LESSON_CHANNEL = "longhaul:lesson";
export const LESSON_TEXT_CHANNEL = "longhaul:lesson-text";
export const LESSON_KEPT_CHANNEL = "longhaul:lesson-kept";
export const LESSON_ENTRY_TYPE = "compaction-state.lesson";

/** pi-longhaul's LessonBody plus where and when: the `longhaul:lesson` event, version 1. */
export interface LessonEvent {
  v: number;
  action: "record" | "supersede" | "obsolete";
  /** "rule" | "gotcha"; absent on records carrying evidence only. */
  type?: string;
  text?: string;
  quote?: string;
  evidence: LessonEvidence[];
  fix?: { id: string; text: string };
  /** What a supersede or a retirement acts on; absent on a record. */
  target?: string;
  supersedes?: string;
  cwd: string;
  branch?: string;
  commit?: string;
  transcriptId?: string;
  at: string;
}

export interface LessonEvidence {
  id: string;
  kind: string;
  text: string;
}

const ACTIONS: readonly string[] = ["record", "supersede", "obsolete"];

/**
 * pi-longhaul asks for a Lesson's words and type before a supersede or an obsolete, and reads
 * them right after emitting: the listener answers by mutating this object in place. A frozen
 * query cannot be answered, so the guards skip it.
 */
export interface LessonTextQuery {
  v: 1;
  id: string;
  text?: string;
  type?: string;
}

/**
 * pi-longhaul asks whether anything on this host keeps Lessons here; a listener answers
 * `kept` (and optionally `why`) in place. `kept` is absent until answered.
 */
export interface LessonKeptQuery {
  v: 1;
  cwd: string;
  kept?: boolean;
  why?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The one shape check for a `longhaul:lesson` payload, at the bus boundary: a v1 event with the
 * action's own required fields, a working directory and a parseable timestamp. Everything past that
 * is optional — a record without text still becomes a lesson, its text living in its evidence — but a
 * payload that fails here is skipped, never thrown: the projection re-derives on every event, so one
 * bad frame that reached it would freeze every later re-derive.
 */
export function isLessonEvent(value: unknown): value is LessonEvent {
  if (!isRecord(value)) return false;
  if (value.v !== 1 || typeof value.action !== "string" || !ACTIONS.includes(value.action)) return false;
  if (!Array.isArray(value.evidence)) return false;
  // Every evidence item must carry the fields the tool prints; `[null]` passed the array check and
  // then threw in `lessons read`.
  if (!value.evidence.every((item: unknown) => isRecord(item) && typeof item.id === "string")) return false;
  if (typeof value.cwd !== "string" || typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at))) return false;
  if (value.text !== undefined && typeof value.text !== "string") return false;
  if (value.quote !== undefined && typeof value.quote !== "string") return false;
  if (value.action === "record") return true;
  if (value.action === "supersede") return typeof value.supersedes === "string";
  return typeof value.target === "string";
}

export function isLessonTextQuery(value: unknown): value is LessonTextQuery {
  return isRecord(value) && value.v === 1 && typeof value.id === "string" && Object.isExtensible(value);
}

export function isLessonKeptQuery(value: unknown): value is LessonKeptQuery {
  return isRecord(value) && value.v === 1 && typeof value.cwd === "string" && Object.isExtensible(value);
}