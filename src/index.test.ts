import test from "node:test";
import assert from "node:assert/strict";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";

import { createMemRuntime, memFactory, LESSONS_SECTION } from "./index.ts";
import type { LoadOptions } from "./config.ts";
import type { Entry, TranscriptReader } from "./cross-session.ts";
import type { LessonEvent } from "./bus.ts";

/** A fake ExtensionAPI: on() records handlers, registerTool records tools, events is a mini bus. */
function fakePi() {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const tools: Array<{ name: string }> = [];
  const commands = new Map<string, { description?: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
  const bus = new Map<string, Array<(data: unknown) => void>>();
  return {
    api: {
      on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
        handlers.set(event, handler);
        return () => handlers.delete(event);
      },
      registerTool: (tool: { name: string }) => tools.push(tool),
      registerCommand: (name: string, options: { description?: string; handler: (args: string, ctx: unknown) => Promise<void> }) =>
        commands.set(name, options),
      events: {
        on: (channel: string, handler: (data: unknown) => void) => {
          const list = bus.get(channel) ?? [];
          list.push(handler);
          bus.set(channel, list);
          return () => bus.set(channel, (bus.get(channel) ?? []).filter((h) => h !== handler));
        },
        emit: (channel: string, data: unknown) => {
          for (const handler of bus.get(channel) ?? []) handler(data);
        },
      },
    } as never,
    handlers,
    tools,
    commands,
    emit: (channel: string, data: unknown) => {
      for (const handler of bus.get(channel) ?? []) handler(data);
    },
  };
}

type Tool = { execute: (id: string, params: unknown) => Promise<{ content: { text: string }[] }> };

/** A fake session manager: the live session's own branch, and a session dir holding earlier sessions. */
// null means "no session file" explicitly; undefined falls through to the saved-session default
// (JS defaults fire on explicit undefined), which is what a real pi session has.
function fakeCtx(entries: unknown[], sessionFile: string | null = "/agent/sessions/--proj--/live.jsonl", cwd: string = "/proj", notify: (text: string, level: string) => void = () => {}) {
  return {
    cwd,
    sessionManager: {
      getBranch: () => entries,
      getSessionFile: () => sessionFile ?? undefined,
      getSessionDir: () => "/agent/sessions/--proj--",
      getCwd: () => "/proj",
    },
    ui: { notify },
  } as never;
}

function fakeReader(entriesByPath: Record<string, Entry[]>): TranscriptReader {
  return {
    list: async () =>
      Object.entries(entriesByPath).map(([path, entries]) => ({
        id: path,
        path,
        cwd: "/proj",
        modified: new Date("2026-12-10T10:00:00Z"),
        size: Buffer.byteLength(JSON.stringify(entries)),
        entries,
      })),
    open: async (path: string) => ({ getBranch: () => entriesByPath[path] ?? [] }),
  };
}

function lessonEvent(over: Partial<LessonEvent> = {}): LessonEvent {
  return {
    v: 1,
    action: "record",
    type: "rule",
    text: "never use mocks in these tests",
    quote: "never use mocks",
    evidence: [{ id: "u1", kind: "user", text: "the user's words" }],
    cwd: "/proj",
    at: "2026-12-10T10:00:00.000Z",
    transcriptId: "t1",
    ...over,
  };
}

function lessonEntry(data: unknown): Entry {
  return { type: "custom", customType: "compaction-state.lesson", data };
}

/** The projection's id for an event: its own timestamp, not its position (D124). */
const idOf = (event: Partial<LessonEvent>) => `L${Date.parse(event.at ?? lessonEvent().at!)}`;

const USER = "/home/u/.pi/agent/pi-longhaul-mem.json";

// Separator-normalized lookup: loadMemConfig and the /lesson write join paths with backslashes
// on Windows; the keys in the fakes are POSIX literals.
const norm = (path: string) => path.replaceAll("\\", "/");

function configured(files: Record<string, string>): LoadOptions {
  const byPath = new Map(Object.entries(files).map(([path, text]) => [norm(path), text]));
  return { cwd: "/proj", homeDir: "/home/u", readFile: (path: string) => byPath.get(norm(path)) };
}

