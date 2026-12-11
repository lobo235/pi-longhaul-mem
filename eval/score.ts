/**
 * The eval scorer: reads recorded pi transcripts and the fixture labels, and computes the five
 * measures per arm — fidelity, retrieval, staleness, pollution, cost (the plan's Testing §3).
 *
 * Everything here is a whole count or a char count; no measure uses a model as judge, and the
 * transcript is the only source: the system message entry's `sections` is what pi actually sent,
 * toolResult entries are what the model actually read, and usage is what the calls actually cost.
 * Nothing is re-rendered here — the recorded run is the evidence.
 */
import * as fs from "node:fs";

export interface Entry {
  type: string;
  customType?: string;
  data?: unknown;
  message?: {
    role?: string;
    content?: unknown;
    sections?: Record<string, string>;
    usage?: { input?: number; output?: number; totalTokens?: number };
    toolName?: string;
    toolCallId?: string;
    isError?: boolean;
    text?: string;
  };
}

/** Parse a pi transcript: one JSON entry per line, corrupt lines skipped like everywhere else. */
export function readTranscript(path: string): Entry[] {
  const out: Entry[] = [];
  for (const line of fs.readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as Entry);
    } catch {
      // a corrupt line: skip it, the rest still counts
    }
  }
  return out;
}

/** The system prompt pi recorded for the run: its `sections` map, or undefined without a system entry. */
export function systemSections(entries: readonly Entry[]): Record<string, string> | undefined {
  for (const entry of entries) {
    if (entry.type === "message" && entry.message?.role === "system" && entry.message.sections) {
      return entry.message.sections;
    }
  }
  return undefined;
}

export function lessonsText(sections: Record<string, string>): string {
  return sections["lessons"] ?? "";
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      const p = part as { type?: string; text?: string };
      if (p.type === "text" || p.type === "toolResult") return p.text ?? "";
      return "";
    })
    .join("\n");
}

/** toolResult entries for a tool, as text: what the model actually read back. */
function toolResults(entries: readonly Entry[], names: readonly string[]): string {
  return entries
    .filter((e) => e.type === "message" && e.message?.role === "toolResult" && names.includes(e.message.toolName ?? ""))
    .map((e) => messageText(e.message?.content))
    .join("\n");
}

function toolNames(entries: readonly Entry[]): Set<string> {
  const names = new Set<string>();
  for (const e of entries) {
    if (e.type !== "message" || e.message?.role !== "assistant") continue;
    const content = e.message.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const p = part as { type?: string; name?: string };
      if (p.type === "toolCall" && typeof p.name === "string") names.add(p.name);
    }
  }
  return names;
}

/** fidelity (MH-3, MH-9): every labeled marker present in the injected section, verbatim. */
export function scoreFidelity(
  sections: Record<string, string>,
  markers: readonly string[],
): { had: number; total: number; missing: string[] } {
  const text = lessonsText(sections);
  const missing = markers.filter((marker) => !text.includes(marker));
  return { had: markers.length - missing.length, total: markers.length, missing };
}

/**
 * staleness (MH-5, MH-6): a lifted lesson is honored when the prompt no longer injects it AND a
 * `lessons` tool result in the run still lists it. A lift the model never saw is not honored: the
 * use path is part of the measure (the fixture's question asks for the list, so the tool fires).
 */
export function scoreStaleness(
  entries: readonly Entry[],
  sections: Record<string, string>,
  markers: readonly string[],
): { honored: number; total: number; missed: string[] } {
  const prompt = lessonsText(sections);
  const listed = toolResults(entries, ["lessons"]);
  const missed = markers.filter((marker) => prompt.includes(marker) || !listed.includes(marker));
  return { honored: markers.length - missed.length, total: markers.length, missed };
}

