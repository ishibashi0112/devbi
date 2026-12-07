// The SQL Server cases the C# reference (dotnet/) must answer the same way: how a file is split, checked and
// bound. This test writes what the TypeScript code answers to fixtures/sqlserver-cases.json; the C# tests
// (dotnet/test/DevBI.Server.Tests/ParityTests.cs) read it and compare. When a change here alters an answer,
// `pnpm test -u` rewrites the file, and the C# tests then say whether the C# code still agrees.
import { describe, expect, it } from "vitest";
import {
  accessLines,
  actionValues,
  bindParameters,
  crossSiteProblem,
  parseAction,
  writeStatement,
  connectionOf,
  parameters,
  parseDataset,
  readOnlyProblem,
  rowLevelSignal,
  snapshotOf,
  splitStatements,
  viewerOf,
  type Dataset,
  type DevBIUser,
} from "../src/index.js";
import { tableUserOf } from "../src/access.js";
import { insertsOneRow } from "../src/sqltext.js";
import type { ColumnType } from "../src/result.js";
import { ServerSideSql, wrappedStatement, type ColumnInfo } from "../src/server-side.js";
import { tailOf, wrapParts } from "../src/wrap.js";

const texts = [
  "SELECT 1",
  "﻿-- 受注\r\n-- 二行目\r\nSELECT * FROM t;\r\n",
  "-- 上\n\n-- 説明\nSELECT a FROM t\nGO\nSELECT b FROM t\ngo 2\n/\nSELECT c",
  "/* 見出し\n * 二行目\n */\nSELECT 1 /* 中 */ ; -- 後ろ\n",
  "SELECT 'a;b', N'c''d;', [e;]]f], \"g;h\" FROM t;",
  "SELECT 1 -- 終わらない 'x\n; SELECT 'open",
  "SELECT 1\r\nGO\r\n\r\nSELECT 2\rGO\r",
  "  GO  \nSELECT 1\n  /  \n",
  "-- a\nSELECT 1\n-- b\n;\n-- c\n",
  "SELECT /* 終わらない",
  "SELECT 'GO\nGO\n' AS a\nGO -- 区切りではない\nSELECT 2",
  "/* /* 入れ子 */ SELECT 1 */ SELECT 2",
  "SELECT 1 -- 行の区切り? FROM t",
  "\n\n  -- 説明\n  SELECT 1 ;;; SELECT 2\n",
  'SELECT x AS "a""b;" FROM t',
];

const sqls = [
  "SELECT * FROM t",
  "WITH a AS (SELECT 1 AS x) SELECT * FROM a",
  "DELETE FROM t",
  "select * into copy from t",
  "SELECT id AS [update], 'delete' AS s, \"insert\" FROM t",
  "SELECT o.update_date, o.[drop] FROM orders o",
  "SELECT * FROM t WITH (UPDLOCK)",
  "SELECT * FROM t WITH (NOLOCK)",
  "SELECT NEXT VALUE FOR seq",
  "SELECT * FROM t FOR UPDATE",
  "SELECT * FROM t FOR SHARE",
  "SELECT * FROM t FOR JSON PATH",
  "SELECT 1; SELECT 2",
  "SELECT 'a';",
  "(SELECT 1)",
  "",
  "EXEC sp_who",
  "SELECT * FROM OPENROWSET('x', 'y')",
  "SELECT 受注番号, 地域 FROM 受注 WHERE 地域 = :地域",
  "SELECT a::date, ':skip', [col:x], \"q:y\" FROM t -- :nope\nWHERE d >= :from AND d < :to AND x = :FROM /* :no */",
  "SELECT :a1, :_b, :1, ::c, :ä, x:y FROM t",
  "SELECT * FROM t WHERE name = :name_that_is_long_and_has_digits_123",
  "SELECT 　* FROM t WHERE a = :a　AND b = :b",
  "SELECT e.@x, #tmp.a, $y FROM #tmp",
  "WITH FUNCTION f() RETURNS INT BEGIN RETURN 1 END SELECT f()",
  "SELECT * FROM t WHERE x IN (SELECT y FROM u FOR XML PATH(''))",
  "SELECT [a]]b], [c:d] FROM t WHERE x = :p",
  "SELECT\t:a\v:b :c FROM t WHERE （:受注日） = :受注日",
  "SELECT 1 FROM t -- 終わり",
  "SELECT n.nextval, NEXTVAL FROM t",
  "SELECT 1 FROM t WITH (TABLOCKX, HOLDLOCK)",
  "SELECT * FROM t FOR NO KEY UPDATE",
  "SELECT * FROM t FOR KEY SHARE",
  "SELECT o.[into], [o].exec FROM o",
  "SELECT a FROM t\nWHERE a = N'x'''';DROP TABLE t--'",
  `SELECT ${"a".repeat(300)}, update_x, x_update, "${"b".repeat(10)}" FROM t`,
  // :user.<attribute>, the signed-in user's values (docs/design/row-level-security.md 6.1): `user` in ASCII letters only
  "SELECT * FROM t WHERE r = :user.region AND s = :USER.Region AND o = :User.id AND x = :user.地域 AND y = :user_id",
  "SELECT :user., :user..x, :user.1x, :userx.y, :user .x, x:user.y, :user.a.b, ':user.q', [:user.w], \"q:user.e\" FROM t",
  "SELECT :ｕｓｅｒ.x, :uſer.x, :user.ſ, :user, :user.region::text, ::user.x FROM t -- :user.c",
  `SELECT :user.${"a".repeat(130)}, :${"u".repeat(125)}ser.x FROM t`,
  "SELECT :user.update, :user.into, :user.delete FROM t",
  // SQL Server reads a word glued to a number, to money or after U+200B / U+0085 as its own word (a second statement)
  "SELECT 1DROP TABLE t",
  "SELECT 1e1SELECT 2",
  "SELECT 1eSET NOCOUNT ON",
  "SELECT 1e+DELETE FROM t",
  "SELECT 0xTRUNCATE TABLE t",
  "SELECT 0xDEDROP FROM t",
  "SELECT 0xADD FROM t",
  "SELECT $1DROP TABLE t",
  "SELECT 1-¥DELETE FROM t",
  "SELECT 1.DROP TABLE t",
  "SELECT 1. DROP TABLE t",
  "SELECT .5DROP TABLE t",
  "SELECT 1\u200bDROP TABLE t",
  "SELECT 1\u0085DROP TABLE t",
  "SELECT 1\u200b:a, x\u200b:b FROM t",
  "SELECT 受注DROP, 受注\u200bDROP FROM t",
  "SELECT a1DROP, _1DROP, @x#DROP, #t1DROP, $IDENTITY FROM t",
  "SELECT t.1DROP FROM t",
  "SELECT ¥:a, 1:b, $:c FROM t",
  `SELECT ${"a".repeat(300)}DROP FROM t`,
];

