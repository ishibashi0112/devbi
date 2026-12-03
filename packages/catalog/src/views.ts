// Counting the views (design 10.5 and 10.7): the access logs' lines of the view file, given out to the catalog's
// dashboards by project and name (and the names they had before), by day and for the last 7, 30 and 90 days.
import { emptyScan, scanAccessLogs, VIEW_FILE, type LogScan, type ViewLine } from "./access-log.js";
import type { Catalog, DashboardViews, ViewCounts, ViewTally } from "./types.js";

/** The periods counted back from when the catalog is made. */
export const VIEW_PERIODS = [7, 30, 90] as const;
/** How many days back the days are kept (to compare with the same days of the year before). */
const KEPT_DAYS = 400;
const DAY = 86_400_000;
/** At most so many of the names no dashboard has, the most opened first. */
const UNKNOWN_SHOWN = 10;
/** At most so many names no dashboard has are told apart (anyone can make up names): the rest count in the total. */
const UNKNOWN_KEPT = 10_000;
/** A 404 of the view file is a problem for so many days, unless the file was read there after it. */
const MISSING_DAYS = 7;
/** At most so many places of a missing view file are kept, and so many shown. */
const MISSING_KEPT = 100;
/** At most so many folders the view file was read from lately are kept (to tell a 404 that was put right). */
const READ_KEPT = 10_000;
const MISSING_SHOWN = 3;

export interface CountOptions {
  /** The access logs: files, or folders with them. */
  accessLogs: readonly string[];
  /** The time zone the days are in. Default: this computer's. */
  timeZone?: string;
}

/** A dashboard as the views name it: its project's place (`.` at the root) and its name. */
const keyOf = (project: string, name: string) => `${project === "" ? "." : project}\u0000${name}`;

/** The folder of a site's URL (`https://r.corp.local/sales/` → `/sales/`), for the log lines' paths; undefined: any. */
function siteFolder(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined; // a relative place: the log cannot be told apart by it
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  let p = u.pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // as it is
  }
  return p.slice(0, p.lastIndexOf("/") + 1).toLowerCase();
}

interface Counter {
  key: string;
  days: Map<string, { views: number; users: Set<string> }>;
  periods: { views: number; users: Set<string> }[];
  via: Map<string, number>;
  last?: number;
}

/**
 * Count the views in the access logs for a catalog's dashboards. One person's opening of one dashboard counts once a
 * minute (by the clock's minute: the order of the lines does not matter, and the logs of several servers can be read
 * together); a view without a name (a site anyone can open) counts each time.
 */
