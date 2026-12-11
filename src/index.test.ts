import test from "node:test";
import assert from "node:assert/strict";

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
function fakeCtx(entries: unknown[], sessionFile?: string) {
  return {
    cwd: "/proj",
    sessionManager: {
      getBranch: () => entries,
      getSessionFile: () => sessionFile,
      getSessionDir: () => "/agent/sessions/--proj--",
      getCwd: () => "/proj",
    },
    ui: { notify: () => {} },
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

test("off registers no tool: the plan's off-switch smoke counts zero tool registrations", async () => {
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
  const query: { v: 1; cwd: string; kept?: boolean } = { v: 1, cwd: "/proj" };
  emit("longhaul:lesson-kept", query);
  assert.equal(query.kept, true); // pi-longhaul reads the answer from the same object
  emit("longhaul:lesson", lessonEvent({ text: "a kept rule" }));
  await (handlers.get("before_agent_start") as (e: unknown, c: unknown) => void)({ systemPromptOptions: minimal }, ctx);
  assert.equal(minimal.sections[LESSONS_SECTION], undefined); // a store lesson, kept or not, is not a repository note
});

test("the kept answer is answered in place: kept=true when mem is on for that cwd", async () => {
  const { api, handlers, emit } = fakePi();
  memFactory(api, { loadConfig: () => configured({ [USER]: '{"level": "full"}' }), reader: fakeReader({}) });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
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
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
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

test("a Lesson pi-longhaul already has words for is not answered over", async () => {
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

test("/lesson writes the lesson to LESSONS.md and the tool sees it at once", async () => {
  const { api, handlers, commands, tools } = fakePi();
  const writes = new Map<string, string>();
  memFactory(api, {
    loadConfig: () => configured({ [USER]: "{}" }),
    reader: fakeReader({}),
    writeFile: async (path, text) => void writes.set(norm(path), text),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([]));
  assert.ok(writes.get("/proj/LESSONS.md")?.includes("- chalk the rule"));
  const listed = await (tools[0] as unknown as Tool).execute("t1", { mode: "list" });
  assert.ok(listed.content[0]!.text.includes("chalk the rule")); // the projection is live
});

test("/lesson appends: the file's existing lessons survive", async () => {
  const { api, handlers, commands } = fakePi();
  const writes = new Map<string, string>();
  memFactory(api, {
    loadConfig: () => configured({ [USER]: "{}" }),
    reader: fakeReader({}),
    lessonsText: "# Lessons\n\n- file rule\n",
    writeFile: async (path, text) => void writes.set(norm(path), text),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([]));
  const written = writes.get("/proj/LESSONS.md")!;
  assert.ok(written.includes("- file rule"));
  assert.ok(written.includes("- chalk the rule"));
});

test("/lesson with empty args writes nothing", async () => {
  const { api, handlers, commands } = fakePi();
  const writes = new Map<string, string>();
  memFactory(api, {
    loadConfig: () => configured({ [USER]: "{}" }),
    reader: fakeReader({}),
    writeFile: async (path, text) => void writes.set(path, text),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  await commands.get("lesson")!.handler("   ", fakeCtx([]));
  assert.equal(writes.size, 0);
});

test("off: /lesson records nothing", async () => {
  const { api, handlers, commands } = fakePi();
  const writes = new Map<string, string>();
  memFactory(api, {
    loadConfig: () => configured({ [USER]: '{"level": "off"}' }),
    reader: fakeReader({}),
    writeFile: async (path, text) => void writes.set(path, text),
  });
  await (handlers.get("session_start") as (e: unknown, c: unknown) => void)({ type: "session_start", reason: "startup" }, fakeCtx([]));
  await commands.get("lesson")!.handler("chalk the rule", fakeCtx([]));
  assert.equal(writes.size, 0);
});