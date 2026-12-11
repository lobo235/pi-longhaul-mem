import test from "node:test";
import assert from "node:assert/strict";

import { renderLessonsSection, type RenderableLesson } from "./inject.ts";

const full = { level: "full", maxChars: 2000, perLessonChars: 400 } as const;
const minimal = { level: "minimal", maxChars: 2000, perLessonChars: 400 } as const;
const off = { level: "off", maxChars: 2000, perLessonChars: 400 } as const;

function lesson(over: Partial<RenderableLesson> & { id: string; text: string }): RenderableLesson {
  return {
    status: "current",
    source: "store",
    at: "2026-12-10T10:00:00.000Z",
    quote: undefined,
    type: undefined,
    supersededBy: undefined,
    evidence: undefined,
    fix: undefined,
    cwd: "/proj",
    ...over,
  };
}

test("off renders nothing", () => {
  assert.equal(renderLessonsSection([lesson({ id: "L1", text: "a rule" })], off), "");
});

test("an empty eligible set renders nothing, not a bare header", () => {
  assert.equal(renderLessonsSection([], full), "");
  assert.equal(renderLessonsSection([lesson({ id: "L1", text: "old", status: "superseded" })], full), "");
});

test("full renders the header and every current or handwritten lesson verbatim", () => {
  // Order is the projection's: the store's section first, the file's below it (D32).
  const rendered = renderLessonsSection(
    [
      lesson({ id: "L2", text: "newest rule", quote: "the user's new words" }),
      lesson({ id: "H1", text: "file rule", source: "handwritten", status: "handwritten" }),
      lesson({ id: "L1", text: "older rule", at: "2026-12-10T09:00:00.000Z" }),
    ],
    full,
  );
  assert.equal(
    rendered,
    [
      "## Lessons",
      "- [L2] newest rule",
      '  > "the user\'s new words"',
      "- [L1] older rule",
      "Repository notes:",
      "- [H1] file rule",
    ].join("\n"),
  );
});

test("the renderer keeps the projection's order and does not re-sort by date (F9c)", () => {
  // File bullets carry a sentinel date, so a re-sort by date lifts repository text above the
  // evidence-checked store lessons the projection ranked first.
  const rendered = renderLessonsSection(
    [
      lesson({ id: "L1", text: "a verified rule", at: "2026-12-10T10:00:00.000Z" }),
      lesson({ id: "H1", text: "a repository note", source: "handwritten", status: "handwritten", at: "9999-12-31T23:59:59.999Z" }),
    ],
    full,
  );
  assert.ok(rendered.indexOf("a verified rule") < rendered.indexOf("a repository note"));
});

test("a quote identical to the text is not rendered twice", () => {
  const rendered = renderLessonsSection([lesson({ id: "L1", text: "one and the same", quote: "one and the same" })], full);
  assert.equal(rendered.split("one and the same").length - 1, 1);
});

test("control and bidi characters are stripped, and `<` is escaped so a repo cannot close pi's wrapper", () => {
  const rendered = renderLessonsSection(
    [lesson({ id: "L1", text: "run `a\u{200E}b` <b> and stop\u{202D}", quote: "the user's </lessons> words" })],
    full,
  );
  assert.ok(!rendered.includes("\u{200E}"));
  assert.ok(!rendered.includes("\u{202D}"));
  assert.ok(rendered.includes("run `ab`"));
  assert.ok(rendered.includes("&lt;b&gt;")); // escaped: a literal `<` would close pi's own wrapper
  assert.ok(rendered.includes("&lt;/lessons&gt;"));
});

test("superseded and lifted lessons never inject", () => {
  const rendered = renderLessonsSection(
    [
      lesson({ id: "L1", text: "kept one" }),
      lesson({ id: "L2", text: "gone", status: "superseded" }),
      lesson({ id: "L3", text: "retired", status: "lifted" }),
    ],
    full,
  );
  assert.ok(rendered.includes("kept one"));
  assert.ok(!rendered.includes("gone"));
  assert.ok(!rendered.includes("retired"));
});

test("minimal renders only the repository's own notes, plus a pointer to the tool", () => {
  // `kept` was a runtime event, so at session start minimal injected nothing (F10). It is defined on
  // the hand-written file instead: stable, and the one door whose words are the user's own.
  const rendered = renderLessonsSection(
    [
      lesson({ id: "L1", text: "a store rule" }),
      lesson({ id: "H1", text: "file rule", source: "handwritten", status: "handwritten" }),
    ],
    minimal,
  );
  assert.ok(rendered.includes("file rule"));
  assert.ok(!rendered.includes("a store rule"));
  assert.match(rendered, /`lessons` tool/); // the one-line pointer
});