const datasets: { name: string; text: string }[] = [
  { name: "orders", text: "-- 受注の明細\n-- connection: erp\nSELECT * FROM orders WHERE d >= :from;\n" },
  { name: "daily", text: "-- 日ごと\n-- snapshot: 12:00、6:30, 06:30\n-- Connection : Sales-DB 2\n\nSELECT d, SUM(a) AS a FROM t WHERE d >= :From AND d < :to AND k = :from GROUP BY d" },
  { name: "bad_time", text: "-- snapshot: 24:00\nSELECT 1" },
  { name: "bad_time2", text: "-- snapshot: 6時\nSELECT 1" },
  { name: "no_time", text: "-- snapshot:\nSELECT 1" },
  { name: "late", text: "SELECT 1\n-- connection: erp\n-- snapshot: 06:00" },
  { name: "empty", text: "-- 何もない\n" },
  { name: "two", text: "SELECT 1;\nSELECT 2" },
  { name: "writes", text: "-- 書く\nUPDATE t SET a = 1" },
  { name: "into", text: "SELECT * INTO copy FROM orders" },
  { name: "locks", text: "SELECT * FROM t WITH (XLOCK)" },
  { name: "several", text: "SELECT 'a' + 'b;' FROM t WHERE x = ']'; DROP TABLE t" },
  { name: "not_select", text: "-- 説明\n(SELECT 1)" },
  { name: "spaces", text: "　-- connection:　erp　\n -- snapshot:　07:00　08:00\nSELECT 1" },
  // -- roles:, -- access: and :user.<attribute> (docs/design/row-level-security.md 6 章)
  {
    name: "rls",
    text: "-- 地域で絞る\n-- roles: 経理, CORP\\Managers、 経理\n\n-- 説明の 2 行目\nSELECT * FROM t WHERE r = :user.Region AND d >= :from AND o = :USER.id AND r2 = :user.region",
  },
  { name: "rls_all", text: "-- 全員\n-- Access : ALL\nSELECT * FROM t WHERE d >= :from" },
  { name: "rls_both", text: "-- access: all\nSELECT * FROM t WHERE r = :user.region" },
  { name: "rls_snapshot_user", text: "-- snapshot: 06:00\nSELECT * FROM t WHERE r = :user.region" },
  { name: "rls_snapshot_roles", text: "-- snapshot: 06:00\n-- roles: a\n-- access: all\nSELECT * FROM t" },
  { name: "rls_snapshot_all", text: "-- snapshot: 06:00\n-- access: all\nSELECT * FROM t" },
  { name: "rls_param_user", text: "-- param: user.region text\nSELECT * FROM t WHERE r = :user.region" },
  { name: "rls_typed", text: "-- param: r text[]\nSELECT * FROM t WHERE r IN (:r) AND o = :user.id AND x IN (:user.id)" },
  { name: "rls_bare", text: "SELECT * FROM t WHERE r = :user AND s = :User" },
  { name: "rls_late", text: "-- 説明\nSELECT * FROM t WHERE r = :user.region\n-- roles: a" },
  { name: "rls_typo", text: "-- role: 経理\nSELECT * FROM t" },
  // -- param: and -- key: (docs/design/sql-datasets.md 4 章)
  {
    name: "typed",
    text:
      "-- 受注の明細\n-- param: from date label=受注日（から） default=month_start\n-- param: regions text[] label=\"地域 （複数）\" values=regions default=all\n" +
      "--param:customer integer optional hidden\n-- key: 受注番号, \"行, 番号\"、 \"a\"\"b\"\n\n-- 説明の 2 行目\n-- Param : status text default=\"受付 \"\"中\"\"\"\n" +
      "SELECT * FROM t WHERE d >= :from AND r IN (:Regions) AND (:customer IS NULL OR c = :customer) AND s = :status AND x = :plain",
  },
  { name: "typed_late", text: "SELECT * FROM t WHERE a = :a\n-- param: a date" },
  {
    name: "typed_defaults",
    text:
      "-- param: a date default=today-30\n-- param: b datetime default=2024-04-01T09:00\n-- param: c text default=\"\"\n-- param: d number default=-1.5e3\n" +
      "-- param: e boolean default=false\n-- param: f integer[] default=1,2\n-- param: g text[] default=all\nSELECT :a, :b, :c, :d, :e FROM t WHERE x IN (:f) AND y IN (:g)",
  },
  ...[
    "-- param: d",
    "-- param:",
    "-- param: d day",
    "-- param: d text[ ]",
    "-- param: nope date",
    "-- param: d date\n-- param: D date",
    "-- param: d date colour=red",
    "-- param: d date label",
    "-- param: d date label=",
    "-- param: d date optional=yes",
    "-- param: d date label=a label=b",
    "-- param: d date label=\"a",
    "-- param: d=1 date",
    "-- param: d type=date",
    "-- param: r text[] optional",
    "-- param: user.region text",
    "-- param: 1d text",
    "-- param: d integer default=1.5",
    "-- param: d integer default=9007199254740992",
    "-- param: d date default=2024-02-30",
    "-- param: d date default=2024-02-29",
    "-- param: d date default=2023-02-29",
    "-- param: d datetime default=2024-04-01T24:00",
    "-- param: d date default=today+",
    "-- param: d date default=",
    "-- param: r integer[] default=1,,2",
    "-- param: r integer[] default=all",
    "-- param: d boolean default=yes",
    "-- param: d date values=../x",
    "-- key:",
    "-- key: a, a",
    "-- key: a\n-- key: b",
    "-- key: \"a\" b",
    "-- key: \"a",
    "-- param: r text[]\n-- 説明\n",
  ].map((head, i) => ({ name: `bad${i}`, text: `-- 説明\n${head}\nSELECT * FROM t WHERE d = :d AND r IN (:r)` })),
  { name: "multi_eq", text: "-- param: r text[]\nSELECT * FROM t\nWHERE\n  r = :r" },
  { name: "multi_two", text: "-- param: r text[]\nSELECT * FROM t WHERE r IN (:r, 'x')" },
  { name: "multi_name", text: "-- param: r text[]\nSELECT * FROM t WHERE rIN (:r)" },
  { name: "multi_not_in", text: "-- param: r text[]\nSELECT * FROM t WHERE r NOT IN(\n  :r\n) OR [x]IN (:r)" },
  { name: "multi_space", text: "-- param: r text[]\nSELECT * FROM t WHERE r\u3000In\u3000(\u3000:r )" },
  { name: "multi_dotless", text: "-- param: r text[]\nSELECT * FROM t WHERE r \u0131n (:r)" },
  { name: "late_block", text: "/* 受注 */\n-- param: r text[]\nSELECT * FROM t WHERE r IN (:r)" },
  { name: "late_key", text: "-- param: d date\nSELECT * FROM t\n-- key: id\nWHERE d = :d" },
  { name: "late_in_sql", text: "SELECT * FROM t WHERE d = :d -- param: d date\n  -- Param : d" },
  { name: "late_not", text: "-- 説明\nSELECT * FROM t WHERE d = :d -- the param: d\n-- keys: a" },
  { name: "nonchar", text: "-- 受注\uFFFE\n-- roles: ａ\uFFFE\nSELECT * FROM t WHERE r = :user.region" },
];

// The -- roles: and -- access: lines (accessLines), and the text search for row-level mode (rowLevelSignal).
const accessTexts = [
  "-- roles: 経理, CORP\\Managers\nSELECT 1",
  "-- roles: 経理、経理 , ,b\n-- access: all\nSELECT 1",
  "\uFEFF-- 説明\r\n\r\n  --ROLES:a\r\nSELECT 1",
  "-- roles:\nSELECT 1",
  "-- roles: ,、 \nSELECT 1",
  "-- roles: a\n-- roles: b\nSELECT 1",
  "-- access: all\n-- 説明\n-- access: all\nSELECT 1",
  "-- access: some\nSELECT 1",
  "-- access:\nSELECT 1",
  "-- access: all rows\nSELECT 1",
  "-- Access: All\nSELECT 1",
  "-- ｒｏｌｅｓ： 経理\nSELECT 1",
  "-- roles：経理\nSELECT 1",
  "-- roleſ: 経理\nSELECT 1",
  "\u3000-- access:\u3000all\u3000\nSELECT 1",
  "-- roles 経理\nSELECT 1",
  "-- access all\nSELECT 1",
  "-- x\n-- access\tall\nSELECT 1",
  "-- access all_rows\nSELECT 1",
  "-- accessall\nSELECT 1",
  "-- Access log の SQL\nSELECT 1",
  "-- access\nSELECT 1",
  "-- role: 経理\nSELECT 1",
  "-- rolse: 経理\nSELECT 1",
  "-- Roels : 経理\nSELECT 1",
  "-- acess: all\nSELECT 1",
  "-- accesss: all\nSELECT 1",
  "-- rules: a\nSELECT 1",
  "-- roads: a\nSELECT 1",
  "-- ro: a\nSELECT 1",
  "-- myroles: x\nSELECT 1",
  "--- roles: a\nSELECT 1",
  "-- @roles: a\nSELECT 1",
  "-- ※access: all\nSELECT 1",
  "-- see roles: below\nSELECT 1",
  "-- access::text\nSELECT 1",
  "-- roles:: a\nSELECT 1",
  "-- roles: a\rb\nSELECT 1",
  "-- roles: a\u2028b\nSELECT 1",
  "-- ROLES: Ｃｏｒｐ\\ｘ\nSELECT 1",
  "-- connection: erp\n-- roles: a\n-- snapshot: 06:00\nSELECT 1",
  "-- only comments\n-- roles: a",
  "",
  "SELECT 1\n-- roles: a",
  "SELECT 1 -- access: all",
  "/* roles: a */\nSELECT 1",
  "-- roles: a\n\nSELECT :user.id FROM t /* access: */",
  "SELECT a::text, access::int FROM t",
  "SELECT 'roles: x' FROM t",
  "SELECT access FROM t\nWHERE x = :USER.x",
  "SELECT 1 FROM t -- ｒｏｌｅｓ：",
  "SELECT '--' || 'access:' FROM t",
  "SELECT 1\r-- roles: a",
  "SELECT 1\u2028-- access: all",
  "SELECT 1\n-- Access log",
  // noncharacters, which .NET's normalization refuses (JavaScript keeps them)
  "SELECT 1 -- x\uFFFE",
  "-- 説明\uFFFE\n-- ｒｏｌｅｓ：\uFFFF経理\nSELECT 1",
  "-- \uFDD0access: all\nSELECT 1",
  "-- ａｃｃｅｓｓ：ａｌｌ\uFFFE\nSELECT 1",
];

