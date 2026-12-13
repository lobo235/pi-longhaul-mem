import test from "node:test";
import assert from "node:assert/strict";

import { project, type LessonEvent } from "./projection.ts";

const CWD = "/proj";

function record(over: Partial<LessonEvent> & { text?: string }): LessonEvent {
  return {
    v: 1,
    action: "record",
    type: "rule",
    evidence: [{ id: "u1", kind: "user", text: "the user's words" }],
    cwd: CWD,
    at: "2026-12-10T10:00:00.000Z",
    transcriptId: "t1",
    ...over,
  };
}

/** The id contract: `L` plus the event's own timestamp in epoch ms — stable, digits only (F6). */
const idOf = (event: LessonEvent) => `L${Date.parse(event.at)}`;

/** The legacy surface: `project(...).lessons` — the projection's list, without the foreign count. */
function lessonsOf(input: Parameters<typeof project>[0]): ReturnType<typeof project>["lessons"] {
  return project(input).lessons;
}

test("an empty projection is empty", () => {
  assert.deepEqual(lessonsOf({ cwd: CWD }), []);
});

test("a record event becomes a lesson with a stable digits-only L id and its provenance", () => {
  const event = record({ text: "never use mocks in these tests", quote: "never use mocks", at: "2026-12-10T10:00:00.000Z" });
  const lessons = lessonsOf({ cwd: CWD, events: [event] });
  assert.equal(lessons.length, 1);
  assert.match(lessons[0]!.id, /^L\d+$/); // pi-longhaul's guard accepts it
  assert.equal(lessons[0]!.id, idOf(event));
  assert.equal(lessons[0]!.text, "never use mocks in these tests");
  assert.equal(lessons[0]!.quote, "never use mocks");
  assert.equal(lessons[0]!.type, "rule"); // carried for the lesson-text answer
  assert.equal(lessons[0]!.status, "current");
  assert.deepEqual(lessons[0]!.evidence, [{ id: "u1", kind: "user", text: "the user's words" }]);
});

test("ids survive the scan window: an event's id comes from the event, not its position (F6)", () => {
  // The oldest session ages out of the scan window. Whatever remains keeps its ids, and a stored
  // supersede still retires the rule it named — not whichever lesson slid into its old position.
  const s1 = record({ text: "use pnpm", at: "2026-08-01T00:00:00.000Z" });
  const s2a = record({ text: "never commit build/", at: "2026-11-01T00:00:00.000Z", transcriptId: "t2" });
  const s2b = record({ text: "indent with tabs", at: "2026-11-01T00:00:01.000Z", transcriptId: "t2" });
  const full = lessonsOf({ cwd: CWD, events: [s1, s2a, s2b] });
  const aged = lessonsOf({ cwd: CWD, events: [s2a, s2b] });
  assert.equal(aged.find((l) => l.text === "never commit build/")!.id, full.find((l) => l.text === "never commit build/")!.id);
  assert.equal(aged.find((l) => l.text === "indent with tabs")!.id, full.find((l) => l.text === "indent with tabs")!.id);
  const superseded = lessonsOf({
    cwd: CWD,
    events: [s2a, s2b, record({ action: "supersede", supersedes: idOf(s2b), text: "indent with 2 spaces", at: "2026-12-01T00:00:00.000Z" })],
  });
  assert.equal(superseded.find((l) => l.text === "indent with tabs")!.status, "superseded"); // the right rule
  assert.equal(superseded.find((l) => l.text === "never commit build/")!.status, "current"); // the survivor stays current
});

test("two sessions in one repo mint distinct ids (F7)", () => {
  const a = record({ text: "session A's rule", at: "2026-12-10T10:00:00.000Z", transcriptId: "t1" });
  const b = record({ text: "session B's rule", at: "2026-12-10T10:00:00.000Z", transcriptId: "t2" }); // same millisecond
  const lessons = lessonsOf({ cwd: CWD, events: [a, b] });
  assert.equal(lessons.length, 2);
  assert.notEqual(lessons.find((l) => l.text === "session A's rule")!.id, lessons.find((l) => l.text === "session B's rule")!.id);
  for (const lesson of lessons) assert.match(lesson.id, /^L\d+$/);
});

test("the same event seen live and on the transcript is one lesson", () => {
  const event = record({ text: "one write path" });
  const lessons = lessonsOf({ cwd: CWD, events: [event, { ...event }] });
  assert.equal(lessons.length, 1);
});

test("a supersede creates the new lesson and marks the target superseded, naming the successor", () => {
  const old = record({ text: "old rule", at: "2026-12-10T10:00:00.000Z" });
  const lessons = lessonsOf({
    cwd: CWD,
    events: [
      old,
      record({ action: "supersede", supersedes: idOf(old), text: "new rule", quote: "new words", at: "2026-12-10T11:00:00.000Z" }),
    ],
  });
  const byText = new Map(lessons.map((l) => [l.text, l]));
  assert.equal(byText.get("old rule")!.status, "superseded");
  assert.equal(byText.get("new rule")!.text, "new rule");
  assert.notEqual(byText.get("new rule")!.status, "superseded");
  assert.equal(byText.get("old rule")!.supersededBy, byText.get("new rule")!.id); // the projection records it, not a text match
});

