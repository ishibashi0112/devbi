// The rows of a dataset (api/<name>.sql) for a tile, straight from the API: no DuckDB. Loaded as its own chunk with
// the first dataset tile (it brings Apache Arrow).
import * as arrow from "apache-arrow";
import type { FieldInfo, ParamValue, Row } from "devbi";
import { readApi, type ApiReadOptions } from "./api-read.js";
import { tableToRows } from "./arrow-rows.js";

export interface DatasetResult {
  rows: Row[];
  fields: FieldInfo[];
  /** The snapshot it read, when it did. */
  snapshot?: { file: string; at: Date };
  /** A server-side table's first block (`rows: "server"`): how many rows the result has in all. */
  total?: number;
}

/**
 * How a column shows: numbers are measures (right-aligned, 3-digit groups), dates and times are time (no grain:
 * `2026/4/1`, with the time when it has one), the rest dimensions. The `-- key:` columns are dimensions even when they
 * are numbers (no groups in an order number).
 */
export function datasetFields(schema: arrow.Schema, key: readonly string[] = []): FieldInfo[] {
  return schema.fields.map((f) => {
    const t = f.type;
    const number = arrow.DataType.isInt(t) || arrow.DataType.isFloat(t) || arrow.DataType.isDecimal(t);
    const time = arrow.DataType.isDate(t) || arrow.DataType.isTimestamp(t);
    const kind: FieldInfo["kind"] = key.includes(f.name) ? "dimension" : number ? "measure" : time ? "time" : "dimension";
    return { name: f.name, label: f.name, kind };
  });
}

/** Read a dataset with these parameter values. */
export async function readDataset(
  options: Omit<ApiReadOptions, "params"> & { params: Record<string, ParamValue>; key?: readonly string[] },
): Promise<DatasetResult> {
  const read = await readApi(options);
  return {
    rows: tableToRows(read.table),
    fields: datasetFields(read.table.schema, options.key),
    ...(read.snapshot ? { snapshot: read.snapshot } : {}),
  };
}

// ── The server-side table (`rows: "server"`): blocks of rows, a column's values, totals, every row for Excel ──

/** What a server-side table sends with each request: the grid's column filters, sort and search box. */
export interface TableQuery {
  columnFilters?: Record<string, unknown>;
  sort?: readonly { columnKey: string; direction: "asc" | "desc" }[];
  globalText?: string;
}

export interface TableCall {
  /** The SQL file: `api/<name>.sql`. */
  name: string;
  params: Record<string, ParamValue>;
  /** The API's folder, absolute (`https://…/api/`). */
  apiUrl: string;
  fetch: typeof fetch;
  query?: TableQuery;
  signal?: AbortSignal;
}

/** POST `<api>/<what>` with the dataset's name and parameters and the table's query; an error names the dataset. */
async function post(o: TableCall, what: "rows" | "values" | "aggregate" | "query", body: Record<string, unknown>, accept: string): Promise<Response> {
  const res = await o
    .fetch(new URL(what, o.apiUrl).href, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: accept },
      body: JSON.stringify({ name: o.name, params: o.params, ...o.query, ...body }),
      ...(o.signal ? { signal: o.signal } : {}),
    })
    .catch((e: unknown) => {
      // (stopped: as it is, the grid does not count it as a failure)
      if (o.signal?.aborted) throw e;
      throw new Error(`サーバーにつながりません（${e instanceof Error ? e.message : String(e)}）。少し待って、もう一度読んでください`);
    });
  // A server without these (an older one, a site of files that answers every path with its page)
  const page = res.ok && /^text\/html\b/i.test(res.headers.get("Content-Type") ?? "");
  if (!res.ok || page) {
    const error = page
      ? undefined
      : await res
          .json()
          .then((b: { error?: string }) => b.error)
          .catch(() => undefined);
    // (404 for the dataset itself names its file; an older server's 404 or 405 does not, or says nothing)
    if (page || ((res.status === 404 || res.status === 405) && !error?.includes(`api/${o.name}.sql`))) {
      throw new Error(
        `このサーバーはサーバーで絞る表（"rows": "server"）に対応していません（api/${what} がありません）。サーバーの DevBI を新しくするか、表の options の "rows" を外してください`,
      );
    }
    throw new Error(`API の ${o.name} を読めません（${res.status}）${error ? `: ${error}` : ""}`);
  }
  return res;
}

const ARROW = "application/vnd.apache.arrow.stream";

/** Rows `start` to `end` (not included) of the filtered, sorted result; with `count`, how many rows it has. */
export async function readBlock(
  o: TableCall & { start: number; end: number; count?: boolean; key?: readonly string[] },
): Promise<DatasetResult> {
  const res = await post(o, "rows", { start: o.start, end: o.end, ...(o.count ? { count: true } : {}) }, ARROW);
  const total = Number(res.headers.get("X-DevBI-Total-Rows") ?? NaN);
  const table = arrow.tableFromIPC(new Uint8Array(await res.arrayBuffer()));
  return { rows: tableToRows(table), fields: datasetFields(table.schema, o.key), ...(Number.isFinite(total) ? { total } : {}) };
}

/** A column's values (at most `limit`, blanks as `""` first) for its filter's list, with the other columns' filters. */
export async function readValues(o: TableCall & { column: string; limit?: number }): Promise<{ values: unknown[]; truncated: boolean }> {
  const res = await post(o, "values", { column: o.column, ...(o.limit ? { limit: o.limit } : {}) }, "application/json");
  return (await res.json()) as { values: unknown[]; truncated: boolean };
}

/** The filtered rows added up: `{ "金額": ["sum", "max"] }` → `{ "金額": { "sum": …, "max": … } }`. */
export async function readTotals(o: TableCall & { aggs: Record<string, string[]> }): Promise<Record<string, Record<string, unknown>>> {
  const res = await post(o, "aggregate", { aggs: o.aggs }, "application/json");
  return (await res.json()) as Record<string, Record<string, unknown>>;
}

/** Every row the table's filters leave, in its order (the Excel file of a server-side table). */
export async function readFiltered(o: TableCall & { key?: readonly string[] }): Promise<DatasetResult> {
  const res = await post(o, "query", {}, ARROW);
  const table = arrow.tableFromIPC(new Uint8Array(await res.arrayBuffer()));
  return { rows: tableToRows(table), fields: datasetFields(table.schema, o.key) };
}
