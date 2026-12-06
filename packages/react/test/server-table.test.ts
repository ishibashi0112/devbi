import * as arrow from "apache-arrow";
import { describe, expect, it } from "vitest";
import { aggregatesOf, listValue, presetRange, ServerTable, tableQuery } from "../src/tiles/server-table.js";

// A report's table with `rows: "server"`: what the browser sends to api/rows, api/values and api/aggregate.

describe("the grid's query as the API's", () => {
  it("turns the date presets into the viewer's days (both ends in), as the grid itself reads them", () => {
    const now = new Date(2026, 1, 10, 23, 30); // 10 Feb 2026, late in the evening where the viewer is
    expect(presetRange("today", now)).toEqual({ from: "2026-02-10", to: "2026-02-10" });
    expect(presetRange("thisMonth", now)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("last30days", now)).toEqual({ from: "2026-01-12", to: "2026-02-10" });
    expect(presetRange("fiscalYear", now)).toBeUndefined();
  });

  it("sends a preset as a range, drops one it does not know (no condition, as the grid does), keeps the rest", () => {
    const now = new Date(2026, 1, 10);
    const q = tableQuery(
      {
        columnFilters: {
          受注日: { kind: "dateSet", condition: { mode: "preset", preset: "today" }, set: null },
          出荷日: { kind: "dateSet", condition: { mode: "preset", preset: "nextWeek" }, set: null },
          納品日: { kind: "dateSet", condition: { mode: "preset", preset: "nextWeek" }, set: { mode: "include", values: ["2026-02-11"] } },
          地域: { kind: "set", mode: "include", values: ["関東"] },
          済: { kind: "set", values: ["はい", ""] },
        },
        sort: [{ columnKey: "金額", direction: "desc" }],
        globalText: "  グリス ",
      },
      now,
    );
    expect(q).toEqual({
      columnFilters: {
        受注日: { kind: "dateSet", condition: { mode: "range", from: "2026-02-10", to: "2026-02-10" }, set: null },
        納品日: { kind: "dateSet", condition: null, set: { mode: "include", values: ["2026-02-11"] } },
        // (a true / false column's list: as text, the only kind of list the server takes)
        地域: { kind: "textSet", condition: null, set: { mode: "include", values: ["関東"] } },
        済: { kind: "textSet", condition: null, set: { mode: "include", values: ["はい", ""] } },
      },
      sort: [{ columnKey: "金額", direction: "desc" }],
      globalText: "グリス",
    });
    // nothing to send: no keys at all (the server's plain path)
    expect(tableQuery({ columnFilters: {}, sort: [], globalText: " " })).toEqual({});
  });

  it("lists true / false as the table shows them, and asks the totals row's and the styles' aggregates once each", () => {
    expect([true, false, 12, "2026-04-01"].map(listValue)).toEqual(["はい", "いいえ", "12", "2026-04-01"]);
    expect(
      aggregatesOf(
        [
          { name: "数量", agg: "sum" },
          { name: "金額", agg: "max", range: true },
          { name: "単価", range: true },
          { name: "顧客" },
        ],
        true,
      ),
    ).toEqual({ 数量: ["sum"], 金額: ["max", "min"], 単価: ["min", "max"] });
    // no totals row: only the ranges
    expect(aggregatesOf([{ name: "数量", agg: "sum" }, { name: "単価", range: true }], false)).toEqual({ 単価: ["min", "max"] });
  });
});

