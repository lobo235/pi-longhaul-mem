/**
 * The eval driver: records each fixture's session A with a real model and both extensions (the write
 * path), publishes the transcript to eval/sessions/, then runs session B once per arm — `mem` with
 * both extensions, `pi-default` with pi alone — from the same recorded store (the plan's Testing §3).
 *
 *   node eval/record.ts [--fixture NAME] [--record] [--keep] [--model MODEL_ID]
 *
 * Session A is recorded once and published; both arms then replay the same store, so the comparison
 * is policy, not data. Each arm's session B transcript lands in score-out/<fixture>/<arm>.jsonl for
 * eval/run.ts to score. pi runs headless with the smoke's hermetic flags, a fresh agent dir per arm,
 * and a deterministic /tmp project path so the transcripts carry no run-specific paths. Multi-turn
 * sessions drive pi over RPC (pi-longhaul's drive discipline: one prompt per turn, each waited out
 * to agent_settled; a turn quiet for IDLE_MS is aborted the way a user would press Esc).
 */
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";

import { parseSessionEntries } from "@earendil-works/pi-coding-agent";

const repo = path.join(import.meta.dirname, "..");
const scenariosDir = path.join(import.meta.dirname, "scenarios");
const sessionsDir = path.join(import.meta.dirname, "sessions");
const scoreOut = path.join(repo, "score-out");
const PASSED_ENV = ["PATH", "Path", "LANG", "LC_ALL", "TZ", "TMPDIR", "TEMP", "TMP"];
const TURN_TIMEOUT_MS = 300_000;
const IDLE_TIMEOUT_MS = 120_000;

export interface Fixture {
  name: string;
  mustHave: string;
  description: string;
  sessionA: { turns: string[]; lessonMarkers: string[] };
  sessionB: {
    question: string;
    fidelity: string[];
    staleness: string[];
    retrievalMarkers: string[];
    sectionMarkers: string[];
    maxChars: number;
  };
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

/** The eval model entry: the real provider's entry rebuilt under one provider id, key inlined. */
function modelEntry(modelId: string): { model: object; key: string; baseUrl: string } {
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent");
  const all = readJson<{ providers: Record<string, { baseUrl?: string; apiKey?: string; api?: string; authHeader?: boolean; compat?: object; models: object[] }> }>(
    path.join(agentDir, "models.json"),
  );
  for (const provider of Object.values(all.providers)) {
    const model = (provider.models ?? []).find((m) => (m as { id: string }).id === modelId);
    if (!model) continue;
    const raw = provider.apiKey ?? "none";
    const key = raw.startsWith("!cat ") ? fs.readFileSync(raw.slice(5).trim().replace("${HOME}", os.homedir()), "utf8").trim() : raw;
    return { model, key, baseUrl: provider.baseUrl ?? "" };
  }
  throw new Error(`no provider in ${agentDir}/models.json serves ${modelId}`);
}

/**
 * A fresh agent dir for one arm: the model entry with its real baseUrl, and (mem only) the two
 * config files `{ maxChars }` opts mem in at the fixture's budget and `longhaul.json` turns the peer's Lessons
 * on — off unless enabled — with per-session headroom for the pollution fixture's five writes.
 */
function writeAgentDir(agentDir: string, providerId: string, model: object, key: string, baseUrl: string, withExtensions: boolean, maxChars: number): void {
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const models = { providers: { [providerId]: { baseUrl, api: "openai-completions", apiKey: key, models: [model] } } };
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(models, null, 2));
  if (withExtensions) {
    fs.writeFileSync(path.join(agentDir, "pi-longhaul-mem.json"), JSON.stringify({ maxChars }) + "\n");
    fs.writeFileSync(path.join(agentDir, "longhaul.json"), JSON.stringify({ lessons: { enabled: true, perSession: 10 } }, null, 2) + "\n");
  }
}

function childEnv(root: string, agentDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  env.HOME = root;
  env.PI_CODING_AGENT_DIR = agentDir;
  return env;
}

function piCli(): string {
  const pkg = path.join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
  return path.join(pkg, (JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")) as { bin: { pi: string } }).bin.pi);
}

/** The package as npm would publish it, unpacked where an install puts it (the smoke's discipline). */
function unpackedPackage(root: string): string {
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", root], { cwd: repo, encoding: "utf8" }),
  ) as Array<{ filename: string }>;
  execFileSync("tar", ["-xzf", packed[0]!.filename], { cwd: root });
  const dir = path.join(root, "node_modules", "pi-longhaul-mem");
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.renameSync(path.join(root, "package"), dir);
  return dir;
}

function sessionFiles(agentDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile() && item.name.endsWith(".jsonl")) found.push(full);
    }
  };
  walk(path.join(agentDir, "sessions"));
  return found;
}

