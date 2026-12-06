import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Connection, ResultSet } from "@devbi/server";
import { describe, expect, it } from "vitest";
import { fileName, formatPull, inventoryCsv, pullReports } from "../src/ssrs/pull.js";

// devbi-ssrs-pull against a stand-in for the ReportServer database: the queries it sends, answered as SQL Server would.
const SALES = path.resolve(import.meta.dirname, "../../../examples/sales");
const rdl = (name: string) => readFileSync(path.join(SALES, "ssrs", `${name}.rdl`)).toString("base64");

const ID = { list: "A1B2C3D4-0000-0000-0000-000000000001", detail: "A1B2C3D4-0000-0000-0000-000000000002", linked: "A1B2C3D4-0000-0000-0000-000000000003", ds: "A1B2C3D4-0000-0000-0000-000000000004", broken: "A1B2C3D4-0000-0000-0000-000000000005", old: "A1B2C3D4-0000-0000-0000-000000000006" };

function set(columns: string[], rows: unknown[][]): ResultSet {
  return { columns: columns.map((name) => ({ name, type: "string" })), rows };
}

type Item = [string, string, string, number, boolean, string, string, string | null, string | null, string | null, string | null];

const sqlError = (text: string, number: number) => Object.assign(new Error(text), { number });

function server(options: { noStorage?: boolean; noLog?: boolean; deniedStorage?: boolean; noSubscriptions?: boolean; daysKept?: string | null; logging?: string; items?: Item[] } = {}): { connect: () => Promise<Connection>; sql: string[]; closed: () => boolean } {
  const sql: string[] = [];
  let closed = false;
  const items: Item[] = options.items ?? [
    [ID.list, "/販売/受注一覧", "受注一覧", 2, false, "2013-04-01 09:00:00.000", "2015-06-01 10:30:00.000", null, "CORP\\admin", "CORP\\yamada", rdl("受注一覧")],
    [ID.detail, "/販売/受注明細", "受注明細", 2, true, "2013-04-01 09:00:00.000", "2013-04-01 09:00:00.000", null, "CORP\\admin", "CORP\\admin", rdl("受注明細")],
    [ID.linked, "/営業/関東の受注", "関東の受注", 4, false, "2014-01-01 00:00:00.000", "2014-01-01 00:00:00.000", ID.list, "CORP\\admin", "CORP\\admin", null],
    [ID.ds, "/データセット/地域", "地域", 8, false, "2014-01-01 00:00:00.000", "2014-01-01 00:00:00.000", null, null, null, Buffer.from("<SharedDataSet/>").toString("base64")],
    [ID.broken, "/古い/壊れた: 帳票?", "壊れた: 帳票?", 2, false, "2010-01-01 00:00:00.000", "2010-01-01 00:00:00.000", null, null, null, Buffer.from("<Report><Body>").toString("base64")],
    [ID.old, "/古い/受注一覧", "受注一覧", 2, false, "2010-01-01 00:00:00.000", "2010-01-01 00:00:00.000", null, null, null, rdl("受注一覧")],
  ];
  const connection: Connection = {
    dialect: "mssql",
    async query(text) {
      sql.push(text.replace(/\s+/g, " ").trim());
      // The definitions, a few at a time (SQL Server sends a uniqueidentifier in capitals).
      if (/CAST\(Content AS VARBINARY\(MAX\)\) AS Content FROM dbo\.Catalog WHERE ItemID IN/.test(text)) {
        const ids = new Set([...text.matchAll(/'([0-9a-f-]{36})'/g)].map((m) => m[1]!));
        return set(["ItemID", "Content"], items.filter((i) => ids.has(i[0].toLowerCase())).map((i) => [i[0], i[10]]));
      }
      if (/FROM dbo\.Catalog c/.test(text))
        return set(
          ["ItemID", "Path", "Name", "Type", "Hidden", "CreationDate", "ModifiedDate", "LinkSourceID", "CreatedBy", "ModifiedBy", "Size"],
          items.map((i) => [...i.slice(0, 10), i[10] === null ? null : Buffer.from(i[10], "base64").length]),
        );
      if (/FROM dbo\.ExecutionLogStorage/.test(text) && options.deniedStorage) throw sqlError("The SELECT permission was denied on the object 'ExecutionLogStorage'.", 229);
      if (/FROM dbo\.ExecutionLogStorage/.test(text) && (options.noStorage || options.noLog)) throw sqlError("オブジェクト名 'dbo.ExecutionLogStorage' が無効です。", 208);
      if (/FROM dbo\.ExecutionLog\b/.test(text) && options.noLog) throw sqlError("Invalid object name 'dbo.ExecutionLog'.", 208);
      if (/GROUP BY ReportID/.test(text))
        return set(["ReportID", "Runs", "Users", "SubscriptionRuns", "LastRun", "MaxRows"], [
          [ID.list.toLowerCase(), 120, 14, 20, "2026-12-04 17:45:12.330", 5321],
          [ID.detail, 0, 0, 8, null, 12],
          [ID.linked, 3, 1, 0, "2026-11-01 08:00:00.000", 40],
        ]);
      if (/MIN\(TimeStart\)/.test(text)) return set(["Since"], [["2026-10-07 00:01:02.000"]]);
      if (/ConfigurationInfo/.test(text))
        return set(["Name", "Value"], [
          ["ExecutionLogDaysKept", options.daysKept === undefined ? "60" : options.daysKept],
          ["EnableExecutionLogging", options.logging ?? "True"],
        ]);
      if (/FROM dbo\.Subscriptions/.test(text)) {
        if (options.noSubscriptions) throw new Error("SELECT permission was denied");
        return set(["Report_OID", "DeliveryExtension", "EventType"], [
          [ID.list, "Report Server Email", "TimedSubscription"],
          [ID.list, "Report Server Email", "TimedSubscription"],
          [ID.list, "Report Server FileShare", "SnapshotUpdated"],
          // A cache refresh plan, one with no delivery, and the null delivery provider (fills the cache): not subscriptions.
          [ID.detail, "", "RefreshCache"],
          [ID.detail, null, "TimedSubscription"],
          [ID.detail, "NULL", "TimedSubscription"],
        ]);
      }
      throw new Error(`unexpected: ${text}`);
    },
    async close() {
      closed = true;
    },
  };
  return { connect: async () => connection, sql, closed: () => closed };
}

