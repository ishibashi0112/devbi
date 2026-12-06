/**
 * devbi-ssrs-pull: the reports of an SSRS report server, read from its database (ReportServer, SQL Server): every
 * report's .rdl into a folder (in the server's folders), and an inventory (inventory.csv) to choose what to move
 * first: when people last opened each, how often and how many of them (the execution log), its subscriptions, and
 * about how much a person would still have to do after devbi-ssrs. Reads only (SELECT); nothing on the server changes.
 */
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Connection } from "@devbi/server";
import { convertReport, safeName } from "./convert.js";
import { linkOnTheWay } from "./files.js";
import { readRdl, RdlError } from "./rdl.js";

export interface PullOptions {
  /** The report server's database: `mssql://user:password@host/ReportServer` (`?domain=` for a Windows account). */
  db: string;
  /** Where the definitions and inventory.csv go. */
  out: string;
  /** Write over files that are there. */
  force?: boolean;
  /** For tests: what connects to the database. */
  connect?: (url: string) => Promise<Connection>;
  /** Definitions read per query (the server sends each in full; a report with images can be megabytes). Default 50. */
  batch?: number;
  /** And at most this many bytes of them per query (a larger one alone). Default 32 MiB. */
  batchBytes?: number;
}

export type ItemKind = "レポート" | "リンク レポート" | "共有データセット";

export interface InventoryRow {
  /** The item's path on the server (`/販売/受注一覧`). */
  path: string;
  kind: ItemKind;
  hidden: boolean;
  created?: string;
  createdBy?: string;
  modified?: string;
  modifiedBy?: string;
  /** Where its definition was written, relative to `out` (with `/`). */
  file?: string;
  /** A linked report's report (its path). */
  linkedTo?: string;
  /** Times people opened it (not page turns, exports or sorts in the same view, subscriptions or cache refreshes). */
  runs: number;
  /** Runs by subscriptions. */
  subscriptionRuns: number;
  /** Different people who opened it. */
  users: number;
  /** When a person last opened it. */
  lastRun?: string;
  /** The most rows it read in one run. */
  maxRows?: number;
  subscriptions: number;
  /** How the subscriptions deliver (メール, ファイル共有…), each once. */
  delivery: string[];
  /** About how many 手で直すこと devbi-ssrs would list. Undefined: not a report it reads. */
  todos?: number;
  note?: string;
}

export interface PullResult {
  rows: InventoryRow[];
  /** Definitions written, relative to `out` (inventory.csv apart). */
  written: string[];
  /** Files there already (nothing is written then, unless `force`). */
  existing: string[];
  /**
   * The execution log read: its table, its first entry, how many days the server keeps (-1: all of them, 0: none),
   * and whether the server writes it (false: stopped). Undefined: none read.
   */
  log?: { table: string; since?: string; daysKept?: number; enabled?: boolean };
  problems: string[];
}

export class PullError extends Error {}

const DELIVERY: Record<string, string> = {
  "report server email": "メール",
  "report server fileshare": "ファイル共有",
  "report server documentlibrary": "SharePoint のライブラリ",
};

type Values = Record<string, unknown>;

/** Names Windows keeps for devices: a file or folder cannot have them, with any extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** A name's longest part in bytes (file systems allow 255; room for ` (2)` and `.rdl`). */
const MAX_BYTES = 200;

/** A part of a path as a file or folder name, on Windows too. */
export function fileName(part: string): string {
  let s = part.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (s === "") s = "_";
  if (RESERVED.test(s)) s = `${s}_`;
  if (Buffer.byteLength(s) > MAX_BYTES) {
    // Cut it, and keep it apart from others that start the same: a few letters of its hash.
    const hash = createHash("sha1").update(part).digest("hex").slice(0, 8);
    let cut = [...s];
    while (Buffer.byteLength(cut.join("")) > MAX_BYTES - 10) cut = cut.slice(0, -1);
    s = `${cut.join("")}_${hash}`;
  }
  return s;
}