export async function countViews(catalog: Catalog, options: CountOptions): Promise<ViewCounts> {
  const now = Date.parse(catalog.generatedAt);
  const timeZone = options.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayOf = dayFormat(timeZone);
  // The dashboards by the names their views have: their own, and the ones they had before (renamedFrom).
  const known = new Map<string, string>();
  const current = new Set<string>();
  const sites = new Map<string, string[]>();
  const projects = new Set(catalog.projects.map((p) => (p.path === "" ? "." : p.path)));
  for (const p of catalog.projects) {
    const folders = p.open.map((o) => siteFolder(o.url));
    // Only when every place is a URL with a folder: a relative one could be anywhere.
    if (folders.length && folders.every((f) => f !== undefined)) sites.set(p.path === "" ? "." : p.path, folders as string[]);
    for (const d of p.dashboards) {
      const key = keyOf(p.path, d.name);
      current.add(key);
      known.set(key, key);
    }
  }
  for (const p of catalog.projects) {
    for (const d of p.dashboards) {
      for (const before of d.renamedFrom) {
        // renamedFrom's file is from the repository's root: <project>/dashboards/<name>.dash.json
        const project = before.file.replace(/(^|\/)dashboards\/[^/]+$/, "") || ".";
        const old = keyOf(project === "." ? "" : project, before.name);
        if (!current.has(old) && !known.has(old)) known.set(old, keyOf(p.path, d.name));
      }
    }
  }
  const counters = new Map<string, Counter>();
  const unknown = new Map<string, number>();
  /** The views counted once a minute, as numbers (a hash of the dashboard, the person and the minute): less memory. */
  const seen = new Set<number>();
  /** The folders a 404 of the view file came from (lower case): its last time, and lines. */
  const missing = new Map<string, { last: number; lines: number }>();
  /** The folders the view file was read from lately (a hash of the folder in lower case), by the last time. */
  const read = new Map<number, number>();
  /** The catalog's projects with lines in the logs (any dashboard name), and their first line: only of these can a dashboard be unopened. */
  const lines = new Map<string, { views: number; from: number }>();
  let named = 0;
  let total = 0;
  let unknownTotal = 0;
  let other = 0;
  const onView = (v: ViewLine) => {
    const ok = (v.status >= 200 && v.status < 300) || v.status === 304;
    if (!ok && v.status !== 404) return; // 401 before Windows sign-in, and errors
    if (now - v.time > KEPT_DAYS * DAY) return;
    const site = sites.get(v.project);
    if (site && !site.some((f) => v.path.toLowerCase().startsWith(f))) {
      other++; // another site's dashboard of the same place (one log for many repositories' sites)
      return;
    }
    const folder = v.path.slice(0, v.path.lastIndexOf("/") + 1).toLowerCase();
    if (!projects.has(v.project)) {
      // Not this repository's project: a view of a name it does not have, and its 404s are not its problem.
      if (v.status === 404) return;
    } else if (v.status === 404) {
      // A 404 of this repository's project, lately: the file was not put there (or not yet, while it was copied)
      if (now - v.time <= MISSING_DAYS * DAY && v.time <= now) {
        const m = missing.get(folder);
        if (m) {
          m.lines++;
          m.last = Math.max(m.last, v.time);
        } else if (missing.size < MISSING_KEPT) missing.set(folder, { last: v.time, lines: 1 });
      }
      return;
    } else {
      // Only lately (what a 404 is compared with), and so many folders (anyone can ask for any path the server answers)
      if (now - v.time <= MISSING_DAYS * DAY) {
        const h = hash53(folder);
        const t = read.get(h);
        if (t !== undefined) read.set(h, Math.max(t, v.time));
        else if (read.size < READ_KEPT) read.set(h, v.time);
      }
      const l = lines.get(v.project);
      if (l) {
        l.views++;
        l.from = Math.min(l.from, v.time);
      } else lines.set(v.project, { views: 1, from: v.time });
    }
    const raw = keyOf(v.project === "." ? "" : v.project, v.dashboard);
    const key = known.get(raw);
    const user = v.user?.toLowerCase();
    if (user !== undefined) {
      // Windows names are the same in any case: CORP\Yamada is corp\yamada
      const once = hash53(`${raw}\u0000${user}\u0000${Math.floor(v.time / 60_000)}`);
      if (seen.has(once)) return;
      seen.add(once);
      named++;
    }
    total++;
    if (key === undefined) {
      unknownTotal++;
      if (unknown.has(raw) || unknown.size < UNKNOWN_KEPT) unknown.set(raw, (unknown.get(raw) ?? 0) + 1);
      return;
    }
    let c = counters.get(key);
    if (!c) counters.set(key, (c = { key, days: new Map(), periods: VIEW_PERIODS.map(() => ({ views: 0, users: new Set() })), via: new Map() }));
    const day = dayOf(v.time);
    let d = c.days.get(day);
    if (!d) c.days.set(day, (d = { views: 0, users: new Set() }));
    d.views++;
    if (user !== undefined) d.users.add(user);
    VIEW_PERIODS.forEach((n, i) => {
      if (now - v.time <= n * DAY && v.time <= now) {
        c.periods[i]!.views++;
        if (user !== undefined) c.periods[i]!.users.add(user);
      }
    });
    if (v.via) c.via.set(v.via, (c.via.get(v.via) ?? 0) + 1);
    if (c.last === undefined || v.time > c.last) c.last = v.time;
  };
  const scan = await scanAccessLogs(options.accessLogs, onView, emptyScan(), now - KEPT_DAYS * DAY);
  // Still missing: no read of the file in that folder after its last 404
  const stillMissing = [...missing].filter(([folder, m]) => (read.get(hash53(folder)) ?? -Infinity) < m.last);
  const users = named > 0;
  const tally = (t: { views: number; users: Set<string> }): ViewTally => ({ views: t.views, ...(users ? { users: t.users.size } : {}) });
  const dashboards: DashboardViews[] = [...counters.values()]
    .map((c) => {
      const [project, name] = c.key.split("\u0000") as [string, string];
      return {
        project: project === "." ? "" : project,
        name,
        periods: Object.fromEntries(VIEW_PERIODS.map((n, i) => [String(n), tally(c.periods[i]!)])) as DashboardViews["periods"],
        days: [...c.days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, d]) => ({ date, ...tally(d) })),
        via: Object.fromEntries([...c.via].sort()) as DashboardViews["via"],
        ...(c.last !== undefined ? { last: new Date(c.last).toISOString() } : {}),
      };
    })
    .sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : a.name < b.name ? -1 : 1));
  const { problems, notes } = findings(scan, { total, named, missing: stillMissing, other, now, dayOf });
  return {
    ...(scan.first !== undefined ? { from: new Date(scan.first).toISOString() } : {}),
    ...(scan.last !== undefined ? { to: new Date(scan.last).toISOString() } : {}),
    timeZone,
    today: dayOf(now),
    files: scan.files.length,
    users,
    total,
    projects: [...lines]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([project, l]) => ({ project: project === "." ? "" : project, views: l.views, from: new Date(l.from).toISOString() })),
    dashboards,
    unknown: {
      views: unknownTotal,
      top: [...unknown]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, UNKNOWN_SHOWN)
        .map(([key, views]) => {
          // the root as the projects have it: ""
          const [project, dashboard] = key.split("\u0000") as [string, string];
          return { project: project === "." ? "" : project, dashboard, views };
        }),
    },
    problems,
    notes,
  };
}

