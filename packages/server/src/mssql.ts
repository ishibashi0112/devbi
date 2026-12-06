// SQL Server, through the mssql package (tedious). The connection options come from ashiato's adapter
// (src/adapters/mssql.ts, MIT, same author).
import { base64, checkColumnNames, loadDriver, QueryAborted, timeoutMessage, typeOfValues, utcText, wholeNumber, type ColumnType, type Connection, type DescribedColumn, type ResultColumn } from "./result.js";

type Mssql = typeof import("mssql");

/**
 * A type as sp_describe_first_result_set names it (`int`, `nvarchar(100)`, `decimal(18,2)`) → what `query` makes of
 * its values. sql_variant: only its values tell.
 */
export function mssqlDescribedType(name: string): ColumnType | undefined {
  const base = name.toLowerCase().replace(/\(.*$/, "").trim();
  if (["int", "smallint", "tinyint", "bigint"].includes(base)) return "int";
  if (base === "bit") return "bool";
  if (["float", "real", "decimal", "numeric", "money", "smallmoney"].includes(base)) return "float";
  if (base === "date") return "date";
  if (["datetime", "datetime2", "smalldatetime", "datetimeoffset"].includes(base)) return "timestamp";
  if (base === "sql_variant") return undefined;
  return "string";
}

/** TIME comes as a Date on 1970-01-01 (UTC). */
const timeOnly = (d: Date) => d.getTime() >= 0 && d.getTime() < 86_400_000;

/**
 * mssql://user:password@host:1433/database — SQL Server authentication. In the query string: `instance=` (a named
 * instance, through SQL Browser), `encrypt=true`, `trustServerCertificate=false`, `applicationIntent=ReadOnly`
 * (an Always On readable secondary), `domain=` (a Windows account: its user name and password, by NTLM).
 */
export function mssqlConfig(url: URL): Record<string, unknown> {
  const params = url.searchParams;
  const instance = params.get("instance") ?? undefined;
  const domain = params.get("domain") ?? undefined;
  return {
    server: url.hostname,
    // a named instance's port comes from SQL Browser unless the URL gives one
    ...(url.port || !instance ? { port: url.port ? Number(url.port) : 1433 } : {}),
    user: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    ...(domain ? { domain } : {}),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")) || undefined,
    // DevBI stops a query itself after its time limit (query below); none from the driver.
    requestTimeout: 0,
    pool: { max: 4, min: 0, idleTimeoutMillis: 60_000 },
    options: {
      encrypt: params.get("encrypt") === "true",
      trustServerCertificate: params.get("trustServerCertificate") !== "false",
      ...(instance ? { instanceName: instance } : {}),
      readOnlyIntent: params.get("applicationIntent")?.toLowerCase() === "readonly",
      // Date and time columns as Dates holding the stored wall-clock time in UTC: written back as that text.
      useUTC: true,
    },
  };
}

/** The values as @p1, @p2, …: each as the driver types it, NULL as text, a whole number past BIGINT as a float. */
export function bindMssql(mssql: Mssql, req: import("mssql").Request, values: unknown[]): void {
  // (the driver would take a whole number past BIGINT for a BIGINT and refuse it)
  values.forEach((v, i) =>
    v === null
      ? req.input(`p${i + 1}`, mssql.NVarChar, null)
      : typeof v === "number" && Number.isInteger(v) && (v < -(2 ** 63) || v >= 2 ** 63)
        ? req.input(`p${i + 1}`, mssql.Float, v)
        : req.input(`p${i + 1}`, v),
  );
}

export async function connectMssql(url: URL): Promise<Connection> {
  const mssql = await loadDriver<Mssql>("mssql", "SQL Server");
  const pool = new mssql.ConnectionPool(mssqlConfig(url) as unknown as import("mssql").config);
  // Without a listener, a connection the server closes would crash the process.
  pool.on("error", () => undefined);
  await pool.connect();

  const T = mssql.TYPES;
  const typeOf = (type: unknown, values: unknown[]): ColumnType => {
    if (type === T.Int || type === T.SmallInt || type === T.TinyInt || type === T.BigInt) return "int";
    if (type === T.Bit) return "bool";
    if (type === T.Float || type === T.Real || type === T.Decimal || type === T.Numeric || type === T.Money || type === T.SmallMoney) return "float";
    if (type === T.Date) return "date";
    if (type === T.DateTime || type === T.DateTime2 || type === T.SmallDateTime || type === T.DateTimeOffset) return "timestamp";
    // sql_variant: whatever its values are
    if (type === T.Variant) {
      const dates = values.filter((v): v is Date => v instanceof Date);
      if (dates.length && values.every((v) => v === null || v instanceof Date) && !dates.every(timeOnly)) return "timestamp";
      return typeOfValues(values.map((v) => (v instanceof Date ? "" : v))) ?? "string";
    }
    return "string";
  };
  const valueOf = (v: unknown, type: ColumnType, sqlType: unknown): unknown => {
    if (v === null || v === undefined) return null;
    switch (type) {
      case "int":
        // BIGINT comes as text
        return typeof v === "string" ? wholeNumber(v) : v;
      case "date":
        return v instanceof Date ? utcText(v, false) : String(v);
      case "timestamp":
        // DATETIMEOFFSET is a moment: its UTC time
        return v instanceof Date ? utcText(v) : String(v);
      case "string":
        if (v instanceof Date) return sqlType === T.Time || (sqlType === T.Variant && timeOnly(v)) ? utcText(v).slice(11) : utcText(v);
        if (v instanceof Uint8Array) return base64(v);
        return String(v);
      default:
        return v;
    }
  };

  return {
    dialect: "mssql",
    async query(sql, values, options = {}) {
      if (options.signal?.aborted) throw new QueryAborted();
      // SQL Server has no read-only transaction: the statement was checked to be a SELECT, the user should be
      // granted SELECT only, and it runs in a transaction that is always rolled back.
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      const req = new mssql.Request(tx);
      bindMssql(mssql, req, values);
      // Streamed, so that reading stops at the row limit.
      req.stream = true;
      req.arrayRowMode = true;
      let types: unknown[] = [];
      let names: string[] = [];
      let sets = 0;
      let full = false;
      let timedOut = false;
      let aborted = false;
      let error: Error | undefined;
      const rows: unknown[][] = [];
      req.on("recordset", (cols: { name: string; type: unknown }[]) => {
        // only the first result (SELECT 1 SELECT 2 without a semicolon returns two)
        if (++sets > 1) return;
        names = cols.map((c) => c.name);
        types = cols.map((c) => c.type);
      });
      req.on("row", (row: unknown[] | Record<string, unknown>) => {
        if (sets !== 1 || full) return;
        // FOR JSON and FOR XML come as an object even in array-row mode
        rows.push(Array.isArray(row) ? row : Object.values(row));
        if (options.maxRows !== undefined && rows.length >= options.maxRows) {
          full = true;
          req.cancel();
        }
      });
      req.on("error", (e: Error) => {
        if (!full && !timedOut && !aborted) error ??= e;
      });
      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            req.cancel();
          }, options.timeoutMs)
        : undefined;
      // The request went away: the server stops the statement (an attention on the same connection).
      const abort = () => {
        aborted = true;
        req.cancel();
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      try {
        // stopped while it waited for the connection: not sent
        if (options.signal?.aborted) aborted = true;
        // in stream mode the promise settles after the "done" event, errors having gone to "error"
        else
          await req.query(sql).catch((e: Error) => {
            if (!full && !timedOut && !aborted) error ??= e;
          });
      } finally {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        // fails when the server already ended the transaction (a severe error): nothing is left to undo
        await tx.rollback().catch(() => undefined);
      }
      if (aborted && !full) throw new QueryAborted();
      if (timedOut && !full) throw new Error(timeoutMessage(options.timeoutMs!));
      if (error) throw error;
      checkColumnNames(names);
      const columns = names.map((name, i): ResultColumn => ({ name, type: typeOf(types[i], rows.map((r) => r[i])) }));
      return { columns, rows: rows.map((r) => r.map((v, i) => valueOf(v, columns[i]!.type, types[i]))) };
    },
    async describe(sql, values, options = {}) {
      // Not run: the server reads the statement. The placeholders are declared as `query` sends their values (a
      // column that is a parameter has its type; dates are text, CAST in the SQL).
      const declared = (v: unknown) =>
        typeof v === "boolean" ? "bit" : typeof v === "number" || typeof v === "bigint" ? (Number.isInteger(Number(v)) ? "bigint" : "float") : "nvarchar(4000)";
      const req = new mssql.Request(pool);
      req.input("tsql", mssql.NVarChar(mssql.MAX), sql);
      req.input("params", mssql.NVarChar(mssql.MAX), values.map((v, i) => `@p${i + 1} ${declared(v)}`).join(", ") || null);
      // Reading the statement can wait for a lock on a table (a change to it not yet committed): stopped after the limit.
      let timedOut = false;
      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            req.cancel();
          }, options.timeoutMs)
        : undefined;
      let res;
      try {
        res = await req.query<{ name: string | null; system_type_name: string | null; is_nullable: boolean | null; is_hidden: boolean }>(
          "EXEC sp_describe_first_result_set @tsql = @tsql, @params = @params, @browse_information_mode = 0",
        );
      } catch (e) {
        throw timedOut ? new Error(timeoutMessage(options.timeoutMs!)) : e;
      } finally {
        if (timer) clearTimeout(timer);
      }
      const shown = res.recordset.filter((c) => !c.is_hidden);
      checkColumnNames(shown.map((c) => c.name ?? ""));
      return shown.map((c): DescribedColumn => {
        const dbType = c.system_type_name ?? undefined;
        const type = dbType ? mssqlDescribedType(dbType) : undefined;
        return { name: c.name ?? "", ...(type ? { type } : {}), ...(dbType ? { dbType } : {}), ...(c.is_nullable !== null ? { nullable: !!c.is_nullable } : {}) };
      });
    },
    async close() {
      await pool.close();
    },
  };
}
