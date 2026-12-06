import { open as openFile, readFile, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AccessLineError, accessLines, isBareUser, logSafe, mergeViewer, tableUserOf, viewerOf, type DevBIUser, type TableUser, type Viewer } from "./access.js";
import { ActionValueError, actionValues, listActions, parseAction, readActionText, writeVariable, type Action, type ActionValue } from "./actions.js";
import { ActionRefused, WriteBusy, connectWrite, writeDialectProblem, type WriteConnection, type WriteResult } from "./write.js";
import { toArrowStream } from "./arrow.js";
import { connect, dialectOf, type Connection, type DescribedColumn } from "./connect.js";
import {
  DatasetError,
  bindParameters,
  connectionOf,
  connectionVariable,
  describeUser,
  describeValues,
  listDatasets,
  parseDataset,
  readDatasetText,
  type BindUser,
  type Dataset,
} from "./datasets.js";
import { folderSource, rowLevelModeOf, type RowLevelMode } from "./project.js";
import { DuplicateColumns, errorText, QueryAborted, type QueryOptions, type ResultSet } from "./result.js";
import { MAX_VALUES, datetimeText, shown, type ParamType } from "./params.js";
import { BLANK_TEXT, Binder, MAX_BLOCK, MAX_LIST, ServerSideSql, wrappedStatement, type ColumnInfo } from "./server-side.js";
import { tailOf, wrapParts, WrapError, type WrapParts } from "./wrap.js";
import { createSnapshots, type Snapshots } from "./snapshot.js";
import { TurnTimeout, Turns } from "./turns.js";
import { promisify } from "node:util";
import { createGzip, gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

export interface ApiOptions {
  /** The project folder: SQL files are read from `<dir>/api`, and a relative `sqlite:` path from `<dir>`. */
  dir: string;
  /** Where DEVBI_DB and DEVBI_DB_<NAME> are read from. Default: `process.env`. */
  env?: Record<string, string | undefined>;
  /** Most rows one request may return. Default 1,000,000. */
  maxRows?: number;
  /** How long one query may run, in milliseconds (all but SQLite). Default 60,000. */
  timeoutMs?: number;
  /**
   * Send database errors to the browser as they are (they can name tables and columns). Off: the browser gets
   * a short message and `log` gets the details. Default off.
   */
  exposeErrors?: boolean;
  /** Where to write one line per request and the details of errors. Default: nothing. */
  log?: (line: string) => void;
  /**
   * The folder snapshots are kept in (`<site>/snapshots`): `GET …/snapshots/<file>` sends the file, made first
   * when it is not there yet. Without it (the dev server), each request runs the SQL.
   */
  snapshotDir?: string;
  /**
   * Also answer `POST …/api/describe` (`{ name }` → the SQL file's columns as the database describes them): for
   * the dev server, where the GUI editor lists a dataset's columns. Off (devbi-serve, apps): that path is 404.
   */
  describe?: boolean;
  /**
   * Row-level mode whatever the files say (docs/design/row-level-security.md 6.4; set it in production when the SQL
   * filters by user): every request needs a signed-in user (401), and every `api/*.sql` must say who sees which rows
   * (`:user.…` or `-- access: all`). Without it, the mode is on when the files use row-level security (`:user.`,
   * `-- roles`, `-- access` in an `api/*.sql`, or an `access/` folder).
   */
  requireUser?: boolean;
  /** How long what `access/user.sql` says of a user is kept, in milliseconds. Default 60,000; 0 reads it each time. */
  userCacheMs?: number;
  /**
   * How long a request may wait for a free database connection (each connection has 4), and the server-side table's
   * requests for their turn (3 at a time per person and dataset), in milliseconds: then 503. Default 30,000.
   */
  queueTimeoutMs?: number;
  /**
   * Write-back (docs/design/write-back.md): `POST …/api/action` runs an `actions/<name>.sql` on its write connection
   * (DEVBI_WRITE_DB, DEVBI_WRITE_DB_<NAME>; never DEVBI_DB), for a signed-in user its `-- roles:` let in. On when
   * there is an `actions/` folder with SQL files; `false` closes it whatever the files say.
   */
  actions?: boolean;
  /** Where each action's record goes (who, when, which, the values, the rows, the answer). Default: one line in `log`. */
  actionLog?: (entry: ActionLogEntry) => void;
  /**
   * Pages on other origins that may run actions (`https://portal.example.local`): a page that embeds DevBI from
   * elsewhere. Every other origin is refused (403), so another site cannot write in its visitors' names.
   */
  allowedOrigins?: string[];
}

/** One action's record (docs/design/write-back.md 6.5), refused ones too. */
export interface ActionLogEntry {
  /** When it was asked, in the server's time zone with its offset (`2026-12-05T10:15:03+09:00`). */
  at: string;
  /** The signed-in user's id. */
  user?: string;
  /** The action's name (`actions/<name>.sql`). */
  action?: string;
  /** The values as sent (text cut at 200 characters). Not for an action with `-- log: no-values`. */
  params?: Record<string, unknown>;
  /** The parameters' names only: an action with `-- log: no-values` (or one that could not be read). */
  names?: string[];
  /** The rows it changed. */
  rows?: number;
  /** The HTTP status of the answer. */
  status: number;
  /** How long it took, in milliseconds. */
  ms: number;
  /** Why it was refused or failed. */
  error?: string;
}

/** Who is asking, as the host found out: `handle(req, res, { user })`, `fetch(request, { user })`, `run(name, params, { user })`. */
export interface RequestOptions {
  /** The signed-in user. `undefined` or `null`: nobody signed in. */
  user?: DevBIUser | null;
  /**
   * Added in parentheses to the message of a `401` (nobody signed in): how to sign in. The dev server's
   * 「開発サーバーのダッシュボードの右上の『表示する利用者』で選びます」.
   */
  signInHint?: string;
  /** The request went away (the browser stopped it): the database stops the SQL too. `fetch` uses the request's own. */
  signal?: AbortSignal;
}

/** `api/describe`'s answer: the columns of a dataset's result, without running it for rows. */
export interface DatasetColumns {
  name: string;
  columns: DescribedColumn[];
}

export interface ApiHandler {
  /**
   * Answer the request when its path ends in `/api/schema`, `/api/query`, `/api/rows`, `/api/values`,
   * `/api/aggregate` or `/snapshots/<file>.arrows` (whatever comes before, so the API sits next to the dashboards
   * under any base path). Resolves false for other requests. The browser going away stops the SQL in the database.
   */
  handle(req: IncomingMessage, res: ServerResponse, options?: RequestOptions): Promise<boolean>;
  /**
   * The same with the web's `Request` and `Response` (Next.js route handlers and other servers built on them): the
   * answer, or undefined for other paths. Not gzipped (Next.js drops a Response's Content-Encoding): the server or
   * the proxy in front compresses.
   */
  fetch(request: Request, options?: RequestOptions): Promise<Response | undefined>;
  /**
   * Run `api/<name>.sql` with the parameters: the Arrow IPC stream `POST …/api/query` answers, and its row count.
   * The same checks as `api/query` (with `options.user` as the signed-in user); errors carry their HTTP `status`.
   */
  run(name: string, params?: Record<string, unknown>, options?: RequestOptions): Promise<{ bytes: Uint8Array; rows: number }>;
  /**
   * The columns `api/<name>.sql` returns, asking its database without its rows (any parameter values that pass the
   * checks, `"1"` for the user's). For tools (devbi-check, pnpm gen) whatever `describe` says, and without a user
   * (no rows are read); `POST …/api/describe` only with it.
   */
  describe(name: string): Promise<DatasetColumns>;
  /**
   * Run `actions/<name>.sql` with the parameters, as `POST …/api/action` does (with `options.user` as the signed-in
   * user; no check of the request's origin): the rows it changed (none for CALL and EXEC). Recorded like a request's.
   * Errors carry their HTTP `status` (401, 403, 404, 400, 409, 422, 500).
   */
  action(name: string, params?: Record<string, unknown>, options?: RequestOptions): Promise<{ rows?: number }>;
  /** The snapshots of the `read_api` calls in models/ whose SQL file has a `-- snapshot:` line. */
  snapshots: Snapshots;
  /** Close the database connections. */
  close(): Promise<void>;
}

export const ARROW_STREAM = "application/vnd.apache.arrow.stream";
/** Room for a multiple-value parameter: up to 1,000 values. */
const MAX_BODY = 256 * 1024;
/** How long a database may take to describe a dataset's columns (api/describe). */
const DESCRIBE_TIMEOUT_MS = 20_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** An action that changed another number of rows than its `-- expect:` says: rolled back (409). */
export class ActionConflict extends HttpError {
  constructor(
    message: string,
    readonly rows: number | undefined,
  ) {
    super(409, message);
  }
}

/** A request, from Node's http or the web's fetch. */
interface Asked {
  method: string;
  pathname: string;
  /** A header's value (the name in lower case). */
  header(name: string): string | undefined;
  /** The host the request was sent to (`reports.example.local`, `localhost:5173`), as the browser wrote it. */
  host?: string | undefined;
  body(): AsyncIterable<Uint8Array>;
  /** Who is at the other end, when known (the server-side table's turns, for someone not signed in). */
  client?: string | undefined;
  /** Aborted when the browser goes away before the answer. */
  signal?: AbortSignal | undefined;
}

/** An answer: bytes, a stream (a snapshot file, closed when it ends or is dropped), or nothing (HEAD, 304). */
interface Answer {
  status: number;
  headers: Record<string, string>;
  body?: Uint8Array | Readable;
}

function json(status: number, body: unknown): Answer {
  const bytes = Buffer.from(JSON.stringify(body));
  return { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": String(bytes.byteLength) }, body: bytes };
}

async function readBody(asked: Asked): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of asked.body()) {
    size += chunk.byteLength;
    if (size > MAX_BODY) throw new HttpError(413, "リクエストが大きすぎます");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function fromNode(req: IncomingMessage, signal?: AbortSignal): Asked {
  return {
    signal,
    client: req.socket?.remoteAddress,
    host: req.headers.host,
    method: req.method ?? "GET",
    pathname: new URL(req.url ?? "/", "http://localhost").pathname,
    header: (name) => {
      const v = req.headers[name];
      return Array.isArray(v) ? v.join(", ") : v;
    },
    body: () => req,
  };
}

function fromFetch(request: Request, signal?: AbortSignal): Asked {
  return {
    signal: signal ? AbortSignal.any([request.signal, signal]) : request.signal,
    method: request.method,
    pathname: new URL(request.url).pathname,
    host: request.headers.get("host") ?? new URL(request.url).host,
    // Never gzipped here: Next.js drops a Response's Content-Encoding, and the browser would read gzip as Arrow.
    // The server or the proxy in front compresses instead.
    header: (name) => (name === "accept-encoding" ? undefined : (request.headers.get(name) ?? undefined)),
    body: () => chunksOf(request.body),
  };
}

async function* chunksOf(stream: ReadableStream<Uint8Array> | null): AsyncIterable<Uint8Array> {
  if (!stream) return;
  const reader = stream.getReader();
  let done = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      yield next.value;
    }
    done = true;
  } finally {
    // Stopped early (too large): the rest is not read.
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * The paths the API answers, whatever comes before them: `…/api/schema`, `…/api/query`, the server-side table's
 * `…/api/rows`, `…/api/values` and `…/api/aggregate`, write-back's `…/api/action` (`…/api/describe` with `describe`), and
 * `…/snapshots/<file>.arrows` (the file's name in group 2).
 */
export function apiPathPattern(describe?: boolean): RegExp {
  return describe
    ? /\/api\/(schema|query|rows|values|aggregate|action|describe)$|\/snapshots\/([^/]+\.arrows)$/
    : /\/api\/(schema|query|rows|values|aggregate|action)$|\/snapshots\/([^/]+\.arrows)$/;
}

/** Row-level mode, and why it is on (for the messages). */
export type { RowLevelMode };
type Mode = RowLevelMode;

/**
 * Whether a project is in row-level mode, and why: the host's `requireUser`, an `access/` folder, or the text of an
 * `api/*.sql` (`:user.`, `roles:` / `access:` in a `--` comment). A file that cannot be read now puts it on.
 */
export async function rowLevelMode(dir: string, options: { requireUser?: boolean } = {}): Promise<RowLevelMode> {
  if (options.requireUser) return { on: true, why: "ホストの設定 requireUser" };
  return rowLevelModeOf(folderSource(dir));
}

/** What row-level mode refuses in a file (it does not say who sees which rows, or has a bare `:user`), or undefined. */
export function rowLevelProblem(dataset: Dataset, mode: RowLevelMode): string | undefined {
  if (!mode.on) return undefined;
  const rel = `api/${dataset.name}.sql`;
  const bare = dataset.params.find(isBareUser);
  if (bare !== undefined) return `${rel}: 行レベルのモードでは :${bare} は使えません。ログインした人の ID なら :user.id と書きます（行レベルのモード: ${mode.why}）`;
  if (!dataset.user?.length && dataset.access !== "all") {
    return `${rel} は、だれにどの行を見せるかが書いてありません。:user.… で絞るか、全員に全部の行を見せるなら -- access: all を書いてください（行レベルのモード: ${mode.why}）`;
  }
  return undefined;
}


/**
 * Who asks: a snapshot job inside DevBI (it runs only `-- access: all` SQL in row-level mode), or a request with the
 * signed-in user the host handed over (none: not signed in), read with `access/user.sql` only when a check needs it.
 */
type Asker = { job: true } | RequestAsker;
type RequestAsker = { job?: false; viewer: Viewer | undefined; resolved(): Promise<Viewer>; hint?: string | undefined };

const NOT_SIGNED_IN = "ログインしていません";
/** The 401 for a request without a user, with the host's hint (how to sign in). */
const notSignedIn = (asker: { hint?: string | undefined }) => new HttpError(401, asker.hint ? `${NOT_SIGNED_IN}（${asker.hint}）` : NOT_SIGNED_IN);
const USER_FILE = "access/user.sql";
/** Users kept from access/user.sql at most (the oldest go first). */
const MAX_CACHED_USERS = 10_000;

/** How many statements one connection runs at once (each database's pool has 4 connections). */
const POOL_SIZE = 4;
/**
 * How many statements of one person's server-side tables run at once (the others wait their turn): one person
 * scrolling fast leaves a connection for the others.
 */
const PER_PERSON = 3;

/** A turn not had in time: 503 (the browser can try again). */
const busy503 = (e: unknown): never => {
  throw e instanceof TurnTimeout ? new HttpError(503, e.message) : e;
};
const BUSY_DB = "データベースが混んでいます。少し待ってから、もう一度読んでください";
const BUSY_WRITE = "データベースが混んでいます。少し待ってから、もう一度してください";
const BUSY_PERSON = "表の読み込みが重なっています。少し待ってから、もう一度読んでください";

/** Whose turn a statement waits for: a person's (a server-side table), or a job's (no time limit to wait). */
interface Turn {
  person?: string;
  job?: boolean;
}

/** The result columns the server-side table's requests are checked against, kept per connection and SQL text. */
const MAX_KEPT_COLUMNS = 200;

/**
 * The read-only API: `GET …/api/schema` lists the SQL files, `POST …/api/query` runs one and returns Arrow, and
 * `POST …/api/rows` / `values` / `aggregate` read a large result filtered, sorted and paged by the database.
 */
export function createApiHandler(options: ApiOptions): ApiHandler {
  const env = options.env ?? process.env;
  const maxRows = options.maxRows ?? 1_000_000;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const userCacheMs = options.userCacheMs ?? 60_000;
  const queueTimeoutMs = options.queueTimeoutMs ?? 30_000;
  // One line each: a database's message, or a user's id (from a header, later), may hold line breaks.
  const log = (line: string) => options.log?.(logSafe(line));
  const connections = new Map<string, Promise<Connection>>();
  let warnedNoMode = false;

  const urlOf = (connection?: string) => {
    const variable = connectionVariable(connection);
    const url = env[variable]?.trim();
    if (!url) throw new HttpError(500, `接続先がありません。環境変数 ${variable} に接続先の URL を書いてください`);
    return url;
  };
  const open = (url: string) => {
    let c = connections.get(url);
    if (!c) {
      c = connect(url, options.dir);
      connections.set(url, c);
      c.catch(() => connections.delete(url));
    }
    return c;
  };
  /** The connection a file's `-- connection:` line names (DEVBI_DB without one). */
  const connectionFor = async (connection: string | undefined): Promise<Connection> => {
    const url = urlOf(connection);
    try {
      return await open(url);
    } catch (e) {
      const detail = errorText(e);
      log(`${connectionVariable(connection)}: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `データベースにつなげません: ${detail}` : "データベースにつなげません（くわしくはサーバーのログにあります）");
    }
  };

  // At most POOL_SIZE statements per connection at once: a request waits for a free one at most queueTimeoutMs (the
  // time limit of a query counts from when it has one).
  const turns = new WeakMap<Connection | WriteConnection, Turns>();
  const turnOn = (conn: Connection | WriteConnection, signal: AbortSignal | undefined, waitMs = queueTimeoutMs, busy = BUSY_DB) => {
    let t = turns.get(conn);
    if (!t) turns.set(conn, (t = new Turns(POOL_SIZE)));
    return t.take(signal, waitMs, busy).catch(busy503);
  };
  /**
   * `conn.query` in its turn: the person's first (a server-side table's statement), then the connection's. A snapshot
   * job waits as long as it takes.
   */
  const queryOn = async (conn: Connection, sql: string, params: unknown[], o: QueryOptions, by: Turn = {}): Promise<ResultSet> => {
    const mine = by.person ? await personTurn(by.person, o.signal) : undefined;
    try {
      const done = await turnOn(conn, o.signal, by.job ? Infinity : queueTimeoutMs);
      try {
        return await conn.query(sql, params, o);
      } finally {
        done();
      }
    } finally {
      mine?.();
    }
  };
  // The server-side table's statements: PER_PERSON at a time for one person (or address).
  const personTurns = new Map<string, Turns>();
  const personTurn = async (key: string, signal: AbortSignal | undefined): Promise<() => void> => {
    let t = personTurns.get(key);
    if (!t) personTurns.set(key, (t = new Turns(PER_PERSON)));
    const done = await t.take(signal, queueTimeoutMs, BUSY_PERSON).catch((e: unknown) => {
      if (t!.idle) personTurns.delete(key);
      return busy503(e);
    });
    return () => {
      done();
      if (t!.idle) personTurns.delete(key);
    };
  };

  /**
   * Row-level mode: the host's `requireUser`, or the project's files using row-level security (an `access/` folder,
   * `:user.`, `-- roles` or `-- access` in the text of an `api/*.sql`). Read again for each request, like the SQL.
   */
  const modeOf = (): Promise<Mode> => rowLevelMode(options.dir, options);
  const modeFor = async (asker: Asker): Promise<Mode> => {
    const mode = await modeOf();
    // (not for a project that takes users for write-back only: write-back always needs one)
    if (!mode.on && !asker.job && asker.viewer && !warnedNoMode && !(await actionsOpen())) {
      warnedNoMode = true;
      log("利用者を受け取っていますが、行レベルのモードになっていません（api/*.sql に :user. も -- access: もありません。本番では requireUser を付けます）");
    }
    return mode;
  };

  // What access/user.sql says of each user, kept userCacheMs (failures are not kept).
  const userCache = new Map<string, { until: number; value: Promise<TableUser | undefined> }>();
  const lookUp = async (id: string): Promise<TableUser | undefined> => {
    let text: string;
    try {
      text = await readFile(path.join(options.dir, "access", "user.sql"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    const conn = await connectionFor(connectionOf(text));
    let d: Dataset;
    try {
      d = parseDataset("user", text, conn.dialect, USER_FILE);
    } catch (e) {
      throw new HttpError(500, (e as Error).message);
    }
    const other = d.params[0] ?? (d.user ?? []).find((a) => a !== "id");
    if (other !== undefined) throw new HttpError(500, `${USER_FILE}: 使えるパラメーターは :user.id だけです（:${d.params[0] ?? `user.${other}`} があります）`);
    if (!d.user?.includes("id")) throw new HttpError(500, `${USER_FILE}: :user.id で、ログインした人の行を選んでください（WHERE u.login = :user.id）`);
    if (d.snapshot || d.roles || d.access || d.key) throw new HttpError(500, `${USER_FILE}: -- snapshot:・-- roles:・-- access:・-- key: は書けません`);
    const bound = bindParameters(d, conn.dialect, {}, { user: { id, attrs: new Map() }, rel: USER_FILE });
    let result;
    try {
      result = await queryOn(conn, bound.sql, bound.params, { timeoutMs, maxRows: 2 });
    } catch (e) {
      // (503: the database was busy)
      if (e instanceof HttpError) throw e;
      const detail = errorText(e);
      log(`${USER_FILE}: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `${USER_FILE}: ${detail}` : `${USER_FILE} を実行できませんでした（くわしくはサーバーのログにあります）`);
    }
    if (result.rows.length > 1) throw new HttpError(500, `${USER_FILE} が利用者 ${logSafe(id)} の行を 2 行以上返しました。1 人につき 1 行（いなければ 0 行）にしてください`);
    try {
      return tableUserOf(
        result.columns.map((c) => c.name),
        result.rows[0],
      );
    } catch (e) {
      throw new HttpError(500, (e as Error).message);
    }
  };
  const tableUser = (id: string): Promise<TableUser | undefined> => {
    const now = Date.now();
    const kept = userCache.get(id);
    if (kept && kept.until > now) return kept.value;
    const value = lookUp(id);
    if (userCacheMs > 0) {
      userCache.delete(id);
      userCache.set(id, { until: now + userCacheMs, value });
      if (userCache.size > MAX_CACHED_USERS) userCache.delete(userCache.keys().next().value!);
      value.catch(() => {
        if (userCache.get(id)?.value === value) userCache.delete(id);
      });
    }
    return value;
  };

  /** The asker of a request: the host's user, checked (a TypeError for a wrong shape). */
  const askerOf = (request: RequestOptions): RequestAsker => {
    const viewer = viewerOf(request.user);
    const hint = typeof request.signInHint === "string" && request.signInHint.trim() ? request.signInHint.trim() : undefined;
    let full: Promise<Viewer> | undefined;
    return {
      viewer,
      hint,
      resolved: () => {
        if (!viewer) return Promise.reject(notSignedIn({ hint }));
        return (full ??= tableUser(viewer.id).then((t) => mergeViewer(viewer, t)));
      },
    };
  };

  /** Row-level mode's rules for one file: it says who sees which rows, and no bare `:user`. Throws DatasetError (400). */
  const checkRowLevel = (dataset: Dataset, mode: Mode) => {
    const problem = rowLevelProblem(dataset, mode);
    if (problem) throw new DatasetError(problem, 400);
  };

  /** Whether the asker may read a file with these `-- roles:` (none: anyone the mode lets in). */
  const mayRead = async (roles: string[] | undefined, asker: Asker): Promise<boolean> => {
    if (!roles) return true;
    if (asker.job || !asker.viewer) return false;
    const v = await asker.resolved();
    return roles.some((r) => v.roles.has(r));
  };

  const schema = async (asker: Asker, mode: Mode) => {
    if (mode.on && !asker.job && !asker.viewer) throw notSignedIn(asker);
    const datasets = [];
    for (const name of await listDatasets(options.dir)) {
      try {
        const text = await readDatasetText(options.dir, name);
        // Only those the user may read: the others are not even named.
        let roles: string[] | undefined;
        try {
          roles = accessLines(text, `api/${name}.sql`).roles;
        } catch (e) {
          if (e instanceof AccessLineError) throw new DatasetError(e.message, 400);
          throw e;
        }
        if (!(await mayRead(roles, asker))) continue;
        // Checked with the quoting rules of its database ([brackets], $$ … $$), or all of them when that is unknown.
        const d = parseDataset(name, text, dialectOf(env[connectionVariable(connectionOf(text))] ?? ""));
        checkRowLevel(d, mode);
        datasets.push({
          name,
          description: d.description,
          params: d.params,
          parameters: d.parameters,
          ...(d.key ? { key: d.key } : {}),
          connection: connectionVariable(d.connection),
          ...(d.snapshot ? { snapshot: d.snapshot } : {}),
        });
      } catch (e) {
        if (e instanceof HttpError && e.status >= 500) throw e;
        datasets.push({ name, error: (e as Error).message });
      }
    }
    const viewer = asker.job ? undefined : asker.viewer;
    const actions = await actionList(asker);
    return { datasets, ...(actions ? { actions } : {}), snapshots: await snapshots.status(), access: 1, ...(viewer ? { user: { id: viewer.id } } : {}) };
  };

  /** api/<name>.sql parsed for its database, and that database's connection. */
  const prepare = async (name: string) => {
    const text = await readDatasetText(options.dir, name);
    const conn = await connectionFor(connectionOf(text));
    // Checked with the database's quoting rules ([brackets], $$ … $$), which the read-only check depends on.
    return { conn, dataset: parseDataset(name, text, conn.dialect) };
  };

  /**
   * api/<name>.sql for this asker, in order: signed in (row-level mode), the file's rules, its roles, and the user
   * with the attributes the SQL uses. Throws HttpError / DatasetError (401, 403, 400, 404, 500).
   */
  const authorize = async (name: string, asker: Asker, mode: Mode): Promise<{ conn: Connection; dataset: Dataset; user?: BindUser }> => {
    if (mode.on && !asker.job && !asker.viewer) throw notSignedIn(asker);
    const { conn, dataset } = await prepare(name);
    checkRowLevel(dataset, mode);
    if (asker.job || !asker.viewer) {
      if (dataset.roles) throw new HttpError(asker.job ? 403 : 401, asker.job ? `api/${name}.sql には -- roles: があるので、ジョブでは実行できません` : notSignedIn(asker).message);
      return { conn, dataset };
    }
    // access/user.sql only when a check needs more than the id
    const needsMore = !!dataset.roles || (dataset.user ?? []).some((a) => a !== "id");
    const viewer = needsMore ? await asker.resolved() : asker.viewer;
    if (dataset.roles && !dataset.roles.some((r) => viewer.roles.has(r))) throw new HttpError(403, `api/${name}.sql を読む役割がありません（利用者 ${viewer.id}）`);
    return { conn, dataset, user: viewer };
  };

  /** Run a dataset's statement in its turn: database errors logged, and a short 500 (or the error, with exposeErrors). */
  const runSql = async (conn: Connection, name: string, sql: string, params: unknown[], o: QueryOptions, by: Turn = {}): Promise<ResultSet> => {
    try {
      return await queryOn(conn, sql, params, { timeoutMs, ...o }, by);
    } catch (e) {
      if (e instanceof QueryAborted || e instanceof HttpError) throw e;
      const detail = errorText(e);
      log(`api/${name}.sql: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `api/${name}.sql: ${detail}` : `api/${name}.sql を実行できませんでした（くわしくはサーバーのログにあります）`);
    }
  };

  /** api/<name>.sql with the parameters, for this asker: the Arrow IPC stream and the row count. */
  const runAs = async (name: string, params: Record<string, unknown>, asker: Asker, known?: Mode, signal?: AbortSignal) => {
    const mode = known ?? (await modeFor(asker));
    const { conn, dataset, user } = await authorize(name, asker, mode);
    const bound = bindParameters(dataset, conn.dialect, params, { ...(user ? { user } : {}), rowLevel: mode.on });
    // One row past the limit tells whether there were more.
    const result = await runSql(conn, name, bound.sql, bound.params, { maxRows: maxRows + 1, signal }, { job: !!asker.job });
    if (result.rows.length > maxRows) {
      throw new HttpError(422, `api/${name}.sql の結果が ${maxRows.toLocaleString("en-US")} 行を超えました。SQL の WHERE で絞ってください`);
    }
    return { bytes: toArrowStream(result), rows: result.rows.length };
  };
  const run = (name: string, params: Record<string, unknown> = {}, request: RequestOptions = {}) => runAs(name, params, askerOf(request), undefined, request.signal);
  const job: Asker = { job: true };
  const runJob = (name: string, params: Record<string, unknown>) => runAs(name, params, job);

  /** The columns of api/<name>.sql: for tools without a user, or for a request with the same checks as api/query. */
  const describeAs = async (name: string, asker?: Asker): Promise<DatasetColumns> => {
    let conn: Connection;
    let dataset: Dataset;
    if (asker) ({ conn, dataset } = await authorize(name, asker, await modeFor(asker)));
    else ({ conn, dataset } = await prepare(name));
    if (!conn.describe) throw new HttpError(501, `この接続先（${conn.dialect}）では列を聞けません`);
    const bound = bindParameters(dataset, conn.dialect, describeValues(dataset), { user: describeUser(dataset) });
    const done = await turnOn(conn, undefined);
    try {
      // Shorter than a query's limit: it reads no rows, and a wait is for a lock or a database that does not answer.
      return { name, columns: await conn.describe(bound.sql, bound.params, { timeoutMs: Math.min(timeoutMs, DESCRIBE_TIMEOUT_MS) }) };
    } catch (e) {
      const detail = errorText(e);
      log(`api/${name}.sql: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `api/${name}.sql: ${detail}` : `api/${name}.sql の列を聞けませんでした（くわしくはサーバーのログにあります）`);
    } finally {
      done();
    }
  };

  /** The request's JSON body. */
  const jsonBody = async (asked: Asked): Promise<unknown> => {
    if (!/^application\/json\b/i.test(asked.header("content-type") ?? "")) {
      // JSON only: a page on another site cannot send it without the browser asking this server first (CORS).
      throw new HttpError(415, "Content-Type: application/json で送ってください");
    }
    let body: unknown;
    try {
      body = JSON.parse(await readBody(asked));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, "リクエストの JSON を読めません");
    }
    return body;
  };

  /** `CORP\yamada ` before a log line, when someone signed in asked. */
  const by = (asker: Asker) => (!asker.job && asker.viewer ? `${logSafe(asker.viewer.id)} ` : "");

  /** Every column of a server-side table's dataset named, and each name once. */
  const checkTableNames = (names: string[], rel: string): void => {
    const seen = new Set<string>();
    for (const name of names) {
      if (!name.trim()) throw new HttpError(400, `${rel}: 名前のない列があります。サーバーで絞る表のデータセットは、すべての列に AS で名前を付けてください`);
      if (seen.has(name)) throw new HttpError(400, `${rel}: 列 ${name} が 2 つあります。サーバーで絞る表のデータセットは、列の名前を重ねないでください`);
      seen.add(name);
    }
  };

  // The result columns of the datasets the server-side table reads, per connection and SQL text (a changed file is
  // asked again). A failure is not kept.
  const kept = new WeakMap<Connection, Map<string, Promise<ColumnInfo[]>>>();
  const columnsOf = (conn: Connection, dataset: Dataset, rel: string): Promise<ColumnInfo[]> => {
    if (!conn.describe) throw new HttpError(501, `この接続先（${conn.dialect}）では、サーバーで絞る表は使えません（結果の列を聞けないため）`);
    let map = kept.get(conn);
    if (!map) kept.set(conn, (map = new Map()));
    const hit = map.get(dataset.sql);
    if (hit) {
      // the latest used last: the oldest goes first
      map.delete(dataset.sql);
      map.set(dataset.sql, hit);
      return hit;
    }
    const asking = (async () => {
      const bound = bindParameters(dataset, conn.dialect, describeValues(dataset), { user: describeUser(dataset) });
      // Not stopped with the request: other requests may be waiting for the same answer.
      const done = await turnOn(conn, undefined);
      let columns: DescribedColumn[];
      try {
        columns = await conn.describe!(bound.sql, bound.params, { timeoutMs: Math.min(timeoutMs, DESCRIBE_TIMEOUT_MS) });
      } catch (e) {
        if (e instanceof HttpError) throw e;
        // the driver's own check of the names: the same 400 as below
        if (e instanceof DuplicateColumns) checkTableNames(e.names, rel);
        const detail = errorText(e);
        log(`${rel}: ${detail}`);
        throw new HttpError(500, options.exposeErrors ? `${rel}: ${detail}` : `${rel} の列を聞けませんでした（くわしくはサーバーのログにあります）`);
      } finally {
        done();
      }
      checkTableNames(
        columns.map((c) => c.name),
        rel,
      );
      return columns.map((c) => ({ name: c.name, type: c.type, dbType: c.dbType }));
    })();
    map.set(dataset.sql, asking);
    if (map.size > MAX_KEPT_COLUMNS) map.delete(map.keys().next().value!);
    asking.catch(() => {
      if (map.get(dataset.sql) === asking) map.delete(dataset.sql);
    });
    return asking;
  };

  /**
   * A dataset ready to be wrapped (docs/design/sql-datasets.md 8.4): checked for this asker, its result columns known,
   * and `statement(select, tail)` that binds the dataset's parameters, then DevBI's own values after them.
   */
  const wrapped = async (name: string, params: Record<string, unknown>, asker: Asker, mode: Mode) => {
    const rel = `api/${name}.sql`;
    const { conn, dataset, user } = await authorize(name, asker, mode);
    let parts: WrapParts;
    try {
      parts = wrapParts(dataset.sql, conn.dialect);
    } catch (e) {
      if (e instanceof WrapError) throw new HttpError(400, `${rel}: ${e.message}`);
      throw e;
    }
    // The parameters are checked before the database is asked anything.
    bindParameters(dataset, conn.dialect, params, { ...(user ? { user } : {}), rowLevel: mode.on });
    const ss = new ServerSideSql(conn.dialect, await columnsOf(conn, dataset, rel), rel);
    const statement = (select: string, tail: (b: Binder) => string) =>
      wrappedStatement(dataset, conn.dialect, parts, params, { ...(user ? { user } : {}), rowLevel: mode.on }, select, tail);
    return { conn, dataset, parts, ss, statement, rel, key: dataset.key ?? [] };
  };

  /**
   * Who the server-side table's turns are counted for: the signed-in person, else the address the request came from
   * (behind a proxy, the proxy's: X-Forwarded-For is what the client says). Undefined: neither is known.
   */
  const personOf = (asked: Asked, asker: Asker): Turn => {
    if (!asker.job && asker.viewer) return { person: `u:${asker.viewer.id}` };
    return asked.client ? { person: `a:${asked.client}` } : {};
  };

  /** The name, the parameters and the rest of a server-side table's request. */
  const tableRequest = async (asked: Asked, asker: Asker, mode: Mode) => {
    // Signed in before anything else is read (the body, the file's name).
    if (mode.on && !asker.job && !asker.viewer) throw notSignedIn(asker);
    const body = (await jsonBody(asked)) ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "リクエストの JSON はオブジェクトで送ってください");
    const b = body as Record<string, unknown>;
    const { name, params = {} } = b;
    if (typeof name !== "string" || !name) throw new HttpError(400, "name（api/ の SQL ファイルの名前）がありません");
    if (typeof params !== "object" || params === null || Array.isArray(params)) throw new HttpError(400, "params はオブジェクトで送ってください");
    return { name, params: params as Record<string, unknown>, body: b };
  };

  /** One of the server-side table's requests, with a log line (stopped ones too). */
  const logged = async (asker: Asker, name: string, what: string, work: () => Promise<{ answer: Answer; note: string }>): Promise<Answer> => {
    const started = Date.now();
    try {
      const { answer, note } = await work();
      log(`${by(asker)}api/${name}.sql ${what}: ${note}、${Date.now() - started} ms`);
      return answer;
    } catch (e) {
      if (e instanceof QueryAborted) log(`${by(asker)}api/${name}.sql ${what}: 止めました（見る人が要求を取り消しました）、${Date.now() - started} ms`);
      throw e;
    }
  };

  /** Arrow, gzipped on the way when it is large. */
  const arrowAnswer = async (asked: Asked, result: ResultSet, extra: Record<string, string> = {}): Promise<Answer> => {
    let bytes = toArrowStream(result);
    const headers: Record<string, string> = { "Content-Type": ARROW_STREAM, "Cache-Control": "no-store", "X-DevBI-Rows": String(result.rows.length), ...extra, Vary: "Accept-Encoding" };
    // Arrow keeps text as it is: gzip makes it several times smaller on the way.
    if (bytes.byteLength > 8192 && /\bgzip\b/.test(asked.header("accept-encoding") ?? "")) {
      bytes = await gzipAsync(bytes, { level: 4 });
      headers["Content-Encoding"] = "gzip";
    }
    headers["Content-Length"] = String(bytes.byteLength);
    return { status: 200, headers, body: bytes };
  };

  /** `POST api/rows`: one block of the filtered, sorted rows (and their count, with `count: true`). */
  const rows = async (asked: Asked, asker: Asker, mode: Mode): Promise<Answer> => {
    const { name, params, body } = await tableRequest(asked, asker, mode);
    const { start, end } = body;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new HttpError(400, "start と end は 0 以上の整数で送ってください（end の行は含みません）");
    }
    if (end - start > MAX_BLOCK) throw new HttpError(400, `一度に読めるのは ${MAX_BLOCK.toLocaleString("en-US")} 行までです（end - start）`);
    if (body.count !== undefined && typeof body.count !== "boolean") throw new HttpError(400, "count は true か false で送ってください");
    return logged(asker, name, `${start}–${end}`, async () => {
      const w = await wrapped(name, params, asker, mode);
      if (!w.key.length) throw new HttpError(400, `${w.rel}: サーバーで絞る表には -- key: の行が要ります（どの行も同じ順に並べるため）`);
      const { dialect } = w.conn;
      // (SQL Server and Oracle fetch at least one row: a request for the count alone reads one and sends none)
      const take = Math.max(end - start, 1);
      const page = w.statement("*", (b) => tailOf(dialect, { where: w.ss.where(body, b), orderBy: w.ss.orderBy(body.sort, w.parts.order, w.key), page: { offset: start, limit: take } }));
      const counting = body.count ? w.statement("COUNT(*) AS devbi_n", (b) => tailOf(dialect, { where: w.ss.where(body, b) })) : undefined;
      // Both at once (the first block of a table); one failing stops the other.
      const both = new AbortController();
      const signal = asked.signal ? AbortSignal.any([asked.signal, both.signal]) : both.signal;
      let result: ResultSet;
      let total: number | undefined;
      try {
        [result, total] = await Promise.all([
          runSql(w.conn, name, page.sql, page.params, { maxRows: take, signal }, personOf(asked, asker)).then((r) =>
            r.rows.length > end - start ? { ...r, rows: r.rows.slice(0, end - start) } : r,
          ),
          counting ? runSql(w.conn, name, counting.sql, counting.params, { maxRows: 1, signal }, personOf(asked, asker)).then((r) => Number(r.rows[0]?.[0] ?? 0)) : undefined,
        ]);
      } catch (e) {
        both.abort();
        throw e;
      }
      const extra: Record<string, string> = total !== undefined ? { "X-DevBI-Total-Rows": String(total) } : {};
      return { answer: await arrowAnswer(asked, result, extra), note: `${result.rows.length} 行${total !== undefined ? `（全部で ${total.toLocaleString("en-US")} 行）` : ""}` };
    });
  };

  /** `POST api/values`: one column's values for its filter's list, with the other columns' filters. */
  const values = async (asked: Asked, asker: Asker, mode: Mode): Promise<Answer> => {
    const { name, params, body } = await tableRequest(asked, asker, mode);
    const limit = body.limit ?? MAX_LIST;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST) throw new HttpError(400, `limit は 1 から ${MAX_LIST.toLocaleString("en-US")} までの整数で送ってください`);
    return logged(asker, name, "values", async () => {
      const w = await wrapped(name, params, asker, mode);
      const col = w.ss.column(body.column, "column");
      const { dialect } = w.conn;
      const { expr, byDay } = w.ss.listed(col);
      // NULL (every blank) first, so that a list cut at the limit still says there are blanks
      const nullsFirst = dialect === "postgres" || dialect === "oracle" ? " NULLS FIRST" : "";
      const st = w.statement(`DISTINCT ${expr} AS devbi_v`, (b) => {
        const where = w.ss.where(body, b, col.name);
        const search = w.ss.search(col, body.search, b);
        if (search) where.push(search);
        // One more than the limit tells there are more.
        return tailOf(dialect, { where, orderBy: [`devbi_v ASC${nullsFirst}`], page: { offset: 0, limit: limit + 1 } });
      });
      const result = await runSql(w.conn, name, st.sql, st.params, { maxRows: limit + 1, signal: asked.signal }, personOf(asked, asker));
      const out: unknown[] = [];
      let blank = false;
      for (const [x] of result.rows) {
        if (x === null || x === undefined || (typeof x === "string" && BLANK_TEXT.test(x))) blank = true;
        // a day (`2026-04-01`), whether the database gives it with a time of 00:00 or not
        else if (byDay && typeof x === "string") out.push(x.slice(0, 10));
        else out.push(typeof x === "bigint" ? x.toString() : x);
      }
      // `""` is the blank (NULL or text of spaces only), first as in the table's list.
      const listed = blank ? ["", ...out] : out;
      const truncated = listed.length > limit;
      const values = listed.slice(0, limit);
      return { answer: json(200, { values, truncated }), note: `${values.length} 個${truncated ? "（打ち切り）" : ""}` };
    });
  };

  /** `POST api/aggregate`: the filtered rows added up (`{ "金額": ["sum", "max"] }` → `{ "金額": { "sum": …, "max": … } }`). */
  const aggregate = async (asked: Asked, asker: Asker, mode: Mode): Promise<Answer> => {
    const { name, params, body } = await tableRequest(asked, asker, mode);
    return logged(asker, name, "aggregate", async () => {
      const w = await wrapped(name, params, asker, mode);
      const aggs = w.ss.aggregates(body.aggs);
      const out: Record<string, Record<string, unknown>> = {};
      if (!aggs.length) return { answer: json(200, out), note: "集計なし" };
      // By position (devbi_a0, devbi_a1…): a column's name is not written again as an alias.
      const select = aggs.map((a, i) => `${w.ss.aggregate(a.col, a.fn)} AS devbi_a${i}`).join(", ");
      const st = w.statement(select, (b) => tailOf(w.conn.dialect, { where: w.ss.where(body, b) }));
      const result = await runSql(w.conn, name, st.sql, st.params, { maxRows: 1, signal: asked.signal }, personOf(asked, asker));
      const row = result.rows[0] ?? [];
      aggs.forEach((a, i) => {
        let v = row[i] ?? null;
        if (typeof v === "bigint") v = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
        (out[a.col.name] ??= {})[a.fn] = v;
      });
      return { answer: json(200, out), note: `${aggs.length} 個の集計` };
    });
  };

  const query = async (asked: Asked, asker: Asker, mode: Mode): Promise<Answer> => {
    // Signed in before anything else is read (the body, the file's name).
    if (mode.on && !asker.job && !asker.viewer) throw notSignedIn(asker);
    const body = (await jsonBody(asked)) ?? {};
    const { name, params = {} } = body as { name?: unknown; params?: unknown };
    if (typeof name !== "string" || !name) throw new HttpError(400, "name（api/ の SQL ファイルの名前）がありません");
    if (typeof params !== "object" || params === null || Array.isArray(params)) throw new HttpError(400, "params はオブジェクトで送ってください");

    const b = body as Record<string, unknown>;
    // The server-side table's Excel: every row its filters, search box and sort leave, in its order.
    // (an empty one is none: `{}`, `[]`, "")
    const given = (x: unknown) =>
      typeof x === "string" ? x.trim() !== "" : Array.isArray(x) ? x.length > 0 : typeof x === "object" && x !== null ? Object.keys(x).length > 0 : x !== undefined && x !== null;
    if ([b.columnFilters, b.sort, b.globalText].some(given)) {
      return logged(asker, name, "query", async () => {
        const w = await wrapped(name, params as Record<string, unknown>, asker, mode);
        const st = w.statement("*", (binder) => tailOf(w.conn.dialect, { where: w.ss.where(b, binder), orderBy: w.ss.orderBy(b.sort, w.parts.order, w.key) }));
        const result = await runSql(w.conn, name, st.sql, st.params, { maxRows: maxRows + 1, signal: asked.signal }, personOf(asked, asker));
        if (result.rows.length > maxRows) {
          throw new HttpError(422, `api/${name}.sql の結果が ${maxRows.toLocaleString("en-US")} 行を超えました。表の絞り込みかパラメーターで絞ってください`);
        }
        return { answer: await arrowAnswer(asked, result), note: `${result.rows.length.toLocaleString("en-US")} 行（表の絞り込み付き）` };
      });
    }

    const started = Date.now();
    const result = await runAs(name, params as Record<string, unknown>, asker, mode, asked.signal);
    let bytes = result.bytes;
    const headers: Record<string, string> = { "Content-Type": ARROW_STREAM, "Cache-Control": "no-store", "X-DevBI-Rows": String(result.rows), Vary: "Accept-Encoding" };
    // Arrow keeps text as it is: gzip makes it several times smaller on the way.
    if (bytes.byteLength > 8192 && /\bgzip\b/.test(asked.header("accept-encoding") ?? "")) {
      bytes = await gzipAsync(bytes, { level: 4 });
      headers["Content-Encoding"] = "gzip";
    }
    headers["Content-Length"] = String(bytes.byteLength);
    log(`${by(asker)}api/${name}.sql: ${result.rows.toLocaleString("en-US")} 行、${Date.now() - started} ms`);
    return { status: 200, headers, body: bytes };
  };

  // ---- Write-back (docs/design/write-back.md): actions/*.sql on their own connections ----
  const allowedOrigins = new Set(
    (options.allowedOrigins ?? []).map((o) => {
      const origin = originOf(o);
      if (!origin) throw new TypeError(`allowedOrigins の ${o} をオリジンとして読めません（https://portal.example.local のように書きます）`);
      return origin;
    }),
  );
  const writeConnections = new Map<string, Promise<WriteConnection>>();
  /** Write variables already said to be missing (once each in the log). */
  const missingWrite = new Set<string>();
  /** Whether write-back is open: not turned off, and SQL files in actions/. */
  const actionsOpen = async () => options.actions !== false && (await listActions(options.dir)).length > 0;
  /** The URL of an action's write connection, or undefined (said once in the log): DEVBI_DB is never used instead. */
  const writeUrlOf = (variable: string, rel: string): string | undefined => {
    const url = env[variable]?.trim();
    if (url) return url;
    if (!missingWrite.has(variable)) {
      missingWrite.add(variable);
      log(`${rel}: 書き込み用の接続先がないので、この操作は使えません。環境変数 ${variable} に接続先の URL を書きます（読み取りの接続先は使いません）`);
    }
    return undefined;
  };
  const writeConnectionFor = async (variable: string, url: string): Promise<WriteConnection> => {
    let c = writeConnections.get(url);
    if (!c) {
      c = connectWrite(url, options.dir);
      writeConnections.set(url, c);
      c.catch(() => writeConnections.delete(url));
    }
    try {
      return await c;
    } catch (e) {
      const detail = errorText(e);
      log(`${variable}: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `書き込み用のデータベースにつなげません: ${detail}` : "書き込み用のデータベースにつなげません（くわしくはサーバーのログにあります）");
    }
  };
  /** Whether the user may run an action with these `-- roles:` (`*`: everyone signed in). */
  const mayAct = async (roles: string[], asker: Asker): Promise<boolean> => {
    if (asker.job || !asker.viewer) return false;
    if (roles.includes("*")) return true;
    const v = await asker.resolved();
    return roles.some((r) => v.roles.has(r));
  };
  /** An action file's `-- roles:` (undefined without the line: parseAction says what is wrong). The file is the server's: 500. */
  const actionRoles = (text: string, rel: string): string[] | undefined => {
    try {
      return accessLines(text, rel).roles;
    } catch (e) {
      if (e instanceof AccessLineError) throw new DatasetError(e.message, 500);
      throw e;
    }
  };
  /** The actions this user may run, for api/schema; undefined when write-back is closed. */
  const actionList = async (asker: Asker): Promise<unknown[] | undefined> => {
    if (!(await actionsOpen())) return undefined;
    const out: unknown[] = [];
    if (asker.job || !asker.viewer) return out;
    for (const name of await listActions(options.dir)) {
      const rel = `actions/${name}.sql`;
      try {
        const text = await readActionText(options.dir, name);
        const roles = actionRoles(text, rel);
        // Only those the user may run: the others are not even named.
        if (roles && !(await mayAct(roles, asker))) continue;
        const variable = writeVariable(connectionOf(text));
        const url = writeUrlOf(variable, rel);
        if (!url) continue;
        const dialect = dialectOf(url);
        // listed, with why it cannot run: the one who wrote it sees it in the editor
        const notYet = writeDialectProblem(dialect);
        if (notYet) throw new DatasetError(notYet, 400);
        const a = parseAction(name, text, dialect);
        out.push({ name, description: a.description, parameters: a.parameters, connection: variable });
      } catch (e) {
        if (e instanceof HttpError && e.status >= 500) throw e;
        out.push({ name, error: (e as Error).message });
      }
    }
    return out;
  };
  /**
   * The first column of a `values=` dataset, as this user reads it (its roles and rows), or null when it has parameters
   * (their values are not known here: the SQL checks instead, docs/design/write-back.md 5.3).
   */
  const candidates = async (ds: string, asker: Asker, mode: Mode, rel: string): Promise<unknown[] | null> => {
    try {
      const { conn, dataset, user } = await authorize(ds, asker, mode);
      if (dataset.params.length) return null;
      const bound = bindParameters(dataset, conn.dialect, {}, { ...(user ? { user } : {}), rowLevel: mode.on });
      const result = await runSql(conn, ds, bound.sql, bound.params, { maxRows });
      return result.rows.map((r) => r[0]);
    } catch (e) {
      // the dataset itself is wrong: the server's mistake, not the request's
      if (e instanceof DatasetError && (e.status === 400 || e.status === 404)) throw new HttpError(500, `${rel}: values= の候補を読めません（${e.message}）`);
      throw e;
    }
  };
  /** Every value of a parameter with `values=` among its dataset's first column: 400 otherwise. */
  const checkCandidates = async (action: Action, checked: Map<string, ActionValue>, asker: Asker, mode: Mode, rel: string) => {
    const lists = new Map<string, unknown[] | null>();
    for (const def of action.parameters) {
      const v = checked.get(def.name.toLowerCase());
      if (!def.values || v === null || v === undefined) continue;
      let list = lists.get(def.values);
      if (list === undefined) lists.set(def.values, (list = await candidates(def.values, asker, mode, rel)));
      if (list === null) continue;
      for (const x of Array.isArray(v) ? v : [v]) {
        if (!list.some((c) => sameValue(def.type, x, c))) throw new ActionValueError(`${rel}: パラメーター ${def.name} の ${shown(x)} は候補（api/${def.values}.sql）にありません`, def.name);
      }
    }
  };
  /** One action's record: the host's `actionLog`, or a line in the log. */
  const record = (entry: ActionLogEntry) => {
    if (!options.actionLog) return log(`書き戻し ${JSON.stringify(entry)}`);
    try {
      options.actionLog(entry);
    } catch (e) {
      log(`actionLog: ${errorText(e)}`);
    }
  };
  /**
   * One action for this asker (docs/design/write-back.md 4 章), from its file on: the file, its connection, its roles,
   * the values, their candidates, then its statement in a transaction kept only with the rows `-- expect:` says.
   */
  const actAs = async (name: string, sent: Record<string, unknown>, asker: RequestAsker, mode: Mode, seen: (a: Action) => void): Promise<{ rows?: number }> => {
    const rel = `actions/${name}.sql`;
    if (!asker.viewer) throw notSignedIn(asker);
    const text = await readActionText(options.dir, name);
    // The roles first: someone who may not run it learns nothing more of it (its connection, its mistakes).
    const roles = actionRoles(text, rel);
    if (roles && !(await mayAct(roles, asker))) throw new HttpError(403, `${rel} をする役割がありません（利用者 ${asker.viewer.id}）`);
    const variable = writeVariable(connectionOf(text));
    const url = writeUrlOf(variable, rel);
    if (!url) throw new HttpError(404, `${rel} は使えません。書き込み用の接続先がありません（環境変数 ${variable}）`);
    const notYet = writeDialectProblem(dialectOf(url));
    if (notYet) throw new HttpError(500, `${rel}: ${notYet}（環境変数 ${variable}）`);
    const conn = await writeConnectionFor(variable, url);
    const action = parseAction(name, text, conn.dialect);
    seen(action);
    // access/user.sql only when a check needs more than the id (the roles were checked above)
    const needsMore = !action.roles.includes("*") || (action.user ?? []).some((a) => a !== "id");
    const viewer = needsMore ? await asker.resolved() : asker.viewer;
    const { values, checked } = actionValues(action, sent, rel);
    await checkCandidates(action, checked, asker, mode, rel);
    const bound = bindParameters(action, conn.dialect, values, { user: viewer, rel });
    const expect = action.expect;
    // Not stopped when the browser goes away: a write that runs to its end is kept (or rolled back) as a whole.
    const done = await turnOn(conn, undefined, queueTimeoutMs, BUSY_WRITE);
    let result: WriteResult;
    try {
      result = await conn.write(bound.sql, bound.params, {
        timeoutMs,
        accept: (rows) => !expect || (rows !== undefined && rows >= expect.min && rows <= expect.max),
      });
    } catch (e) {
      if (e instanceof ActionRefused) {
        if (e.detail && e.detail !== e.message) log(`${rel}: ${e.detail}`);
        throw new HttpError(422, e.message);
      }
      if (e instanceof WriteBusy) throw new HttpError(503, e.message);
      const detail = errorText(e);
      log(`${rel}: ${detail}`);
      throw new HttpError(500, options.exposeErrors ? `${rel}: ${detail}` : `${rel} を実行できませんでした（くわしくはサーバーのログにあります）`);
    } finally {
      done();
    }
    // CALL and EXEC: whatever count the driver gives, it is not the procedure's rows (docs: no `rows`)
    if (action.kind === "call" || action.kind === "exec") result = { ...result, rows: undefined };
    if (!result.committed) {
      throw new ActionConflict(
        `ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が ${result.rows ?? "?"} 行で、${rel} の -- expect: ${expect!.text} に合わないので取り消しました）`,
        result.rows,
      );
    }
    return result.rows === undefined ? {} : { rows: result.rows };
  };
  /** An action, recorded whatever comes of it. `get`: the checks before the file is read, and the request's name and values. */
  const actRecorded = async (asker: RequestAsker, mode: Mode, get: () => Promise<{ name: string; params: Record<string, unknown> }>): Promise<{ rows?: number }> => {
    const started = Date.now();
    let name: string | undefined;
    let sent: Record<string, unknown> | undefined;
    let action: Action | undefined;
    let rows: number | undefined;
    let status = 200;
    let error: string | undefined;
    try {
      ({ name, params: sent } = await get());
      const done = await actAs(name, sent, asker, mode, (a) => (action = a));
      rows = done.rows;
      return done;
    } catch (e) {
      status = e instanceof QueryAborted ? 499 : e instanceof HttpError || e instanceof DatasetError ? e.status : 500;
      error = recordedError(e, status, action);
      if (e instanceof ActionConflict) rows = e.rows;
      throw e;
    } finally {
      record({
        at: localTime(new Date(started)),
        ...(asker.viewer ? { user: asker.viewer.id } : {}),
        ...(name !== undefined ? { action: cutText(name) } : {}),
        ...(sent ? loggedValues(sent, action) : {}),
        ...(rows !== undefined ? { rows } : {}),
        status,
        ms: Date.now() - started,
        ...(error !== undefined ? { error } : {}),
      });
    }
  };
  /** `POST api/action`: `{ name, params }` → `{ rows }`. */
  const act = async (asked: Asked, asker: RequestAsker, mode: Mode): Promise<Answer> => {
    if (!(await actionsOpen())) throw new HttpError(404, "このサーバーでは書き戻し（actions/）を使えません");
    const done = await actRecorded(asker, mode, async () => {
      // Another site's page, then nobody signed in: before anything else is read (the body, the file's name).
      const cross = crossSiteProblem(asked.header, asked.host, allowedOrigins);
      if (cross) throw new HttpError(403, cross);
      if (!asker.viewer) throw notSignedIn(asker);
      const body = (await jsonBody(asked)) ?? {};
      if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "リクエストの JSON はオブジェクトで送ってください");
      const { name, params = {} } = body as Record<string, unknown>;
      if (typeof name !== "string" || !name) throw new HttpError(400, "name（actions/ の SQL ファイルの名前）がありません");
      if (typeof params !== "object" || params === null || Array.isArray(params)) throw new HttpError(400, "params はオブジェクトで送ってください");
      return { name, params: params as Record<string, unknown> };
    });
    return json(200, done);
  };
  const action = async (name: string, params: Record<string, unknown> = {}, request: RequestOptions = {}): Promise<{ rows?: number }> => {
    if (!(await actionsOpen())) throw new HttpError(404, "このサーバーでは書き戻し（actions/）を使えません");
    const asker = askerOf(request);
    return actRecorded(asker, await modeFor(asker), async () => {
      if (typeof params !== "object" || params === null || Array.isArray(params)) throw new HttpError(400, "params はオブジェクトで渡してください");
      return { name, params };
    });
  };

  const snapshots = createSnapshots({
    dir: options.dir,
    env,
    run: runJob,
    // a project that cannot be read now may be one that filters: on, rather than off
    rowLevel: () => modeOf().then((m) => m.on, () => true),
    log,
    exposeErrors: options.exposeErrors ?? false,
    ...(options.snapshotDir ? { outDir: options.snapshotDir } : {}),
  });

  // GET …/snapshots/<file>: the saved file (made first when missing), or in the dev server the rows as they are now.
  const snapshot = async (asked: Asked, file: string, asker: Asker, mode: Mode): Promise<Answer> => {
    // Signed in before it is made or read (only `-- access: all` SQL has snapshots in row-level mode).
    if (mode.on && !asker.job && !asker.viewer) throw notSignedIn(asker);
    const found = await snapshots.get(file);
    let handle: FileHandle | undefined;
    try {
      let at: Date;
      let size: number | undefined;
      if ("path" in found) {
        // Opened first, then its time and size: tomorrow's file renamed over it meanwhile does not mix with it.
        handle = await openFile(found.path, "r");
        const info = await handle.stat();
        at = info.mtime;
        size = info.size;
      } else {
        at = found.at;
      }
      const gz = /\bgzip\b/.test(asked.header("accept-encoding") ?? "");
      const headers: Record<string, string> = {
        "Content-Type": ARROW_STREAM,
        // Checked each time: the file changes every morning under the same name.
        "Cache-Control": "no-cache",
        "Last-Modified": at.toUTCString(),
        ...(found.rows !== undefined ? { "X-DevBI-Rows": String(found.rows) } : {}),
        Vary: "Accept-Encoding",
      };
      const since = Date.parse(asked.header("if-modified-since") ?? "");
      if (Number.isFinite(since) && Math.floor(at.getTime() / 1000) <= Math.floor(since / 1000)) return { status: 304, headers };
      if ("bytes" in found) {
        let bytes = found.bytes;
        if (gz && bytes.byteLength > 8192) {
          bytes = await gzipAsync(bytes, { level: 4 });
          headers["Content-Encoding"] = "gzip";
        }
        headers["Content-Length"] = String(bytes.byteLength);
        return { status: 200, headers, body: bytes };
      }
      const zip = gz && size! > 8192;
      if (zip) headers["Content-Encoding"] = "gzip";
      else headers["Content-Length"] = String(size!);
      if (asked.method === "HEAD") return { status: 200, headers };
      // The stream closes the file when it ends or the browser goes away (on Windows an open file cannot be replaced).
      const stream = handle!.createReadStream();
      handle = undefined;
      if (!zip) return { status: 200, headers, body: stream };
      const zipped = createGzip({ level: 4 });
      stream.on("error", (e) => zipped.destroy(e));
      zipped.on("close", () => stream.destroy());
      return { status: 200, headers, body: stream.pipe(zipped) };
    } finally {
      await handle?.close();
    }
  };

  /** The answer for an API path, or undefined for others. */
  const answer = async (asked: Asked, request: RequestOptions = {}): Promise<Answer | undefined> => {
    const m = apiPathPattern(options.describe).exec(asked.pathname);
    if (!m) return undefined;
    const { method } = asked;
    let a: Answer;
    try {
      const asker = askerOf(request);
      const mode = await modeFor(asker);
      if (m[2]) {
        if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "GET で呼んでください");
        let file: string;
        try {
          file = decodeURIComponent(m[2]);
        } catch {
          throw new HttpError(404, "スナップショットの名前を読めません");
        }
        a = await snapshot(asked, file, asker, mode);
      } else if (m[1] === "schema") {
        if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "GET で呼んでください");
        a = json(200, await schema(asker, mode));
      } else if (m[1] === "action") {
        if (method !== "POST") throw new HttpError(405, "POST で呼んでください");
        a = await act(asked, asker, mode);
      } else if (m[1] === "describe") {
        if (method !== "POST") throw new HttpError(405, "POST で呼んでください");
        if (mode.on && !asker.viewer) throw notSignedIn(asker);
        const { name } = ((await jsonBody(asked)) ?? {}) as { name?: unknown };
        if (typeof name !== "string" || !name) throw new HttpError(400, "name（api/ の SQL ファイルの名前）がありません");
        a = json(200, await describeAs(name, asker));
      } else {
        if (method !== "POST") throw new HttpError(405, "POST で呼んでください");
        const route = { query, rows, values, aggregate }[m[1] as "query" | "rows" | "values" | "aggregate"];
        a = await route(asked, asker, mode);
      }
    } catch (e) {
      // 499: the browser stopped asking (nobody reads the answer; the line says so in the log).
      const status = e instanceof QueryAborted ? 499 : e instanceof HttpError || e instanceof DatasetError ? e.status : 500;
      const message = (e as Error).message;
      if (status >= 500) log(message);
      // A 401 of DevBI's own says it knows row-level security (devbi-check --url; a login in front has its own 401).
      a = json(status, status === 401 ? { error: message, access: 1 } : e instanceof ActionConflict ? { error: message, rows: e.rows ?? null } : { error: message });
    }
    if (method === "HEAD" && a.body) {
      if (a.body instanceof Readable) a.body.destroy();
      a = { status: a.status, headers: a.headers };
    }
    return a;
  };

  return {
    async handle(req, res, request) {
      // The browser went away before the answer (another block, other filters): the database stops the SQL too.
      const gone = new AbortController();
      const onClose = () => {
        if (!res.writableFinished) gone.abort();
      };
      res.once("close", onClose);
      const signal = request?.signal ? AbortSignal.any([gone.signal, request.signal]) : gone.signal;
      let a: Answer | undefined;
      try {
        a = await answer(fromNode(req, signal), request);
      } finally {
        res.off("close", onClose);
      }
      if (!a) return false;
      res.writeHead(a.status, a.headers);
      if (a.body instanceof Readable) await pipeline(a.body, res).catch(() => undefined);
      else res.end(a.body);
      return true;
    },
    async fetch(request, asked) {
      const a = await answer(fromFetch(request, asked?.signal), asked);
      if (!a) return undefined;
      if (!(a.body instanceof Readable)) return new Response((a.body as Uint8Array<ArrayBuffer> | undefined) ?? null, { status: a.status, headers: a.headers });
      // A snapshot file: closed when the browser goes away, also before the server starts sending (Next.js then
      // never reads or cancels the body, and an open file cannot be replaced on Windows).
      const stream = a.body;
      const stop = () => stream.destroy();
      if (request.signal.aborted) {
        stop();
        return new Response(null, { status: a.status, headers: a.headers });
      }
      request.signal.addEventListener("abort", stop, { once: true });
      stream.once("close", () => request.signal.removeEventListener("abort", stop));
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array<ArrayBuffer>>, { status: a.status, headers: a.headers });
    },
    run,
    describe: (name) => describeAs(name),
    action,
    snapshots,
    async close() {
      snapshots.stop();
      await snapshots.idle();
      const all: Promise<{ close(): Promise<void> }>[] = [...connections.values(), ...writeConnections.values()];
      connections.clear();
      writeConnections.clear();
      await Promise.all(all.map((c) => c.then((x) => x.close()).catch(() => undefined)));
    },
  };
}

/** An origin as browsers send it (`https://host[:port]`: lower case, without a default port), or undefined. */
function originOf(text: string): string | undefined {
  try {
    const origin = new URL(text.trim()).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * Why a write is refused as coming from another site's page (docs/design/write-back.md 6.4), or undefined. Allowed: an
 * `Origin` in `allowed`; the browser's own `Sec-Fetch-Site: same-origin` (behind a proxy that changes the Host too);
 * without that header (older browsers), an `Origin` naming the host the request was sent to. Neither header: not a
 * browser's request from another site's page (those carry `Origin`), and JSON from another site's page needs the
 * server's leave first (CORS), which DevBI never gives.
 */
export function crossSiteProblem(header: (name: string) => string | undefined, host: string | undefined, allowed: ReadonlySet<string> = new Set()): string | undefined {
  const originText = header("origin")?.trim();
  const origin = originText ? originOf(originText) : undefined;
  if (origin && allowed.has(origin)) return undefined;
  const site = header("sec-fetch-site")?.trim().toLowerCase();
  const said = [site ? `Sec-Fetch-Site: ${site}` : "", originText ? `Origin: ${originText}` : ""].filter(Boolean).join("、");
  const refused = `ほかのサイトのページからの書き込みなので断りました（${logSafe(said)}）。埋め込み先のページから書くときは、そのオリジンを allowedOrigins（devbi-serve は --allowed-origin）に書きます`;
  if (site) return site === "same-origin" ? undefined : refused;
  if (!originText) return undefined;
  if (!origin || !host) return refused;
  // the host as the browser wrote it, with the origin's scheme (and its default port left out, as URL does)
  return originOf(`${new URL(origin).protocol}//${host.trim()}`) === origin ? undefined : refused;
}

/** Whether a value sent for a parameter of this type is a candidate, as its dataset's first column gives it. */
function sameValue(type: ParamType, sent: string | number | boolean, candidate: unknown): boolean {
  if (candidate === null || candidate === undefined) return false;
  switch (type) {
    case "text":
      return typeof candidate === "string" ? candidate === sent : ["number", "bigint", "boolean"].includes(typeof candidate) && String(candidate) === sent;
    case "integer":
    case "number":
      if (typeof candidate === "string") return candidate.trim() !== "" && Number(candidate) === sent;
      return (typeof candidate === "number" || typeof candidate === "bigint") && Number(candidate) === sent;
    case "date":
    case "datetime":
      return typeof candidate === "string" && sameTime(candidate, sent as string);
    case "boolean":
      return candidate === sent || (typeof candidate === "number" && candidate === (sent ? 1 : 0));
  }
}

/** Whether two dates or times are the same moment on the clock (`2026-04-01` and `2026-04-01 00:00:00.000` are). */
function sameTime(a: string, b: string): boolean {
  const norm = (t: string) => datetimeText(t.trim().replace("T", " "))?.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const x = norm(a);
  return x !== undefined && x === norm(b);
}

/** Text as the record keeps it: 200 characters at most. */
const cutText = (t: string) => (t.length > 200 ? `${t.slice(0, 200)}…` : t);
/** Most parameters one record keeps: a request may send many more than an action has. */
const MAX_LOGGED = 100;

/** A value as the record keeps it: text cut at 200 characters, lists item by item, anything else as its JSON, cut. */
function loggedValue(v: unknown): unknown {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return cutText(v);
  // every value a parameter takes (MAX_VALUES), not more
  if (Array.isArray(v)) return v.slice(0, MAX_VALUES).map(loggedValue);
  return cutText(JSON.stringify(v) ?? String(v));
}

/**
 * An action's error as the record keeps it. With `-- log: no-values`, none that may hold a value: a value that was
 * refused (its message quotes it) names only its parameter, and the database's own words (a 422's, a 500's) are left out.
 */
function recordedError(e: unknown, status: number, action: Action | undefined): string {
  const message = (e as Error).message;
  if (!action || action.logValues) return message;
  const rel = `actions/${action.name}.sql`;
  if (e instanceof ActionValueError) return `${rel}: パラメーター ${e.param} の値が合いません（-- log: no-values なので、値は記録しません）`;
  if (status === 422) return `${rel}: データベースが値を断りました（-- log: no-values なので、データベースの文は記録しません）`;
  if (status === 500) return `${rel} を実行できませんでした（-- log: no-values なので、くわしくはサーバーのログだけにあります）`;
  return message;
}

/** The values as sent, or only their names (`-- log: no-values`, or an action that could not be read). */
function loggedValues(sent: Record<string, unknown>, action: Action | undefined): Pick<ActionLogEntry, "params" | "names"> {
  const entries = Object.entries(sent).slice(0, MAX_LOGGED);
  if (action?.logValues) return { params: Object.fromEntries(entries.map(([k, v]) => [cutText(k), loggedValue(v)])) };
  return { names: entries.map(([k]) => cutText(k)) };
}

/** `2026-12-05T10:15:03+09:00`: the time in the server's time zone, with its offset. */
function localTime(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const o = Math.abs(offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(o / 60))}:${pad(o % 60)}`;
}
