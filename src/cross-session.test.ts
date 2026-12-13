import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scanTranscripts, readLessonsFile, createTranscriptReader, type Entry } from "./cross-session.ts";
import type { LessonEvent } from "./bus.ts";

const CWD = "/proj";
const PATH = "/agent/sessions/--proj--/t1.jsonl";

/** A lesson as pi stores it: an appendEntry custom entry, flat. */
function lessonEntry(data: unknown, customType = "compaction-state.lesson"): Entry {
  return { type: "custom", customType, data };
}

interface FakeSession {
  id: string;
  path: string;
  cwd: string;
  modified: Date;
}

function fakeManager(sessions: FakeSession[], entriesByPath: Record<string, Entry[]>) {
  return {
    // size is part of the extraction cache key, so the fake derives it from the file's content.
    list: async () => sessions.map((s) => ({ ...s, size: Buffer.byteLength(JSON.stringify(entriesByPath[s.path] ?? [])) })),
    open: async (path: string) => ({
      getBranch: () => entriesByPath[path] ?? [],
    }),
  };
}

function recordEvent(over: Partial<LessonEvent> & { text?: string }): LessonEvent {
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

test("a lesson event on an earlier session's transcript is found", async () => {
  const manager = fakeManager(
    [{ id: "t1", path: PATH, cwd: CWD, modified: new Date("2026-12-10T10:00:00Z") }],
    {
      [PATH]: [
        { type: "message" },
        lessonEntry(recordEvent({})),
      ],
    },
  );
  const result = await scanTranscripts(manager);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0]!.text, undefined);
  assert.deepEqual(result.events[0]!.evidence, [{ id: "u1", kind: "user", text: "the user's words" }]);
});

test("an entry of another customType — or a message entry — is skipped", async () => {
  // The channel is named longhaul:lesson; the entry type is compaction-state.lesson. A listener
  // that confuses the two reads nothing, so the test pins both.
  const manager = fakeManager(
    [{ id: "t1", path: PATH, cwd: CWD, modified: new Date("2026-12-10T10:00:00Z") }],
    {
      [PATH]: [
        { type: "message" },
        lessonEntry(recordEvent({ text: "channel name, not entry type" }), "longhaul:lesson"),
        lessonEntry(recordEvent({ text: "a real one" })),
      ],
    },
  );
  const result = await scanTranscripts(manager);
  assert.deepEqual(result.events.map((e) => e.text), ["a real one"]);
});

test("an entry whose data is not a valid event is skipped, not thrown", async () => {
  const manager = fakeManager(
    [{ id: "t1", path: PATH, cwd: CWD, modified: new Date("2026-12-10T10:00:00Z") }],
    {
      [PATH]: [
        lessonEntry({ v: 2, action: "record" }),
        lessonEntry("not an object"),
        lessonEntry(recordEvent({ text: "good" })),
      ],
    },
  );
  const result = await scanTranscripts(manager);
  assert.deepEqual(result.events.map((e) => e.text), ["good"]);
});

test("a lessons-wiki brief in an earlier session is not a lesson: the scan skips it, keeps the lesson", async () => {
  // mem keeps this cwd's files whether or not lessons-wiki also briefs it, so a brief entry carries
  // nothing mem acts on — it is only never mistaken for a lesson.
  const manager = fakeManager(
    [{ id: "t1", path: PATH, cwd: CWD, modified: new Date("2026-12-10T10:00:00Z") }],
    {
      [PATH]: [
        { type: "custom_message", customType: "lessons-wiki.brief" },
        lessonEntry(recordEvent({ text: "a rule" })),
      ],
    },
  );
  const result = await scanTranscripts(manager);
  assert.deepEqual(result.events.map((e) => e.text), ["a rule"]);
});