const tmp = () => mkdtempSync(path.join(tmpdir(), "devbi-ssrs-pull-"));

describe("devbi-ssrs-pull", () => {
  it("writes each report's .rdl in the server's folders, and an inventory to choose what to move first", async () => {
    const out = path.join(tmp(), "ssrs/rdl");
    const s = server();
    const r = await pullReports({ db: "mssql://devbi:x@db/ReportServer", out, connect: s.connect });
    expect(s.closed()).toBe(true);
    // Reads only: SELECTs.
    expect(s.sql.every((q) => q.startsWith("SELECT "))).toBe(true);
    expect(r.written).toEqual(["販売/受注一覧.rdl", "販売/受注明細.rdl", "データセット/地域.rsd", "古い/壊れた_ 帳票_.rdl", "古い/受注一覧.rdl"]);
    expect(readFileSync(path.join(out, "販売/受注一覧.rdl"))).toEqual(readFileSync(path.join(SALES, "ssrs/受注一覧.rdl")));
    expect(r.log).toEqual({ table: "ExecutionLogStorage", since: "2026-10-07", daysKept: 60 });
    const list = r.rows.find((x) => x.path === "/販売/受注一覧")!;
    expect(list).toMatchObject({ kind: "レポート", runs: 120, users: 14, subscriptionRuns: 20, lastRun: "2026-12-04 17:45", maxRows: 5321, subscriptions: 3, delivery: ["メール", "ファイル共有"], todos: 2, modifiedBy: "CORP\\yamada" });
    expect(r.rows.find((x) => x.path === "/販売/受注明細")).toMatchObject({ hidden: true, runs: 0, subscriptionRuns: 8, subscriptions: 0, delivery: [], todos: 0 });
    expect(r.rows.find((x) => x.kind === "リンク レポート")).toMatchObject({ linkedTo: "/販売/受注一覧", runs: 3 });
    expect(r.rows.find((x) => x.kind === "リンク レポート")).not.toHaveProperty("file");
    expect(r.rows.find((x) => x.path.startsWith("/古い/壊れた"))!.note).toMatch(/^devbi-ssrs で読めません/);
    expect(r.rows.find((x) => x.path === "/古い/受注一覧")!.note).toContain("同じ名前 受注一覧 のレポートがほかのフォルダにもあります");

    const csv = readFileSync(path.join(out, "inventory.csv"), "utf8");
    expect(csv.split("\r\n")[0]).toBe(
      "﻿パス,種類,人が最後に開いた日時（実行ログ 2026-10-07 から）,人が開いた回数,開いた人の数,購読での実行,最大の行数,購読,購読の配信,手で直すこと（devbi-ssrs の目安）,非表示,リンク レポートの元,ファイル,更新日時,更新した人,作成日時,作成した人,メモ",
    );
    expect(csv.split("\r\n")[1]).toBe("/販売/受注一覧,レポート,2026-12-04 17:45,120,14,20,5321,3,メール・ファイル共有,2,,,販売/受注一覧.rdl,2015-06-01 10:30,CORP\\yamada,2013-04-01 09:00,CORP\\admin,同じ名前 受注一覧 のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）。リンク レポート 1 個からも開かれています（人が開いた回数 3）");
    expect(formatPull(r, { out: "ssrs/rdl" })).toBe(
      [
        "ReportServer のレポート 4 個（ほかに リンク レポート 1、共有データセット 1）",
        "  実行ログ（2026-10-07 から。サーバーは 60 日分を残す）: 人が開いたもの 2 個、購読だけで動いたもの 1 個、どちらもないもの 2 個",
        "  購読: 1 個のレポートに 3 個（配信: メール 1 個のレポート、ファイル共有 1 個のレポート）",
        "  devbi-ssrs で手で直すこと（目安）: 0 件 1 個、1〜3 件 2 個、4 件以上 0 個、読めない 1 個",
        "",
        "ssrs/rdl に 5 個のファイルと、棚卸しの ssrs/rdl/inventory.csv（Excel で開けます）を書きました。",
        "",
        "次に: 移すレポートを選んで、devbi-ssrs ssrs/rdl/<フォルダか .rdl> で書き出します。",
      ].join("\n"),
    );

    // The definitions are read a few at a time, by id; the list without them.
    expect(s.sql.filter((q) => q.includes("CAST(Content AS VARBINARY(MAX))"))).toHaveLength(1);
    expect(s.sql.find((q) => q.includes("FROM dbo.Catalog c"))!.replace("DATALENGTH(c.Content) AS Size", "")).not.toContain("Content");
    // Opens by people only: not page turns, exports or sorts in a view already open, nor subscriptions.
    expect(s.sql.find((q) => q.includes("GROUP BY ReportID"))).toContain("WHERE Source <> 6");

    // Again: the files are there, so nothing is written (unless --force).
    const again = await pullReports({ db: "mssql://devbi:x@db/ReportServer", out, connect: server().connect });
    expect(again.existing).toHaveLength(6);
    expect(again.existing).toContain("inventory.csv");
    expect(again.written).toEqual([]);
    expect(formatPull(again, { out: "ssrs/rdl" })).toContain("次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:\n  販売/受注一覧.rdl");
    const forced = await pullReports({ db: "mssql://devbi:x@db/ReportServer", out, force: true, connect: server().connect });
    expect(forced.written).toHaveLength(5);
  });

  it("the inventory keeps names Excel would read as formulas as text", () => {
    const row = { path: "/=HYPERLINK(1)", kind: "レポート" as const, hidden: false, runs: 0, subscriptionRuns: 0, users: 0, subscriptions: 0, delivery: [], createdBy: "+x" };
    expect(inventoryCsv([{ ...row, modifiedBy: "=cmd" }]).split("\r\n")[1]).toBe("/=HYPERLINK(1),レポート,,,,,,0,,,,,,,'=cmd,,'+x,");
  });

  it("SSRS 2005: the execution log is ExecutionLog. Without a log or subscriptions to read, it says so", async () => {
    const old = await pullReports({ db: "sqlserver://x@db/ReportServer", out: tmp(), connect: server({ noStorage: true }).connect });
    expect(old.log?.table).toBe("ExecutionLog");
    expect(formatPull(old, { out: "x" })).toContain("  実行ログ（dbo.ExecutionLog、2026-10-07 から。サーバーは 60 日分を残す）: ");
    // The table there but not read: not the view kept for old tools (it counts otherwise), but why.
    const denied = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ deniedStorage: true }).connect });
    expect(denied.log).toBeUndefined();
    expect(denied.problems).toEqual(["実行ログを読めないので、開かれた回数は出していません（dbo.ExecutionLogStorage: The SELECT permission was denied on the object 'ExecutionLogStorage'.）"]);
    const none = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ noLog: true, noSubscriptions: true }).connect });
    expect(none.log).toBeUndefined();
    expect(none.problems).toEqual([
      "実行ログを読めないので、開かれた回数は出していません（dbo.ExecutionLogStorage: オブジェクト名 'dbo.ExecutionLogStorage' が無効です。、dbo.ExecutionLog: Invalid object name 'dbo.ExecutionLog'.）",
      "購読（dbo.Subscriptions）を読めないので、購読の数は出していません（SELECT permission was denied）",
    ]);
    expect(inventoryCsv(none.rows, none.log).split("\r\n")[0]).toContain("人が最後に開いた日時（実行ログなし）");
    expect(inventoryCsv(none.rows, none.log).split("\r\n")[1]).toBe("/販売/受注一覧,レポート,,,,,,0,,2,,,販売/受注一覧.rdl,2015-06-01 10:30,CORP\\yamada,2013-04-01 09:00,CORP\\admin,同じ名前 受注一覧 のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）。リンク レポート 1 個からも開かれています");
    expect(formatPull(none, { out: "x" })).toContain("  注意: 購読（dbo.Subscriptions）を読めないので、購読の数は出していません（SELECT permission was denied）");
  });

  it("says when the server keeps the log for good, or not at all", async () => {
    const forever = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ daysKept: "-1" }).connect });
    expect(forever.log?.daysKept).toBe(-1);
    expect(formatPull(forever, { out: "x" })).toContain("  実行ログ（2026-10-07 から。サーバーはログを消さない）: ");
    const never = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ daysKept: "0" }).connect });
    expect(formatPull(never, { out: "x" })).toContain("  実行ログ（2026-10-07 から。サーバーはログを残さない）: ");
    const unsaid = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ daysKept: null }).connect });
    expect(unsaid.log).not.toHaveProperty("daysKept");
    expect(formatPull(unsaid, { out: "x" })).toContain("  実行ログ（2026-10-07 から）: ");
    const stopped = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ logging: "False" }).connect });
    expect(stopped.log?.enabled).toBe(false);
    expect(formatPull(stopped, { out: "x" })).toContain("  注意: サーバーの実行ログが止まっています（EnableExecutionLogging が False）。止めてからは数えられないので、開いた回数が 0 でも使われていないとは限りません");
  });

  it("reads the definitions a few at a time and writes each as it comes", async () => {
    const s = server();
    const out = tmp();
    const r = await pullReports({ db: "mssql://x@db/ReportServer", out, batch: 2, connect: s.connect });
    expect(s.sql.filter((q) => q.includes("CAST(Content AS VARBINARY(MAX))"))).toHaveLength(3);
    expect(r.written).toHaveLength(5);
    expect(existsSync(path.join(out, "古い/受注一覧.rdl"))).toBe(true);
    // And by size: a large one alone (the sample reports are a few kilobytes; the dataset 16 bytes).
    const small = server();
    await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), batchBytes: 100, connect: small.connect });
    expect(small.sql.filter((q) => q.includes("CAST(Content AS VARBINARY(MAX))")).map((q) => q.match(/'[0-9a-f-]{36}'/g)!.length)).toEqual([1, 1, 2, 1]);
  });

  it("a report only shown inside others (a subreport) says where", async () => {
    const report = (inside: string) =>
      Buffer.from(`<Report xmlns="http://schemas.microsoft.com/sqlserver/reporting/2016/01/reportdefinition"><ReportSections><ReportSection><Body><ReportItems>${inside}</ReportItems></Body></ReportSection></ReportSections></Report>`).toString("base64");
    const item = (n: number, p: string, body: string): Item => [`A1B2C3D4-0000-0000-0000-00000000020${n}`, p, p.split("/").pop()!, 2, false, "2010-01-01 00:00:00.000", "2010-01-01 00:00:00.000", null, null, null, body];
    const r = await pullReports({
      db: "mssql://x@db/ReportServer",
      out: tmp(),
      connect: server({
        items: [
          item(1, "/販売/親", report(`<Subreport Name="a"><ReportName>明細</ReportName></Subreport><Subreport Name="b"><ReportName>/共通/ヘッダー</ReportName></Subreport>`)),
          item(2, "/販売/明細", report("")),
          item(3, "/共通/ヘッダー", report("")),
        ],
      }).connect,
    });
    expect(r.rows.map((x) => [x.path, x.note])).toEqual([
      ["/販売/親", undefined],
      ["/販売/明細", "/販売/親 の中にサブレポートとして出ます（親のレポートを開いたときに使われるので、実行ログでは親の回数を見ます）"],
      ["/共通/ヘッダー", "/販売/親 の中にサブレポートとして出ます（親のレポートを開いたときに使われるので、実行ログでは親の回数を見ます）"],
    ]);
  });

  it("names that a folder cannot hold: Windows' device names, long names, a report and a folder or two reports with one name", async () => {
    expect(fileName("CON")).toBe("CON_");
    expect(fileName("nul.txt")).toBe("nul.txt_");
    expect(fileName("com1")).toBe("com1_");
    expect(fileName("console")).toBe("console");
    expect(fileName("受注. ")).toBe("受注");
    expect(fileName("..")).toBe("_");
    const long = fileName("売".repeat(100));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(long).toMatch(/^売+_[0-9a-f]{8}$/);
    expect(fileName(`${"売".repeat(100)}2`)).not.toBe(long);

    const content = Buffer.from("<Report/>").toString("base64");
    const item = (n: number, p: string, type = 2, body: string | null = content): Item => [`A1B2C3D4-0000-0000-0000-00000000010${n}`, p, p.split("/").pop()!, type, false, "2010-01-01 00:00:00.000", "2010-01-01 00:00:00.000", null, null, null, body];
    const out = tmp();
    const r = await pullReports({
      db: "mssql://x@db/ReportServer",
      out,
      connect: server({
        items: [
          // SharePoint mode: names end in .rdl.
          item(1, "/販売/受注.rdl"),
          item(2, "/販売/受注"),
          // A report whose name is a folder's.
          item(3, "/月次"),
          item(4, "/月次/売上"),
          item(5, "/aux"),
          item(6, "/空のレポート", 2, null),
        ],
      }).connect,
    });
    expect(r.rows.map((x) => x.file ?? null)).toEqual(["販売/受注.rdl", "販売/受注 (2).rdl", "月次.rdl", "月次/売上.rdl", "aux_.rdl", null]);
    expect(r.written).toEqual(["販売/受注.rdl", "販売/受注 (2).rdl", "月次.rdl", "月次/売上.rdl", "aux_.rdl"]);
    expect(r.rows.at(-1)!.note).toBe("中身がないので、ファイルにしていません");
    expect(existsSync(path.join(out, "inventory.csv"))).toBe(true);
  });

  it("an inventory there is not written over either; a file it cannot write is said plainly", async () => {
    const out = tmp();
    writeFileSync(path.join(out, "inventory.csv"), "mine");
    const r = await pullReports({ db: "mssql://x@db/ReportServer", out, connect: server().connect });
    expect(r.existing).toEqual(["inventory.csv"]);
    expect(r.written).toEqual([]);
    expect(readFileSync(path.join(out, "inventory.csv"), "utf8")).toBe("mine");

    // A file where a folder should be: nothing is written.
    const blocked = tmp();
    writeFileSync(path.join(blocked, "古い"), "");
    await expect(pullReports({ db: "mssql://x@db/ReportServer", out: blocked, connect: server().connect })).rejects.toThrow(`フォルダを作るところにファイルがあるので、何も書きませんでした: ${path.join(blocked, "古い")}`);
    expect(existsSync(path.join(blocked, "販売"))).toBe(false);
    // A file that cannot be written: how many were.
    const half = tmp();
    mkdirSync(path.join(half, "古い/受注一覧.rdl"), { recursive: true });
    await expect(pullReports({ db: "mssql://x@db/ReportServer", out: half, force: true, connect: server().connect })).rejects.toThrow(/^古い\/受注一覧\.rdl を書けませんでした（4 個は書きました。直してから --force で取り出し直します）: /);
  });

  it("only SQL Server; says when it cannot connect; never writes through a link", async () => {
    await expect(pullReports({ db: "postgres://x@db/r", out: tmp() })).rejects.toThrow("ReportServer のデータベースは SQL Server です");
    const refused = async (): Promise<Connection> => {
      throw new Error("Login failed for user 'x'.");
    };
    await expect(pullReports({ db: "mssql://x@db/r", out: tmp(), connect: refused })).rejects.toThrow("ReportServer のデータベースにつなげません（Login failed for user 'x'.）");
    const out = tmp();
    mkdirSync(path.join(out, "販売"));
    writeFileSync(path.join(out, "target.txt"), "keep");
    symlinkSync(path.join(out, "target.txt"), path.join(out, "販売/受注一覧.rdl"));
    await expect(pullReports({ db: "mssql://x@db/ReportServer", out, force: true, connect: server().connect })).rejects.toThrow("書き出す先がリンクなので、何も書きませんでした");
    expect(readFileSync(path.join(out, "target.txt"), "utf8")).toBe("keep");
    expect(existsSync(path.join(out, "inventory.csv"))).toBe(false);

    // A folder on the way that is a link: nothing is written there.
    const elsewhere = tmp();
    const via = tmp();
    symlinkSync(elsewhere, path.join(via, "販売"));
    await expect(pullReports({ db: "mssql://x@db/ReportServer", out: via, force: true, connect: server().connect })).rejects.toThrow(`書き出す先がリンクなので、何も書きませんでした（リンクの先のファイルを書き換えないため）: ${path.join(via, "販売")}`);
    expect(existsSync(path.join(elsewhere, "受注一覧.rdl"))).toBe(false);
    expect(existsSync(path.join(via, "inventory.csv"))).toBe(false);
  });
});
