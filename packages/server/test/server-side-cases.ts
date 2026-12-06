// The server-side table's requests (api/rows, api/values, api/aggregate, api/query with the table's filters) on a real
// database: the same cases on SQLite (server.test.ts), PostgreSQL (postgres.test.ts), and SQL Server, MySQL, MariaDB
// and Oracle (databases.test.ts). They read the sample's tables; the answers are worked out here from the sample's
// SQLite file, the way the spreadsheet-grid filters and sorts in the browser.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tableFromIPC, type Table } from "apache-arrow";
import { afterAll, expect, it } from "vitest";
import type { ApiHandler, Dialect } from "../src/index.js";
import { SAMPLE_DB } from "./typed-cases.js";

const FROM = "2024-04-01";
const REGIONS = ["関東", "近畿", "中部", "九州・沖縄", "中国・四国"];
const PARAMS = { from: FROM, regions: REGIONS };

/** A row of the test dataset as the browser would have it. */
interface Row {
  受注日: string;
  受注番号: string;
  行番号: number;
  顧客: string;
  地域: string | null;
  商品: string;
  数量: number;
  数量2: number | null;
  金額: number;
}

/** A date and time 09:00 on the order's day, in each database's words. */
const AT: Record<Dialect, string> = {
  postgres: "CAST(o.order_date AS timestamp) + INTERVAL '9 hours'",
  mssql: "DATEADD(hour, 9, CAST(o.order_date AS datetime2(0)))",
  mysql: "TIMESTAMP(o.order_date, '09:00:00')",
  oracle: "CAST(o.order_date AS TIMESTAMP) + INTERVAL '9' HOUR",
  sqlite: "o.order_date || ' 09:00:00'",
};

/**
 * The datasets: ss_lines (a leading WITH, a parameter used twice, several values in IN, its own ORDER BY by result
 * columns, blanks of every kind in 地域, NULLs in 数量2), ss_nokey (no `-- key:`), and ss_slow (to stop).
 */
function writeDatasets(dir: string, dialect: Dialect, schema: string, slow?: string): void {
  mkdirSync(path.join(dir, "api"), { recursive: true });
  const n = dialect === "oracle" || dialect === "mssql" ? "N" : "";
  const s = schema;
  const files: Record<string, string> = {
    ss_lines: `-- サーバーで絞る表のテスト（地域に空白、数量2 に NULL）
-- param: from date
-- param: regions text[]
-- key: 受注番号, 行番号
WITH ls AS (SELECT order_no, line_no, product_id, qty, unit_price FROM ${s}order_lines)
SELECT o.order_date AS 受注日, ${AT[dialect]} AS 受注日時, o.order_no AS 受注番号, l.line_no AS 行番号, c.name AS 顧客,
       CASE WHEN c.id IN (1, 8) THEN NULL WHEN c.id IN (2, 9) THEN ${n}'' WHEN c.id = 3 THEN ${n}'  ' WHEN c.id = 4 THEN ${n}'　' WHEN c.id = 6 THEN ${n}'\t \t' ELSE c.region END AS 地域,
       p.name AS 商品, l.qty AS 数量, CASE WHEN l.line_no = 2 THEN NULL ELSE l.qty END AS 数量2, l.qty * l.unit_price AS 金額
  FROM ${s}orders o
  JOIN ls l ON l.order_no = o.order_no
  JOIN ${s}customers c ON c.id = o.customer_id
  JOIN ${s}products p ON p.id = l.product_id
 WHERE o.order_date >= :from AND (:from IS NOT NULL)
   AND c.region IN (:regions)
 ORDER BY 受注日 DESC, 受注番号 -- the newest first
`,
    ss_nokey: `SELECT c.id AS id, c.name AS name FROM ${s}customers c`,
    ss_twice: `-- key: id\nSELECT c.id AS id, c.name AS name, c.region AS name FROM ${s}customers c`,
    // the 10 largest lines: the ORDER BY decides which rows are there, and stays (SQL Server's OPTION goes last)
    ss_top: `-- key: 受注番号, 行番号
SELECT ${dialect === "mssql" ? "TOP 10 " : ""}l.order_no AS 受注番号, l.line_no AS 行番号, l.qty * l.unit_price AS 金額
  FROM ${s}order_lines l
 ORDER BY 金額 DESC, 受注番号, 行番号${dialect === "mssql" ? "\n OPTION (RECOMPILE)" : dialect === "oracle" ? "\n FETCH FIRST 10 ROWS ONLY" : "\n LIMIT 10"}`,
  };
  if (slow) files.ss_slow = `-- key: n\n${slow}`;
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, "api", `${name}.sql`), text);
}

