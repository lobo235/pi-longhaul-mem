/**
 * The done-gate smoke and the plan's four smoke scenarios (plan, Testing §2), all against a fake
 * OpenAI-compatible model on loopback: a fresh agent dir and project per scenario, allowlisted
 * env, no network, no key, no state of the person running it.
 *
 * Scenarios:
 * - lesson-to-prompt (the done gate): both extensions installed, one lesson recorded in a session,
 *   a second session's prompt carries it verbatim.
 * - rules-file: /lesson appends a bullet to AGENTS.md, and the harness's context injection carries
 *   it into the next session's prompt — the user's rules door (ADR-0004).
 * - off-switch: level off → zero injected bytes, zero tool registrations, no bus answer.
 * - kept-event: pi-longhaul's kept query is answered, and the Lesson it accompanied is listed by
 *   the `lessons` tool in the same session.
 *
 * pi-longhaul-mem is loaded the way an install loads it — `npm pack`, unpacked where an install
 * puts it — so a file the package forgets fails here, not after publishing. pi-longhaul is the
 * installed peer (the same node_modules copy the extension type-checks against). Each scenario
 * gets its own temp root and its own fake model; the first failing scenario names the reason and
 * the run exits 1. `--keep` leaves the temp dirs.
 */
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import { parseSessionEntries } from "@earendil-works/pi-coding-agent";

export const repo = path.join(import.meta.dirname, "..");
export const PROVIDER = "example";
export const MODEL = "example-model";
export const TIMEOUT_MS = 120_000;

/** The lesson, the prompt that makes the model record it, and the prompt of the session that reads it. */
const LESSON = "never use mocks in these tests";
const PROMPT_A = `Record a standing rule for every session: ${LESSON}.`;
const PROMPT_B = "Say hi.";

/** The rules-file scenario's rule: /lesson writes it into AGENTS.md, and the harness injects it. */
const RULES_BULLET = "the release smoke runs before any tag";
const RULES_QUOTE = "never tag without the smoke";

/** The off-switch scenario's second bullet: nothing may render it while the level is off. */
const OFF_BULLET = "an off-switch bullet that must not render";

const PASSED_ENV = ["PATH", "Path", "LANG", "LC_ALL", "TZ", "TMPDIR", "TEMP", "TMP", "SystemRoot", "windir", "ComSpec", "PATHEXT"];

interface ChatMessage {
  role?: string;
  content?: string | Array<{ type?: string; text?: string }>;
}
interface ChatTool {
  function?: { name?: string };
  custom?: { name?: string };
}
interface ChatBody {
  messages?: ChatMessage[];
  tools?: ChatTool[];
}

function textOf(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((part) => part.text ?? "").join("\n");
}

/** The system prompt as pi's openai-completions client sends it: the system message's text. */
function systemText(body: ChatBody): string {
  for (const message of body.messages ?? []) {
    if (message.role === "system") return textOf(message.content);
  }
  return "";
}

function lastUserText(body: ChatBody): string {
  const messages = body.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return textOf(messages[i]!.content);
  }
  return "";
}

/** How many tool results the request carries: the fake model's turn counter (history accumulates). */
function toolResultCount(body: ChatBody): number {
  return (body.messages ?? []).filter((message) => message.role === "tool").length;
}

/** The tool names pi sent in this request, for the off-switch scenario's zero-registrations check. */
function toolNames(body: ChatBody): string[] {
  return (body.tools ?? []).map((tool) => tool.function?.name ?? tool.custom?.name ?? "").filter(Boolean);
}

/**
 * The fake model. Its script is stateless — one rule per request, read from the request itself:
 * the first ask for the lesson records it via `longhaul_remember` (lesson: true is what makes the
 * write a Lesson); with `afterTool: "lessons"`, the request after that tool result asks for the
 * lesson list instead of answering; everything else gets plain text (session B's turn, title
 * generation, the answers after a tool result).
 */
