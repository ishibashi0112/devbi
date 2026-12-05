import { describe, expect, it } from "vitest";
import { Binder, ServerSideSql } from "../src/server-side.js";
import { tokens } from "../src/sqltext.js";
import { Turns, TurnTimeout } from "../src/turns.js";
import { QueryAborted } from "../src/result.js";
import { tailOf, wrapParts, wrapStatement, WrapError } from "../src/wrap.js";

describe("tokens", () => {
  it("reads words, quoted names, strings, numbers, parameters and parentheses, skipping comments", () => {
    const t = tokens(`SELECT "a b", [c], N'x''y', 1.5e3, :from, x::date FROM t -- ORDER BY\nWHERE (a = ')') /* LIMIT */`, "mssql");
    expect(t.map((x) => `${x.kind}:${x.text}@${x.depth}`)).toEqual([
      "word:SELECT@0",
      "name:\"a b\"@0",
      "char:,@0",
      "name:[c]@0",
      "char:,@0",
      "string:N'x''y'@0",
      "char:,@0",
      "number:1.5e3@0",
      "char:,@0",
      "param::from@0",
      "char:,@0",
      "word:x@0",
      "char::@0",
      "char::@0",
      "word:date@0",
      "word:FROM@0",
      "word:t@0",
      "word:WHERE@0",
      "char:(@0",
      "word:a@1",
      "char:=@1",
      "string:')'@1",
      "char:)@0",
    ]);
    // MySQL's "…" is a string; a word may be Japanese
    expect(tokens(`SELECT "x" AS 金額`, "mysql").map((x) => x.kind)).toEqual(["word", "string", "word", "word"]);
    expect(tokens(`WHERE a = :user.region`, "postgres").at(-1)).toMatchObject({ kind: "param", text: ":user.region" });
  });
});

