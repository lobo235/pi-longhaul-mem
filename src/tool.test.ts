import test from "node:test";
import assert from "node:assert/strict";

import { formatLessons, lessonsToolDefinition } from "./tool.ts";
import { project, type LessonEvent } from "./projection.ts";

const CWD = "/proj";

/** The projection's id for an event: its own timestamp, not its position (D124). */
const idAt = (at: string) => `L${Date.parse(at)}`;

/** The legacy surface: the projection's list, without the foreign count. */
function lessonsOf(input: Parameters<typeof project>[0]): ReturnType<typeof project>["lessons"] {
  return project(input).lessons;
}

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

const lessons = project({
  cwd: CWD,
  events: [
    record({ text: "first rule", quote: "first words", at: "2026-12-10T10:00:00.000Z" }),
    record({ text: "second rule", quote: "second words", at: "2026-12-10T11:00:00.000Z" }),
    record({ action: "obsolete", target: idAt("2026-12-10T10:00:00.000Z"), at: "2026-12-10T12:00:00.000Z" }),
  ],
}).lessons;

test("the tool is registered as `lessons`, read-only, with list/read modes", () => {
  const tool = lessonsToolDefinition(() => ({ lessons, events: [] }));
  assert.equal(tool.name, "lessons");
  assert.equal(tool.executionMode, "parallel"); // reads never contend
  assert.ok(tool.description.includes("list"));
  assert.ok(tool.description.includes("read"));
  // The scope is the exact cwd, not "the project": a subdirectory or worktree gets its own door (F8b).
  assert.ok(tool.description.includes("this directory"));
  assert.ok(!/\bproject\b/.test(tool.description));
});

test("formatLessons lists every lesson with id and status — superseded and lifted included (MH-5)", () => {
  const text = formatLessons(lessons, "list");
  assert.match(text, /L\d+/);
  assert.ok(text.includes(idAt("2026-12-10T11:00:00.000Z")));
  assert.match(text, /lifted/); // the retired lesson is listed, not hidden
  assert.match(text, /second rule/);
});

test("formatLessons reads one lesson: full text, quote, evidence ids (MH-9)", () => {
  const text = formatLessons(lessons, "read", idAt("2026-12-10T11:00:00.000Z"));
  assert.match(text, /second rule/);
  assert.match(text, /second words/);
  assert.match(text, /u1/);
});

test("formatLessons shows history for a superseded lesson: both versions, visible not resolved (MH-6)", () => {
  // History is per lesson, over the raw events: the supersede names the old rule's id, and read of
  // that id shows the old words beside the new lesson's id. The read path must stay one lesson call,
  // not a re-projection.
  const old = "2026-12-10T10:00:00.000Z";
  const fresh = "2026-12-10T11:00:00.000Z";
  const events: LessonEvent[] = [
    record({ text: "old rule", at: old }),
    record({ action: "supersede", supersedes: idAt(old), text: "new rule", at: fresh }),
  ];
  const text = formatLessons(lessonsOf({ cwd: CWD, events }), "read", idAt(old), events);
  assert.match(text, /old rule/);
  assert.ok(text.includes(idAt(fresh))); // the new version is named
  assert.match(text, /new rule/);
});

test("an unknown id says so and names the nearest ids, not an error page", () => {
  const text = formatLessons(lessons, "read", "L9");
  assert.match(text, /L9/);
  assert.ok(text.includes(idAt("2026-12-10T10:00:00.000Z"))); // the nearest ids are named
  assert.ok(text.length < 300); // one bounded answer, not a page
});

test("an empty store is one line saying so", () => {
  const text = formatLessons([], "list");
  assert.match(text, /no lessons/i);
  assert.match(text, /this directory/); // the scope is the exact cwd (F8b)
});

test("read without an id lists instead — a missing operand never fails a turn", () => {
  const text = formatLessons(lessons, "read");
  assert.match(text, /L1/);
});

test("an empty store reads as one line saying so, with history or without", () => {
  assert.match(formatLessons([], "read", "L1"), /no lessons/i);
});
test("list names the foreign retirements a keeper's ids leave behind (review item 3)", () => {
  const text = formatLessons(lessons, "list", undefined, [], [
    { target: "L9", action: "supersede", at: "2026-12-10T10:00:00.000Z" },
    { target: "L7", action: "obsolete", at: "2026-12-10T12:00:00.000Z" },
  ]);
  assert.match(text, /another keeper/); // the review's wording: not applied, and not silently
  assert.match(text, /L7/);
  assert.match(text, /L9/);
  assert.match(text, /2 retirements/); // the count is the review's "N retirements name Lessons..."
});