type Sections = { sections: Record<string, string> };

test("session_start wires the runtime; the lessons tool registers when the level is not off", async () => {
  const { api, handlers, tools } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  assert.ok(handlers.has("session_start"));
  assert.ok(handlers.has("before_agent_start"));
  assert.equal(tools.length, 0); // the tool registers at session_start, once the config is known
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "lessons");
});

test("off registers no tool: session_start adds nothing to the registry (the smoke counts the requests' registrations)", async () => {
  const { api, handlers, tools } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "off"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  assert.equal(tools.length, 0);
});

test("off renders nothing: no section key, no lesson text in the prompt", async () => {
  const { api, handlers } = fakePi();
  const options: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "off"}' }), reader: fakeReader({}) });
  const ctx = fakeCtx([lessonEntry(lessonEvent())]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  assert.equal(options.sections[LESSONS_SECTION], undefined);
});

test("on renders the lessons section: a transcript lesson verbatim into systemPromptOptions.sections.lessons", async () => {
  const { api, handlers } = fakePi();
  const options: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const ctx = fakeCtx([lessonEntry(lessonEvent())]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  const section = options.sections[LESSONS_SECTION]!;
  assert.ok(section.includes("never use mocks in these tests"));
  assert.ok(section.includes("never use mocks")); // the quote, verbatim (MH-9)
  assert.ok(section.includes(idOf(lessonEvent()))); // the id, so the tool's read names the same lesson
});

test("LESSONS.md alone renders when the extension is on (the handwritten-file smoke)", async () => {
  const { api, handlers } = fakePi();
  const options: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}), lessonsText: "- file rule\n" });
  const ctx = fakeCtx([]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  assert.ok((options.sections[LESSONS_SECTION] as string).includes("file rule"));
});

test("a live bus event updates the projection: the tool shows it at once, the section stays frozen (item 13)", async () => {
  const { api, handlers, tools, emit } = fakePi();
  const options: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const ctx = fakeCtx([]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  emit("longhaul:lesson", lessonEvent({ text: "a live rule", transcriptId: undefined }));
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.ok(listed.content[0]!.text.includes("a live rule")); // the tool reads the live projection
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  // The section was rendered once at session start, when the store was empty: no re-render (item 13).
  assert.ok(!(options.sections[LESSONS_SECTION] ?? "").includes("a live rule"));
});

test("a kept answer answers the query without changing what renders (F10)", async () => {
  // The kept answer lives on pi-longhaul's query object: it never re-renders the section, so
  // `minimal` (the repository's own notes) is identical with or without it.
  const { api, handlers, emit } = fakePi();
  const minimal: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "minimal"}' }), reader: fakeReader({}) });
  const ctx = fakeCtx([]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  const query: { v: 1; cwd: string; kept?: boolean; why?: string } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, false); // minimal claims no keeper: the rule's other door (item 7)
  emit("longhaul:lesson", lessonEvent({ text: "a kept rule" }));
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: minimal }, ctx);
  assert.equal(minimal.sections[LESSONS_SECTION], undefined); // a store lesson, kept or not, is not a repository note
});

test("the kept answer is answered in place: kept=true when mem is on for that cwd", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "full"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], "/agent/sessions/--proj--/live.jsonl"));
  const query: { v: 1; cwd: string; kept?: boolean } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, true); // pi-longhaul reads the answer from the same object
});

test("off means no kept answer: the query stays unanswered and the Lesson still goes out", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "off"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  const query: { v: 1; cwd: string; kept?: boolean } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, undefined); // off answers nothing: the Lesson still goes out
});

test("kept answers only mem's own cwd, and its true answer wins over a prior false (OR semantics)", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "full"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], "/agent/sessions/--proj--/live.jsonl"));
  const foreign: { v: 1; cwd: string; kept?: boolean } = { v: 1, cwd: "/other" };
  emit("longhaul:lesson-kept", foreign);
  assert.equal(foreign.kept, undefined); // a cwd mem does not keep is not mem's to answer
  const prior = { v: 1, cwd: "/proj", kept: false, why: "a listener said no" };
  emit("longhaul:lesson-kept", prior);
  assert.equal(prior.kept, true); // kept=true wins, whatever came before: OR semantics, load order is an accident
});