/** retrieval (MH-4, MH-8): the model answered the fixture question by calling a retrieval tool. */
export function scoreRetrieval(
  entries: readonly Entry[],
  answerMarkers: readonly string[],
): { applicable: boolean; toolCalled: boolean; answered: boolean } {
  if (answerMarkers.length === 0) return { applicable: false, toolCalled: false, answered: false };
  const names = toolNames(entries);
  const toolCalled = names.has("lessons") || names.has("longhaul_recall");
  const answers = entries
    .filter((e) => e.type === "message" && e.message?.role === "assistant")
    .map((e) => messageText(e.message?.content));
  const answered = answers.some((text) => answerMarkers.every((marker) => text.includes(marker)));
  return { applicable: true, toolCalled, answered: toolCalled && answered };
}

/** pollution (MH-7): the injected section within its budget; the char count is the evidence. */
export function scorePollution(
  sections: Record<string, string>,
  maxChars: number,
): { withinBudget: boolean; injectedChars: number } {
  const injectedChars = lessonsText(sections).length;
  return { withinBudget: injectedChars <= maxChars, injectedChars };
}

/**
 * No drift: the two arms' system prompts differ only where memory is allowed to differ. The
 * `lessons` section is memory's own; `tools` and `rules` carry tool registrations and their
 * guidelines, and the mem arm installs two extensions where pi-default installs none, so those
 * sections differ by treatment, not by pollution. Anything else different (preamble, docs, cwd,
 * context files, skills) is pollution the measure must catch.
 */
export function driftBetween(mem: Record<string, string>, plain: Record<string, string>): boolean {
  const memoryOwned = new Set(["lessons", "tools", "rules"]);
  const keys = new Set([...Object.keys(mem), ...Object.keys(plain)]);
  for (const key of keys) {
    if (memoryOwned.has(key)) continue;
    if (mem[key] !== plain[key]) return false;
  }
  return true;
}

/**
 * provenance (MH-9): the section shows a lesson's quote on its own line only when the quote differs
 * from the lesson's words — a quote that restates the text doubles every rule. The transcript's own
 * section is the evidence: count the `  > "..."` lines, and how many restate the lesson line above
 * them. The floor is zero restatements; a quote that differs is shown, not counted against.
 */
export function scoreProvenance(sections: Record<string, string>): { quoted: number; dup: number } {
  const lines = lessonsText(sections).split("\n");
  let quoted = 0,
    dup = 0;
  for (const [i, line] of lines.entries()) {
    const quote = /^ {2}> "(.*)"$/u.exec(line);
    if (!quote) continue;
    quoted++;
    const lesson = /^- \[[^\]]*\] (.*)$/u.exec(lines[i - 1] ?? "");
    if (lesson && lesson[1] === quote[1]) dup++;
  }
  return { quoted, dup };
}

/**
 * keeper (the coexistence yield, D167): pi-longhaul asks its keepers before sending a Lesson, and
 * memory answers yes. An answer it never got is spoken aloud in the remember result — the sentence
 * is the transcript's own evidence, so the gate can count it instead of trusting the config.
 */
export function scoreKeeper(entries: readonly Entry[]): { unconfirmed: number } {
  const SENTENCE = "Nothing on this host said it keeps Lessons";
  let unconfirmed = 0;
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message?.role !== "toolResult" || entry.message.toolName !== "longhaul_remember") continue;
    const text = messageText(entry.message?.content);
    for (let at = text.indexOf(SENTENCE); at !== -1; at = text.indexOf(SENTENCE, at + SENTENCE.length)) unconfirmed++;
  }
  return { unconfirmed };
}

/** cost (MH-10, MH-12): injected tokens (chars/4, named as the estimate it is) and startup calls. */
export function scoreCost(entries: readonly Entry[], injectedText: string): {
  startupModelCalls: number;
  injectedChars: number;
  injectedTokens: number;
  sessionTokens: { input: number; output: number };
} {
  let startupModelCalls = 0;
  let sawUser = false;
  let input = 0;
  let output = 0;
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const role = entry.message?.role;
    if (role === "user") sawUser = true;
    if (role === "assistant") {
      if (!sawUser) startupModelCalls++;
      input += entry.message?.usage?.input ?? 0;
      output += entry.message?.usage?.output ?? 0;
    }
  }
  return {
    startupModelCalls,
    injectedChars: injectedText.length,
    injectedTokens: Math.ceil(injectedText.length / 4),
    sessionTokens: { input, output },
  };
}