describe("wrapParts", () => {
  it("moves a leading WITH out, and takes out the final ORDER BY when nothing limits the rows", () => {
    const p = wrapParts("WITH a AS (SELECT 1 AS x ORDER BY 1), b (y) AS (SELECT x FROM a)\nSELECT y AS 金額 FROM b ORDER BY 金額 DESC, 2 -- last", "postgres");
    expect(p.head).toBe("WITH a AS (SELECT 1 AS x ORDER BY 1), b (y) AS (SELECT x FROM a)");
    expect(p.body).toBe("SELECT y AS 金額 FROM b");
    expect(p.order).toEqual([
      { name: "金額", desc: true },
      { position: 2, desc: false },
    ]);
    expect(wrapParts("WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT n FROM r", "postgres")).toMatchObject({
      head: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 3)",
      body: "SELECT n FROM r",
    });
    expect(wrapParts("WITH m AS MATERIALIZED (SELECT 1 AS x) SELECT x FROM m", "postgres").head).toBe("WITH m AS MATERIALIZED (SELECT 1 AS x)");
  });

  it("keeps the ORDER BY that decides which rows are there (TOP, LIMIT, OFFSET, FETCH)", () => {
    for (const [sql, dialect] of [
      ["SELECT TOP 10 a FROM t ORDER BY a DESC", "mssql"],
      ["SELECT a FROM t ORDER BY a DESC LIMIT 10", "postgres"],
      ["SELECT a FROM t ORDER BY a DESC OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY", "oracle"],
      ["SELECT a FROM t ORDER BY a DESC FETCH FIRST 10 ROWS ONLY", "oracle"],
    ] as const) {
      const p = wrapParts(sql, dialect);
      expect(p.body).toBe(sql);
      expect(p.order).toEqual([{ name: "a", desc: true }]);
    }
  });

  it("finds the main statement's ORDER BY: not a window's, a subquery's, a comment's or a string's", () => {
    const p = wrapParts("SELECT ROW_NUMBER() OVER (ORDER BY a) AS n, (SELECT MAX(b) FROM u ORDER BY 1) AS m, 'ORDER BY x' AS s FROM t /* ORDER BY y */", "postgres");
    expect(p.order).toBeUndefined();
    expect(p.body).toMatch(/\/\* ORDER BY y \*\/$/);
    // a union's ORDER BY is the whole statement's
    expect(wrapParts("SELECT a FROM t UNION ALL SELECT a FROM u ORDER BY a", "sqlite")).toMatchObject({ body: "SELECT a FROM t UNION ALL SELECT a FROM u", order: [{ name: "a", desc: false }] });
    // a parameter named like a keyword is not one
    expect(wrapParts("SELECT a FROM t WHERE n < :limit ORDER BY a", "mssql").body).toBe("SELECT a FROM t WHERE n < :limit");
  });

  it("says when the final ORDER BY is not by result columns (an expression, a table's column)", () => {
    expect(wrapParts("SELECT o.d AS 日 FROM o ORDER BY o.d", "postgres")).toMatchObject({ body: "SELECT o.d AS 日 FROM o", orderNotByColumns: true });
    expect(wrapParts("SELECT a FROM t ORDER BY a + 1", "postgres").orderNotByColumns).toBe(true);
    expect(wrapParts("SELECT a FROM t ORDER BY CASE WHEN a IS NULL THEN 1 END", "postgres").orderNotByColumns).toBe(true);
    expect(wrapParts(`SELECT a AS "Ab" FROM t ORDER BY "Ab" NULLS LAST`, "postgres").order).toEqual([{ name: "Ab", quoted: true, desc: false, nulls: "LAST" }]);
    expect(wrapParts("SELECT a AS [x]]y] FROM t ORDER BY [x]]y]", "mssql").order).toEqual([{ name: "x]y", quoted: true, desc: false }]);
  });

  it("moves SQL Server's OPTION to the end, and refuses FOR XML / JSON", () => {
    const p = wrapParts("SELECT a FROM t ORDER BY a OPTION (RECOMPILE)", "mssql");
    expect(p).toMatchObject({ body: "SELECT a FROM t", option: "OPTION (RECOMPILE)" });
    expect(wrapStatement(p, "*", "/*m*/")).toBe("SELECT * FROM (\nSELECT a FROM t\n) devbi_d\n/*m*/\nOPTION (RECOMPILE)");
    expect(() => wrapParts("SELECT a FROM t FOR JSON PATH", "mssql")).toThrow(WrapError);
    expect(() => wrapParts("SELECT a FROM t FOR XML AUTO", "mssql")).toThrow(/FOR XML/);
    // FOR UPDATE is not read here (the read-only check refuses it before)
    expect(() => wrapParts("SELECT (SELECT a FROM u FOR XML PATH('')) AS x FROM t", "mssql")).not.toThrow();
  });

  it("knows what limits the rows: not a name like limit, not one SELECT of a UNION; PostgreSQL's DISTINCT ON", () => {
    // SQL Server: limit and offset are plain names there
    expect(wrapParts("SELECT c.limit AS 限度, k FROM c ORDER BY k", "mssql").body).toBe("SELECT c.limit AS 限度, k FROM c");
    expect(wrapParts("SELECT k, offset AS o FROM c ORDER BY k", "mssql").body).toBe("SELECT k, offset AS o FROM c");
    // TOP of the first SELECT of a UNION does not pick by the final ORDER BY
    expect(wrapParts("SELECT TOP 1 a FROM t UNION ALL SELECT 3 ORDER BY a", "mssql").body).toBe("SELECT TOP 1 a FROM t UNION ALL SELECT 3");
    expect(wrapParts("SELECT DISTINCT TOP 5 a FROM t ORDER BY a", "mssql").body).toBe("SELECT DISTINCT TOP 5 a FROM t ORDER BY a");
    expect(wrapParts("SELECT a FROM t ORDER BY a OFFSET 10 ROWS", "mssql").body).toBe("SELECT a FROM t ORDER BY a OFFSET 10 ROWS");
    // DISTINCT ON keeps the first row of each by the ORDER BY
    const on = "SELECT DISTINCT ON (g) g, v FROM t ORDER BY g, v DESC";
    expect(wrapParts(on, "postgres").body).toBe(on);
    expect(wrapParts("SELECT t.offset FROM t ORDER BY 1", "postgres").body).toBe("SELECT t.offset FROM t");
  });

  it("refuses a WITH it cannot read", () => {
    expect(() => wrapParts("WITH a AS SELECT 1", "postgres")).toThrow(WrapError);
  });
});

