import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendLessonBullet, readBoundedTextSync, READ_CAP } from "./bounded-read.ts";

/** A symlinked final component is refused by both doors on every platform: O_NOFOLLOW is the
 *  atomic refusal on POSIX, but Windows' open() ignores it, so the lstat check is the portable
 *  one (CI: windows-latest failed without it). */
test("a symlinked LESSONS.md is refused by the read and the write on every platform", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "bounded-"));
  try {
    const target = join(dir, "real.md");
    await fs.writeFile(target, "# Lessons\n\n- file rule\n");
    assert.equal(readBoundedTextSync(target), "# Lessons\n\n- file rule\n", "a regular file is still read");
    const link = join(dir, "LESSONS.md");
    await fs.symlink("real.md", link);
    assert.equal(readBoundedTextSync(link), undefined, "the read never follows one: a bullet landed on the target would be read by no session");
    const reason = await appendLessonBullet(link, dir, "- chalk the rule\n");
    assert.match(reason, /symlink/, "the write refuses and names the reason");
    assert.equal(await fs.readFile(target, "utf8"), "# Lessons\n\n- file rule\n", "the target is untouched");
    const created = await appendLessonBullet(join(dir, "fresh.md"), dir, "- fresh rule\n");
    assert.equal(created, "", "a file that does not exist yet is still created");
    assert.equal(await fs.readFile(join(dir, "fresh.md"), "utf8"), "- fresh rule\n");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** The cap counts the newline the append adds itself: a file landing past the cap is skipped
 *  whole by the read, so the bullet would be words no session quotes (amber's repro). */
test("the cap check counts the newline the append adds: exactly-at-cap refuses, one under lands", async () => {
  const fs = await import("node:fs/promises");
  const dir = await fs.mkdtemp(join(tmpdir(), "bounded-cap-"));
  try {
    const bullet = "- chalk the rule\n"; // 17 bytes
    const path = join(dir, "LESSONS.md");
    // No trailing newline, size + bullet == READ_CAP: the newline would land the file at cap+1.
    const body = "x".repeat(READ_CAP - Buffer.byteLength(bullet));
    await fs.writeFile(path, body);
    const refused = await appendLessonBullet(path, dir, bullet);
    assert.match(refused, /cap/, "the refusal names the cap");
    assert.equal(await fs.readFile(path, "utf8"), body, "every byte kept");
    assert.equal(readBoundedTextSync(path), body, "the file still fits the cap and is read whole");
    // One byte under: the file lands at exactly READ_CAP and the read returns all of it.
    await fs.writeFile(path, "y".repeat(READ_CAP - Buffer.byteLength(bullet) - 1));
    assert.equal(await appendLessonBullet(path, dir, bullet), "", "one byte under the cap lands");
    const landed = await fs.readFile(path, "utf8");
    assert.equal(Buffer.byteLength(landed), READ_CAP, "the file lands at exactly the cap");
    assert.ok(landed.endsWith(bullet), "the bullet is the file's tail");
    assert.equal(readBoundedTextSync(path), landed, "a file at exactly the cap is still read");
    // A file ending in a newline adds none, so the same size lands without the +1.
    await fs.writeFile(path, "z".repeat(READ_CAP - Buffer.byteLength(bullet) - 1) + "\n");
    assert.equal(await appendLessonBullet(path, dir, bullet), "", "a file ending in a newline adds none");
    assert.equal(Buffer.byteLength(await fs.readFile(path, "utf8")), READ_CAP, "no extra byte, no refusal");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});