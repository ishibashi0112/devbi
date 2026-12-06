import type { BuiltinTileType, TileProps } from "devbi";
import { createElement, lazy, type ComponentType, type LazyExoticComponent } from "react";
import { loadChunk } from "../chunk.js";
import { BarList } from "./BarList.js";
import { DateRange } from "./DateRange.js";
import { Kpi } from "./Kpi.js";
import { Markdown } from "./Markdown.js";
import { Pivot } from "./Pivot.js";
import { SelectFilter } from "./SelectFilter.js";

export interface BuiltinTile {
  /** Render it as an element (`<C {...props} />`); the chart tiles are lazy and need a `<Suspense>` above them. */
  component: ComponentType<TileProps> | LazyExoticComponent<ComponentType<TileProps>>;
  /** The tile reads no rows itself (it may run its own queries). */
  noQuery?: boolean;
  /**
   * The tile says itself that its rows could not be read (`error`), keeping its own controls: the schedule's ‹ 今日 ›
   * move to other days, whose read may work. (Values to enter, `ParamsNeeded`, are still said in its place.)
   */
  showsErrors?: boolean;
}

// Observable Plot and d3 come with the first chart on the page, and spreadsheet-grid with the first table,
// each as its own chunk.
const chart = (kind: "bar" | "line" | "area") =>
  lazy(() => loadChunk(() => import("./PlotChart.js")).then((m) => ({ default: m.makeChart(kind) })));
const gridTable = lazy(() => loadChunk(() => import("./GridTable.js")).then((m) => ({ default: m.GridTable })));
// A report's table (a dataset) uses more of spreadsheet-grid (filters, groups, totals, search): its own chunk.
const datasetTable = lazy(() => loadChunk(() => import("./DatasetTable.js")).then((m) => ({ default: m.DatasetTable })));
function table(props: TileProps) {
  return createElement(props.query.dataset !== undefined ? datasetTable : gridTable, props);
}
// The schedule (a dataset's rows as a lane × day table): its own chunk, with the first one on the page.
const schedule = lazy(() => loadChunk(() => import("./Schedule.js")).then((m) => ({ default: m.Schedule })));
// The input tile (an action's inputs and its button): its own chunk, with write-back's CSS.
const form = lazy(() => loadChunk(() => import("./Form.js")).then((m) => ({ default: m.Form })));
// Perspective (several MB with its WebAssembly) comes with the first explore tile.
const explore = lazy(() => loadChunk(() => import("./Explore.js")).then((m) => ({ default: m.Explore })));

/**
 * Built-in tile types for `"type"` in dash.json. The chart tiles (`bar`, `line`, `area`), `table`, `schedule` and `form` are
 * `React.lazy` components: render them inside `<Suspense>` (TileFrame does, around a promoted tile too).
 */
export const builtinTiles: Readonly<Record<BuiltinTileType, BuiltinTile>> = {
  kpi: { component: Kpi },
  bar: { component: chart("bar") },
  line: { component: chart("line") },
  area: { component: chart("area") },
  barlist: { component: BarList },
  table: { component: table },
  schedule: { component: schedule, showsErrors: true },
  pivot: { component: Pivot },
  // Reads the model's rows itself (useDevbiRows), not the query's measures.
  explore: { component: explore, noQuery: true },
  "date-range": { component: DateRange, noQuery: true },
  // Reads no rows: it writes (query.action), and the dashboard reads again after.
  form: { component: form, noQuery: true },
  select: { component: SelectFilter },
  markdown: { component: Markdown, noQuery: true },
};

export { BarList, DateRange, Kpi, Markdown, Pivot, SelectFilter };
export { useTileSize } from "./util.js";
