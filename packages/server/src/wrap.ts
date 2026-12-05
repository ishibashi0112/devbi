/**
 * A dataset's SQL wrapped for the server-side table (docs/design/sql-datasets.md 8.4): its rows filtered, sorted and
 * paged by the database, counted, listed per column, and added up, without reading the SQL's grammar beyond the few
 * places that matter (a leading WITH, the final ORDER BY, TOP / LIMIT / OFFSET / FETCH, SQL Server's OPTION and FOR).
 */
import type { Dialect } from "./result.js";
import { tokens, type Token } from "./sqltext.js";

export class WrapError extends Error {}

/** One item of the dataset's final ORDER BY, when it names a result column (or its position). */
export interface OrderItem {
  /** The name as written, without its quotes; or undefined for a position. */
  name?: string;
  /** Whether it was quoted (then it matches the result column's name exactly). */
  quoted?: boolean;
  /** `ORDER BY 2`: the second result column (1-based). */
  position?: number;
  desc: boolean;
  /** `NULLS FIRST` / `NULLS LAST` as written (PostgreSQL, Oracle, SQLite). */
  nulls?: "FIRST" | "LAST";
}

export interface WrapParts {
  /** `WITH … AS (…)` before the main statement, or "" (SQL Server has no WITH inside a derived table). */
  head: string;
  /** The main statement: without its final ORDER BY when nothing limits its rows, and without SQL Server's OPTION. */
  body: string;
  /** SQL Server's `OPTION (…)` at the end, which goes to the end of the wrapped statement. Else "". */
  option: string;
  /**
   * The final ORDER BY's items, when each is a result column's name or position: the order the table keeps when the
   * viewer has not sorted. Undefined: none, or one with an expression or a table's column (`o.order_date`).
   */
  order?: OrderItem[];
  /** There is a final ORDER BY that names something other than result columns (devbi-check says so). */
  orderNotByColumns?: boolean;
}

/** What may follow the final ORDER BY and limit the rows (SQL Server: OFFSET … FETCH; LIMIT is a plain name there). */
const limitingAfter = (dialect: Dialect) => (dialect === "mssql" ? new Set(["OFFSET", "FETCH"]) : new Set(["LIMIT", "OFFSET", "FETCH"]));
const SET_OPERATORS = new Set(["UNION", "INTERSECT", "EXCEPT", "MINUS"]);

/** A keyword, not a name after a dot (`t.offset`). */
const isWord = (list: Token[], k: number, words: Set<string>) => list[k]!.kind === "word" && words.has(list[k]!.upper) && list[k - 1]?.text !== ".";