test("obsolete retires the target — a lift and an evidence retirement alike", () => {
  // pi-longhaul's liftBody and obsoleteBody both emit action "obsolete": a lift carries the user's
  // withdrawing quote, an evidence retirement carries the command or error that shows it no longer holds.
  const retirements: Partial<LessonEvent>[] = [
    { quote: "forget that rule", evidence: [{ id: "u2", kind: "user", text: "forget that rule" }] },
    { evidence: [{ id: "C9", kind: "command", text: "the command that shows it no longer holds" }] },
  ];
  for (const retirement of retirements) {
    const event = record({ text: "a rule", at: "2026-12-10T10:00:00.000Z" });
    const lessons = lessonsOf({
      cwd: CWD,
      events: [event, record({ action: "obsolete", target: idOf(event), text: undefined, at: "2026-12-10T11:00:00.000Z", ...retirement })],
    });
    assert.equal(lessons[0]!.id, idOf(event));
    assert.equal(lessons[0]!.status, "lifted");
    assert.equal(lessons.length, 1); // a retire creates no lesson of its own
  }
});

test("a supersede or a retirement naming an unknown id still behaves, unmarked", () => {
  const superseded = lessonsOf({
    cwd: CWD,
    events: [record({ action: "supersede", supersedes: "L9", text: "orphan change", at: "2026-12-10T10:00:00.000Z" })],
  });
  assert.equal(superseded.length, 1);
  assert.equal(superseded[0]!.text, "orphan change");
  assert.notEqual(superseded[0]!.status, "superseded");
  const retired = lessonsOf({
    cwd: CWD,
    events: [record({ action: "obsolete", target: "L9", text: undefined, at: "2026-12-10T10:00:00.000Z" })],
  });
  assert.deepEqual(retired, []); // a retirement with nothing to retire creates nothing
});

test("events for another cwd are ignored", () => {
  const lessons = lessonsOf({ cwd: CWD, events: [record({ text: "elsewhere", cwd: "/other" })] });
  assert.deepEqual(lessons, []);
});

test("the projection is a pure function of events: store lessons are current (F10)", () => {
  // The kept answer lives on pi-longhaul's query object, not in the projection: a session that
  // answers kept today must not render differently than tomorrow's fresh one. And with the LESSONS.md
  // door retired (ADR-0004), events are the projection's only input — there is no file to merge.
  const lessons = lessonsOf({
    cwd: CWD,
    events: [record({ text: "a store rule" })],
  });
  assert.deepEqual(lessons.map((l) => [l.text, l.status]), [["a store rule", "current"]]);
});

test("injection order: newest-first, ties broken by id for determinism", () => {
  const lessons = lessonsOf({
    cwd: CWD,
    events: [
      record({ text: "older store", at: "2026-12-10T09:00:00.000Z" }),
      record({ text: "newest store", at: "2026-12-10T12:00:00.000Z" }),
      record({ text: "mid store", at: "2026-12-10T10:00:00.000Z" }),
    ],
  });
  assert.deepEqual(lessons.map((l) => l.text), ["newest store", "mid store", "older store"]);
});

test("malformed events are skipped, including a non-string text that would otherwise freeze every re-derive", () => {
  const lessons = lessonsOf({
    cwd: CWD,
    events: [
      { v: 2, action: "record", text: "future version", cwd: CWD, at: "2026-12-10T10:00:00.000Z" } as unknown as LessonEvent,
      { v: 1, action: "explode", text: "unknown action", cwd: CWD, at: "2026-12-10T10:00:00.000Z" } as unknown as LessonEvent,
      { ...record({ text: "a number" }), text: 42 } as unknown as LessonEvent,
      { ...record({ text: "a missing timestamp" }), at: "not a date" } as unknown as LessonEvent,
      record({ text: "good" }),
    ],
  });
  assert.deepEqual(lessons.map((l) => l.text), ["good"]);
});

test("a record without text still becomes a lesson (evidence-only gotchas carry their text in evidence)", () => {
  const lessons = lessonsOf({ cwd: CWD, events: [record({ text: undefined, type: "gotcha" })] });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0]!.id, idOf(record({})));
});

test("a foreign retirement is counted, not dropped silently (review item 3)", () => {
  // A transcript from before mem holds lessons-wiki ids (L9) mem never created: the supersede and
  // the lift name ids the projection cannot resolve, so the retirements are not applied — but they
  // are counted and named, so `lessons list` can say so instead of the rules silently coming back.
  const projection = project({
    cwd: CWD,
    events: [
      record({ action: "supersede", supersedes: "L9", text: "orphan change", at: "2026-12-10T10:00:00.000Z" }),
      record({ action: "obsolete", target: "L7", at: "2026-12-10T10:30:00.000Z" }),
      record({ action: "supersede", supersedes: "L9", text: "another orphan", at: "2026-12-10T11:00:00.000Z" }),
    ],
  });
  assert.equal(projection.foreignRetirements.length, 3); // every unresolved retirement, even the repeat
  assert.deepEqual(projection.foreignRetirements.map((r) => r.target).sort(), ["L7", "L9", "L9"]);
  assert.deepEqual(projection.foreignRetirements.map((r) => r.at).sort(), ["2026-12-10T10:00:00.000Z", "2026-12-10T10:30:00.000Z", "2026-12-10T11:00:00.000Z"]);
});

test("a resolved retirement and a foreign one are counted separately", () => {
  const mine = record({ text: "my rule", at: "2026-12-10T10:00:00.000Z" });
  const projection = project({
    cwd: CWD,
    events: [
      mine,
      record({ action: "obsolete", target: idOf(mine), at: "2026-12-10T11:00:00.000Z" }),
      record({ action: "obsolete", target: "L9", at: "2026-12-10T12:00:00.000Z" }),
    ],
  });
  assert.equal(projection.foreignRetirements.length, 1); // the resolved one is not foreign
  assert.equal(projection.foreignRetirements[0]!.target, "L9");
  assert.equal(projection.lessons[0]!.status, "lifted"); // the resolved one still applies
});
