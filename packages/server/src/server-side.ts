/**
 * The server-side table's requests (docs/design/sql-datasets.md 8.3, 8.5): the spreadsheet-grid's filters, sort and
 * search box, checked against a fixed shape and the dataset's result columns, made into WHERE and ORDER BY with every
 * value a placeholder. Nothing from the browser is written into the SQL but a result column's name, in quotes.
 */
import { randomUUID } from "node:crypto";
import { bindParameters, DatasetError, driverValue, placeholderOf, typedPlace, type BindOptions, type Dataset } from "./datasets.js";
import type { ColumnType, Dialect } from "./result.js";
import { MAX_PLACEHOLDERS, type ParamType } from "./params.js";
import { quoteName, wrapStatement, type OrderItem, type WrapParts } from "./wrap.js";

/** A result column, as the database describes it (`type` undefined: only its values tell, as SQLite's expressions). */
export interface ColumnInfo {
  name: string;
  type?: ColumnType | undefined;
  /** The database's name for its type (`nvarchar(20)`, `datetimeoffset(7)`, `character(5)`), where it says one. */
  dbType?: string | undefined;
}

/** Blank as the grid has it (JavaScript's trim(), for the characters a database's text holds): spaces, U+3000, tabs, line ends. */
export const BLANK_TEXT = /^[ \u3000\t\r\n]*$/;

/** The most rows one `api/rows` request reads. */
export const MAX_BLOCK = 1000;
/** The most values `api/values` lists. */
export const MAX_LIST = 1000;
/** The most values one column's filter may pick. */
export const MAX_FILTER_VALUES = 1000;
/** The longest text a filter, the search box or a list's search may hold. */
export const MAX_FILTER_TEXT = 1000;
export const AGGREGATES = ["sum", "avg", "min", "max", "count"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

const bad = (message: string) => new DatasetError(message, 400);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A value as a message shows it: as JSON, cut at `n` characters ("（なし）" when it was not sent). */
const shown = (v: unknown, n: number) => (v === undefined ? "（なし）" : JSON.stringify(v).slice(0, n));

/** The day after a `YYYY-MM-DD` (the end of a day range is the next day's 0:00, not included). */
function nextDay(key: string): string {
  const [, y, m, d] = DATE_KEY.exec(key)!;
  const t = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + 1));
  return t.toISOString().slice(0, 10);
}

function dateKey(v: unknown, what: string): string {
  if (typeof v !== "string") throw bad(`${what}: 日付は "2026-04-01" の形の文字で送ってください`);
  const m = DATE_KEY.exec(v);
  const ok = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === v;
  if (!ok) throw bad(`${what}: ${shown(v, 40)} は日付（2026-04-01 の形）ではありません`);
  return v;
}

function numberOf(v: unknown, what: string): number | string {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v.trim())) {
    const t = v.trim();
    // A whole number past 2^53 stays text, exact (the database reads it as a number).
    if (/^[+-]?\d+$/.test(t) && !Number.isSafeInteger(Number(t))) return t;
    if (Number.isFinite(Number(t))) return Number(t);
  }
  throw bad(`${what}: ${shown(v, 40)} は数ではありません`);
}

function textOf(v: unknown, what: string): string {
  if (typeof v !== "string") throw bad(`${what}: 文字で送ってください`);
  if (v.length > MAX_FILTER_TEXT) throw bad(`${what}: 文字が長すぎます（${MAX_FILTER_TEXT.toLocaleString("en-US")} 文字まで）`);
  return v;
}

/** Placeholders for the values DevBI adds, numbered after the dataset's own (`$5`, `@p5`, `:p5`; `?` in order). */
export class Binder {
  readonly params: unknown[];
  constructor(
    readonly dialect: Dialect,
    first: unknown[] = [],
  ) {
    this.params = [...first];
  }
  /** The value's place in the SQL, with the cast its type needs (PostgreSQL casts every typed value). */
  add(value: string | number | boolean | null, type?: ParamType): string {
    return typedPlace(this.dialect, type, this.place(value), value);
  }
  /** The value's place, without a cast (the database takes it as what it is compared with). */
  place(value: string | number | boolean | null): string {
    return placeholderOf(this.dialect, this.params.push(driverValue(this.dialect, value)));
  }
}