/** lessons-wiki's brief message, as pi persists it from before_agent_start: a custom_message entry. */
function wikiBriefEntry(): Entry {
  return { type: "custom_message", customType: "lessons-wiki.brief" };
}

type TextQuery = { v: 1; id: string; text?: string; type?: string };

/** pi-longhaul asks for a Lesson's words before a supersede or an obsolete, and reads them off the same object. */
function askText(emit: (channel: string, data: unknown) => void, id: string, over: Partial<TextQuery> = {}): TextQuery {
  const query: TextQuery = { v: 1, id, ...over };
  emit("longhaul:lesson-text", query);
  return query;
}

test("mem answers the lesson-text question with a current Lesson's words and type (F5b)", async () => {
  // Without the answer pi-longhaul cannot tell a rule from a gotcha, so "obsolete a rule" goes through:
  // an `echo ok` was enough to retire the user's rule.
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const ctx = fakeCtx([]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  emit("longhaul:lesson", lessonEvent({ text: "never use mocks in these tests", type: "rule" }));
  const query = askText(emit, idOf(lessonEvent({})));
  assert.equal(query.text, "never use mocks in these tests");
  assert.equal(query.type, "rule");
});

test("an absorbed rule keeps pi-longhaul's rule guard (item 2)", async () => {
  // LESSONS.md holds the same words, so the store Lesson is absorbed and marked handwritten. If
  // lesson-text went unanswered for it, an `obsolete` with any evidence got through unchecked and
  // the rule vanished from every prompt.
  const { api, handlers, emit, tools } = fakePi();
  memFactory(api, {
    loadConfig: () => configured({ [USER]: "{}" }),
    reader: fakeReader({}),
    lessonsText: "# Lessons\n\n- never use mocks in these tests\n",
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  emit("longhaul:lesson", lessonEvent({ text: "never use mocks in these tests", type: "rule" }));
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.match(listed.content[0]!.text, /handwritten/); // it really was absorbed
  const query = askText(emit, idOf(lessonEvent({})));
  assert.equal(query.text, "never use mocks in these tests");
  assert.equal(query.type, "rule", "pi-longhaul can still tell a rule from a gotcha");
});

test("a superseded Lesson is not answered over", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  emit("longhaul:lesson", lessonEvent({ text: "never use mocks in these tests" }));
  const query = askText(emit, idOf(lessonEvent({})), { text: "another listener's words", type: "gotcha" });
  assert.equal(query.text, "another listener's words");
  assert.equal(query.type, "gotcha");
});

test("a retired Lesson is not answered: only a current one carries words pi-longhaul checks against", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  const old = lessonEvent({ text: "old rule", transcriptId: undefined });
  emit("longhaul:lesson", old);
  emit("longhaul:lesson", lessonEvent({ action: "supersede", supersedes: idOf(old), text: "new rule", at: "2026-12-10T11:00:00.000Z", transcriptId: undefined }));
  const query = askText(emit, idOf(old));
  assert.equal(query.text, undefined);
  assert.equal(query.type, undefined);
});

test("off, or an unknown id: the question stays unanswered", async () => {
  const off = fakePi();
  memFactory(off.api, { loadConfig: () => configured({ [USER]: '{"level": "off"}' }), reader: fakeReader({}) });
  await (off.handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([lessonEntry(lessonEvent())]));
  assert.equal(askText(off.emit, idOf(lessonEvent({}))).text, undefined);

  // A lessons-wiki brief on the branch no longer silences mem: the file-based keeper answers.
  const briefed = fakePi();
  memFactory(briefed.api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const briefedCtx = fakeCtx([lessonEntry(lessonEvent()), wikiBriefEntry()]);
  await (briefed.handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, briefedCtx);
  assert.ok(askText(briefed.emit, idOf(lessonEvent({}))).text);

  const on = fakePi();
  memFactory(on.api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (on.handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([lessonEntry(lessonEvent())]));
  assert.equal(askText(on.emit, "L999999").text, undefined); // an id mem never issued
});

test("a query whose own fields refuse the answer stays unanswered instead of throwing", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([lessonEntry(lessonEvent())]));
  emit("longhaul:lesson", lessonEvent({ text: "never use mocks in these tests" }));
  const frozen = Object.freeze({ v: 1, id: idOf(lessonEvent({})), text: undefined }) as TextQuery;
  assert.doesNotThrow(() => emit("longhaul:lesson-text", frozen));
  assert.equal((frozen as { text?: string }).text, undefined);
});

test("a lessons-wiki.brief entry on the branch does not stand mem down: the section injects and the tool registers", async () => {
  const { api, handlers, tools } = fakePi();
  const options: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const ctx = fakeCtx([lessonEntry(lessonEvent()), wikiBriefEntry()]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  assert.equal(tools.length, 1); // mem keeps this cwd's files whether or not the wiki also briefs it
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  assert.ok(options.sections[LESSONS_SECTION]);
});

test("a brief that lands mid-session changes nothing: the section stays frozen and present", async () => {
  const { api, handlers } = fakePi();
  const first: Sections = { sections: {} };
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const entries: Entry[] = [lessonEntry(lessonEvent())];
  const ctx = fakeCtx(entries);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: first }, ctx);
  assert.ok(first.sections[LESSONS_SECTION]); // prompt 1: mem is the keeper
  entries.push(wikiBriefEntry()); // lessons-wiki's brief lands with the run
  const second: Sections = { sections: {} };
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: second }, ctx);
  assert.ok(second.sections[LESSONS_SECTION]); // prompt 2: both surfaces, mem's among them
});

