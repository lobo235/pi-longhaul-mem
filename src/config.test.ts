import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadMemConfig } from "./config.ts";

/** A fake filesystem: the files it knows, and undefined for everything else. Keys and lookups
 *  are separator-normalized: loadMemConfig builds paths with join(), which uses backslashes on
 *  Windows, while the literals below are POSIX. */
function fakeFs(files: Record<string, string>) {
  const norm = (path: string) => path.replaceAll("\\", "/");
  const byPath = new Map(Object.entries(files).map(([path, text]) => [norm(path), text]));
  return (path: string) => byPath.get(norm(path));
}

const USER = "/home/u/.pi/agent/pi-longhaul-mem.json";
const PROJ = "/proj/.pi-longhaul-mem.json";
const base = { cwd: "/proj", homeDir: "/home/u", readFile: fakeFs({}) };

test("the default file read is bounded: a device, an over-cap file, or a real one within the cap", async () => {
  const fs = await import("node:fs/promises");
  const home = await fs.mkdtemp(join(tmpdir(), "cfg-"));
  try {
    const agentDir = join(home, ".pi", "agent");
    await fs.mkdir(agentDir, { recursive: true });
    const userPath = join(agentDir, "pi-longhaul-mem.json");
    await fs.symlink("/dev/zero", userPath); // a device is not a config file
    assert.equal(loadMemConfig({ cwd: home, homeDir: home }).level, "off");
    await fs.rm(userPath); // the symlink would swallow the write below
    await fs.writeFile(userPath, `{"level": "full", "pad": "${"x".repeat(70000)}"}`); // over the cap
    assert.equal(loadMemConfig({ cwd: home, homeDir: home }).level, "off");
    await fs.writeFile(userPath, '{"level": "full"}');
    assert.equal(loadMemConfig({ cwd: home, homeDir: home }).level, "full");
  } finally {
    await fs.rm(home, { recursive: true });
  }
});

test("no config files anywhere: off, the defaults", () => {
  const config = loadMemConfig(base);
  assert.deepEqual(config, {
    level: "off",
    maxChars: 2000,
    perLessonChars: 400,
    rulesFile: "AGENTS.md",
    warnings: [],
  });
});

test("a user file opts in: level defaults to full", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"maxChars": 900}' }) });
  assert.equal(config.level, "full");
  assert.equal(config.maxChars, 900);
  assert.equal(config.perLessonChars, 400);
  assert.equal(config.rulesFile, "AGENTS.md");
});

test("precedence is per field: project beats user, user beats defaults", () => {
  const config = loadMemConfig({
    ...base,
    readFile: fakeFs({
      [USER]: '{"level": "minimal", "maxChars": 900}',
      [PROJ]: '{"maxChars": 500}',
    }),
  });
  assert.equal(config.level, "minimal"); // only the user file defines it
  assert.equal(config.maxChars, 500); // the project file wins the field it defines
});

test("an invalid level falls through to the next layer and warns", () => {
  const config = loadMemConfig({
    ...base,
    readFile: fakeFs({ [USER]: '{"level": "loud"}' }),
  });
  assert.equal(config.level, "full"); // opted in, so the opted-in default, not "off"
  assert.equal(config.warnings.length, 1);
  assert.match(config.warnings[0]!, /level/);
});

test("an invalid numeric field falls through to the default and warns", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"maxChars": 0, "perLessonChars": -3}' }) });
  assert.equal(config.maxChars, 2000);
  assert.equal(config.perLessonChars, 400);
  assert.equal(config.warnings.length, 2);
});

test("a non-integer maxChars is invalid", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"maxChars": 12.5}' }) });
  assert.equal(config.maxChars, 2000);
  assert.match(config.warnings[0]!, /maxChars/);
});

test("a rulesFile is honoured when it is a non-empty string", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"rulesFile": "MYRULES.md"}' }) });
  assert.equal(config.rulesFile, "MYRULES.md");
});

test("a lessonsFile is the retired door's key: ignored with a warning naming ADR-0004", () => {
  const config = loadMemConfig({
    ...base,
    readFile: fakeFs({ [USER]: '{"lessonsFile": "MYLESSONS.md", "rulesFile": "KEEP.md"}' }),
  });
  assert.equal(config.rulesFile, "KEEP.md", "the live key wins; lessonsFile is ignored");
  assert.ok(
    config.warnings.some((w) => w.includes("lessonsFile") && w.includes("0004")),
    `the deprecation warns and names the ADR: ${config.warnings}`,
  );
});

test("a rulesFile inside .git/ is not the project's file: it falls back with a warning (re-review security 4)", () => {
  for (const file of [".git/config", ".git", "hooks/.git/x", ".GIT/config"]) {
    const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: JSON.stringify({ rulesFile: file }) }) });
    assert.equal(config.rulesFile, "AGENTS.md", `${file}: .git is the repository's, not the project's text`);
    assert.ok(config.warnings.some((w) => w.includes(file)), `${file}: the fallback warns`);
  }
});

test("an empty rulesFile string is invalid and warns", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"rulesFile": ""}' }) });
  assert.equal(config.rulesFile, "AGENTS.md");
  assert.match(config.warnings[0]!, /rulesFile/);
});

test("malformed JSON degrades to the defaults plus a warning, never throws", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: "{ not json" }) });
  assert.equal(config.level, "full");
  assert.equal(config.maxChars, 2000);
  assert.equal(config.warnings.length, 1);
  assert.match(config.warnings[0]!, /parse|json/i);
});

