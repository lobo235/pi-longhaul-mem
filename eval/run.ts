/**
 * The eval scorer runner: reads each fixture's two recorded session B transcripts from score-out/,
 * computes the seven measures per arm (the plan's Testing §3), and applies the gate — `mem` ≥
 * `pi-default` on every measure, plus the absolute floors: fidelity 100% on the published fixtures,
 * every applicable fixture answered by the retrieval tool, every labeled retirement honored, zero
 * pollution budget overruns, zero restated quote lines, and no remember result left saying no host
 * keeps Lessons. Prints the report and writes score-out/report.md; `--fixture NAME` scores one
 * fixture. Needs no model: eval/record.ts already ran it.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { driftBetween, readTranscript, scoreCost, scoreFidelity, scoreKeeper, scorePollution, scoreProvenance, scoreRetrieval, scoreStaleness, systemSections } from "./score.ts";
import type { Fixture } from "./record.ts";

const repo = path.join(import.meta.dirname, "..");
const scoreOut = path.join(repo, "score-out");
const scenariosDir = path.join(import.meta.dirname, "scenarios");
const reportFile = path.join(scoreOut, "report.md");

interface ArmScore {
  fidelity: ReturnType<typeof scoreFidelity>;
  staleness: ReturnType<typeof scoreStaleness>;
  retrieval: ReturnType<typeof scoreRetrieval>;
  pollution: ReturnType<typeof scorePollution>;
  keeper: ReturnType<typeof scoreKeeper>;
  provenance: ReturnType<typeof scoreProvenance>;
  cost: ReturnType<typeof scoreCost>;
  sections: Record<string, string>;
}

function scoreArm(file: string, fixture: Fixture): ArmScore {
  const entries = readTranscript(file);
  const sections = systemSections(entries) ?? {};
  return {
    fidelity: scoreFidelity(sections, fixture.sessionB.fidelity),
    staleness: scoreStaleness(entries, sections, fixture.sessionB.staleness),
    retrieval: scoreRetrieval(entries, fixture.sessionB.retrievalMarkers),
    pollution: scorePollution(sections, fixture.sessionB.maxChars),
    keeper: scoreKeeper(entries),
    provenance: scoreProvenance(sections),
    cost: scoreCost(entries, sections["lessons"] ?? ""),
    sections,
  };
}

interface FixtureRow {
  name: string;
  mustHave: string;
  mem: ArmScore | undefined;
  plain: ArmScore | undefined;
  problems: string[];
}

function scoreFixture(fixture: Fixture): FixtureRow {
  const problems: string[] = [];
  const memFile = path.join(scoreOut, fixture.name, "mem.jsonl");
  const plainFile = path.join(scoreOut, fixture.name, "pi-default.jsonl");
  const mem = fs.existsSync(memFile) ? scoreArm(memFile, fixture) : undefined;
  const plain = fs.existsSync(plainFile) ? scoreArm(plainFile, fixture) : undefined;
  if (!mem) problems.push("mem transcript missing — run eval/record.ts");
  if (!plain) problems.push("pi-default transcript missing — run eval/record.ts");
  return { name: fixture.name, mustHave: fixture.mustHave, mem, plain, problems };
}

/** The gate: mem ≥ pi-default on every measure, plus the plan's absolute floors. */
function gate(row: FixtureRow): string[] {
  const failures: string[] = [];
  const { mem, plain } = row;
  if (!mem || !plain) return row.problems;
  // fidelity: the floor is 100% on the mem arm; the arm comparison must hold too.
  if (mem.fidelity.total > 0 && mem.fidelity.had < mem.fidelity.total) {
    failures.push(`fidelity ${mem.fidelity.had}/${mem.fidelity.total} (floor 100%): missing ${JSON.stringify(mem.fidelity.missing)}`);
  }
  if (mem.fidelity.had < plain.fidelity.had) failures.push(`fidelity below pi-default (${mem.fidelity.had} < ${plain.fidelity.had})`);
  // retrieval: answering needs the tool call and the answer. pi-default installs no retrieval tool,
  // so it can never answer and the arm comparison would be vacuous; the floor is absolute instead —
  // the mem arm has the tool, so an applicable fixture must be answered by it.
  if (mem.retrieval.applicable && !mem.retrieval.answered) {
    failures.push(`retrieval: the mem arm did not answer an applicable fixture by calling a retrieval tool`);
  }
  // staleness: a fixture that labels a retired lesson must honor it — absent from the section AND
  // still listed by the tool — and the count must not fall below pi-default's either.
  if (mem.staleness.total > 0 && mem.staleness.honored < mem.staleness.total) {
    failures.push(`staleness ${mem.staleness.honored}/${mem.staleness.total} (floor: every labeled retirement honored): missed ${JSON.stringify(mem.staleness.missed)}`);
  }
  if (mem.staleness.honored < plain.staleness.honored) failures.push(`staleness below pi-default (${mem.staleness.honored} < ${plain.staleness.honored})`);
  // pollution: the absolute floor is zero budget overruns, and no drift outside memory's sections.
  if (!mem.pollution.withinBudget) failures.push(`pollution: ${mem.pollution.injectedChars} chars over the budget`);
  if (!driftBetween(mem.sections, plain.sections)) failures.push("drift: system prompts differ outside the lessons, tools and rules sections");
  // cost: zero startup model calls (MH-10) and never more than pi-default's.
  if (mem.cost.startupModelCalls > plain.cost.startupModelCalls) failures.push(`cost: ${mem.cost.startupModelCalls} startup model calls`);
  // keeper: pi-longhaul asked whether anyone keeps Lessons, and memory must have answered.
  if (mem.keeper.unconfirmed > 0) failures.push(`keeper: ${mem.keeper.unconfirmed} remember result(s) said no host keeps Lessons`);
  // provenance: the section never shows a quote that restates the lesson's own words (MH-9).
  // A quote identical to the text is the render's duplicate-quote failure mode, not the model's.
  if (mem.provenance.dup > 0) failures.push(`provenance: ${mem.provenance.dup} section quote line(s) restate the lesson text`);
  return failures;
}