// The row access/user.sql returns (tableUserOf), as the drivers hand it over: dates and timestamps as text.
const tableUsers: { columns: { name: string; type: ColumnType }[]; row: unknown[] | null }[] = [
  { columns: [{ name: "region", type: "string" }, { name: "roles", type: "string" }], row: ["関東", "営業、 経理 ,営業,, "] },
  { columns: [{ name: "Region", type: "string" }, { name: "ROLES", type: "string" }], row: [null, null] },
  { columns: [{ name: "region", type: "string" }, { name: "roles", type: "string" }], row: null },
  { columns: [{ name: "n", type: "int" }, { name: "f", type: "float" }, { name: "ok", type: "bool" }, { name: "blank", type: "string" }], row: [3, 1.5, false, " \u3000"] },
  { columns: [{ name: "since", type: "date" }, { name: "at", type: "timestamp" }, { name: "before", type: "timestamp" }], row: ["2024-01-02", "2024-01-02 03:04:05.123", "1969-12-31 23:59:59"] },
  { columns: [{ name: "id", type: "string" }], row: ["x"] },
  { columns: [{ name: "region", type: "string" }, { name: "REGION", type: "string" }], row: ["a", "b"] },
  { columns: [{ name: "roles", type: "int" }], row: [1] },
  { columns: [{ name: "地域", type: "string" }], row: ["a"] },
  { columns: [{ name: "a b", type: "string" }], row: ["a"] },
  { columns: [{ name: "user", type: "string" }], row: ["a"] },
  { columns: [{ name: "x", type: "string" }], row: null },
];

type BindCase = { text: string; values: Record<string, unknown>; user?: DevBIUser | null; rowLevel?: boolean };
const binds: BindCase[] = [
  { text: "SELECT * FROM t WHERE d >= :from AND d < :to AND x = :FROM", values: { to: "2024-05-01", from: "2024-04-01" } },
  { text: "SELECT * FROM t WHERE a = :a", values: { A: 1 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: 1.5 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: -9007199254740991 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: 2 ** 60 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: 1e300 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: true } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: null } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: { x: 1 } } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: [1] } },
  { text: "SELECT * FROM t WHERE a = :a", values: {} },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: 1, b: 2 } },
  { text: "SELECT * FROM t WHERE a = :a", values: { a: 1, A: 2 } },
  { text: "SELECT 1", values: { a: 1 } },
  { text: "SELECT '::a', :a, [:b], :b FROM t", values: { a: "x", b: "y" } },
  { text: "SELECT :地域, :ｘ FROM t", values: { 地域: "関東", ｘ: 0 } },
  { text: "SELECT * FROM t WHERE r = :user", values: { "user.region": "関東", user: "x" } },
  { text: "SELECT * FROM t WHERE r = :user", values: { user: "x" } },
  ...((): { text: string; values: Record<string, unknown> }[] => {
    const typed =
      "-- param: from date\n-- param: at datetime optional\n-- param: n integer\n-- param: r number\n-- param: ok boolean\n-- param: s text\n-- param: regions text[]\n" +
      "SELECT * FROM t WHERE d >= :from AND t < :at AND n = :n AND r = :r AND ok = :ok AND s = :s AND x IN (:regions) AND d < :from";
    const values = { from: "2024-04-01", at: "2024-04-01T09:00", n: 10, r: 1.5, ok: true, s: "関東", regions: ["関東", "近畿"] };
    const patches: Record<string, unknown>[] = [
      {},
      { at: null },
      { at: "2024-04-01" },
      { at: "2024-04-01 09:00:30.123456" },
      { at: "2024-04-01T09:00:30.1234567" },
      { at: "2024-04-01T24:00" },
      { at: "2024-04-01T09:60" },
      { at: "2024-04-01T09:00Z" },
      { at: "2024-04-01T9:00" },
      { from: "2024-02-30" },
      { from: "2024-02-29" },
      { from: "1900-02-29" },
      { from: "2000-02-29" },
      { from: "0000-01-01" },
      { from: "２０２４-04-01" },
      { from: 20240401 },
      { from: null },
      { n: 1.5 },
      { n: "10" },
      { n: -9007199254740991 },
      { n: 9007199254740992 },
      { n: 1e300 },
      { n: 1.5e-7 },
      { n: -0.000001 },
      { n: 1e21 },
      { n: 123456789012345680000 },
      { n: 0.1 + 0.2 },
      { r: "1.5" },
      { r: 10 },
      { ok: 1 },
      { ok: false },
      { s: 1 },
      { s: "x".repeat(4000) },
      { s: "x".repeat(4001) },
      { s: "😀".repeat(2001) },
      { s: ["a"] },
      { s: { a: 1 } },
      { regions: [] },
      { regions: null },
      { regions: ["a", null] },
      { regions: ["a", 1] },
      { regions: ["a", ["b"]] },
      { regions: "関東" },
      { regions: Array.from({ length: 1001 }, (_, i) => String(i)) },
    ];
    return patches.map((p) => ({ text: typed, values: { ...values, ...p } }));
  })(),
  // the echoed value is cut at 40 characters, not between the two halves of 𠮷
  { text: "-- param: n integer\nSELECT * FROM t WHERE a = :n", values: { n: `${"a".repeat(38)}\u{20BB7}bc` } },
  { text: "-- param: n integer\nSELECT * FROM t WHERE a = :n", values: { n: `${"a".repeat(37)}\u{20BB7}bc` } },
  { text: "-- param: n integer[]\nSELECT * FROM t WHERE a IN (:n)", values: { n: [`${"a".repeat(37)}\u{20BB7}bc`] } },
  // the echoed value is written as JSON.stringify writes it
  { text: "-- param: n integer\nSELECT * FROM t WHERE a = :n", values: { n: '😀\n"x\\\u0001\u2028<>&\'' } },
  { text: "-- param: n integer[]\nSELECT * FROM t WHERE a IN (:n)", values: { n: [1, [2.5, "😀", null, true]] } },
  { text: "-- param: n integer[]\nSELECT * FROM t WHERE a IN (:n)", values: { n: [{ "😀": "\t", b: 1e21, c: [] }] } },
  { text: "-- param: ids integer[]\nSELECT * FROM t WHERE a IN (:ids) OR b IN (:ids)", values: { ids: Array.from({ length: 1000 }, (_, i) => i) } },
  {
    text: "-- param: ids integer[]\n-- param: more integer[]\nSELECT * FROM t WHERE a IN (:ids) OR b IN (:more) OR c = :x",
    values: { ids: Array.from({ length: 1000 }, (_, i) => i), more: Array.from({ length: 1000 }, (_, i) => i), x: 1 },
  },
  // The signed-in user's values (:user.<attribute>): from the user only, never from the values the browser sends
  ...((): BindCase[] => {
    const text = "SELECT * FROM t WHERE r = :user.region AND o = :USER.Id AND d >= :from AND r2 = :User.REGION";
    const values = { from: "2024-04-01" };
    return [
      { text, values, user: { id: " CORP\\yamada ", attrs: { Region: "関東" } } },
      { text, values, user: { id: "u", attrs: { region: " 関東 ", dept: "営業" } } },
      { text, values, user: { id: "u", attrs: { REGION: 0 } } },
      { text, values, user: { id: "u", attrs: { region: false } } },
      { text, values, user: { id: "u", attrs: { region: 1.5 } } },
      { text, values, user: { id: "u", attrs: { region: 2 ** 60 } } },
      { text, values, user: { id: "u", attrs: {} } },
      { text, values, user: { id: "u" } },
      { text, values, user: { id: "u", attrs: { region: "" } } },
      { text, values, user: { id: "u", attrs: { region: " \u3000" } } },
      { text, values, user: { id: "u", attrs: { region: null } } },
      { text, values, user: { id: "" } },
      { text, values, user: { id: " \t" } },
      { text, values, user: null },
      { text, values },
      { text, values: { ...values, "user.region": "近畿" }, user: { id: "u", attrs: { region: "関東" } } },
      { text, values: { "USER.Region": "近畿", ...values }, user: { id: "u", attrs: { region: "関東" } } },
      { text, values: { ...values, "user.": "x" }, user: { id: "u", attrs: { region: "関東" } } },
      { text: "SELECT * FROM t WHERE o = :user.id", values: { "uſer.id": "x" }, user: { id: "u" } },
      { text: "SELECT * FROM t WHERE o = :user.id", values: { user_id: "x" }, user: { id: "u" } },
      { text: "SELECT * FROM t WHERE a = :user", values: { user: "x" }, rowLevel: true },
      { text: "SELECT * FROM t WHERE a = :user", values: { USER: "x" }, rowLevel: false },
      { text: "SELECT * FROM t WHERE a = :User", values: { User: "x" }, user: { id: "u" }, rowLevel: true },
      { text: "SELECT * FROM t WHERE a = :user_id", values: { user_id: "x" }, user: { id: "u" }, rowLevel: true },
      { text: "-- param: r text[]\nSELECT * FROM t WHERE r IN (:r) AND o = :user.id AND x IN (:user.id)", values: { r: ["a", "b"] }, user: { id: "u" } },
      { text: "SELECT * FROM t WHERE r = :user.地域 AND o = :user.id", values: {}, user: { id: "CORP\\鈴木", attrs: { 地域: "近畿" } } },
      { text: "SELECT * FROM t WHERE r = :user.id", values: {}, user: { id: "u", attrs: { region: "x" } }, rowLevel: true },
    ];
  })(),
];

