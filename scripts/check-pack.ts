/**
 * Checks what `npm pack` would publish: everything pi needs to load and run pi-longhaul-mem, and nothing
 * that only the repository needs (tests, the eval harness, scripts, internal docs). Exits 1 naming each problem.
 */
import { execFileSync } from "node:child_process";
import * as path from "node:path";

const repo = path.join(import.meta.dirname, "..");
const REQUIRED = ["package.json", "README.md", "LICENSE", "CHANGELOG.md", "pi-compat.json",
  "src/index.ts", "src/config.ts", "src/projection.ts", "src/inject.ts", "src/tool.ts", "src/bus.ts", "src/cross-session.ts"];
/** Clone-only code never ships: tests, the eval harness, the smokes, CI and the agent-facing docs. */
const FORBIDDEN = [/\.test\.ts$/, /^scripts\//, /^eval\//, /^\.github\//, /^docs\//, /^AGENTS\.md$/, /^CLAUDE\.md$/, /\.env/];

const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: repo, encoding: "utf8" })) as
  { files: { path: string }[]; unpackedSize: number }[];
const files = packed[0].files.map((file) => file.path);

const problems = [
  ...REQUIRED.filter((name) => !files.includes(name)).map((name) => `missing: ${name}`),
  ...files.filter((name) => FORBIDDEN.some((pattern) => pattern.test(name))).map((name) => `must not ship: ${name}`),
];
for (const problem of problems) console.error(`check-pack: ${problem}`);
console.log(`check-pack: ${files.length} files, ${packed[0].unpackedSize} bytes unpacked: ${problems.length ? "FAIL" : "ok"}`);
process.exit(problems.length ? 1 : 0);