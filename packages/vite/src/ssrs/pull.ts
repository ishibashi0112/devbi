/**
 * devbi-ssrs-pull: the reports of an SSRS report server, read from its database (ReportServer, SQL Server): every
 * report's .rdl into a folder (in the server's folders), and an inventory (inventory.csv) to choose what to move
 * first: when each was last opened, how often and by how many people (the execution log), its subscriptions, and how
 * much a person would still have to do after devbi-ssrs. Reads only (SELECT); nothing on the server changes.
 */
import { lstatSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Connection } from "@devbi/server";
import { convertReport, safeName } from "./convert.js";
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
  /** Runs in the execution log (all of them: by people and by subscriptions). */
  runs: number;
  /** Of those, by subscriptions. */
  subscriptionRuns: number;
  /** Different people who ran it. */
  users: number;
  lastRun?: string;
  /** The most rows it read in one run. */
  maxRows?: number;
  subscriptions: number;
  /** How the subscriptions deliver (メール, ファイル共有…), each once. */
  delivery: string[];
  /** devbi-ssrs's 手で直すこと for this report. Undefined: not a report it reads. */
  todos?: number;
  note?: string;
}

export interface PullResult {
  rows: InventoryRow[];
  /** Files written, relative to `out`. */
  written: string[];
  /** Files there already (nothing is written then, unless `force`). */
  existing: string[];
  /** The execution log read: its table, its first entry, and how many days the server keeps. Undefined: none read. */
  log?: { table: string; since?: string; daysKept?: number };
  problems: string[];
  /** inventory.csv, relative to `out` (undefined when nothing was written). */
  inventory?: string;
}

export class PullError extends Error {}

const DELIVERY: Record<string, string> = {
  "report server email": "メール",
  "report server fileshare": "ファイル共有",
  "report server documentlibrary": "SharePoint のライブラリ",
  null: "キャッシュの更新",
};

type Record_ = Record<string, unknown>;

/** A part of a path as a file or folder name on Windows too. */
function fileName(part: string): string {
  const s = part.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  return s === "" ? "_" : s;
}

/** `2026-04-01 09:30:00.123` → `2026-04-01 09:30`. */
const minute = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 16) : undefined);
const text = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const id = (v: unknown) => String(v ?? "").toLowerCase();
const count = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v !== "" ? Number(v) : 0);

