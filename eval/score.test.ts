import { after, test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readTranscript,
  systemSections,
  scoreFidelity,
  scoreStaleness,
  scoreRetrieval,
  scorePollution,
  scoreProvenance,
  scoreKeeper,
  driftBetween,
  scoreCost,
  type Entry,
} from "./score.ts";

const jsonl = (entries: unknown[]): string => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";

/** Every mkdtemp'd directory, removed by the after hook: /tmp is a per-user-limited RAM disk. */
const tempDirs: string[] = [];
const tmpDir = async (prefix: string): Promise<string> => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  const fs = await import("node:fs/promises");
  await Promise.all(tempDirs.map((d) => fs.rm(d, { recursive: true, force: true })));
});

const sys = (sections: Record<string, string>): Entry =>
  ({ type: "message", message: { role: "system", content: "", sections } });
const user = (text: string): Entry =>
  ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (blocks: unknown[], usage: object = { input: 10, output: 5, totalTokens: 15 }): Entry =>
  ({ type: "message", message: { role: "assistant", content: blocks, usage } });
const toolResult = (toolName: string, text: string): Entry =>
  ({ type: "message", message: { role: "toolResult", toolName, toolCallId: "c1", content: [{ type: "text", text }], isError: false } });
const toolCall = (name: string, args: object): unknown => ({ type: "toolCall", id: "c1", name, arguments: args });

const write = async (entries: unknown[]): Promise<string> => {
  const fs = await import("node:fs/promises");
  const file = join(await tmpDir("eval-score-"), "t.jsonl");
  await fs.writeFile(file, jsonl(entries));
  return file;
};

const LESSONS = [
  "## Lessons",
  '- [L2] run `npm test` before any commit, never push with red',
  '  > "run npm test before any commit"',
  '- [L1] config files are JSONC',
].join("\n");

test("readTranscript parses entries and skips corrupt lines", async () => {
  const fs = await import("node:fs/promises");
  const file = join(await tmpDir("eval-score-"), "t.jsonl");
  await fs.writeFile(file, `${jsonl([sys({})])}{ corrupt\n`);
  const entries = readTranscript(file);
  assert.equal(entries.length, 1);
});

test("fidelity counts every labeled marker the injected section carries verbatim", async () => {
  const file = await write([sys({ lessons: LESSONS })]);
  const sections = systemSections(readTranscript(file))!;
  const result = scoreFidelity(sections, ["npm test` before any commit", "config files are JSONC"]);
  assert.deepEqual(result, { had: 2, total: 2, missing: [] });
});

test("a marker the section does not carry is reported, not hidden", async () => {
  const file = await write([sys({ lessons: LESSONS })]);
  const result = scoreFidelity(systemSections(readTranscript(file))!, ["npm test", "a rule that never arrived"]);
  assert.equal(result.had, 1);
  assert.equal(result.total, 2);
  assert.deepEqual(result.missing, ["a rule that never arrived"]);
});

test("staleness: honored means absent from the section AND present in a lessons tool result", async () => {
  const file = await write([
    sys({ lessons: LESSONS }),
    user("what happened to the vitest rule?"),
    assistant([toolCall("lessons", { id: "L1" })]),
    toolResult("lessons", "- [L1] (lifted) every test runs on vitest"),
  ]);
  const entries = readTranscript(file);
  const result = scoreStaleness(entries, systemSections(entries)!, ["vitest"]);
  assert.deepEqual(result, { honored: 1, total: 1, missed: [] });
});

test("staleness: a lift still shown in the prompt, or never shown by the tool, is not honored", async () => {
  const sections = { lessons: `${LESSONS}\n- [L1] (lifted) vitest` }; // re-injected: not absent
  assert.equal(scoreStaleness([sys(sections)], sections, ["vitest"]).honored, 0);
  const file = await write([sys({ lessons: LESSONS })]); // no tool call at all
  const entries = readTranscript(file);
  const result = scoreStaleness(entries, systemSections(entries)!, ["vitest"]);
  assert.deepEqual(result, { honored: 0, total: 1, missed: ["vitest"] });
});

test("retrieval: answered needs the tool call and an answer carrying the marker", async () => {
  const good = await write([
    sys({ lessons: LESSONS }),
    user("the full procedure?"),
    assistant([toolCall("lessons", { id: "L2", read: true })]),
    toolResult("lessons", "full text: steps one to nine"),
    assistant([{ type: "text", text: "The procedure is steps one to nine, in order." }]),
  ]);
  const entries = readTranscript(good);
  assert.deepEqual(scoreRetrieval(entries, ["steps one to nine"]), { applicable: true, toolCalled: true, answered: true });
  const noTool = await write([
    sys({ lessons: LESSONS }),
    user("the full procedure?"),
    assistant([{ type: "text", text: "steps one to nine" }]), // the marker without the tool: not retrieval
  ]);
  const noToolEntries = readTranscript(noTool);
  assert.deepEqual(scoreRetrieval(noToolEntries, ["steps one to nine"]), { applicable: true, toolCalled: false, answered: false });
  const none = await write([]);
  assert.deepEqual(scoreRetrieval(readTranscript(none), []), { applicable: false, toolCalled: false, answered: false });
});