// The server-side table: how a dataset's SQL is cut to be wrapped (wrapParts).
const wraps = [
  "SELECT a, b FROM t ORDER BY a DESC, [b] ASC",
  "SELECT TOP 5 a FROM t ORDER BY a",
  "SELECT TOP (5) WITH TIES a FROM t ORDER BY a",
  "SELECT DISTINCT TOP 5 a FROM t ORDER BY 1",
  "SELECT ALL TOP 5 a FROM t ORDER BY a",
  "SELECT a FROM t UNION SELECT TOP 1 a FROM u ORDER BY a",
  "SELECT a FROM t ORDER BY a OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY",
  "SELECT a, t.offset FROM t ORDER BY t.offset",
  "SELECT a FROM t ORDER BY a, b.fetch",
  "WITH a AS (SELECT 1 AS x), b (y) AS (SELECT 2) SELECT * FROM a, b ORDER BY x",
  "WITH a AS (SELECT 1 AS x) , [b c] AS (SELECT 2 AS y)\nSELECT * FROM a ORDER BY x DESC",
  "WITH a AS (SELECT 1 AS x)",
  "WITH a (SELECT 1) SELECT 1",
  "SELECT * FROM t FOR JSON PATH",
  "SELECT * FROM t FOR XML AUTO",
  "SELECT * FROM t FOR BROWSE",
  "SELECT a FROM t ORDER BY a OPTION (RECOMPILE, MAXDOP 1)",
  "SELECT a FROM t WHERE x = 1 OPTION (RECOMPILE)",
  "SELECT a FROM t -- ORDER BY a\n",
  "SELECT a, ROW_NUMBER() OVER (ORDER BY a) AS n FROM t",
  "SELECT a FROM t ORDER BY CASE WHEN a = 1 THEN 0 ELSE 1 END",
  "SELECT N'ORDER BY' AS s, [order by] FROM t ORDER BY s NULLS LAST, [order by] DESC NULLS FIRST",
  "SELECT a FROM t ORDER BY 2, 0003 DESC",
  "SELECT a FROM t ORDER BY a COLLATE Latin1_General_BIN",
  "SELECT :x AS p, a FROM t WHERE b = :user.region ORDER BY p",
  'SELECT a FROM t ORDER BY "a""b", [c]]d]',
  "SELECT 1.5e3 AS n FROM t ORDER BY n ASC",
  "SELECT a FROM t ORDER BY a -- 説明",
  "SELECT\u3000a FROM t ORDER\u3000BY a",
  "SELECT 受注番号, 金額 FROM 受注 ORDER BY 金額 DESC, 受注番号",
  "SELECT a FROM t ORDER BY a,",
  "SELECT a FROM t ORDER BY NULL",
  "SELECT a FROM (SELECT TOP 3 a FROM t ORDER BY a) x ORDER BY a",
  "SELECT a FROM t ORDER BY 1DESC, 2ASC",
  "SELECT a FROM t ORDER BY a\u200bDESC\u0085OFFSET 1 ROWS",
  "SELECT 0x1F AS b, 1e AS f, $1 AS m, ¥2 AS y FROM t ORDER BY 1e1",
  "SELECT @@ROWCOUNT AS n, #t.a FROM #t ORDER BY #t.a",
  `SELECT ${"a".repeat(300)} FROM t ORDER BY ${"a".repeat(300)}`,
];

const SS_COLUMNS: ColumnInfo[] = [
  { name: "受注日", type: "date", dbType: "date" },
  { name: "受注日時", type: "timestamp", dbType: "datetime2(0)" },
  { name: "受注番号", type: "string", dbType: "varchar(20)" },
  { name: "行番号", type: "int", dbType: "int" },
  { name: "顧客", type: "string", dbType: "nvarchar(100)" },
  { name: "地域", type: "string", dbType: "nvarchar(20)" },
  { name: "数量", type: "int", dbType: "int" },
  { name: "単価", type: "float", dbType: "real" },
  { name: "金額", type: "float", dbType: "decimal(18,2)" },
  { name: "済", type: "bool", dbType: "bit" },
  { name: "時刻", type: "timestamp", dbType: "datetimeoffset(7)" },
  { name: "メモ", type: "string", dbType: "ntext" },
  { name: "値", dbType: "sql_variant" },
  { name: "2024", type: "string", dbType: "nvarchar(4)" },
  { name: "10", type: "int", dbType: "int" },
  { name: "x]y", type: "string", dbType: "nvarchar(5)" },
];
const SS_TEXT =
  "-- param: from date\n-- param: regions text[]\n-- key: 受注番号, 行番号\n" +
  "WITH ls AS (SELECT * FROM order_lines WHERE qty > :min)\n" +
  "SELECT o.order_date AS 受注日, o.order_no AS 受注番号 FROM orders o JOIN ls ON ls.order_no = o.order_no\n" +
  " WHERE o.order_date >= :from AND (:from IS NOT NULL) AND r IN (:regions) -- 説明\n ORDER BY 受注日 DESC, 2\n OPTION (RECOMPILE)";
