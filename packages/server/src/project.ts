// A project's files read and checked the same way wherever they come from: a folder (the dev server, the build,
// devbi-check) or a commit in git (devbi-catalog). Nothing here throws for a file it cannot read or that is wrong:
// each file gets its own problems, and `problems` lists them all in the order the dev server has always shown them.
// (What the source itself throws, such as listing a folder that is a file, still throws: the dev server stops on it.)
// Kept apart from the rest of @devbi/server (no Arrow, no database drivers) so that @devbi/vite can load it as it
// starts, and devbi-catalog can use it without the API.
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  DashboardError,
  MetricsError,
  componentProblem,
  dashboardParams,
  defineDashboard,
  defineMetricsView,
  hasUrlScheme,
  resolveComponent,
  scanSources,
  type Dashboard,
  type DatasetInfo,
  type MetricsView,
} from "devbi";
import { parse as parseYaml } from "yaml";
import { rowLevelSignal } from "./access.js";
import { dialectOf } from "./connect.js";
import { connectionOf, connectionVariable, datasetNamesOf, parseDataset } from "./datasets.js";

export { accessLines, rowLevelSignal } from "./access.js";
export { dialectOf, type Dialect } from "./connect.js";
export { connectionOf, connectionVariable, parseDataset, snapshotOf, DatasetError, type Dataset } from "./datasets.js";
export { parseAction, writeVariable, type Action } from "./actions.js";
export { writeTarget, type WriteKind } from "./sqltext.js";
export type { ActionParameter, DatasetParameter, ParamType } from "./params.js";

/**
 * A project's files. Paths are relative to the project folder and written with "/". What a source must do to read a
 * project the way the dev server does (folderSource does all of it):
 * - `exists` may get paths that are not normalized (`api/../x.sql`, `models/./m.metrics.yaml`, from what a file
 *   says): resolve `.` and `..` as a folder would.
 * - `read` decodes UTF-8 as `readFile(file, "utf8")` does, keeping a byte order mark (the dev server then refuses a
 *   dash.json that starts with one; a source that dropped it would let the file pass).
 * - A symbolic link is followed (or reported as a file that cannot be read), never read as the link's own text.
 */
export interface ProjectSource {
  /** Whether there is a file or a folder at this path. */
  exists(file: string): boolean;
  /** The names of what is directly in a folder (files and folders), or [] when there is no such folder. */
  list(folder: string): string[];
  /** A file's text (UTF-8). */
  read(file: string): Promise<string>;
}

/** The project in a folder on this computer. */
export function folderSource(dir: string): ProjectSource {
  const at = (file: string) => path.join(dir, file);
  return {
    exists: (file) => existsSync(at(file)),
    list: (folder) => (existsSync(at(folder)) ? readdirSync(at(folder)) : []),
    read: (file) => readFile(at(file), "utf8"),
  };
}

/** The datasets (api/*.sql) as the page knows them, and the files that do not parse (name → message). */
export interface DatasetFiles {
  datasets: Record<string, DatasetInfo>;
  errors: Record<string, string>;
}

/** A metrics file (models/<name>.metrics.yaml) as read. */
export interface MetricsFileRead {
  /** Relative to the project: `models/<name>.metrics.yaml`. */
  file: string;
  /** The YAML, when it parses. */
  spec?: unknown;
  /** The metrics view, when the file is valid. */
  view?: MetricsView;
  /** The data files its model reads that are there (relative to the project). */
  data: string[];
  /**
   * The data files its model reads that are not there, each with its line in `problems`. Kept apart because some are
   * made as the site is built (a file in `.gitignore`), which is not a problem where only committed files are read.
   */
  missing: MissingData[];
  problems: string[];
}

/** A data file a model reads that is not there. */
export interface MissingData {
  /** Relative to the project, normalized (`data/a.csv`). */
  file: string;
  /** Its line in `problems`. */
  problem: string;
}

/** A dashboard file (dashboards/<name>.dash.json) as read. */
export interface DashboardFileRead {
  /** Relative to the project: `dashboards/<name>.dash.json`. */
  file: string;
  /** The JSON, when it parses. */
  spec?: unknown;
  /** The dashboard, when the file is valid. */
  dashboard?: Dashboard;
  problems: string[];
}

