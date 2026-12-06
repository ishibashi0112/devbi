// Write-back (write-cases.ts) on SQL Server, Oracle, MySQL and MariaDB: each runs when its URL is set, as in
// databases.test.ts (CI's service containers):
//   DEVBI_TEST_MSSQL=mssql://sa:<password>@127.0.0.1:1433/master
//   DEVBI_TEST_MYSQL=mysql://root:<password>@127.0.0.1:3306/devbi
//   DEVBI_TEST_MARIADB=mariadb://root:<password>@127.0.0.1:3307/devbi
//   DEVBI_TEST_ORACLE=oracle://<user>:<password>@127.0.0.1:1521/FREEPDB1
import { describe, expect, it } from "vitest";
import { connectWrite } from "../src/index.js";
import { writeBackTests, type WriteDatabase as Shared } from "./write-cases.js";

/** With `hold`: run a statement in a transaction left open (its locks held) until the function it gives is called. */
type WriteDatabase = Shared & { hold?: (sql: string) => Promise<() => Promise<void>> };

const TABLES = {
  visits: "wb_visits (id INTEGER PRIMARY KEY, owner VARCHAR(20) NOT NULL, result VARCHAR(40), note VARCHAR(40), status VARCHAR(20) NOT NULL, version INTEGER NOT NULL CHECK (version >= 0), updated_by VARCHAR(20), visit_on DATE)",
  results: "wb_results (code VARCHAR(40) PRIMARY KEY)",
};

/** SQL Server: a database of its own whose text is UTF-8, so that '未入力' holds Japanese without N'…'. */
async function mssqlDatabase(url: string): Promise<WriteDatabase> {
  const mssql = (await import("mssql")).default;
  const u = new URL(url);
  const config = (database: string) => ({
    server: u.hostname,
    port: Number(u.port || 1433),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
    options: { encrypt: false, trustServerCertificate: true },
  });
  const master = await new mssql.ConnectionPool(config(u.pathname.slice(1) || "master")).connect();
  await master.request().batch("IF DB_ID('devbi_wb') IS NULL CREATE DATABASE devbi_wb COLLATE Latin1_General_100_CI_AS_SC_UTF8");
  await master.close();
  const pool = await new mssql.ConnectionPool(config("devbi_wb")).connect();
  await pool.request().batch(`DROP TABLE IF EXISTS wb_visits; DROP TABLE IF EXISTS wb_results; DROP PROCEDURE IF EXISTS wb_close;
    CREATE TABLE ${TABLES.visits}; CREATE TABLE ${TABLES.results};`);
  const target = new URL(url);
  target.pathname = "/devbi_wb";
  return {
    dialect: "mssql",
    read: target.href,
    write: target.href,
    exec: async (sql) => void (await pool.request().batch(sql)),
    rows: async (sql) => {
      const req = pool.request();
      req.arrayRowMode = true;
      return (await req.query(sql)).recordset as unknown as unknown[][];
    },
    raising: [
      `CREATE OR ALTER TRIGGER wb_ng ON wb_visits AFTER INSERT AS
         IF EXISTS (SELECT 1 FROM inserted WHERE note = 'ng') THROW 50001, N'この日はもう予約があります', 1;`,
    ],
    // (ends without the ; SQL Server wants after a MERGE, as every action does, and with a comment)
    merge: "MERGE INTO wb_results AS t USING (SELECT CAST(:code AS varchar(40)) AS code) AS s ON t.code = s.code\nWHEN NOT MATCHED THEN INSERT (code) VALUES (s.code) -- 1 行だけ",
    procedure: {
      create: ["CREATE OR ALTER PROCEDURE wb_close @id int AS UPDATE wb_visits SET status = '完了' WHERE id = @id"],
      call: "EXEC wb_close @id = :id",
    },
    async hold(sql) {
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      await new mssql.Request(tx).query(sql);
      return () => tx.rollback();
    },
    close: () => pool.close(),
  };
}

/** MySQL and MariaDB: InnoDB tables (a rollback needs them) in utf8mb4. */
async function mysqlDatabase(url: string): Promise<WriteDatabase> {
  const mysql = (await import("mysql2/promise")).default;
  const u = new URL(url);
  u.protocol = "mysql:";
  const conn = await mysql.createConnection({ uri: u.href, multipleStatements: true, charset: "utf8mb4" });
  await conn.query(`DROP TABLE IF EXISTS wb_visits; DROP TABLE IF EXISTS wb_results; DROP PROCEDURE IF EXISTS wb_close;
    CREATE TABLE ${TABLES.visits} ENGINE = InnoDB DEFAULT CHARSET = utf8mb4; CREATE TABLE ${TABLES.results} ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;`);
  return {
    dialect: "mysql",
    read: url,
    write: url,
    exec: async (sql) => void (await conn.query(sql)),
    rows: async (sql) => (await conn.query({ sql, rowsAsArray: true }))[0] as unknown[][],
    raising: [
      "DROP TRIGGER IF EXISTS wb_ng",
      `CREATE TRIGGER wb_ng BEFORE INSERT ON wb_visits FOR EACH ROW BEGIN
         IF NEW.note = 'ng' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'この日はもう予約があります'; END IF; END`,
    ],
    procedure: {
      create: ["DROP PROCEDURE IF EXISTS wb_close", "CREATE PROCEDURE wb_close(IN p_id INT) UPDATE wb_visits SET status = '完了' WHERE id = p_id"],
      call: "CALL wb_close(:id)",
    },
    async hold(sql) {
      const other = await mysql.createConnection({ uri: u.href, charset: "utf8mb4" });
      await other.query("START TRANSACTION");
      await other.query(sql);
      return async () => {
        await other.query("ROLLBACK");
        await other.end();
      };
    },
    close: () => conn.end(),
  };
}