/** The rows of ss_lines with PARAMS, from the sample. */
function sampleRows(): Row[] {
  const db = new DatabaseSync(SAMPLE_DB, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT o.order_date AS d, o.order_no AS no, l.line_no AS line, c.id AS cid, c.name AS customer, c.region AS region, p.name AS product,
                l.qty AS qty, l.qty * l.unit_price AS amount
           FROM orders o JOIN order_lines l ON l.order_no = o.order_no JOIN customers c ON c.id = o.customer_id JOIN products p ON p.id = l.product_id
          WHERE o.order_date >= ? AND c.region IN (${REGIONS.map(() => "?").join(", ")})`,
      )
      .all(FROM, ...REGIONS) as Record<string, string | number>[];
    return rows.map((r) => {
      const cid = Number(r.cid);
      return {
        受注日: String(r.d),
        受注番号: String(r.no),
        行番号: Number(r.line),
        顧客: String(r.customer),
        地域: cid === 1 || cid === 8 ? null : cid === 2 || cid === 9 ? "" : cid === 3 ? "  " : cid === 4 ? "\u3000" : cid === 6 ? "\t \t" : String(r.region),
        商品: String(r.product),
        数量: Number(r.qty),
        数量2: Number(r.line) === 2 ? null : Number(r.qty),
        金額: Number(r.amount),
      };
    });
  } finally {
    db.close();
  }
}

const blank = (v: unknown) => v === null || (typeof v === "string" && v.trim() === "");
const keyOf = (r: { 受注番号: unknown; 行番号: unknown }) => `${String(r.受注番号)}/${Number(r.行番号)}`;
const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
/** Then by the key (受注番号, 行番号), as the server adds it. */
const byKey = (a: Row, b: Row) => cmp(a.受注番号, b.受注番号) || cmp(a.行番号, b.行番号);
/** The dataset's own order: 受注日 DESC, 受注番号, then the key. */
const own = (a: Row, b: Row) => cmp(b.受注日, a.受注日) || byKey(a, b);
/** A column sorted as the grid sorts: blanks last whichever way, ties in the dataset's own order. */
const sorted = (col: keyof Row, desc: boolean) => (a: Row, b: Row) => {
  const [x, y] = [a[col], b[col]];
  if (blank(x) !== blank(y)) return blank(x) ? 1 : -1;
  if (blank(x)) return own(a, b);
  return (desc ? -cmp(x!, y!) : cmp(x!, y!)) || own(a, b);
};

/** The tests, on the API `open(dir)` makes for a folder (it is closed after them). `dir`: the folder to write the datasets to. */
export function serverSideTests(open: (dir: string) => ApiHandler, dialect: Dialect, options: { schema?: string; slow?: string; dir?: string } = {}): void {
  let api: ApiHandler | undefined;
  const get = () => {
    if (!api) {
      // (`dir`: a folder a server elsewhere reads, the C# reference)
      const dir = options.dir ?? mkdtempSync(path.join(tmpdir(), "devbi-ss-"));
      writeDatasets(dir, dialect, options.schema ?? "", options.slow);
      api = open(dir);
    }
    return api;
  };
  afterAll(async () => {
    await api?.close();
  });
  const all = sampleRows();

  const post = async (what: string, body: Record<string, unknown>, signal?: AbortSignal) => {
    const res = await get().fetch(
      new Request(`http://localhost/api/${what}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "ss_lines", params: PARAMS, ...body }),
        ...(signal ? { signal } : {}),
      }),
    );
    return res!;
  };
  const table = async (res: Response): Promise<Table> => {
    if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
    return tableFromIPC(new Uint8Array(await res.arrayBuffer()));
  };
  const keys = (t: Table) => Array.from({ length: t.numRows }, (_, i) => keyOf(t.get(i)!.toJSON() as Row));
  const rows = async (start: number, end: number, body: Record<string, unknown> = {}) => {
    const res = await post("rows", { start, end, ...body });
    const t = await table(res);
    return { keys: keys(t), total: res.headers.get("X-DevBI-Total-Rows"), t };
  };
  /** Every row the filters leave (api/query with the table's filters: the Excel of a server-side table). */
  const exported = async (body: Record<string, unknown>) => keys(await table(await post("query", body)));
  const count = async (columnFilters: Record<string, unknown>, globalText?: string) =>
    Number((await rows(0, 0, { count: true, columnFilters, ...(globalText !== undefined ? { globalText } : {}) })).total);
  const error = async (what: string, body: Record<string, unknown>) => {
    const res = await post(what, body);
    return { status: res.status, error: ((await res.json()) as { error: string }).error };
  };
  const text = (condition: Record<string, unknown>) => ({ kind: "textSet", condition });
  const num = (condition: Record<string, unknown>) => ({ kind: "numberSet", condition });
  const date = (condition: Record<string, unknown>) => ({ kind: "dateSet", condition });
  const set = (kind: string, values: string[], mode = "include") => ({ kind, set: { mode, values } });

  it("server-side table: a block of rows in the dataset's own order, and the count", async () => {
    const order = [...all].sort(own).map(keyOf);
    const first = await rows(0, 100, { count: true });
    expect(first.total).toBe(String(all.length));
    expect(first.keys).toEqual(order.slice(0, 100));
    const later = await rows(3000, 3100);
    expect(later.total).toBeNull();
    expect(later.keys).toEqual(order.slice(3000, 3100));
    expect((await rows(all.length - 10, all.length + 90)).keys).toEqual(order.slice(-10));
    // the columns as api/query sends them
    expect(first.t.schema.fields.map((f) => f.name)).toEqual(["受注日", "受注日時", "受注番号", "行番号", "顧客", "地域", "商品", "数量", "数量2", "金額"]);
  }, 30_000);

  it("server-side table: a dataset whose ORDER BY with TOP / LIMIT / FETCH picks its rows", async () => {
    const db = new DatabaseSync(SAMPLE_DB, { readOnly: true });
    let top: { no: string; line: number; amount: number }[];
    try {
      top = db.prepare("SELECT order_no AS no, line_no AS line, qty * unit_price AS amount FROM order_lines ORDER BY amount DESC, no, line LIMIT 10").all() as never;
    } finally {
      db.close();
    }
    const res = await post("rows", { name: "ss_top", params: {}, start: 0, end: 100, count: true });
    const t = await table(res);
    expect(res.headers.get("X-DevBI-Total-Rows")).toBe("10");
    expect(keys(t)).toEqual(top.map((r) => `${r.no}/${r.line}`));
    const res2 = await post("rows", { name: "ss_top", params: {}, start: 0, end: 100, count: true, sort: [{ columnKey: "金額", direction: "asc" }], columnFilters: { 金額: num({ mode: "comparison", operator: ">=", value: top[4]!.amount }) } });
    expect(keys(await table(res2))).toEqual(top.filter((r) => r.amount >= top[4]!.amount).sort((a, b) => a.amount - b.amount || cmp(a.no, b.no) || a.line - b.line).map((r) => `${r.no}/${r.line}`));
  }, 30_000);

  it("server-side table: the viewer's sort, blanks last both ways, then the key", async () => {
    expect((await rows(0, 200, { sort: [{ columnKey: "金額", direction: "desc" }] })).keys).toEqual([...all].sort(sorted("金額", true)).slice(0, 200).map(keyOf));
    for (const desc of [false, true]) {
      const want = [...all].sort(sorted("数量2", desc)).map(keyOf);
      const sort = [{ columnKey: "数量2", direction: desc ? "desc" : "asc" }];
      expect((await rows(0, 100, { sort })).keys).toEqual(want.slice(0, 100));
      expect((await rows(all.length - 100, all.length, { sort })).keys).toEqual(want.slice(-100));
    }
    // text: the database's collation orders the values; blanks (NULL, '', '  ') come last either way
    const blanks = all.filter((r) => blank(r.地域)).length;
    for (const direction of ["asc", "desc"]) {
      const every = await exported({ sort: [{ columnKey: "地域", direction }] });
      expect(every).toHaveLength(all.length);
      const tail = new Set(every.slice(-blanks));
      expect(tail).toEqual(new Set(all.filter((r) => blank(r.地域)).map(keyOf)));
    }
  }, 30_000);

  it("server-side table: lists of values with blanks, picked and left out", async () => {
    const where = (f: (r: Row) => boolean) => all.filter(f).length;
    expect(await count({ 地域: set("textSet", ["関東", ""]) })).toBe(where((r) => r.地域 === "関東" || blank(r.地域)));
    expect(await count({ 地域: set("textSet", [""], "exclude") })).toBe(where((r) => !blank(r.地域)));
    // a NULL is not one of the values left out: it stays
    expect(await count({ 地域: set("textSet", ["関東"], "exclude") })).toBe(where((r) => r.地域 !== "関東"));
    expect(await count({ 地域: set("textSet", ["関東", ""], "exclude") })).toBe(where((r) => r.地域 !== "関東" && !blank(r.地域)));
    expect(await count({ 地域: set("textSet", []) })).toBe(0);
    expect(await count({ 数量: set("numberSet", ["1", "2"]) })).toBe(where((r) => r.数量 === 1 || r.数量 === 2));
    expect(await count({ 数量2: set("numberSet", ["1"], "exclude") })).toBe(where((r) => r.数量2 !== 1));
    expect(await count({ 数量2: set("numberSet", ["1", ""]) })).toBe(where((r) => r.数量2 === 1 || r.数量2 === null));
    const days = ["2024-04-01", "2024-04-02", "2025-01-06"];
    expect(await count({ 受注日: set("dateSet", days) })).toBe(where((r) => days.includes(r.受注日)));
    expect(await count({ 受注日時: set("dateSet", days) })).toBe(where((r) => days.includes(r.受注日)));
    expect(await count({ 受注日: set("dateSet", days, "exclude") })).toBe(where((r) => !days.includes(r.受注日)));
  }, 30_000);

  it("server-side table: conditions on text (case aside, % and _ as themselves), numbers (NULL never passes), dates (whole days)", async () => {
    const where = (f: (r: Row) => boolean) => all.filter(f).length;
    expect(await count({ 商品: text({ mode: "contains", value: "b" }) })).toBe(where((r) => r.商品.toLowerCase().includes("b")));
    expect(await count({ 商品: text({ mode: "equals", value: "ベアリング b" }) })).toBe(where((r) => r.商品.toLowerCase() === "ベアリング b"));
    expect(await count({ 商品: text({ mode: "startsWith", value: "ベア" }) })).toBe(where((r) => r.商品.startsWith("ベア")));
    expect(await count({ 商品: text({ mode: "endsWith", value: " a" }) })).toBe(where((r) => r.商品.toLowerCase().endsWith(" a")));
    expect(await count({ 商品: text({ mode: "contains", value: "_" }) })).toBe(0);
    expect(await count({ 商品: text({ mode: "contains", value: "%" }) })).toBe(0);
    expect(await count({ 商品: text({ mode: "contains", value: "[" }) })).toBe(0);
    expect(await count({ 地域: text({ mode: "blank" }) })).toBe(where((r) => blank(r.地域)));
    expect(await count({ 地域: text({ mode: "notBlank" }) })).toBe(where((r) => !blank(r.地域)));
    expect(await count({ 数量2: num({ mode: "comparison", operator: "!=", value: 1 }) })).toBe(where((r) => r.数量2 !== null && r.数量2 !== 1));
    expect(await count({ 数量2: num({ mode: "comparison", operator: "<", value: "3" }) })).toBe(where((r) => r.数量2 !== null && r.数量2 < 3));
    expect(await count({ 数量2: num({ mode: "blank" }) })).toBe(where((r) => r.数量2 === null));
    expect(await count({ 金額: num({ mode: "range", min: 1000, max: 5000 }) })).toBe(where((r) => r.金額 >= 1000 && r.金額 <= 5000));
    const april = where((r) => r.受注日 >= "2024-04-01" && r.受注日 <= "2024-04-30");
    expect(await count({ 受注日: date({ mode: "range", from: "2024-04-01", to: "2024-04-30" }) })).toBe(april);
    // a date and time on the last day is in the range
    expect(await count({ 受注日時: date({ mode: "range", from: "2024-04-30", to: "2024-04-01" }) })).toBe(april);
    expect(await count({ 受注日時: date({ mode: "equals", value: "2024-04-30" }) })).toBe(where((r) => r.受注日 === "2024-04-30"));
    expect(await count({ 受注日: date({ mode: "notEquals", value: "2024-04-30" }) })).toBe(where((r) => r.受注日 !== "2024-04-30"));
    expect(await count({ 受注日: date({ mode: "onOrBefore", value: "2024-05-15" }) })).toBe(where((r) => r.受注日 <= "2024-05-15"));
    expect(await count({ 受注日時: date({ mode: "onOrAfter", value: "2026-10-01" }) })).toBe(where((r) => r.受注日 >= "2026-10-01"));
    // several columns, and a condition with a list
    expect(await count({ 商品: text({ mode: "startsWith", value: "ベア" }), 地域: { ...set("textSet", ["関東", "近畿"]), condition: { mode: "notBlank" } } })).toBe(
      where((r) => r.商品.startsWith("ベア") && (r.地域 === "関東" || r.地域 === "近畿")),
    );
  }, 30_000);

  it("server-side table: the search box looks in the text columns, case aside", async () => {
    const search = (t: string) => all.filter((r) => [r.受注番号, r.顧客, r.地域 ?? "", r.商品].some((v) => v.toLowerCase().includes(t.toLowerCase()))).length;
    expect(await count({}, "関東")).toBe(search("関東"));
    expect(await count({}, " j1000 ")).toBe(search("j1000"));
    expect(await count({ 商品: text({ mode: "contains", value: "ベア" }) }, "東")).toBe(all.filter((r) => r.商品.includes("ベア")).filter((r) => [r.受注番号, r.顧客, r.地域 ?? "", r.商品].some((v) => v.includes("東"))).length);
    expect(await count({}, "   ")).toBe(all.length);
  }, 30_000);

  it("server-side table: a column's values for its list, blank first, with the other columns' filters", async () => {
    const values = async (body: Record<string, unknown>) => {
      const res = await post("values", body);
      if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
      return (await res.json()) as { values: unknown[]; truncated: boolean };
    };
    const regions = await values({ column: "地域", columnFilters: { 地域: set("textSet", ["関東"]) } });
    expect(regions.truncated).toBe(false);
    expect(regions.values[0]).toBe("");
    expect(new Set(regions.values)).toEqual(new Set(["", ...all.filter((r) => !blank(r.地域)).map((r) => r.地域)]));
    expect(regions.values).toHaveLength(new Set(regions.values).size);
    // the other columns' filters, and the list's own search box
    const bearing = await values({ column: "地域", columnFilters: { 商品: text({ mode: "equals", value: "ベアリング A" }), 顧客: set("textSet", ["青葉商事", "富士物産"]) } });
    expect(new Set(bearing.values)).toEqual(new Set(all.filter((r) => r.商品 === "ベアリング A" && ["青葉商事", "富士物産"].includes(r.顧客)).map((r) => (blank(r.地域) ? "" : r.地域))));
    expect((await values({ column: "地域", search: "関" })).values).toEqual(["関東"]);
    const two = await values({ column: "地域", limit: 2 });
    expect(two).toEqual({ values: ["", expect.any(String)], truncated: true });
    // dates as days; numbers as numbers, NULL as the blank
    const days = [...new Set(all.map((r) => r.受注日))].sort();
    expect((await values({ column: "受注日" })).values).toEqual(days.slice(0, 1000));
    const atDays = (await values({ column: "受注日時", limit: 10 })).values as string[];
    // (SQLite: an expression's type only its values tell, listed as they are)
    expect(atDays.map((v) => v.slice(0, 10))).toEqual(days.slice(0, 10));
    expect((await values({ column: "数量2" })).values.map(Number)).toEqual([0, ...[...new Set(all.filter((r) => r.数量2 !== null).map((r) => r.数量2!))].sort((a, b) => a - b)]);
    expect((await values({ column: "数量2" })).values[0]).toBe("");
  }, 30_000);

  it("server-side table: the filtered rows added up", async () => {
    const res = await post("aggregate", { columnFilters: { 地域: set("textSet", ["関東", ""]) }, aggs: { 金額: ["sum", "avg", "min", "max", "count"], 数量2: ["sum", "count", "max"] } });
    expect(res.status).toBe(200);
    const got = (await res.json()) as Record<string, Record<string, unknown>>;
    const rowsIn = all.filter((r) => r.地域 === "関東" || blank(r.地域));
    const amounts = rowsIn.map((r) => r.金額);
    const q2 = rowsIn.map((r) => r.数量2).filter((v): v is number => v !== null);
    expect(Number(got.金額!.sum)).toBe(amounts.reduce((a, b) => a + b, 0));
    expect(Number(got.金額!.avg)).toBeCloseTo(amounts.reduce((a, b) => a + b, 0) / amounts.length, 6);
    expect(Number(got.金額!.min)).toBe(Math.min(...amounts));
    expect(Number(got.金額!.max)).toBe(Math.max(...amounts));
    expect(Number(got.金額!.count)).toBe(rowsIn.length);
    expect(Number(got.数量2!.sum)).toBe(q2.reduce((a, b) => a + b, 0));
    expect(Number(got.数量2!.count)).toBe(rowsIn.length);
    expect(Number(got.数量2!.max)).toBe(Math.max(...q2));
    // nothing left: the sum is NULL, the count 0
    const none = (await (await post("aggregate", { columnFilters: { 地域: set("textSet", []) }, aggs: { 金額: ["sum", "count"] } })).json()) as Record<string, Record<string, unknown>>;
    expect(none.金額!.sum).toBeNull();
    expect(Number(none.金額!.count)).toBe(0);
  }, 30_000);

  it("server-side table: Excel reads every filtered row, in the table's order (api/query with the filters)", async () => {
    const want = all.filter((r) => r.地域 === "近畿" || r.地域 === "  ").sort(sorted("金額", true)).map(keyOf);
    const got = await exported({ columnFilters: { 地域: set("textSet", ["近畿", ""]) }, sort: [{ columnKey: "金額", direction: "desc" }] });
    // '  ' is a blank, NULL ones too: the same set
    expect(got).toEqual(all.filter((r) => r.地域 === "近畿" || blank(r.地域)).sort(sorted("金額", true)).map(keyOf));
    expect(got.length).toBeGreaterThan(want.length);
    // without the table's filters it is the plain api/query
    expect(await exported({})).toHaveLength(all.length);
  }, 30_000);

  it("server-side table: refuses what it does not know, 400 with a reason", async () => {
    expect(await error("rows", { start: 0, end: 10, columnFilters: { nope: set("textSet", ["a"]) } })).toEqual({ status: 400, error: expect.stringMatching(/nope.*結果の列にありません/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 地域: { kind: "boolSet" } } })).toMatchObject({ status: 400, error: expect.stringMatching(/kind/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 数量: text({ mode: "contains", value: "1" }) } })).toMatchObject({ status: 400, error: expect.stringMatching(/textSet では絞れません/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: "LIKE", value: 1 }) } })).toMatchObject({ status: 400 });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: ">", value: "1; DROP" }) } })).toMatchObject({ status: 400, error: expect.stringMatching(/数ではありません/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: ">", value: "1e999" }) } })).toMatchObject({ status: 400, error: expect.stringMatching(/"1e999" は数ではありません/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 受注日: date({ mode: "preset", preset: "today" }) } })).toMatchObject({ status: 400, error: expect.stringMatching(/ブラウザで日付の範囲/) });
    expect(await error("rows", { start: 0, end: 10, columnFilters: { 受注日: date({ mode: "equals", value: "2024-02-30" }) } })).toMatchObject({ status: 400 });
    expect(await error("rows", { start: 0, end: 1001 })).toMatchObject({ status: 400, error: expect.stringMatching(/1,000 行まで/) });
    expect(await error("rows", { start: -1, end: 10 })).toMatchObject({ status: 400 });
    expect(await error("rows", { start: 0, end: 10, sort: [{ columnKey: "金額", direction: "up" }] })).toMatchObject({ status: 400 });
    expect(await error("rows", { start: 0, end: 10, params: { from: "2024-04-01" } })).toMatchObject({ status: 400, error: expect.stringMatching(/regions/) });
    expect(await error("rows", { name: "ss_nokey", params: {}, start: 0, end: 10 })).toMatchObject({ status: 400, error: expect.stringMatching(/-- key:/) });
    // (the drivers that check the names themselves too; Oracle 23 refuses the SQL itself, ORA-00918)
    expect(await error("rows", { name: "ss_twice", params: {}, start: 0, end: 10 })).toEqual(
      dialect === "oracle" ? { status: 500, error: expect.stringMatching(/ORA-00918/) } : { status: 400, error: expect.stringMatching(/^api\/ss_twice\.sql: 列 name が 2 つあります/i) },
    );
    expect(await error("values", { column: "nope" })).toMatchObject({ status: 400 });
    expect(await error("values", { column: "地域", limit: 1001 })).toMatchObject({ status: 400 });
    expect(await error("aggregate", { aggs: { 商品: ["sum"] } })).toMatchObject({ status: 400, error: expect.stringMatching(/数ではないので sum/) });
    expect(await error("aggregate", { aggs: { 金額: ["median"] } })).toMatchObject({ status: 400 });
    // a value is a value, whatever it holds
    if (dialect === "mssql") expect(await count({ 数量: num({ mode: "comparison", operator: "<", value: 1e20 }) })).toBe(all.length);
    expect(await count({ 地域: set("textSet", ["関東' OR '1'='1"]) })).toBe(0);
    expect(await count({ 商品: text({ mode: "contains", value: "') OR 1=1 --" }) })).toBe(0);
  }, 30_000);

  it.runIf(options.slow)(
    "server-side table: a request that goes away stops its SQL in the database",
    async () => {
      const stop = new AbortController();
      const started = Date.now();
      const asked = get().fetch(
        new Request("http://localhost/api/rows", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "ss_slow", params: {}, start: 0, end: 100, count: true }),
          signal: stop.signal,
        }),
      );
      setTimeout(() => stop.abort(), 800);
      const res = (await asked)!;
      expect(res.status).toBe(499);
      // stopped, not run to the end (each takes tens of seconds)
      expect(Date.now() - started).toBeLessThan(6000);
      // and the next request is fine
      expect((await rows(0, 10)).keys).toHaveLength(10);
    },
    30_000,
  );
}