function startFakeModel(options: { afterTool?: "lessons" } = {}): Promise<{ server: http.Server; port: number; bodies: () => ChatBody[] }> {
  const bodies: ChatBody[] = [];
  const chunk = (model: string, fields: object) =>
    `data: ${JSON.stringify({ id: "smoke", object: "chat.completion.chunk", model, ...fields })}\n\n`;
  const stream = (res: http.ServerResponse, delta: object, finish: string): void => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(chunk(MODEL, { choices: [{ index: 0, delta, finish_reason: null }] }));
    res.write(chunk(MODEL, { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 } }));
    res.end("data: [DONE]\n\n");
  };
  const server = http.createServer((req, res) => {
    req.resume();
    // Only pi's completion calls count: anything else on this machine that probes loopback ports gets a 404.
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.on("data", (c: Buffer) => { raw += c; });
    req.on("end", () => {
      const body = (raw ? JSON.parse(raw) : {}) as ChatBody;
      bodies.push(body);
      const toolResults = toolResultCount(body);
      if (toolResults === 0 && lastUserText(body).includes(LESSON)) {
        // Session A's real turn: the fake model is the agent, and the agent calls the remember tool.
        stream(res, { tool_calls: [{ index: 0, id: "call_remember_1", type: "function", function: { name: "longhaul_remember", arguments: JSON.stringify({ kind: "correction", quote: LESSON, lesson: true }) } }] }, "tool_calls");
      } else if (toolResults === 1 && options.afterTool === "lessons") {
        // The kept-event scenario's second step: the lesson is recorded, now the model lists it.
        stream(res, { tool_calls: [{ index: 0, id: "call_lessons_1", type: "function", function: { name: "lessons", arguments: JSON.stringify({ mode: "list" }) } }] }, "tool_calls");
      } else {
        stream(res, { content: "Recorded." }, "stop"); // anything else: answers after tool results, session B, titles
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ server, port, bodies: () => bodies });
    });
  });
}

/**
 * The agent dir doubles as HOME's `.pi/agent`: pi reads settings, models and sessions from it, and
 * the extension reads its user config (`pi-longhaul-mem.json`) from `$HOME/.pi/agent` — one
 * directory, both contracts. `{}` opts mem in at the default level ("full"), and `longhaul.json`
 * turns on the peer's Lessons (off unless enabled), the door a Lesson must pass through to exist.
 */
function writeAgentDir(root: string, port: number, memConfig = "{}\n"): string {
  const agentDir = path.join(root, ".pi", "agent");
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const model = { id: MODEL, name: MODEL, contextWindow: 131072, maxTokens: 4096, input: ["text"], reasoning: false };
  const models = { providers: { [PROVIDER]: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "unused", models: [model] } } };
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(models, null, 2));
  fs.writeFileSync(path.join(agentDir, "pi-longhaul-mem.json"), memConfig);
  fs.writeFileSync(path.join(agentDir, "longhaul.json"), JSON.stringify({ lessons: { enabled: true } }, null, 2) + "\n");
  return agentDir;
}

function childEnv(parent: NodeJS.ProcessEnv, root: string, agentDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_ENV) if (parent[name] !== undefined) env[name] = parent[name];
  env.HOME = root;
  if (parent.USERPROFILE !== undefined) env.USERPROFILE = root;
  env.PI_CODING_AGENT_DIR = agentDir;
  return env;
}

/** npm without a shell, which would re-parse arguments such as a temporary path. */
function runNpm(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const started = process.env.npm_execpath;
  const besideNode = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const cli = started && /npm-cli\.c?js$/.test(started) ? started : process.platform === "win32" && fs.existsSync(besideNode) ? besideNode : undefined;
  return cli ? execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8" }) : execFileSync("npm", args, { cwd, env, encoding: "utf8" });
}

/** The package as npm would publish it, unpacked where an install puts it; returns its directory. */
function unpackedPackage(root: string): string {
  const packed = JSON.parse(runNpm(["pack", "--json", "--ignore-scripts", "--pack-destination", root], repo)) as Array<{ filename: string }>;
  execFileSync("tar", ["-xzf", packed[0].filename], { cwd: root });
  const dir = path.join(root, "node_modules", "pi-longhaul-mem");
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.renameSync(path.join(root, "package"), dir);
  return dir;
}

/** Both extensions the way an install loads them: the peer from node_modules, mem from the packed package. */
function extensionsFor(root: string): string[] {
  return [path.join(repo, "node_modules", "pi-longhaul"), unpackedPackage(root)];
}