/** What the reading says about the logs: what stops the counting (problems), and what makes it partial (notes). */
function findings(
  scan: LogScan,
  counted: { total: number; named: number; missing: [string, { last: number; lines: number }][]; other: number; now: number; dayOf: (t: number) => string },
): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const names = (files: Iterable<string>) => [...files].slice(0, 3).join("、") + ([...files].length > 3 ? ` ほか ${[...files].length - 3}` : "");
  for (const f of scan.failed) problems.push(`アクセスログを読めませんでした: ${f}`);
  if (!scan.files.length && !scan.failed.length && !scan.old) problems.push("アクセスログのファイルがありません（IIS は u_ex….log、nginx は access.log を探します）");
  if (scan.noQuery.size) {
    problems.push(`ログに cs-uri-query の項目がないので、どのダッシュボードかわかりません（IIS の「ログ記録」の「フィールドの選択」で URI クエリを足す）: ${names(scan.noQuery)}`);
  }
  if (counted.missing.length) {
    const lines = counted.missing.reduce((a, [, m]) => a + m.lines, 0);
    const places = counted.missing.map(([folder]) => `${folder}${VIEW_FILE}`);
    problems.push(
      `devbi-view.txt がありません（この ${MISSING_DAYS} 日に 404 が ${lines} 行。ビルドした dist/ を全部置いたか確かめてください）: ` +
        places.slice(0, MISSING_SHOWN).join("、") +
        (places.length > MISSING_SHOWN ? ` ほか ${places.length - MISSING_SHOWN}` : ""),
    );
  }
  if (scan.noStatus.size) notes.push(`ログに sc-status の項目がないので、断ったアクセス（401）も数えています: ${names(scan.noStatus)}`);
  if (scan.files.length && !counted.total && !counted.missing.length && !scan.noQuery.size) {
    notes.push("devbi-view.txt の行がありません（ダッシュボードを views: true でビルドしたか、このサーバーのログか確かめてください）");
  }
  if (scan.noUser.size) notes.push(`ログに cs-username の項目がないので、人数は数えられません（回数だけ）: ${names(scan.noUser)}`);
  else if (counted.total && !counted.named) notes.push("ログに名前がないので、人数は数えられません（回数だけ）。サイトに匿名でも入れるときは、Windows 認証にすると数えられます");
  if (scan.first !== undefined && counted.now - scan.first < 90 * DAY) {
    notes.push(`ログは ${counted.dayOf(scan.first)} からなので、90 日の数はそれより後の分だけです`);
  }
  if (counted.other) notes.push(`設定の site と違う場所の devbi-view.txt の行（${counted.other} 行）は、数えていません（同じ名前のほかのサイト）`);
  if (scan.unreadable.size) {
    const lines = [...scan.unreadable.values()].reduce((a, b) => a + b, 0);
    notes.push(`形のわからない行が ${lines} 行ありました（W3C の形でも nginx の combined の形でもない）: ${names(scan.unreadable.keys())}`);
  }
  if (scan.old) notes.push(`${KEPT_DAYS} 日より前に書いたログの ${scan.old} ファイルは、読んでいません`);
  if (scan.badQuery) notes.push(`devbi-view.txt の行のうち ${scan.badQuery} 行は、project と dashboard が読めないので数えていません`);
  return { problems, notes };
}

/** A string as a number below 2^53 (cyrb53): a key that takes less memory than the string. */
function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The day of a time, in a time zone: `2026-12-03`. */
function dayFormat(timeZone: string): (time: number) => string {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (time) => f.format(time);
}

export type { LogScan };