test("a JSON file that is not an object degrades the same way", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: "[1,2,3]" }) });
  assert.equal(config.level, "full");
  assert.equal(config.warnings.length, 1);
});

test("an unknown field is ignored without a warning", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [USER]: '{"colour": "blue"}' }) });
  assert.deepEqual(config.warnings, []);
  assert.equal(config.level, "full");
});

test("an unreadable file (undefined) counts as absent, not broken", () => {
  const config = loadMemConfig({ ...base, readFile: () => undefined });
  assert.equal(config.level, "off");
});

test("an explicit agentDir is the user config's home, not homeDir's", () => {
  // pi resolves its agent dir through getAgentDir() (PI_CODING_AGENT_DIR wins); a harness that
  // relocates the agent dir must find the config there, exactly where pi-longhaul finds longhaul.json.
  const AGENT = "/agent-dir";
  const config = loadMemConfig({
    ...base,
    agentDir: AGENT,
    readFile: fakeFs({ [`${AGENT}/pi-longhaul-mem.json`]: '{"level": "minimal"}' }),
  });
  assert.equal(config.level, "minimal");
});

test("the project file alone opts in nothing: no user file, no opt-in", () => {
  const config = loadMemConfig({ ...base, readFile: fakeFs({ [PROJ]: '{"level": "minimal"}' }) });
  assert.equal(config.level, "off"); // only the user file is the switch: a project file never opts in (D32)
});

test("PI_LONGHAUL_MEM=off turns mem off for that folder even with a user file (review item 12)", () => {
  const config = loadMemConfig({
    ...base,
    env: { PI_LONGHAUL_MEM: "off" },
    readFile: fakeFs({ [USER]: '{"level": "full"}' }),
  });
  assert.equal(config.level, "off"); // the user file still exists (it opted in), this folder is off
});

test("an exact-match offFolders entry turns mem off for that folder", () => {
  const config = loadMemConfig({
    ...base,
    readFile: fakeFs({ [USER]: '{"offFolders": ["/proj", "/other"]}' }),
  });
  assert.equal(config.level, "off");
});

test("offFolders matches the exact folder only: a subdirectory keeps its own door (F8b)", () => {
  const config = loadMemConfig({
    ...base,
    cwd: "/proj/sub",
    readFile: fakeFs({ [USER]: '{"offFolders": ["/proj"]}' }),
  });
  assert.equal(config.level, "full");
});

test("offFolders entries are expanded, realpathed, and warned on when not absolute (item 5)", () => {
  // A table: each entry is what the user wrote, each case what mem must do with it. The regressions
  // this pins are the two old bugs — `~/x` never expanded (so it silently never matched) and a
  // relative entry resolving against the cwd (so `"."` turned mem off in every folder).
  const cases: Array<{ entry: string; cwd: string; off: boolean; warned?: boolean }> = [
    { entry: "/proj", cwd: "/proj", off: true }, // exact match
    { entry: "~/proj", cwd: "/home/u/proj", off: true }, // ~ expands against homeDir
    { entry: "~", cwd: "/home/u", off: true }, // the home directory itself
    { entry: "proj", cwd: "/proj", off: false, warned: true }, // relative: warn and skip, never resolve against cwd
    { entry: ".", cwd: "/proj", off: false, warned: true }, // "." no longer turns mem off everywhere
    { entry: "/other", cwd: "/proj", off: false }, // a different folder: no match, no warning
    { entry: "/gone", cwd: "/gone", off: true }, // a stale entry: the resolve() fallback still exact-matches
  ];
  for (const { entry, cwd, off, warned } of cases) {
    const config = loadMemConfig({
      cwd,
      homeDir: "/home/u",
      readFile: fakeFs({ [USER]: `{"offFolders": [${JSON.stringify(entry)}]}` }),
    });
    assert.equal(config.level, off ? "off" : "full", `entry ${JSON.stringify(entry)} in cwd ${JSON.stringify(cwd)}`);
    if (warned) assert.match(config.warnings[0]!, /not an absolute path/u, `entry ${JSON.stringify(entry)} must warn`);
    else assert.equal(config.warnings.length, 0, `entry ${JSON.stringify(entry)} must not warn`);
  }
});

test("offFolders matches on real paths: a symlinked cwd matches the entry (item 5)", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "mem-off-"));
  try {
    const real = join(dir, "real");
    const link = join(dir, "link");
    await fs.mkdir(real);
    await fs.symlink(real, link); // the cwd is the symlink, the entry names the real path
    const config = loadMemConfig({
      cwd: link,
      homeDir: dir,
      readFile: fakeFs({ [join(dir, ".pi", "agent", "pi-longhaul-mem.json")]: `{"offFolders": [${JSON.stringify(real)}]}` }),
    });
    assert.equal(config.level, "off", "realpath comparison: symlink and target are the same folder");
  } finally {
    await fs.rm(dir, { recursive: true });
  }
});

test("an invalid offFolders value warns and is ignored", () => {
  const config = loadMemConfig({
    ...base,
    readFile: fakeFs({ [USER]: '{"offFolders": "/proj"}' }), // a string, not an array
  });
  assert.equal(config.level, "full");
  assert.match(config.warnings[0]!, /offFolders/);
});

test("a PI_LONGHAUL_MEM value other than off warns and is ignored", () => {
  const config = loadMemConfig({
    ...base,
    env: { PI_LONGHAUL_MEM: "loud" },
    readFile: fakeFs({ [USER]: "{}" }),
  });
  assert.equal(config.level, "full");
  assert.match(config.warnings[0]!, /PI_LONGHAUL_MEM/);
});