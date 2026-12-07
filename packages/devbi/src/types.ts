import type { ParamBinding } from "./params.js";

/** A value that can appear in a filter or a result cell. Dates are JS Dates in UTC. */
export type Scalar = string | number | boolean | null | Date;

/** Time grains for grouping by the time column. */
export type Grain = "day" | "week" | "month" | "quarter" | "year" | "fiscal_year";

export const GRAINS: readonly Grain[] = ["day", "week", "month", "quarter", "year", "fiscal_year"];

/**
 * A filter on one field (a dimension name or the time column name).
 * `between` is half-open: start <= value < end. Either end may be null (open). `unit` is the period's calendar unit
 * (a month of the date-range tile, a clicked month bar): `previous_period` then compares with the unit before (the
 * same days of the previous month), not the same number of days before.
 */
export type Filter =
  | { field: string; in: Scalar[] }
  | { field: string; between: [Scalar, Scalar]; unit?: Grain };

/** Sort by an output field. A string starting with "-" sorts descending. */
export type SortSpec = string | { field: string; desc?: boolean };

/**
 * What a tile asks for: which measures by which dimensions.
 * Tiles never write SQL; the runtime compiles this against a metrics view.
 */
export interface Query {
  /** Name of the metrics view (file `models/<name>.metrics.yaml`). Defaults to the dashboard's. */
  metrics?: string;
  measures?: readonly string[];
  dimensions?: readonly string[];
  /** Group by the time column truncated to this grain. The output field is named after the time column. */
  time?: Grain;
  /** Fixed filters for this tile, applied before selections from other tiles. */
  filters?: readonly Filter[];
  sort?: readonly SortSpec[];
  limit?: number;
  /** `false`: the period (selections on the time column: the date-range tile, a clicked time bucket) does not filter this tile. */
  period?: boolean;
  /**
   * The query in Malloy, for what the metrics' names cannot say. Each metrics file it names (`run: sales -> { … }`) is
   * a source: its model's rows, filtered by the period and the other tiles' selections. Not with measures, dimensions,
   * time, sort or limit.
   */
  malloy?: string;
  /** The query in SQL (DuckDB), likewise: `FROM sales` reads the rows of `models/sales.metrics.yaml`, filtered. */
  sql?: string;
  /**
   * The rows of a dataset (`api/<name>.sql` on the server) as they are, run with the dashboard's parameters (the bar
   * above the tiles). Not with the metrics' keys (measures…), malloy or sql.
   */
  dataset?: string;
  /** What goes in the dataset's parameters: `{ "param": "<dashboard parameter>" }` or a value. Default: the same name. */
  params?: Partial<Record<string, ParamBinding>>;
  /**
   * The input tile's (`type: "form"`) action: `actions/<name>.sql` on the server, which it runs with what is entered
   * (docs/design/write-back.md). Nothing else with it.
   */
  action?: string;
}

/**
 * Names in the project's metrics files, filled in by the generated `.devbi/env.d.ts`
 * (`pnpm gen`, or the Vite plugin on start). Empty when not generated: names are then plain strings.
 *
 * ```ts
 * declare module "devbi" {
 *   interface MetricsRegistry {
 *     sales: { measures: "revenue" | "orders"; dimensions: "customer"; time: "受注日" };
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface MetricsRegistry {}

type Registered = [keyof MetricsRegistry] extends [never] ? false : true;
type RegistryPart<K extends "measures" | "dimensions" | "time"> = {
  [V in keyof MetricsRegistry]: MetricsRegistry[V] extends Record<K, infer N extends string> ? N : never;
}[keyof MetricsRegistry];

/** Names of metrics files (`models/<name>.metrics.yaml`). */
export type MetricsName = Registered extends true ? keyof MetricsRegistry & string : string;
/** Measure names across the project's metrics files. */
export type MeasureName = Registered extends true ? RegistryPart<"measures"> : string;
/** Dimension names across the project's metrics files. */
export type DimensionName = Registered extends true ? RegistryPart<"dimensions"> : string;
/** Time column names across the project's metrics files. */
export type TimeName = Registered extends true ? RegistryPart<"time"> : string;

/**
 * The project's datasets (`api/<name>.sql`), filled in by the generated `.devbi/env.d.ts`: each one's parameter
 * names, and its row type when its database told `pnpm gen` (or the dev server) its columns. Empty when not
 * generated: dataset names are then plain strings and rows are {@link Row}.
 *
 * ```ts
 * declare module "devbi" {
 *   interface DatasetRegistry {
 *     order_lines: { params: "from" | "to"; row: { 受注日: Date; 顧客: string; 金額: number | null } };
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface DatasetRegistry {}

type DatasetsRegistered = [keyof DatasetRegistry] extends [never] ? false : true;

/** Names of the project's datasets (`api/<name>.sql`). */
export type DatasetName = DatasetsRegistered extends true ? keyof DatasetRegistry & string : string;
/** A dataset's parameter names (any name when they are not generated). */
export type DatasetParamName<S extends string> = S extends keyof DatasetRegistry
  ? DatasetRegistry[S] extends { params: infer P extends string } ? P : string
  : string;