test("a brief in an earlier session's transcript does not stand mem down: its lesson still injects", async () => {
  const { api, handlers, tools } = fakePi();
  const options: Sections = { sections: {} };
  const reader = fakeReader({
    "/agent/sessions/--proj--/old.jsonl": [wikiBriefEntry(), lessonEntry(lessonEvent({ text: "old rule" }))],
  });
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader });
  const ctx = fakeCtx([]);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  assert.ok(options.sections[LESSONS_SECTION]?.includes("old rule"));
  assert.equal(tools.length, 1);
});

test("the transcript scan reads earlier sessions; the live file's own entry counts once", async () => {
  const { api, handlers } = fakePi();
  const options: Sections = { sections: {} };
  const reader = fakeReader({
    "/agent/sessions/--proj--/live.jsonl": [lessonEntry(lessonEvent({ text: "recorded here" }))],
    "/agent/sessions/--proj--/old.jsonl": [lessonEntry(lessonEvent({ text: "recorded before", transcriptId: "t0" }))],
  });
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader });
  // The live session's branch is empty here; its file is scanned like any other, and the
  // projection's content dedupe is the guard against a double count (cross-session.ts).
  const ctx = fakeCtx([], "/agent/sessions/--proj--/live.jsonl");
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  const section = options.sections[LESSONS_SECTION] as string;
  assert.ok(section.includes("recorded before")); // from the other session's transcript
  assert.equal(section.split("recorded here").length - 1, 1); // the live file's entry is counted once, not twice
});

test("createMemRuntime: the section renders once at load; a later bus event reaches lessons(), not the section", async () => {
  const rt = createMemRuntime({
    loadConfig: () => configured({ [USER]: "{}" }),
    reader: fakeReader({ "/agent/sessions/--proj--/old.jsonl": [lessonEntry(lessonEvent({ text: "old rule", transcriptId: "t0" }))] }),
  });
  await rt.load();
  assert.ok(rt.section().includes("old rule")); // the one render, from the scan
  rt.busEvent(lessonEvent({ text: "live rule" }));
  assert.ok(rt.lessons().some((lesson) => lesson.text === "live rule")); // the tool's view is live
  assert.ok(rt.section().includes("old rule"));
  assert.ok(!rt.section().includes("live rule")); // the section stays frozen (item 13)
});

