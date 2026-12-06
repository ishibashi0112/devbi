// Oracle Database, through node-oracledb (Thin mode, or Thick mode with Oracle Instant Client). Connecting and
// Thick mode come from ashiato's adapter (src/adapters/oracle.ts, MIT, same author).
import { base64, checkColumnNames, loadDriver, localText, QueryAborted, timeoutMessage, utcText, wholeNumber, type ColumnType, type Connection, type DescribedColumn, type QueryOptions, type ResultColumn } from "./result.js";

type OracleDb = typeof import("oracledb");
type Metadata = import("oracledb").Metadata<unknown>;

const q = (id: string) => `"${id.replace(/"/g, '""')}"`;

/**
 * client=thick: node-oracledb Thick mode, through Oracle Instant Client (libDir=its folder, otherwise it is looked
 * for on PATH). Needed for what Thin mode can't do: passwords of the old 10G kind, Native Network Encryption
 * required by the server, Oracle Database 11g.
 */
function useThickMode(oracledb: OracleDb, url: URL): boolean {
  const client = url.searchParams.get("client")?.toLowerCase();
  if (!client || client === "thin") return false;
  if (client !== "thick") throw new Error(`client=${client} は使えません。Oracle Instant Client を使うときは client=thick、使わないときは書きません`);
  const libDir = url.searchParams.get("libDir") ?? undefined;
  try {
    // can be called again with the same folder; Thin mode can't be switched to Thick once it has connected
    oracledb.initOracleClient(libDir ? { libDir } : {});
  } catch (e) {
    throw new Error(`client=thick には Oracle Instant Client が要ります（${libDir ? `${libDir} の中` : "PATH の上、または URL の libDir=<フォルダ>"}）: ${(e as Error).message}`);
  }
  return true;
}

/**
 * A full connect descriptor. Thick mode reads host:port/service through the Instant Client's naming methods, and
 * ORA-12154 follows where sqlnet.ora leaves EZCONNECT out; a descriptor needs none.
 */
function connectDescriptor(host: string, port: string, service: string): string {
  for (const [label, value] of [
    ["ホスト", host],
    ["サービス名", service],
  ] as const) {
    // these would start another part of the descriptor
    if (!value || /[()=\s]/.test(value)) throw new Error(`Oracle の${label}「${value}」が空か、括弧・=・空白を含んでいます`);
  }
  return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))(CONNECT_DATA=(SERVICE_NAME=${service})))`;
}

/** Errors Thin mode gives where Thick mode connects: they say what to add to the URL. */
function thinModeHint(e: unknown): unknown {
  if (!(e instanceof Error) || !/^NJS-(116|138|533)\b/.test(e.message)) return e;
  return new Error(`${e.message}\nこのデータベースには Thin モードでつなげません。URL に client=thick を足してください（Oracle Instant Client が要ります）`);
}

/**
 * The pool of connections for an oracle:// URL (at most 4), each with the session settings DevBI reads and binds
 * with: dates and numbers in ISO form whatever the NLS settings, and ?schema= as the current schema. Connected once,
 * so that a wrong password shows up here.
 */
export async function openOraclePool(url: URL): Promise<{ oracledb: OracleDb; pool: import("oracledb").Pool }> {
  const oracledb = await loadDriver<OracleDb>("oracledb", "Oracle");
  const thick = useThickMode(oracledb, url);
  const service = decodeURIComponent(url.pathname).replace(/^\//, "");
  const schema = url.searchParams.get("schema")?.toUpperCase();
  const pool = await oracledb.createPool({
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    connectString: thick ? connectDescriptor(url.hostname, url.port || "1521", service) : `${url.hostname}:${url.port || 1521}/${service}`,
    poolMin: 0,
    poolMax: 4,
    // checks a connection before use when it was idle, and reconnects after a restart or an idle timeout
    poolPingInterval: 10,
    // Once per new connection: text like '2024-04-01' (a read_api parameter) compared with a DATE reads in ISO form,
    // whatever the server's or client's NLS settings; and names without an owner are ?schema='s tables.
    sessionCallback: (conn: import("oracledb").Connection, _tag: string, done: (e?: Error) => void) => {
      const nls =
        "ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF'" +
        " NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM' NLS_NUMERIC_CHARACTERS = '.,'";
      conn
        .execute(nls)
        .then(() => (schema ? conn.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${q(schema)}`) : undefined))
        .then(
          () => done(),
          (e: Error) => done(e),
        );
    },
  });
  try {
    // connect now, so that a wrong password or a mode that can't connect shows up here
    await (await pool.getConnection()).close();
  } catch (e) {
    await pool.close(0).catch(() => undefined);
    throw thinModeHint(e);
  }
  return { oracledb, pool };
}