/** `2026-04-01 09:30:00.123` → `2026-04-01 09:30`. */
const minute = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 16) : undefined);
const text = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const id = (v: unknown) => String(v ?? "").toLowerCase();
const count = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v !== "" ? Number(v) : 0);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** SQL Server's "Invalid object name" (208): the table is not there, in any language. */
const missingTable = (e: unknown) => (e as { number?: unknown } | null)?.number === 208 || /Invalid object name|オブジェクト名.*無効/i.test(message(e));
/** A report's name as devbi-ssrs names it from its file (SharePoint mode's names end in .rdl). */
const reportName = (name: string) => safeName(name.replace(/\.(rdl|rsd)$/i, ""));

export async function pullReports(options: PullOptions): Promise<PullResult> {
  const out = path.resolve(options.out);
  const connect = options.connect ?? (async (url: string) => (await import("@devbi/server")).connect(url));
  if (!/^(mssql|sqlserver):/i.test(options.db)) throw new PullError("ReportServer のデータベースは SQL Server です。mssql://ユーザー:パスワード@サーバー/ReportServer の形で書いてください");
  let db: Connection;
  try {
    db = await connect(options.db);
  } catch (e) {
    throw new PullError(`ReportServer のデータベースにつなげません（${message(e)}）`);
  }
  const problems: string[] = [];
  try {
    const rows = async (sql: string): Promise<Values[]> => {
      const r = await db.query(sql, [], { timeoutMs: 600_000 });
      return r.rows.map((values) => Object.fromEntries(r.columns.map((c, i) => [c.name, values[i]])));
    };
    // The list first, without the definitions (those are read a few at a time, below).
    let items: Values[];
    try {
      items = await rows(`SELECT c.ItemID, c.Path, c.Name, c.Type, c.Hidden, c.CreationDate, c.ModifiedDate, c.LinkSourceID,
       cu.UserName AS CreatedBy, mu.UserName AS ModifiedBy, DATALENGTH(c.Content) AS Size
  FROM dbo.Catalog c
  LEFT JOIN dbo.Users cu ON cu.UserID = c.CreatedByID
  LEFT JOIN dbo.Users mu ON mu.UserID = c.ModifiedByID
 WHERE c.Type IN (2, 4, 8)
 ORDER BY c.Path`);
    } catch (e) {
      throw new PullError(`レポートの一覧（dbo.Catalog）を読めません。ReportServer のデータベースにつないでいるか、読む権限があるかを確かめてください（${message(e)}）`);
    }

    // The execution log (the table ExecutionLogStorage since SSRS 2008, ExecutionLog in 2005; since 2008 ExecutionLog
    // is a view kept for old tools, read only when the table is not there): one line per request, so only those that
    // opened a report count (Source 6 is a page turn, export or sort in a view already open; RequestType 0 a person,
    // 1 a subscription, 2 a cache refresh).
    const usage = new Map<string, Values>();
    let log: PullResult["log"];
    const failed: string[] = [];
    for (const table of ["ExecutionLogStorage", "ExecutionLog"]) {
      try {
        const stats = await rows(`SELECT ReportID,
       SUM(CASE WHEN RequestType = 0 THEN 1 ELSE 0 END) AS Runs,
       COUNT(DISTINCT CASE WHEN RequestType = 0 THEN UserName END) AS Users,
       SUM(CASE WHEN RequestType = 1 THEN 1 ELSE 0 END) AS SubscriptionRuns,
       MAX(CASE WHEN RequestType = 0 THEN TimeStart END) AS LastRun,
       MAX([RowCount]) AS MaxRows
  FROM dbo.${table}
 WHERE Source <> 6
 GROUP BY ReportID`);
        for (const s of stats) usage.set(id(s["ReportID"]), s);
        const [first] = await rows(`SELECT MIN(TimeStart) AS Since FROM dbo.${table}`);
        log = { table };
        const since = minute(first?.["Since"])?.slice(0, 10);
        if (since) log.since = since;
        break;
      } catch (e) {
        failed.push(`dbo.${table}: ${message(e)}`);
        if (!missingTable(e)) break; // there but not read (no right, too slow): that is what to fix
      }
    }
    if (!log) problems.push(`実行ログを読めないので、開かれた回数は出していません（${failed.join("、")}）`);
    else {
      try {
        const settings = await rows(`SELECT Name, CAST(Value AS NVARCHAR(100)) AS Value FROM dbo.ConfigurationInfo WHERE Name IN (N'ExecutionLogDaysKept', N'EnableExecutionLogging')`);
        const value = (name: string) => text(settings.find((x) => String(x["Name"]).toLowerCase() === name.toLowerCase())?.["Value"])?.trim();
        const kept = value("ExecutionLogDaysKept");
        if (kept && Number.isInteger(Number(kept))) log.daysKept = Number(kept);
        if (/^false$/i.test(value("EnableExecutionLogging") ?? "")) {
          log.enabled = false;
          problems.push("サーバーの実行ログが止まっています（EnableExecutionLogging が False）。止めてからは数えられないので、開いた回数が 0 でも使われていないとは限りません");
        }
      } catch {
        // not said
      }
    }

    // Subscriptions that deliver (a cache refresh plan is kept in the same table, and the null delivery provider only
    // fills the cache: not ones).
    const subscriptions = new Map<string, Values[]>();
    try {
      for (const s of await rows(`SELECT Report_OID, DeliveryExtension, EventType FROM dbo.Subscriptions`)) {
        const how = String(s["DeliveryExtension"] ?? "").trim();
        if (!how || /^null$/i.test(how) || String(s["EventType"] ?? "") === "RefreshCache") continue;
        const key = id(s["Report_OID"]);
        subscriptions.set(key, [...(subscriptions.get(key) ?? []), s]);
      }
    } catch (e) {
      problems.push(`購読（dbo.Subscriptions）を読めないので、購読の数は出していません（${message(e)}）`);
    }

    const byId = new Map(items.map((i) => [id(i["ItemID"]), i]));
    const reports = items.filter((i) => i["Type"] === 2);
    const nameCount = new Map<string, number>();
    for (const i of reports) {
      const n = reportName(String(i["Name"])).toLowerCase();
      nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
    }
    const dashboards = new Set(reports.map((i) => reportName(String(i["Name"]))));

    // Where each definition goes: the server's folders. A file never takes a folder's name, nor another's.
    const partsOf = (i: Values) => String(i["Path"]).replace(/\.(rdl|rsd)$/i, "").split("/").filter(Boolean).map(fileName);
    const withFile = items.filter((i) => i["Type"] === 2 || i["Type"] === 8);
    const folders = new Set(withFile.flatMap((i) => partsOf(i).slice(0, -1).map((_, n, all) => all.slice(0, n + 1).join("/").toLowerCase())));
    const taken = new Set<string>();
    const fileOf = new Map<string, string>();
    for (const i of withFile) {
      const base = partsOf(i).join("/");
      const ext = i["Type"] === 2 ? "rdl" : "rsd";
      let file = `${base}.${ext}`;
      for (let n = 2; taken.has(file.toLowerCase()) || folders.has(file.toLowerCase()); n++) file = `${base} (${n}).${ext}`;
      taken.add(file.toLowerCase());
      fileOf.set(id(i["ItemID"]), file);
    }

    const inventory: InventoryRow[] = [];
    const rowOf = new Map<string, InventoryRow>();
    for (const i of items) {
      const type = i["Type"];
      const kind: ItemKind = type === 2 ? "レポート" : type === 4 ? "リンク レポート" : "共有データセット";
      const key = id(i["ItemID"]);
      const u = usage.get(key);
      const subs = subscriptions.get(key) ?? [];
      const row: InventoryRow = {
        path: String(i["Path"]),
        kind,
        hidden: i["Hidden"] === true || i["Hidden"] === 1,
        runs: count(u?.["Runs"]),
        subscriptionRuns: count(u?.["SubscriptionRuns"]),
        users: count(u?.["Users"]),
        subscriptions: subs.length,
        delivery: [...new Set(subs.map((s) => DELIVERY[String(s["DeliveryExtension"]).trim().toLowerCase()] ?? String(s["DeliveryExtension"]).trim()))],
      };
      const set = <K extends keyof InventoryRow>(k: K, v: InventoryRow[K] | undefined) => {
        if (v !== undefined) row[k] = v;
      };
      set("created", minute(i["CreationDate"]));
      set("createdBy", text(i["CreatedBy"]));
      set("modified", minute(i["ModifiedDate"]));
      set("modifiedBy", text(i["ModifiedBy"]));
      set("lastRun", minute(u?.["LastRun"]));
      if (u?.["MaxRows"] !== null && u?.["MaxRows"] !== undefined) row.maxRows = count(u["MaxRows"]);
      set("file", fileOf.get(key));
      if (type === 4) {
        const source = byId.get(id(i["LinkSourceID"]));
        if (source) row.linkedTo = String(source["Path"]);
        row.note = "リンク レポート（元のレポートを、別の既定値などで見せるもの）: 元のレポートを移し、違う既定値はリンクの値（#/<名前>?…）か dash.json の params に書きます";
      }
      if (type === 2 && (nameCount.get(reportName(String(i["Name"])).toLowerCase()) ?? 0) > 1) {
        row.note = `同じ名前 ${reportName(String(i["Name"]))} のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）`;
      }
      inventory.push(row);
      rowOf.set(key, row);
    }
    // A report opened only through linked reports would look unused: say so on it.
    const linksTo = new Map<InventoryRow, InventoryRow[]>();
    for (const i of items.filter((x) => x["Type"] === 4)) {
      const source = rowOf.get(id(i["LinkSourceID"]));
      const linked = rowOf.get(id(i["ItemID"]));
      if (source && linked) linksTo.set(source, [...(linksTo.get(source) ?? []), linked]);
    }
    for (const [row, links] of linksTo) {
      const runs = links.reduce((n, l) => n + l.runs, 0);
      addNote(row, `リンク レポート ${links.length} 個からも開かれています${log ? `（人が開いた回数 ${runs}）` : ""}`);
    }

    // Write nothing when a file is there (unless force), never through a link, nor where a folder cannot be made.
    const targets = [...fileOf.values(), "inventory.csv"];
    const existing: string[] = [];
    for (const f of targets) {
      const link = linkOnTheWay(out, f);
      if (link) throw new PullError(`書き出す先がリンクなので、何も書きませんでした（リンクの先のファイルを書き換えないため）: ${link}`);
      const notFolder = fileOnTheWay(out, f);
      if (notFolder) throw new PullError(`フォルダを作るところにファイルがあるので、何も書きませんでした: ${notFolder}`);
      try {
        lstatSync(path.join(out, ...f.split("/")));
        existing.push(f);
      } catch {
        // not there
      }
    }
    const result: PullResult = { rows: inventory, written: [], existing, problems, ...(log ? { log } : {}) };
    if (existing.length && !options.force) return result;

    const write = async (f: string, data: string | Uint8Array) => {
      const at = path.join(out, ...f.split("/"));
      try {
        await mkdir(path.dirname(at), { recursive: true });
        await writeFile(at, data);
      } catch (e) {
        const done = result.written.length ? `（${result.written.length} 個は書きました。直してから --force で取り出し直します）` : "";
        throw new PullError(`${f} を書けませんでした${done}: ${message(e)}`);
      }
    };
    // The definitions, a few at a time (by count and by size): each written as it comes, and read the way devbi-ssrs
    // would.
    const ids = [...fileOf.keys()].filter((x) => /^[0-9a-f-]{36}$/.test(x));
    const most = Math.max(1, options.batch ?? 50);
    const bytes = options.batchBytes ?? 32 * 1024 * 1024;
    const batches: string[][] = [];
    let total = 0;
    for (const x of ids) {
      const size = count(byId.get(x)?.["Size"]);
      const last = batches.at(-1);
      if (last && last.length < most && total + size <= bytes) {
        last.push(x);
        total += size;
      } else {
        batches.push([x]);
        total = size;
      }
    }
    // Reports shown inside others (subreports): not in the execution log on their own.
    const insideOf = new Map<string, string[]>();
    for (const some of batches) {
      let contents: Values[];
      try {
        contents = await rows(`SELECT ItemID, CAST(Content AS VARBINARY(MAX)) AS Content FROM dbo.Catalog WHERE ItemID IN (${some.map((x) => `'${x}'`).join(", ")})`);
      } catch (e) {
        const done = result.written.length ? `（${result.written.length} 個は書きました。--force で取り出し直します）` : "";
        throw new PullError(`レポートの中身（dbo.Catalog の Content）を読めませんでした${done}: ${message(e)}`);
      }
      for (const c of contents) {
        const key = id(c["ItemID"]);
        const row = rowOf.get(key);
        const file = fileOf.get(key);
        if (!row || !file || typeof c["Content"] !== "string") continue;
        const content = Buffer.from(c["Content"], "base64");
        await write(file, content);
        result.written.push(file);
        if (row.kind !== "レポート") continue;
        try {
          const name = reportName(path.posix.basename(file, ".rdl"));
          const report = readRdl(content);
          const folder = row.path.slice(0, row.path.lastIndexOf("/"));
          for (const sub of report.subreports ?? []) {
            const at = (sub.startsWith("/") ? sub : `${folder}/${sub}`).toLowerCase();
            insideOf.set(at, [...new Set([...(insideOf.get(at) ?? []), row.path])]);
          }
          const converted = convertReport(report, { name, source: file, dashboards, connections: {} });
          row.todos = converted.notes.filter((x) => x.level === "todo").length;
        } catch (e) {
          row.note = [`devbi-ssrs で読めません（${e instanceof RdlError ? e.message : message(e)}）`, row.note].filter(Boolean).join("。");
        }
      }
    }
    const written = new Set(result.written);
    for (const row of inventory) {
      const parents = insideOf.get(row.path.toLowerCase());
      if (parents && row.kind === "レポート") addNote(row, `${parents.join("、")} の中にサブレポートとして出ます（親のレポートを開いたときに使われるので、実行ログでは親の回数を見ます）`);
      if (!row.file || written.has(row.file)) continue;
      addNote(row, "中身がないので、ファイルにしていません");
      delete row.file;
    }
    await write("inventory.csv", inventoryCsv(inventory, log));
    return result;
  } finally {
    await db.close();
  }
}