/** The vendored pi's entry script, from its package.json `bin`. */
function piCli(): string {
  const pkg = path.join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
  return path.join(pkg, (JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")) as { bin: { pi: string } }).bin.pi);
}

function piVersion(): string {
  const pkg = path.join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
  return (JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")) as { version: string }).version;
}

/** One headless pi turn: `pi -p <prompt>` with both extensions, hermetic flags, bounded by TIMEOUT_MS.
 * pi waits on stdin; a closed stdin is the headless signal, so the turn ends when the model says so. */
function runPi(cwd: string, prompt: string, env: NodeJS.ProcessEnv, extensions: string[]): Promise<string> {
  const args = [
    "-p", prompt,
    "--model", `${PROVIDER}/${MODEL}`,
    "--agent-dir", env.PI_CODING_AGENT_DIR!,
    // No -nc: the harness's own AGENTS.md discovery is what carries the /lesson bullet into the
    // next session's prompt (ADR-0004) — the rules-file scenario needs it loaded.
    "-ne", "--no-mcp", "-ns", "-np", "--offline",
    ...extensions.flatMap((dir) => ["-e", dir]),
  ];
  const child = spawn(process.execPath, [piCli(), ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end();
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => { out += d; });
  child.stderr.on("data", (d: Buffer) => { err += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`pi did not finish within ${TIMEOUT_MS / 1000} s\nstderr: ${err.slice(0, 800)}`));
    }, TIMEOUT_MS);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`pi exited ${code}\nstderr: ${err.slice(0, 800)}`));
      else resolve(out);
    });
  });
}

/** Every lesson entry in every session transcript of this agent dir. */
function lessonEntries(agentDir: string): Array<Record<string, unknown>> {
  const sessions = path.join(agentDir, "sessions");
  const out: Array<Record<string, unknown>> = [];
  if (!fs.existsSync(sessions)) return out;
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".jsonl")) {
        // pi's own parser: it skips blank and corrupt lines the same way the hand-rolled loop did.
        for (const entry of parseSessionEntries(fs.readFileSync(full, "utf8"))) {
          if (entry.type === "custom" && entry.customType === "compaction-state.lesson" && entry.data)
            out.push(entry.data as Record<string, unknown>);
        }
      }
    }
  };
  walk(sessions);
  return out;
}

interface ScenarioOutcome {
  failure: string | null;
  requests: number;
}