/** An API that answers as devbi-serve's does, and remembers what it was asked. */
function fakeApi(total: number) {
  const asked: { what: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const what = url.split("/").pop()!;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    asked.push({ what, body });
    if (what === "rows") {
      const start = body.start as number;
      const end = Math.min(body.end as number, total);
      const n = Array.from({ length: Math.max(end - start, 0) }, (_, i) => start + i);
      const bytes = arrow.tableToIPC(arrow.tableFromArrays({ n: Int32Array.from(n) }), "stream");
      const headers: Record<string, string> = { "Content-Type": "application/vnd.apache.arrow.stream" };
      if (body.count) headers["X-DevBI-Total-Rows"] = String(total);
      return new Response(bytes as Uint8Array<ArrayBuffer>, { headers });
    }
    if (what === "values") return Response.json({ values: ["", "関東", true], truncated: false });
    if (what === "aggregate") return Response.json({ 金額: { sum: 1200 } });
    return new Response("{}", { status: 404 });
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

const first = Array.from({ length: 100 }, (_, n) => ({ n }));
const info = { name: "lines", params: { from: "2024-04-01" }, total: 250 };
const signal = new AbortController().signal;

describe("ServerTable", () => {
  it("answers the first block from the tile's query, then reads blocks with their count once per filters", async () => {
    const api = fakeApi(250);
    const totals: unknown[] = [];
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch: api.fetch }, ["n"], { 金額: ["sum"] }, (x) => totals.push(x), () => {});
    expect(t.dataSource.initialRowCount).toBe(250);
    // The first block: no request for rows (the totals are read).
    const a = await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: {}, signal });
    expect(a).toEqual({ rows: first, totalRowCount: 250 });
    // The next one: its rows only (the count is the first block's).
    const b = await t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: {}, signal });
    expect(b.rows.map((r) => r.n)).toEqual(Array.from({ length: 100 }, (_, i) => 100 + i));
    expect(b.totalRowCount).toBe(250);
    // Filtered: counted with its first block, not with the next; sorting does not count again.
    const filters = { columnFilters: { n: { kind: "number" as const, raw: "", parsed: { mode: "comparison" as const, operator: ">" as const, value: 3 } } } };
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: filters, signal });
    await t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: filters, signal });
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: { ...filters, sort: [{ columnKey: "n", direction: "desc" }] }, signal });
    expect(api.asked.filter((c) => c.what === "rows").map((c) => [c.body.start, c.body.count ?? false, !!c.body.sort])).toEqual([
      [100, false, false],
      [0, true, false],
      [100, false, false],
      [0, false, true],
    ]);
    // Each request: the dataset, its parameters and the grid's query.
    expect(api.asked.at(-1)!.body).toMatchObject({ name: "lines", params: { from: "2024-04-01" }, columnFilters: filters.columnFilters });
    // The totals: once with no filters, once with them (not again for the sort).
    await new Promise((r) => setTimeout(r, 0));
    expect(api.asked.filter((c) => c.what === "aggregate").map((c) => [c.body.aggs, !!c.body.columnFilters, c.body.sort])).toEqual([
      [{ 金額: ["sum"] }, false, undefined],
      [{ 金額: ["sum"] }, true, undefined],
    ]);
    expect(totals).toEqual([{ 金額: { sum: 1200 } }, { 金額: { sum: 1200 } }]);
  });

  it("starts again with a new first block (other parameters, 更新): counts and totals read again", async () => {
    const api = fakeApi(250);
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch: api.fetch }, ["n"], { 金額: ["sum"] }, () => {}, () => {});
    const q = { globalText: "x" };
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: q, signal });
    const next = [{ n: -1 }];
    t.restart(next, { ...info, params: { from: "2025-04-01" }, total: 1 });
    expect(await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: {}, signal })).toEqual({ rows: next, totalRowCount: 1 });
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: q, signal });
    const rows = api.asked.filter((c) => c.what === "rows");
    expect(rows.map((c) => [c.body.params, c.body.count])).toEqual([
      [{ from: "2024-04-01" }, true],
      [{ from: "2025-04-01" }, true],
    ]);
    expect(api.asked.filter((c) => c.what === "aggregate")).toHaveLength(3);
  });

  it("lists a column's values with the other columns' filters, the blank last, true / false as shown", async () => {
    const api = fakeApi(250);
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch: api.fetch }, ["n"], {}, () => {}, () => {});
    const list = await t.filterOptions({ columnKey: "地域", column: { key: "地域", width: 100 }, columnFilters: {}, globalText: "グリス", signal });
    expect(list).toEqual({
      options: [
        { value: "関東", label: "関東" },
        { value: "はい", label: "はい" },
        { value: "", label: "(空白)" },
      ],
      truncated: false,
    });
    expect(api.asked).toEqual([{ what: "values", body: { name: "lines", params: { from: "2024-04-01" }, globalText: "グリス", column: "地域" } }]);
  });

  it("says why the API refused, in its words", async () => {
    const messages: [string, string | null][] = [];
    const fetch = (async () => Response.json({ error: "列 x は合計に使えません" }, { status: 400 })) as unknown as typeof globalThis.fetch;
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch }, ["n"], { x: ["sum"] }, () => {}, (what, m) => messages.push([what, m]));
    await expect(t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: {}, signal })).rejects.toThrow("API の lines を読めません（400）: 列 x は合計に使えません");
    await new Promise((r) => setTimeout(r, 0));
    expect(messages).toEqual([["totals", "API の lines を読めません（400）: 列 x は合計に使えません"]]);
  });

  it("clears what went wrong when the plain first block answers again (from memory, no request)", async () => {
    const messages: [string, string | null][] = [];
    const fetch = (async () => Response.json({ error: "混んでいます" }, { status: 503 })) as unknown as typeof globalThis.fetch;
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch }, ["n"], {}, () => {}, (what, m) => messages.push([what, m]));
    await expect(t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: { globalText: "x" }, signal })).rejects.toThrow("混んでいます");
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: { globalText: "" }, signal });
    expect(messages).toEqual([["rows", null]]);
  });

  it("does not keep the last filters' totals when these fail, nor ask again with every block", async () => {
    const totals: unknown[] = [];
    const asked: string[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      const what = url.split("/").pop()!;
      asked.push(what);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (what === "aggregate") return body.globalText ? Response.json({ error: "混んでいます" }, { status: 503 }) : Response.json({ 金額: { sum: 1200 } });
      const n = Array.from({ length: 100 }, (_, i) => (body.start as number) + i);
      return new Response(arrow.tableToIPC(arrow.tableFromArrays({ n: Int32Array.from(n) }), "stream") as Uint8Array<ArrayBuffer>, {
        headers: { "Content-Type": "application/vnd.apache.arrow.stream", "X-DevBI-Total-Rows": "250" },
      });
    }) as unknown as typeof globalThis.fetch;
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch }, ["n"], { 金額: ["sum"] }, (x) => totals.push(x), () => {});
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: {}, signal });
    await new Promise((r) => setTimeout(r, 0));
    await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: { globalText: "x" }, signal });
    await new Promise((r) => setTimeout(r, 0));
    await t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: { globalText: "x" }, signal });
    await new Promise((r) => setTimeout(r, 0));
    expect(totals).toEqual([{ 金額: { sum: 1200 } }, {}]);
    expect(asked.filter((w) => w === "aggregate")).toHaveLength(2);
  });

  it("ends the table where the rows do when a block comes short (rows deleted since they were counted)", async () => {
    const api = fakeApi(230);
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch: api.fetch }, ["n"], {}, () => {}, () => {});
    const r = await t.dataSource.getRows({ startIndex: 200, endIndex: 300, query: {}, signal });
    expect([r.rows.length, r.totalRowCount]).toEqual([30, 230]);
    // and so does the first block from then on
    expect((await t.dataSource.getRows({ startIndex: 0, endIndex: 100, query: {}, signal })).totalRowCount).toBe(230);
  });

  it("says when the server has no server-side table (an older one, or a site of files)", async () => {
    for (const answer of [
      new Response("Not Found", { status: 404 }),
      new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
      // the C# reference's IIS handler before it knew api/rows
      Response.json({ error: "ありません" }, { status: 404 }),
    ]) {
      const fetch = (async () => answer) as unknown as typeof globalThis.fetch;
      const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch }, ["n"], {}, () => {}, () => {});
      await expect(t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: {}, signal })).rejects.toThrow(
        'このサーバーはサーバーで絞る表（"rows": "server"）に対応していません（api/rows がありません）。サーバーの DevBI を新しくするか、表の options の "rows" を外してください',
      );
    }
    // the SQL file is not there: the server's own words
    const fetch = (async () => Response.json({ error: "api/lines.sql がありません" }, { status: 404 })) as unknown as typeof globalThis.fetch;
    const t = new ServerTable(first, info, { apiUrl: "http://x/api/", fetch }, ["n"], {}, () => {}, () => {});
    await expect(t.dataSource.getRows({ startIndex: 100, endIndex: 200, query: {}, signal })).rejects.toThrow("API の lines を読めません（404）: api/lines.sql がありません");
  });
});