/**
 * oracle://user:password@host:1521/serviceName — `?schema=OWNER` reads names without an owner as OWNER's tables;
 * `?client=thick` (and `libDir=`) uses Oracle Instant Client.
 */
export async function connectOracle(url: URL): Promise<Connection> {
  const { oracledb, pool } = await openOraclePool(url);

  // NUMBER as text (the driver's double would round large IDs and long decimals). DATE and TIMESTAMP: Thin mode
  // builds a Date from the stored wall-clock time in the process's time zone (fetched as text, it is that Date's
  // toString()), so its local fields are that time; except an hour that daylight saving skips (one later) and the
  // years 1 to 99 (19xx), which such a Date can't hold. TIMESTAMP WITH (LOCAL) TIME ZONE is a moment: its UTC time,
  // like SQL Server's DATETIMEOFFSET.
  const fetchTypeHandler = (meta: Metadata) => {
    switch (meta.dbType) {
      case oracledb.DB_TYPE_NUMBER:
        return { type: oracledb.STRING };
      case oracledb.DB_TYPE_DATE:
      case oracledb.DB_TYPE_TIMESTAMP:
        return { converter: (d: unknown) => (d instanceof Date ? localText(d) : d) };
      case oracledb.DB_TYPE_TIMESTAMP_TZ:
      case oracledb.DB_TYPE_TIMESTAMP_LTZ:
        return { converter: (d: unknown) => (d instanceof Date ? utcText(d) : d) };
      case oracledb.DB_TYPE_CLOB:
      case oracledb.DB_TYPE_NCLOB:
        return { type: oracledb.STRING };
      case oracledb.DB_TYPE_BLOB:
        return { type: oracledb.BUFFER };
      default:
        return undefined;
    }
  };

  const typeOf = (m: Metadata, values: unknown[]): ColumnType => {
    switch (m.dbType) {
      case oracledb.DB_TYPE_NUMBER: {
        // NUMBER(10) and NUMBER(10,0) hold whole numbers; NUMBER and expressions (SUM(…)) go by their values
        if (m.scale === 0 && (m.precision ?? 0) > 0) return "int";
        if ((m.scale ?? 0) > 0) return "float";
        return values.some((v) => v !== null) && values.every((v) => v === null || (typeof v === "string" && /^-?\d+$/.test(v))) ? "int" : "float";
      }
      case oracledb.DB_TYPE_BINARY_FLOAT:
      case oracledb.DB_TYPE_BINARY_DOUBLE:
        return "float";
      case oracledb.DB_TYPE_BOOLEAN:
        return "bool";
      case oracledb.DB_TYPE_DATE:
        // Oracle's DATE has a time: a date when no value has one (so a column of order dates stays dates)
        return values.every((v) => v === null || (typeof v === "string" && v.endsWith(" 00:00:00"))) ? "date" : "timestamp";
      case oracledb.DB_TYPE_TIMESTAMP:
      case oracledb.DB_TYPE_TIMESTAMP_TZ:
      case oracledb.DB_TYPE_TIMESTAMP_LTZ:
        return "timestamp";
      default:
        return "string";
    }
  };
  /** The type before any value: a NUMBER without digits and an expression only by their values; a DATE as a date. */
  const describedType = (m: Metadata): ColumnType | undefined => {
    // NUMBER without digits (COUNT(*), SUM(…), a NUMBER column): `query` makes it int or float by its values.
    if (m.dbType === oracledb.DB_TYPE_NUMBER) return m.scale === 0 && (m.precision ?? 0) > 0 ? "int" : "float";
    if (m.dbType === oracledb.DB_TYPE_DATE) return "date";
    return typeOf(m, []);
  };
  const valueOf = (v: unknown, type: ColumnType): unknown => {
    if (v === null || v === undefined) return null;
    switch (type) {
      case "int":
        return typeof v === "string" ? wholeNumber(v) : v;
      case "float":
        return typeof v === "string" ? Number(v) : v;
      case "date":
        return String(v).slice(0, 10);
      case "string":
        if (v instanceof Uint8Array) return base64(v);
        return typeof v === "object" ? JSON.stringify(v) : String(v);
      default:
        return v;
    }
  };

  const run = async (sql: string, params: unknown[], options: QueryOptions) => {
    if (options.signal?.aborted) throw new QueryAborted();
    const conn = await pool.getConnection();
    // The request went away: break() stops the statement, and the connection is dropped after.
    let aborted = false;
    const abort = () => {
      aborted = true;
      conn.break().catch(() => undefined);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    // The time limit is for the whole query, its fetches too: then break() tells the database to stop (ORA-01013). The
    // driver's callTimeout, a little later, is for a server that doesn't answer.
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          conn.break().catch(() => undefined);
        }, options.timeoutMs)
      : undefined;
    try {
      // stopped while it waited for the connection
      if (options.signal?.aborted) {
        aborted = true;
        throw new QueryAborted();
      }
      // Oracle refuses to change data in a read-only transaction (ORA-01456). DDL commits on its own, outside it.
      await conn.execute("SET TRANSACTION READ ONLY");
      if (options.timeoutMs) conn.callTimeout = Math.round(options.timeoutMs) + 10_000;
      // Oracle's SQL has no booleans before 23ai: 1 and 0
      const binds = Object.fromEntries(params.map((v, i) => [`p${i + 1}`, typeof v === "boolean" ? (v ? 1 : 0) : v])) as import("oracledb").BindParameters;
      let res;
      try {
        res = await conn.execute(sql, binds, {
          outFormat: oracledb.OUT_FORMAT_ARRAY,
          // 0: all rows
          maxRows: options.maxRows ?? 0,
          fetchTypeHandler,
        });
      } catch (e) {
        if (aborted) throw new QueryAborted();
        // ORA-01013 after break(); DPI-1067 / NJS-123 / ORA-03156: the call took longer than callTimeout
        if (options.timeoutMs && (timedOut || /^(DPI-1067|NJS-123|ORA-03156)\b/.test((e as Error).message))) throw new Error(timeoutMessage(options.timeoutMs));
        throw e;
      }
      const meta = res.metaData ?? [];
      const rows = (res.rows ?? []) as unknown[][];
      checkColumnNames(meta.map((m) => m.name));
      const columns = meta.map((m, i): ResultColumn => ({ name: m.name, type: typeOf(m, rows.map((r) => r[i])) }));
      return { columns, rows: rows.map((r) => r.map((v, i) => valueOf(v, columns[i]!.type))) };
    } catch (e) {
      // (a break() that came during SET TRANSACTION)
      if (aborted) throw new QueryAborted();
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      await conn.rollback().catch(() => undefined);
      conn.callTimeout = 0;
      // after a break, or one that came too late, the connection may still hold it: a new one next time
      await conn.close({ drop: timedOut || aborted || !conn.isHealthy() }).catch(() => undefined);
    }
  };

  return {
    dialect: "oracle",
    async query(sql, params, options = {}) {
      try {
        return await run(sql, params, options);
      } catch (e) {
        // ORA-01466: a read-only transaction can't read a table created or altered within the last second
        if (!(e instanceof Error) || !e.message.startsWith("ORA-01466")) throw e;
        await new Promise((r) => setTimeout(r, 1100));
        return run(sql, params, options);
      }
    },
    async describe(sql, _params, options = {}) {
      // Parsed by the server, not run.
      const conn = await pool.getConnection();
      try {
        if (options.timeoutMs) conn.callTimeout = Math.round(options.timeoutMs);
        let info;
        try {
          info = await conn.getStatementInfo(sql);
        } catch (e) {
          if (options.timeoutMs && /^(DPI-1067|NJS-123|ORA-03156)\b/.test((e as Error).message)) throw new Error(timeoutMessage(options.timeoutMs));
          throw e;
        }
        const meta = (info.metaData ?? []) as Metadata[];
        checkColumnNames(meta.map((m) => m.name));
        return meta.map((m): DescribedColumn => {
          const type = describedType(m);
          return { name: m.name, ...(type ? { type } : {}), ...(m.dbTypeName ? { dbType: m.dbTypeName } : {}), ...(m.nullable !== undefined ? { nullable: m.nullable } : {}) };
        });
      } finally {
        conn.callTimeout = 0;
        await conn.close().catch(() => undefined);
      }
    },
    async close() {
      await pool.close(0);
    },
  };
}
