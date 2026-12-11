/**
 * The opt-in surface (architecture §Config): `~/.pi/agent/pi-longhaul-mem.json` is the switch —
 * its presence opts in — and the project's `.pi-longhaul-mem.json` only narrows what the user
 * file already allows (D32): a lower budget or a quieter level applies, a raise is ignored with
 * a warning. First key wins per field — a shallow merge, one less thing to explain. A broken
 * file degrades to defaults plus a warning; it never blocks a session start (pi-longhaul's
 * default-deny discipline). With no user file anywhere, level is "off": installing the extension
 * changes nothing until the user opts in (ADR-0003).
 */
import { readBoundedTextSync } from "./bounded-read.ts";
import { join, resolve, sep } from "node:path";

export type InjectionLevel = "off" | "minimal" | "full";

export interface MemConfig {
  level: InjectionLevel;
  maxChars: number;
  perLessonChars: number;
  lessonsFile: string;
  warnings: string[];
}

export interface LoadOptions {
  cwd: string;
  homeDir: string;
  /**
   * pi's agent dir (its getAgentDir(), which honors PI_CODING_AGENT_DIR). When present the user
   * config lives there — next to longhaul.json — instead of homeDir/.pi/agent. The wiring passes
   * it; tests and the documented default location need not.
   */
  agentDir?: string;
  /** The file's text, or undefined when absent or unreadable. Injectable so tests need no temp dirs. */
  readFile?: (path: string) => string | undefined;
  /** Environment for the per-folder off switch (PI_LONGHAUL_MEM). Defaults to process.env. */
  env?: Record<string, string | undefined>;
}

const LEVELS: readonly InjectionLevel[] = ["off", "minimal", "full"];
const LEVEL_RANK: Record<InjectionLevel, number> = { off: 0, minimal: 1, full: 2 };
const DEFAULT_MAX_CHARS = 2000; // about 500 tokens (architecture §Injection)
const DEFAULT_PER_LESSON_CHARS = 400;
const DEFAULT_LESSONS_FILE = "LESSONS.md";

interface ParsedFile {
  level?: InjectionLevel;
  maxChars?: number;
  perLessonChars?: number;
  lessonsFile?: string;
  offFolders?: string[];
}

/** The fields of one file, with a warning for each invalid value. Never throws. */
function parseFile(text: string, path: string, warnings: string[]): ParsedFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    warnings.push(`could not parse ${path} as JSON (${(error as Error).message}); ignoring its settings`);
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    warnings.push(`could not parse ${path} as JSON (not an object); ignoring its settings`);
    return {};
  }
  const record = parsed as Record<string, unknown>;
  const out: ParsedFile = {};
  const level = record.level;
  if (level !== undefined) {
    if (typeof level === "string" && (LEVELS as readonly string[]).includes(level)) out.level = level as InjectionLevel;
    else warnings.push(`invalid "level" value ${JSON.stringify(level)} in ${path}; expected "off", "minimal" or "full"`);
  }
  for (const key of ["maxChars", "perLessonChars"] as const) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) out[key] = value;
    else warnings.push(`invalid "${key}" value ${JSON.stringify(value)} in ${path}; expected a positive integer`);
  }
  const lessonsFile = record.lessonsFile;
  if (lessonsFile !== undefined) {
    if (typeof lessonsFile === "string" && lessonsFile.trim().length > 0) out.lessonsFile = lessonsFile;
    else warnings.push(`invalid "lessonsFile" value ${JSON.stringify(lessonsFile)} in ${path}; expected a non-empty string`);
  }
  const offFolders = record.offFolders;
  if (offFolders !== undefined) {
    if (Array.isArray(offFolders) && offFolders.every((folder) => typeof folder === "string" && folder.trim().length > 0))
      out.offFolders = offFolders as string[];
    else warnings.push(`invalid "offFolders" value ${JSON.stringify(offFolders)} in ${path}; expected an array of non-empty folder paths`);
  }
  return out;
}

/** A lessonsFile resolves against the project and must stay inside it: the file is repository text. */
function insideRepo(cwd: string, lessonsFile: string): boolean {
  // Compare resolved-vs-resolved: on Windows resolve() prefixes a drive onto a POSIX-style
  // cwd, so a raw prefix check against cwd itself misses there.
  const root = resolve(cwd);
  const resolved = resolve(cwd, lessonsFile);
  return resolved === root || resolved.startsWith(root + sep) || resolved.startsWith(root + "/");
}