type Kind = "number" | "text" | "date" | "bool";

/** What the WHERE treats a column as: its type when the database says, else the filter's kind (SQLite's expressions). */
function kindOf(col: ColumnInfo, fallback: Kind): Kind {
  switch (col.type) {
    case "int":
    case "float":
      return "number";
    case "date":
    case "timestamp":
      return "date";
    case "bool":
      return "bool";
    case "string":
      return "text";
    default:
      return fallback;
  }
}

/** The type's name without its size, in lower case (`character varying(20)` → `character varying`). */
const baseOf = (col: ColumnInfo) => (col.dbType ?? "").replace(/\(.*$/, "").trim().toLowerCase();

/** Types a database cannot sort, compare for equality, or list with DISTINCT. */
const UNORDERABLE: Partial<Record<Dialect, RegExp>> = {
  postgres: /^(json|xml)$/,
  oracle: /^(n?clob|blob|bfile|long( raw)?)$/,
  mssql: /^(n?text|image|xml)$/,
};

/** PostgreSQL's text types: a value is compared as one (`char(5)` with its padding as the database does). */
const PG_TEXT = /^(text|character varying|varchar|character|char|bpchar|name|citext)$/;

/** Each database's characters a blank may hold besides spaces (U+3000, tab, LF, CR). */
const BLANK_CHARS: Record<Dialect, string[]> = {
  postgres: ["' '", "chr(12288)", "chr(9)", "chr(10)", "chr(13)"],
  sqlite: ["' '", "char(12288)", "char(9)", "char(10)", "char(13)"],
  mssql: ["N' '", "NCHAR(12288)", "NCHAR(9)", "NCHAR(10)", "NCHAR(13)"],
  oracle: ["' '", "UNISTR('\\3000')", "CHR(9)", "CHR(10)", "CHR(13)"],
  mysql: ["' '", "_utf8mb4 X'E38080'", "_utf8mb4 X'09'", "_utf8mb4 X'0A'", "_utf8mb4 X'0D'"],
};

/** Reading a request against the dataset's result columns, and writing its SQL pieces for one database. */
export class ServerSideSql {
  private readonly byName = new Map<string, ColumnInfo>();
  constructor(
    readonly dialect: Dialect,
    readonly columns: ColumnInfo[],
    readonly rel: string,
  ) {
    for (const c of columns) this.byName.set(c.name, c);
  }

  /** A result column by its exact name (what the grid's column key is). 400 for any other. */
  column(name: unknown, what = "列"): ColumnInfo {
    if (typeof name !== "string" || !this.byName.has(name)) {
      throw bad(`${this.rel}: ${what} ${shown(name, 80)} は結果の列にありません（列: ${this.columns.map((c) => c.name).join(", ")}）`);
    }
    return this.byName.get(name)!;
  }

  q(col: ColumnInfo): string {
    return quoteName(col.name, this.dialect);
  }

  /** The column as text for LIKE and blanks (PostgreSQL: a uuid or json column has no LOWER). */
  private asText(col: ColumnInfo): string {
    return this.dialect === "postgres" ? `CAST(${this.q(col)} AS text)` : this.q(col);
  }

  /**
   * Blank as the grid has it: NULL, or text of spaces only ({@link BLANK_TEXT}). Those characters taken out, nothing is
   * left (REPLACE is in every database and version; Oracle's '' is NULL).
   */
  private blank(col: ColumnInfo, kind: Kind): string {
    const x = this.q(col);
    if (kind !== "text") return `${x} IS NULL`;
    let left = this.asText(col);
    for (const c of BLANK_CHARS[this.dialect]) left = this.dialect === "oracle" ? `REPLACE(${left}, ${c})` : `REPLACE(${left}, ${c}, '')`;
    return this.dialect === "oracle" ? `${left} IS NULL` : `(${x} IS NULL OR ${left} = ${this.dialect === "mssql" ? "N''" : "''"})`;
  }

  /** 400 for a column the database cannot sort or list (PostgreSQL's json, Oracle's CLOB, SQL Server's ntext). */
  private orderable(col: ColumnInfo, what: string): void {
    if (UNORDERABLE[this.dialect]?.test(baseOf(col))) throw bad(`${this.rel}: 列 ${col.name}（${col.dbType}）は${what}に使えません`);
  }

  /** A number's place, as the column's type where the database compares strictly (an index stays usable). */
  private num(col: ColumnInfo, v: number | string, b: Binder): string {
    const base = baseOf(col);
    if (this.dialect === "postgres") {
      const whole = typeof v === "number" ? Number.isInteger(v) : /^[+-]?\d+$/.test(v);
      const type = /^(smallint|integer|bigint|int[248]?)$/.test(base)
        ? whole
          ? "bigint"
          : "numeric"
        : /^(real|float4)$/.test(base)
          ? "real"
          : /^(double precision|float8)$/.test(base)
            ? "double precision"
            : "numeric";
      return `CAST(${b.place(v)} AS ${type})`;
    }
    // a real is 0.1f, not the double 0.1
    if (this.dialect === "mssql" && base === "real") return `CAST(${b.place(v)} AS real)`;
    return b.add(v, "number");
  }

  /** The column for comparing with days: Oracle's TIMESTAMP WITH TIME ZONE in UTC, as DevBI shows it. */
  private moment(col: ColumnInfo): string {
    if (this.dialect === "oracle" && /time zone/.test(baseOf(col))) return `SYS_EXTRACT_UTC(${this.q(col)})`;
    return this.q(col);
  }

  /** Case aside, as the grid compares. The pattern's own `%` `_` are escaped by {@link escapeLike}. */
  private like(col: ColumnInfo, pattern: string, b: Binder): string {
    return `LOWER(${this.asText(col)}) LIKE LOWER(${b.add(pattern, "text")}) ESCAPE '!'`;
  }

  /** `!` escapes (not `\`, which MySQL's quotes read their own way); SQL Server's LIKE also has [ ] sets. */
  private escapeLike(text: string): string {
    const special = this.dialect === "mssql" ? /[!%_[]/g : /[!%_]/g;
    return text.replace(special, (c) => `!${c}`);
  }

  /** One value of a set (always text in the grid), as the column's type. */
  private setValue(col: ColumnInfo, kind: Kind, v: string, b: Binder): string {
    const what = `${this.rel}: 列 ${col.name} の絞り込みの値`;
    switch (kind) {
      case "number":
        return this.num(col, numberOf(v, what), b);
      case "bool": {
        const t = v.toLowerCase();
        if (!["true", "false", "1", "0", "はい", "いいえ"].includes(t)) throw bad(`${what}: ${shown(v, 40)} は真偽ではありません`);
        return b.add(t === "true" || t === "1" || t === "はい", "boolean");
      }
      default:
        // PostgreSQL: as the column's own text type (char(5) compared as the database does); other types as text
        if (this.dialect === "postgres" && PG_TEXT.test(baseOf(col))) return b.place(textOf(v, what));
        return b.add(textOf(v, what), "text");
    }
  }

  /** `include` / `exclude` of a value list (`''` = blank). */
  private set(col: ColumnInfo, kind: Kind, set: unknown, b: Binder): string | undefined {
    if (set === null || set === undefined) return undefined;
    if (!isObject(set)) throw bad(`${this.rel}: 列 ${col.name} の set はオブジェクトで送ってください`);
    const mode = set.mode ?? "include";
    if (mode !== "include" && mode !== "exclude") throw bad(`${this.rel}: 列 ${col.name} の set.mode ${shown(mode, 40)} は使えません（include か exclude）`);
    if (!Array.isArray(set.values)) throw bad(`${this.rel}: 列 ${col.name} の set.values は配列で送ってください`);
    if (set.values.length > MAX_FILTER_VALUES) throw bad(`${this.rel}: 列 ${col.name} の絞り込みの値が多すぎます（${MAX_FILTER_VALUES.toLocaleString("en-US")} 個まで）`);
    const values = set.values.map((v) => textOf(v, `${this.rel}: 列 ${col.name} の絞り込みの値`));
    const blank = values.includes("");
    const others = values.filter((v) => v !== "");
    const x = this.q(col);
    const terms: string[] = [];
    if (kind === "date") {
      // A day each, whether the column holds dates or dates and times
      const m = this.moment(col);
      for (const v of others) {
        const day = dateKey(v, `${this.rel}: 列 ${col.name} の絞り込みの値`);
        // (Oracle's DATE holds a time too)
        terms.push(col.type === "date" && this.dialect !== "oracle" ? `${x} = ${b.add(day, "date")}` : `(${m} >= ${b.add(day, "date")} AND ${m} < ${b.add(nextDay(day), "date")})`);
      }
    } else if (others.length) {
      this.orderable(col, "値の一覧での絞り込み");
      // PostgreSQL compares other types (uuid, jsonb…) as text
      const target = this.dialect === "postgres" && kind === "text" && !PG_TEXT.test(baseOf(col)) ? this.asText(col) : x;
      terms.push(`${target} IN (${others.map((v) => this.setValue(col, kind, v, b)).join(", ")})`);
    }
    if (mode === "include") {
      if (blank) terms.push(this.blank(col, kind));
      return terms.length ? `(${terms.join(" OR ")})` : "1 = 0";
    }
    // exclude: what is not picked (a NULL is not "in" a list: it stays unless blank is excluded)
    const parts: string[] = [];
    if (blank) parts.push(`NOT ${this.blank(col, kind)}`);
    else if (terms.length) parts.push(`${x} IS NULL`);
    if (!terms.length) return parts.length ? parts[0] : undefined;
    const notIn = `NOT (${terms.join(" OR ")})`;
    return blank ? `(${parts[0]} AND ${notIn})` : `(${parts[0]} OR ${notIn})`;
  }

  private numberCondition(col: ColumnInfo, c: Record<string, unknown>, b: Binder): string {
    const x = this.q(col);
    const what = `${this.rel}: 列 ${col.name} の条件`;
    switch (c.mode) {
      case "blank":
        return `${x} IS NULL`;
      case "notBlank":
        return `${x} IS NOT NULL`;
      case "range":
        return `(${x} >= ${this.num(col, numberOf(c.min, what), b)} AND ${x} <= ${this.num(col, numberOf(c.max, what), b)})`;
      case "comparison": {
        const ops: Record<string, string> = { ">": ">", ">=": ">=", "<": "<", "<=": "<=", "=": "=", "!=": "<>" };
        const op = typeof c.operator === "string" && Object.hasOwn(ops, c.operator) ? ops[c.operator] : undefined;
        if (!op) throw bad(`${what}: operator ${shown(c.operator, 20)} は使えません`);
        return `${x} ${op} ${this.num(col, numberOf(c.value, what), b)}`;
      }
      default:
        throw bad(`${what}: mode ${shown(c.mode, 20)} は使えません`);
    }
  }

  private textCondition(col: ColumnInfo, kind: Kind, c: Record<string, unknown>, b: Binder): string {
    const what = `${this.rel}: 列 ${col.name} の条件`;
    if (c.mode === "blank") return this.blank(col, kind);
    if (c.mode === "notBlank") return `NOT ${this.blank(col, kind)}`;
    if (kind === "bool") throw bad(`${what}: 真偽の列は、値の一覧か空・空でないで絞ります`);
    const v = textOf(c.value, what);
    const e = this.escapeLike(v);
    switch (c.mode) {
      case "contains":
        return this.like(col, `%${e}%`, b);
      case "startsWith":
        return this.like(col, `${e}%`, b);
      case "endsWith":
        return this.like(col, `%${e}`, b);
      case "equals":
        return this.like(col, e, b);
      default:
        throw bad(`${what}: mode ${shown(c.mode, 20)} は使えません`);
    }
  }

  private dateCondition(col: ColumnInfo, c: Record<string, unknown>, b: Binder): string {
    const x = this.moment(col);
    const what = `${this.rel}: 列 ${col.name} の条件`;
    const day = (v: unknown) => dateKey(v, what);
    switch (c.mode) {
      case "blank":
        return `${x} IS NULL`;
      case "notBlank":
        return `${x} IS NOT NULL`;
      case "range": {
        let [from, to] = [day(c.from), day(c.to)];
        if (from > to) [from, to] = [to, from];
        return `(${x} >= ${b.add(from, "date")} AND ${x} < ${b.add(nextDay(to), "date")})`;
      }
      case "onOrAfter":
        return `${x} >= ${b.add(day(c.value), "date")}`;
      case "onOrBefore":
        return `${x} < ${b.add(nextDay(day(c.value)), "date")}`;
      case "equals": {
        const d = day(c.value);
        return `(${x} >= ${b.add(d, "date")} AND ${x} < ${b.add(nextDay(d), "date")})`;
      }
      case "notEquals": {
        const d = day(c.value);
        return `(${x} < ${b.add(d, "date")} OR ${x} >= ${b.add(nextDay(d), "date")})`;
      }
      case "preset":
        throw bad(`${what}: 今日・今月などは、ブラウザで日付の範囲にしてから送ってください`);
      default:
        throw bad(`${what}: mode ${shown(c.mode, 20)} は使えません`);
    }
  }

  /** One column's filter (`numberSet`, `textSet`, `dateSet`: the kinds DevBI's table sets). */
  private filter(name: string, value: unknown, b: Binder): string[] {
    const col = this.column(name, "絞り込みの列");
    if (!isObject(value)) throw bad(`${this.rel}: 列 ${name} の絞り込みはオブジェクトで送ってください`);
    const fallback: Record<string, Kind> = { numberSet: "number", textSet: "text", dateSet: "date" };
    if (typeof value.kind !== "string" || !Object.hasOwn(fallback, value.kind)) {
      throw bad(`${this.rel}: 列 ${name} の絞り込みの kind ${shown(value.kind, 20)} は使えません（numberSet・textSet・dateSet）`);
    }
    const kind = kindOf(col, fallback[value.kind]!);
    const want = value.kind === "numberSet" ? ["number"] : value.kind === "dateSet" ? ["date"] : ["text", "bool"];
    if (!want.includes(kind)) throw bad(`${this.rel}: 列 ${name} は ${value.kind} では絞れません（列の型が違います）`);
    const out: string[] = [];
    const c = value.condition;
    if (c !== null && c !== undefined) {
      if (!isObject(c)) throw bad(`${this.rel}: 列 ${name} の condition はオブジェクトで送ってください`);
      out.push(kind === "number" ? this.numberCondition(col, c, b) : kind === "date" ? this.dateCondition(col, c, b) : this.textCondition(col, kind, c, b));
    }
    const s = this.set(col, kind, value.set, b);
    if (s) out.push(s);
    return out;
  }

  /**
   * The WHERE of the table's filters and search box. `except`: a column whose own filter is left out (its list of
   * values shows what the other filters leave).
   */
  where(body: Record<string, unknown>, b: Binder, except?: string): string[] {
    const out: string[] = [];
    const filters = body.columnFilters;
    if (filters !== undefined && filters !== null) {
      if (!isObject(filters)) throw bad(`${this.rel}: columnFilters はオブジェクトで送ってください`);
      for (const [name, value] of Object.entries(filters)) if (name !== except) out.push(...this.filter(name, value, b));
    }
    const text = body.globalText;
    if (text !== undefined && text !== null) {
      const t = textOf(text, `${this.rel}: globalText`).trim();
      // The text columns only: a number's or a date's text in the database is not what the table shows. A column
      // whose type only its values tell (SQLite's expressions) is searched too.
      const cols = this.columns.filter((c) => c.type === "string" || c.type === undefined);
      if (t) out.push(cols.length ? `(${cols.map((c) => this.like(c, `%${this.escapeLike(t)}%`, b)).join(" OR ")})` : "1 = 0");
    }
    return out;
  }

  /** Text, or a column whose type only its values tell (blanks may be '' there too). */
  private textish(col: ColumnInfo): Kind {
    return col.type === "string" || col.type === undefined ? "text" : "number";
  }

  /** The order of one column: blanks last whichever way (as the grid sorts), then the values. */
  private sortBy(col: ColumnInfo, desc: boolean): string[] {
    this.orderable(col, "並べ替え");
    const blank = this.blank(col, this.textish(col));
    return [`CASE WHEN ${blank} THEN 1 ELSE 0 END`, `${this.q(col)} ${desc ? "DESC" : "ASC"}`];
  }

  /**
   * A `-- key:` column: its exact name, else the one column whose name differs only in case (Oracle gives an unquoted
   * name in capitals).
   */
  keyColumn(name: string): ColumnInfo {
    const exact = this.byName.get(name);
    if (exact) return exact;
    const loose = this.columns.filter((c) => c.name.toLowerCase() === name.toLowerCase());
    if (loose.length === 1) return loose[0]!;
    return this.column(name, "-- key: の列");
  }

  /**
   * ORDER BY: the viewer's sort, else the dataset's own ORDER BY when it names result columns, then the `-- key:`
   * columns (one order for every page).
   */
  orderBy(sort: unknown, own: OrderItem[] | undefined, key: string[]): string[] {
    const out: string[] = [];
    const used = new Set<string>();
    if (sort !== undefined && sort !== null) {
      if (!Array.isArray(sort)) throw bad(`${this.rel}: sort は配列で送ってください`);
      if (sort.length > this.columns.length) throw bad(`${this.rel}: sort が多すぎます`);
      for (const s of sort) {
        if (!isObject(s)) throw bad(`${this.rel}: sort の要素は { columnKey, direction } で送ってください`);
        const col = this.column(s.columnKey, "並べ替えの列");
        if (s.direction !== "asc" && s.direction !== "desc") throw bad(`${this.rel}: 並べ替えの向き ${shown(s.direction, 20)} は使えません（asc か desc）`);
        if (used.has(col.name)) continue;
        used.add(col.name);
        out.push(...this.sortBy(col, s.direction === "desc"));
      }
    }
    // Then the dataset's own order (rows the viewer's sort ties keep it, as in the browser), then the key.
    if (own) {
      for (const item of this.ownOrder(own) ?? []) {
        if (used.has(item.col.name)) continue;
        used.add(item.col.name);
        out.push(`${this.q(item.col)} ${item.desc ? "DESC" : "ASC"}${item.nulls ? ` NULLS ${item.nulls}` : ""}`);
      }
    }
    for (const k of key) {
      const col = this.keyColumn(k);
      if (used.has(col.name)) continue;
      used.add(col.name);
      out.push(`${this.q(col)} ASC`);
    }
    return out;
  }

  /** The dataset's ORDER BY as result columns, or undefined when one item is not one. */
  ownOrder(own: OrderItem[]): { col: ColumnInfo; desc: boolean; nulls?: "FIRST" | "LAST" }[] | undefined {
    const out: { col: ColumnInfo; desc: boolean; nulls?: "FIRST" | "LAST" }[] = [];
    for (const item of own) {
      let col: ColumnInfo | undefined;
      if (item.position !== undefined) col = this.columns[item.position - 1];
      else {
        const exact = this.byName.get(item.name!);
        const loose = this.columns.filter((c) => c.name.toLowerCase() === item.name!.toLowerCase());
        col = exact ?? (loose.length === 1 ? loose[0] : undefined);
      }
      if (!col) return undefined;
      out.push({ col, desc: item.desc, ...(item.nulls ? { nulls: item.nulls } : {}) });
    }
    return out;
  }

  /**
   * A column's values as its filter's list has them: a column of dates and times by day (Oracle's DATE holds a time
   * too), and every blank text as NULL (one blank in the list, whether NULL, '' or spaces).
   */
  listed(col: ColumnInfo): { expr: string; byDay: boolean } {
    this.orderable(col, "値の一覧");
    if (col.type === "timestamp" || (col.type === "date" && this.dialect === "oracle")) return { expr: this.dayOf(col), byDay: true };
    if (this.textish(col) === "text") return { expr: `CASE WHEN ${this.blank(col, "text")} THEN NULL ELSE ${this.q(col)} END`, byDay: false };
    return { expr: this.q(col), byDay: false };
  }

  /** A day of a column that holds dates and times (for its list of values). */
  dayOf(col: ColumnInfo): string {
    const x = this.q(col);
    switch (this.dialect) {
      case "oracle":
        return `TRUNC(${this.moment(col)})`;
      case "mssql":
        // a moment with its offset: its day in UTC, as DevBI shows it
        return /^datetimeoffset$/.test(baseOf(col)) ? `CAST(SWITCHOFFSET(${x}, '+00:00') AS date)` : `CAST(${x} AS date)`;
      case "mysql":
        return `DATE(${x})`;
      case "sqlite":
        return `substr(${x}, 1, 10)`;
      default:
        return `CAST(${x} AS date)`;
    }
  }

  /** `SUM(x)` and the others, as the database adds up without running over (SQL Server's SUM(int), AVG of whole numbers). */
  aggregate(col: ColumnInfo, fn: Aggregate): string {
    const x = this.q(col);
    const numeric = col.type === undefined || col.type === "int" || col.type === "float" || col.type === "null";
    if ((fn === "sum" || fn === "avg") && !numeric) throw bad(`${this.rel}: 列 ${col.name} は数ではないので ${fn} できません`);
    if ((fn === "min" || fn === "max") && col.type === "bool") throw bad(`${this.rel}: 列 ${col.name} は真偽なので ${fn} できません`);
    if (fn === "min" || fn === "max") this.orderable(col, fn);
    switch (fn) {
      case "count":
        return "COUNT(*)";
      case "sum":
        return this.dialect === "mssql" && col.type === "int" ? `SUM(CAST(${x} AS bigint))` : `SUM(${x})`;
      case "avg":
        // SQL Server's AVG of whole numbers drops the fraction; MySQL's has 4 decimal places (+ 0e0 is a double)
        return this.dialect === "mssql" ? `AVG(CAST(${x} AS float))` : this.dialect === "mysql" ? `AVG(${x} + 0e0)` : `AVG(${x})`;
      default:
        return `${fn.toUpperCase()}(${x})`;
    }
  }

  /** The `aggs` of `api/aggregate`: `{ "金額": ["sum", "max"] }`, checked. */
  aggregates(aggs: unknown): { col: ColumnInfo; fn: Aggregate }[] {
    if (!isObject(aggs)) throw bad(`${this.rel}: aggs は { "列": ["sum", …] } の形で送ってください`);
    const out: { col: ColumnInfo; fn: Aggregate }[] = [];
    for (const [name, fns] of Object.entries(aggs)) {
      const col = this.column(name, "集計の列");
      if (!Array.isArray(fns)) throw bad(`${this.rel}: aggs の ${name} は ["sum", …] の配列で送ってください`);
      for (const fn of new Set(fns)) {
        if (typeof fn !== "string" || !(AGGREGATES as readonly string[]).includes(fn)) {
          throw bad(`${this.rel}: 集計 ${shown(fn, 20)} は使えません（${AGGREGATES.join("・")}）`);
        }
        out.push({ col, fn: fn as Aggregate });
      }
    }
    if (out.length > 200) throw bad(`${this.rel}: 集計が多すぎます（200 まで）`);
    return out;
  }

  /** The list's search box (`api/values`'s `search`): text columns only. */
  search(col: ColumnInfo, text: unknown, b: Binder): string | undefined {
    if (text === undefined || text === null) return undefined;
    const t = textOf(text, `${this.rel}: search`).trim();
    if (!t) return undefined;
    if (kindOf(col, "text") !== "text") throw bad(`${this.rel}: search で探せるのは文字の列だけです（${col.name}）`);
    return this.like(col, `%${this.escapeLike(t)}%`, b);
  }
}

/**
 * One statement of a server-side table's request: `SELECT <select> FROM (<the dataset>) devbi_d <tail>`, with the
 * dataset's own parameters bound first (its `:name` read from its text; the mark where the tail goes is a comment),
 * then DevBI's values after them ({@link Binder}). Throws DatasetError (400) for too many values.
 */
export function wrappedStatement(
  dataset: Dataset,
  dialect: Dialect,
  parts: WrapParts,
  params: Record<string, unknown>,
  bind: BindOptions,
  select: string,
  tail: (b: Binder) => string,
): { sql: string; params: unknown[] } {
  const rel = bind.rel ?? `api/${dataset.name}.sql`;
  const mark = `/*devbi:${randomUUID()}*/`;
  const bound = bindParameters({ ...dataset, sql: wrapStatement(parts, select, mark) }, dialect, params, bind);
  const b = new Binder(dialect, bound.params);
  const at = bound.sql.indexOf(mark);
  if (at < 0) throw new DatasetError(`${rel}: 包んだ SQL を作れませんでした`, 500);
  const sql = bound.sql.slice(0, at) + tail(b) + bound.sql.slice(at + mark.length);
  if (b.params.length > MAX_PLACEHOLDERS) {
    throw bad(`${rel}: 値が多すぎます（パラメーターと表の絞り込みを合わせて ${MAX_PLACEHOLDERS.toLocaleString("en-US")} 個まで。値の一覧で選ぶ数を減らしてください）`);
  }
  return { sql, params: b.params };
}
