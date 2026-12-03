// Views from web servers' access logs (design 10.7): the lines of `devbi-view.txt?project=…&dashboard=…&via=…` that
// a dashboard built with @devbi/vite's `views: true` reads when it opens. IIS's W3C logs (their `#Fields:` say which
// columns there are) and nginx's (the `combined` shape, with the name where `$remote_user` is). Read as a stream:
// a server's logs may be gigabytes.
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

/** One line of the view file that the web server answered. */
export interface ViewLine {
  /** When (milliseconds since 1970, UTC). */
  time: number;
  project: string;
  dashboard: string;
  via?: "app" | "embed" | "react";
  /** Who, as the web server signed them in (`CORP\yamada`); none when the site lets anyone in. */
  user?: string;
  /** The HTTP status the server answered with. */
  status: number;
  /** The view file's path on the server (`/sales/devbi-view.txt`), for the site's place. */
  path: string;
}

/** What reading the logs found, beside the view lines. */
export interface LogScan {
  /** The log files read. */
  files: string[];
  /** Files not read because they were last written before `since` (every line is older). */
  old: number;
  /** The first and last line's time of all lines (any file): the period the logs cover. */
  first?: number;
  last?: number;
  /** Lines of no shape known (not W3C with `#Fields:`, not nginx's), by file. */
  unreadable: Map<string, number>;
  /** Files whose `#Fields:` had no `cs-uri-query` (which dashboard is not in the log). */
  noQuery: Set<string>;
  /** Files whose `#Fields:` had no `cs-username` (who is not in the log: counts only). */
  noUser: Set<string>;
  /** Files whose `#Fields:` had no `sc-status` (a 401 or 404 cannot be told apart). */
  noStatus: Set<string>;
  /** Lines of the view file without a project and dashboard that can be read (`<img src=".../devbi-view.txt">`). */
  badQuery: number;
  /** Files that could not be read, with why. */
  failed: string[];
}

/** The view file's name, as @devbi/vite writes it. */
export const VIEW_FILE = "devbi-view.txt";
const VIEW_PATH = /(^|\/)devbi-view\.txt$/i;
const MENTIONS_VIEW = /devbi-view\.txt/i;
/** A log file, by its name: IIS's u_ex261203.log, nginx's access.log, access.log.1 and access.log.2.gz. */
const LOG_NAME = /(\.log|_log)(\.\d+)?(\.gz)?$/i;
/** How deep in the folders given the log files are looked for (IIS: LogFiles\W3SVC1\u_ex….log). */
const MAX_DEPTH = 4;
/** Letters a name may not have: line breaks, controls, and those that turn text around (design 10.4). */
const BAD_LETTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/;
const MAX_NAME = 200;
const VIA = new Set(["app", "embed", "react"]);

export function emptyScan(): LogScan {
  return { files: [], old: 0, unreadable: new Map(), noQuery: new Set(), noUser: new Set(), noStatus: new Set(), badQuery: 0, failed: [] };
}

/** The log files under the paths given (files as they are; folders searched for names like logs'), sorted. */
export async function logFiles(paths: readonly string[], failed: string[]): Promise<string[]> {
  const out = new Set<string>();
  const walk = async (dir: string, depth: number) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      failed.push(`${dir}: ${reason(e)}`);
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH) await walk(full, depth + 1);
      else if (e.isFile() && LOG_NAME.test(e.name)) out.add(full);
    }
  };
  for (const p of paths) {
    let s;
    try {
      s = await stat(p);
    } catch (e) {
      failed.push(`${p}: ${reason(e)}`);
      continue;
    }
    if (s.isDirectory()) await walk(p, 1);
    else out.add(p);
  }
  return [...out].sort();
}

function reason(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" ? "ありません" : code === "EACCES" || code === "EPERM" ? "読む権限がありません" : ((e as Error)?.message ?? String(e));
}