/**
 * One headless pi run over scripted turns. A single turn uses `-p` with stdin closed (the headless
 * signal the smoke proved); several turns drive `--mode rpc`, one prompt per turn, each waited out
 * to agent_settled. A turn quiet for IDLE_TIMEOUT_MS is aborted the way a user would press Esc and
 * the next turn runs; a turn still busy at TURN_TIMEOUT_MS fails the recording.
 */
function runPi(cwd: string, agentDir: string, env: NodeJS.ProcessEnv, extensions: string[], turns: string[], modelId: string): Promise<void> {
  let fail: (reason: unknown) => void = () => {};
  const args = [
    "--model", `eval/${modelId}`,
    "--agent-dir", agentDir,
    "-ne", "--no-mcp", "-ns", "-np", "-nc", "--offline",
    ...extensions.flatMap((dir) => ["-e", dir]),
  ];
  const child = spawn(process.execPath, [piCli(), ...(turns.length === 1 ? ["-p", turns[0]!] : ["--mode", "rpc"]), ...args], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d: Buffer) => { err += d; });
  const done = new Promise<void>((resolve, reject) => {
    fail = reject;
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`pi exited ${code}\nstderr: ${err.slice(-600)}`))));
  });
  if (turns.length === 1) {
    child.stdin.end();
    return done;
  }
  // RPC: pi-longhaul's drive discipline, inlined — prompt, wait out agent_settled, abort on silence.
  const events = readline.createInterface({ input: child.stdout });
  let waiter: ((event: { type?: string; id?: string; success?: boolean; error?: string }) => void) | undefined;
  events.on("line", (line) => {
    let event: { type?: string; id?: string; success?: boolean; error?: string };
    try { event = JSON.parse(line) as typeof event; } catch { return; }
    waiter?.(event);
  });
  const send = (command: object) => child.stdin.write(JSON.stringify(command) + "\n");
  void (async () => {
    try {
      for (const [index, message] of turns.entries()) {
        await new Promise<void>((resolve, reject) => {
          const overall = setTimeout(() => finish(new Error(`turn ${index + 1} did not settle in ${TURN_TIMEOUT_MS / 1000} s`)), TURN_TIMEOUT_MS);
          let idle: NodeJS.Timeout;
          const onIdle = () => {
            send({ id: `a${index}`, type: "abort" });
            idle = setTimeout(() => finish(new Error(`turn ${index + 1} did not settle after an abort`)), IDLE_TIMEOUT_MS);
          };
          const finish = (error?: Error) => {
            clearTimeout(overall);
            clearTimeout(idle);
            waiter = undefined;
            if (error) reject(error);
            else resolve();
          };
          idle = setTimeout(onIdle, IDLE_TIMEOUT_MS);
          waiter = (event) => {
            clearTimeout(idle);
            idle = setTimeout(onIdle, IDLE_TIMEOUT_MS);
            if (event.type === "response" && event.id === `t${index}` && event.success === false) finish(new Error(`turn ${index + 1} rejected: ${event.error}`));
            if (event.type === "agent_settled") finish();
          };
          send({ id: `t${index}`, type: "prompt", message });
        });
      }
      events.close();
      child.stdin.end();
    } catch (error) {
      child.kill();
      fail(error);
    }
  })();
  return done;
}

