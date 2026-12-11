import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { isLessonEvent, LESSON_ENTRY_TYPE, type LessonEvent } from "./bus.ts";
import { insideRoot, readBoundedTextSync } from "./bounded-read.ts";

/**
 * The cross-session read: sessions store every entry as one JSONL transcript, so a lesson a
 * previous session recorded is sitting in an earlier session's file, and the only way a later
 * session sees it is to read those files. pi owns the session directory layout; we only ask it
 * for the list and open each file it names.
 *
 * The surface is structural (list + open), which keeps it testable without a real
 * SessionManager and lets the smoke harness pass a fake.
 */

export interface TranscriptSession {
  path: string;
  modified: Date;
  /** File size in bytes: part of the extraction cache key (P1-6). */
  size: number;
}

export interface TranscriptReader {
  list(): Promise<TranscriptSession[]>;
  open(path: string): Promise<{ getBranch(): Entry[] }>;
}

/** One transcript line as parsed: pi stores lessons as `appendEntry` custom entries. */
export interface Entry {
  type: string;
  customType?: string;
  data?: unknown;
}

// The prefilter's markers, as bytes: a marker is LESSON_ENTRY_TYPE and a line break is LF. Both are
// searched in raw bytes so a line is decoded only when it can still be a lesson entry (item 6).
const MARKER = Buffer.from(LESSON_ENTRY_TYPE); // a Buffer, so indexOf takes (value, start, end)
const NEWLINE = Buffer.from("\n");

export interface ScanResult {
  events: LessonEvent[];
}

/**
 * A line holding neither marker cannot be a lesson entry, so it is never parsed (P1-5): the
 * streaming reader's prefilter. A marker inside some other field's text still gets parsed, and the
 * scan's type check rejects it there.
 */
function pushMarkerEntry(entries: Entry[], buf: Buffer, start: number, end: number): void {
  // The marker test is an indexOf over bytes, so a line is decoded only when it holds one: on a
  // large folder that is the whole cost of the scan (item 6). subarray is a view, not a copy.
  if (buf.subarray(start, end).indexOf(MARKER) === -1) return;
  const trimmed = buf.toString("utf8", start, end).trim();
  if (!trimmed) return;
  try {
    entries.push(JSON.parse(trimmed) as Entry);
  } catch {
    // a corrupt line: skip it, the rest of the file still counts
  }
}

/**
 * Read earlier sessions of this cwd, newest first, with no count or age cap: a lesson recorded in
 * session 52 is still a lesson (F6b). The reader streams and parses only marker lines, and the
 * per-file extraction cache makes a warm start cheap (P1-5/P1-6). A session that fails to open, or
 * an entry whose data is not a valid event, is skipped: a corrupt transcript must not take the
 * session down with it.
 */
export async function scanTranscripts(reader: TranscriptReader): Promise<ScanResult> {
  const events: LessonEvent[] = [];

  let sessions: TranscriptSession[];
  try {
    sessions = await reader.list();
  } catch {
    return { events }; // no session dir yet, or unreadable: nothing to scan
  }

  const fresh = sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());

  for (const session of fresh) {
    const key = `${session.path}:${session.size}:${session.modified.getTime()}`;
    let extraction = extractions.get(key);
    if (!extraction) {
      extraction = await extractFile(reader, session.path);
      extractions.set(key, extraction);
    }
    events.push(...extraction.events);
  }

  return { events };
}

/** One transcript's extracted facts. Re-derivable from the file itself, so the cache is not a
 * second store (ADR-0001); keyed by path+size+mtime, a warm start skips the parse (P1-6). */
interface Extraction {
  events: LessonEvent[];
}

const extractions = new Map<string, Extraction>();

async function extractFile(reader: TranscriptReader, path: string): Promise<Extraction> {
  let branch: Entry[];
  try {
    branch = (await reader.open(path)).getBranch();
  } catch {
    return { events: [] }; // corrupt or unreadable transcript: skip it
  }
  const events: LessonEvent[] = [];
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== LESSON_ENTRY_TYPE) continue;
    if (!isLessonEvent(entry.data)) continue;
    events.push(entry.data);
  }
  return { events };
}

/** LESSONS.md text, or undefined when the file does not exist, is not this repository's text, or
 *  resolves inside .git/ (the repository's file, not the project's). */
export async function readLessonsFile(path: string, root: string): Promise<string | undefined> {
  if ((await insideRoot(path, root)) !== "inside") return undefined;
  return readBoundedTextSync(path);
}

/** The surface of SessionManager the real reader needs. */
export interface SessionDirSource {
  getSessionDir(): string;
}

/**
 * The real reader: pi's session directory holds one JSONL per session of this cwd, so
 * list() is a readdir of that directory and open() parses its lines. A corrupt line is
 * skipped, never fatal — the same posture as the scan itself.
 */
export function createTranscriptReader(sessionManager: SessionDirSource): TranscriptReader {
  return {
    list: async () => {
      let names: string[];
      try {
        names = await readdir(sessionManager.getSessionDir());
      } catch {
        return []; // no session dir yet: nothing to scan
      }
      const out: TranscriptSession[] = [];
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const path = join(sessionManager.getSessionDir(), name);
        try {
          const file = await stat(path);
          // A directory or a fifo named *.jsonl is not a session: open() would hang on a fifo
          // forever — no writer ever opens it (re-review 6).
          if (!file.isFile()) continue;
          out.push({ path, modified: file.mtime, size: file.size });
        } catch {
          // vanished between readdir and stat: skip it
        }
      }
      return out;
    },
    open: async (path) => {
      // Stream in 1 MB chunks and parse only lines holding a marker (P1-5, item 6): the file is
      // scanned as bytes and a line is decoded only when the marker is in it. The unfinished line
      // stays a list of chunk views — each chunk is searched once, from its own start — so a line
      // with no newline costs one join at its end, not a quadratic concat (re-review 6/9: one
      // 300 MB line measured 17.6 s before, 0.23 s after). A marker or a multi-byte character
      // split across chunks is still found whole: the line is joined before it is parsed.
      const entries: Entry[] = [];
      let pending: Buffer[] = []; // the unfinished line's bytes: chunk views, no copy per chunk
      try {
        for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
          const buf = chunk as Buffer;
          let lineStart = 0;
          let newline = buf.indexOf(NEWLINE);
          while (newline !== -1) {
            if (pending.length > 0) {
              // The line began in an earlier chunk: join it once, now that it is complete.
              const line = Buffer.concat([...pending, buf.subarray(lineStart, newline)]);
              pushMarkerEntry(entries, line, 0, line.length);
              pending = [];
            } else {
              pushMarkerEntry(entries, buf, lineStart, newline);
            }
            lineStart = newline + 1;
            newline = buf.indexOf(NEWLINE, lineStart);
          }
          if (lineStart < buf.length) pending.push(buf.subarray(lineStart)); // the unfinished tail: a view, not a copy
        }
        // The file's last line, when it has no trailing newline: one join, parsed whole.
        if (pending.length > 0) {
          const line = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
          pushMarkerEntry(entries, line, 0, line.length);
        }
      } catch {
        // unreadable, or vanished mid-stream: the lines that made it count, the rest does not
      }
      return { getBranch: () => entries };
    },
  };
}