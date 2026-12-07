/**
 * Connections that write (docs/design/write-back.md 9 章): opened apart from the read-only ones, from
 * DEVBI_WRITE_DB… URLs, to run one action's statement in a transaction that is committed only when the number of rows
 * it changed is the one expected.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { bindMssql, mssqlConfig } from "./mssql.js";
import { openMysqlPool, threadIdOf } from "./mysql.js";
import { openOraclePool } from "./oracle.js";
import { loadDriver, timeoutMessage, type Dialect } from "./result.js";
import { tokens, type WriteKind } from "./sqltext.js";

export interface WriteOptions {
  /** Give up after this long (the database stops the statement where it can). */
  timeoutMs?: number;
  /**
   * Whether to commit, given the rows the statement changed (undefined: the database does not say, as for CALL).
   * False: rolled back.
   */
  accept?: (rows: number | undefined) => boolean;
}

export interface WriteResult {
  /** The rows the statement changed. Undefined: the database does not say (CALL). */
  rows: number | undefined;
  /** Committed (true), or rolled back because `accept` said no (false). */
  committed: boolean;
}

/** A connection that writes to one database. */
export interface WriteConnection {
  dialect: Dialect;
  /** Run one statement (its parameters already in the database's placeholder style) in a transaction of its own. */
  write(sql: string, params: unknown[], options?: WriteOptions): Promise<WriteResult>;
  /**
   * Have the database read one statement (its parameters in the database's placeholder style, with values of their
   * types) without running it: its tables, columns and procedures must be there (devbi-check). Throws what the
   * database says, or WriteUnreachable when it cannot be reached. False: this database cannot read this kind of
   * statement without running it (PostgreSQL's CALL).
   */
  prepare(sql: string, params: unknown[], options?: PrepareOptions): Promise<boolean>;
  close(): Promise<void>;
}

export interface PrepareOptions {
  /** What the statement does (`call`: PostgreSQL cannot prepare it). */
  kind?: WriteKind;
  /** Give up after this long (reading the statement can wait for a lock on a table). */
  timeoutMs?: number;
}

/**
 * The database refused the values, on purpose (docs/design/write-back.md 5.5): an error the SQL raised itself
 * (`RAISE EXCEPTION`, a trigger's `RAISE(ABORT, …)`), or a rule of the table (the same key twice, a missing related
 * row, a CHECK). Its message is for the person who entered the values: 422.
 */
export class ActionRefused extends Error {
  readonly status = 422;
  constructor(
    message: string,
    /** What the database said, for the server's log (a rule's message names tables and columns). */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ActionRefused";
  }
}

/** `prepare` could not reach the database (no connection), as opposed to the database refusing the statement. */
export class WriteUnreachable extends Error {
  constructor(cause: unknown) {
    super((cause as Error)?.message ?? String(cause), { cause });
    this.name = "WriteUnreachable";
  }
}

/** A connection for `prepare`, or WriteUnreachable. */
const reach = <T>(getting: Promise<T>): Promise<T> =>
  getting.catch((e: unknown) => {
    throw new WriteUnreachable(e);
  });

/** Another writer held the database longer than a write waits for it (SQLite's lock): 503, nothing was written. */
export class WriteBusy extends Error {
  readonly status = 503;
  constructor() {
    super("ほかの書き込みが終わらないので、書けませんでした。少し待ってから、もう一度してください");
    this.name = "WriteBusy";
  }
}

const SAME_KEY = "同じものがもうあります";
// a foreign key, both ways: a row that names one that is not there, or one that others still name
const NO_RELATED = "関係するデータと合いません（ないものを指しているか、ほかのデータから使われています）";
const CHECK = "値がデータベースの決まりに合いません";

/** The databases write-back writes to: all that DevBI reads. */
const WRITABLE: readonly Dialect[] = ["sqlite", "postgres", "mssql", "oracle", "mysql"];