/** A dataset's row: its columns as its database describes them (generated), or any columns ({@link Row}). */
export type DatasetRow<S extends string> = S extends keyof DatasetRegistry
  ? DatasetRegistry[S] extends { row: infer R } ? R : Row
  : Row;

/**
 * The project's actions (`actions/<name>.sql`, write-back), filled in by the generated `.devbi/env.d.ts`: each one's
 * parameters with their types (`-- param:`), for `useDevbiAction`'s `run`. Empty when not generated: any name, any
 * values.
 *
 * ```ts
 * declare module "devbi" {
 *   interface ActionRegistry {
 *     visit_result: { params: { id: number; version: number; result: string; note?: string | null } };
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ActionRegistry {}

type ActionsRegistered = [keyof ActionRegistry] extends [never] ? false : true;

/** Names of the project's actions (`actions/<name>.sql`). */
export type ActionName = ActionsRegistered extends true ? keyof ActionRegistry & string : string;
/** The values an action takes, by its `-- param:` names (any names when they are not generated). */
export type ActionParams<S extends string> = S extends keyof ActionRegistry
  ? ActionRegistry[S] extends { params: infer P } ? P : Record<string, unknown>
  : Record<string, unknown>;

/** A {@link Query} whose names are checked against the generated {@link MetricsRegistry} and {@link DatasetRegistry}. */
export interface TypedQuery<
  M extends MeasureName = MeasureName,
  D extends DimensionName = DimensionName,
  T extends Grain | undefined = Grain | undefined,
  S extends DatasetName | undefined = DatasetName | undefined,
> extends Query {
  metrics?: MetricsName;
  measures?: readonly M[];
  dimensions?: readonly D[];
  time?: T;
  dataset?: S;
  params?: { [K in DatasetParamName<S & string>]?: ParamBinding };
}

/**
 * Declare a tile's query with name completion and checks (after `pnpm gen`), and keep its literal type
 * so {@link RowOf} can type the rows.
 *
 * ```tsx
 * export const query = defineQuery({ measures: ["revenue"], dimensions: ["customer"], limit: 10 });
 * export default function Top({ rows }: TileProps<RowOf<typeof query>>) { rows[0]?.revenue; }
 * ```
 */
export function defineQuery<
  const M extends MeasureName = never,
  const D extends DimensionName = never,
  const T extends Grain | undefined = undefined,
  const S extends DatasetName | undefined = undefined,
>(query: TypedQuery<M, D, T, S>): TypedQuery<M, D, T, S> {
  return query;
}

/**
 * The row type of a query declared with {@link defineQuery}: measures are numbers (or null),
 * dimensions are scalars, and the time column is a Date (or null for empty dates) when the query has a time grain.
 * A dataset's rows (`dataset`) are its columns as its database describes them, when `pnpm gen` could ask it
 * ({@link DatasetRow}).
 */
export type RowOf<Q> = Q extends TypedQuery<infer M, infer D, infer T, infer S>
  ? // A dataset's name as written (not `string`, as in a query typed `Query`, which may be either kind).
    [S] extends [string]
    ? string extends S
      ? MetricsRow<M, D, T>
      : DatasetRow<S>
    : MetricsRow<M, D, T>
  : Row;

type MetricsRow<M extends string, D extends string, T> = { [K in M]: number | null } & { [K in D]: Scalar } & ([T] extends [Grain] ? TimeColumns : unknown);

// Without generated names the time column's name is unknown, so it is left out (rather than typing every key).
type TimeColumns = string extends TimeName ? unknown : { [K in TimeName]: Date | null };

export type FieldKind = "dimension" | "time" | "measure";

export interface FieldInfo {
  name: string;
  label: string;
  kind: FieldKind;
  format?: string;
  grain?: Grain;
  /** For comparison measures: how the value relates to the previous period. */
  compare?: "value" | "delta" | "ratio" | "change";
  /** A measure where less is better (`better: lower` in the metrics file): an increase is bad. */
  better?: "lower";
}

/** One row of a query result, keyed by field name. */
export type Row = Record<string, Scalar>;

/** A tile as written in dash.json. Either a built-in `type` or a promoted `component`. */
export interface TileSpec {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  type?: string;
  component?: string;
  query?: Query;
  options?: Record<string, unknown>;
}

/**
 * The contract every tile implements, built-in or promoted to JSX.
 *
 * ```tsx
 * import type { TileProps } from "devbi";
 * export const query = { measures: ["total_revenue"], dimensions: ["customer"], limit: 10 };
 * export default function TopCustomers({ rows, select, format }: TileProps) { ... }
 * ```
 */
export interface TileProps<R extends Row = Row> {
  rows: R[];
  fields: FieldInfo[];
  query: Query;
  /** Filters this tile has set (to highlight what is selected). */
  selection: Filter[];
  /** Filters from other tiles that were applied to `rows`. */
  filters: Filter[];
  /** Set this tile's selection. Other tiles are cross-filtered by it. `null` clears it. */
  select: (filters: Filter | Filter[] | null) => void;
  /** Format a value of the given field for display (measure formats, time grains). */
  format: (value: unknown, field: string) => string;
  /** Display label of a field. */
  label: (field: string) => string;
  loading: boolean;
  error: Error | null;
  tile: TileSpec;
}