/**
 * Read the logs, calling `onView` for each line of the view file. A file last written before `since` (milliseconds)
 * is not read: a web server that keeps years of logs need not be read through each time.
 */
export async function scanAccessLogs(
  paths: readonly string[],
  onView: (line: ViewLine) => void,
  scan: LogScan = emptyScan(),
  since?: number,
): Promise<LogScan> {
  for (const file of await logFiles(paths, scan.failed)) {
    if (since !== undefined) {
      try {
        if ((await stat(file)).mtimeMs < since) {
          scan.old++;
          continue;
        }
      } catch {
        // read it, and say why it cannot be
      }
    }
    scan.files.push(file);
    try {
      await scanFile(file, onView, scan);
    } catch (e) {
      scan.failed.push(`${file}: ${reason(e)}`);
    }
  }
  return scan;
}

interface W3cColumns {
  names: string[];
  date: number;
  time: number;
  method: number;
  stem: number;
  query: number;
  user: number;
  status: number;
}

function w3cColumns(directive: string): W3cColumns {
  const names = directive.slice("#Fields:".length).trim().split(/\s+/).map((n) => n.toLowerCase());
  const at = (name: string) => names.indexOf(name);
  return { names, date: at("date"), time: at("time"), method: at("cs-method"), stem: at("cs-uri-stem"), query: at("cs-uri-query"), user: at("cs-username"), status: at("sc-status") };
}

