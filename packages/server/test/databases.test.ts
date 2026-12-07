// SQL Server, MySQL and Oracle, each against a real database when its URL is set (CI's service containers):
//   DEVBI_TEST_MSSQL=mssql://sa:<password>@127.0.0.1:1433/master
//   DEVBI_TEST_MYSQL=mysql://root:<password>@127.0.0.1:3306/devbi
//   DEVBI_TEST_MARIADB=mariadb://root:<password>@127.0.0.1:3307/devbi
//   DEVBI_TEST_ORACLE=oracle://<user>:<password>@127.0.0.1:1521/FREEPDB1
// The tests create and drop tables there (orders, order_lines, customers, products, devbi_types, …): use a database
// kept for tests.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tableFromIPC, type Table } from "apache-arrow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, createApiHandler, toArrowTable, type ApiHandler, type Connection, type Dialect } from "../src/index.js";
import { serverSideTests } from "./server-side-cases.js";
import { typedParameterTests, userFilterTests, writeTypedDatasets } from "./typed-cases.js";

const SAMPLE = path.resolve(import.meta.dirname, "../../../examples/sales");

/** Runs one statement as the test's administrator (not through DevBI's read-only connection). */
type Admin = { exec(sql: string): Promise<void>; insert(table: string, columns: string[], rows: unknown[][]): Promise<void>; close(): Promise<void> };

const literal = (v: unknown) => (v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? String(v) : `N'${String(v).replace(/'/g, "''")}'`);

interface Case {
  name: string;
  url: string | undefined;
  admin(url: string): Promise<Admin>;
  /** Table devbi_types: id, d (a date), ts (a date and time), amount (a decimal), rate (a double), region (text), big (a bigint). */
  types: string[];
  /** Arrow types of devbi_types' columns, as DevBI sends them. */
  arrow: string[];
  dialect: Dialect;
  /** Something that takes a few seconds. */
  slow: string;
  /** One statement that takes tens of seconds, its column named n (the server-side table's request to stop). */
  slowRows: string;
  /** devbi_types' ids, with a row limit of its own above DevBI's. */
  limit1000: string;
  /** A whole number past BIGINT, as the database gives it (none: it gives decimals as decimals). */
  huge?: string;
  /** Column names as the database gives them for unquoted names. */
  upper?: boolean;
}

const drop = (exists: string) => [`DROP TABLE IF EXISTS schedules`, `DROP TABLE IF EXISTS staff`, `DROP TABLE IF EXISTS order_lines`, `DROP TABLE IF EXISTS orders`, `DROP TABLE IF EXISTS customers`, `DROP TABLE IF EXISTS products`, `DROP TABLE IF EXISTS devbi_types`, `DROP TABLE IF EXISTS devbi_ddl_probe`].map((s) => s.replace("IF EXISTS", exists));