/** The pieces of a dataset's SQL (with its `:name` parameters still in it). Throws WrapError for SQL it cannot wrap. */
export function wrapParts(sql: string, dialect: Dialect): WrapParts {
  const all = tokens(sql, dialect);
  const top = all.filter((t) => t.depth === 0);
  let headEnd = 0;
  let mainFrom = 0;
  if (top[0]?.upper === "WITH") {
    const main = mainStart(all);
    if (main === undefined) throw new WrapError("先頭の WITH のあとの SELECT が見つかりません");
    headEnd = main.start;
    mainFrom = all.indexOf(main);
  }
  const rest = all.slice(mainFrom);
  const restTop = rest.filter((t) => t.depth === 0);
  for (let k = 0; k < restTop.length - 1; k++) {
    if (restTop[k]!.upper === "FOR" && /^(XML|JSON|BROWSE)$/.test(restTop[k + 1]!.upper)) {
      throw new WrapError(`FOR ${restTop[k + 1]!.upper} の SQL は、サーバーで絞る表にできません`);
    }
  }
  let end = sql.length;
  let option = "";
  if (dialect === "mssql") {
    const at = restTop.findIndex((t, k) => t.upper === "OPTION" && restTop[k + 1]?.text === "(");
    if (at >= 0) {
      option = sql.slice(restTop[at]!.start).trim();
      end = restTop[at]!.start;
    }
  }
  const inBody = restTop.filter((t) => t.end <= end);
  const after = limitingAfter(dialect);
  // The last ORDER BY at the main statement's level (a window's or an aggregate's is inside parentheses).
  let orderAt = -1;
  for (let k = inBody.length - 2; k >= 0; k--) {
    if (inBody[k]!.upper === "ORDER" && inBody[k + 1]!.upper === "BY") {
      orderAt = k;
      break;
    }
  }
  let order: OrderItem[] | undefined;
  let orderNotByColumns = false;
  let bodyEnd = end;
  if (orderAt >= 0) {
    // Its items run to the end, or to what limits the rows (LIMIT, OFFSET, FETCH)
    const tail = all.filter((t) => t.start >= inBody[orderAt + 1]!.end && t.end <= end);
    const stop = tail.findIndex((t, k) => t.depth === 0 && isWord(tail, k, after));
    const items = stop >= 0 ? tail.slice(0, stop) : tail;
    const limiting = stop >= 0 || picks(inBody, dialect);
    order = orderItems(items);
    orderNotByColumns = order === undefined;
    // Without TOP, LIMIT, OFFSET or FETCH, the order of a derived table's rows means nothing (and SQL Server refuses
    // it): taken out. With one of them it decides which rows are there, so it stays.
    if (!limiting) bodyEnd = inBody[orderAt]!.start;
  }
  return {
    head: sql.slice(0, headEnd).trimEnd(),
    body: sql.slice(headEnd, bodyEnd).trim(),
    option,
    ...(order ? { order } : {}),
    ...(orderNotByColumns ? { orderNotByColumns } : {}),
  };
}

/**
 * The main statement (its tokens outside parentheses) picks its rows by its ORDER BY other than with LIMIT, OFFSET or
 * FETCH: SQL Server's `SELECT TOP n` (of the whole statement, not of one SELECT of a UNION), PostgreSQL's
 * `SELECT DISTINCT ON (…)` (which row of each is kept).
 */
function picks(top: Token[], dialect: Dialect): boolean {
  if (top.some((t, k) => isWord(top, k, SET_OPERATORS))) return false;
  const select = top.findIndex((t) => t.upper === "SELECT");
  if (select < 0) return false;
  let k = select + 1;
  if (dialect === "mssql") {
    if (top[k]?.upper === "ALL" || top[k]?.upper === "DISTINCT") k++;
    return top[k]?.upper === "TOP";
  }
  return dialect === "postgres" && top[k]?.upper === "DISTINCT" && top[k + 1]?.upper === "ON";
}

/** Where the main statement starts after `WITH a AS (…), b (x, y) AS MATERIALIZED (…)`. */
function mainStart(all: Token[]): Token | undefined {
  let k = 1;
  if (all[k]?.upper === "RECURSIVE") k++;
  for (;;) {
    // name [(columns)] AS [NOT] [MATERIALIZED] ( … )
    if (!all[k] || (all[k]!.kind !== "word" && all[k]!.kind !== "name")) return undefined;
    k++;
    if (all[k]?.text === "(") k = closing(all, k) + 1;
    if (all[k]?.upper !== "AS") return undefined;
    k++;
    if (all[k]?.upper === "NOT") k++;
    if (all[k]?.upper === "MATERIALIZED") k++;
    if (all[k]?.text !== "(") return undefined;
    k = closing(all, k) + 1;
    if (all[k]?.text === ",") {
      k++;
      continue;
    }
    return all[k];
  }
}

/** The index of the `)` that closes the `(` at index k. */
function closing(all: Token[], k: number): number {
  const depth = all[k]!.depth;
  for (let j = k + 1; j < all.length; j++) if (all[j]!.text === ")" && all[j]!.depth === depth) return j;
  return all.length;
}