const NGINX = /^\S+ \S+ (\S+) \[([^\]]+)\] "([^"\\]*(?:\\.[^"\\]*)*)" (\d{3}) /;
const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

/** nginx's `$time_local` (`03/Dec/2026:21:05:01 +0900`) as milliseconds; NaN when it is not that. */
function nginxTime(text: string): number {
  const m = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(\d{2})$/.exec(text);
  const month = m ? MONTHS[m[2]!] : undefined;
  if (!m || !month) return NaN;
  return Date.parse(`${m[3]}-${month}-${m[1]}T${m[4]}${m[5]}${m[6]}:${m[7]}`);
}

/** nginx's escapes in a logged string (`\x22`, and `\xE5\xB1\xB1` for UTF-8 bytes) undone. */
function nginxText(text: string): string {
  if (!text.includes("\\x")) return text;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const hex = text[i] === "\\" && text[i + 1] === "x" ? /^[0-9a-fA-F]{2}$/.exec(text.slice(i + 2, i + 4)) : null;
    if (hex) {
      bytes.push(parseInt(hex[0], 16));
      i += 3;
    } else {
      bytes.push(...Buffer.from(text[i]!, "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** `%E5%A3%B2` → `売`, leaving what does not decode as it is. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** A name from the query (`project`, `dashboard`): one line, not too long; else undefined. */
function nameOf(value: string | null): string | undefined {
  if (value === null || value === "" || value.length > MAX_NAME || BAD_LETTERS.test(value)) return undefined;
  return value;
}

/** The view file's line as a view, from its path, query, time, user and status; undefined when it is not one. */
function viewOf(stem: string, query: string, time: number, user: string, status: number, scan: LogScan): ViewLine | undefined {
  const p = decoded(stem);
  if (!VIEW_PATH.test(p)) return undefined;
  const q = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  const project = nameOf(q.get("project"));
  const dashboard = nameOf(q.get("dashboard"));
  if (project === undefined || dashboard === undefined) {
    scan.badQuery++;
    return undefined;
  }
  const via = q.get("via");
  return {
    time,
    project,
    dashboard,
    ...(via && VIA.has(via) ? { via: via as ViewLine["via"] } : {}),
    ...(user && user !== "-" && !BAD_LETTERS.test(user) && user.length <= MAX_NAME ? { user } : {}),
    status,
    path: p,
  };
}

async function scanFile(file: string, onView: (line: ViewLine) => void, scan: LogScan): Promise<void> {
  const input = createReadStream(file);
  const stream = /\.gz$/i.test(file) ? input.pipe(createGunzip()) : input;
  // A gunzip error comes on its stream, not the file's: either rejects the reading.
  const failure = new Promise<never>((_, reject) => {
    input.once("error", reject);
    if (stream !== input) stream.once("error", reject);
  });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let columns: W3cColumns | undefined;
  let first: number | undefined;
  /** The last line with a time, read at the end (lines are in order in a file, so only its first and last). */
  let last: { line: string; columns: W3cColumns | undefined } | undefined;
  let bad = 0;
  const timeOf = (line: string, cols: W3cColumns | undefined): number => {
    if (cols) {
      const parts = line.split(" ");
      return Date.parse(`${parts[cols.date]}T${parts[cols.time]}Z`);
    }
    const m = NGINX.exec(line);
    return m ? nginxTime(m[2]!) : NaN;
  };
  const read = (async () => {
    for await (const raw of lines) {
      const line = raw.replace(/^\uFEFF/, "");
      if (!line.trim()) continue;
      if (line.startsWith("#")) {
        if (/^#Fields:/i.test(line)) {
          columns = w3cColumns(line);
          if (columns.query < 0) scan.noQuery.add(file);
          if (columns.user < 0) scan.noUser.add(file);
          if (columns.status < 0) scan.noStatus.add(file);
        }
        continue;
      }
      if (columns) {
        // W3C: the columns the last #Fields: named, split by spaces (IIS writes a space in a value as +)
        const parts = line.split(" ");
        if (parts.length !== columns.names.length || columns.date < 0 || columns.time < 0 || columns.stem < 0) {
          bad++;
          continue;
        }
        if (first === undefined) first = timeOf(line, columns);
        last = { line, columns };
        // Without cs-uri-query, which dashboard is not in the line (a problem of the file, said once)
        if (columns.query < 0 || !MENTIONS_VIEW.test(parts[columns.stem]!)) continue;
        if (columns.method >= 0 && parts[columns.method]!.toUpperCase() !== "GET") continue;
        const time = Date.parse(`${parts[columns.date]}T${parts[columns.time]}Z`);
        if (Number.isNaN(time)) {
          bad++;
          continue;
        }
        const query = parts[columns.query]!;
        const status = columns.status >= 0 ? Number(parts[columns.status]) : 200;
        const view = viewOf(parts[columns.stem]!, query === "-" ? "" : query, time, columns.user >= 0 ? parts[columns.user]!.replace(/\+/g, " ") : "", status, scan);
        if (view) onView(view);
        continue;
      }
      const m = NGINX.exec(line);
      if (!m) {
        bad++;
        continue;
      }
      const time = nginxTime(m[2]!);
      if (Number.isNaN(time)) {
        bad++;
        continue;
      }
      if (first === undefined) first = time;
      last = { line, columns: undefined };
      if (!MENTIONS_VIEW.test(m[3]!)) continue;
      // "GET /sales/devbi-view.txt?project=… HTTP/1.1"
      const request = /^(\S+) (\S+)(?: \S+)?$/.exec(nginxText(m[3]!));
      if (!request || request[1]!.toUpperCase() !== "GET") continue;
      const target = request[2]!;
      const q = target.indexOf("?");
      const view = viewOf(q < 0 ? target : target.slice(0, q), q < 0 ? "" : target.slice(q + 1), time, nginxText(m[1]!), Number(m[4]), scan);
      if (view) onView(view);
    }
  })();
  await Promise.race([read, failure]);
  if (bad) scan.unreadable.set(file, bad);
  const end = last ? timeOf(last.line, last.columns) : undefined;
  for (const t of [first, end]) {
    if (t === undefined || Number.isNaN(t)) continue;
    if (scan.first === undefined || t < scan.first) scan.first = t;
    if (scan.last === undefined || t > scan.last) scan.last = t;
  }
}
