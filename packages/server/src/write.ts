/**
 * Connections that write (docs/design/write-back.md 9 章): opened apart from the read-only ones, from
 * DEVBI_WRITE_DB… URLs, to run one action's statement in a transaction that is committed only when the number of rows
 * it changed is the one expected.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { dialectOf } from "./connect.js";
import { loadDriver, type Dialect } from "./result.js";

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
  close(): Promise<void>;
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

/** Another writer held the database longer than a write waits for it (SQLite's lock): 503, nothing was written. */
export class WriteBusy extends Error {
  readonly status = 503;
  constructor() {
    super("ほかの書き込みが終わらないので、書けませんでした。少し待ってから、もう一度してください");
    this.name = "WriteBusy";
  }
}

const SAME_KEY = "同じものがもうあります";
const NO_RELATED = "関係するデータがありません";
const CHECK = "値がデータベースの決まりに合いません";

/** The databases write-back writes to now (SQL Server, Oracle and MySQL come later). */
const WRITABLE: readonly Dialect[] = ["sqlite", "postgres"];

/** Why write-back cannot write to a database of this kind yet, or undefined when it can (or the kind is not known). */
export function writeDialectProblem(dialect: Dialect | undefined): string | undefined {
  if (!dialect || WRITABLE.includes(dialect)) return undefined;
  return `書き戻しは、今は SQLite と PostgreSQL に書けます（${dialect} はまだです）`;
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
    case "oracle:":
    case "mysql:":
    case "mariadb:":
      throw new Error(writeDialectProblem(dialectOf(connection)) ?? `書き戻しは、今は SQLite と PostgreSQL に書けます（${url.protocol.slice(0, -1)} はまだです）`);
    default:
      throw new Error(`この接続先は使えません: ${url.protocol}（sqlite:、postgres: で書いてください）`);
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
    async close() {
      await pool.end();
    },
  };
}