/** Every dashboard and metrics file of a project, and its datasets' parameters, each with its problems. */
export interface ProjectRead {
  /** By name. Objects with no prototype, so that a file named `__proto__` is a name like any other. */
  metrics: Record<string, MetricsFileRead>;
  /** By name, as `metrics`. */
  dashboards: Record<string, DashboardFileRead>;
  datasets: DatasetFiles;
  /** The data files that the metrics files read, relative to the project, each once. */
  data: string[];
  /** Every problem: the metrics files' first, then the dashboards', each file in name order. Empty when all is well. */
  problems: string[];
}

function posix(p: string): string {
  return p.split(path.sep).join("/");
}

function namesEnding(source: ProjectSource, folder: string, suffix: string): string[] {
  return source
    .list(folder)
    .filter((f) => f.endsWith(suffix))
    .sort();
}

/** The names of the SQL files in api/, sorted (as `listDatasets` lists a folder's). */
export function datasetNames(source: ProjectSource): string[] {
  return datasetNamesOf(source.list("api"));
}

/** The names of the SQL files in actions/ (write-back), sorted (as `listActions` lists them). */
export function actionNames(source: ProjectSource): string[] {
  return datasetNamesOf(source.list("actions"));
}

/**
 * What the page knows of each dataset (api/<name>.sql): its parameters (`-- param:`) and key (`-- key:`), not the SQL.
 * The same as the API's `api/schema` lists. Each file is read with the quoting rules of its database when `env` names
 * its URL (DEVBI_DB…), and of all of them otherwise. A file that does not parse is in `errors`: a problem only for the
 * dashboards that read it (the API reports it too).
 */
export async function readDatasetFiles(source: ProjectSource, env: Record<string, string | undefined> = process.env): Promise<DatasetFiles> {
  const out: DatasetFiles = { datasets: {}, errors: {} };
  for (const name of datasetNames(source)) {
    try {
      const text = await source.read(`api/${name}.sql`);
      const d = parseDataset(name, text, dialectOf(env[connectionVariable(connectionOf(text))] ?? ""));
      out.datasets[name] = { parameters: d.parameters, ...(d.key ? { key: d.key } : {}) };
    } catch (e) {
      out.errors[name] = (e as Error).message;
    }
  }
  return out;
}

/**
 * Problems with a dashboard's datasets and parameters: a tile's `query.dataset` with no file (or one that does not
 * parse), `query.params` the dataset does not have, and parameters that do not merge (`dashboardParams`).
 */
export function datasetProblems(rel: string, d: Dashboard, files: DatasetFiles): string[] {
  const out = new Set<string>();
  for (const p of dashboardParams(d, files.datasets).problems) {
    // A file that is there but does not parse: its own message, not "がありません".
    out.add(`${rel}: ${p.replace(/データセット (\S+) がありません（api\/\S+\.sql）/, (all, n: string) => (Object.hasOwn(files.errors, n) ? files.errors[n]! : all))}`);
  }
  return [...out];
}

/** Problems with the files a dashboard points at: its metrics files and promoted tiles. */
export function dashboardProblems(exists: ProjectSource["exists"], rel: string, d: Dashboard): string[] {
  const problems: string[] = [];
  const metricsNames = new Set([d.metrics, ...d.tiles.map((t) => t.query?.metrics)].filter((x): x is string => !!x));
  for (const m of metricsNames) {
    if (!exists(`models/${m}.metrics.yaml`)) problems.push(`${rel}: 指標ファイル models/${m}.metrics.yaml がありません`);
  }
  for (const t of d.tiles) {
    if (!t.component) continue;
    // Same resolution as the runtime, so what passes here is what the build bundles (import.meta.glob).
    const resolved = resolveComponent(`/${rel}`, t.component);
    const problem = componentProblem(resolved);
    if (problem) problems.push(`${rel}: タイル ${t.id} の ${t.component}: ${problem}`);
    else if (!exists(resolved.slice(1))) problems.push(`${rel}: タイル ${t.id} のファイル ${t.component} がありません`);
  }
  return problems;
}

/**
 * The data files a metrics view's model reads (relative to the project), and problems with them. `missing`: the files
 * that are not there (their lines are in `problems` too).
 */