describe("the wrapped statement", () => {
  it("pages each database's way, with whole numbers only", () => {
    expect(tailOf("postgres", { where: ["a = $1"], orderBy: ['"a" ASC'], page: { offset: 200, limit: 100 } })).toBe(' WHERE a = $1\n ORDER BY "a" ASC\n LIMIT 100 OFFSET 200');
    expect(tailOf("mssql", { page: { offset: 0, limit: 100 } })).toBe(" OFFSET 0 ROWS FETCH NEXT 100 ROWS ONLY");
    expect(tailOf("oracle", { page: { offset: 5, limit: 1 } })).toBe(" OFFSET 5 ROWS FETCH NEXT 1 ROWS ONLY");
    expect(() => tailOf("mysql", { page: { offset: 0.5, limit: 1 } })).toThrow(WrapError);
    expect(() => tailOf("mysql", { page: { offset: -1, limit: 1 } })).toThrow(WrapError);
  });

  it("numbers DevBI's placeholders after the dataset's", () => {
    const b = new Binder("postgres", ["2024-04-01"]);
    expect(b.add("関東", "text")).toBe("CAST($2 AS text)");
    expect(b.add(5, "number")).toBe("CAST($3 AS numeric)");
    expect(new Binder("oracle", [1, 2]).add("x", "text")).toBe(":p3");
    expect(new Binder("mssql").add("x", "text")).toBe("@p1");
    expect(new Binder("mysql", [1]).add("x", "text")).toBe("?");
  });

  it("writes the filters as SQL with every value a placeholder, and column names quoted", () => {
    const ss = new ServerSideSql("mssql", [{ name: "地域", type: "string" }, { name: "金]額", type: "int" }, { name: "日", type: "date" }], "api/x.sql");
    const b = new Binder("mssql");
    const where = ss.where(
      {
        columnFilters: {
          地域: { kind: "textSet", condition: { mode: "contains", value: "50%_[a]" }, set: { mode: "exclude", values: ["関東", ""] } },
          "金]額": { kind: "numberSet", condition: { mode: "comparison", operator: "!=", value: "12" } },
          日: { kind: "dateSet", condition: { mode: "range", from: "2024-04-30", to: "2024-04-01" } },
        },
        globalText: " 東 ",
      },
      b,
    );
    const blank = "([地域] IS NULL OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE([地域], N' ', ''), NCHAR(12288), ''), NCHAR(9), ''), NCHAR(10), ''), NCHAR(13), '') = N'')";
    expect(where).toEqual([
      "LOWER([地域]) LIKE LOWER(@p1) ESCAPE '!'",
      `(NOT ${blank} AND NOT ([地域] IN (@p2)))`,
      "[金]]額] <> @p3",
      "([日] >= CAST(@p4 AS date) AND [日] < CAST(@p5 AS date))",
      "(LOWER([地域]) LIKE LOWER(@p6) ESCAPE '!')",
    ]);
    expect(b.params).toEqual(["%50!%!_![a]%", "関東", 12, "2024-04-01", "2024-05-01", "%東%"]);
    expect(ss.orderBy([{ columnKey: "地域", direction: "desc" }], undefined, ["日"])).toEqual([`CASE WHEN ${blank} THEN 1 ELSE 0 END`, "[地域] DESC", "[日] ASC"]);
  });

  it("orders by the dataset's own ORDER BY until the viewer sorts, then by the key", () => {
    const ss = new ServerSideSql("oracle", [{ name: "受注日", type: "date" }, { name: "ID", type: "int" }, { name: "金額", type: "float" }], "api/x.sql");
    const own = wrapParts("SELECT d AS 受注日, id, amount AS 金額 FROM t ORDER BY 受注日 DESC NULLS LAST, 3", "oracle").order;
    // an unquoted id is ID in Oracle's answer
    expect(ss.orderBy(undefined, own, ["id"])).toEqual(['"受注日" DESC NULLS LAST', '"金額" ASC', '"ID" ASC']);
    // ties of the viewer's sort keep the dataset's own order, as the browser's sort does
    expect(ss.orderBy([{ columnKey: "金額", direction: "asc" }], own, ["id"])).toEqual(['CASE WHEN "金額" IS NULL THEN 1 ELSE 0 END', '"金額" ASC', '"受注日" DESC NULLS LAST', '"ID" ASC']);
    // an ORDER BY of something else: the key only
    expect(ss.orderBy([], [{ name: "nope", desc: false }], ["ID"])).toEqual(['"ID" ASC']);
  });

  it("adds up without running over, and refuses a sum of text", () => {
    const ss = new ServerSideSql("mssql", [{ name: "n", type: "int" }, { name: "s", type: "string" }], "api/x.sql");
    expect(ss.aggregate(ss.column("n"), "sum")).toBe("SUM(CAST([n] AS bigint))");
    expect(ss.aggregate(ss.column("n"), "avg")).toBe("AVG(CAST([n] AS float))");
    expect(ss.aggregate(ss.column("s"), "max")).toBe("MAX([s])");
    expect(() => ss.aggregate(ss.column("s"), "sum")).toThrow(/数ではないので sum/);
    expect(() => ss.aggregates({ n: ["sum", "median"] })).toThrow(/median/);
    expect(ss.aggregates({ n: ["sum", "sum", "count"] })).toHaveLength(2);
  });

  it("refuses a value that is not what its column holds", () => {
    const ss = new ServerSideSql("postgres", [{ name: "n", type: "int" }, { name: "d", type: "timestamp" }, { name: "ok", type: "bool" }], "api/x.sql");
    const b = new Binder("postgres");
    expect(() => ss.where({ columnFilters: { n: { kind: "numberSet", set: { values: ["1", "x"] } } } }, b)).toThrow(/数ではありません/);
    expect(() => ss.where({ columnFilters: { d: { kind: "dateSet", set: { values: ["2024-13-01"] } } } }, b)).toThrow(/日付/);
    expect(() => ss.where({ columnFilters: { ok: { kind: "textSet", set: { values: ["maybe"] } } } }, b)).toThrow(/真偽/);
    expect(() => ss.where({ columnFilters: { n: { kind: "numberSet", set: { values: Array(1001).fill("1") } } } }, b)).toThrow(/1,000 個まで/);
    expect(() => ss.where({ globalText: "x".repeat(1001) }, b)).toThrow(/長すぎます/);
    // a number as the column's type (PostgreSQL: an index on a bigint stays usable; a real is 0.1f)
    const typed = new ServerSideSql("postgres", [{ name: "id", type: "int", dbType: "bigint" }, { name: "r", type: "float", dbType: "real" }, { name: "c", type: "string", dbType: "character(5)" }, { name: "u", type: "string", dbType: "uuid" }, { name: "j", type: "string", dbType: "json" }], "api/x.sql");
    expect(typed.where({ columnFilters: { id: { kind: "numberSet", condition: { mode: "comparison", operator: "=", value: 5 } } } }, new Binder("postgres"))).toEqual(['"id" = CAST($1 AS bigint)']);
    expect(typed.where({ columnFilters: { id: { kind: "numberSet", condition: { mode: "comparison", operator: ">", value: 1.5 } } } }, new Binder("postgres"))).toEqual(['"id" > CAST($1 AS numeric)']);
    expect(typed.where({ columnFilters: { r: { kind: "numberSet", set: { values: ["0.1"] } } } }, new Binder("postgres"))).toEqual(['("r" IN (CAST($1 AS real)))']);
    expect(typed.where({ columnFilters: { c: { kind: "textSet", set: { values: ["ab   "] } } } }, new Binder("postgres"))).toEqual(['("c" IN ($1))']);
    expect(typed.where({ columnFilters: { u: { kind: "textSet", set: { values: ["x"] } } } }, new Binder("postgres"))).toEqual(['(CAST("u" AS text) IN (CAST($1 AS text)))']);
    expect(() => typed.orderBy([{ columnKey: "j", direction: "asc" }], undefined, [])).toThrow(/json）は並べ替えに使えません/);
    expect(() => typed.listed(typed.column("j"))).toThrow(/値の一覧に使えません/);
    // はい / いいえ as the table shows booleans
    expect(ss.where({ columnFilters: { ok: { kind: "textSet", set: { values: ["はい"] } } } }, new Binder("postgres"))).toEqual(['("ok" IN (CAST($1 AS boolean)))']);
    // a big whole number stays exact
    const big = new Binder("postgres");
    ss.where({ columnFilters: { n: { kind: "numberSet", set: { values: ["9007199254740993"] } } } }, big);
    expect(big.params).toEqual(["9007199254740993"]);
  });
});

describe("Turns", () => {
  it("lets `size` through at a time, the others in order", async () => {
    const t = new Turns(2);
    const order: number[] = [];
    const a = await t.take(undefined, 1000, "busy");
    const b = await t.take(undefined, 1000, "busy");
    const c = t.take(undefined, 1000, "busy").then((done) => (order.push(3), done));
    const d = t.take(undefined, 1000, "busy").then((done) => (order.push(4), done));
    a();
    a(); // twice is once
    (await c)();
    b();
    (await d)();
    expect(order).toEqual([3, 4]);
    expect(t.idle).toBe(true);
  });

  it("gives up after the wait, and leaves the line when the request goes away", async () => {
    const t = new Turns(1);
    const first = await t.take(undefined, 1000, "busy");
    await expect(t.take(undefined, 20, "混んでいます")).rejects.toThrow(TurnTimeout);
    const stop = new AbortController();
    const waiting = t.take(stop.signal, 1000, "busy");
    stop.abort();
    await expect(waiting).rejects.toThrow(QueryAborted);
    await expect(t.take(stop.signal, 1000, "busy")).rejects.toThrow(QueryAborted);
    first();
    expect(t.idle).toBe(true);
  });
});