const addNote = (row: InventoryRow, note: string) => {
  row.note = [row.note, note].filter(Boolean).join("。");
};

/** The first part on the way to a file below `root` that is there and not a folder, or undefined. */
function fileOnTheWay(root: string, rel: string): string | undefined {
  let at = root;
  for (const part of rel.split("/").slice(0, -1)) {
    at = path.join(at, part);
    try {
      if (!lstatSync(at).isDirectory()) return at;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The inventory for Excel: UTF-8 with a BOM, one item per line. */
export function inventoryCsv(rows: InventoryRow[], log?: PullResult["log"]): string {
  const window = log ? `（実行ログ${log.since ? ` ${log.since} から` : ""}）` : "（実行ログなし）";
  const head = [
    "パス",
    "種類",
    `人が最後に開いた日時${window}`,
    "人が開いた回数",
    "開いた人の数",
    "購読での実行",
    "最大の行数",
    "購読",
    "購読の配信",
    "手で直すこと（devbi-ssrs の目安）",
    "非表示",
    "リンク レポートの元",
    "ファイル",
    "更新日時",
    "更新した人",
    "作成日時",
    "作成した人",
    "メモ",
  ];
  const cell = (v: unknown) => {
    let s = v === undefined || v === null ? "" : String(v);
    // Text Excel would take for a formula (a name starting with =, +, - or @): as text.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    head,
    ...rows.map((r) => [
      r.path,
      r.kind,
      r.lastRun,
      log ? r.runs : undefined,
      log ? r.users : undefined,
      log ? r.subscriptionRuns : undefined,
      r.maxRows,
      r.subscriptions,
      r.delivery.join("・"),
      r.todos,
      r.hidden ? "はい" : "",
      r.linkedTo,
      r.file,
      r.modified,
      r.modifiedBy,
      r.created,
      r.createdBy,
      r.note,
    ]),
  ];
  return `﻿${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** What devbi-ssrs-pull prints. */
export function formatPull(r: PullResult, options: { out: string; force?: boolean }): string {
  const reports = r.rows.filter((x) => x.kind === "レポート");
  const linked = r.rows.filter((x) => x.kind === "リンク レポート");
  const datasets = r.rows.filter((x) => x.kind === "共有データセット").length;
  const lines: string[] = [];
  const others = [linked.length ? `リンク レポート ${linked.length}` : "", datasets ? `共有データセット ${datasets}` : ""].filter(Boolean).join("、");
  lines.push(`ReportServer のレポート ${reports.length} 個${others ? `（ほかに ${others}）` : ""}`);
  if (r.log) {
    const all = [...reports, ...linked];
    const opened = all.filter((x) => x.runs > 0).length;
    const mailed = all.filter((x) => x.runs === 0 && x.subscriptionRuns > 0).length;
    const d = r.log.daysKept;
    const kept = d === undefined ? "" : d < 0 ? "。サーバーはログを消さない" : d === 0 ? "。サーバーはログを残さない" : `。サーバーは ${d} 日分を残す`;
    const table = r.log.table === "ExecutionLogStorage" ? "" : `dbo.${r.log.table}、`;
    lines.push(`  実行ログ（${table}${r.log.since ? `${r.log.since} から` : "空"}${kept}）: 人が開いたもの ${opened} 個、購読だけで動いたもの ${mailed} 個、どちらもないもの ${all.length - opened - mailed} 個`);
  }
  const subs = r.rows.reduce((n, x) => n + x.subscriptions, 0);
  if (subs) {
    const by = new Map<string, number>();
    for (const x of r.rows) for (const d of x.delivery) by.set(d, (by.get(d) ?? 0) + 1);
    lines.push(`  購読: ${r.rows.filter((x) => x.subscriptions).length} 個のレポートに ${subs} 個（配信: ${[...by].map(([d, n]) => `${d} ${n} 個のレポート`).join("、")}）`);
  }
  if (r.existing.length && !options.force) {
    for (const p of r.problems) lines.push(`  注意: ${p}`);
    lines.push("", "次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:", ...r.existing.slice(0, 20).map((f) => `  ${f}`));
    if (r.existing.length > 20) lines.push(`  ほか ${r.existing.length - 20} 個`);
    return lines.join("\n");
  }
  const t = (f: (n: number) => boolean) => reports.filter((x) => x.todos !== undefined && f(x.todos)).length;
  const unread = reports.filter((x) => x.todos === undefined).length;
  lines.push(`  devbi-ssrs で手で直すこと（目安）: 0 件 ${t((n) => n === 0)} 個、1〜3 件 ${t((n) => n >= 1 && n <= 3)} 個、4 件以上 ${t((n) => n >= 4)} 個${unread ? `、読めない ${unread} 個` : ""}`);
  for (const p of r.problems) lines.push(`  注意: ${p}`);
  lines.push("", `${options.out} に ${r.written.length} 個のファイルと、棚卸しの ${options.out}/inventory.csv（Excel で開けます）を書きました。`);
  lines.push("", `次に: 移すレポートを選んで、devbi-ssrs ${options.out}/<フォルダか .rdl> で書き出します。`);
  return lines.join("\n");
}
