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

export interface ScanResult {
  events: LessonEvent[];
}

/**
 * A line holding neither marker cannot be a lesson entry, so it is never parsed (P1-5): the
 * streaming reader's prefilter. A marker inside some other field's text still gets parsed, and the
 * scan's type check rejects it there.
 */
function pushMarkerEntry(entries: Entry[], line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!trimmed.includes(LESSON_ENTRY_TYPE)) return;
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

/** LESSONS.md text, or undefined when the file does not exist or is not this repository's text. */
export async function readLessonsFile(path: string, root: string): Promise<string | undefined> {
  if (!(await insideRoot(path, root))) return undefined;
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
          out.push({ path, modified: file.mtime, size: file.size });
        } catch {
          // vanished between readdir and stat: skip it
        }
      }
      return out;
    },
    open: async (path) => {
      // Stream in 1 MB chunks and parse only lines holding a marker (P1-5): a 1 GB transcript costs
      // chunk-sized reads, not the whole file in memory. The partial line a boundary splits is kept
      // and reassembled; a matching line across the boundary is still parsed whole.
      const entries: Entry[] = [];
      let rest = "";
      try {
        for await (const chunk of createReadStream(path, { encoding: "utf8", highWaterMark: 1024 * 1024 })) {
          const text = rest + (chunk as string);
          const cut = text.lastIndexOf("\n");
          if (cut === -1) {
            rest = text;
            continue;
          }
          rest = text.slice(cut + 1);
          for (const line of text.slice(0, cut).split("\n")) pushMarkerEntry(entries, line);
        }
        pushMarkerEntry(entries, rest); // the file's last line, when it has no trailing newline
      } catch {
        // unreadable, or vanished mid-stream: the lines that made it count, the rest does not
      }
      return { getBranch: () => entries };
    },
  };
}