test("the tool reads the runtime's current projection: list and read", async () => {
  const { api, handlers, tools } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([lessonEntry(lessonEvent())]));
  const tool = tools[0] as unknown as Tool;
  const result = await tool.execute("t1", { mode: "list" });
  assert.ok(result.content[0]!.text.includes("never use mocks in these tests"));
  const read = await tool.execute("t2", { mode: "read", id: idOf(lessonEvent()) });
  assert.ok(read.content[0]!.text.includes("never use mocks"));
});

test("a superseded lesson leaves the tool's view at once; the frozen section does not re-render (item 13)", async () => {
  const { api, handlers, tools, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  const old = lessonEvent({ text: "old rule", transcriptId: undefined });
  const ctx = fakeCtx([lessonEntry(old)]); // seeded at session start: the section renders with it
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  emit("longhaul:lesson", lessonEvent({ action: "supersede", supersedes: idOf(old), text: "new rule", at: "2026-12-10T11:00:00.000Z", transcriptId: undefined }));
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.ok(listed.content[0]!.text.includes("superseded")); // the tool shows the retirement (MH-5)
  assert.ok(listed.content[0]!.text.includes("new rule"));
  const options: Sections = { sections: {} };
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: options }, ctx);
  assert.ok(options.sections[LESSONS_SECTION]!.includes("old rule")); // the section is frozen: one render, at load
});

test("a non-string text at the bus boundary is skipped, never frozen into the projection (item 15)", async () => {
  const { api, handlers, tools, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  emit("longhaul:lesson", { ...lessonEvent(), text: 42 }); // loose JSON off the bus
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.match(listed.content[0]!.text, /no lessons/i); // skipped at the boundary: nothing froze
});

/**
 * A real filesystem at `dir`, so /lesson is tested on the bytes it actually writes (item 1): an
 * injected writeFile can only assert the string the code meant to write, not what survived it.
 */
async function realFs(dir: string, files: Record<string, string> = {}) {
  const fs = await import("node:fs/promises");
  await fs.mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(join(dir, name), text);
  return fs;
}

test("/lesson appends to LESSONS.md on a real file, and the tool sees it at once (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n\n- file rule\n" });
  const before = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  const { api, handlers, commands, tools } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir));
  const after = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  assert.ok(after.startsWith(before), "the original bytes must survive: this is an append, not a rewrite");
  assert.ok(after.includes("- file rule"));
  assert.ok(after.includes("- chalk the rule"));
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.ok(listed.content[0]!.text.includes("chalk the rule")); // the projection is live
});

test("/lesson over a file the bounded read refused keeps every byte (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-cap-"));
  const fs = await realFs(dir, { "LESSONS.md": `- ${"x".repeat(100)}\n`.repeat(1000) }); // ~100 KiB: over READ_CAP
  const before = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, capture));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir, capture));
  assert.equal(await fs.readFile(join(dir, "LESSONS.md"), "utf8"), before, "an over-cap file was refused by the read, so the write refuses too — every byte kept (re-review 7)");
  assert.ok(notes.some((n) => n.includes("cap")), "the refusal says why");
});

test("/lesson over a symlink inside the repo refuses: the read never follows one either (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-link-"));
  const fs = await realFs(dir, { "real.md": "# Lessons\n\n- file rule\n" });
  await fs.symlink("real.md", join(dir, "LESSONS.md"));
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, capture));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir, capture));
  assert.equal(await fs.readFile(join(dir, "real.md"), "utf8"), "# Lessons\n\n- file rule\n", "the target is untouched: a bullet landed there would be read by no session (re-review 7)");
  assert.ok(notes.some((n) => n.includes("symlink")), "the refusal names the reason");
});