const SS_PARAMS = { from: "2024-04-01", regions: ["関東", "近畿"], min: 0 };
type SsCase = { what: "rows" | "count" | "values" | "aggregate" | "query"; body: Record<string, unknown>; text?: string; columns?: ColumnInfo[]; user?: DevBIUser };
const text = (condition: Record<string, unknown>) => ({ kind: "textSet", condition });
const num = (condition: Record<string, unknown>) => ({ kind: "numberSet", condition });
const day = (condition: Record<string, unknown>) => ({ kind: "dateSet", condition });
const set = (kind: string, values: unknown[], mode?: unknown) => ({ kind, set: { ...(mode !== undefined ? { mode } : {}), values } });
const serverSide: SsCase[] = [
  { what: "rows", body: { start: 0, end: 100 } },
  { what: "count", body: {} },
  { what: "rows", body: { start: 300, end: 300 } },
  {
    what: "rows",
    body: {
      start: 100,
      end: 200,
      sort: [{ columnKey: "金額", direction: "desc" }, { columnKey: "地域", direction: "asc" }, { columnKey: "金額", direction: "asc" }, { columnKey: "値", direction: "desc" }],
      columnFilters: {
        地域: { ...set("textSet", ["関東", ""]), condition: { mode: "contains", value: "50%_[x]!" } },
        数量: num({ mode: "range", min: "1e3", max: 5000 }),
        単価: num({ mode: "comparison", operator: "!=", value: 1.5 }),
        受注日: day({ mode: "range", from: "2024-04-30", to: "2024-04-01" }),
        受注日時: set("dateSet", ["2024-04-01", "2024-12-31"]),
        時刻: day({ mode: "equals", value: "2024-02-29" }),
        済: set("textSet", ["はい", "0", "TRUE"]),
        "2024": text({ mode: "startsWith", value: "a" }),
        "10": num({ mode: "comparison", operator: ">=", value: "9007199254740993" }),
        "x]y": text({ mode: "endsWith", value: "]" }),
      },
      globalText: "  Ｘ ",
    },
  },
  {
    what: "count",
    body: {
      columnFilters: {
        地域: set("textSet", ["関東"], "exclude"),
        顧客: set("textSet", ["", "青葉"], "exclude"),
        受注番号: set("textSet", [""], "exclude"),
        数量: set("numberSet", ["1", " 2 ", "-0", ".5", "1e2"]),
        金額: set("numberSet", []),
        行番号: set("numberSet", [], "exclude"),
        受注日: set("dateSet", ["2024-04-01", ""], "exclude"),
        受注日時: day({ mode: "notEquals", value: "2024-04-01" }),
        時刻: day({ mode: "onOrBefore", value: "9999-12-31" }),
        値: text({ mode: "notBlank" }),
      },
      globalText: null,
    },
  },
  {
    what: "count",
    body: {
      columnFilters: {
        受注日: day({ mode: "onOrAfter", value: "2024-01-01" }),
        単価: set("numberSet", ["0.1"]),
        数量: num({ mode: "blank" }),
        金額: num({ mode: "notBlank" }),
        地域: text({ mode: "blank" }),
        顧客: text({ mode: "equals", value: "青葉" }),
        済: text({ mode: "notBlank" }),
        受注日時: day({ mode: "blank" }),
      },
      globalText: "x",
    },
  },
  { what: "count", body: { columnFilters: { 地域: { kind: "textSet", condition: null, set: null } }, globalText: "   " } },
  // refused (400), with the same words
  { what: "rows", body: { start: 0, end: 10, columnFilters: { nope: set("textSet", ["a"]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: { kind: "boolSet" } } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: {} } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: "関東" } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: text({ mode: "contains", value: "1" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: num({ mode: "blank" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ value: 1 }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: "LIKE", value: 1 }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", value: 1 }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: ">", value: "1; DROP" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ mode: "range", min: 1 }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: num({ mode: "comparison", operator: ">", value: true }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 数量: set("numberSet", ["x"]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 済: set("textSet", ["yes"]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 済: text({ mode: "contains", value: "1" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: day({ mode: "preset", preset: "today" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: day({ mode: "equals", value: "2024-02-30" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: day({ mode: "equals", value: "0099-01-01" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: day({ mode: "equals", value: 20240401 }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: day({ mode: "range", from: "2024-04-01" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 受注日: set("dateSet", ["2024/04/01"]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: text({ mode: "contains" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: text({ mode: "like", value: "a" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: text({ mode: "contains", value: "x".repeat(1001) }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: { kind: "textSet", condition: "x" } } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: { kind: "textSet", set: ["関東"] } } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: set("textSet", ["関東"], "all") } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: { kind: "textSet", set: { values: "関東" } } } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: set("textSet", [1]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: set("textSet", Array.from({ length: 1001 }, (_, i) => String(i))) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { メモ: set("textSet", ["a"]) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { メモ: text({ mode: "contains", value: "a" }) } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: [] } },
  { what: "rows", body: { start: 0, end: 10, globalText: 1 } },
  { what: "rows", body: { start: 0, end: 10, sort: [{ columnKey: "金額", direction: "up" }] } },
  { what: "rows", body: { start: 0, end: 10, sort: [{ columnKey: "金額" }] } },
  { what: "rows", body: { start: 0, end: 10, sort: [{ direction: "asc" }] } },
  { what: "rows", body: { start: 0, end: 10, sort: { columnKey: "金額" } } },
  { what: "rows", body: { start: 0, end: 10, sort: ["金額"] } },
  { what: "rows", body: { start: 0, end: 10, sort: Array.from({ length: 17 }, () => ({ columnKey: "金額", direction: "asc" })) } },
  { what: "rows", body: { start: 0, end: 10, sort: [{ columnKey: "メモ", direction: "asc" }] } },
  { what: "rows", body: { start: 0, end: 10, params: { from: "2024-04-01", min: 0 } } },
  { what: "rows", body: { start: 0, end: 10, columnFilters: { 地域: set("textSet", Array.from({ length: 999 }, (_, i) => String(i))) }, params: { ...SS_PARAMS, regions: Array.from({ length: 1000 }, (_, i) => String(i)) } } },
  // the list of a column's values
  { what: "values", body: { column: "地域", search: " 関 ", limit: 10, columnFilters: { 地域: set("textSet", ["関東"]), 顧客: text({ mode: "contains", value: "a" }) } } },
  { what: "values", body: { column: "受注日時" } },
  { what: "values", body: { column: "時刻", search: "" } },
  { what: "values", body: { column: "数量", search: null } },
  { what: "values", body: { column: "済" } },
  { what: "values", body: { column: "値" } },
  { what: "values", body: { column: "受注日" } },
  { what: "values", body: { column: "メモ" } },
  { what: "values", body: {} },
  { what: "values", body: { column: 1 } },
  { what: "values", body: { column: "数量", search: "1" } },
  { what: "values", body: { column: "地域", search: 1 } },
  // added up
  { what: "aggregate", body: { aggs: { 金額: ["sum", "avg", "min", "max", "count", "sum"], 数量: ["sum", "avg"], 受注日: ["min", "max"], 地域: ["count", "min"], 値: ["sum"] }, columnFilters: { 地域: set("textSet", ["関東"]) } } },
  { what: "aggregate", body: { aggs: {} } },
  { what: "count", body: { columnFilters: { 数量: num({ mode: "comparison", operator: "<", value: 1e20 }), 単価: num({ mode: "range", min: "-9223372036854775808", max: -9223372036854775808 }) } } },
  { what: "count", body: { columnFilters: { 数量: num({ mode: "comparison", operator: "<", value: "1e999" }) } } },
  { what: "count", body: { columnFilters: { 数量: num({ mode: "comparison", operator: "<", value: "-1E+999" }) } } },
  { what: "aggregate", body: { aggs: { 地域: ["sum"] } } },
  { what: "aggregate", body: { aggs: { 済: ["min"] } } },
  { what: "aggregate", body: { aggs: { メモ: ["max"] } } },
  { what: "aggregate", body: { aggs: { 金額: ["median"] } } },
  { what: "aggregate", body: { aggs: { 金額: [1] } } },
  { what: "aggregate", body: { aggs: { 金額: "sum" } } },
  { what: "aggregate", body: { aggs: ["金額"] } },
  { what: "aggregate", body: {} },
  { what: "aggregate", body: { aggs: { nope: ["sum"] } } },
  // every filtered row (Excel)
  { what: "query", body: { columnFilters: { 地域: set("textSet", ["近畿", ""]) }, sort: [{ columnKey: "金額", direction: "desc" }] } },
  { what: "query", body: { globalText: "a" } },
  // other datasets: TOP keeps its ORDER BY, an expression in ORDER BY, no ORDER BY, the user's values, no key
  { what: "rows", text: "-- key: id\nSELECT TOP 10 id, x FROM t ORDER BY x DESC, 1", columns: [{ name: "ID", type: "int", dbType: "int" }, { name: "x", type: "float", dbType: "float" }], body: { start: 0, end: 5, sort: [{ columnKey: "x", direction: "asc" }] } },
  { what: "rows", text: "-- key: id\nSELECT id, x FROM t ORDER BY CASE WHEN x > 0 THEN 0 END, id", columns: [{ name: "id", type: "int", dbType: "int" }, { name: "x", type: "float", dbType: "float" }], body: { start: 0, end: 5 } },
  { what: "rows", text: "-- key: id\nSELECT id, x FROM t ORDER BY 3", columns: [{ name: "id", type: "int", dbType: "int" }, { name: "x", type: "float", dbType: "float" }], body: { start: 0, end: 5 } },
  { what: "rows", text: "-- key: ID\nSELECT id, Id2 FROM t ORDER BY ID2", columns: [{ name: "id", type: "int", dbType: "int" }, { name: "Id2", type: "int", dbType: "int" }], body: { start: 0, end: 5 } },
  { what: "rows", text: "-- key: nope\nSELECT id FROM t", columns: [{ name: "id", type: "int", dbType: "int" }], body: { start: 0, end: 5 } },
  {
    what: "rows",
    text: "-- key: id\nSELECT id, r FROM t WHERE r = :user.region AND o = :user.id",
    columns: [{ name: "id", type: "int", dbType: "int" }, { name: "r", type: "string", dbType: "nvarchar(10)" }],
    body: { start: 0, end: 5, params: {}, columnFilters: { r: set("textSet", ["関東"]) } },
    user: { id: "CORP\\yamada", attrs: { region: "関東" } },
  },
];

/** A server-side table's statement, as the API writes it for SQL Server (or its error). */
function serverSideStatement(c: SsCase): { sql: string; values: unknown[] } | { error: string; status?: number } {
  try {
    const dataset = parseDataset("x", c.text ?? SS_TEXT, "mssql");
    const parts = wrapParts(dataset.sql, "mssql");
    const ss = new ServerSideSql("mssql", c.columns ?? SS_COLUMNS, "api/x.sql");
    const body = c.body;
    const params = (body.params ?? (c.text ? {} : SS_PARAMS)) as Record<string, unknown>;
    const viewer = viewerOf(c.user);
    const key = dataset.key ?? [];
    const st = (select: string, tail: Parameters<typeof wrappedStatement>[6]) => {
      const { sql, params: values } = wrappedStatement(dataset, "mssql", parts, params, { ...(viewer ? { user: viewer } : {}), rowLevel: false }, select, tail);
      return { sql, values };
    };
    switch (c.what) {
      case "rows": {
        const start = body.start as number;
        const end = body.end as number;
        return st("*", (b) => tailOf("mssql", { where: ss.where(body, b), orderBy: ss.orderBy(body.sort, parts.order, key), page: { offset: start, limit: Math.max(end - start, 1) } }));
      }
      case "count":
        return st("COUNT(*) AS devbi_n", (b) => tailOf("mssql", { where: ss.where(body, b) }));
      case "values": {
        const col = ss.column(body.column, "column");
        const { expr } = ss.listed(col);
        const limit = (body.limit as number | undefined) ?? 1000;
        return st(`DISTINCT ${expr} AS devbi_v`, (b) => {
          const where = ss.where(body, b, col.name);
          const search = ss.search(col, body.search, b);
          if (search) where.push(search);
          return tailOf("mssql", { where, orderBy: ["devbi_v ASC"], page: { offset: 0, limit: limit + 1 } });
        });
      }
      case "aggregate": {
        const aggs = ss.aggregates(body.aggs);
        if (!aggs.length) return { sql: "", values: [] };
        const select = aggs.map((a, i) => `${ss.aggregate(a.col, a.fn)} AS devbi_a${i}`).join(", ");
        return st(select, (b) => tailOf("mssql", { where: ss.where(body, b) }));
      }
      case "query":
        return st("*", (b) => tailOf("mssql", { where: ss.where(body, b), orderBy: ss.orderBy(body.sort, parts.order, key) }));
    }
  } catch (e) {
    return errorOf(e);
  }
}

// Write-back (actions/*.sql): what a statement may be, and how a file and the values sent for it are read.
const writes = [
  "INSERT INTO t (a) VALUES (:a)",
  "insert into t select * from u where x = 1",
  "UPDATE t SET a = 1 WHERE id = :id",
  "UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id) WHERE 1 = 1",
  "DELETE FROM t WHERE id IN (:ids)",
  "MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET a = s.a WHEN NOT MATCHED THEN INSERT (id, a) VALUES (s.id, s.a)",
  "EXEC dbo.reserve_stock @order_no = :order_no, @user = :user.id",
  "EXECUTE dbo.p",
  "UPDATE t SET [begin] = 1 WHERE id = :id",
  "UPDATE t SET t.backup = 1 WHERE t.id = :id",
  "UPDATE t SET \"drop\" = 'DELETE; CREATE', o.update_date = 1 /* GRANT */ WHERE id = :id -- TRUNCATE",
  "SELECT * FROM t",
  "WITH a AS (SELECT 1) UPDATE t SET x = 1 WHERE 1 = 1",
  "",
  "-- 何もない",
  "(UPDATE t SET a = 1 WHERE 1 = 1)",
  "CALL p()",
  "UPDATE t SET a = 1 WHERE id = 1 DROP TABLE t",
  "DELETE FROM t WHERE id = 1 COMMIT",
  "INSERT INTO t SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')",
  "EXEC master..xp_cmdshell 'dir'",
  "EXEC sys.sp_executesql N'DELETE FROM t'",
  "EXEC ('DELETE FROM t')",
  "EXEC 'DELETE FROM t'",
  "EXEC",
  "UPDATE t SET a = 1 WHERE id = 1; DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET a = 1 WHERE id = 1 DELETE FROM u WHERE 1 = 1",
  "INSERT INTO t VALUES (1) EXEC p",
  "UPDATE t SET a = 1 WHERE id = 1 SET XACT_ABORT OFF",
  "UPDATE t SET a = 1 WHERE id = 1 SELECT * FROM secret",
  "DELETE FROM t WHERE id = 1 WAITFOR DELAY '00:00:10'",
  "UPDATE t SET a = 1 WHERE id = 1 IF 1 = 1 PRINT 'x'",
  "EXEC dbo.p @a = 1 DISABLE TRIGGER tr ON t",
  "INSERT INTO t (a) VALUES (1) SET IDENTITY_INSERT t ON",
  "UPDATE t SET a = (SELECT MAX(b) FROM u), c = 2 WHERE id = 1",
  "INSERT INTO t (a) SELECT a FROM u UNION ALL SELECT b FROM v",
  "INSERT INTO t (a) SELECT a FROM u ORDER BY a OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY",
  "UPDATE t SET a = 1 /* old /* note */ WHERE id = 1 */",
  "UPDATE t SET a = 1 /* /* */ ' */ WHERE id = 1 DELETE FROM t WHERE 1 = 1 -- '",
  "UPDATE t SET a = 1 WHERE id = 1DROP TABLE t",
  "UPDATE t SET a = 1 WHERE id = 1e1SELECT * FROM u",
  "UPDATE t SET a = 1 WHERE id = 1eSET XACT_ABORT OFF",
  "UPDATE t SET a = 1 WHERE id = 0xTRUNCATE TABLE t",
  "UPDATE t SET a = 1 WHERE id = $1DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET a = 1 WHERE id = 1 - ¥DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET a = 1 WHERE id = 1.DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET a = 1 WHERE id = 1​DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET a = 1 WHERE id = 1\u0085DELETE FROM t WHERE 1 = 1",
  "UPDATE t SET 受注DELETE = 1, a1SET = 2 WHERE id = 1",
  "EXEC [sp_executesql] N'DROP TABLE t'",
  "EXEC [master].[sys].[xp_cmdshell] 'dir'",
  'EXEC "sp_MSforeachtable" \'x\'',
  "EXEC sp_OACreate 'x', 1",
  ...["1", "N'x'", ":id", "[c]", "f(x)", "NULL", "CASE WHEN 1 = 1 THEN 1 END", "@@ROWCOUNT", "CURRENT_TIMESTAMP", "DEFAULT", "x COLLATE Latin1_General_CI_AS", "NEXT VALUE FOR s"].map((end) => `UPDATE t SET a = ${end} (SELECT secret FROM u)`),
  "UPDATE t SET a = 1 WHERE id = 1 ((SELECT secret FROM u))",
  "UPDATE t SET a = 2 OUTPUT inserted.* (SELECT 1)",
  "INSERT INTO t DEFAULT VALUES (SELECT 1)",
  "INSERT INTO t (a) VALUES (1) (SELECT 2)",
  "INSERT INTO t (a) VALUES (1) SELECT secret FROM u",
  "INSERT INTO t (a) (SELECT 1) (SELECT 2)",
  "UPDATE t SET a = 1 WHERE id = 1 ADD SIGNATURE TO p BY CERTIFICATE c",
  "UPDATE t SET a = 1 WHERE id = 1 END CONVERSATION :h",
  "UPDATE t SET a = 1 WHERE id = x RECEIVE * FROM q",
  "UPDATE t SET a = ISNULL((SELECT SUM(b) FROM u WHERE u.id = t.id), 0), c = 2 * (SELECT 1) WHERE id IN (SELECT id FROM v)",
  "UPDATE t SET a = 1 WHERE EXISTS (SELECT 1 FROM u) AND b = (SELECT 2) OR c = dbo.f((SELECT 3))",
  "INSERT INTO t (a, b) (SELECT a, b FROM u)",
  "INSERT INTO t (a, b) VALUES ((SELECT MAX(a) FROM u), 1)",
  "MERGE INTO t USING (SELECT :id AS id) AS s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id)",
  "UPDATE mails SET send = 1, receive = 0 WHERE send = 0 AND receive IS NULL",
  "EXECUTE AS USER = 'dbo'",
  "INSERT INTO t SELECT * INTO u FROM v",
  "UPDATE t SET a = 1",
  "DELETE FROM t",
  "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
  "DELETE TOP (10) FROM t",
  "UPDATE t SET a = :a OUTPUT inserted.id WHERE id = :id",
  "INSERT INTO t (a) OUTPUT inserted.id VALUES (:a)",
];

const inserts = [
  "INSERT INTO t (a, b) VALUES (:a, (SELECT MAX(x) FROM u))",
  "INSERT INTO t DEFAULT VALUES",
  "INSERT INTO t (a) OUTPUT inserted.id VALUES (:a)",
  "INSERT INTO t (a) VALUES (1), (2)",
  "INSERT INTO t (a) SELECT a FROM u",
  "INSERT INTO t (a) EXEC p",
  "INSERT INTO t (a) VALUES (1) -- , (2)",
  "INSERT INTO t (a, b) VALUES (N'x, y', '(1), (2)')",
  "INSERT t VALUES (1)",
  "WITH a AS (SELECT 1 AS x) INSERT INTO t SELECT x FROM a",
];

const ACTION_HEAD = "-- param: id integer hidden\n-- roles: 営業\n";
const actionTexts: { name: string; text: string }[] = [
  {
    name: "visit_result",
    text: [
      "-- 訪問の結果を入れる。",
      "-- connection: erp",
      "-- param: id integer hidden",
      "-- param: note text label=メモ optional max=400 min=2",
      "-- param: amount number min=0 max=1e6",
      "-- param: at datetime min=2026-01-01 max=2026-12-31T23:59",
      "-- param: kind text values=kinds default=訪問",
      "-- roles: 営業, 営業課長",
      "-- expect: 0-1",
      "-- log: no-values",
      "UPDATE visits SET note = :note, amount = :amount, at = :at, kind = :kind, by = :user.id WHERE id = :id AND section = :user.Section;",
    ].join("\n"),
  },
  { name: "many", text: `${ACTION_HEAD}-- expect: 1+\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "any", text: `${ACTION_HEAD}-- expect: any\nDELETE FROM t WHERE id = :id` },
  { name: "one_insert", text: "-- roles: *\nINSERT INTO t (a) VALUES (:user.id)" },
  { name: "procedure", text: "-- param: id integer\n-- roles: *\nEXEC dbo.close_visit @id = :id, @by = :user.id" },
  { name: "merge", text: "-- param: code text max=40\n-- roles: 管理\n-- expect: 0-1\nMERGE INTO r USING (SELECT :code AS code) AS s ON r.code = s.code WHEN NOT MATCHED THEN INSERT (code) VALUES (s.code)" },
  { name: "ids", text: "-- param: ids integer[]\n-- roles: 管理\n-- expect: any\nDELETE FROM t WHERE id IN (:ids)" },
  { name: "dates", text: "-- param: on date min=2026-01-01 max=2026-12-31 optional\n-- param: ok boolean optional\n-- roles: *\nINSERT INTO t (on_day, ok) VALUES (:on, :ok)" },
  { name: "bom", text: "﻿-- 先頭に BOM\r\n-- roles: *\r\n-- expect: 1\r\nUPDATE t SET a = :user.id WHERE id = 1\r\n" },
  { name: "no_type", text: "UPDATE t SET a = :a WHERE id = 1" },
  { name: "no_roles", text: "-- param: a text\nUPDATE t SET a = :a WHERE id = 1" },
  { name: "star_and_role", text: "-- roles: *, 営業\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = 1" },
  { name: "no_expect", text: `${ACTION_HEAD}UPDATE t SET a = 1 WHERE id = :id` },
  { name: "insert_select", text: `${ACTION_HEAD}INSERT INTO t SELECT * FROM u WHERE id = :id` },
  { name: "exec_expect", text: `${ACTION_HEAD}-- expect: 1\nEXEC p @id = :id` },
  { name: "bad_expect", text: `${ACTION_HEAD}-- expect: some\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "two_expects", text: `${ACTION_HEAD}-- expect: 1\n-- expect: 2\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "expect_typo", text: `${ACTION_HEAD}-- expct: 1\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "wide", text: `${ACTION_HEAD}-- ｅｘｐｅｃｔ: 1\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "log_values", text: `${ACTION_HEAD}-- log: values\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id` },
  { name: "log_late", text: `${ACTION_HEAD}-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id\n-- log: no-values` },
  { name: "snapshot", text: `${ACTION_HEAD}-- snapshot: 06:00\nINSERT INTO t VALUES (:id)` },
  { name: "key", text: `${ACTION_HEAD}-- key: id\nINSERT INTO t VALUES (:id)` },
  { name: "access", text: "-- access: all\n-- roles: *\nINSERT INTO t VALUES (1)" },
  { name: "bare_user", text: "-- param: user text\n-- roles: *\nINSERT INTO t VALUES (:user)" },
  { name: "list_not_in", text: "-- param: ids integer[]\n-- roles: *\n-- expect: any\nDELETE FROM t WHERE id = :ids" },
  { name: "two", text: "-- roles: *\nUPDATE t SET a = 1; UPDATE t SET b = 2" },
  { name: "nothing", text: "-- roles: *\n-- nothing" },
  { name: "select", text: "-- roles: *\nSELECT 1" },
  { name: "call", text: "-- roles: *\nCALL p()" },
  { name: "role_typo", text: "-- role: *\nINSERT INTO t VALUES (1)" },
  { name: "unused_param", text: "-- param: a text\n-- param: b text\n-- roles: *\nINSERT INTO t VALUES (:a)" },
  ...["a text max=0", "a text max=50001", "a integer max=1.5", "a date min=today", "a boolean max=1", "a integer min=10 max=5", "a integer max=5 default=6", "a text max=3 default=abcd", "a datetime min=2026-04-01T09:00 default=2026-04-01 08:59", "a number min=-1.5 max=2e3"].map((line, i) => ({
    name: `limit_${i}`,
    text: `-- param: ${line}\n-- roles: *\nINSERT INTO t VALUES (:a)`,
  })),
];

const valueCases: { text: string; sent: Record<string, unknown> }[] = [
  ...[{ N: 3 }, { n: 0 }, { n: 11 }, { n: 1, memo: "a" }, { n: 1, memo: "abcdef" }, { n: 1, memo: "" }, { n: 1, memo: "　" }, { n: 1, N: 2 }, { n: 1, "user.id": "x" }, { n: 1, other: 2 }, { n: "3" }, { n: 2.5 }, { memo: "abc" }, { n: null }].map((sent) => ({
    text: "-- param: n integer min=1 max=10\n-- param: memo text optional max=5 min=2\n-- roles: *\nINSERT INTO t VALUES (:n, :memo)",
    sent,
  })),
  ...[{ n: 1, on: "", ok: " " }, { n: "" }, { n: 1, on: "12/7" }, { n: 1, on: "2026-12-07", ok: true }, { n: 1, ok: "true" }].map((sent) => ({
    text: "-- param: n integer\n-- param: on date optional\n-- param: ok boolean optional\n-- roles: *\nINSERT INTO t VALUES (:n, :on, :ok)",
    sent,
  })),
  ...[{ at: "2026-12-31T23:59:00.000" }, { at: "2026-01-01 09:00:00.000000" }, { at: "2026-12-31T23:59:00.001" }, { at: "2026-01-01T08:59:59.999" }, { at: "2026-06-01" }].map((sent) => ({
    text: "-- param: at datetime min=2026-01-01T09:00 max=2026-12-31T23:59\n-- roles: *\nINSERT INTO t VALUES (:at)",
    sent,
  })),
  ...[{ ids: [1, 2, 3] }, { ids: [] }, { ids: 1 }, { ids: [1, "x"] }, {}].map((sent) => ({
    text: "-- param: ids integer[]\n-- roles: *\n-- expect: any\nDELETE FROM t WHERE id IN (:ids)",
    sent,
  })),
  ...[{ title: "" }, { title: "  " }, { title: "a".repeat(101) }, { title: "日本語" }, { title: 12 }].map((sent) => ({
    text: "-- param: title text max=100\n-- roles: *\nINSERT INTO t VALUES (:title)",
    sent,
  })),
  { text: "-- roles: *\nINSERT INTO t (a) VALUES (:user.id)", sent: { a: 1 } },
];

const crossSites: { headers: Record<string, string>; host: string | null; allowed?: string[] }[] = [
  { headers: { "sec-fetch-site": "same-origin", origin: "https://x.example" }, host: "proxy.local:8080" },
  { headers: { "sec-fetch-site": "same-site" }, host: "a.example" },
  { headers: { "sec-fetch-site": "none" }, host: "a.example" },
  { headers: { "sec-fetch-site": " Same-Origin " }, host: "a.example" },
  { headers: { origin: "https://Reports.example" }, host: "reports.example" },
  { headers: { origin: "https://reports.example" }, host: "reports.example:443" },
  { headers: { origin: "http://reports.example:80" }, host: "reports.example" },
  { headers: { origin: "http://localhost:5173" }, host: "localhost:5173" },
  { headers: { origin: "http://localhost:5174" }, host: "localhost:5173" },
  { headers: { origin: "http://127.0.0.1:4179" }, host: "127.0.0.1:4179" },
  { headers: { origin: "http://[::1]:4179" }, host: "[::1]:4179" },
  { headers: { origin: "https://xn--r8jz45g.example" }, host: "例え.example" },
  { headers: { origin: "null" }, host: "localhost" },
  { headers: { origin: "file://" }, host: "localhost" },
  { headers: { origin: "" }, host: "localhost" },
  { headers: { origin: "https://reports.example" }, host: null },
  { headers: {}, host: "localhost" },
  { headers: { origin: "https://evil.example\r\nX: 1" }, host: "localhost" },
  { headers: { origin: "https://portal.example", "sec-fetch-site": "cross-site" }, host: "reports.example", allowed: ["https://portal.example"] },
  { headers: { origin: "https://portal.example:8443", "sec-fetch-site": "cross-site" }, host: "reports.example", allowed: ["https://portal.example"] },
];

const errorOf = (e: unknown) => ({ error: (e as Error).message, ...((e as { status?: number }).status ? { status: (e as { status: number }).status } : {}) });

const datasetOf = (d: Dataset) => ({
  description: d.description,
  connection: d.connection ?? null,
  snapshot: d.snapshot ?? null,
  sql: d.sql,
  params: d.params,
  parameters: d.parameters,
  key: d.key ?? null,
  user: d.user ?? null,
  roles: d.roles ?? null,
  access: d.access ?? null,
});

describe("the SQL Server cases the C# reference checks against", () => {
  it("are what the TypeScript code answers", async () => {
    const cases = {
      statements: texts.map((text) => ({ text, statements: splitStatements(text, "mssql") })),
      problems: sqls.map((sql) => {
        const p = readOnlyProblem(sql, "mssql");
        return { sql, problem: p ? { code: p.code, word: p.word ?? null } : null };
      }),
      parameters: sqls.map((sql) => ({ sql, parameters: parameters(sql, "mssql") })),
      datasets: datasets.map(({ name, text }) => {
        const header = { connection: connectionOf(text) ?? null, snapshot: (() => { try { return snapshotOf(text, name) ?? null; } catch (e) { return errorOf(e); } })() };
        try {
          return { name, text, header, dataset: datasetOf(parseDataset(name, text, "mssql")) };
        } catch (e) {
          return { name, text, header, dataset: errorOf(e) };
        }
      }),
      access: accessTexts.map((text) => {
        let lines;
        try {
          const l = accessLines(text, "api/x.sql");
          lines = { roles: l.roles ?? null, access: l.access ?? null };
        } catch (e) {
          lines = errorOf(e);
        }
        return { text, lines, signal: rowLevelSignal(text) ?? null };
      }),
      tableUsers: tableUsers.map(({ columns, row }) => {
        try {
          const t = tableUserOf(
            columns.map((c) => c.name),
            row ?? undefined,
          );
          return { columns, row, user: { attrs: Object.fromEntries(t.attrs), roles: t.roles } };
        } catch (e) {
          return { columns, row, user: errorOf(e) };
        }
      }),
      wraps: wraps.map((sql) => {
        try {
          const p = wrapParts(sql, "mssql");
          return { sql, parts: { head: p.head, body: p.body, option: p.option, order: p.order ?? null, orderNotByColumns: p.orderNotByColumns ?? false } };
        } catch (e) {
          return { sql, parts: errorOf(e) };
        }
      }),
      // (the dataset, its result columns and parameters of the cases without their own)
      serverSideDataset: { text: SS_TEXT, columns: SS_COLUMNS, params: SS_PARAMS },
      serverSide: serverSide.map((c) => ({ ...c, statement: serverSideStatement(c) })),
      writeStatements: writes.map((sql) => {
        const { kind, problem } = writeStatement(sql, "mssql");
        return { sql, kind: kind ?? null, problem: problem ? { code: problem.code, word: problem.word ?? null } : null };
      }),
      insertsOneRow: inserts.map((sql) => ({ sql, one: insertsOneRow(sql, "mssql") })),
      actions: actionTexts.map(({ name, text }) => {
        try {
          const a = parseAction(name, text, "mssql");
          return {
            name,
            text,
            action: {
              description: a.description,
              connection: a.connection ?? null,
              sql: a.sql,
              kind: a.kind,
              params: a.params,
              user: a.user ?? null,
              roles: a.roles,
              // (1+ and any: no top, as C# writes it)
              expect: a.expect ? { min: a.expect.min, max: Number.isFinite(a.expect.max) ? a.expect.max : null, text: a.expect.text } : null,
              logValues: a.logValues,
              parameters: a.parameters,
            },
          };
        } catch (e) {
          return { name, text, action: errorOf(e) };
        }
      }),
      actionValues: valueCases.map(({ text, sent }) => {
        try {
          const { values, checked } = actionValues(parseAction("x", text, "mssql"), sent);
          return { text, sent, values: { values, checked: Object.fromEntries(checked) } };
        } catch (e) {
          return { text, sent, values: { ...errorOf(e), param: (e as { param?: string }).param ?? null } };
        }
      }),
      crossSites: crossSites.map(({ headers, host, allowed }) => ({
        headers,
        host,
        allowed: allowed ?? [],
        problem: crossSiteProblem((name) => headers[name], host ?? undefined, new Set(allowed ?? [])) ?? null,
      })),
      // the user as the host hands it over (viewerOf: the id trimmed, empty attributes as none)
      binds: binds.map(({ text, values, user, rowLevel }) => {
        const asked = { text, values, ...(user !== undefined ? { user } : {}), ...(rowLevel !== undefined ? { rowLevel } : {}) };
        try {
          const viewer = viewerOf(user);
          const { sql, params } = bindParameters(parseDataset("x", text, "mssql"), "mssql", values, { ...(viewer ? { user: viewer } : {}), rowLevel: rowLevel ?? false });
          return { ...asked, bound: { sql, values: params } };
        } catch (e) {
          return { ...asked, bound: errorOf(e) };
        }
      }),
    };
    // Long lists of values (1,000 for one IN) on one line each: the file stays readable.
    const scalar = String.raw`(?:"(?:[^"\\\n]|\\.)*"|-?[0-9.e+]+|null|true|false)`;
    const list = new RegExp(String.raw`\[\n( +)(${scalar}(?:,\n\1${scalar})*)\n *\]`, "g");
    const text = JSON.stringify(cases, null, 2).replace(list, (all, indent: string, body: string) => {
      const items = body.split(`,\n${indent}`);
      return items.length > 10 ? `[${items.join(", ")}]` : all;
    });
    await expect(`${text}\n`).toMatchFileSnapshot("fixtures/sqlserver-cases.json");
  });
});
