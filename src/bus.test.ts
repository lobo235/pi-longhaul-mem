import test from "node:test";
import assert from "node:assert/strict";

import { isLessonEvent, isLessonTextQuery, isLessonKeptQuery, LESSON_CHANNEL, LESSON_TEXT_CHANNEL, LESSON_KEPT_CHANNEL, LESSON_ENTRY_TYPE } from "./bus.ts";

const record = {
  v: 1,
  action: "record",
  type: "rule",
  evidence: [{ id: "u1", kind: "user", text: "the user's words" }],
  cwd: "/proj",
  at: "2026-12-10T10:00:00.000Z",
  transcriptId: "t1",
};

test("the channel names are pi-longhaul's own, spelled exactly", () => {
  // The contract with the producer: a typo here is a listener that never fires.
  assert.equal(LESSON_CHANNEL, "longhaul:lesson");
  assert.equal(LESSON_TEXT_CHANNEL, "longhaul:lesson-text");
  assert.equal(LESSON_KEPT_CHANNEL, "longhaul:lesson-kept");
  assert.equal(LESSON_ENTRY_TYPE, "compaction-state.lesson");
});

test("isLessonEvent accepts a v1 event with an evidence array", () => {
  assert.equal(isLessonEvent({ ...record }), true);
});

test("isLessonEvent rejects wrong v, missing action, non-array evidence, bad action", () => {
  assert.equal(isLessonEvent({ ...record, v: 2 }), false);
  assert.equal(isLessonEvent({ ...record, v: "1" }), false);
  assert.equal(isLessonEvent({ ...record, action: undefined }), false);
  assert.equal(isLessonEvent({ ...record, action: "explode" }), false);
  assert.equal(isLessonEvent({ ...record, evidence: {} }), false);
  assert.equal(isLessonEvent({ ...record, evidence: undefined }), false);
  // An evidence item must carry its own id: `[null]` is an array, and `lessons read` prints e.id.
  assert.equal(isLessonEvent({ ...record, evidence: [null] }), false);
  assert.equal(isLessonEvent({ ...record, evidence: [{ kind: "user", text: "x" }] }), false); // an idless item
  assert.equal(isLessonEvent({ ...record, evidence: [{ id: "u1", kind: "user", text: "x" }] }), true);
  assert.equal(isLessonEvent({ text: "no shape" }), false);
});

test("isLessonEvent checks each action's own shape", () => {
  assert.equal(isLessonEvent({ ...record, action: "supersede", supersedes: "L1" }), true);
  assert.equal(isLessonEvent({ ...record, action: "supersede" }), false); // no target
  assert.equal(isLessonEvent({ ...record, action: "supersede", supersedes: 7 }), false);
  assert.equal(isLessonEvent({ ...record, action: "obsolete", target: "L1" }), true);
  assert.equal(isLessonEvent({ ...record, action: "obsolete" }), false);
  assert.equal(isLessonEvent({ ...record, action: "obsolete", target: "L9" }), true); // any target
});

test("isLessonTextQuery is a v1 id query a listener can answer in place", () => {
  assert.equal(isLessonTextQuery({ v: 1, id: "L1" }), true);
  assert.equal(isLessonTextQuery({ v: 1, id: "L1", text: "x", type: "rule" }), true);
  assert.equal(isLessonTextQuery({ v: 1 }), false); // no id
  assert.equal(isLessonTextQuery({ v: 2, id: "L1" }), false); // a future version: skipped
  assert.equal(isLessonTextQuery({ id: "L1" }), false); // no v
  assert.equal(isLessonTextQuery({ v: 1, id: 1 }), false); // id not a string
  assert.equal(isLessonTextQuery(Object.freeze({ v: 1, id: "L1" })), false); // frozen: unanswerable
});

test("isLessonKeptQuery is a v1 cwd query; kept is the listener's answer, absent until then", () => {
  assert.equal(isLessonKeptQuery({ v: 1, cwd: "/proj" }), true);
  assert.equal(isLessonKeptQuery({ v: 1, cwd: "/proj", kept: true, why: "kept here" }), true);
  assert.equal(isLessonKeptQuery({ v: 1 }), false); // no cwd
  assert.equal(isLessonKeptQuery({ cwd: "/proj" }), false); // no v
  assert.equal(isLessonKeptQuery({ v: 1, cwd: 7 }), false); // cwd not a string
  assert.equal(isLessonKeptQuery(Object.freeze({ v: 1, cwd: "/proj" })), false); // frozen: unanswerable
});