test("/lesson over a symlink out of the repo writes nothing to the target (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-out-"));
  const fs = await realFs(dir, { "real.md": "# Lessons\n\n- file rule\n" });
  const outside = await mkdtemp(join(tmpdir(), "mem-lesson-away-"));
  await fs.writeFile(join(outside, "LESSONS.md"), "# Elsewhere\n\n- other rule\n");
  await fs.symlink(join(outside, "LESSONS.md"), join(dir, "LESSONS.md"));
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir));
  assert.equal(await fs.readFile(join(outside, "LESSONS.md"), "utf8"), "# Elsewhere\n\n- other rule\n", "a link out of the repo is not this repo's file to rewrite");
});

test("/lesson over a symlinked .git directory refuses: the repository's file is not the project's (re-review A)", async () => {
  // `meta -> .git` puts .git/config past the config.ts text check (the config never names .git
  // literally); the append must refuse it in insideRoot, or git dies on a "bad config line".
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-git-"));
  const fs = await realFs(dir);
  await fs.mkdir(join(dir, ".git"), { recursive: true });
  await fs.writeFile(join(dir, ".git/config"), "[core]\n\trepositoryformatversion = 0\n");
  await fs.symlink(".git", join(dir, "meta"));
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: (path: string) => (path === join(dir, ".pi-longhaul-mem.json") ? '{"lessonsFile": "meta/config"}' : "{}") }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, capture));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir, capture));
  assert.equal(await fs.readFile(join(dir, ".git/config"), "utf8"), "[core]\n\trepositoryformatversion = 0\n", "the git config is untouched: a bullet there breaks git status");
  assert.ok(notes.some((n) => n.includes(".git")), "the refusal names .git");
});

test("/lesson survives an edit made after session start, and two sessions both land (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-race-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n" });
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await fs.writeFile(join(dir, "LESSONS.md"), "# Lessons\n\n- written by another session\n"); // after load()
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir));
  const after = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  assert.ok(after.includes("- written by another session"), "the concurrent edit survives");
  assert.ok(after.includes("- chalk the rule"));
});

test("/lesson over a non-regular file (a directory) writes nothing and does not hang (item 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-fifo-"));
  const fs = await realFs(dir);
  await fs.mkdir(join(dir, "LESSONS.md")); // a non-regular file: the read refused it, so the write must too
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir)); // O_NONBLOCK: no hang
  assert.ok((await fs.stat(join(dir, "LESSONS.md"))).isDirectory(), "the directory is untouched");
});

test("/lesson with empty args writes nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-empty-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n" });
  const before = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("   ", fakeCtx([], undefined, dir));
  assert.equal(await fs.readFile(join(dir, "LESSONS.md"), "utf8"), before);
});

test("off: /lesson records nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-off-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n" });
  const before = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  const { api, handlers, commands } = fakePi();
  memFactory(api, {
    loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => '{"level": "off"}' }),
    reader: fakeReader({}),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir));
  assert.equal(await fs.readFile(join(dir, "LESSONS.md"), "utf8"), before);
});

test("/lesson creates LESSONS.md when the folder has none (re-review security 1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-create-"));
  const fs = await realFs(dir); // no LESSONS.md at all: the first /lesson must create it, as 0.1.1 did
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("x", fakeCtx([], undefined, dir));
  assert.equal(await fs.readFile(join(dir, "LESSONS.md"), "utf8"), "- x\n");
});

test("/lesson over a file whose last byte is not a newline separates the bullet (re-review security 3)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-tail-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n\n- file rule" }); // the file ends without a newline
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([], undefined, dir));
  const after = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  assert.equal(after, "# Lessons\n\n- file rule\n- chalk the rule\n", "the tail byte is read through the same fd that appended, not reopened by name");
});

test("/lesson's notify strips control and bidi characters from the lessonsFile (re-review security 5)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-bidi-"));
  await realFs(dir);
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => '{"lessonsFile": "\u202ELESSONS.md"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, capture));
  await commands.get("lesson")!.handler("x", fakeCtx([], undefined, dir, capture));
  assert.ok(notes.some((n) => n.includes("Added to LESSONS.md")), "the bidi character is invisible in the notify");
  assert.ok(!notes.some((n) => /[\u202E\u009B]/u.test(n)));
});

