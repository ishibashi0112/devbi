// A report's table with `rows: "server"`: the grid's server-side row model (SSRM) on the API's api/rows, api/values and
// api/aggregate. The server filters, sorts, counts and adds up (the dataset's SQL wrapped, sql-datasets.md §8.4–8.5);
// the browser keeps only the blocks in view.
import type {
  ColumnFilterValue,
  GetFilterOptionsParams,
  GetFilterOptionsResult,
  ServerSideDataSource,
  ServerSideGetRowsParams,
  ServerSideGetRowsResult,
} from "@ishibashi0112/spreadsheet-grid/lite";
import type { ParamValue, Row, TableAggregate } from "devbi";
import { readBlock, readFiltered, readTotals, readValues, type TableCall, type TableQuery } from "../dataset.js";
import { SERVER_BLOCK, type ServerBlock } from "../context.js";

/** The days the grid's date presets name, in the viewer's calendar (as the grid itself reads them, both ends in). */
export function presetRange(preset: string, now: Date): { from: string; to: string } | undefined {
  const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (preset) {
    case "today":
      return { from: day(now), to: day(now) };
    case "thisMonth":
      return { from: day(new Date(y, m, 1)), to: day(new Date(y, m + 1, 0)) };
    case "last30days":
      return { from: day(new Date(y, m, now.getDate() - 29)), to: day(now) };
    default:
      return undefined;
  }
}

/**
 * The grid's filters as the server reads them: a date preset (today, this month, the last 30 days) as the days it
 * is for the viewer now (the server's today may be another day), an unknown one as no condition (as the grid does);
 * a true / false column's list (the grid's `set`) as a list of text, which the server reads as はい / いいえ.
 */
