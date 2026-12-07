// Write-back (write-cases.ts) on SQL Server, Oracle, MySQL and MariaDB: each runs when its URL is set, as in
// databases.test.ts (CI's service containers):
//   DEVBI_TEST_MSSQL=mssql://sa:<password>@127.0.0.1:1433/master
//   DEVBI_TEST_MYSQL=mysql://root:<password>@127.0.0.1:3306/devbi
//   DEVBI_TEST_MARIADB=mariadb://root:<password>@127.0.0.1:3307/devbi
//   DEVBI_TEST_ORACLE=oracle://<user>:<password>@127.0.0.1:1521/FREEPDB1
import { describe, expect, it } from "vitest";
import { connectWrite } from "../src/index.js";
import { ActionRefused } from "../src/write.js";
import { writeBackTests, type WriteDatabase as Shared } from "./write-cases.js";

/**
 * `hold`: run a statement in a transaction left open (its locks held) until the function it gives is called. `audit`: a
 * table wb_log and a trigger that adds two rows to it for each row of wb_visits updated. `refusing`: a statement that
 * fails with the database's own way of refusing (RAISERROR, SIGNAL with its own number) and the message 締め済みです.
 */
type WriteDatabase = Shared & {
  hold?: (sql: string) => Promise<() => Promise<void>>;
  audit: string[];
  refusing?: { create: string[]; sql: string };
};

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
    audit: [
      "DROP TABLE IF EXISTS wb_log",
      "CREATE TABLE wb_log (n INT)",
      "CREATE OR ALTER TRIGGER wb_audit ON wb_visits AFTER UPDATE AS INSERT INTO wb_log (n) SELECT 1 UNION ALL SELECT 2",
    ],
    refusing: { create: ["CREATE OR ALTER PROCEDURE wb_refuse AS RAISERROR(N'締め済みです', 16, 1)"], sql: "EXEC wb_refuse" },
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
    audit: [
      "DROP TABLE IF EXISTS wb_log",
      "CREATE TABLE wb_log (n INT) ENGINE = InnoDB",
      "CREATE TRIGGER wb_audit AFTER UPDATE ON wb_visits FOR EACH ROW INSERT INTO wb_log (n) VALUES (1), (2)",
    ],
    refusing: {
      create: [
        "DROP PROCEDURE IF EXISTS wb_refuse",
        "CREATE PROCEDURE wb_refuse() SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '締め済みです', MYSQL_ERRNO = 5001",
      ],
      sql: "CALL wb_refuse()",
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
  // Oracle's SET TRANSACTION READ ONLY (the read connection's, for values=) refuses a table made about a second ago
  // (ORA-01466: table definition has changed); the server tries once more a second later, which a busy CI's database
  // can still be inside of. Tables in use are never that new; these are (as in databases.test.ts).
  await new Promise((r) => setTimeout(r, 1500));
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
    audit: [
      "BEGIN EXECUTE IMMEDIATE 'DROP TABLE wb_log'; EXCEPTION WHEN OTHERS THEN NULL; END;",
      "CREATE TABLE wb_log (n NUMBER(10))",
      "CREATE OR REPLACE TRIGGER wb_audit AFTER UPDATE ON wb_visits FOR EACH ROW BEGIN INSERT INTO wb_log (n) VALUES (1); INSERT INTO wb_log (n) VALUES (2); END;",
    ],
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

    it("more writes stopped by the time limit than the pool has connections: each ends in time, and it writes again", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      try {
        await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0)");
        const release = await db.hold!("UPDATE wb_visits SET version = 5 WHERE id = 1");
        const started = Date.now();
        // (four connections each)
        const writes = await Promise.allSettled(Array.from({ length: 6 }, () => conn.write("UPDATE wb_visits SET status = 'x' WHERE id = 1", [], { timeoutMs: 1000 })));
        for (const w of writes) {
          expect(w.status).toBe("rejected");
          expect(String((w as PromiseRejectedResult).reason?.message)).toMatch(/1 秒を過ぎたので止めました|ほかの書き込みが終わらない/);
        }
        expect(Date.now() - started).toBeLessThan(10_000);
        await release();
        expect(await conn.write("UPDATE wb_visits SET status = 'y' WHERE id = 1", [], { timeoutMs: 10_000 })).toEqual({ rows: 1, committed: true });
        expect(await db.rows("SELECT status, version FROM wb_visits")).toEqual([["y", 0]]);
      } finally {
        await conn.close();
        await db.close();
      }
    }, 40_000);

    it("a trigger's own changes are not counted; the database's own refusals are 422", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      try {
        for (const sql of db.audit) await db.exec(sql);
        await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0)");
        expect(await conn.write("UPDATE wb_visits SET status = 'x' WHERE id = 1", [], { accept: (rows) => rows === 1 })).toEqual({ rows: 1, committed: true });
        expect(await db.rows("SELECT COUNT(*) FROM wb_log")).toEqual([[2]]);
        if (db.refusing) {
          for (const sql of db.refusing.create) await db.exec(sql);
          const refused = await conn.write(db.refusing.sql, []).catch((e: unknown) => e);
          expect(refused).toBeInstanceOf(ActionRefused);
          expect((refused as Error).message).toBe("締め済みです");
        }
      } finally {
        await conn.close();
        await db.close();
      }
    });

    it.skipIf(c.name !== "MySQL" && c.name !== "MariaDB")("prepare (devbi-check): a time limit stops one that waits for a table's metadata lock", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      const mysql = (await import("mysql2/promise")).default;
      const reader = await mysql.createConnection(db.write.replace(/^mariadb:/, "mysql:"));
      const alter = await mysql.createConnection(db.write.replace(/^mariadb:/, "mysql:"));
      try {
        // a transaction that read the table, and a change of the table waiting for it: a prepare waits behind both
        await reader.query("START TRANSACTION");
        await reader.query("SELECT * FROM wb_visits");
        const altering = alter.query("ALTER TABLE wb_visits ADD COLUMN extra INT");
        await new Promise((r) => setTimeout(r, 300));
        const started = Date.now();
        await expect(conn.prepare("UPDATE wb_visits SET status = ? WHERE id = ?", ["x", 1], { timeoutMs: 1000 })).rejects.toThrow(/1 秒を過ぎたので止めました/);
        expect(Date.now() - started).toBeLessThan(8000);
        await reader.query("COMMIT");
        await altering;
        // the connection prepares again
        expect(await conn.prepare("UPDATE wb_visits SET status = ? WHERE id = ?", ["x", 1], { timeoutMs: 5000 })).toBe(true);
      } finally {
        await reader.end();
        await alter.end();
        await conn.close();
        await db.close();
      }
    }, 30_000);

    it.skipIf(c.name !== "SQL Server")("SQL Server: prepare (devbi-check) passes an EXEC whose result cannot be described, not a missing procedure", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      try {
        // a temporary table, and sp_executesql: sp_describe_first_result_set cannot tell their results
        await db.exec("CREATE OR ALTER PROCEDURE wb_temp @id int AS BEGIN CREATE TABLE #t (id int); INSERT INTO #t VALUES (@id); UPDATE wb_visits SET status = 'x' WHERE id IN (SELECT id FROM #t); END");
        await db.exec("CREATE OR ALTER PROCEDURE wb_dynamic @id int AS EXEC sp_executesql N'UPDATE wb_visits SET status = ''y'' WHERE id = @i', N'@i int', @i = @id");
        expect(await conn.prepare("EXEC wb_temp @id = @p1", [1], { kind: "exec" })).toBe(true);
        expect(await conn.prepare("EXEC wb_dynamic @id = @p1", [1], { kind: "exec" })).toBe(true);
        await expect(conn.prepare("EXEC wb_gone @id = @p1", [1], { kind: "exec" })).rejects.toThrow(/wb_gone/);
        // its parameters' names are not looked at (SQL Server describes the procedure's result only)
        expect(await conn.prepare("EXEC wb_temp @nope = @p1", [1], { kind: "exec" })).toBe(true);
        expect(await db.rows("SELECT COUNT(*) FROM wb_visits WHERE status IN ('x', 'y')")).toEqual([[0]]);
      } finally {
        await conn.close();
        await db.close();
      }
    });

    it.skipIf(c.name !== "SQL Server")("SQL Server: a second statement that gives rows is rolled back", async () => {
      const db = await c.open(c.url!);
      const conn = await connectWrite(db.write);
      try {
        await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0)");
        await expect(conn.write("UPDATE wb_visits SET status = 'x' WHERE id = 1 (SELECT 1 AS n)", [])).rejects.toThrow(/結果の行を返しました/);
        expect(await db.rows("SELECT status FROM wb_visits")).toEqual([["未入力"]]);
        // an OUTPUT clause's rows are its own
        expect(await conn.write("UPDATE wb_visits SET status = 'y' OUTPUT inserted.id WHERE id = 1", [])).toEqual({ rows: 1, committed: true });
      } finally {
        await conn.close();
        await db.close();
      }
    });
  });
}