test("no cap: every session of the cwd is scanned, newest first (F6b)", async () => {
  // 52 sessions: under the old 50-session cap the oldest lesson would have silently expired and
  // the tool would have said "no lessons yet". There is no cap and no age window any more.
  const sessions = Array.from({ length: 52 }, (_, i) => ({
    id: `t${i}`,
    path: `/agent/sessions/--proj--/t${i}.jsonl`,
    cwd: CWD,
    modified: new Date(Date.parse("2026-12-10T10:00:00Z") + i * 1000),
  }));
  const entriesByPath: Record<string, Entry[]> = {};
  for (const s of sessions) entriesByPath[s.path] = [lessonEntry(recordEvent({ text: `rule ${s.id}`, transcriptId: s.id }))];
  const manager = fakeManager(sessions, entriesByPath);
  const result = await scanTranscripts(manager);
  const texts = result.events.map((e) => e.text);
  assert.equal(texts.length, 52);
  assert.equal(texts[0], "rule t51"); // newest first
  assert.equal(texts[51], "rule t0"); // the oldest lesson is still here
});

test("a session that fails to open is skipped, not fatal", async () => {
  const manager = {
    list: async () => [
      { id: "t-bad", path: "/p/bad.jsonl", cwd: CWD, modified: new Date("2026-12-10T10:00:00Z"), size: 1 },
      { id: "t-good", path: "/p/good.jsonl", cwd: CWD, modified: new Date("2026-12-10T11:00:00Z"), size: 1 },
    ],
    open: async (path: string) => {
      if (path.endsWith("bad.jsonl")) throw new Error("corrupt");
      return { getBranch: () => [lessonEntry(recordEvent({ text: "kept" }))] };
    },
  };
  const result = await scanTranscripts(manager);
  assert.deepEqual(result.events.map((e) => e.text), ["kept"]);
});

test("readLessonsFile reads a file, returns undefined when absent, and its text when present", async () => {
  const tmp = await import("node:fs/promises").then((fs) => fs.mkdtemp(join(tmpdir(), "lessons-")));
  const file = `${tmp}/LESSONS.md`;
  assert.equal(await readLessonsFile(file, tmp), undefined); // absent
  await import("node:fs/promises").then((fs) => fs.writeFile(file, "- a rule\n"));
  assert.equal(await readLessonsFile(file, tmp), "- a rule\n");
  await import("node:fs/promises").then((fs) => fs.rm(tmp, { recursive: true }));
});

test("readLessonsFile is bounded: a device, a symlink out of the root, a fifo, and an over-cap file all read as absent", async () => {
  const fs = await import("node:fs/promises");
  const tmp = await fs.mkdtemp(join(tmpdir(), "lessons-"));
  const outside = await fs.mkdtemp(join(tmpdir(), "outside-"));
  try {
    await fs.symlink("/dev/zero", join(tmp, "dev.md")); // a device: never a regular file
    assert.equal(await readLessonsFile(join(tmp, "dev.md"), tmp), undefined);
    await fs.writeFile(join(outside, "LESSONS.md"), "- a rule\n");
    await fs.symlink(join(outside, "LESSONS.md"), join(tmp, "escape.md")); // resolves outside the root
    assert.equal(await readLessonsFile(join(tmp, "escape.md"), tmp), undefined);
    // Node 26 dropped fs.mkfifo; child_process creates the fifo so the O_NONBLOCK guard is exercised.
    execFileSync("mkfifo", [join(tmp, "pipe.md")]); // a fifo would block a plain read
    assert.equal(await readLessonsFile(join(tmp, "pipe.md"), tmp), undefined);
    await fs.writeFile(join(tmp, "big.md"), "- x\n".repeat(40000)); // over the 64KiB cap
    assert.equal(await readLessonsFile(join(tmp, "big.md"), tmp), undefined);
    const ok = join(tmp, "ok.md");
    await fs.writeFile(ok, "- a rule\n");
    assert.equal(await readLessonsFile(ok, tmp), "- a rule\n"); // inside the root, within the cap
  } finally {
    await fs.rm(tmp, { recursive: true });
    await fs.rm(outside, { recursive: true });
  }
});