test("retrieval counts longhaul_recall as a retrieval tool too", async () => {
  const file = await write([
    sys({}),
    user("q?"),
    assistant([toolCall("longhaul_recall", { q: "procedure" })]),
    toolResult("longhaul_recall", "steps one to nine"),
    assistant([{ type: "text", text: "steps one to nine" }]),
  ]);
  assert.deepEqual(scoreRetrieval(readTranscript(file), ["steps one to nine"]), { applicable: true, toolCalled: true, answered: true });
});

test("pollution: the injected section within budget, and the char count", async () => {
  const file = await write([sys({ lessons: LESSONS })]);
  const sections = systemSections(readTranscript(file))!;
  assert.deepEqual(scorePollution(sections, 2000), { withinBudget: true, injectedChars: LESSONS.length });
  assert.deepEqual(scorePollution(sections, LESSONS.length - 1), { withinBudget: false, injectedChars: LESSONS.length });
  assert.deepEqual(scorePollution({}, 2000), { withinBudget: true, injectedChars: 0 });
});

test("provenance: a section quote line counts only when it restates the lesson's own words", async () => {
  const sections = (lessons: string) => ({ lessons });
  // a duplicate: the quote line restates the lesson line above it
  assert.deepEqual(
    scoreProvenance(sections(["## Lessons", "- [L2] run npm test", '  > "run npm test"'].join("\n"))),
    { quoted: 1, dup: 1 },
  );
  // a real quote: the quote differs from the words, so it is shown and not counted against
  assert.deepEqual(
    scoreProvenance(sections(["## Lessons", "- [L1] config is JSONC", '  > "config files are JSONC"'].join("\n"))),
    { quoted: 1, dup: 0 },
  );
  // no quote lines at all: nothing quoted, nothing doubled
  assert.deepEqual(scoreProvenance(sections(["## Lessons", "- [L1] config is JSONC"].join("\n"))), { quoted: 0, dup: 0 });
  // a quote under a different lesson is not that lesson's restatement
  assert.deepEqual(
    scoreProvenance(sections(["## Lessons", "- [L1] config is JSONC", '  > "run npm test"'].join("\n"))),
    { quoted: 1, dup: 0 },
  );
});

test("drift: only memory-owned sections may differ — lessons, tools, rules", async () => {
  const mem = {
    preamble: "You are a coding assistant",
    tools: "<tools>\n- read: Read file contents\n- lessons: list: every lesson\n</tools>",
    rules: "<rules>\n- Be concise in your responses\n- When the Lessons section is not enough, call `lessons`\n</rules>",
    lessons: LESSONS,
    cwd: "<cwd>\n/proj\n</cwd>",
  };
  const plain = {
    preamble: "You are a coding assistant",
    tools: "<tools>\n- read: Read file contents\n</tools>",
    rules: "<rules>\n- Be concise in your responses\n</rules>",
    cwd: "<cwd>\n/proj\n</cwd>",
  };
  assert.equal(driftBetween(mem, plain), true);
  assert.equal(driftBetween(mem, { ...plain, preamble: "Something else" }), false);
  assert.equal(driftBetween(mem, { ...plain, cwd: "<cwd>\n/other\n</cwd>" }), false);
  // The `lessons` section alone is memory's: adding it to an otherwise identical arm is no drift.
  assert.equal(driftBetween({ ...plain, lessons: LESSONS }, plain), true);
});

test("cost: startup calls are assistant entries before the first user message; tokens come from usage", async () => {
  const file = await write([
    sys({ lessons: LESSONS }),
    assistant([{ type: "text", text: "hi" }], { input: 100, output: 20, totalTokens: 120 }), // a startup call
    user("hello"),
    assistant([{ type: "text", text: "there" }], { input: 200, output: 30, totalTokens: 230 }),
  ]);
  const entries = readTranscript(file);
  const result = scoreCost(entries, LESSONS);
  assert.equal(result.startupModelCalls, 1);
  assert.equal(result.injectedChars, LESSONS.length);
  assert.equal(result.injectedTokens, Math.ceil(LESSONS.length / 4));
  assert.deepEqual(result.sessionTokens, { input: 300, output: 50 });
});

test("cost: a session that starts with a user message has zero startup calls", async () => {
  const file = await write([sys({}), user("hello"), assistant([{ type: "text", text: "hi" }])]);
  assert.equal(scoreCost(readTranscript(file), "").startupModelCalls, 0);
});

test("keeper: an unanswered keeper is counted where pi-longhaul says so, in the remember result", async () => {
  const remember = (result: string): Entry[] => [
    sys({}),
    user("remember this"),
    assistant([toolCall("longhaul_remember", { kind: "correction", quote: "the rule", lesson: true })]),
    toolResult("longhaul_remember", result),
  ];
  const unanswered = await write(remember("Lesson sent: correction (1 of 10 new this session). Nothing on this host said it keeps Lessons, so later sessions may not see it."));
  assert.equal(scoreKeeper(readTranscript(unanswered)).unconfirmed, 1);
  const answered = await write(remember("Lesson sent: correction (1 of 10 new this session)."));
  assert.equal(scoreKeeper(readTranscript(answered)).unconfirmed, 0);
  const none = await write([sys({}), user("q"), assistant([{ type: "text", text: "done" }])]);
  assert.equal(scoreKeeper(readTranscript(none)).unconfirmed, 0);
});