export async function pullReports(options: PullOptions): Promise<PullResult> {
  const out = path.resolve(options.out);
  const connect = options.connect ?? (async (url: string) => (await import("@devbi/server")).connect(url));
  if (!/^mssql:/i.test(options.db)) throw new PullError("ReportServer のデータベースは SQL Server です。mssql://ユーザー:パスワード@サーバー/ReportServer の形で書いてください");
  let db: Connection;
  try {
    db = await connect(options.db);
  } catch (e) {
    throw new PullError(`ReportServer のデータベースにつなげません（${e instanceof Error ? e.message : String(e)}）`);
  }
  const problems: string[] = [];
  try {
    const rows = async (sql: string): Promise<Record_[]> => {
      const r = await db.query(sql, [], { timeoutMs: 600_000 });
      return r.rows.map((values) => Object.fromEntries(r.columns.map((c, i) => [c.name, values[i]])));
    };
    let items: Record_[];
    try {
      items = await rows(`SELECT c.ItemID, c.Path, c.Name, c.Type, c.Hidden, c.CreationDate, c.ModifiedDate, c.LinkSourceID,
       cu.UserName AS CreatedBy, mu.UserName AS ModifiedBy, CAST(c.Content AS VARBINARY(MAX)) AS Content
  FROM dbo.Catalog c
  LEFT JOIN dbo.Users cu ON cu.UserID = c.CreatedByID
  LEFT JOIN dbo.Users mu ON mu.UserID = c.ModifiedByID
 WHERE c.Type IN (2, 4, 8)
 ORDER BY c.Path`);
    } catch (e) {
      throw new PullError(`レポートの一覧（dbo.Catalog）を読めません。ReportServer のデータベースにつないでいるか、読む権限があるかを確かめてください（${e instanceof Error ? e.message : String(e)}）`);
    }

    // The execution log: ExecutionLogStorage since SSRS 2008 R2, ExecutionLog before.
    const usage = new Map<string, Record_>();
    let log: PullResult["log"];
    for (const table of ["ExecutionLogStorage", "ExecutionLog"]) {
      try {
        const stats = await rows(`SELECT ReportID, COUNT(*) AS Runs, COUNT(DISTINCT UserName) AS Users,
       SUM(CASE WHEN RequestType = 1 THEN 1 ELSE 0 END) AS SubscriptionRuns, MAX(TimeStart) AS LastRun, MAX([RowCount]) AS MaxRows
  FROM dbo.${table}
 GROUP BY ReportID`);
        for (const s of stats) usage.set(id(s["ReportID"]), s);
        const [first] = await rows(`SELECT MIN(TimeStart) AS Since FROM dbo.${table}`);
        log = { table };
        const since = minute(first?.["Since"])?.slice(0, 10);
        if (since) log.since = since;
        break;
      } catch {
        // the other table, or none
      }
    }
    if (!log) problems.push("実行ログ（dbo.ExecutionLogStorage）を読めないので、開かれた回数は出していません");
    else {
      try {
        const [kept] = await rows(`SELECT CAST(Value AS NVARCHAR(100)) AS Value FROM dbo.ConfigurationInfo WHERE Name = N'ExecutionLogDaysKept'`);
        const n = Number(kept?.["Value"]);
        if (Number.isFinite(n) && kept?.["Value"] !== null) log.daysKept = n;
      } catch {
        // not said
      }
    }

    const subscriptions = new Map<string, Record_[]>();
    try {
      for (const s of await rows(`SELECT Report_OID, DeliveryExtension FROM dbo.Subscriptions`)) {
        const key = id(s["Report_OID"]);
        subscriptions.set(key, [...(subscriptions.get(key) ?? []), s]);
      }
    } catch {
      problems.push("購読（dbo.Subscriptions）を読めないので、購読の数は出していません");
    }

    const byId = new Map(items.map((i) => [id(i["ItemID"]), i]));
    const files = new Map<string, Uint8Array>();
    const names = new Map<string, number>();
    for (const i of items) if (i["Type"] === 2) names.set(safeName(String(i["Name"])).toLowerCase(), (names.get(safeName(String(i["Name"])).toLowerCase()) ?? 0) + 1);
    const dashboards = new Set(items.filter((i) => i["Type"] === 2).map((i) => safeName(String(i["Name"]))));
    const inventory: InventoryRow[] = [];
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
        delivery: [...new Set(subs.map((s) => DELIVERY[String(s["DeliveryExtension"]).toLowerCase()] ?? String(s["DeliveryExtension"])))],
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
      if (type === 4) {
        const source = byId.get(id(i["LinkSourceID"]));
        if (source) row.linkedTo = String(source["Path"]);
        row.note = "リンク レポート（元のレポートを、別の既定値などで見せるもの）: 元のレポートを移し、違う既定値はリンクの値（#/<名前>?…）か dash.json の params に書きます";
      }
      const content = typeof i["Content"] === "string" && i["Content"] !== "" ? Buffer.from(i["Content"], "base64") : undefined;
      if (content && type !== 4) {
        // (SharePoint mode's paths are addresses ending in the file's own name: …/受注一覧.rdl)
        const parts = row.path.replace(/\.(rdl|rsd)$/i, "").split("/").filter(Boolean);
        let file = `${parts.map(fileName).join("/")}.${type === 2 ? "rdl" : "rsd"}`;
        for (let n = 2; files.has(file.toLowerCase()); n++) file = file.replace(/( \(\d+\))?(\.\w+)$/, ` (${n})$2`);
        files.set(file.toLowerCase(), content);
        row.file = file;
        if (type === 2) {
          const name = safeName(path.posix.basename(file).replace(/\.rdl$/i, ""));
          try {
            const c = convertReport(readRdl(content), { name, source: file, dashboards, connections: {} });
            row.todos = c.notes.filter((n) => n.level === "todo").length;
          } catch (e) {
            row.note = `devbi-ssrs で読めません（${e instanceof RdlError ? e.message : e instanceof Error ? e.message : String(e)}）`;
          }
          if ((names.get(name.toLowerCase()) ?? 0) > 1) {
            row.note = [row.note, `同じ名前 ${name} のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）`].filter(Boolean).join("。");
          }
        }
      }
      inventory.push(row);
    }

    // Write nothing when a file is there (unless force), and never through a link.
    const targets = [...[...files.keys()].map((k) => inventory.find((r) => r.file?.toLowerCase() === k)!.file!), "inventory.csv"];
    const existing: string[] = [];
    for (const f of targets) {
      const at = path.join(out, ...f.split("/"));
      let stat;
      try {
        stat = lstatSync(at);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) throw new PullError(`書き出す先がリンクなので、何も書きませんでした（リンクの先のファイルを書き換えないため）: ${at}`);
      if (f !== "inventory.csv") existing.push(f);
    }
    const result: PullResult = { rows: inventory, written: [], existing, problems, ...(log ? { log } : {}) };
    if (existing.length && !options.force) return result;
    for (const f of targets) {
      const at = path.join(out, ...f.split("/"));
      await mkdir(path.dirname(at), { recursive: true });
      await writeFile(at, f === "inventory.csv" ? inventoryCsv(inventory, log) : files.get(f.toLowerCase())!);
      if (f !== "inventory.csv") result.written.push(f);
    }
    result.inventory = "inventory.csv";
    return result;
  } finally {
    await db.close();
  }
}