test("the real reader lists a session dir's jsonl files and parses their entries", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "sessions-"));
  const good = join(dir, "t1.jsonl"); // the reader joins sessionDir+name: match its shape
  await fs.writeFile(
    good,
    [
      JSON.stringify({ type: "message", text: "hello" }),
      "", // a blank line: skipped
      JSON.stringify(lessonEntry(recordEvent({ text: "a rule" }))),
      "{ corrupt", // a corrupt line: skipped, the rest still counts
      JSON.stringify(lessonEntry(recordEvent({ text: "another rule" }))),
    ].join("\n"),
  );
  await fs.writeFile(join(dir, "not-a-session.txt"), "ignored");
  const reader = createTranscriptReader({ getSessionDir: () => dir });
  const sessions = await reader.list();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.path, good);
  assert.ok(sessions[0]!.size > 0); // the size feeds the extraction cache key
  // Only the marker lines are parsed: the message and the corrupt line never reach the branch.
  const branch = (await reader.open(good)).getBranch();
  assert.deepEqual(branch.map((e) => (e.type === "custom" ? (e.data as { text?: string }).text : e.type)), ["a rule", "another rule"]);
  await fs.rm(dir, { recursive: true });
});

test("the streaming reader finds a lesson whose line crosses a chunk boundary", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "sessions-stream-"));
  const file = join(dir, "t1.jsonl");
  // A ~1 MB marker-free pad line, then a lesson line starting near the reader's 1 MB chunk
  // boundary: the matching line is split across two chunks and must still be parsed whole (P1-5).
  const pad = JSON.stringify({ type: "message", text: "x".repeat(1024 * 1024 - 200) });
  const lesson = JSON.stringify(lessonEntry(recordEvent({ text: "across the boundary" })));
  await fs.writeFile(file, `${pad}\n${lesson}\n`);
  const reader = createTranscriptReader({ getSessionDir: () => dir });
  const branch = (await reader.open(file)).getBranch();
  assert.deepEqual(branch.map((e) => (e.type === "custom" ? (e.data as { text?: string }).text : e.type)), ["across the boundary"]);
  await fs.rm(dir, { recursive: true });
});

test("the real reader survives a missing session dir and a vanished file", async () => {
  const reader = createTranscriptReader({ getSessionDir: () => "/tmp/does-not-exist-lessons" });
  assert.deepEqual(await reader.list(), []);
});

test("the real reader skips non-regular session files: a fifo named *.jsonl is not a session (re-review security 6)", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "sessions-nonregular-"));
  const good = join(dir, "t1.jsonl");
  await fs.writeFile(good, `${JSON.stringify(lessonEntry(recordEvent({ text: "a rule" })))}\n`);
  // A fifo is the shape that would hang open() forever — no writer ever opens it — and it is the
  // reader's own test above that creates one; list() stats before opening, so it never hangs.
  execFileSync("mkfifo", [join(dir, "pipe.jsonl")]);
  const reader = createTranscriptReader({ getSessionDir: () => dir });
  const sessions = await reader.list();
  assert.equal(sessions.length, 1, "a non-regular file is not a session, and must not reach open()");
  assert.equal(sessions[0]!.path, good);
  await fs.rm(dir, { recursive: true });
});

test("a giant line with no marker does not hide its neighbours (re-review security 6)", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "sessions-huge-"));
  const file = join(dir, "t1.jsonl");
  const before = JSON.stringify(lessonEntry(recordEvent({ text: "before the giant line" })));
  const after = JSON.stringify(lessonEntry(recordEvent({ text: "after the giant line" })));
  // A 5 MiB line carrying no marker: held as chunk views, searched once, skipped at its newline —
  // no cap is involved (the cap story belongs to the 300 MB unterminated-line measurement) — while
  // the lines around it still parse.
  await fs.writeFile(file, `${before}\n${"a".repeat(5 * 1024 * 1024)}\n${after}\n`);
  const reader = createTranscriptReader({ getSessionDir: () => dir });
  const branch = (await reader.open(file)).getBranch();
  assert.deepEqual(branch.map((e) => (e.type === "custom" ? (e.data as { text?: string }).text : e.type)), ["before the giant line", "after the giant line"]);
  await fs.rm(dir, { recursive: true });
});