const MYSQL: Case = {
  name: "MySQL",
  url: process.env.DEVBI_TEST_MYSQL,
  async admin(url) {
    const mysql = (await import("mysql2/promise")).default;
    const u = new URL(url);
    u.protocol = "mysql:";
    const conn = await mysql.createConnection({ uri: u.href, multipleStatements: true, charset: "utf8mb4" });
    return {
      exec: async (sql) => void (await conn.query(sql)),
      async insert(table, columns, rows) {
        for (let i = 0; i < rows.length; i += 500) {
          await conn.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ?`, [rows.slice(i, i + 500)]);
        }
      },
      close: () => conn.end(),
    };
  },
  types: [
    ...drop("IF EXISTS"),
    `CREATE TABLE devbi_types (id BIGINT, d DATE, ts DATETIME(3), amount DECIMAL(12,2), rate DOUBLE, region VARCHAR(20), big BIGINT,
       ok BIT(1), flag BOOLEAN, j JSON, bin VARBINARY(4)) DEFAULT CHARSET = utf8mb4`,
    `INSERT INTO devbi_types VALUES
       (1, '2026-04-01', '2026-04-01 09:30:00.250', 1200.50, 0.5, '関東', 9007199254740993, b'1', TRUE, '{"a": 1}', 0x01020304),
       (2, '2026-04-02', NULL, 800, NULL, '近畿', NULL, b'0', FALSE, NULL, NULL),
       (3, '2026-03-31', NULL, 1, NULL, '九州', NULL, NULL, NULL, NULL, NULL)`,
  ],
  arrow: ["id:Int64", "d:Date32<DAY>", "ts:Timestamp<MICROSECOND>", "amount:Float64", "rate:Float64", "region:Utf8", "big:Int64", "ok:Bool", "flag:Int64", "j:Utf8", "bin:Utf8"],
  dialect: "mysql",
  slow: "SELECT COUNT(*) AS n FROM information_schema.columns a, information_schema.columns b, information_schema.columns c",
  slowRows: "SELECT COUNT(*) AS n FROM information_schema.columns a, information_schema.columns b, information_schema.columns c",
  limit1000: "SELECT id FROM devbi_types ORDER BY id LIMIT 1000",
  huge: "SELECT CAST(18446744073709551615 AS UNSIGNED) AS huge",
};
const mysqlLike = (c: Case) => c.name === "MySQL" || c.name === "MariaDB";

const CASES: Case[] = [
  {
    name: "SQL Server",
    url: process.env.DEVBI_TEST_MSSQL,
    async admin(url) {
      const mssql = (await import("mssql")).default;
      const u = new URL(url);
      const pool = await new mssql.ConnectionPool({
        server: u.hostname,
        port: Number(u.port || 1433),
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: u.pathname.slice(1) || undefined,
        options: { encrypt: false, trustServerCertificate: true },
      }).connect();
      return {
        exec: async (sql) => void (await pool.request().batch(sql)),
        async insert(table, columns, rows) {
          for (let i = 0; i < rows.length; i += 500) {
            const values = rows.slice(i, i + 500).map((r) => `(${r.map(literal).join(", ")})`);
            await pool.request().batch(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${values.join(", ")}`);
          }
        },
        close: () => pool.close(),
      };
    },
    types: [
      ...drop("IF EXISTS"),
      `CREATE TABLE devbi_types (id BIGINT, d DATE, ts DATETIME2(3), amount DECIMAL(12,2), rate FLOAT, region NVARCHAR(20), big BIGINT,
         ok BIT, dto DATETIMEOFFSET, t TIME(0), g UNIQUEIDENTIFIER, bin VARBINARY(4))`,
      `INSERT INTO devbi_types VALUES
         (1, '2026-04-01', '2026-04-01 09:30:00.250', 1200.50, 0.5, N'関東', 9007199254740993, 1, '2026-04-01 09:30:00 +09:00', '09:30:00', 'C5B1AB40-2D3E-4F4E-9C5B-1B2B3C4D5E6F', 0x01020304),
         (2, '2026-04-02', NULL, 800, NULL, N'近畿', NULL, 0, NULL, NULL, NULL, NULL),
         (3, '2026-03-31', NULL, 1, NULL, N'九州', NULL, NULL, NULL, NULL, NULL, NULL)`,
    ],
    arrow: ["id:Int64", "d:Date32<DAY>", "ts:Timestamp<MICROSECOND>", "amount:Float64", "rate:Float64", "region:Utf8", "big:Int64", "ok:Bool", "dto:Timestamp<MICROSECOND>", "t:Utf8", "g:Utf8", "bin:Utf8"],
    dialect: "mssql",
    slow: "WAITFOR DELAY '00:00:05'; SELECT 1 AS one",
    // (the optimizer counts a plain cross join from each side's count)
    slowRows: "SELECT COUNT_BIG(*) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c WHERE CHECKSUM(a.name, b.name, c.name) = 7",
    limit1000: "SELECT TOP 1000 id FROM devbi_types ORDER BY id",
  },
  MYSQL,
  { ...MYSQL, name: "MariaDB", url: process.env.DEVBI_TEST_MARIADB },
  {
    name: "Oracle",
    url: process.env.DEVBI_TEST_ORACLE,
    upper: true,
    async admin(url) {
      const oracledb = (await import("oracledb")).default;
      const u = new URL(url);
      const conn = await oracledb.getConnection({
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        connectString: `${u.hostname}:${u.port || 1521}${u.pathname}`,
      });
      return {
        async exec(sql) {
          try {
            await conn.execute(sql);
          } catch (e) {
            // ORA-00942: no such table (DROP TABLE before the first run)
            if (!/^DROP /.test(sql) || !/ORA-00942/.test((e as Error).message)) throw e;
          }
        },
        async insert(table, columns, rows) {
          await conn.executeMany(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `:${i + 1}`).join(", ")})`, rows as never);
          await conn.commit();
        },
        close: () => conn.close(),
      };
    },
    types: [
      ...drop(""),
      `CREATE TABLE devbi_types (id NUMBER(19), d DATE, ts TIMESTAMP(3), amount NUMBER(12,2), rate BINARY_DOUBLE, region NVARCHAR2(20), big NUMBER(19),
         cl CLOB, rw RAW(4))`,
      `INSERT INTO devbi_types VALUES (1, DATE '2026-04-01', TIMESTAMP '2026-04-01 09:30:00.250', 1200.50, 0.5, N'関東', 9007199254740993, 'long text', HEXTORAW('01020304'))`,
      `INSERT INTO devbi_types VALUES (2, DATE '2026-04-02', NULL, 800, NULL, N'近畿', NULL, NULL, NULL)`,
      `INSERT INTO devbi_types VALUES (3, DATE '2026-03-31', NULL, 1, NULL, N'九州', NULL, NULL, NULL)`,
      `COMMIT`,
    ],
    arrow: ["ID:Int64", "D:Date32<DAY>", "TS:Timestamp<MICROSECOND>", "AMOUNT:Float64", "RATE:Float64", "REGION:Utf8", "BIG:Int64", "CL:Utf8", "RW:Utf8"],
    dialect: "oracle",
    slow: "SELECT COUNT(*) AS n FROM all_objects a, all_objects b, all_objects c",
    slowRows: "SELECT COUNT(*) AS n FROM all_objects a, all_objects b, all_objects c",
    limit1000: "SELECT id FROM devbi_types ORDER BY id FETCH FIRST 1000 ROWS ONLY",
    huge: "SELECT CAST(123456789012345678901234567890 AS NUMBER(30)) AS huge FROM dual",
  },
];

/** The sample's tables (db/sales.sqlite), the way examples/sales/api/*.sql read them. */
function sampleTables(): { table: string; ddl: string; columns: string[]; rows: unknown[][] }[] {
  const db = new DatabaseSync(path.join(SAMPLE, "db", "sales.sqlite"), { readOnly: true });
  try {
    const all = (sql: string) => (db.prepare(sql).all() as Record<string, unknown>[]).map((r) => Object.values(r));
    return [
      { table: "customers", ddl: "id INTEGER PRIMARY KEY, name NVARCHAR(100) NOT NULL, region NVARCHAR(20) NOT NULL", columns: ["id", "name", "region"], rows: all("SELECT id, name, region FROM customers") },
      { table: "products", ddl: "id INTEGER PRIMARY KEY, category NVARCHAR(50) NOT NULL, name NVARCHAR(100) NOT NULL", columns: ["id", "category", "name"], rows: all("SELECT id, category, name FROM products") },
      { table: "orders", ddl: "order_no VARCHAR(20) PRIMARY KEY, order_date DATE NOT NULL, customer_id INTEGER NOT NULL", columns: ["order_no", "order_date", "customer_id"], rows: all("SELECT order_no, order_date, customer_id FROM orders") },
      {
        table: "order_lines",
        ddl: "order_no VARCHAR(20) NOT NULL, line_no INTEGER NOT NULL, product_id INTEGER NOT NULL, qty INTEGER NOT NULL, unit_price INTEGER NOT NULL",
        columns: ["order_no", "line_no", "product_id", "qty", "unit_price"],
        rows: all("SELECT order_no, line_no, product_id, qty, unit_price FROM order_lines"),
      },
      // The people's schedule (api/schedules.sql): dates and times as text in SQLite, DATETIME_ elsewhere.
      { table: "staff", ddl: "id INTEGER PRIMARY KEY, name NVARCHAR(50) NOT NULL, section NVARCHAR(20) NOT NULL, sort_order INTEGER NOT NULL", columns: ["id", "name", "section", "sort_order"], rows: all("SELECT id, name, section, sort_order FROM staff") },
      {
        table: "schedules",
        ddl: "id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL, kind NVARCHAR(10) NOT NULL, title NVARCHAR(100) NOT NULL, starts_at DATETIME_ NOT NULL, ends_at DATETIME_ NOT NULL, customer_id INTEGER, note NVARCHAR(200), version INTEGER NOT NULL",
        columns: ["id", "staff_id", "kind", "title", "starts_at", "ends_at", "customer_id", "note", "version"],
        rows: all("SELECT id, staff_id, kind, title, starts_at, ends_at, customer_id, note, version FROM schedules"),
      },
    ];
  } finally {
    db.close();
  }
}

for (const c of CASES) {
  describe.skipIf(!c.url)(c.name, () => {
    let admin: Admin;
    let conn: Connection;
    let api: ApiHandler;
    const name = (n: string) => (c.upper ? n.toUpperCase() : n);

    beforeAll(async () => {
      admin = await c.admin(c.url!);
      for (const sql of c.types) await admin.exec(sql);
      for (const t of sampleTables()) {
        const datetime = c.name === "Oracle" ? "DATE" : c.name === "SQL Server" ? "DATETIME2(0)" : "DATETIME";
        const typed = t.ddl.replace(/DATETIME_/g, datetime);
        const ddl = c.name === "Oracle" ? typed.replace(/NVARCHAR\((\d+)\)/g, "NVARCHAR2($1)").replace(/VARCHAR\((\d+)\)/g, "VARCHAR2($1)") : typed;
        await admin.exec(`CREATE TABLE ${t.table} (${ddl})`);
        // Oracle's DATE from text needs its format: as a Date in local time, the way the driver binds dates
        const local = (v: unknown) => new Date(String(v).length === 10 ? `${String(v)}T00:00:00` : String(v).replace(" ", "T"));
        const times = t.table === "orders" ? [1] : t.table === "schedules" ? [4, 5] : [];
        const rows = c.name === "Oracle" ? t.rows.map((r) => r.map((v, i) => (times.includes(i) && v !== null ? local(v) : v))) : t.rows;
        await admin.insert(t.table, t.columns, rows);
      }
      conn = await connect(c.url!);
      const dir = mkdtempSync(path.join(tmpdir(), "devbi-db-"));
      mkdirSync(path.join(dir, "api"));
      for (const f of ["orders.sql", "sales_daily.sql"]) copyFileSync(path.join(SAMPLE, "api", f), path.join(dir, "api", f));
      writeFileSync(path.join(dir, "api", "types.sql"), "-- 型の確認\nSELECT * FROM devbi_types WHERE d >= :from AND region <> :skip AND (:from IS NOT NULL) ORDER BY id");
      writeFileSync(path.join(dir, "api", "text.sql"), "SELECT region, 'a:b ? @p1 ;' AS s FROM devbi_types WHERE id = :id");
      writeTypedDatasets(dir, c.dialect);
      api = createApiHandler({ dir, env: { DEVBI_DB: c.url }, exposeErrors: true, maxRows: 2 });
      // Oracle's SET TRANSACTION READ ONLY refuses a table made in the same second as the transaction starts
      // (ORA-01466: table definition has changed). Tables in use are never that new; the ones above are.
      if (c.name === "Oracle") await new Promise((r) => setTimeout(r, 1500));
    }, 120_000);
    afterAll(async () => {
      await api?.close();
      await conn?.close();
      await admin?.close();
    });

    it("reads each type as DevBI's: numbers, dates, wall-clock times, text", async () => {
      const { bytes } = await api.run("types", { from: "2026-04-01", skip: "九州" });
      const t = tableFromIPC(bytes);
      expect(t.schema.fields.map((f) => `${f.name}:${f.type}`)).toEqual(c.arrow);
      const row = t.get(0)!.toJSON();
      expect(row[name("d")]).toBe(Date.UTC(2026, 3, 1));
      expect(row[name("ts")]).toBe(Date.UTC(2026, 3, 1, 9, 30, 0, 250));
      expect(row[name("amount")]).toBe(1200.5);
      expect(row[name("region")]).toBe("関東");
      expect(row[name("big")]).toBe(9007199254740993n);
      expect(t.numRows).toBe(2);
      expect(t.get(1)!.toJSON()[name("amount")]).toBe(800);
    });

    typedParameterTests(() => api);
    userFilterTests((d) => createApiHandler({ dir: d, env: { DEVBI_DB: c.url }, exposeErrors: true }));
    serverSideTests((d) => createApiHandler({ dir: d, env: { DEVBI_DB: c.url }, exposeErrors: true }), c.dialect, { slow: c.slowRows });

    it("sends parameters as values, and leaves quoted text alone", async () => {
      const t = tableFromIPC((await api.run("text", { id: 2 })).bytes);
      expect(t.get(0)!.toJSON()).toEqual({ [name("region")]: "近畿", [name("s")]: "a:b ? @p1 ;" });
    });

    it("reads the sample's orders: the same total as the Excel", async () => {
      const big = createApiHandler({ dir: path.join(SAMPLE), env: { DEVBI_DB: c.url } });
      try {
        const lines = tableFromIPC((await big.run("orders", { from: "2024-04-01" })).bytes);
        expect(lines.numRows).toBe(6044);
        const amounts = lines.getChild("金額")!.toArray() as ArrayLike<number | bigint>;
        expect(Array.from(amounts, Number).reduce((a, b) => a + b, 0)).toBe(193161410);
        const daily = tableFromIPC((await big.run("sales_daily", { from: "2024-04-01" })).bytes);
        expect(daily.numRows).toBe(4014);
        expect(Array.from(daily.getChild("金額")!.toArray() as ArrayLike<number | bigint>, Number).reduce((a, b) => a + b, 0)).toBe(193161410);
        expect(String(lines.schema.fields.find((f) => f.name === "受注日")!.type)).toBe("Date32<DAY>");
        // the SSRS-like dataset: typed parameters, all regions in IN (…), an optional end date
        const regions = tableFromIPC((await big.run("regions")).bytes);
        expect(regions.numRows).toBe(6);
        const all = Array.from({ length: regions.numRows }, (_, i) => String(regions.get(i)!.toArray()[0]));
        const sum = (t: Table, column: string) =>
          Array.from(t.getChild(column)!.toArray() as ArrayLike<number | bigint>, Number).reduce((a, b) => a + b, 0);
        const selected = tableFromIPC((await big.run("order_lines", { from: "2024-04-01", to: null, regions: all, customer: null })).bytes);
        expect(selected.numRows).toBe(6044);
        expect(sum(selected, "金額")).toBe(193161410);
        // one customer (a click on the report's customers table): an optional integer
        const one = tableFromIPC((await big.run("order_lines", { from: "2024-04-01", to: null, regions: all, customer: 5 })).bytes);
        expect(one.numRows).toBe(276);
        expect(sum(one, "金額")).toBe(10012620);
        // the customers' totals (GROUP BY, COUNT(DISTINCT), ORDER BY an aggregate) and the customers to pick from
        const totals = tableFromIPC((await big.run("customer_totals", { from: "2024-04-01", to: null, regions: all })).bytes);
        expect(totals.numRows).toBe(40);
        expect(sum(totals, "金額")).toBe(193161410);
        expect(Number(totals.get(0)!.toJSON()["顧客ID"])).toBe(5);
        const customers = tableFromIPC((await big.run("customers", { regions: ["関東"] })).bytes);
        expect(customers.numRows).toBeGreaterThan(0);
        // the columns without the rows (api/describe: the GUI editor, devbi-check, pnpm gen)
        const described = (await big.describe("order_lines")).columns;
        expect(described.map((col) => col.name)).toEqual(["受注日", "受注番号", "行番号", "顧客", "地域", "商品分類", "商品", "数量", "単価", "金額"]);
        const col = (n: string) => described.find((x) => x.name === n)!;
        expect([col("受注日").type, col("顧客").type, col("数量").type]).toEqual(["date", "string", "int"]);
        // NOT NULL columns through inner joins, where the database says (MySQL's NOT NULL dates can hold the zero
        // date, which comes as null)
        if (col("顧客").nullable !== undefined) expect(col("顧客").nullable).toBe(false);
        if (col("受注日").nullable !== undefined) expect(col("受注日").nullable).toBe(mysqlLike(c));
        expect((await big.describe("customer_totals")).columns.map((x) => x.name)).toEqual(["顧客ID", "地域", "顧客", "受注数", "数量", "金額"]);
        // The schedule (api/schedules.sql): people LEFT JOIN their entries in [from, until), as in SQLite.
        const week = { from: "2026-12-07", until: "2026-12-14", section: null };
        const plan = tableFromIPC((await big.run("schedules", week)).bytes);
        const sqlite = createApiHandler({ dir: SAMPLE, env: { DEVBI_DB: `sqlite:${path.join(SAMPLE, "db", "sales.sqlite")}` } });
        try {
          const expected = tableFromIPC((await sqlite.run("schedules", week)).bytes);
          const ids = (t: Table) => Array.from({ length: t.numRows }, (_, i) => t.get(i)!.toJSON()["予定ID"]).map((v) => (v === null ? null : Number(v)));
          expect(plan.numRows).toBe(expected.numRows);
          // (the same entries; their order within one person and time can differ)
          expect(new Set(ids(plan))).toEqual(new Set(ids(expected)));
        } finally {
          await sqlite.close();
        }
        const rowsOf = (t: Table) => Array.from({ length: t.numRows }, (_, i) => t.get(i)!.toJSON());
        // a person with no entries in the week: one row, its start empty
        expect(rowsOf(plan).filter((r) => r["担当者"] === "小林 誠").map((r) => r["開始"])).toEqual([null]);
        // times as the wall clock (UTC in the rows), an all-day entry at midnight
        const meeting = rowsOf(plan).find((r) => r["担当者"] === "佐藤 健" && r["行き先"] === "週次会議")!;
        expect([meeting["開始"], meeting["終了"]]).toEqual([Date.UTC(2026, 11, 7, 9), Date.UTC(2026, 11, 7, 10)]);
        const off = rowsOf(plan).find((r) => r["種類"] === "休み")!;
        expect(new Date(Number(off["開始"])).getUTCHours()).toBe(0);
        expect(tableFromIPC((await big.run("schedules", { ...week, section: "サービス" })).bytes).numRows).toBeLessThan(plan.numRows);
        const until = tableFromIPC((await big.run("order_lines", { from: "2024-04-01", to: "2024-04-02", regions: ["関東"], customer: null })).bytes);
        expect(until.numRows).toBeGreaterThan(0);
        expect(new Set(Array.from({ length: until.numRows }, (_, i) => until.get(i)!.toJSON()["地域"]))).toEqual(new Set(["関東"]));
      } finally {
        await big.close();
      }
    }, 60_000);

    it("stops at the row limit, a larger one in the SQL too", async () => {
      await expect(api.run("types", { from: "2000-01-01", skip: "-" })).rejects.toMatchObject({ status: 422 });
      const r = await conn.query("SELECT id FROM devbi_types ORDER BY id", [], { maxRows: 2 });
      expect(r.rows).toEqual([[1], [2]]);
      expect((await conn.query(c.limit1000, [], { maxRows: 2 })).rows).toEqual([[1], [2]]);
      // and the next query is fine
      expect((await conn.query(c.limit1000, [])).rows).toEqual([[1], [2], [3]]);
    });

    it.runIf(c.huge)("sends whole numbers past BIGINT as doubles", async () => {
      const t = toArrowTable(await conn.query(c.huge!, []));
      expect(String(t.schema.fields[0]!.type)).toBe("Float64");
      expect(t.get(0)!.toJSON()[name("huge")]).toBeGreaterThan(1e19);
    });

    it("gives up after the time limit", async () => {
      const started = Date.now();
      await expect(conn.query(c.slow, [], { timeoutMs: 500 })).rejects.toThrow(/秒を過ぎたので止めました/);
      expect(Date.now() - started).toBeLessThan(4000);
      // and the connection still works
      expect((await conn.query("SELECT 1 AS one" + (c.name === "Oracle" ? " FROM dual" : ""), [])).rows).toEqual([[1]]);
    }, 20_000);

    it("cannot change data, even when asked to directly; nor tables, except on Oracle", async () => {
      const before = (await conn.query("SELECT COUNT(*) AS n FROM devbi_types", [])).rows[0]![0];
      await conn.query("INSERT INTO devbi_types (id) VALUES (99)", []).catch(() => undefined);
      await conn.query("DELETE FROM devbi_types", []).catch(() => undefined);
      expect((await conn.query("SELECT COUNT(*) AS n FROM devbi_types", [])).rows[0]![0]).toBe(before);
      // Oracle's DDL commits on its own, outside the read-only transaction: there, only "SELECT or WITH" and the
      // user's grants keep it out
      if (c.name === "Oracle") return;
      await conn.query("CREATE TABLE devbi_ddl_probe (id INT)", []).catch(() => undefined);
      await expect(conn.query("SELECT * FROM devbi_ddl_probe", [])).rejects.toThrow();
    });

    it("refuses duplicate column names (node-oracledb names Oracle's second ID_1)", async () => {
      const twice = conn.query("SELECT id, id FROM devbi_types", []);
      if (c.name === "Oracle") expect((await twice).columns.map((col) => col.name)).toEqual(["ID", "ID_1"]);
      else await expect(twice).rejects.toThrow(/列名が重なっています/);
    });

    it.runIf(c.name === "SQL Server" || c.name === "Oracle")("server-side table: a moment with its offset by its day in UTC; types that are not text", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "devbi-ss-types-"));
      mkdirSync(path.join(dir, "api"));
      const oracle = c.name === "Oracle";
      writeFileSync(
        path.join(dir, "api", "kinds.sql"),
        oracle
          ? `-- key: id
SELECT 1 AS id, TO_TIMESTAMP_TZ('2026-04-01 08:00:00 +09:00', 'YYYY-MM-DD HH24:MI:SS TZH:TZM') AS dto, TO_CLOB('long') AS cl FROM dual
UNION ALL SELECT 2, NULL, NULL FROM dual`
          : `-- key: id
SELECT 1 AS id, CAST('2026-04-01 08:00:00 +09:00' AS datetimeoffset) AS dto, CAST('00:00:00' AS time(0)) AS t,
       CAST('C5B1AB40-2D3E-4F4E-9C5B-1B2B3C4D5E6F' AS uniqueidentifier) AS g, CAST(0.1 AS real) AS r
UNION ALL SELECT 2, NULL, NULL, NULL, CAST(0.2 AS real)`,
      );
      const kinds = createApiHandler({ dir, env: { DEVBI_DB: c.url }, exposeErrors: true });
      const post = async (what: string, body: Record<string, unknown>) => {
        const res = (await kinds.fetch(new Request(`http://x/api/${what}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "kinds", ...body }) })))!;
        return { status: res.status, body: res.headers.get("content-type")?.startsWith("application/json") ? await res.json() : { total: res.headers.get("X-DevBI-Total-Rows") } };
      };
      const col = (n: string) => (oracle ? n.toUpperCase() : n);
      try {
        // 2026-04-01 08:00 +09:00 is 2026-03-31 23:00 UTC, as the table shows it
        expect(await post("values", { column: col("dto") })).toEqual({ status: 200, body: { values: ["", "2026-03-31"], truncated: false } });
        expect(await post("rows", { start: 0, end: 10, count: true, columnFilters: { [col("dto")]: { kind: "dateSet", set: { values: ["2026-03-31"] } } } })).toEqual({ status: 200, body: { total: "1" } });
        expect(await post("rows", { start: 0, end: 10, count: true, columnFilters: { [col("dto")]: { kind: "dateSet", condition: { mode: "equals", value: "2026-03-31" } } } })).toEqual({ status: 200, body: { total: "1" } });
        if (oracle) {
          // a CLOB cannot be sorted or listed: 400, not the database's error
          expect(await post("rows", { start: 0, end: 10, sort: [{ columnKey: "CL", direction: "asc" }] })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/CLOB）は並べ替えに使えません/) } });
          expect(await post("values", { column: "CL" })).toMatchObject({ status: 400 });
          expect(await post("rows", { start: 0, end: 10, count: true, columnFilters: { CL: { kind: "textSet", condition: { mode: "contains", value: "ON" } } } })).toEqual({ status: 200, body: { total: "1" } });
          return;
        }
        // a time of 00:00 is not blank; a uniqueidentifier sorts and lists; a real is 0.1f
        expect(await post("rows", { start: 0, end: 10, count: true, columnFilters: { t: { kind: "textSet", condition: { mode: "blank" } } } })).toEqual({ status: 200, body: { total: "1" } });
        expect((await post("values", { column: "t" })).body.values).toHaveLength(2);
        expect(await post("rows", { start: 0, end: 10, count: true, sort: [{ columnKey: "g", direction: "desc" }], columnFilters: { g: { kind: "textSet", condition: { mode: "notBlank" } } } })).toEqual({ status: 200, body: { total: "1" } });
        expect((await post("values", { column: "g" })).body).toEqual({ values: ["", "C5B1AB40-2D3E-4F4E-9C5B-1B2B3C4D5E6F"], truncated: false });
        expect(await post("rows", { start: 0, end: 10, count: true, columnFilters: { r: { kind: "numberSet", set: { values: ["0.1"] } } } })).toEqual({ status: 200, body: { total: "1" } });
      } finally {
        await kinds.close();
      }
    });

    it.runIf(c.name === "SQL Server")("reads FOR JSON as one text value, and a sql_variant holding a datetime as a datetime", async () => {
      expect((await conn.query("SELECT id FROM devbi_types ORDER BY id FOR JSON PATH", [])).rows).toEqual([['[{"id":1},{"id":2},{"id":3}]']]);
      const v = await conn.query("SELECT CAST(CAST('2026-04-01 09:30' AS DATETIME2) AS sql_variant) AS v, CAST(CAST('09:30' AS TIME) AS sql_variant) AS t", []);
      expect(v).toEqual({ columns: [{ name: "v", type: "timestamp" }, { name: "t", type: "string" }], rows: [["2026-04-01 09:30:00", "09:30:00"]] });
    });

    it.runIf(mysqlLike(c))("reads a date with a zero month or day as no date, and leaves nothing behind on the connection", async () => {
      await admin.exec(
        "SET SESSION sql_mode = ''; DROP TABLE IF EXISTS devbi_zero; CREATE TABLE devbi_zero (d DATE, t DATETIME);" +
          " INSERT INTO devbi_zero VALUES ('2026-00-00', '2026-04-00 10:00:00'), ('0000-00-00', '0000-00-00 00:00:00'), ('2026-04-01', '2026-04-01 10:00:00')",
      );
      try {
        expect((await conn.query("SELECT d, t FROM devbi_zero", [])).rows).toEqual([[null, null], [null, null], ["2026-04-01", "2026-04-01 10:00:00"]]);
      } finally {
        await admin.exec("DROP TABLE devbi_zero");
      }
      // user variables and GET_LOCK() locks end with the query (the pool has up to 4 connections: ask each)
      await conn.query("SELECT (@devbi_v := 5) AS v, GET_LOCK('devbi_test', 0) AS l", []);
      for (let i = 0; i < 6; i++) expect((await conn.query("SELECT @devbi_v AS v, IS_USED_LOCK('devbi_test') AS l", [])).rows).toEqual([[null, null]]);
    });

    it.runIf(c.name === "Oracle")("reads dates and times the same in any process time zone; times with a zone as UTC", async () => {
      const tz = process.env.TZ;
      try {
        for (const zone of ["America/New_York", "Asia/Tokyo", "UTC"]) {
          process.env.TZ = zone;
          const r = await conn.query(
            "SELECT TIMESTAMP '2026-04-01 09:30:00.250' AS ts, DATE '2026-04-01' AS d, TIMESTAMP '2026-04-01 09:30:00 +09:00' AS tz," +
              " CAST(TIMESTAMP '2026-04-01 09:30:00 +09:00' AS TIMESTAMP WITH LOCAL TIME ZONE) AS ltz FROM dual",
            [],
          );
          expect(r.rows, zone).toEqual([["2026-04-01 09:30:00.250", "2026-04-01", "2026-04-01 00:30:00", "2026-04-01 00:30:00"]]);
        }
      } finally {
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
      }
    });

    it.runIf(c.name === "Oracle")("stops at the time limit a query that sends its rows slowly", async () => {
      await admin.exec("CREATE OR REPLACE FUNCTION devbi_slow_row(n NUMBER) RETURN NUMBER IS BEGIN DBMS_SESSION.SLEEP(0.01); RETURN n; END;");
      try {
        const started = Date.now();
        await expect(conn.query("SELECT devbi_slow_row(level) AS n FROM dual CONNECT BY level <= 600", [], { timeoutMs: 1500 })).rejects.toThrow(/秒を過ぎたので止めました/);
        expect(Date.now() - started).toBeLessThan(4500);
        expect((await conn.query("SELECT 1 AS one FROM dual", [])).rows).toEqual([[1]]);
      } finally {
        await admin.exec("DROP FUNCTION devbi_slow_row");
      }
    }, 20_000);
  });
}