export function modelSources(exists: ProjectSource["exists"], rel: string, view: MetricsView): { data: string[]; missing: MissingData[]; problems: string[] } {
  const data: string[] = [];
  const missing: MissingData[] = [];
  const problems: string[] = [];
  for (const s of scanSources(view.model)) {
    if (s.format === "api") {
      // Rows from the read-only API: the SQL file stays on the server (never copied into the build).
      if (!exists(`api/${s.path}.sql`)) problems.push(`${rel}: API の SQL ファイル api/${s.path}.sql がありません`);
      continue;
    }
    if (hasUrlScheme(s.path)) continue;
    const p = posix(path.normalize(s.path));
    if (p.startsWith("..") || path.isAbsolute(s.path)) {
      problems.push(`${rel}: データのパスはプロジェクトの中を相対パスで書いてください: ${s.path}`);
    } else if (!exists(p)) {
      const problem = `${rel}: データファイル ${s.path} がありません`;
      problems.push(problem);
      missing.push({ file: p, problem });
    } else if (!data.includes(p)) {
      data.push(p);
    }
  }
  return { data, missing, problems };
}

/**
 * Read and check every dashboard and metrics file, and the datasets' parameters. Never throws for a file: each file
 * has its problems, and `problems` has them all. `env`: where the datasets' connection URLs are (to read each SQL
 * file with its database's rules).
 */
export async function readProjectFiles(source: ProjectSource, env?: Record<string, string | undefined>): Promise<ProjectRead> {
  const datasets = await readDatasetFiles(source, env);
  const out: ProjectRead = { metrics: Object.create(null), dashboards: Object.create(null), datasets, data: [], problems: [] };
  // Called as a method, whatever the source is (a class's `exists` needs its `this`).
  const exists = (file: string) => source.exists(file);
  for (const f of namesEnding(source, "models", ".metrics.yaml")) {
    const name = f.slice(0, -".metrics.yaml".length);
    const file = `models/${f}`;
    const read: MetricsFileRead = { file, data: [], missing: [], problems: [] };
    out.metrics[name] = read;
    try {
      read.spec = parseYaml(await source.read(file));
      read.view = defineMetricsView(read.spec, name, file);
      const sources = modelSources(exists, file, read.view);
      read.data = sources.data;
      read.missing = sources.missing;
      read.problems.push(...sources.problems);
      for (const p of sources.data) if (!out.data.includes(p)) out.data.push(p);
    } catch (e) {
      read.problems.push(e instanceof MetricsError ? e.message : `${file}: ${(e as Error).message}`);
    }
    out.problems.push(...read.problems);
  }
  for (const f of namesEnding(source, "dashboards", ".dash.json")) {
    const name = f.slice(0, -".dash.json".length);
    const file = `dashboards/${f}`;
    const read: DashboardFileRead = { file, problems: [] };
    out.dashboards[name] = read;
    try {
      read.spec = JSON.parse(await source.read(file));
      const d = defineDashboard(read.spec, name, file);
      read.problems.push(...dashboardProblems(exists, file, d), ...datasetProblems(file, d, datasets));
      read.dashboard = d;
    } catch (e) {
      read.problems.push(e instanceof DashboardError ? e.message : `${file}: ${(e as Error).message}`);
    }
    out.problems.push(...read.problems);
  }
  return out;
}

/** Whether a project's API filters rows by the signed-in user, and why. */
export interface RowLevelMode {
  on: boolean;
  why?: string;
}

/**
 * Row-level mode as the project's files say it (row-level-security.md 6.4): on when there is an access/ folder, or a
 * SQL file in api/ uses `:user.` or has a `-- roles:` / `-- access:` line (or cannot be read: it may be one that
 * filters). Not the host's `requireUser`, which is not in the files.
 */
export async function rowLevelModeOf(source: ProjectSource): Promise<RowLevelMode> {
  if (source.exists("access")) return { on: true, why: "access/ フォルダがあるため" };
  for (const name of datasetNames(source)) {
    let text: string;
    try {
      text = await source.read(`api/${name}.sql`);
    } catch {
      // a file that cannot be read now may be one that filters: on, rather than off
      return { on: true, why: `api/${name}.sql を読めないため` };
    }
    const signal = rowLevelSignal(text);
    if (signal) return { on: true, why: `api/${name}.sql に ${signal} があるため` };
  }
  return { on: false };
}
