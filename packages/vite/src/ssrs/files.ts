/** Writing into a project or a folder: never through a link. */
import { lstatSync } from "node:fs";
import path from "node:path";

/**
 * The first link on the way to a file below `root` (a folder between them, or the file itself, even a link to
 * nothing), or undefined. Writing through one would change files elsewhere.
 */
export function linkOnTheWay(root: string, rel: string): string | undefined {
  let at = root;
  for (const part of rel.split("/")) {
    at = path.join(at, part);
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      return undefined; // not there: neither is anything below
    }
    if (stat.isSymbolicLink()) return at;
  }
  return undefined;
}