async function oracleDatabase(url: string): Promise<WriteDatabase> {
  const oracledb = (await import("oracledb")).default;
  const u = new URL(url);
  const conn = await oracledb.getConnection({
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    connectString: `${u.hostname}:${u.port || 1521}${u.pathname}`,
  });
  const run = async (sql: string) => void (await conn.execute(sql, [], { autoCommit: true }));
  for (const sql of [
    "BEGIN EXECUTE IMMEDIATE 'DROP TABLE wb_visits'; EXCEPTION WHEN OTHERS THEN NULL; END;",
    "BEGIN EXECUTE IMMEDIATE 'DROP TABLE wb_results'; EXCEPTION WHEN OTHERS THEN NULL; END;",
    "BEGIN EXECUTE IMMEDIATE 'DROP PROCEDURE wb_close'; EXCEPTION WHEN OTHERS THEN NULL; END;",
    `CREATE TABLE ${TABLES.visits.replace(/VARCHAR\(/g, "VARCHAR2(").replace(/INTEGER/g, "NUMBER(10)")}`,
    `CREATE TABLE ${TABLES.results.replace(/VARCHAR\(/g, "VARCHAR2(")}`,
  ]) {
    await run(sql);
  }
  return {
    dialect: "oracle",
    read: url,
    write: url,
    exec: run,
    rows: async (sql) => (await conn.execute(sql, [], { outFormat: oracledb.OUT_FORMAT_ARRAY })).rows as unknown[][],
    raising: [
      `CREATE OR REPLACE TRIGGER wb_ng BEFORE INSERT ON wb_visits FOR EACH ROW
       BEGIN IF :NEW.note = 'ng' THEN RAISE_APPLICATION_ERROR(-20001, 'この日はもう予約があります'); END IF; END;`,
    ],
    merge: "MERGE INTO wb_results t USING (SELECT :code AS code FROM dual) s ON (t.code = s.code)\nWHEN NOT MATCHED THEN INSERT (code) VALUES (s.code)",
    procedure: {
      create: ["CREATE OR REPLACE PROCEDURE wb_close(p_id NUMBER) AS BEGIN UPDATE wb_visits SET status = '完了' WHERE id = p_id; END;"],
      call: "CALL wb_close(:id)",
    },
    async hold(sql) {
      const other = await oracledb.getConnection({
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        connectString: `${u.hostname}:${u.port || 1521}${u.pathname}`,
      });
      await other.execute(sql, [], { autoCommit: false });
      return async () => {
        await other.rollback();
        await other.close();
      };
    },
    close: () => conn.close(),
  };
}

const CASES: { name: string; url: string | undefined; open: (url: string) => Promise<WriteDatabase> }[] = [
  { name: "SQL Server", url: process.env.DEVBI_TEST_MSSQL, open: mssqlDatabase },
  { name: "MySQL", url: process.env.DEVBI_TEST_MYSQL, open: mysqlDatabase },
  { name: "MariaDB", url: process.env.DEVBI_TEST_MARIADB, open: mysqlDatabase },
  { name: "Oracle", url: process.env.DEVBI_TEST_ORACLE, open: oracleDatabase },
];

for (const c of CASES) {
  describe.skipIf(!c.url)(c.name, () => {
    writeBackTests(`write-back on ${c.name}`, () => c.open(c.url!));

    it("a time limit stops a statement that waits for another's lock, and nothing of it stays", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      try {
        await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0)");
        const release = await db.hold!("UPDATE wb_visits SET version = 5 WHERE id = 1");
        const started = Date.now();
        await expect(conn.write("UPDATE wb_visits SET status = 'x' WHERE id = 1", [], { timeoutMs: 1000 })).rejects.toThrow(/1 秒を過ぎたので止めました/);
        expect(Date.now() - started).toBeLessThan(8000);
        await release();
        expect(await db.rows("SELECT status, version FROM wb_visits")).toEqual([["未入力", 0]]);
        // the connection writes again
        expect(await conn.write("UPDATE wb_visits SET status = 'y' WHERE id = 1", [], { timeoutMs: 5000 })).toEqual({ rows: 1, committed: true });
      } finally {
        await conn.close();
        await db.close();
      }
    }, 30_000);
  });
}
