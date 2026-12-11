/**
 * Bounded text reads (review P1-7). Repository and config files are read as regular files only,
 * at most a cap of bytes, never blocking on a device or a fifo: a symlink resolving outside the
 * root is not the project's text, and a file over the cap is skipped whole rather than truncated,
 * because a truncated read would fabricate words the file never said.
 */
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { sep } from "node:path";

export const READ_CAP = 64 * 1024;

/** The bounded read: text, or undefined for absent, device, fifo, symlink-out, or over cap. */
export function readBoundedTextSync(path: string, cap: number = READ_CAP): string | undefined {
  let fd: number | undefined;
  try {
    // O_NOFOLLOW rejects a symlinked final component; O_NONBLOCK keeps a fifo from blocking.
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

/** True when `path`'s real location is `root` or inside it: the file is repository text. */
export async function insideRoot(path: string, root: string): Promise<boolean> {
  try {
    const [real, realRoot] = await Promise.all([realpath(path), realpath(root)]);
    return real === realRoot || real.startsWith(realRoot + sep) || real.startsWith(realRoot + "/");
  } catch {
    return false;
  }
}