test("session_start's warnings reach the notify stripped of control and bidi characters (re-review items 5/14)", async () => {
  // A cwd carrying ESC and a lessonsFile aimed into .git/: the warnings interpolate the path raw
  // (JSON.stringify escapes ESC in values, but never C1 or bidi), so the notify is the strip point.
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers } = fakePi();
  const agentDir = getAgentDir();
  const files = new Map([[norm(join(agentDir, "pi-longhaul-mem.json")), '{"offFolders": "\u202E", "lessonsFile": ".git/config"}']]);
  memFactory(api, {
    loadConfig: () => ({ cwd: "/proj\u001b[31m", homeDir: "/home/u", agentDir, readFile: (path: string) => files.get(norm(path)) }),
    reader: fakeReader({}),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, "/proj", capture));
  assert.ok(notes.some((n) => n.includes("offFolders")), "the invalid-value warning is shown");
  assert.ok(notes.some((n) => n.includes("lessonsFile") && n.includes(".git/config")), "the .git warning is shown");
  assert.ok(!notes.some((n) => /[\u001b\u009b\u202e]/u.test(n)), "no raw ESC, C1, or bidi byte reaches the notify");
});
test("a foreign retirement warns at load and shows in `lessons list` (review item 3)", async () => {
  // A transcript from before mem: a lessons-wiki id (L9) mem never created, retired by a supersede.
  const { api, handlers, tools } = fakePi();
  const notices: Array<[string, string]> = [];
  const notify = (text: string, level: string) => notices.push([text, level]);
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({
    "/agent/sessions/--proj--/old.jsonl": [
      lessonEntry(lessonEvent({ text: "old rule" })),
      lessonEntry(lessonEvent({ action: "supersede", supersedes: "L9", text: "orphan change", at: "2026-12-10T11:00:00.000Z" })),
    ],
  }) });
  const ctx = fakeCtx([], undefined, "/proj", notify);
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, ctx);
  assert.ok(notices.some(([text, level]) => level === "warning" && /another keeper/.test(text) && /not applied/.test(text)), `expected a foreign-retirement warning, got ${JSON.stringify(notices)}`);
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.match(listed.content[0]!.text, /another keeper/);
  assert.match(listed.content[0]!.text, /L9/);
});

test("off: a branch foreign retirement is not announced at load (re-review item 10)", async () => {
  // Off claims no keeper for this folder, so there is nothing to announce — a retirement naming
  // another keeper's id arrives through the session's own branch even when the scan never ran.
  // The event goes where branchLessons looks (the fake ctx's branch), not into a deps option the
  // factory overrides: while seedEvents was ignored this test could never fail.
  const notes: string[] = [];
  const capture = (text: string): void => { notes.push(text); };
  const { api, handlers } = fakePi();
  memFactory(api, {
    loadConfig: () => ({ cwd: "/proj", homeDir: "/home/u", agentDir: getAgentDir(), readFile: () => '{"level": "off"}' }),
    reader: fakeReader({}),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([lessonEntry({ v: 1, action: "obsolete", target: "L9", evidence: [], cwd: "/proj", at: "2026-12-11T10:00:00.000Z" })], undefined, "/proj", capture));
  assert.ok(!notes.some((n) => n.includes("another keeper")), "off announces no keeper's retirements");
});

test("minimal answers kept:false with a reason: the rule survives into LESSONS.md instead of vanishing (item 7)", async () => {
  // At minimal mem injects no recorded rule, and lessons-wiki stands down — so a true answer would
  // leave the rule reaching no prompt. A false answer with a reason is the rule's other door:
  // pi-longhaul shows "not sent as a Lesson", and the rule is still recorded for the session state.
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "minimal"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  const query: { v: 1; cwd: string; kept?: boolean; why?: string } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, false); // minimal claims no keeper: the rule must not be lost
  assert.ok(query.why && query.why.length > 0, "a false answer carries a reason");
});

test("--no-session (no session file) answers kept:false with a reason (item 8)", async () => {
  // pi's --no-session runs keep no transcript: a recorded rule would last only for this session,
  // so mem must not claim a keeper that remembers nothing.
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], null));
  const query: { v: 1; cwd: string; kept?: boolean; why?: string } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, false);
  assert.ok(query.why && query.why.length > 0, "a false answer carries a reason");
});