/** The items of an ORDER BY, when each is a name or a position with ASC / DESC / NULLS FIRST / LAST. */
function orderItems(items: Token[]): OrderItem[] | undefined {
  const out: OrderItem[] = [];
  let k = 0;
  while (k < items.length) {
    const t = items[k]!;
    if (t.depth !== 0) return undefined;
    let item: OrderItem;
    if (t.kind === "number" && /^\d+$/.test(t.text)) item = { position: Number(t.text), desc: false };
    else if (t.kind === "word" && !RESERVED.has(t.upper)) item = { name: t.text, desc: false };
    else if (t.kind === "name") item = { name: unquote(t.text), quoted: true, desc: false };
    else return undefined;
    k++;
    if (items[k]?.upper === "ASC" || items[k]?.upper === "DESC") item.desc = items[k++]!.upper === "DESC";
    if (items[k]?.upper === "NULLS" && (items[k + 1]?.upper === "FIRST" || items[k + 1]?.upper === "LAST")) {
      item.nulls = items[k + 1]!.upper as "FIRST" | "LAST";
      k += 2;
    }
    out.push(item);
    if (k === items.length) break;
    if (items[k]?.text !== ",") return undefined;
    k++;
  }
  return out.length ? out : undefined;
}

/** Words that are not a column's name in an ORDER BY (CASE …, NULL, a function's name comes before a `(`). */
const RESERVED = new Set(["CASE", "NULL", "SELECT", "COALESCE", "ISNULL", "NVL", "IIF", "CAST", "CONVERT"]);

function unquote(text: string): string {
  const q = text[0]!;
  const close = q === "[" ? "]" : q;
  return text.slice(1, -1).split(close + close).join(close);
}

/** A result column's name in the database's quotes. */
export function quoteName(name: string, dialect: Dialect): string {
  switch (dialect) {
    case "mssql":
      return `[${name.replace(/]/g, "]]")}]`;
    case "mysql":
      return `\`${name.replace(/`/g, "``")}\``;
    default:
      return `"${name.replace(/"/g, '""')}"`;
  }
}

/** The name of the derived table the dataset's rows are in (Oracle's unquoted names start with a letter). */
export const DERIVED = "devbi_d";

/**
 * The statement around the dataset: `<head> SELECT <select> FROM (<body>) devbi_d <tail> <option>`. `tail` is what
 * DevBI adds after the derived table ({@link tailOf}); a marker there lets the dataset's parameters be bound first
 * and DevBI's own placeholders be numbered after them.
 */
export function wrapStatement(parts: WrapParts, select: string, tail: string): string {
  const lines: string[] = [];
  if (parts.head) lines.push(parts.head);
  // A new line after the body: one that ends in a `--` comment does not swallow the parenthesis.
  lines.push(`SELECT ${select} FROM (`, parts.body, `) ${DERIVED}`);
  if (tail) lines.push(tail);
  if (parts.option) lines.push(parts.option);
  return lines.join("\n");
}

/**
 * WHERE, ORDER BY and the page. `where` and `orderBy`: pieces DevBI made (values as placeholders). `page`: whole numbers
 * of rows to skip and to read, written as numbers (MySQL refuses a placeholder there; these are the server's own).
 */
export function tailOf(dialect: Dialect, query: { where?: string[]; orderBy?: string[]; page?: { offset: number; limit: number } }): string {
  const lines: string[] = [];
  if (query.where?.length) lines.push(` WHERE ${query.where.join("\n   AND ")}`);
  if (query.orderBy?.length) lines.push(` ORDER BY ${query.orderBy.join(", ")}`);
  if (query.page) {
    const { offset, limit } = query.page;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) || offset < 0 || limit < 0) throw new WrapError("ページの位置が数ではありません");
    lines.push(dialect === "mssql" || dialect === "oracle" ? ` OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY` : ` LIMIT ${limit} OFFSET ${offset}`);
  }
  return lines.join("\n");
}
