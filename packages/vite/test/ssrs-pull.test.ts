import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Connection, ResultSet } from "@devbi/server";
import { describe, expect, it } from "vitest";
import { formatPull, inventoryCsv, pullReports } from "../src/ssrs/pull.js";

// devbi-ssrs-pull against a stand-in for the ReportServer database: the queries it sends, answered as SQL Server would.
const SALES = path.resolve(import.meta.dirname, "../../../examples/sales");
const rdl = (name: string) => readFileSync(path.join(SALES, "ssrs", `${name}.rdl`)).toString("base64");

const ID = { list: "A1B2C3D4-0000-0000-0000-000000000001", detail: "A1B2C3D4-0000-0000-0000-000000000002", linked: "A1B2C3D4-0000-0000-0000-000000000003", ds: "A1B2C3D4-0000-0000-0000-000000000004", broken: "A1B2C3D4-0000-0000-0000-000000000005", old: "A1B2C3D4-0000-0000-0000-000000000006" };

function set(columns: string[], rows: unknown[][]): ResultSet {
  return { columns: columns.map((name) => ({ name, type: "string" })), rows };
}

function server(options: { noStorage?: boolean; noLog?: boolean; noSubscriptions?: boolean } = {}): { connect: () => Promise<Connection>; sql: string[]; closed: () => boolean } {
  const sql: string[] = [];
  let closed = false;
  const items = [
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
      if (/FROM dbo\.Catalog/.test(text))
        return set(["ItemID", "Path", "Name", "Type", "Hidden", "CreationDate", "ModifiedDate", "LinkSourceID", "CreatedBy", "ModifiedBy", "Content"], items);
      if (/FROM dbo\.ExecutionLogStorage/.test(text) && (options.noStorage || options.noLog)) throw new Error("Invalid object name 'dbo.ExecutionLogStorage'.");
      if (/FROM dbo\.ExecutionLog\b/.test(text) && options.noLog) throw new Error("Invalid object name 'dbo.ExecutionLog'.");
      if (/GROUP BY ReportID/.test(text))
        return set(["ReportID", "Runs", "Users", "SubscriptionRuns", "LastRun", "MaxRows"], [
          [ID.list.toLowerCase(), 120, 14, 20, "2026-12-04 17:45:12.330", 5321],
          [ID.linked, 3, 1, 0, "2026-11-01 08:00:00.000", 40],
        ]);
      if (/MIN\(TimeStart\)/.test(text)) return set(["Since"], [["2026-10-07 00:01:02.000"]]);
      if (/ConfigurationInfo/.test(text)) return set(["Value"], [["60"]]);
      if (/FROM dbo\.Subscriptions/.test(text)) {
        if (options.noSubscriptions) throw new Error("SELECT permission was denied");
        return set(["Report_OID", "DeliveryExtension"], [
          [ID.list, "Report Server Email"],
          [ID.list, "Report Server Email"],
          [ID.list, "Report Server FileShare"],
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
    expect(r.rows.find((x) => x.path === "/販売/受注明細")).toMatchObject({ hidden: true, runs: 0, todos: 0 });
    expect(r.rows.find((x) => x.kind === "リンク レポート")).toMatchObject({ linkedTo: "/販売/受注一覧", runs: 3 });
    expect(r.rows.find((x) => x.kind === "リンク レポート")).not.toHaveProperty("file");
    expect(r.rows.find((x) => x.path.startsWith("/古い/壊れた"))!.note).toMatch(/^devbi-ssrs で読めません/);
    expect(r.rows.find((x) => x.path === "/古い/受注一覧")!.note).toContain("同じ名前 受注一覧 のレポートがほかのフォルダにもあります");

    const csv = readFileSync(path.join(out, "inventory.csv"), "utf8");
    expect(csv.startsWith("﻿パス,種類,最後に開かれた日時（実行ログ 2026-10-07 から）,開かれた回数,")).toBe(true);
    expect(csv.split("\r\n")[1]).toBe("/販売/受注一覧,レポート,2026-12-04 17:45,120,14,20,5321,3,メール・ファイル共有,2,,,販売/受注一覧.rdl,2015-06-01 10:30,CORP\\yamada,2013-04-01 09:00,CORP\\admin,同じ名前 受注一覧 のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）");
    expect(formatPull(r, { out: "ssrs/rdl" })).toBe(
      [
        "ReportServer のレポート 4 個（ほかに リンク レポート 1、共有データセット 1）",
        "  実行ログ（2026-10-07 から。サーバーは 60 日分を残す）: 開かれたもの 2 個、開かれていないもの 3 個",
        "  購読: 1 個のレポートに 3 個（メール 1、ファイル共有 1）",
        "  devbi-ssrs で手で直すこと: 0 件 1 個、1〜3 件 2 個、4 件以上 0 個、読めない 1 個",
        "",
        "ssrs/rdl に 5 個のファイルと、棚卸しの ssrs/rdl/inventory.csv（Excel で開けます）を書きました。",
        "",
        "次に: 移すレポートを選んで、devbi-ssrs ssrs/rdl/<フォルダか .rdl> で書き出します。",
      ].join("\n"),
    );

    // Again: the files are there, so nothing is written (unless --force).
    const again = await pullReports({ db: "mssql://devbi:x@db/ReportServer", out, connect: server().connect });
    expect(again.existing).toHaveLength(5);
    expect(again.written).toEqual([]);
    expect(formatPull(again, { out: "ssrs/rdl" })).toContain("次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:\n  販売/受注一覧.rdl");
    const forced = await pullReports({ db: "mssql://devbi:x@db/ReportServer", out, force: true, connect: server().connect });
    expect(forced.written).toHaveLength(5);
  });

  it("the inventory keeps names Excel would read as formulas as text", () => {
    const row = { path: "/=HYPERLINK(1)", kind: "レポート" as const, hidden: false, runs: 0, subscriptionRuns: 0, users: 0, subscriptions: 0, delivery: [], createdBy: "+x" };
    expect(inventoryCsv([{ ...row, modifiedBy: "=cmd" }]).split("\r\n")[1]).toBe("/=HYPERLINK(1),レポート,,,,,,0,,,,,,,'=cmd,,'+x,");
  });

  it("SSRS 2008 and before: the execution log is ExecutionLog. Without a log or subscriptions to read, it says so", async () => {
    const old = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ noStorage: true }).connect });
    expect(old.log?.table).toBe("ExecutionLog");
    const none = await pullReports({ db: "mssql://x@db/ReportServer", out: tmp(), connect: server({ noLog: true, noSubscriptions: true }).connect });
    expect(none.log).toBeUndefined();
    expect(none.problems).toEqual(["実行ログ（dbo.ExecutionLogStorage）を読めないので、開かれた回数は出していません", "購読（dbo.Subscriptions）を読めないので、購読の数は出していません"]);
    expect(inventoryCsv(none.rows, none.log).split("\r\n")[1]).toBe("/販売/受注一覧,レポート,,,,,,0,,2,,,販売/受注一覧.rdl,2015-06-01 10:30,CORP\\yamada,2013-04-01 09:00,CORP\\admin,同じ名前 受注一覧 のレポートがほかのフォルダにもあります（devbi-ssrs では 1 つずつ --name で名前を付けます）");
    expect(formatPull(none, { out: "x" })).toContain("  注意: 購読（dbo.Subscriptions）を読めないので、購読の数は出していません");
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
  });
});