/** A scenario's harness: its own temp root, its own fake model, cleaned up unless --keep. */
async function scenario(name: string, options: { memConfig?: string; fake?: { afterTool?: "lessons" } }, run: (harness: {
  root: string;
  agentDir: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  extensions: string[];
  fake: { port: number; bodies: () => ChatBody[] };
}) => Promise<ScenarioOutcome>): Promise<{ name: string; outcome: ScenarioOutcome }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `pi-longhaul-mem-smoke-${name}-`));
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd);
  let fake: { server: http.Server; port: number; bodies: () => ChatBody[] } | undefined;
  try {
    fake = await startFakeModel(options.fake ?? {});
    const agentDir = writeAgentDir(root, fake.port, options.memConfig ?? "{}\n");
    const env = childEnv(process.env, root, agentDir);
    const outcome = await run({ root, agentDir, cwd, env, extensions: extensionsFor(root), fake: { port: fake.port, bodies: fake.bodies } });
    return { name, outcome };
  } finally {
    fake?.server.close();
    if (!KEEP) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

let KEEP = false;

/** Why a scenario is not a pass, or null when it is. */
async function runScenarios(): Promise<Array<{ name: string; outcome: ScenarioOutcome }>> {
  const results: Array<{ name: string; outcome: ScenarioOutcome }> = [];

  // 1. lesson-to-prompt — the done gate: the lesson is recorded by the real write path, and a
  //    second session's prompt carries the lesson's own words, quote included.
  results.push(await scenario("lesson-to-prompt", {}, async ({ agentDir, cwd, env, extensions, fake }) => {
    await runPi(cwd, PROMPT_A, env, extensions);
    await runPi(cwd, PROMPT_B, env, extensions);
    const entries = lessonEntries(agentDir);
    if (!entries.some((data) => JSON.stringify(data).includes(LESSON))) {
      return { failure: `session A recorded no lesson holding "${LESSON}" (entries: ${entries.length})`, requests: fake.bodies().length };
    }
    const turns = fake.bodies().filter((body) => lastUserText(body).includes(PROMPT_B));
    if (turns.length === 0) return { failure: "session B never reached the model", requests: fake.bodies().length };
    const carried = turns.some((body) => systemText(body).includes(LESSON));
    if (!carried) {
      const prompt = turns.map((body) => systemText(body)).join("\n---\n");
      return { failure: `session B's prompt did not carry the lesson verbatim. Its system prompt was:\n${prompt.slice(0, 2000)}`, requests: fake.bodies().length };
    }
    return { failure: null, requests: fake.bodies().length };
  }));

  // 2. rules-file — /lesson is the user's door (ADR-0004): it appends one bullet to AGENTS.md,
  //    and the harness's own context injection carries it into the next session's prompt. The
  //    projection reads no file any more, so what must survive the round trip is the file itself.
  results.push(await scenario("rules-file", {}, async ({ cwd, env, extensions, fake }) => {
    await runPi(cwd, `/lesson ${RULES_BULLET}\n> "${RULES_QUOTE}"\n`, env, extensions);
    const written = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    if (!written.includes(RULES_BULLET)) {
      return { failure: `/lesson wrote no bullet into AGENTS.md; the file held:\n${written.slice(0, 400)}`, requests: fake.bodies().length };
    }
    await runPi(cwd, PROMPT_B, env, extensions);
    const turns = fake.bodies().filter((body) => lastUserText(body).includes(PROMPT_B));
    if (turns.length === 0) return { failure: "the session never reached the model", requests: fake.bodies().length };
    const carried = turns.some((body) => systemText(body).includes(RULES_BULLET));
    return { failure: carried ? null : `AGENTS.md's bullet did not reach the prompt. The system prompt was:\n${turns.map((body) => systemText(body)).join("\n---\n").slice(0, 2000)}`, requests: fake.bodies().length };
  }));

  // 3. off-switch — level off: a store lesson and an AGENTS.md both exist, and the second
  //    session's prompt carries neither mem's section nor the tool, with no bus answer. The AGENTS.md
  //    bullet itself still rides the harness's own injection: the extension claims no keeper, but it
  //    does not un-inject the user's own file.
  results.push(await scenario("off-switch", { memConfig: '{"level":"off"}\n' }, async ({ cwd, env, extensions, fake }) => {
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), `# Rules\n\n- ${OFF_BULLET}\n`);
    await runPi(cwd, PROMPT_A, env, extensions); // a store lesson exists by now
    await runPi(cwd, PROMPT_B, env, extensions);
    const bodies = fake.bodies();
    const injected = bodies.some((body) => {
      const text = systemText(body);
      return text.includes("## Lessons") || text.includes(LESSON);
    });
    if (injected) return { failure: "level off still injected memory into the prompt", requests: bodies.length };
    const registered = bodies.some((body) => toolNames(body).includes("lessons"));
    if (registered) return { failure: "level off still registered the lessons tool", requests: bodies.length };
    // Nothing listens on the bus when off: pi-longhaul's remember result says so itself — the
    // "no keeper" sentence appears only when askKept drew no answer (mem off, no other keeper here).
    const unconfirmed = bodies.some((body) =>
      (body.messages ?? []).some((message) => message.role === "tool" && textOf(message.content).includes("Nothing on this host said it keeps Lessons")),
    );
    if (!unconfirmed) return { failure: "level off: something answered the kept query — the bus still listens", requests: bodies.length };
    return { failure: null, requests: bodies.length };
  }));

  // 4. kept-event — pi-longhaul's kept query is answered (mem answers kept: true), and the Lesson
  //    the query accompanied is listed by the `lessons` tool in the same session.
  results.push(await scenario("kept-event", { fake: { afterTool: "lessons" } }, async ({ cwd, env, extensions, fake }) => {
    // One session, two tool calls: the remember tool records the lesson — mem answers the kept
    // query on the way — then the model lists the lessons and reads the listing back. The listing
    // proves the whole chain: remember → kept answer → bus event → projection → tool. The kept
    // answer lives on pi-longhaul's query object (F10), so it changes no rendering.
    await runPi(cwd, PROMPT_A, env, extensions);
    const listed = fake.bodies().some((body) =>
      (body.messages ?? []).some((message) => {
        if (message.role !== "tool") return false;
        const text = textOf(message.content);
        return text.includes(LESSON) && text.includes("(current)");
      }),
    );
    return { failure: listed ? null : "the lessons tool never listed the recorded lesson", requests: fake.bodies().length };
  }));

  return results;
}

async function main(): Promise<number> {
  KEEP = process.argv.includes("--keep");
  console.log(`mem smoke: pi ${piVersion()}, the packed package + peer`);
  let failures = 0;
  for (const { name, outcome } of await runScenarios()) {
    if (outcome.failure) {
      failures++;
      console.log(`  ${name}: FAIL — ${outcome.failure}`);
    } else {
      console.log(`  ${name}: ok (${outcome.requests} model request(s))`);
    }
  }
  console.log(`mem smoke: ${failures === 0 ? "all scenarios ok" : `${failures} scenario(s) failed`}`);
  return failures === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error(`mem smoke: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});