/** The recorded lesson entries of a transcript: every `compaction-state.lesson` entry's data. */
function lessonEntries(transcript: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  // pi's own parser: it skips blank and corrupt lines the same way the hand-rolled loop did.
  for (const entry of parseSessionEntries(fs.readFileSync(transcript, "utf8"))) {
    if (entry.type === "custom" && entry.customType === "compaction-state.lesson" && entry.data)
      out.push(entry.data as Record<string, unknown>);
  }
  return out;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const only = args.includes("--fixture") ? args[args.indexOf("--fixture") + 1] : undefined;
  const forceRecord = args.includes("--record");
  // The operator's Pi provider role name (ADR-0040): callers name a role, never a model. The old
  // model-name alias is gone from the agent dir's models.json, so it can no longer serve as default.
  const modelId = args.includes("--model") ? args[args.indexOf("--model") + 1] : "homelab-ai";
  const fixtures = fs
    .readdirSync(scenariosDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson<Fixture>(path.join(scenariosDir, f)))
    .filter((f) => !only || f.name === only);
  if (fixtures.length === 0) throw new Error(only ? `no fixture named ${only}` : "no fixtures");

  const { model, key, baseUrl } = modelEntry(modelId);
  let failures = 0;

  for (const fixture of fixtures) {
    const started = Date.now();
    // The published transcripts bake their cwd in (`/tmp/pi-mem-eval-<fixture>/project`) and the
    // projection filters events by exact cwd, so this path must not drift with TMPDIR or every
    // recorded event is filtered out of the replay. os.tmpdir() is the drift; /tmp is the contract.
    const root = path.join("/tmp", `pi-mem-eval-${fixture.name}`);
    fs.rmSync(root, { recursive: true, force: true }); // deterministic path: fresh every run
    const cwd = path.join(root, "project");
    fs.mkdirSync(cwd, { recursive: true });
    const memAgent = path.join(root, "agent");
    const defaultAgent = path.join(root, "agent-default");
    writeAgentDir(memAgent, "eval", model, key, baseUrl, true, fixture.sessionB.maxChars);
    writeAgentDir(defaultAgent, "eval", model, key, baseUrl, false, fixture.sessionB.maxChars);
    const extensions = [path.join(repo, "node_modules", "pi-longhaul"), unpackedPackage(root)];
    const log = (line: string) => process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${fixture.name}: ${line}\n`);

    try {
      // Session A: record once, publish; both arms replay the same store.
      const published = path.join(sessionsDir, `${fixture.name}.jsonl`);
      let sessionATranscript: string;
      if (fs.existsSync(published) && !forceRecord) {
        sessionATranscript = published;
        log("session A: published copy reused");
        // The arms replay the store: the published transcript must sit where session B's scan
        // reads it — the mem arm's own session directory for this cwd (pi's encoded layout).
        const sessionDir = path.join(memAgent, "sessions", `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.copyFileSync(published, path.join(sessionDir, path.basename(published)));
      } else {
        await runPi(cwd, memAgent, childEnv(root, memAgent), extensions, fixture.sessionA.turns, modelId);
        const found = sessionFiles(memAgent);
        if (found.length !== 1) throw new Error(`session A: expected one transcript, found ${found.length}`);
        sessionATranscript = found[0]!;
        const entries = lessonEntries(sessionATranscript);
        const joined = JSON.stringify(entries);
        const missing = fixture.sessionA.lessonMarkers.filter((marker) => !joined.includes(marker));
        if (missing.length > 0) throw new Error(`session A recorded no lesson holding ${JSON.stringify(missing)} (${entries.length} lesson entries)`);
        fs.mkdirSync(sessionsDir, { recursive: true });
        fs.copyFileSync(sessionATranscript, published);
        log(`session A: recorded, ${entries.length} lesson entries, published`);
      }

      // Session B per arm, from the same store.
      const arms: Array<["mem" | "pi-default", string, string[]]> = [
        ["mem", memAgent, extensions],
        ["pi-default", defaultAgent, []],
      ];
      for (const [arm, agentDir, armExtensions] of arms) {
        if (arm === "pi-default") {
          // The recorded store goes into the default arm's session layout too: same store, no extensions.
          fs.cpSync(path.join(memAgent, "sessions"), path.join(defaultAgent, "sessions"), { recursive: true });
        }
        const before = new Set(sessionFiles(agentDir));
        await runPi(cwd, agentDir, childEnv(root, agentDir), armExtensions, [fixture.sessionB.question], modelId);
        const fresh = sessionFiles(agentDir).filter((f) => !before.has(f));
        if (fresh.length !== 1) throw new Error(`session B (${arm}): expected one new transcript, found ${fresh.length}`);
        fs.mkdirSync(path.join(scoreOut, fixture.name), { recursive: true });
        fs.copyFileSync(fresh[0]!, path.join(scoreOut, fixture.name, `${arm}.jsonl`));
      }
      log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (error) {
      failures++;
      log(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!args.includes("--keep")) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  return failures;
}

main().then(
  (failures) => {
    console.log(failures === 0 ? "eval record: all fixtures recorded" : `eval record: ${failures} fixture(s) failed`);
    process.exit(failures === 0 ? 0 : 1);
  },
  (error: unknown) => {
    console.error(`eval record: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);