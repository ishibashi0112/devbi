import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { actionValues, connectWrite, createApiHandler, crossSiteProblem, parseAction, writeStatement, WriteBusy } from "../src/index.js";
import { insertsOneRow, writeTarget } from "../src/sqltext.js";
import { writeBackTests, type WriteDatabase } from "./write-cases.js";

describe("writeStatement: what an action may hold", () => {
  const ok = (sql: string, dialect?: string) => writeStatement(sql, dialect);
  it("one INSERT, UPDATE or DELETE with WHERE, MERGE, CALL or EXEC, by the first word", () => {
    expect(ok("INSERT INTO t (a) VALUES (:a)")).toEqual({ kind: "insert" });
    expect(ok("insert into t select * from u where x = 1")).toEqual({ kind: "insert" });
    expect(ok("UPDATE t SET a = 1 WHERE id = :id")).toEqual({ kind: "update" });
    expect(ok("UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id) WHERE 1 = 1")).toEqual({ kind: "update" });
    expect(ok("DELETE FROM t WHERE id IN (:ids)")).toEqual({ kind: "delete" });
    expect(ok("MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET a = s.a WHEN NOT MATCHED THEN INSERT (id, a) VALUES (s.id, s.a)", "mssql")).toEqual({ kind: "merge" });
    expect(ok("MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET a = s.a DELETE WHERE s.gone = 1", "oracle")).toEqual({ kind: "merge" });
    expect(ok("INSERT INTO t (id, a) VALUES (:id, :a) ON CONFLICT (id) DO UPDATE SET a = excluded.a", "postgres")).toEqual({ kind: "insert" });
    expect(ok("INSERT INTO t (id, a) VALUES (:id, :a) ON DUPLICATE KEY UPDATE a = VALUES(a)", "mysql")).toEqual({ kind: "insert" });
    expect(ok("CALL approve(:id)", "postgres")).toEqual({ kind: "call" });
    expect(ok("EXEC dbo.reserve_stock @order_no = :order_no, @user = :user.id", "mssql")).toEqual({ kind: "exec" });
    expect(ok("EXECUTE dbo.p", "mssql")).toEqual({ kind: "exec" });
    // names and words in quotes and comments are not words
    expect(ok("UPDATE t SET \"drop\" = 'DELETE; CREATE', o.update_date = 1 /* GRANT */ WHERE id = :id -- TRUNCATE", "postgres")).toEqual({ kind: "update" });
    expect(ok("UPDATE t SET [begin] = 1 WHERE id = :id", "mssql")).toEqual({ kind: "update" });
    // a column after a dot that is spelled like a word that is refused
    expect(ok("UPDATE t SET t.backup = 1 WHERE t.id = :id")).toEqual({ kind: "update" });
  });

  it("refuses what is not a write, and a statement the database does not have", () => {
    expect(ok("SELECT * FROM t")).toEqual({ problem: { code: "not-write", word: "SELECT" } });
    expect(ok("WITH a AS (SELECT 1) UPDATE t SET x = 1 WHERE 1 = 1").problem).toEqual({ code: "not-write", word: "WITH" });
    expect(ok("REPLACE INTO t VALUES (1)", "mysql").problem).toEqual({ code: "not-write", word: "REPLACE" });
    expect(ok("MERGE INTO t USING s ON (1 = 1) WHEN MATCHED THEN DELETE", "sqlite").problem).toEqual({ code: "dialect", word: "MERGE" });
    expect(ok("MERGE INTO t USING s ON (1 = 1) WHEN MATCHED THEN DELETE", "mysql").problem?.code).toBe("dialect");
    expect(ok("CALL p()", "mssql").problem).toEqual({ code: "dialect", word: "CALL" });
    expect(ok("CALL p()", "sqlite").problem?.code).toBe("dialect");
    expect(ok("EXEC p", "postgres").problem).toEqual({ code: "dialect", word: "EXEC" });
  });

  it("refuses words that change tables or rights, run their own transaction, build SQL from text or leave the database", () => {
    const word = (sql: string, dialect?: string) => ok(sql, dialect).problem?.word;
    expect(word("UPDATE t SET a = 1 WHERE id = 1 DROP TABLE t")).toBe("DROP");
    expect(word("DELETE FROM t WHERE id = 1 COMMIT")).toBe("COMMIT");
    expect(word("INSERT INTO t SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')", "mssql")).toBe("OPENROWSET");
    expect(word("EXEC master..xp_cmdshell 'dir'", "mssql")).toBe("xp_cmdshell");
    expect(word("EXEC sys.sp_executesql N'DELETE FROM t'", "mssql")).toBe("sp_executesql");
    // MySQL runs what is inside /*! … */
    expect(ok("UPDATE t SET a = 1 WHERE id = 1 /*! ; DROP TABLE t */", "mysql").problem).toEqual({ code: "several" });
    expect(word("UPDATE t SET a = 1 WHERE id = 1 /*!50000 OR 1 = 1 UNION SELECT 1 FROM t LOCK IN SHARE MODE */", "mysql")).toBe("LOCK");
    expect(ok("EXEC ('DELETE FROM t')", "mssql").problem).toEqual({ code: "dynamic", word: "EXEC" });
    expect(ok("EXEC 'DELETE FROM t'", "mssql").problem?.code).toBe("dynamic");
    expect(ok("CALL", "postgres").problem?.code).toBe("dynamic");
  });

  it("one statement: no second one after a ; or without one (SQL Server)", () => {
    expect(ok("UPDATE t SET a = 1 WHERE id = 1; DELETE FROM t WHERE 1 = 1").problem).toEqual({ code: "several" });
    expect(ok("UPDATE t SET a = 1 WHERE id = 1 DELETE FROM u WHERE 1 = 1", "mssql").problem).toEqual({ code: "late", word: "DELETE" });
    expect(ok("INSERT INTO t VALUES (1) EXEC p", "mssql").problem).toEqual({ code: "late", word: "EXEC" });
    expect(ok("DELETE FROM t WHERE id = 1 UPDATE u SET a = 1 WHERE 1 = 1").problem).toEqual({ code: "late", word: "UPDATE" });
    // a quote left open: the database may see a second statement where DevBI sees text
    expect(ok("UPDATE t SET a = E'x\\'; DROP TABLE t; --' WHERE id = 1", "postgres").problem?.code).toBeDefined();
  });

  it("reads quotes and comments as PostgreSQL does: nested comments, $tag$ after an operator, a number or a full-width space", () => {
    // PostgreSQL's comments nest: the ' is inside the comment, and the ; and DROP after it are not
    expect(ok("CALL p() /* /* */ ' */ ; DROP TABLE v; -- '", "postgres").problem).toEqual({ code: "several" });
    expect(ok("UPDATE t SET a = 9 /* old /* note */ WHERE id = 0 */", "postgres").problem).toEqual({ code: "no-where", word: "UPDATE" });
    expect(ok("UPDATE t SET a = 9 /* old /* note */ */ WHERE id = 0", "postgres")).toEqual({ kind: "update" });
    // # and @ are operators: $q$ after them starts a quote
    expect(ok("CALL p(1#$q$ 5 $q$); DROP TABLE v; --$q$)", "postgres").problem).toEqual({ code: "several" });
    // after a number, and after a name that holds a full-width space (PostgreSQL reads it as a letter)
    expect(ok("UPDATE t SET a = 1$q$ 'x $q$ ; DROP TABLE t; -- ' WHERE id = 1", "postgres").problem).toEqual({ code: "several" });
    expect(ok("UPDATE t SET a = 1 WHERE b = x\u3000$q$; DROP TABLE t; --$q$", "postgres").problem).toEqual({ code: "several" });
    // still a name: a$q$ is one name, and $q$ inside a name is not a quote
    expect(ok("UPDATE t SET a$q$ = 1 WHERE id = 1", "postgres")).toEqual({ kind: "update" });
  });

  it("SQL Server: a second statement without a ; (SET, SELECT, IF, WAITFOR …), nested comments", () => {
    const m = (sql: string) => ok(sql, "mssql");
    expect(m("UPDATE t SET a = 1 WHERE id = 1 SET XACT_ABORT OFF").problem).toEqual({ code: "late", word: "SET" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1 SELECT * FROM secret").problem).toEqual({ code: "late", word: "SELECT" });
    expect(m("DELETE FROM t WHERE id = 1 WAITFOR DELAY '00:00:10'").problem).toEqual({ code: "late", word: "WAITFOR" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1 IF 1 = 1 PRINT 'x'").problem).toEqual({ code: "late", word: "IF" });
    expect(m("EXEC dbo.p @a = 1 DISABLE TRIGGER tr ON t").problem).toEqual({ code: "late", word: "TRIGGER" });
    expect(m("INSERT INTO t (a) VALUES (1) SET IDENTITY_INSERT t ON").problem).toEqual({ code: "late", word: "SET" });
    // their own SET and SELECT are fine
    expect(m("UPDATE t SET a = (SELECT MAX(b) FROM u), c = 2 WHERE id = 1")).toEqual({ kind: "update" });
    expect(m("INSERT INTO t (a) SELECT a FROM u UNION ALL SELECT b FROM v")).toEqual({ kind: "insert" });
    expect(m("INSERT INTO t (a) SELECT a FROM u ORDER BY a OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY")).toEqual({ kind: "insert" });
    expect(m("MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = s.a WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id)")).toEqual({ kind: "merge" });
    // SQL Server nests comments, as PostgreSQL does
    expect(m("UPDATE t SET a = 1 /* old /* note */ WHERE id = 1 */").problem).toEqual({ code: "no-where", word: "UPDATE" });
    expect(m("UPDATE t SET a = 1 /* /* */ ' */ WHERE id = 1 DELETE FROM t WHERE 1 = 1 -- '").problem).toEqual({ code: "late", word: "DELETE" });
  });

  it("SQL Server: a word glued to a number, to money or after U+200B is read as SQL Server reads it", () => {
    const m = (sql: string) => ok(sql, "mssql").problem;
    expect(m("UPDATE t SET a = 1 WHERE id = 1DROP TABLE t")).toEqual({ code: "refused", word: "DROP" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1e1SELECT * FROM u")).toEqual({ code: "late", word: "SELECT" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1eSET XACT_ABORT OFF")).toEqual({ code: "late", word: "SET" });
    expect(m("UPDATE t SET a = 1 WHERE id = 0xTRUNCATE TABLE t")).toEqual({ code: "refused", word: "TRUNCATE" });
    expect(m("UPDATE t SET a = 1 WHERE id = $1DELETE FROM t WHERE 1 = 1")).toEqual({ code: "late", word: "DELETE" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1 - ¥DELETE FROM t WHERE 1 = 1")).toEqual({ code: "late", word: "DELETE" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1.DELETE FROM t WHERE 1 = 1")).toEqual({ code: "late", word: "DELETE" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1\u200bDELETE FROM t WHERE 1 = 1")).toEqual({ code: "late", word: "DELETE" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1\u0085DELETE FROM t WHERE 1 = 1")).toEqual({ code: "late", word: "DELETE" });
    // one name, as SQL Server reads it
    expect(ok("UPDATE t SET 受注DELETE = 1, a1SET = 2 WHERE id = 1", "mssql")).toEqual({ kind: "update" });
  });

  it("SQL Server: a quoted name that runs SQL from text, (SELECT …) after a statement, VALUES then SELECT", () => {
    const m = (sql: string) => ok(sql, "mssql").problem;
    expect(m("EXEC [sp_executesql] N'DROP TABLE t'")).toEqual({ code: "refused", word: "[sp_executesql]" });
    expect(m("EXEC [master].[sys].[xp_cmdshell] 'dir'")).toEqual({ code: "refused", word: "[xp_cmdshell]" });
    expect(m('EXEC "sp_MSforeachtable" \'x\'')).toEqual({ code: "refused", word: '"sp_MSforeachtable"' });
    expect(m("EXEC sp_OACreate 'x', 1")).toEqual({ code: "refused", word: "sp_OACreate" });
    // each of these runs (SELECT …) as a statement of its own (checked on SQL Server 2022)
    for (const end of ["1", "N'x'", ":id", "[c]", "f(x)", "NULL", "CASE WHEN 1 = 1 THEN 1 END", "@@ROWCOUNT", "CURRENT_TIMESTAMP", "DEFAULT", "x COLLATE Latin1_General_CI_AS", "NEXT VALUE FOR s"]) {
      expect(m(`UPDATE t SET a = ${end} (SELECT secret FROM u)`), end).toEqual({ code: "late", word: "(SELECT" });
    }
    expect(m("UPDATE t SET a = 1 WHERE id = 1 ((SELECT secret FROM u))")).toEqual({ code: "late", word: "(SELECT" });
    expect(m("UPDATE t SET a = 2 OUTPUT inserted.* (SELECT 1)")).toEqual({ code: "late", word: "(SELECT" });
    expect(m("INSERT INTO t DEFAULT VALUES (SELECT 1)")).toEqual({ code: "late", word: "(SELECT" });
    expect(m("INSERT INTO t (a) VALUES (1) (SELECT 2)")).toEqual({ code: "late", word: "(SELECT" });
    expect(m("INSERT INTO t (a) VALUES (1) SELECT secret FROM u")).toEqual({ code: "late", word: "SELECT" });
    expect(m("INSERT INTO t (a) (SELECT 1) (SELECT 2)")).toEqual({ code: "late", word: "(SELECT" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1 ADD SIGNATURE TO p BY CERTIFICATE c")).toEqual({ code: "late", word: "ADD" });
    expect(m("UPDATE t SET a = 1 WHERE id = 1 END CONVERSATION :h")).toEqual({ code: "late", word: "END CONVERSATION" });
    expect(m("UPDATE t SET a = 1 WHERE id = x RECEIVE * FROM q")).toEqual({ code: "late", word: "RECEIVE" });
    // a subquery, a function's argument, an INSERT's own (SELECT …), and columns named send and receive are fine
    for (const sql of [
      "UPDATE t SET a = ISNULL((SELECT SUM(b) FROM u WHERE u.id = t.id), 0), c = 2 * (SELECT 1) WHERE id IN (SELECT id FROM v)",
      "UPDATE t SET a = 1 WHERE EXISTS (SELECT 1 FROM u) AND b = (SELECT 2) OR c = dbo.f((SELECT 3))",
      "INSERT INTO t (a, b) (SELECT a, b FROM u)",
      "INSERT INTO t (a, b) VALUES ((SELECT MAX(a) FROM u), 1)",
      "MERGE INTO t USING (SELECT :id AS id) AS s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id)",
      "UPDATE mails SET send = 1, receive = 0 WHERE send = 0 AND receive IS NULL",
    ]) {
      expect(ok(sql, "mssql").problem, sql).toBeUndefined();
    }
  });

  it("a lock on the rows a subquery reads is not a second statement; EXECUTE AS is refused", () => {
    expect(ok("UPDATE t SET a = 1 WHERE id IN (SELECT id FROM t WHERE a = 0 LIMIT 5 FOR UPDATE SKIP LOCKED)", "postgres")).toEqual({ kind: "update" });
    expect(ok("DELETE FROM t WHERE id IN (SELECT id FROM t FOR NO KEY UPDATE)", "postgres")).toEqual({ kind: "delete" });
    expect(ok("EXECUTE AS USER = 'dbo'", "mssql").problem).toEqual({ code: "refused", word: "EXECUTE AS" });
  });

  it("refuses SELECT … INTO and RETURNING … INTO; UPDATE and DELETE need a WHERE of their own", () => {
    expect(ok("INSERT INTO t SELECT * INTO u FROM v").problem).toEqual({ code: "into", word: "INTO" });
    expect(ok("INSERT INTO t (a) VALUES (1) RETURNING id INTO :x", "oracle").problem?.code).toBe("into");
    expect(ok("UPDATE t SET a = 1").problem).toEqual({ code: "no-where", word: "UPDATE" });
    expect(ok("DELETE FROM t").problem).toEqual({ code: "no-where", word: "DELETE" });
    expect(ok("UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)").problem?.code).toBe("no-where");
    expect(ok("DELETE TOP (10) FROM t", "mssql").problem?.code).toBe("no-where");
  });
});

describe("writeTarget: the table an action writes, or the procedure it runs (the admin console)", () => {
  it("names it as written, after the words that come before it", () => {
    expect(writeTarget("INSERT INTO schedules (a) VALUES (:a)")).toBe("schedules");
    expect(writeTarget("insert into dbo.schedules (a) values (:a)", "mssql")).toBe("dbo.schedules");
    expect(writeTarget('UPDATE "Sales"."Orders" SET a = :a WHERE id = :id', "postgres")).toBe('"Sales"."Orders"');
    expect(writeTarget("UPDATE [予定].[一覧] SET a = :a WHERE id = :id", "mssql")).toBe("[予定].[一覧]");
    expect(writeTarget("UPDATE ONLY t SET a = :a WHERE id = :id", "postgres")).toBe("t");
    expect(writeTarget("DELETE FROM t WHERE id = :id")).toBe("t");
    expect(writeTarget("DELETE TOP (10) FROM t WHERE id = :id", "mssql")).toBe("t");
    expect(writeTarget("UPDATE TOP (5) PERCENT t SET a = 1 WHERE b = 2", "mssql")).toBe("t");
    expect(writeTarget("INSERT LOW_PRIORITY IGNORE INTO `t` SET a = :a", "mysql")).toBe("`t`");
    expect(writeTarget("INSERT OR REPLACE INTO t (a) VALUES (:a)", "sqlite")).toBe("t");
    expect(writeTarget("MERGE INTO t USING (SELECT 1 AS a) s ON (t.a = s.a) WHEN NOT MATCHED THEN INSERT (a) VALUES (s.a)", "oracle")).toBe("t");
    expect(writeTarget("-- 説明\nCALL sales.close_order(:id)", "postgres")).toBe("sales.close_order");
    expect(writeTarget("EXEC dbo.close_order @id = :id", "mssql")).toBe("dbo.close_order");
    expect(writeTarget("EXECUTE @r = close_order :id", "mssql")).toBe("close_order");
  });
  it("finds the table a FROM names, for SQL Server's and MySQL's writes through a join", () => {
    expect(writeTarget("UPDATE o SET o.a = 1 FROM dbo.orders o JOIN x ON x.id = o.id WHERE x.b = :b", "mssql")).toBe("dbo.orders");
    expect(writeTarget("UPDATE o SET a = 1 FROM dbo.orders AS [o] INNER JOIN x ON x.id = o.id WHERE 1 = 1", "mssql")).toBe("dbo.orders");
    expect(writeTarget("DELETE o FROM dbo.orders o JOIN x ON x.id = o.id WHERE x.b = :b", "mssql")).toBe("dbo.orders");
    expect(writeTarget("DELETE FROM t FROM t JOIN u ON u.id = t.id WHERE u.b = 1", "mssql")).toBe("t");
    // the table itself, not a name given in the FROM
    expect(writeTarget("UPDATE orders SET a = x.a FROM x WHERE orders.id = x.id", "mssql")).toBe("orders");
    expect(writeTarget("UPDATE orders o SET a = x.a FROM x WHERE o.id = x.id", "postgres")).toBe("orders");
    expect(writeTarget("DELETE FROM t USING u WHERE u.id = t.id", "postgres")).toBe("t");
    expect(writeTarget("UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id) WHERE id = 1", "mssql")).toBe("t");
    // MySQL's several tables
    expect(writeTarget("DELETE a, b FROM t1 a JOIN t2 b ON b.id = a.id WHERE a.x = 1", "mysql")).toBe("t1, t2");
    expect(writeTarget("DELETE FROM a, b USING a JOIN b ON b.id = a.id WHERE a.x = 1", "mysql")).toBe("a, b");
    expect(writeTarget("UPDATE t1, t2 SET t1.a = t2.a WHERE t1.id = t2.id", "mysql")).toBeUndefined();
    expect(writeTarget("UPDATE t1 a JOIN t2 b ON b.id = a.id SET a.x = b.x WHERE 1 = 1", "mysql")).toBeUndefined();
  });
  it("reads a database's own words only in that database, and a table spelled like one", () => {
    expect(writeTarget("UPDATE OR IGNORE t SET a = 1 WHERE id = 2", "sqlite")).toBe("t");
    expect(writeTarget("DELETE FROM quick WHERE id = 1", "mysql")).toBe("quick");
    expect(writeTarget("DELETE QUICK FROM t WHERE id = 1", "mysql")).toBe("t");
    expect(writeTarget("UPDATE quick SET a = 1 WHERE id = 1", "postgres")).toBe("quick");
    expect(writeTarget("INSERT INTO only (a) VALUES (1)", "sqlite")).toBe("only");
    expect(writeTarget("INSERT INTO only (a) VALUES (1)")).toBe("only");
    expect(writeTarget("UPDATE db..t SET a = 1 WHERE id = 1", "mssql")).toBe("db..t");
    // not known: every way of reading quotes
    expect(writeTarget("UPDATE [dbo].[t] SET a = 1 WHERE id = 1")).toBe("[dbo].[t]");
    expect(writeTarget("UPDATE `t` SET a = 1 WHERE id = 1")).toBe("`t`");
  });
  it("is undefined for what is not a write, or names nothing", () => {
    expect(writeTarget("SELECT 1")).toBeUndefined();
    expect(writeTarget("INSERT INTO")).toBeUndefined();
    expect(writeTarget("")).toBeUndefined();
  });
});

describe("insertsOneRow: when an INSERT's -- expect: is 1 without saying", () => {
  it("one row of VALUES, DEFAULT VALUES, MySQL's SET", () => {
    expect(insertsOneRow("INSERT INTO t (a, b) VALUES (:a, (SELECT MAX(x) FROM u))")).toBe(true);
    expect(insertsOneRow("INSERT INTO t DEFAULT VALUES")).toBe(true);
    expect(insertsOneRow("INSERT INTO t SET a = 1, b = 2", "mysql")).toBe(true);
    expect(insertsOneRow("INSERT INTO t (a, b) VALUES (1, 2) RETURNING a, b", "postgres")).toBe(true);
  });
  it("not several rows, a SELECT, ON CONFLICT, ON DUPLICATE KEY, OR IGNORE, IGNORE", () => {
    expect(insertsOneRow("INSERT INTO t (a) VALUES (1), (2)")).toBe(false);
    expect(insertsOneRow("INSERT INTO t (a) SELECT a FROM u")).toBe(false);
    expect(insertsOneRow("INSERT INTO t (a) VALUES (1) ON CONFLICT DO NOTHING", "postgres")).toBe(false);
    expect(insertsOneRow("INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE a = 1", "mysql")).toBe(false);
    expect(insertsOneRow("INSERT OR IGNORE INTO t (a) VALUES (1)", "sqlite")).toBe(false);
    expect(insertsOneRow("INSERT IGNORE INTO t (a) VALUES (1)", "mysql")).toBe(false);
  });
});

describe("parseAction", () => {
  const head = "-- param: id integer hidden\n-- roles: 営業\n";
  it("reads the lines at the top: description, parameters with max and min, roles, expect, log, connection", () => {
    const a = parseAction(
      "visit_result",
      [
        "-- 訪問の結果を入れる。",
        "-- connection: erp",
        "-- param: id integer hidden",
        "-- param: note text label=メモ optional max=400 min=2",
        "-- param: amount number min=0 max=1e6",
        "-- param: at datetime min=2026-01-01 max=2026-12-31T23:59",
        "-- roles: 営業, 営業課長",
        "-- expect: 0-1",
        "-- log: no-values",
        "UPDATE visits SET note = :note, amount = :amount, at = :at, by = :user.id WHERE id = :id AND section = :user.Section;",
      ].join("\n"),
    );
    expect(a).toEqual({
      name: "visit_result",
      description: "訪問の結果を入れる。",
      connection: "erp",
      sql: "UPDATE visits SET note = :note, amount = :amount, at = :at, by = :user.id WHERE id = :id AND section = :user.Section",
      kind: "update",
      params: ["note", "amount", "at", "id"],
      user: ["id", "section"],
      roles: ["営業", "営業課長"],
      expect: { min: 0, max: 1, text: "0-1" },
      logValues: false,
      parameters: [
        { name: "id", type: "integer", hidden: true },
        { name: "note", type: "text", label: "メモ", optional: true, max: "400", min: "2" },
        { name: "amount", type: "number", max: "1e6", min: "0" },
        { name: "at", type: "datetime", max: "2026-12-31 23:59:00", min: "2026-01-01 00:00:00" },
      ],
    });
    expect(parseAction("x", `${head}-- expect: 1+\nUPDATE t SET a = 1 WHERE id = :id`).expect).toEqual({ min: 1, max: Infinity, text: "1+" });
    expect(parseAction("x", `${head}-- expect: any\nDELETE FROM t WHERE id = :id`).expect).toEqual({ min: 0, max: Infinity, text: "any" });
    expect(parseAction("x", "-- roles: *\nINSERT INTO t (a) VALUES (:user.id)")).toMatchObject({ roles: ["*"], expect: { min: 1, max: 1, text: "1" }, logValues: true, params: [] });
    expect(parseAction("x", "-- param: id integer\n-- roles: *\nCALL close_visit(:id)", "postgres")).not.toHaveProperty("expect");
  });

  it("says what is wrong, with the file and the line", () => {
    const err = (text: string, dialect?: "sqlite" | "postgres" | "mssql") => {
      try {
        parseAction("x", text, dialect);
      } catch (e) {
        expect((e as { status: number }).status).toBe(500);
        return (e as Error).message;
      }
      throw new Error("no error");
    };
    expect(err("UPDATE t SET a = :a WHERE id = 1")).toMatch(/^actions\/x\.sql: パラメーター :a の型がありません。書き戻しでは、SQL のパラメーターごとに -- param: a text のように型を書きます$/);
    expect(err("-- param: a text\nUPDATE t SET a = :a WHERE id = 1")).toMatch(/-- roles: がありません。.*-- roles: \* とわざと書きます/);
    expect(err("-- roles: *, 営業\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = 1")).toMatch(/\* （ログインした人すべて）は、ほかの役割と一緒には書けません/);
    expect(err(`${head}UPDATE t SET a = 1 WHERE id = :id`)).toMatch(/-- expect: がありません/);
    expect(err(`${head}INSERT INTO t SELECT * FROM u WHERE id = :id`)).toMatch(/-- expect: がありません.*INSERT … SELECT/);
    expect(err(`${head}-- expect: 1\nCALL p(:id)`, "postgres")).toMatch(/CALL には -- expect: を書けません/);
    expect(err(`${head}-- expect: some\nUPDATE t SET a = 1 WHERE id = :id`)).toMatch(/（3 行目）: -- expect: には、変わるはずの行の数を 1、0-1、1\+、any のように書きます（some が書いてあります）/);
    expect(err(`${head}-- expect: 1\n-- expect: 2\nUPDATE t SET a = 1 WHERE id = :id`)).toMatch(/（4 行目）: -- expect: が 2 つあります（3 行目にも）/);
    expect(err(`${head}-- expct: 1\nUPDATE t SET a = 1 WHERE id = :id`)).toMatch(/-- expct: は -- expect: の書き間違いではありませんか/);
    expect(err(`${head}-- ｅｘｐｅｃｔ: 1\nUPDATE t SET a = 1 WHERE id = :id`)).toMatch(/半角の英字と : で書いてください/);
    expect(err(`${head}-- log: values\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id`)).toMatch(/-- log: に書けるのは no-values だけです/);
    expect(err(`${head}-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id\n-- log: no-values`)).toMatch(/（5 行目）: -- log: は、ファイルの先頭から続く -- のコメントの中に/);
    expect(err(`${head}-- snapshot: 06:00\nINSERT INTO t VALUES (:id)`)).toMatch(/-- snapshot: は書き戻しの SQL には書けません/);
    expect(err(`${head}-- key: id\nINSERT INTO t VALUES (:id)`)).toMatch(/-- key: は書き戻しの SQL には書けません/);
    expect(err("-- access: all\n-- roles: *\nINSERT INTO t VALUES (1)")).toMatch(/-- access: は書き戻しの SQL には書けません（だれが書けるかは -- roles: で決めます）/);
    expect(err("-- param: user text\n-- roles: *\nINSERT INTO t VALUES (:user)")).toMatch(/書き戻しでは :user は使えません。ログインした人の ID なら :user.id と書きます/);
    expect(err("-- param: ids integer[]\n-- roles: *\n-- expect: any\nDELETE FROM t WHERE id = :ids")).toMatch(/:ids は複数の値（integer\[\]）なので、IN \(:ids\) の形でだけ使えます/);
    expect(err("-- roles: *\nUPDATE t SET a = 1; UPDATE t SET b = 2")).toMatch(/1 つのファイルに書ける文は 1 つだけです（2 個あります）/);
    expect(err("-- roles: *\n-- nothing")).toMatch(/書き込む文がありません/);
    expect(err("-- roles: *\nSELECT 1")).toMatch(/INSERT・UPDATE・DELETE・MERGE・CALL（SQL Server は EXEC）で始まる文だけ使えます（SELECT で始まっています）/);
    expect(err("-- roles: *\nMERGE INTO t USING s ON 1 = 1 WHEN MATCHED THEN DELETE", "sqlite")).toMatch(/MERGE はこのデータベースにはありません/);
    expect(err("-- role: *\nINSERT INTO t VALUES (1)")).toMatch(/-- role: は -- roles: の書き間違い/);
  });

  it("max and min: how each type reads them", () => {
    const err = (line: string) => {
      try {
        parseAction("x", `-- param: ${line}\n-- roles: *\nINSERT INTO t VALUES (:a)`);
      } catch (e) {
        return (e as Error).message;
      }
      throw new Error("no error");
    };
    expect(err("a text max=0")).toMatch(/max=0 は読めません。文字の数（1 から 50,000 まで）を書いてください/);
    expect(err("a text max=50001")).toMatch(/max=50001 は読めません/);
    expect(err("a integer max=1.5")).toMatch(/max=1\.5 は読めません。integer の値を書いてください/);
    expect(err("a date min=today")).toMatch(/min=today は読めません。2024-04-01 の形の日付を書いてください/);
    expect(err("a boolean max=1")).toMatch(/boolean のパラメーターには max を付けられません/);
    expect(err("a integer min=10 max=5")).toMatch(/min=10 が max=5 より大きくなっています/);
    expect(err("a integer max=5 default=6")).toMatch(/default=6 が max=5 より大きくなっています/);
    expect(err("a text max=3 default=abcd")).toMatch(/default=abcd が max=3 より大きくなっています/);
    // only actions take them: a dataset's line is as it always was
    expect(() => parseAction("x", "-- param: a text max=3\n-- roles: *\nINSERT INTO t VALUES (:a)")).not.toThrow();
  });
});

describe("actionValues", () => {
  it("fills an optional value left out with null, and checks the rest", () => {
    const b = parseAction("x", "-- param: n integer min=1 max=10\n-- param: memo text optional max=5 min=2\n-- roles: *\nINSERT INTO t VALUES (:n, :memo)");
    expect(actionValues(b, { N: 3 }).values).toEqual({ n: 3, memo: null });
    expect(() => actionValues(b, { n: 0 })).toThrow(/n は 1 以上にしてください（0 が来ました）/);
    expect(() => actionValues(b, { n: 11 })).toThrow(/n は 10 以下にしてください/);
    expect(() => actionValues(b, { n: 1, memo: "a" })).toThrow(/memo は 2 文字以上にしてください/);
    expect(() => actionValues(b, { n: 1, memo: "abcdef" })).toThrow(/memo の文字が長すぎます（5 文字まで）/);
    // optional text may be empty (nothing entered: NULL), whatever its min
    expect(actionValues(b, { n: 1, memo: "" }).values.memo).toBeNull();
    expect(actionValues(b, { n: 1, memo: "　" }).checked.get("memo")).toBeNull();
    expect(() => actionValues(b, { n: 1, N: 2 })).toThrow(/N が 2 回あります/);
    expect(() => actionValues(b, { n: 1, "user.id": "x" })).toThrow(/user\.id は渡せません/);
  });

  it("an empty field of a number, a date or a yes/no: null when optional, asked for otherwise", () => {
    const b = parseAction("x", "-- param: n integer\n-- param: on date optional\n-- param: ok boolean optional\n-- roles: *\nINSERT INTO t VALUES (:n, :on, :ok)");
    expect(actionValues(b, { n: 1, on: "", ok: " " }).values).toEqual({ n: 1, on: null, ok: null });
    expect(() => actionValues(b, { n: "" })).toThrow(/n に値を入れてください/);
    // the parameter is named, apart from the message that quotes the value (a record without values)
    expect(() => actionValues(b, { n: 1, on: "12/7" })).toThrow(expect.objectContaining({ param: "on", status: 400 }));
  });

  it("datetime max and min: the same time written with or without a fraction", () => {
    const b = parseAction("x", "-- param: at datetime min=2026-01-01T09:00 max=2026-12-31T23:59\n-- roles: *\nINSERT INTO t VALUES (:at)");
    expect(actionValues(b, { at: "2026-12-31T23:59:00.000" }).values.at).toBe("2026-12-31T23:59:00.000");
    expect(actionValues(b, { at: "2026-01-01 09:00:00.000000" }).values.at).toBeDefined();
    expect(() => actionValues(b, { at: "2026-12-31T23:59:00.001" })).toThrow(/2026-12-31 23:59:00 以前/);
    expect(() => actionValues(b, { at: "2026-01-01T08:59:59.999" })).toThrow(/以降/);
  });
});

describe("crossSiteProblem", () => {
  const h = (headers: Record<string, string>) => (name: string) => headers[name];
  it("the browser's Sec-Fetch-Site first, then Origin against the Host; neither: not a page on another site", () => {
    expect(crossSiteProblem(h({ "sec-fetch-site": "same-origin", origin: "https://x.example" }), "proxy.local:8080")).toBeUndefined();
    expect(crossSiteProblem(h({ "sec-fetch-site": "same-site" }), "a.example")).toMatch(/Sec-Fetch-Site: same-site/);
    expect(crossSiteProblem(h({ "sec-fetch-site": "none" }), "a.example")).toBeDefined();
    expect(crossSiteProblem(h({ origin: "https://Reports.example" }), "reports.example")).toBeUndefined();
    expect(crossSiteProblem(h({ origin: "https://reports.example" }), "reports.example:443")).toBeUndefined();
    expect(crossSiteProblem(h({ origin: "http://localhost:5173" }), "localhost:5173")).toBeUndefined();
    expect(crossSiteProblem(h({ origin: "http://localhost:5174" }), "localhost:5173")).toBeDefined();
    expect(crossSiteProblem(h({ origin: "null" }), "localhost")).toBeDefined();
    expect(crossSiteProblem(h({}), "localhost")).toBeUndefined();
    expect(crossSiteProblem(h({ origin: "https://portal.example", "sec-fetch-site": "cross-site" }), "reports.example", new Set(["https://portal.example"]))).toBeUndefined();
  });
});

describe("write-back without actions", () => {
  it("api/schema has no actions; api/action is 404; actions: false closes it whatever the files say", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-noactions-"));
    const api = createApiHandler({ dir, env: {} });
    const schema = await (await api.fetch(new Request("http://localhost/api/schema")))!.json();
    expect(schema).not.toHaveProperty("actions");
    const res = await api.fetch(new Request("http://localhost/api/action", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), { user: { id: "a" } });
    expect(res!.status).toBe(404);
    await api.close();
  });
});

/** A SQLite file with the tables the cases write to. */
function sqliteDatabase(): WriteDatabase {
  const dir = mkdtempSync(path.join(tmpdir(), "devbi-wdb-"));
  const file = path.join(dir, "work.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE wb_visits (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, result TEXT, note TEXT, status TEXT NOT NULL,
             version INTEGER NOT NULL CHECK (version >= 0), updated_by TEXT, visit_on DATE);
           CREATE TABLE wb_results (code TEXT PRIMARY KEY);`);
  return {
    dialect: "sqlite",
    read: `sqlite:${file}`,
    write: `sqlite:${file}`,
    async exec(sql) {
      db.exec(sql);
    },
    async rows(sql) {
      return (db.prepare(sql).all() as Record<string, unknown>[]).map((r) => Object.values(r).map((v) => (typeof v === "bigint" ? Number(v) : v)));
    },
    raising: ["CREATE TRIGGER IF NOT EXISTS wb_ng BEFORE INSERT ON wb_visits WHEN NEW.note = 'ng' BEGIN SELECT RAISE(ABORT, 'この日はもう予約があります'); END"],
    async close() {
      db.close();
    },
  };
}

writeBackTests("write-back on SQLite", async () => sqliteDatabase());

describe("SQLite: another connection's lock", () => {
  it("is waited for between other requests (the server does not stop), then the write is kept; too long: WriteBusy (503)", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "devbi-lock-")), "work.sqlite");
    const holder = new DatabaseSync(file);
    holder.exec("CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1)");
    const conn = await connectWrite(`sqlite:${file}`, undefined, { lockWaitMs: 1000 });
    try {
      holder.exec("BEGIN IMMEDIATE");
      setTimeout(() => holder.exec("COMMIT"), 600);
      const ticks: number[] = [Date.now()];
      const timer = setInterval(() => ticks.push(Date.now()), 5);
      const done = await conn.write("UPDATE t SET a = 2 WHERE 1 = 1", []);
      clearInterval(timer);
      expect(done).toEqual({ rows: 1, committed: true });
      expect(ticks.length).toBeGreaterThan(20);
      expect(Math.max(...ticks.slice(1).map((t, i) => t - ticks[i]!))).toBeLessThan(300);
      // held past the wait: nothing written
      holder.exec("BEGIN IMMEDIATE");
      await expect(conn.write("UPDATE t SET a = 3 WHERE 1 = 1", [])).rejects.toBeInstanceOf(WriteBusy);
      holder.exec("ROLLBACK");
      expect(holder.prepare("SELECT a FROM t").get()).toEqual({ a: 2 });
      // one at a time on the connection, in order
      const both = await Promise.all([conn.write("UPDATE t SET a = a * 10 WHERE 1 = 1", []), conn.write("UPDATE t SET a = a + 1 WHERE 1 = 1", [])]);
      expect(both.map((r) => r.committed)).toEqual([true, true]);
      expect(holder.prepare("SELECT a FROM t").get()).toEqual({ a: 21 });
    } finally {
      await conn.close();
      holder.close();
    }
  });
});

// A PostgreSQL to write test tables into, e.g. postgres://postgres@127.0.0.1:5432/postgres (CI's service container).
const pgUrl = process.env.DEVBI_TEST_PG;
describe.skipIf(!pgUrl)("PostgreSQL", () => {
  writeBackTests("write-back on PostgreSQL", async () => {
    const { Client } = (await import("pg")).default;
    const client = new Client({ connectionString: pgUrl });
    await client.connect();
    await client.query(`DROP TABLE IF EXISTS wb_visits; DROP TABLE IF EXISTS wb_results; DROP PROCEDURE IF EXISTS wb_close(bigint);
      DROP FUNCTION IF EXISTS wb_ng() CASCADE;
      CREATE TABLE wb_visits (id integer PRIMARY KEY, owner text NOT NULL, result text, note text, status text NOT NULL,
        version integer NOT NULL CHECK (version >= 0), updated_by text, visit_on date);
      CREATE TABLE wb_results (code text PRIMARY KEY);`);
    return {
      dialect: "postgres",
      read: pgUrl!,
      write: pgUrl!,
      async exec(sql) {
        await client.query(sql);
      },
      async rows(sql) {
        return (await client.query({ text: sql, rowMode: "array" })).rows as unknown[][];
      },
      raising: [
        `CREATE OR REPLACE FUNCTION wb_ng() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
           IF NEW.note = 'ng' THEN RAISE EXCEPTION 'この日はもう予約があります'; END IF; RETURN NEW; END $$`,
        "DROP TRIGGER IF EXISTS wb_ng ON wb_visits",
        "CREATE TRIGGER wb_ng BEFORE INSERT ON wb_visits FOR EACH ROW EXECUTE FUNCTION wb_ng()",
      ],
      merge: "MERGE INTO wb_results t USING (SELECT CAST(:code AS text) AS code) s ON t.code = s.code\nWHEN NOT MATCHED THEN INSERT (code) VALUES (s.code)",
      procedure: {
        create: ["CREATE OR REPLACE PROCEDURE wb_close(p_id bigint) LANGUAGE sql AS $$ UPDATE wb_visits SET status = '完了' WHERE id = p_id $$"],
        call: "CALL wb_close(:id)",
      },
      async close() {
        await client.end();
      },
    };
  });

  it("sends one statement only, whatever DevBI's checks read: PostgreSQL refuses a second one", async () => {
    const { Client } = (await import("pg")).default;
    const client = new Client({ connectionString: pgUrl });
    await client.connect();
    const conn = await connectWrite(pgUrl!);
    try {
      await client.query("DROP TABLE IF EXISTS wb_victim; CREATE TABLE wb_victim (a integer); INSERT INTO wb_victim VALUES (1)");
      // no parameters: pg would send it the simple way, where PostgreSQL runs several statements
      await expect(conn.write("UPDATE wb_victim SET a = 2 WHERE 1 = 1; DROP TABLE wb_victim", [])).rejects.toThrow(/multiple commands/);
      expect((await client.query("SELECT a FROM wb_victim")).rows).toEqual([{ a: 1 }]);
      expect(await conn.write("UPDATE wb_victim SET a = 3 WHERE 1 = 1", [])).toEqual({ rows: 1, committed: true });
    } finally {
      await client.query("DROP TABLE IF EXISTS wb_victim");
      await client.end();
      await conn.close();
    }
  });
});

describe("a values= dataset's file that cannot be read", () => {
  it("is the server's mistake (500), not the request's", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-wvalues-"));
    const file = path.join(dir, "w.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE t (a TEXT)");
    db.close();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.join(dir, "actions"));
    mkdirSync(path.join(dir, "api"));
    writeFileSync(path.join(dir, "actions", "a.sql"), "-- param: a text values=missing\n-- roles: *\nINSERT INTO t (a) VALUES (:a)");
    const api = createApiHandler({ dir, env: { DEVBI_DB: `sqlite:${file}`, DEVBI_WRITE_DB: `sqlite:${file}` }, actionLog: () => undefined });
    await expect(api.action("a", { a: "x" }, { user: { id: "u" } })).rejects.toMatchObject({ status: 500, message: "actions/a.sql: values= の候補を読めません（API の SQL missing はありません（api/missing.sql））" });
    await api.close();
  });
});

describe("write-back through devbi-serve", () => {
  it("the user from the header of the server in front; Host and Origin as the browser sends them over HTTP", async () => {
    const { serve } = await import("../src/index.js");
    const { mkdirSync } = await import("node:fs");
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-wserve-"));
    for (const d of ["api", "actions", "db", "dist"]) mkdirSync(path.join(dir, d));
    const db = new DatabaseSync(path.join(dir, "db", "work.sqlite"));
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, by TEXT)");
    db.close();
    writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>t</title>");
    writeFileSync(path.join(dir, "api", "notes.sql"), "-- access: all\nSELECT id, body, by FROM notes");
    writeFileSync(path.join(dir, "actions", "note.sql"), "-- param: body text max=20\n-- roles: *\nINSERT INTO notes (body, by) VALUES (:body, :user.id)");
    const records: unknown[] = [];
    const running = await serve({
      dir,
      port: 0,
      env: { DEVBI_DB: "sqlite:db/work.sqlite", DEVBI_WRITE_DB: "sqlite:db/work.sqlite" },
      userHeader: "X-DevBI-User",
      actionLog: (e) => records.push(e),
    });
    try {
      const post = (headers: Record<string, string>) =>
        fetch(new URL("api/action", running.url), { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ name: "note", params: { body: "こんにちは" } }) });
      const own = new URL(running.url).host;
      expect((await post({ "X-DevBI-User": "sato", Origin: `http://${own}` })).status).toBe(200);
      expect((await post({ "X-DevBI-User": "sato", Origin: "http://evil.example" })).status).toBe(403);
      expect((await post({ Origin: `http://${own}` })).status).toBe(401);
      const check = new DatabaseSync(path.join(dir, "db", "work.sqlite"), { readOnly: true });
      expect(check.prepare("SELECT body, by FROM notes").all().map((r) => ({ ...r }))).toEqual([{ body: "こんにちは", by: "sato" }]);
      check.close();
      expect(records).toHaveLength(3);
    } finally {
      await running.close();
    }
  });
});

describe("write-back and row-level mode", () => {
  it("actions' :user. and -- roles: do not put the reads in row-level mode, nor warn that users come without it", async () => {
    const { mkdirSync } = await import("node:fs");
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-wmode-"));
    for (const d of ["api", "actions"]) mkdirSync(path.join(dir, d));
    const file = path.join(dir, "w.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE t (a TEXT)");
    db.close();
    writeFileSync(path.join(dir, "api", "t.sql"), "SELECT a FROM t");
    writeFileSync(path.join(dir, "actions", "a.sql"), "-- param: a text\n-- roles: 営業\nINSERT INTO t (a) VALUES (:user.id || :a)");
    const lines: string[] = [];
    const api = createApiHandler({ dir, env: { DEVBI_DB: `sqlite:${file}`, DEVBI_WRITE_DB: `sqlite:${file}` }, log: (l) => lines.push(l) });
    const read = (user?: { id: string }) => api.fetch(new Request("http://localhost/api/query", { method: "POST", headers: { "content-type": "application/json" }, body: '{"name":"t"}' }), user ? { user } : {});
    expect((await read())!.status).toBe(200);
    expect((await read({ id: "sato" }))!.status).toBe(200);
    expect(await api.action("a", { a: "!" }, { user: { id: "sato", roles: ["営業"] } })).toEqual({ rows: 1 });
    expect(lines.some((l) => l.includes("行レベルのモードになっていません"))).toBe(false);
    // the record goes to the log when the host gives no actionLog
    expect(lines.some((l) => l.startsWith('書き戻し {"at":') && l.includes('"user":"sato","action":"a","params":{"a":"!"},"rows":1,"status":200'))).toBe(true);
    await api.close();
  });
});
