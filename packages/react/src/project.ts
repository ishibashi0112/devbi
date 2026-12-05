import {
  apiCalls,
  customViews,
  defaultRequests,
  defineDashboard,
  defineMetricsView,
  type Dashboard,
  type DatasetInfo,
  type MetricsView,
  type Query,
  type TileProps,
} from "devbi";
import type { ComponentType } from "react";
import type { DevServer } from "./dev.js";
import type { DuckDBBundle } from "./engine.js";

/** A promoted tile module: `export const query = {...}; export default function Tile(props: TileProps) {...}` */
export interface TileModule {
  default: ComponentType<TileProps>;
  query?: Query;
  /** A dataset table's options (a table written out as code): `rows: "server"` reads it a block at a time. */
  options?: Record<string, unknown>;
}

/** What `virtual:devbi` (the Vite plugin) provides. Can also be built by hand. */
export interface ProjectInput {
  /** Dashboards by name, as parsed from `dashboards/<name>.dash.json`. */
  dashboards: Record<string, { path: string; spec: unknown }>;
  /** Metrics views by name, as parsed from `models/<name>.metrics.yaml`. */
  metrics: Record<string, { path: string; spec: unknown }>;
  /**
   * The datasets the dashboards read (`api/<name>.sql` on the server): their parameters (`-- param:`) and key
   * columns, as `api/schema` lists them. The SQL stays on the server.
   */
  datasets?: Record<string, DatasetInfo>;
  /** Promoted tile modules by path from the project root, such as `/dashboards/sales/TopCustomers.tsx`. */
  components?: Record<string, () => Promise<TileModule>>;
  /** Base URL for data files. */
  baseUrl?: string;
  /** Where the read-only API is, for `read_api(...)`. Default: `api/` under `baseUrl`. */
  apiUrl?: string;
  /** Used for the API requests instead of the global `fetch` (to add a header, for example). */
  fetch?: typeof fetch;
  /**
   * The API's SQL files that are read from a snapshot (`-- snapshot: 06:00` in `api/<name>.sql`), with their times
   * of day: `read_api('<name>', …)` then reads `snapshots/<file>.arrows` under `baseUrl` instead of asking the API.
   */
  snapshots?: Record<string, string[]>;
  duckdb: DuckDBBundle;
  extensionRepository?: string;
  /**
   * Where the `explore` tile's Perspective loads its WebAssembly from. `@devbi/vite` sets it when a dashboard has an
   * `explore` tile (always on its dev server).
   */
  perspective?: PerspectiveBundle;
  /**
   * Count each dashboard's views from the web server's access log: when one opens, the page reads
   * `devbi-view.txt?project=<project>&dashboard=<name>&via=…` under `baseUrl` (the admin console counts those lines).
   * `@devbi/vite` sets it in a build with `views: true`, `project` being the project folder's place in its git
   * repository (`examples/sales`, `.` at the root). Not sent on the dev server (`dev`).
   */
  views?: { project: string };
  /** Set by `@devbi/vite` on its dev server (the GUI editor and file change notices); never in a build. */
  dev?: DevServer;
}

/** The URLs of Perspective's two WebAssembly files (`@finos/perspective` and `@finos/perspective-viewer`). */
export interface PerspectiveBundle {
  server: string;
  client: string;
}

export interface Project {
  dashboards: Record<string, Dashboard & { path: string }>;
  metrics: Record<string, MetricsView>;
  datasets: Record<string, DatasetInfo>;
  components: Record<string, () => Promise<TileModule>>;
  baseUrl: string;
  apiUrl?: string;
  fetch?: typeof fetch;
  snapshots: Record<string, string[]>;
  duckdb: DuckDBBundle;
  extensionRepository?: string;
  perspective?: PerspectiveBundle;
  views?: { project: string };
  dev?: DevServer;
}

/** Validate a project's files. Throws with a Japanese message naming the file. */
export function loadProject(input: ProjectInput): Project {
  const dashboards: Project["dashboards"] = {};
  for (const [name, d] of Object.entries(input.dashboards)) {
    dashboards[name] = { ...defineDashboard(d.spec, name, d.path), path: d.path };
  }
  const metrics: Project["metrics"] = {};
  for (const [name, m] of Object.entries(input.metrics)) metrics[name] = defineMetricsView(m.spec, name, m.path);
  return {
    dashboards,
    metrics,
    datasets: input.datasets ?? {},
    components: input.components ?? {},
    baseUrl: input.baseUrl ?? "./",
    ...(input.apiUrl ? { apiUrl: input.apiUrl } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
    snapshots: input.snapshots ?? {},
    duckdb: input.duckdb,
    ...(input.extensionRepository ? { extensionRepository: input.extensionRepository } : {}),
    ...(input.perspective ? { perspective: input.perspective } : {}),
    ...(input.views && typeof input.views.project === "string" ? { views: { project: input.views.project } } : {}),
    ...(input.dev ? { dev: input.dev } : {}),
  };
}

/** The metrics views a dashboard reads: its own (or the project's only one), and those its tiles name. */
export function viewsOf(project: Project, dashboard: Dashboard): MetricsView[] {
  const all = Object.keys(project.metrics);
  const names = new Set<string>();
  const own = dashboard.metrics ?? (all.length === 1 ? all[0] : undefined);
  if (own) names.add(own);
  for (const t of dashboard.tiles) {
    if (t.query?.metrics) names.add(t.query.metrics);
    if (t.query) for (const n of customViews(t.query, all)) names.add(n);
  }
  return [...names].filter((n) => Object.hasOwn(project.metrics, n)).map((n) => project.metrics[n]!);
}

/** The times of day of the snapshots a dashboard reads (sorted). Empty: it reads the API as it is, or files. */
export function snapshotTimesOf(project: Project, dashboard: Dashboard): string[] {
  if (Object.keys(project.snapshots).length === 0) return [];
  const times = new Set<string>();
  for (const view of viewsOf(project, dashboard)) {
    let calls: ReturnType<typeof apiCalls>;
    try {
      calls = apiCalls(view.model);
    } catch {
      continue; // a read_api the dashboard itself reports (its tiles show the error); the list stays
    }
    for (const call of calls) {
      if (Object.hasOwn(project.snapshots, call.name)) for (const t of project.snapshots[call.name]!) times.add(t);
    }
  }
  // The report tables the dashboard opens with (a dataset with `-- snapshot:`, its parameters at their defaults).
  for (const r of defaultRequests(dashboard, project.datasets)) {
    if (r.for === "tile" && Object.hasOwn(project.snapshots, r.dataset)) for (const t of project.snapshots[r.dataset]!) times.add(t);
  }
  return [...times].sort();
}

/** `06:00, 12:30` → `6:00、12:30`. */
export function formatTimesOfDay(times: string[]): string {
  return times.map((t) => t.replace(/^0(\d)/, "$1")).join("、");
}

export { resolveComponent } from "devbi";