test("minimal does not overwrite an earlier listener's kept:true (re-review item 8)", async () => {
  // lessons-wiki's listener runs first and answers true; mem's minimal branch must leave it standing:
  // a flipped true drops the Lesson entirely (pi-longhaul reads the answer off this object).
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "minimal"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  const query: { v: 1; cwd: string; kept?: boolean; why?: string } = { v: 1, cwd: "/proj", kept: true, why: "lessons-wiki keeps it" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, true, "a prior true stands: mem answers only an unanswered query");
  assert.equal(query.why, "lessons-wiki keeps it", "the prior reason stands with it");
});

test("--no-session does not overwrite an earlier listener's kept:true (re-review 8)", async () => {
  // The no-session branch answers only an unanswered query too: a true another listener already
  // gave stands, or pi-longhaul drops the Lesson. Removing that guard turns this false — until now
  // no test watched it.
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], null));
  const query: { v: 1; cwd: string; kept?: boolean; why?: string } = { v: 1, cwd: "/proj", kept: true, why: "lessons-wiki keeps it" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, true, "a prior true stands under --no-session too");
  assert.equal(query.why, "lessons-wiki keeps it", "the prior reason stands with it");
});

/** Load with a real dir (optionally holding files) and capture every notify: the item 17 door. */
async function loadNotes(files: Record<string, string> | null): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-skip-"));
  if (files) await realFs(dir, files);
  const notes: string[] = [];
  const { api, handlers } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, (text) => notes.push(text)));
  return notes;
}

test("load warns when LESSONS.md exists but the bounded read skipped it (item 17)", async () => {
  const overCap = await loadNotes({ "LESSONS.md": `- ${"x".repeat(100)}\n`.repeat(1000) }); // ~100 KiB: over READ_CAP
  assert.ok(overCap.some((n) => n.includes("bounded read skipped")), `expected the skipped-file warning, got ${JSON.stringify(overCap)}`);
  assert.ok(!(await loadNotes({ "LESSONS.md": "- a rule\n" })).some((n) => n.includes("bounded read skipped")), "a readable file warns nothing");
  assert.ok(!(await loadNotes(null)).some((n) => n.includes("bounded read skipped")), "a first run (no file) warns nothing");
});

test("a dangling LESSONS.md symlink warns at load: the existence check must not follow the link", async () => {
  // stat() follows the link and throws ENOENT, so a dangling symlink read as "absent" and the
  // user got no warning — lstat() sees the link itself, which the bounded read does refuse.
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-dangling-"));
  const fs = await import("node:fs/promises");
  await fs.symlink("nowhere.md", join(dir, "LESSONS.md"));
  const notes: string[] = [];
  const { api, handlers } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir, (text) => notes.push(text)));
  assert.ok(notes.some((n) => n.includes("bounded read skipped")), `expected the skipped-file warning for a dangling symlink, got ${JSON.stringify(notes)}`);
});

test("/lesson collapses newlines: one call is one bullet (item 18)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mem-lesson-nl-"));
  const fs = await realFs(dir, { "LESSONS.md": "# Lessons\n" });
  const { api, handlers, commands } = fakePi();
  memFactory(api, { loadConfig: () => ({ cwd: dir, homeDir: homedir(), agentDir: getAgentDir(), readFile: () => "{}" }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([], undefined, dir));
  const ctx = fakeCtx([], undefined, dir);
  await commands.get("lesson")!.handler("first line\nsecond line\n\n```fence```", ctx);
  const after = await fs.readFile(join(dir, "LESSONS.md"), "utf8");
  assert.equal(after, "# Lessons\n- first line second line ```fence```\n", "one call, one bullet: whitespace collapsed, no split lines");
  await commands.get("lesson")!.handler("  \n  ", ctx); // whitespace-only is still the usage error
  assert.equal(await fs.readFile(join(dir, "LESSONS.md"), "utf8"), after, "a whitespace-only call writes nothing");
});