export function serverFilters(filters: Record<string, ColumnFilterValue> | undefined, now: Date): Record<string, unknown> | undefined {
  if (!filters || !Object.keys(filters).length) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, f] of Object.entries(filters)) {
    if (f.kind === "dateSet" && f.condition?.mode === "preset") {
      const range = presetRange(f.condition.preset, now);
      const condition = range ? { mode: "range", ...range } : null;
      if (!condition && !f.set) continue;
      out[key] = { ...f, condition };
    } else if (f.kind === "set") {
      out[key] = { kind: "textSet", condition: null, set: { mode: f.mode ?? "include", values: f.values } };
    } else {
      out[key] = f;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** The grid's query (its filters, sort and search box) as the API's. */
export function tableQuery(q: { columnFilters?: Record<string, ColumnFilterValue>; sort?: TableQuery["sort"]; globalText?: string }, now = new Date()): TableQuery {
  const columnFilters = serverFilters(q.columnFilters, now);
  const globalText = q.globalText?.trim();
  return {
    ...(columnFilters ? { columnFilters } : {}),
    ...(q.sort?.length ? { sort: q.sort } : {}),
    ...(globalText ? { globalText } : {}),
  };
}

/** What a filter's list shows for a value: as the grid's own lists (はい / いいえ, a day, a number as it is). */
export function listValue(v: unknown): string {
  if (typeof v === "boolean") return v ? "はい" : "いいえ";
  return String(v);
}

/** The totals row's and the styles' aggregates of a table: `{ "金額": ["sum", "min", "max"] }`. */
export function aggregatesOf(columns: readonly { name: string; agg?: TableAggregate; range?: boolean }[], totals: boolean): Record<string, TableAggregate[]> {
  const aggs: Record<string, TableAggregate[]> = {};
  for (const c of columns) {
    const fns = new Set<TableAggregate>();
    if (totals && c.agg) fns.add(c.agg);
    if (c.range) {
      fns.add("min");
      fns.add("max");
    }
    if (fns.size) aggs[c.name] = [...fns];
  }
  return aggs;
}

/** The rows added up, as the API answered (`{ "金額": { "sum": 1200 } }`): for the totals row and the styles' ranges. */
export type Totals = Record<string, Record<string, unknown>>;

/**
 * The reads of one server-side table. A new {@link ServerBlock} (new parameter values, 更新) starts again: its first
 * block came with the tile's query and answers the grid's first request when nothing filters or sorts.
 */
export class ServerTable {
  private block: { first: readonly Row[]; info: ServerBlock };
  /** Row counts by filters (not sort): asked once with the first block of each (or cut by a block that came short). */
  private counts = new Map<string, number>();
  /** The totals asked last (read, being read, or failed: asked again with other filters, options, parameters or 更新). */
  private totalsKey: string | undefined;
  private totalsAbort: AbortController | undefined;
  /** The filters of the last block read (the totals are read again with them when the options change). */
  private last: { q: TableQuery; filterKey: string } = { q: {}, filterKey: JSON.stringify([null, ""]) };
  /** The grid's `dataSource`: blocks of the filtered, sorted rows, with their count. */
  readonly dataSource: ServerSideDataSource<Row>;

  /**
   * `onMessage`: what went wrong reading rows (the grid also says a block failed, with a button to try again: this is
   * the server's reason) or the totals (a column the database cannot add up); null once they are read.
   */
  constructor(
    first: readonly Row[],
    info: ServerBlock,
    private readonly api: Pick<TableCall, "apiUrl" | "fetch">,
    private readonly key: readonly string[],
    private aggs: Record<string, TableAggregate[]>,
    private readonly onTotals: (totals: Totals) => void,
    private readonly onMessage: (what: "rows" | "totals", message: string | null) => void,
  ) {
    this.block = { first, info };
    // The count of the first block from the start: the scroll bar is right before a row is drawn.
    this.dataSource = { blockSize: SERVER_BLOCK, initialRowCount: info.total, getRows: (p) => this.getRows(p) };
  }

  /** New rows from the tile's query (other parameters, 更新): every count and total is read again. */
  restart(first: readonly Row[], info: ServerBlock): void {
    this.block = { first, info };
    this.counts.clear();
    this.totalsKey = undefined;
    this.onMessage("totals", null);
  }

  /** What the totals row and the styles add up changed (options): read again. */
  setAggregates(aggs: Record<string, TableAggregate[]>): void {
    if (JSON.stringify(aggs) === JSON.stringify(this.aggs)) return;
    this.aggs = aggs;
    this.totalsKey = undefined;
    this.readTotals(this.last.q, this.last.filterKey);
  }

  private call(query: TableQuery, signal?: AbortSignal): TableCall {
    const { name, params } = this.block.info;
    return { name, params: params as Record<string, ParamValue>, ...this.api, query, ...(signal ? { signal } : {}) };
  }

  private async getRows({ startIndex, endIndex, query, signal }: ServerSideGetRowsParams): Promise<ServerSideGetRowsResult<Row>> {
    const { first, info } = this.block;
    const q = tableQuery(query);
    const filterKey = JSON.stringify([q.columnFilters ?? null, q.globalText ?? ""]);
    this.last = { q, filterKey };
    this.readTotals(q, filterKey);
    const plain = !q.columnFilters && !q.globalText;
    const known = this.counts.get(filterKey) ?? (plain ? info.total : undefined);
    if (plain && !q.sort && startIndex === 0 && endIndex <= SERVER_BLOCK) {
      this.onMessage("rows", null);
      return { rows: first.slice(0, endIndex), totalRowCount: known! };
    }
    const r = await readBlock({ ...this.call(q, signal), start: startIndex, end: endIndex, count: known === undefined, key: this.key });
    let total = known ?? r.total ?? r.rows.length;
    // Fewer rows than counted (deleted since): the table ends where they do, not with rows that never come.
    if (r.rows.length < endIndex - startIndex && startIndex + r.rows.length < total) total = startIndex + r.rows.length;
    // (from a table restarted since: its rows, not counted for the new one)
    if (this.block.info === info && total !== known) this.counts.set(filterKey, total);
    this.onMessage("rows", null);
    return { rows: r.rows, totalRowCount: total };
  }

  /** The totals and ranges of these filters, when they are not the ones read last (one request at a time). */
  private readTotals(q: TableQuery, filterKey: string): void {
    if (!Object.keys(this.aggs).length) return;
    const key = JSON.stringify([filterKey, this.aggs]);
    if (key === this.totalsKey) return;
    this.totalsKey = key;
    this.totalsAbort?.abort();
    const abort = (this.totalsAbort = new AbortController());
    const { sort: _, ...filters } = q;
    readTotals({ ...this.call(filters, abort.signal), aggs: this.aggs }).then(
      (totals) => {
        if (abort.signal.aborted) return;
        this.onTotals(totals);
        this.onMessage("totals", null);
      },
      (e: unknown) => {
        if (abort.signal.aborted) return;
        // Not the last filters' sums under these rows; not asked again with every block (a column the database cannot
        // add up, a busy server), only with other filters, options, parameters or 更新.
        this.onTotals({});
        this.onMessage("totals", e instanceof Error ? e.message : String(e));
      },
    );
  }

  /** The grid's `getFilterOptions`: a column's values with the other columns' filters (1,000 at most). */
  readonly filterOptions = async ({ columnKey, columnFilters, globalText, signal }: GetFilterOptionsParams<Row>): Promise<GetFilterOptionsResult> => {
    const q = tableQuery({ columnFilters, globalText });
    const { values, truncated } = await readValues({ ...this.call(q, signal), column: columnKey });
    // The blank last, as in the grid's own lists.
    const blank = values.includes("");
    const options = values.filter((v) => v !== "").map((v) => ({ value: listValue(v), label: listValue(v) }));
    if (blank) options.push({ value: "", label: "(空白)" });
    return { options, truncated };
  };

  /** Every row the grid's filters leave, in its order (for Excel): the dataset's SQL with them, read once. */
  readAll(query: Parameters<typeof tableQuery>[0]): Promise<{ rows: Row[] }> {
    return readFiltered({ ...this.call(tableQuery(query)), key: this.key });
  }

  /** Those rows added up now (for Excel: the totals row on the page may still be reading other filters' sums). */
  sumsOf(query: Parameters<typeof tableQuery>[0], aggs: Record<string, TableAggregate[]>): Promise<Totals> {
    const { sort: _, ...filters } = tableQuery(query);
    return readTotals({ ...this.call(filters), aggs });
  }
}