export function loadMemConfig(options: LoadOptions): MemConfig {
  const readFile =
    options.readFile ??
    ((path: string) => {
      // Bounded (P1-7): a device, a fifo, a symlink out, or an over-cap file reads as absent.
      return readBoundedTextSync(path);
    });
  const warnings: string[] = [];
  const agentRoot = options.agentDir ?? join(options.homeDir, ".pi", "agent");
  const userPath = join(agentRoot, "pi-longhaul-mem.json");
  const projectPath = join(options.cwd, ".pi-longhaul-mem.json");

  // The user file is the switch: its presence opts in, and its valid fields set the envelope.
  const userText = readFile(userPath);
  const configured = userText !== undefined;
  const user = userText === undefined ? {} : parseFile(userText, userPath, warnings);

  const values = {
    level: user.level,
    maxChars: user.maxChars,
    perLessonChars: user.perLessonChars,
    lessonsFile: user.lessonsFile,
  };

  // The project file only narrows (D32). With no user file there is nothing to narrow: it is
  // skipped whole, so a project file alone never opts a session in.
  if (configured) {
    const projectText = readFile(projectPath);
    if (projectText !== undefined) {
      const project = parseFile(projectText, projectPath, warnings);
      // Level and budgets: a narrower value applies, an equal one is a no-op, a raise is
      // ignored with a warning — the project file tightens the envelope, it never widens it.
      if (project.level !== undefined) {
        const base = values.level ?? "full";
        if (LEVEL_RANK[project.level] < LEVEL_RANK[base]) values.level = project.level;
        else if (project.level !== base) warnings.push(`"level" ${JSON.stringify(project.level)} in ${projectPath} does not narrow ${JSON.stringify(base)}; keeping ${JSON.stringify(base)}`);
      }
      for (const key of ["maxChars", "perLessonChars"] as const) {
        const value = project[key];
        if (value === undefined) continue;
        const base = values[key] ?? (key === "maxChars" ? DEFAULT_MAX_CHARS : DEFAULT_PER_LESSON_CHARS);
        if (value < base) values[key] = value;
        else if (value !== base) warnings.push(`"${key}" ${value} in ${projectPath} does not narrow ${base}; keeping ${base}`);
      }
      // lessonsFile is a pointer, not an envelope: the project file names this repo's file.
      if (project.lessonsFile !== undefined) values.lessonsFile = project.lessonsFile;
    }
  }

  const lessonsFile = values.lessonsFile ?? DEFAULT_LESSONS_FILE;
  if (!insideRepo(options.cwd, lessonsFile)) {
    warnings.push(`"lessonsFile" ${JSON.stringify(lessonsFile)} resolves outside ${options.cwd}; using ${DEFAULT_LESSONS_FILE}`);
    values.lessonsFile = DEFAULT_LESSONS_FILE;
  }

  // Per-folder off switches (review item 12): PI_LONGHAUL_MEM=off for the exported folder, or an
  // exact-match offFolders entry in the user file. Either wins over every level — off means off.
  const env = options.env ?? process.env;
  const envOff = env.PI_LONGHAUL_MEM === "off";
  if (env.PI_LONGHAUL_MEM !== undefined && !envOff)
    warnings.push(`invalid PI_LONGHAUL_MEM value ${JSON.stringify(env.PI_LONGHAUL_MEM)}; only "off" is recognised, ignoring it`);
  const folderOff = (user.offFolders ?? []).some((folder) => resolve(options.cwd, folder) === resolve(options.cwd));

  return {
    // Unconfigured is "off" (ADR-0003); any user file opts in, and the opted-in default is "full".
    level: envOff || folderOff ? "off" : values.level ?? (configured ? "full" : "off"),
    maxChars: values.maxChars ?? DEFAULT_MAX_CHARS,
    perLessonChars: values.perLessonChars ?? DEFAULT_PER_LESSON_CHARS,
    lessonsFile: values.lessonsFile ?? DEFAULT_LESSONS_FILE,
    warnings,
  };
}