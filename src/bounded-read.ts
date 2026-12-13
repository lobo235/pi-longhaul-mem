/**
 * Bounded text reads (review P1-7) and their append counterpart. The append path is the one the
 * /lesson command writes through (ADR-0004): a regular file only, at most a cap of bytes, never a
 * symlink resolving outside the root, never past the cap — a truncated or refused write would
 * fabricate or lose the user's words.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, sep } from "node:path";

export const READ_CAP = 64 * 1024;

/** The symlink refusal, worded once: the pre-open lstat check and the POSIX ELOOP both say it. */
const SYMLINK_REFUSAL = "refused: the file is a symlink; the bounded read never follows one, so the bullet would land on a file no session reads";

/** True when `path`'s final component is a symlink. O_NOFOLLOW is the atomic refusal on POSIX,
 *  but Windows' open() ignores it, so this lstat check is the portable one (CI: windows-latest).
 *  An absent path is not a symlink: O_CREAT creates it, as it always did. */
function finalComponentIsSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The bounded read: text, or undefined for absent, device, fifo, symlink-out, or over cap. */
export function readBoundedTextSync(path: string, cap: number = READ_CAP): string | undefined {
  if (finalComponentIsSymlink(path)) return undefined; // the documented refusal; Windows ignores O_NOFOLLOW
  let fd: number | undefined;
  try {
    // O_NOFOLLOW rejects a symlinked final component on POSIX (Windows already refused it above);
    // O_NONBLOCK keeps a fifo from blocking.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return undefined;
    const buf = Buffer.allocUnsafe(cap + 1);
    const n = readSync(fd, buf, 0, cap + 1, 0);
    return n <= cap ? buf.toString("utf8", 0, n) : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Where `path` resolves relative to `root`: "inside" when it is repository text, "outside" when it
 * resolves elsewhere, "in-git" when a path component below the root is `.git/` — reached directly,
 * or through a symlinked directory (`meta -> .git`), which config.ts's text-level check catches
 * only when the config names `.git` literally (re-review A).
 */
export async function insideRoot(path: string, root: string): Promise<"inside" | "outside" | "in-git"> {
  try {
    const [real, realRoot] = await Promise.all([realpath(path), realpath(root)]);
    if (!(real === realRoot || real.startsWith(realRoot + sep) || real.startsWith(realRoot + "/"))) return "outside";
    const below = real.slice(realRoot.length).split(/[\\/]/u).filter((part) => part.length > 0);
    return below.some((part) => part.toLowerCase() === ".git") ? "in-git" : "inside";
  } catch {
    return "outside";
  }
}

const name = (path: string): string => path.split(/[\\/]/u).pop() || path;

/**
 * Append `bullet` to `path`, or refuse — the write half of the bounded read above, following its
 * rules exactly (re-review 7): a regular file only, never a symlinked final component (the read
 * refuses one too, so a bullet landed on a symlink's target would be read by no session), and
 * never past the cap. O_CREAT makes the first /lesson in a folder create the file — 0.1.1 did, and
 * the realpath containment check refused a file that did not exist yet (re-review 1). O_RDWR is
 * why the tail byte is read from the same fd instead of a second open by name (re-review 3).
 * O_APPEND puts the offset at the end under the kernel, so a concurrent session's bullet cannot be
 * clobbered by a stale offset.
 *
 * Returns "" when the bullet landed, or the reason it did not — the caller shows that to the user.
 */
export async function appendLessonBullet(path: string, root: string, bullet: string): Promise<string> {
  const where = await insideRoot(dirname(path), root);
  if (where === "outside") return `refused: ${name(path)} resolves outside this directory, so it is not this project's file`;
  if (where === "in-git") return `refused: ${name(path)} resolves inside .git/ — the repository's file, not this project's text (a symlinked directory reaches it too)`;
  if (finalComponentIsSymlink(path)) return SYMLINK_REFUSAL;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return `refused: ${name(path)} is not a regular file`;
    // One bullet per line: a file whose last byte is not a newline needs one first, or the bullet
    // lands on the tail of the line above it. The fd is O_RDWR, so the tail is read from it — the
    // same fd that opened the file, not a second open by name (re-review 3). Read the tail before
    // the cap check: the newline the append adds itself counts toward the cap, or a file landing
    // at cap+1 is skipped whole by the read and no session quotes the bullet (amber's repro).
    let needsNewline = false;
    if (stat.size > 0) {
      const tail = Buffer.alloc(1);
      if (readSync(fd, tail, 0, 1, stat.size - 1) === 1 && tail[0] !== 0x0a) needsNewline = true;
    }
    // The read skips an over-cap file whole, so a bullet appended past the cap would be read by no
    // session: refuse rather than write words nothing will quote (re-review 7).
    if (stat.size + (needsNewline ? 1 : 0) + Buffer.byteLength(bullet) > READ_CAP) {
      return `refused: ${name(path)} is at or past the ${READ_CAP / 1024} KiB read cap; the file would never be read whole again`;
    }
    if (needsNewline) writeSync(fd, "\n");
    writeSync(fd, bullet);
    return "";
  } catch (error) {
    // O_NOFOLLOW: the final component is a symlink. Name it rather than the generic refusal — the
    // read never follows one either, so a bullet landed on its target would be read by no session.
    if ((error as { code?: string }).code === "ELOOP") {
      return SYMLINK_REFUSAL;
    }
    return `refused: ${name(path)} could not be appended to`;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}