/** The inventory for Excel: UTF-8 with a BOM, one item per line. */
export function inventoryCsv(rows: InventoryRow[], log?: PullResult["log"]): string {
  const window = log ? `（実行ログ${log.since ? ` ${log.since} から` : ""}）` : "（実行ログなし）";
  const head = [
    "パス",
    "種類",
    `最後に開かれた日時${window}`,
    "開かれた回数",
    "開いた人の数",
    "うち購読での実行",
    "最大の行数",
    "購読",
    "購読の配信",
    "手で直すこと（devbi-ssrs）",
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
  const lines = [head, ...rows.map((r) => [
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
  ])];
  return `﻿${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** What devbi-ssrs-pull prints. */
export function formatPull(r: PullResult, options: { out: string; force?: boolean }): string {
  const reports = r.rows.filter((x) => x.kind === "レポート");
  const linked = r.rows.filter((x) => x.kind === "リンク レポート").length;
  const datasets = r.rows.filter((x) => x.kind === "共有データセット").length;
  const lines: string[] = [];
  const others = [linked ? `リンク レポート ${linked}` : "", datasets ? `共有データセット ${datasets}` : ""].filter(Boolean).join("、");
  lines.push(`ReportServer のレポート ${reports.length} 個${others ? `（ほかに ${others}）` : ""}`);
  if (r.log) {
    const opened = r.rows.filter((x) => x.kind !== "共有データセット" && x.runs > 0).length;
    const all = reports.length + linked;
    const kept = r.log.daysKept !== undefined ? `。サーバーは ${r.log.daysKept} 日分を残す` : "";
    lines.push(`  実行ログ（${r.log.since ? `${r.log.since} から` : "空"}${kept}）: 開かれたもの ${opened} 個、開かれていないもの ${all - opened} 個`);
  }
  const subs = r.rows.reduce((n, x) => n + x.subscriptions, 0);
  if (subs) {
    const by = new Map<string, number>();
    for (const x of r.rows) for (const d of x.delivery) by.set(d, (by.get(d) ?? 0) + 1);
    lines.push(`  購読: ${r.rows.filter((x) => x.subscriptions).length} 個のレポートに ${subs} 個（${[...by].map(([d, n]) => `${d} ${n}`).join("、")}）`);
  }
  const t = (f: (n: number) => boolean) => reports.filter((x) => x.todos !== undefined && f(x.todos)).length;
  const unread = reports.filter((x) => x.todos === undefined).length;
  lines.push(`  devbi-ssrs で手で直すこと: 0 件 ${t((n) => n === 0)} 個、1〜3 件 ${t((n) => n >= 1 && n <= 3)} 個、4 件以上 ${t((n) => n >= 4)} 個${unread ? `、読めない ${unread} 個` : ""}`);
  for (const p of r.problems) lines.push(`  注意: ${p}`);
  lines.push("");
  if (r.existing.length && !options.force) {
    lines.push("次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:", ...r.existing.slice(0, 20).map((f) => `  ${f}`));
    if (r.existing.length > 20) lines.push(`  ほか ${r.existing.length - 20} 個`);
    return lines.join("\n");
  }
  lines.push(`${options.out} に ${r.written.length} 個のファイルと、棚卸しの ${options.out}/inventory.csv（Excel で開けます）を書きました。`);
  lines.push("", `次に: 移すレポートを選んで、devbi-ssrs ${options.out}/<フォルダか .rdl> で書き出します。`);
  return lines.join("\n");
}