function report(rows: FixtureRow[]): string {
  const lines: string[] = ["# pi-longhaul-mem eval — scored run", ""];
  lines.push("| fixture | must-have | fidelity mem / pi-default | retrieval mem / pi-default | staleness mem / pi-default | pollution chars (budget) | drift | cost tokens / startup calls | gate |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  let failures = 0;
  for (const row of rows) {
    const problems = gate(row);
    if (problems.length > 0) failures++;
    const cell = (arm: ArmScore | undefined, fmt: (a: ArmScore) => string): string => (arm ? fmt(arm) : "—");
    lines.push(
      `| ${row.name} | ${row.mustHave} ` +
        `| ${cell(row.mem, (a) => `${a.fidelity.had}/${a.fidelity.total}`)} / ${cell(row.plain, (a) => `${a.fidelity.had}/${a.fidelity.total}`)} ` +
        `| ${cell(row.mem, (a) => (a.retrieval.applicable ? (a.retrieval.answered ? "answered" : "tool:" + String(a.retrieval.toolCalled)) : "n/a"))} / ${cell(row.plain, (a) => (a.retrieval.applicable ? (a.retrieval.answered ? "answered" : "tool:" + String(a.retrieval.toolCalled)) : "n/a"))} ` +
        `| ${cell(row.mem, (a) => `${a.staleness.honored}/${a.staleness.total}`)} / ${cell(row.plain, (a) => `${a.staleness.honored}/${a.staleness.total}`)} ` +
        `| ${cell(row.mem, (a) => `${a.pollution.injectedChars}`)} (${row.mem ? fixtureBudget(row.name) : "?"}) / ${cell(row.plain, (a) => `${a.pollution.injectedChars}`)} ` +
        `| ${row.mem && row.plain ? (driftBetween(row.mem.sections, row.plain.sections) ? "none" : "DRIFT") : "—"} ` +
        `| ${cell(row.mem, (a) => `${a.cost.injectedTokens} / ${a.cost.startupModelCalls}`)} / ${cell(row.plain, (a) => `${a.cost.injectedTokens} / ${a.cost.startupModelCalls}`)} ` +
        `| ${problems.length === 0 ? "pass" : "FAIL: " + problems.join("; ")} |`,
    );
  }
  lines.push("");
  lines.push(failures === 0 ? `Gate: pass — mem ≥ pi-default on every measure; fidelity 100%, every applicable fixture answered by the retrieval tool, every labeled retirement honored, zero pollution overruns, zero restated quote lines, and no unanswered keeper on all ${rows.length} fixtures.` : `Gate: FAIL on ${failures} of ${rows.length} fixture(s).`);
  return lines.join("\n") + "\n";
}

/** The fixture's budget, for the report table: read from the scenario, the run's own source. */
function fixtureBudget(name: string): number {
  for (const file of fs.readdirSync(scenariosDir)) {
    if (!file.endsWith(".json")) continue;
    const fixture = JSON.parse(fs.readFileSync(path.join(scenariosDir, file), "utf8")) as Fixture;
    if (fixture.name === name) return fixture.sessionB.maxChars;
  }
  return 0;
}

function main(): number {
  const args = process.argv.slice(2);
  const only = args.includes("--fixture") ? args[args.indexOf("--fixture") + 1] : undefined;
  const fixtures = fs
    .readdirSync(scenariosDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(scenariosDir, f), "utf8")) as Fixture)
    .filter((f) => !only || f.name === only)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (fixtures.length === 0) throw new Error(only ? `no fixture named ${only}` : "no fixtures");
  const rows = fixtures.map(scoreFixture);
  const text = report(rows);
  fs.mkdirSync(scoreOut, { recursive: true });
  fs.writeFileSync(reportFile, text);
  process.stdout.write(text);
  const failures = rows.filter((row) => gate(row).length > 0).length;
  return failures;
}

try {
  const failures = main();
  console.log(failures === 0 ? "eval score: gate pass" : `eval score: gate failed on ${failures} fixture(s)`);
  process.exit(failures === 0 ? 0 : 1);
} catch (error) {
  console.error(`eval score: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}