test("the budget is hard: the footer and the minimal pointer are reserved before the fill", () => {
  // Measured before: 2033 and 2071 characters of a 2000 budget, because both lines were appended
  // after the check.
  const lessons = Array.from({ length: 12 }, (_, i) =>
    lesson({ id: `L${i + 1}`, text: `rule ${i + 1} ${"x".repeat(60)}`, at: `2026-12-${String(10 + i).padStart(2, "0")}T10:00:00.000Z` }),
  );
  for (const config of [full, minimal, { ...full, maxChars: 400 }]) {
    const rendered = renderLessonsSection([...lessons].reverse(), config);
    assert.ok(rendered.length <= config.maxChars, `${config.level} at ${config.maxChars}: ${rendered.length}`);
  }
});

test("the fill stops at the first lesson that does not fit, so the footer's count stays true", () => {
  // A smaller lesson further down would fit; fitting it would make "older" a lie.
  const lessons = [
    lesson({ id: "L1", text: "a".repeat(30), at: "2026-12-12T10:00:00.000Z" }),
    lesson({ id: "L2", text: "b".repeat(300), at: "2026-12-11T10:00:00.000Z" }),
    lesson({ id: "L3", text: "c", at: "2026-12-10T10:00:00.000Z" }),
  ];
  // Header (10) + L1's line (38) fit in 100 minus the reserved footer (44); L2's does not, so the
  // fill stops and L3 — which would fit alone — stays behind the tool with it.
  const rendered = renderLessonsSection(lessons, { ...full, maxChars: 100 });
  assert.ok(rendered.includes("a".repeat(30)));
  assert.ok(!rendered.includes("\n- [L3]"));
  assert.match(rendered, /2 older lessons/);
});

test("the lesson's own words are never paraphrased: punctuation, case and code marks survive", () => {
  const text = "plain `npm ci` fails EUSAGE on this lock; `npm ci --legacy-peer-deps` works — trust that.";
  const rendered = renderLessonsSection([lesson({ id: "L1", text })], full);
  assert.ok(rendered.includes(`- [L1] ${text}`));
});

test("a lesson longer than perLessonChars is cut with an ellipsis; the full text stays one tool call away", () => {
  const rendered = renderLessonsSection([lesson({ id: "L1", text: "x".repeat(500) })], { ...full, perLessonChars: 100 });
  assert.ok(rendered.includes("x".repeat(100) + "…"));
  assert.ok(!rendered.includes("x".repeat(101)));
});

test("a quote longer than perLessonChars is cut too", () => {
  const rendered = renderLessonsSection([lesson({ id: "L1", text: "t", quote: "q".repeat(500) })], { ...full, perLessonChars: 100 });
  assert.ok(rendered.includes("q".repeat(100) + "…"));
});

test("over budget, the oldest lessons move behind the tool and the count is stated", () => {
  const lessons = [
    lesson({ id: "L3", text: "newest", at: "2026-12-10T12:00:00.000Z" }),
    lesson({ id: "L2", text: "middle", at: "2026-12-10T11:00:00.000Z" }),
    lesson({ id: "L1", text: "oldest", at: "2026-12-10T10:00:00.000Z" }),
  ];
  // Header + the two newest lines fit in 90 minus the reserved footer (44); the oldest does not.
  const rendered = renderLessonsSection(lessons, { ...full, maxChars: 90 });
  assert.ok(rendered.includes("newest"));
  assert.ok(rendered.includes("middle"));
  assert.ok(!rendered.includes("oldest"));
  assert.ok(rendered.length <= 90); // the footer is inside the budget, not added after it
  assert.match(rendered, /1 older lesson behind the `lessons` tool\)$/);
});

test("the section respects maxChars: one lesson that cannot fit is cut to fit", () => {
  const rendered = renderLessonsSection([lesson({ id: "L1", text: "y".repeat(300) })], { ...full, maxChars: 40 });
  assert.ok(rendered.length <= 40);
  assert.ok(rendered.endsWith("…"));
});

test("the newest lesson always survives the budget", () => {
  // Projection order: the store's section newest-first (D32), the renderer keeps it.
  const lessons = Array.from({ length: 10 }, (_, i) =>
    lesson({ id: `L${10 - i}`, text: `rule ${10 - i}`, at: `2026-12-10T${String(19 - i).padStart(2, "0")}:00:00.000Z` }),
  );
  // maxChars 75 fits the header plus exactly one line after the reserved footer (44); the rest move.
  const rendered = renderLessonsSection(lessons, { ...full, maxChars: 75 });
  assert.ok(rendered.includes("rule 10")); // the newest
  assert.match(rendered, /9 older/);
});

test("deterministic: the same input renders the same bytes", () => {
  const lessons = [lesson({ id: "L1", text: "a rule" }), lesson({ id: "L2", text: "b rule" })];
  assert.equal(renderLessonsSection(lessons, full), renderLessonsSection(lessons, full));
});