/** Why write-back cannot write to a database of this kind, or undefined when it can (or the kind is not known). */
export function writeDialectProblem(dialect: Dialect | undefined): string | undefined {
  if (!dialect || WRITABLE.includes(dialect)) return undefined;
  return `書き戻しは、このデータベース（${dialect}）には書けません`;
}

/**
 * Open a connection that writes, from a URL as `connect` reads them (`sqlite:db/work.sqlite`, `postgres://…`). A
 * relative SQLite path is read from `baseDir`; the file must be there (it is never made). `lockWaitMs`: how long a SQLite
 * write waits for another connection to let go of the database (5 s), then WriteBusy.
 */
export async function connectWrite(connection: string, baseDir = process.cwd(), options: { lockWaitMs?: number } = {}): Promise<WriteConnection> {
  if (connection.startsWith("sqlite:")) {
    const file = path.resolve(baseDir, connection.slice("sqlite:".length).replace(/^\/\//, ""));
    return connectSqliteWrite(file, options.lockWaitMs ?? SQLITE_LOCK_WAIT_MS);
  }
  let url: URL;
  try {
    url = new URL(connection);
  } catch {
    throw new Error("書き込み用の接続先の URL を読めません（例: postgres://user:pass@host:5432/db、sqlite:db/work.sqlite）");
  }
  switch (url.protocol) {
    case "postgres:":
    case "postgresql:":
      return connectPostgresWrite(url);
    case "mssql:":
    case "sqlserver:":
      return connectMssqlWrite(url);
    case "oracle:":
      return connectOracleWrite(url);
    case "mysql:":
    case "mariadb:":
      return connectMysqlWrite(url);
    default:
      throw new Error(`この接続先は使えません: ${url.protocol}（sqlite:、postgres:、mssql:、oracle:、mysql:、mariadb: で書いてください）`);
  }
}

/** SQLite's extended result codes for the rules of a table, and a trigger's RAISE. */
function sqliteRefusal(e: unknown): unknown {
  const code = (e as { errcode?: unknown }).errcode;
  const message = (e as Error).message;
  switch (code) {
    case 1811: // SQLITE_CONSTRAINT_TRIGGER: RAISE(ABORT | FAIL | ROLLBACK, 'message')
      return new ActionRefused(message, message);
    case 1555: // PRIMARYKEY
    case 2067: // UNIQUE
      return new ActionRefused(SAME_KEY, message);
    case 787: // FOREIGNKEY
      return new ActionRefused(NO_RELATED, message);
    case 275: // CHECK
      return new ActionRefused(CHECK, message);
    default:
      return e;
  }
}

/** SQLITE_BUSY and SQLITE_LOCKED, with their extended codes: another connection holds the lock. */
const sqliteBusy = (e: unknown) => {
  const code = (e as { errcode?: unknown }).errcode;
  return typeof code === "number" && ((code & 0xff) === 5 || (code & 0xff) === 6);
};

/** How long a SQLite write waits for another writer (another process) to let go of the database. */
const SQLITE_LOCK_WAIT_MS = 5000;

async function connectSqliteWrite(file: string, lockWaitMs: number): Promise<WriteConnection> {
  // Never made: a wrong path would otherwise give an empty database and "no such table".
  if (!existsSync(file)) throw new Error(`SQLite のファイルがありません: ${file}`);
  const { DatabaseSync } = await import("node:sqlite");
  // Writable; foreign keys are checked (node:sqlite's default). node:sqlite waits for a lock on this thread, stopping
  // every other request: only a moment here, the rest of the wait is in `retry`, between them.
  const db = new DatabaseSync(file, { timeout: 20, enableForeignKeyConstraints: true });
  /** A step again while another process holds the lock, until `until` (then its error). */
  const retry = async (step: () => void, until: number) => {
    for (let pause = 10; ; pause = Math.min(pause * 2, 200)) {
      try {
        return step();
      } catch (e) {
        if (!sqliteBusy(e) || Date.now() + pause > until) throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  };
  const run = async (sql: string, params: unknown[], options: WriteOptions | undefined, until: number): Promise<WriteResult> => {
    try {
      await retry(() => db.exec("BEGIN IMMEDIATE"), until);
    } catch (e) {
      throw sqliteBusy(e) ? new WriteBusy() : e;
    }
    try {
      const changes = Number(db.prepare(sql).run(...(params as never[])).changes);
      if (options?.accept && !options.accept(changes)) {
        db.exec("ROLLBACK");
        return { rows: changes, committed: false };
      }
      // With a rollback journal, the commit waits for readers in other processes to finish.
      await retry(() => db.exec("COMMIT"), until);
      return { rows: changes, committed: true };
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw sqliteBusy(e) ? new WriteBusy() : sqliteRefusal(e);
    }
  };
  // One write at a time on this connection: a transaction stays open while its commit waits.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    dialect: "sqlite",
    write(sql, params, options) {
      const until = Date.now() + lockWaitMs;
      const mine = queue.then(() => run(sql, params, options, until));
      queue = mine.catch(() => undefined);
      return mine;
    },
    async prepare(sql) {
      // Compiled, not run: no such table or column is an error here.
      db.prepare(sql);
      return true;
    },
    async close() {
      db.close();
    },
  };
}

/** PostgreSQL's SQLSTATE codes for an error the SQL raised and the rules of a table. */
function postgresRefusal(e: unknown): unknown {
  const code = (e as { code?: unknown }).code;
  const message = (e as Error).message;
  switch (code) {
    case "P0001": // RAISE EXCEPTION 'message'
      return new ActionRefused(message, message);
    case "23505": // unique_violation
      return new ActionRefused(SAME_KEY, message);
    case "23503": // foreign_key_violation
      return new ActionRefused(NO_RELATED, message);
    case "23514": // check_violation
      return new ActionRefused(CHECK, message);
    default:
      return e;
  }
}

async function connectPostgresWrite(url: URL): Promise<WriteConnection> {
  const pg = await loadDriver<typeof import("pg")>("pg", "PostgreSQL");
  // The extended protocol runs exactly one statement: PostgreSQL refuses a second one, wherever a comment or a quote
  // the checks read otherwise might hide it. pg sends a statement without parameters the simple way unless told.
  const probe = new pg.Query({ text: "", queryMode: "extended" } as import("pg").QueryConfig) as unknown as { requiresPreparation?: () => boolean };
  if (probe.requiresPreparation?.() !== true) throw new Error("PostgreSQL に書き戻すには pg 8.12 以降が要ります。npm install pg@latest で入れ直してください");
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max: 4,
    connectionTimeoutMillis: 15_000,
    // Values as the server's text (nothing is read back but the count).
    types: { getTypeParser: (() => (v: string) => v) as unknown as typeof pg.types.getTypeParser },
  });
  pool.on("error", () => undefined);
  return {
    dialect: "postgres",
    async write(sql, params, options) {
      const client = await pool.connect();
      let broken = false;
      try {
        // Dates in ISO form whatever the database's DateStyle (the parameters go as text and are cast in the SQL).
        const timeout = options?.timeoutMs ? `; SET LOCAL statement_timeout = ${Math.round(options.timeoutMs)}` : "";
        await client.query(`BEGIN; SET LOCAL DateStyle = ISO; SET LOCAL IntervalStyle = postgres${timeout}`);
        const res = await client.query({ text: sql, values: params, queryMode: "extended" } as import("pg").QueryConfig);
        // CALL gives no count (null), whatever the procedure did.
        const rows = res.command === "CALL" || typeof res.rowCount !== "number" ? undefined : res.rowCount;
        if (options?.accept && !options.accept(rows)) {
          await client.query("ROLLBACK");
          return { rows, committed: false };
        }
        await client.query("COMMIT");
        return { rows, committed: true };
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {
          broken = true;
        });
        throw postgresRefusal(e);
      } finally {
        client.release(broken || undefined);
      }
    },
    async prepare(sql, _params, options) {
      // PREPARE reads a statement without running it, but not CALL.
      if (options?.kind === "call") return false;
      const client = await reach(pool.connect());
      let broken = false;
      try {
        await reach(client.query(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${Math.round(options?.timeoutMs ?? 30_000)}`));
        // One statement (the extended protocol, as `write`): PostgreSQL refuses a second one after it.
        await client.query({ text: `PREPARE devbi_check AS ${sql}`, queryMode: "extended" } as import("pg").QueryConfig);
        await client.query("DEALLOCATE devbi_check");
        return true;
      } finally {
        await client.query("ROLLBACK").catch(() => {
          broken = true;
        });
        client.release(broken || undefined);
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/**
 * SQL Server's error numbers for the rules of a table, and errors the SQL raises (THROW, RAISERROR: 50000 and up). The
 * driver throws the last of the errors a statement gave; the first one that says why is kept.
 */
function mssqlRefusal(e: unknown): unknown {
  const all = [...((e as { precedingErrors?: unknown[] }).precedingErrors ?? []), e];
  for (const x of all) {
    const n = (x as { number?: unknown }).number;
    const message = (x as Error).message;
    if (typeof n !== "number") continue;
    if (n >= 50000) return new ActionRefused(message, message);
    if (n === 2627 || n === 2601) return new ActionRefused(SAME_KEY, message);
    // the same number for a foreign key and a CHECK; the words stay in English in every language (a constraint's name
    // may hold one of them too, so the foreign key's are looked for first)
    if (n === 547) return new ActionRefused(/\b(FOREIGN KEY|REFERENCE)\b/.test(message) ? NO_RELATED : /\bCHECK\b/.test(message) ? CHECK : NO_RELATED, message);
  }
  return e;
}

/**
 * How many result sets a SQL Server action may give: one for an OUTPUT clause (outside parentheses), none otherwise, any
 * for EXEC (a procedure's own). More means a second statement ran (`… WHERE id = 1 (SELECT …)`): nothing is committed.
 */
function mssqlResultSets(sql: string): number {
  const top = tokens(sql, "mssql").filter((t) => t.depth === 0);
  if (top[0]?.kind === "word" && (top[0].upper === "EXEC" || top[0].upper === "EXECUTE")) return Infinity;
  return top.some((t, i) => t.kind === "word" && t.upper === "OUTPUT" && top[i - 1]?.text !== ".") ? 1 : 0;
}

async function connectMssqlWrite(url: URL): Promise<WriteConnection> {
  const mssql = await loadDriver<typeof import("mssql")>("mssql", "SQL Server");
  const config = mssqlConfig(url) as { options: Record<string, unknown> };
  // (a readable secondary refuses writes)
  config.options.readOnlyIntent = false;
  const pool = new mssql.ConnectionPool(config as unknown as import("mssql").config);
  pool.on("error", () => undefined);
  await pool.connect();
  return {
    dialect: "mssql",
    async write(sql, params, options) {
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      let timedOut = false;
      let req: import("mssql").Request | undefined;
      const timer = options?.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            req?.cancel();
          }, options.timeoutMs)
        : undefined;
      try {
        // Any error ends the whole transaction (also inside a procedure, and on a time-out); the counts come back.
        await new mssql.Request(tx).batch("SET XACT_ABORT ON; SET NOCOUNT OFF");
        if (timedOut) throw new Error("timed out");
        req = new mssql.Request(tx);
        bindMssql(mssql, req, params);
        // MERGE must end with a ; (on a line of its own: the statement may end in a -- comment)
        const res = await req.query(`${sql}\n;`);
        if (timer) clearTimeout(timer);
        // told to stop: never committed, even when the statement ended first
        if (timedOut) throw new Error("timed out");
        if ((res.recordsets as unknown[]).length > mssqlResultSets(sql)) {
          throw new Error("SQL が、書き込みのほかに結果の行を返しました（; のない 2 つ目の文か、行を返すトリガーがあるかもしれません）。何も書いていません");
        }
        // A trigger's own counts come first: the statement's is the last.
        const rows = res.rowsAffected.length ? res.rowsAffected[res.rowsAffected.length - 1] : undefined;
        if (options?.accept && !options.accept(rows)) {
          await tx.rollback();
          return { rows, committed: false };
        }
        await tx.commit();
        return { rows, committed: true };
      } catch (e) {
        // fails when the server already ended the transaction (XACT_ABORT): nothing is left to undo
        await tx.rollback().catch(() => undefined);
        if (timedOut) throw new Error(timeoutMessage(options!.timeoutMs!));
        throw mssqlRefusal(e);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    async prepare(sql, params, options) {
      // Not run: the server reads the statement (and a procedure that EXEC names) as it would to describe a result.
      const declared = (v: unknown) =>
        typeof v === "boolean" ? "bit" : typeof v === "number" ? (Number.isInteger(v) ? "bigint" : "float") : "nvarchar(4000)";
      const req = new mssql.Request(pool);
      // ended as `write` ends it (MERGE needs its ;)
      req.input("tsql", mssql.NVarChar(mssql.MAX), `${sql}\n;`);
      req.input("params", mssql.NVarChar(mssql.MAX), params.map((v, i) => `@p${i + 1} ${declared(v)}`).join(", ") || null);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        req.cancel();
      }, options?.timeoutMs ?? 30_000);
      try {
        await req.query("EXEC sp_describe_first_result_set @tsql = @tsql, @params = @params, @browse_information_mode = 0");
        return true;
      } catch (e) {
        if (timedOut) throw new Error(timeoutMessage(options?.timeoutMs ?? 30_000));
        if ((e as Error).name === "ConnectionError") throw new WriteUnreachable(e);
        // "every code path results in an error; see previous errors": the one before says which name. Errors 11500 to
        // 11599 only say the result could not be described: a procedure that EXEC names may still be right (one with a
        // temporary table, sp_executesql, or results that differ by branch), as long as nothing else was wrong.
        const all = [...((e as { precedingErrors?: Error[] }).precedingErrors ?? []), e as Error];
        const describing = (x: Error) => {
          const n = (x as { number?: unknown }).number;
          return typeof n === "number" && n >= 11500 && n <= 11599;
        };
        const cause = all.find((x) => !describing(x));
        if (!cause && options?.kind === "exec") return true;
        throw cause ?? all[0];
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      await pool.close();
    },
  };
}

/** Oracle's error numbers: RAISE_APPLICATION_ERROR (-20000 to -20999, its message without the ORA- lines after it), and the rules of a table. */
function oracleRefusal(e: unknown): unknown {
  const n = (e as { errorNum?: unknown }).errorNum;
  const message = (e as Error).message;
  if (typeof n !== "number") return e;
  if (n >= 20000 && n <= 20999) {
    const own = /^ORA-20\d{3}: (.*)$/m.exec(message)?.[1]?.trim();
    return new ActionRefused(own || message, message);
  }
  if (n === 1) return new ActionRefused(SAME_KEY, message);
  if (n === 2291 || n === 2292) return new ActionRefused(NO_RELATED, message);
  if (n === 2290) return new ActionRefused(CHECK, message);
  return e;
}

/** How long an Oracle statement told to stop (break) may take to stop before it is left to finish on its own. */
const ORACLE_BREAK_WAIT_MS = 2000;

/** node-oracledb's errors for a pool that gave no connection in time: all of its connections are in use. */
const ORACLE_POOL_BUSY = /^NJS-0(40|76)\b/;

async function connectOracleWrite(url: URL): Promise<WriteConnection> {
  const { pool } = await openOraclePool(url);
  /** A connection from the pool, waiting at most `waitMs` (the action's time limit): 503 when none is free by then. */
  const take = async (waitMs: number | undefined): Promise<import("oracledb").Connection> => {
    const getting = pool.getConnection();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      if (waitMs) timer = setTimeout(() => resolve("late"), waitMs);
    });
    try {
      const got = await Promise.race([getting, late]);
      if (got === "late") {
        // it goes back to the pool when it comes
        void getting.then((c) => c.close()).catch(() => undefined);
        throw new WriteBusy();
      }
      return got;
    } catch (e) {
      if (ORACLE_POOL_BUSY.test((e as Error).message ?? "")) throw new WriteBusy();
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  return {
    dialect: "oracle",
    async write(sql, params, options) {
      const startedAt = Date.now();
      const conn = await take(options?.timeoutMs);
      // Oracle's SQL has no booleans before 23ai: 1 and 0
      const binds = Object.fromEntries(params.map((v, i) => [`p${i + 1}`, typeof v === "boolean" ? (v ? 1 : 0) : v])) as import("oracledb").BindParameters;
      // A transaction starts with the statement and lasts until commit or rollback (autoCommit is off).
      const running = conn.execute(sql, binds, { autoCommit: false });
      // The time limit (what is left of it after the wait for a connection): break() tells the database to stop
      // (ORA-01013). A statement waiting for another's lock may not hear it (where the break can't go out of band): then
      // it is left to finish, rolled back, and its connection dropped. Once the statement has ended, neither timer acts.
      let settled = false;
      let timedOut = false;
      let left = false;
      let breakTimer: ReturnType<typeof setTimeout> | undefined;
      let leaveTimer: ReturnType<typeof setTimeout> | undefined;
      const leave = new Promise<never>((_, reject) => {
        if (!options?.timeoutMs) return;
        breakTimer = setTimeout(
          () => {
            if (settled) return;
            timedOut = true;
            conn.break().catch(() => undefined);
            leaveTimer = setTimeout(() => {
              if (settled) return;
              left = true;
              reject(new Error(timeoutMessage(options.timeoutMs!)));
            }, ORACLE_BREAK_WAIT_MS);
          },
          Math.max(0, options.timeoutMs - (Date.now() - startedAt)),
        );
      });
      leave.catch(() => undefined);
      const stopTimers = () => {
        settled = true;
        if (breakTimer) clearTimeout(breakTimer);
        if (leaveTimer) clearTimeout(leaveTimer);
      };
      let drop = false;
      try {
        let res: import("oracledb").Result<unknown>;
        try {
          res = await Promise.race([running, leave]);
        } finally {
          stopTimers();
        }
        // told to stop: never committed, even when the statement ended first (the break may still come)
        if (timedOut) throw new Error("timed out");
        const rows = res.rowsAffected;
        if (options?.accept && !options.accept(rows)) {
          await conn.rollback();
          return { rows, committed: false };
        }
        await conn.commit();
        return { rows, committed: true };
      } catch (e) {
        if (left) {
          // never committed: whatever the statement does when it ends is undone, and the connection goes
          void running
            .catch(() => undefined)
            .then(() => conn.rollback())
            .catch(() => undefined)
            .finally(() => conn.close({ drop: true }).catch(() => undefined));
          throw e;
        }
        await conn.rollback().catch(() => {
          drop = true;
        });
        if (timedOut) {
          drop = true;
          throw new Error(timeoutMessage(options!.timeoutMs!));
        }
        throw oracleRefusal(e);
      } finally {
        stopTimers();
        if (!left) await conn.close({ drop: drop || !conn.isHealthy() }).catch(() => undefined);
      }
    },
    async prepare(sql, _params, options) {
      // Parsed by the server, not run (a DML statement's tables and columns are looked up as it is parsed).
      const conn = await reach(take(options?.timeoutMs ?? 30_000));
      try {
        conn.callTimeout = Math.round(options?.timeoutMs ?? 30_000);
        try {
          await conn.getStatementInfo(sql);
        } catch (e) {
          if (/^(DPI-1067|NJS-123|ORA-03156)\b/.test((e as Error).message)) throw new Error(timeoutMessage(options?.timeoutMs ?? 30_000));
          throw e;
        }
        return true;
      } finally {
        // back to the pool without it (`write` stops a statement its own way)
        conn.callTimeout = 0;
        await conn.close({ drop: !conn.isHealthy() }).catch(() => undefined);
      }
    },
    async close() {
      await pool.close(0);
    },
  };
}

/**
 * MySQL's and MariaDB's error numbers: SIGNAL (1644, or SQLSTATE 45000 with its own number), and the rules of a table
 * (MySQL's CHECK is 3819, MariaDB's 4025).
 */
function mysqlRefusal(e: unknown): unknown {
  const n = (e as { errno?: unknown }).errno;
  const message = (e as { sqlMessage?: string }).sqlMessage ?? (e as Error).message;
  if (typeof n !== "number") return e;
  // SIGNAL SQLSTATE '45000' (1644, or the MYSQL_ERRNO it sets)
  if (n === 1644 || (e as { sqlState?: unknown }).sqlState === "45000") return new ActionRefused(message, message);
  if (n === 1062) return new ActionRefused(SAME_KEY, message);
  if (n === 1451 || n === 1452) return new ActionRefused(NO_RELATED, message);
  if (n === 3819 || n === 4025) return new ActionRefused(CHECK, message);
  return e;
}

async function connectMysqlWrite(url: URL): Promise<WriteConnection> {
  const { pool, take, kill } = await openMysqlPool(url);
  return {
    dialect: "mysql",
    async write(sql, params, options) {
      const conn = await take();
      // The time limit: the server stops the statement (KILL QUERY), and the connection is not used again.
      let timedOut = false;
      const threadId = threadIdOf(conn);
      const timer = options?.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            if (threadId !== undefined) kill(threadId).catch(() => undefined);
          }, options.timeoutMs)
        : undefined;
      let reusable = true;
      try {
        await conn.query("START TRANSACTION");
        // One statement: the connection does not take several (multipleStatements is off), and a prepared statement
        // never does. The affected rows count the rows found (FOUND_ROWS), as other databases do: an UPDATE that sets
        // the values a row already has still counts it.
        const [res] = await conn.execute(sql, params as never[]);
        if (timer) clearTimeout(timer);
        // told to stop: never committed, even when the statement ended first (the KILL may still come)
        if (timedOut) throw new Error("timed out");
        const rows = Array.isArray(res) ? undefined : (res as { affectedRows?: number }).affectedRows;
        if (options?.accept && !options.accept(rows)) {
          await conn.query("ROLLBACK");
          return { rows, committed: false };
        }
        await conn.query("COMMIT");
        return { rows, committed: true };
      } catch (e) {
        await conn.query("ROLLBACK").catch(() => {
          reusable = false;
        });
        if (timedOut) {
          reusable = false;
          throw new Error(timeoutMessage(options!.timeoutMs!));
        }
        throw mysqlRefusal(e);
      } finally {
        if (timer) clearTimeout(timer);
        try {
          if (!reusable || timedOut) throw new Error("not reusable");
          // back to the server's settings, and no prepared statements left on it
          await conn.reset();
          await conn.query("SET NAMES utf8mb4");
          conn.release();
        } catch {
          conn.destroy();
        }
      }
    },
    async prepare(sql, _params, options) {
      // Prepared on the server, not run: its tables and columns (and, on MySQL, a CALL's procedure) must be there.
      const conn = await reach(take());
      // Preparing can wait for a lock on a table (lock_wait_timeout is a year): the server stops it after the limit
      // (KILL QUERY, as for `write`), and the connection is not used again.
      let timedOut = false;
      const threadId = threadIdOf(conn);
      const timer = setTimeout(() => {
        timedOut = true;
        if (threadId !== undefined) kill(threadId).catch(() => undefined);
      }, options?.timeoutMs ?? 30_000);
      try {
        await conn.prepare(sql);
        conn.unprepare(sql);
        if (timedOut) throw new Error("timed out");
        return true;
      } catch (e) {
        throw timedOut ? new Error(timeoutMessage(options?.timeoutMs ?? 30_000)) : e;
      } finally {
        clearTimeout(timer);
        if (timedOut) conn.destroy();
        else conn.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}
