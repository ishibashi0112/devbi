// What the admin console shows, read from one commit (design 5): the projects (a folder whose dashboards/ has
// *.dash.json), what is in each and how it connects, and the links to the remote. Nothing here runs the project's code
// or connects to a database.
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import {
  componentProblem,
  customQuery,
  customViews,
  dashboardParams,
  hasUrlScheme,
  resolveComponent,
  scanSources,
  TILE_TYPES,
  type Dashboard,
  type MetricsView,
} from "devbi";
import {
  actionNames,
  connectionOf,
  connectionVariable,
  datasetNames,
  dialectOf,
  parseAction,
  parseDataset,
  readProjectFiles,
  rowLevelModeOf,
  writeTarget,
  writeVariable,
  type Dialect,
  type ProjectSource,
} from "@devbi/server/project";
import { ConfigError, excluded, isSafeUrl, parseConfig, type CatalogConfig, type DatabaseKind, type ProjectConfig } from "./config.js";
import { devServerOf } from "./dev.js";
import { GitError, GitTree, commitSource, gitText, gitTry, isFile, isSymlink, joinPath } from "./git.js";
import { HistoryBuilder, MIN_GIT, gitVersion, hasDashboards, readLog, shallowCommits, tooOld } from "./history.js";
import { parseRemote, remoteLinks } from "./remote.js";
import {
  CATALOG_FORMAT,
  type ActionEntry,
  type Catalog,
  type CommitEntry,
  type ConnectionEntry,
  type DashboardEntry,
  type DataEntry,
  type DatasetEntry,
  type HistoryInfo,
  type MetricsEntry,
  type Place,
  type ProjectEntry,
  type RepoInfo,
  type TileEntry,
} from "./types.js";
import { countViews } from "./views.js";

export interface CatalogOptions {
  /** The repository: a working tree (any folder in it) or a bare repository. Default: the current folder. */
  repo?: string;
  /** The commit to read. Default: HEAD. */
  ref?: string;
  /** The branch's name, for the links to files as they are now. Default: the ref's, the CI's, or HEAD's branch. */
  branch?: string;
  /** The remote the links are to. Default: origin (none when there is no origin). */
  remote?: string;
  /** devbi-catalog.yaml: a file on this computer, or the config itself. Default: the one in the commit, if any. */
  config?: string | CatalogConfig;
  /** false: leave the SQL files' text out. */
  sql?: boolean;
  /** When it is made. Default: now. */
  now?: Date;
  /** Where the CI's variables are (GITHUB_REF, BUILD_SOURCEBRANCH): for the branch's name. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** At most this many commits in the history (the newest that change a project). 0: no history. Default: 5000. */
  maxCommits?: number;
  /** Keep the commits' email addresses. Default: names only. */
  emails?: boolean;
  /** Told what git said when the history could not be read (catalog.json only says that it could not). */
  warn?: (message: string) => void;
  /** The web server's access logs (files, or folders with them): count the dashboards' views from them (`viewCounts`). */
  accessLogs?: readonly string[];
  /** The time zone the views' days are in. Default: this computer's. */
  timeZone?: string;
}

export const CONFIG_FILE = "devbi-catalog.yaml";
export const DEFAULT_MAX_COMMITS = 5000;
const DEFAULT_TITLE = "DevBI 管理画面";

const DASH = /^(?:(.*)\/)?dashboards\/[^/]+\.dash\.json$/;
/** A connection's variable: DEVBI_DB, DEVBI_DB_<NAME>, and the write ones (DEVBI_WRITE_DB…). */
const ENV_NAME = /^DEVBI_(?:WRITE_)?DB(?:_[A-Z0-9_]+)?$/;
/** Git LFS's stand-in for a file (what is committed instead of it). */
const LFS = "version https://git-lfs.github.com/spec/v1";

const KIND_OF_DIALECT: Record<Dialect, DatabaseKind> = { mssql: "mssql", oracle: "oracle", mysql: "mysql", postgres: "pg", sqlite: "sqlite" };
/** A URL of the kind, with nothing after its scheme: all the SQL reader needs (dialectOf). */
const SCHEME_OF_KIND: Record<DatabaseKind, string> = { mssql: "mssql:", oracle: "oracle:", mysql: "mysql:", pg: "postgres:", sqlite: "sqlite:" };

const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The folders that are projects: each folder whose dashboards/ directly has a *.dash.json file (design 5.1). */
export function findProjects(tree: GitTree): string[] {
  const out = new Set<string>();
  for (const [file, entry] of tree.files) {
    const m = DASH.exec(file);
    if (!m || !isFile(entry)) continue;
    const folder = m[1] ?? "";
    // A package's own files that someone committed (node_modules/…/template) are not the repository's projects.
    if (folder.split("/").includes("node_modules")) continue;
    out.add(folder);
  }
  return [...out].sort(byName);
}

/** The project a file is in: the innermost one (`a/b/x` is in `a/b`, not in `a`), or undefined. */
export function ownerOf(file: string, projects: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const p of projects) {
    if ((p === "" || file.startsWith(`${p}/`)) && (best === undefined || p.length > best.length)) best = p;
  }
  return best;
}

/** The folders from `folder` up to the root: `a/b` → `a/b`, `a`, "". */
function upward(folder: string): string[] {
  const out = [folder];
  while (folder) {
    const slash = folder.lastIndexOf("/");
    folder = slash < 0 ? "" : folder.slice(0, slash);
    out.push(folder);
  }
  return out;
}

const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** One place, or several by label, as a list. */
function placesOf(v: string | Record<string, string> | undefined): Place[] {
  if (v === undefined) return [];
  if (typeof v === "string") return [{ label: "本番", url: v }];
  return Object.entries(v).map(([label, url]) => ({ label, url }));
}

/**
 * A URL a model reads, as the admin console shows it: the same text, without what may hold a key. For http(s) and
 * ftp, the user and password, the query and the fragment (a signed URL's `?X-Amz-Signature=…`, a SAS token). For the
 * other schemes (`s3://`, `abfss://`, `gs://`…), a user only with a password (`abfss://fs@account…` names a file
 * system), and a query only of `key=value` (`?s3_secret_access_key=…`; a `?` is also a glob in DuckDB).
 */
export function shownUrl(url: string): string {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([\s\S]*)$/.exec(url);
  if (!m) return url;
  const [, scheme, authority, rest] = m as unknown as [string, string, string, string];
  const at = authority.lastIndexOf("@");
  const web = /^(?:https?|ftps?)$/i.test(scheme);
  const host = at >= 0 && (web || authority.slice(0, at).includes(":")) ? authority.slice(at + 1) : authority;
  const path = web ? rest.replace(/[?#][\s\S]*$/, "") : rest.replace(/\?[^?#=/]+=[\s\S]*$/, "");
  return `${scheme}://${host}${path}`;
}

/** Where a dashboard is in production (design 9): its own `dashboards.<name>`, else the project's `site` and `url`. */
export function placesOfDashboard(config: ProjectConfig | undefined, name: string): Place[] {
  if (!config) return [];
  if (config.dashboards && Object.hasOwn(config.dashboards, name)) return placesOf(config.dashboards[name]);
  const encoded = encodeURIComponent(name);
  return [
    ...placesOf(config.site).map((p) => ({ label: p.label, url: `${p.url}#/${encoded}` })),
    ...placesOf(config.url).map((p) => ({ label: p.label, url: p.url.replaceAll("{dashboard}", encoded) })),
    // Checked again with the name in it: `{dashboard}:…` with a dashboard named javascript would be a script.
  ].filter((p) => isSafeUrl(p.url));
}

/** The branch's name for the links (design 8.2): `--branch`, the ref's, the CI's, then HEAD's. */
async function branchOf(repo: string, ref: string, options: CatalogOptions, env: Record<string, string | undefined>): Promise<string | undefined> {
  if (options.branch) return options.branch;
  if (ref !== "HEAD") {
    const name = ref.replace(/^refs\/heads\//, "");
    if (await gitTry(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return name;
    // origin/main → main
    if (await gitTry(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref.replace(/^refs\/remotes\//, "")}`])) {
      return ref.replace(/^refs\/remotes\//, "").replace(/^[^/]+\//, "");
    }
  }
  // GitHub Actions (GITHUB_REF_NAME is a tag's or "41/merge" for other events) and Azure Pipelines (BUILD_SOURCEBRANCHNAME
  // is only the last part of feature/x): the full ref, when it is a branch's.
  for (const v of [env.GITHUB_REF, env.BUILD_SOURCEBRANCH]) {
    if (v?.startsWith("refs/heads/")) return v.slice("refs/heads/".length);
  }
  if (ref === "HEAD") return gitTry(repo, ["symbolic-ref", "--short", "--quiet", "HEAD"]);
  return undefined;
}

/** A connection's kind of database, where the kind is from, and whether the .env has it. */
interface ConnectionKind {
  kind?: DatabaseKind;
  from?: string;
  inEnv: boolean;
}

/** The connections' kinds of database: the config's, else the committed .env's (never the URL in it). */
function connectionKinds(envFile: string | undefined, text: string | undefined, config: CatalogConfig): Map<string, ConnectionKind> {
  const out = new Map<string, ConnectionKind>();
  if (envFile !== undefined && text !== undefined) {
    let vars: Record<string, string | undefined> = {};
    try {
      vars = parseEnv(text.replace(/^\uFEFF/, ""));
    } catch {
      // not a .env that Node reads: no kinds from it
    }
    for (const [name, value] of Object.entries(vars)) {
      if (!ENV_NAME.test(name)) continue;
      const dialect = value ? dialectOf(value) : undefined;
      out.set(name, dialect ? { kind: KIND_OF_DIALECT[dialect], from: envFile, inEnv: true } : { inEnv: true });
    }
  }
  for (const [name, kind] of Object.entries(config.connections)) {
    if (kind) out.set(name, { kind, from: "config", inEnv: out.get(name)?.inEnv ?? false });
  }
  return out;
}

interface ProjectContext {
  tree: GitTree;
  folder: string;
  projects: string[];
  config: CatalogConfig;
  sql: boolean;
}

/** The files a project's catalog reads, to read them all with one git (GitTree.preload). */
function filesToRead(tree: GitTree, folder: string): string[] {
  const at = (f: string) => inFolder(folder, f);
  const out: string[] = [];
  for (const [sub, suffix] of [
    ["dashboards", ".dash.json"],
    ["models", ".metrics.yaml"],
    ["api", ".sql"],
    ["actions", ".sql"],
  ] as const) {
    for (const name of tree.list(at(sub))) if (name.endsWith(suffix)) out.push(at(`${sub}/${name}`));
  }
  for (const dir of upward(folder)) out.push(inFolder(dir, "package.json"), inFolder(dir, ".env"));
  return out;
}

/** The nearest package.json (the project's folder, or one it is in), as the catalog shows it. */
async function packageOf(tree: GitTree, folder: string): Promise<{ entry?: ProjectEntry["package"]; problem?: string; dir?: string }> {
  for (const dir of upward(folder)) {
    const file = inFolder(dir, "package.json");
    const e = tree.files.get(file);
    if (!e || !isFile(e)) continue;
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse((await tree.text(file)).replace(/^﻿/, "")) as Record<string, unknown>;
      if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) throw new Error("オブジェクトではありません");
    } catch (err) {
      return { problem: `${file} を読めません: ${(err as Error).message}`, dir };
    }
    const devbi: Record<string, string> = {};
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = pkg[key];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
        if ((name === "devbi" || name.startsWith("@devbi/")) && typeof range === "string" && !(name in devbi)) devbi[name] = range;
      }
    }
    return { entry: { file, ...(typeof pkg.name === "string" ? { name: pkg.name } : {}), devbi }, dir };
  }
  return {};
}

/** The metrics files a tile reads: its Malloy or SQL's names, else its own (or the dashboard's, or the only one). */
function tileMetrics(d: Dashboard, t: Dashboard["tiles"][number], names: readonly string[]): string[] {
  const q = t.query;
  if (q?.dataset !== undefined) return [];
  if (q && customQuery(q)) return customViews(q, names);
  const own = (q?.metrics ?? (t.type === "date-range" && typeof t.options?.metrics === "string" ? t.options.metrics : undefined)) as string | undefined;
  // A built-in tile that reads no query (markdown; date-range reads the time column of its `metrics`, or of the
  // dashboard's), and a custom tile with none in dash.json (it may have one in its .tsx, which is not read here):
  // none that are known.
  const info = t.type ? (TILE_TYPES as Record<string, { query: boolean }>)[t.type] : undefined;
  if (t.component ? !q : !info?.query && t.type !== "date-range") return [];
  const name = own ?? d.metrics ?? (names.length === 1 ? names[0] : undefined);
  return name && names.includes(name) ? [name] : [];
}

function tileEntry(file: string, d: Dashboard, t: Dashboard["tiles"][number], names: readonly string[]): TileEntry {
  const q = t.query;
  const custom = q ? customQuery(q) : undefined;
  const metrics = tileMetrics(d, t, names);
  const actions = tileActions(t);
  let component: string | undefined;
  if (t.component) {
    const resolved = resolveComponent(`/${file}`, t.component);
    component = componentProblem(resolved) ? t.component : resolved.slice(1);
  }
  return {
    id: t.id,
    ...(t.type ? { type: t.type } : {}),
    ...(component ? { component } : {}),
    ...(t.title ? { title: t.title } : {}),
    x: t.x,
    y: t.y,
    w: t.w,
    h: t.h,
    ...(metrics.length ? { metrics } : {}),
    ...(q?.measures?.length ? { measures: [...q.measures] } : {}),
    ...(q?.dimensions?.length ? { dimensions: [...q.dimensions] } : {}),
    ...(q?.time ? { time: q.time } : {}),
    ...(q?.dataset !== undefined ? { dataset: q.dataset } : {}),
    ...(custom ? { lang: custom.lang } : {}),
    ...(actions.length ? { actions } : {}),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The actions a tile runs, as its dash.json names them: an input tile's `query.action`, the buttons of a dataset's
 * table or of a schedule (`options.actions[].action`), and a schedule's `options.add.action`.
 */
function tileActions(t: Dashboard["tiles"][number]): string[] {
  const names: string[] = [];
  const action = (t.query as { action?: unknown } | undefined)?.action;
  if (t.type === "form" && typeof action === "string") names.push(action);
  const o = t.options;
  if ((t.type === "table" || t.type === "schedule") && isRecord(o)) {
    if (Array.isArray(o.actions)) for (const a of o.actions) if (isRecord(a) && typeof a.action === "string") names.push(a.action);
    if (t.type === "schedule" && isRecord(o.add) && typeof o.add.action === "string") names.push(o.add.action);
  }
  return unique(names);
}

function metricsEntry(name: string, file: string, view: MetricsView | undefined, data: string[], problems: string[]): MetricsEntry {
  const sources = view ? scanSources(view.model) : [];
  return {
    name,
    file,
    ...(view?.label ? { label: view.label } : {}),
    ...(view?.description ? { description: view.description } : {}),
    measures: view ? Object.keys(view.measures) : [],
    dimensions: view ? Object.keys(view.dimensions) : [],
    ...(view?.time ? { time: view.time.name } : {}),
    data,
    datasets: unique(sources.filter((s) => s.format === "api").map((s) => s.path)),
    urls: unique(sources.filter((s) => s.format !== "api" && hasUrlScheme(s.path)).map((s) => shownUrl(s.path))),
    usedBy: [],
    problems,
  };
}

async function datasetEntry(source: ProjectSource, name: string, kinds: Map<string, { kind?: DatabaseKind }>, sql: boolean): Promise<DatasetEntry> {
  const file = `api/${name}.sql`;
  let text: string;
  try {
    text = await source.read(file);
  } catch (e) {
    return { name, file, connection: "DEVBI_DB", parameters: [], values: [], usedBy: [], valuesOf: [], problems: [`${file}: ${(e as Error).message}`] };
  }
  const connection = connectionVariable(connectionOf(text));
  const kind = kinds.get(connection)?.kind;
  const base = { name, file, connection, values: [] as string[], usedBy: [], valuesOf: [], ...(sql ? { sql: text } : {}) };
  try {
    const d = parseDataset(name, text, kind ? dialectOf(SCHEME_OF_KIND[kind]) : undefined);
    return {
      ...base,
      ...(d.description ? { description: d.description } : {}),
      ...(d.snapshot ? { snapshot: d.snapshot } : {}),
      parameters: d.parameters,
      ...(d.user?.length ? { user: d.user } : {}),
      ...(d.roles ? { roles: d.roles } : {}),
      ...(d.access ? { access: d.access } : {}),
      ...(d.key ? { key: d.key } : {}),
      values: unique(d.parameters.flatMap((p) => (p.values ? [p.values] : []))),
      problems: [],
    };
  } catch (e) {
    return { ...base, parameters: [], problems: [(e as Error).message] };
  }
}

/**
 * An action (actions/<name>.sql), read with the quoting rules of the database its write connection names (else its
 * read connection's: most likely the same database; all of them when neither kind is known).
 */
async function actionEntry(source: ProjectSource, name: string, kinds: Map<string, { kind?: DatabaseKind }>, sql: boolean): Promise<ActionEntry> {
  const file = `actions/${name}.sql`;
  let text: string;
  try {
    text = await source.read(file);
  } catch (e) {
    return { name, file, connection: "DEVBI_WRITE_DB", parameters: [], roles: [], values: [], usedBy: [], problems: [`${file}: ${(e as Error).message}`] };
  }
  const connection = connectionOf(text);
  const variable = writeVariable(connection);
  const kind = kinds.get(variable)?.kind ?? kinds.get(connectionVariable(connection))?.kind;
  const dialect = kind ? dialectOf(SCHEME_OF_KIND[kind]) : undefined;
  const base = { name, file, connection: variable, usedBy: [], ...(sql ? { sql: text } : {}) };
  try {
    const a = parseAction(name, text, dialect);
    const target = writeTarget(a.sql, dialect);
    return {
      ...base,
      ...(a.description ? { description: a.description } : {}),
      kind: a.kind,
      ...(target ? { target } : {}),
      parameters: a.parameters,
      ...(a.user?.length ? { user: a.user } : {}),
      roles: a.roles,
      values: unique(a.parameters.flatMap((p) => (p.values ? [p.values] : []))),
      problems: [],
    };
  } catch (e) {
    return { ...base, parameters: [], roles: [], values: [], problems: [(e as Error).message] };
  }
}

/** One project's catalog (design 6.2). */
async function projectEntry(ctx: ProjectContext): Promise<ProjectEntry> {
  const { tree, folder, projects, config } = ctx;
  const source = commitSource(tree, folder);
  const pc = config.projects.get(folder);
  const pkg = await packageOf(tree, folder);
  // .env as the dev server reads it: in the project's folder, else in its package's (where vite.config usually is).
  const envFile = [inFolder(folder, ".env"), ...(pkg.dir !== undefined ? [inFolder(pkg.dir, ".env")] : [])].find((f) => {
    const e = tree.files.get(f);
    return e && isFile(e);
  });
  const envText = envFile === undefined ? undefined : await tree.text(envFile).catch(() => undefined);
  const kinds = connectionKinds(envFile, envText, config);
  const env: Record<string, string> = {};
  for (const [name, k] of kinds) if (k.kind) env[name] = SCHEME_OF_KIND[k.kind];

  const read = await readProjectFiles(source, env);
  const dev = await devServerOf(tree, folder);
  const metricsNames = Object.keys(read.metrics);

  const metrics: MetricsEntry[] = Object.entries(read.metrics).map(([name, m]) => {
    const missing = new Set(m.missing.map((x) => x.problem));
    return metricsEntry(
      name,
      m.file,
      m.view,
      unique([...m.data, ...m.missing.map((x) => x.file)]),
      m.problems.filter((p) => !missing.has(p)),
    );
  });
  const metricsBy = new Map(metrics.map((m) => [m.name, m]));

  const datasets: DatasetEntry[] = [];
  for (const name of datasetNames(source)) datasets.push(await datasetEntry(source, name, kinds, ctx.sql));
  const datasetBy = new Map(datasets.map((d) => [d.name, d]));
  for (const d of datasets) for (const v of d.values) datasetBy.get(v)?.valuesOf.push(d.name);
  const actions: ActionEntry[] = [];
  for (const name of actionNames(source)) actions.push(await actionEntry(source, name, kinds, ctx.sql));
  const actionBy = new Map(actions.map((a) => [a.name, a]));
  for (const a of actions) {
    for (const v of a.values) {
      const d = datasetBy.get(v);
      if (d) (d.valuesOfActions ??= []).push(a.name);
      else a.problems.push(`${a.file}: values=${v} のデータセット api/${v}.sql がありません`);
    }
  }
  /**
   * The SQL files a dashboard's parameter bar takes its choices from: as the page decides them (dash.json's
   * `params.<name>.values` first, else the SQL's `-- param: … values=`, and the choices' own parameters' choices).
   */
  const choicesOf = (d: Dashboard) => dashboardParams(d, read.datasets.datasets).params.flatMap((p) => (p.values ? [p.values] : []));

  const dashboards: DashboardEntry[] = Object.entries(read.dashboards).map(([name, r]) => {
    const d = r.dashboard;
    const spec = r.spec as { title?: unknown; description?: unknown } | undefined;
    const title = d?.title ?? (typeof spec?.title === "string" ? spec.title : undefined);
    const description = d?.description;
    const tiles = d ? d.tiles.map((t) => tileEntry(r.file, d, t, metricsNames)) : [];
    const usesMetrics = unique([...(d?.metrics && metricsBy.has(d.metrics) ? [d.metrics] : []), ...tiles.flatMap((t) => t.metrics ?? [])]);
    const runs = unique(tiles.flatMap((t) => t.actions ?? []));
    const sql = unique([
      ...usesMetrics.flatMap((m) => metricsBy.get(m)?.datasets ?? []),
      ...tiles.flatMap((t) => (t.dataset !== undefined ? [t.dataset] : [])),
      ...(d ? choicesOf(d) : []),
      // the choices of the boxes its tiles write from (an action's values=): the page reads them too
      ...runs.flatMap((n) => actionBy.get(n)?.values ?? []),
    ]).filter((n) => datasetBy.has(n));
    // (an action that is not there: its tile says so on the page; devbi-check fails)
    const missing = tiles.flatMap((t) => (t.actions ?? []).filter((n) => !actionBy.has(n)).map((n) => `${r.file}: タイル ${t.id}: 操作 actions/${n}.sql がありません`));
    return {
      name,
      file: r.file,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(d ? { columns: d.columns ?? 12 } : {}),
      tiles,
      metrics: usesMetrics,
      datasets: sql,
      data: unique(usesMetrics.flatMap((m) => metricsBy.get(m)?.data ?? [])),
      actions: runs.filter((n) => actionBy.has(n)),
      connections: unique([...sql.map((n) => datasetBy.get(n)!.connection), ...runs.flatMap((n) => actionBy.get(n)?.connection ?? [])]),
      components: unique(tiles.flatMap((t) => (t.component && !t.type ? [t.component] : []))),
      open: placesOfDashboard(pc, name),
      problems: unique([...r.problems, ...missing]),
      history: [],
      renamedFrom: [],
    };
  });
  for (const d of dashboards) {
    for (const m of d.metrics) metricsBy.get(m)?.usedBy.push(d.name);
    for (const n of d.datasets) datasetBy.get(n)!.usedBy.push(d.name);
    for (const n of d.actions) actionBy.get(n)!.usedBy.push(d.name);
  }

  const connections: ConnectionEntry[] = unique([...kinds.keys(), ...datasets.map((d) => d.connection), ...actions.map((a) => a.connection)])
    .filter((v) => datasets.some((d) => d.connection === v) || actions.some((a) => a.connection === v) || kinds.get(v)?.inEnv)
    .sort(byName)
    .map((variable) => {
      const k = kinds.get(variable);
      const writes = actions.filter((a) => a.connection === variable).map((a) => a.name);
      return {
        variable,
        ...(k?.kind ? { kind: k.kind } : {}),
        ...(k?.from ? { from: k.from } : {}),
        usedBy: datasets.filter((d) => d.connection === variable).map((d) => d.name),
        ...(writes.length ? { actions: writes } : {}),
      };
    });

  const data = await dataEntries(tree, folder, projects, metrics);
  const access = tree
    .list(inFolder(folder, "access"))
    .sort(byName)
    .map((n) => `access/${n}`);
  const problems = unique([
    ...metrics.flatMap((m) => m.problems),
    ...dashboards.flatMap((d) => d.problems),
    ...datasets.flatMap((d) => d.problems),
    ...actions.flatMap((a) => a.problems),
    ...(pkg.problem ? [pkg.problem] : []),
  ]);
  const last = folder.slice(folder.lastIndexOf("/") + 1);
  return {
    path: folder,
    title: pc?.title ?? (last || pkg.entry?.name || "ルート"),
    ...(pc?.owner ? { owner: pc.owner } : {}),
    ...(pc?.description ? { description: pc.description } : {}),
    ...(pkg.entry ? { package: pkg.entry } : {}),
    connections,
    rowLevel: await rowLevelModeOf(source),
    access,
    dashboards,
    metrics,
    datasets,
    actions,
    data,
    problems,
    history: [],
    owners: [],
    deleted: [],
    open: placesOf(pc?.site).filter((p) => isSafeUrl(p.url)),
    ...(dev ? { dev } : {}),
  };
}

/** The symbolic link a path goes through (`data` for `data/a.csv` when data/ is a link), or undefined. */
function linkAbove(tree: GitTree, file: string): string | undefined {
  for (let slash = file.indexOf("/"); slash > 0; slash = file.indexOf("/", slash + 1)) {
    const e = tree.files.get(file.slice(0, slash));
    if (e && isSymlink(e)) return file.slice(0, slash);
  }
  return undefined;
}

/** The project's data files: what is committed in data/, and what its metrics files read (committed or not). */
async function dataEntries(tree: GitTree, folder: string, projects: readonly string[], metrics: MetricsEntry[]): Promise<DataEntry[]> {
  const prefix = inFolder(folder, "");
  const files = new Set<string>();
  for (const [file] of tree.files) {
    if (file.startsWith(inFolder(folder, "data/")) && ownerOf(file, projects) === folder) files.add(file.slice(prefix.length));
  }
  for (const m of metrics) for (const f of m.data) files.add(f);
  const inRepo = (file: string) => joinPath(folder, file);
  // Sizes only now, and only of these (a partial clone fetches each file it is asked about).
  await tree.sizes([...files].flatMap((f) => inRepo(f) ?? []));
  // Small files may be Git LFS's stand-ins: read them to tell.
  const small = [...files].flatMap((f) => {
    const p = inRepo(f);
    const e = p === undefined ? undefined : tree.files.get(p);
    return p !== undefined && e && isFile(e) && e.size !== undefined && e.size < 1024 ? [p] : [];
  });
  await tree.preload(small);
  const out: DataEntry[] = [];
  for (const file of [...files].sort(byName)) {
    const p = inRepo(file);
    const e = p === undefined ? undefined : tree.files.get(p);
    const entry: DataEntry = { file, committed: !!e, usedBy: metrics.filter((m) => m.data.includes(file)).map((m) => m.name) };
    if (e) {
      if (e.size !== undefined) entry.size = e.size;
      if (isSymlink(e)) entry.symlink = true;
      else if (p !== undefined && small.includes(p) && (await tree.text(p).catch(() => "")).startsWith(LFS)) entry.lfs = true;
    } else if (p !== undefined && linkAbove(tree, p) !== undefined) {
      // Behind a link in the commit (data/ itself is a link): the file is not in this repository's commit.
      entry.symlink = true;
    }
    out.push(entry);
  }
  return out;
}

/** Read a commit and make its catalog. Throws GitError (git failed) and ConfigError (devbi-catalog.yaml is wrong). */
export async function buildCatalog(options: CatalogOptions = {}): Promise<Catalog> {
  const repo = options.repo ?? ".";
  const ref = options.ref ?? "HEAD";
  const env = options.env ?? process.env;
  const noCommit = (args: string[], code: number | null) =>
    new GitError(args, `${ref ? `${ref} という` : ""}コミットがありません（--ref に、ブランチの名前かコミットの番号を書いてください）`, code);
  // Not a name git would read as one of its options (`--output=…`). (Not --end-of-options: rev-parse has it only
  // from Git 2.30.)
  if (ref.startsWith("-") || !ref) throw noCommit(["rev-parse"], 2);
  let commit: string;
  try {
    commit = await gitText(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
  } catch (e) {
    if (e instanceof GitError && /Needed a single revision|unknown revision|bad revision/i.test(e.stderr)) throw noCommit([...e.args], e.code);
    throw e;
  }
  const date = await gitText(repo, ["show", "-s", "--format=%cI", commit]);
  const tree = await GitTree.read(repo, commit);

  let config: CatalogConfig;
  /** A config file's text, or a ConfigError that says why it cannot be read. */
  const configText = async (file: string, read: () => Promise<string>) => {
    try {
      return await read();
    } catch (e) {
      throw new ConfigError(file, [`読めません: ${(e as Error).message}`]);
    }
  };
  if (typeof options.config === "object") config = options.config;
  else if (typeof options.config === "string") {
    const file = options.config;
    config = parseConfig(await configText(file, () => readFile(file, "utf8")), file);
  } else if (tree.files.has(CONFIG_FILE)) config = parseConfig(await configText(CONFIG_FILE, () => tree.text(CONFIG_FILE)), CONFIG_FILE);
  else config = parseConfig("");

  const found = findProjects(tree);
  const projects = found.filter((p) => !excluded(p, config.exclude));
  await tree.preload(projects.flatMap((p) => filesToRead(tree, p)));

  const entries: ProjectEntry[] = [];
  for (const folder of projects) {
    entries.push(await projectEntry({ tree, folder, projects, config, sql: options.sql !== false }));
  }

  const problems: string[] = [];
  for (const [key, pc] of config.projects) {
    const shown = key || ".";
    if (!found.includes(key)) {
      problems.push(`${CONFIG_FILE}: projects.${shown}: このフォルダにはプロジェクトがありません（dashboards/ に *.dash.json がありません）`);
    } else if (!projects.includes(key)) {
      problems.push(`${CONFIG_FILE}: projects.${shown}: このフォルダは exclude で外しています`);
    } else {
      const names = new Set(entries.find((e) => e.path === key)!.dashboards.map((d) => d.name));
      for (const name of Object.keys(pc.dashboards ?? {})) {
        if (!names.has(name)) problems.push(`${CONFIG_FILE}: projects.${shown}.dashboards.${name}: ダッシュボード ${name} がありません`);
      }
    }
  }

  const { history, commits } = await historyOf(repo, commit, date, tree, found, entries, options, problems);

  const remoteName = options.remote ?? "origin";
  const url = await gitTry(repo, ["remote", "get-url", remoteName]);
  if (url === undefined && options.remote) {
    throw new GitError(["remote", "get-url", remoteName], `リモート ${remoteName} がありません（git remote -v で確かめてください）`, 2);
  }
  const remote = url === undefined ? undefined : { name: remoteName, ...parseRemote(url) };
  const branch = await branchOf(repo, ref, options, env);
  const info: RepoInfo = {
    ref,
    commit,
    date,
    ...(branch ? { branch } : {}),
    ...(remote ? { remote } : {}),
    links: config.links !== undefined ? config.links : remote ? (remoteLinks(remote) ?? null) : null,
  };
  const catalog: Catalog = {
    format: CATALOG_FORMAT,
    title: config.title ?? DEFAULT_TITLE,
    ...(config.notice ? { notice: config.notice } : {}),
    generatedAt: (options.now ?? new Date()).toISOString(),
    repo: info,
    projects: entries,
    excluded: found.filter((p) => !projects.includes(p)),
    ...(config.views ? { views: config.views } : {}),
    history,
    commits,
    problems,
  };
  if (options.accessLogs?.length) {
    catalog.viewCounts = await countViews(catalog, { accessLogs: options.accessLogs, ...(options.timeZone ? { timeZone: options.timeZone } : {}) });
  }
  return catalog;
}

/** The history of changes (design 7), shared out to the entries. What stops it is a problem, not a failure. */
async function historyOf(
  repo: string,
  commit: string,
  date: string,
  tree: GitTree,
  found: string[],
  entries: ProjectEntry[],
  options: CatalogOptions,
  problems: string[],
): Promise<{ history: HistoryInfo; commits: CommitEntry[] }> {
  const max = options.maxCommits ?? DEFAULT_MAX_COMMITS;
  const history: HistoryInfo = { max };
  if (max <= 0) return { history: { max: 0 }, commits: [] };
  if (tree.partial) history.partial = true;
  const builder = new HistoryBuilder(found, entries, {
    max,
    emails: options.emails === true,
    date,
    remains: (sha, folder) => hasDashboards(repo, sha, folder),
  });
  let boundary: Set<string> | undefined;
  try {
    const version = await gitVersion(repo);
    if (version && tooOld(version)) {
      problems.push(`変更の履歴を読むには Git ${MIN_GIT.join(".")} 以上が要ります（いまは ${version.join(".")}）。履歴なしで作りました`);
      return { history: { ...history, unavailable: true }, commits: [] };
    }
    boundary = await shallowCommits(repo);
    if (boundary) builder.boundary(boundary);
    const projects = new Set(entries.map((e) => e.path));
    await readLog(
      repo,
      commit,
      found.filter((f) => f && !projects.has(f)),
      (c) => builder.add(c),
    );
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    // Not git's own words in catalog.json: they may name the remote (a partial clone that could not fetch a file).
    options.warn?.(e.message);
    problems.push("変更の履歴を読めませんでした（git が失敗しました）。履歴なしで作りました");
    for (const p of entries) {
      p.history = [];
      p.owners = [];
      p.deleted = [];
      for (const d of p.dashboards) {
        d.history = [];
        d.renamedFrom = [];
        delete d.added;
      }
      for (const x of [...p.metrics, ...p.datasets, ...p.data]) delete x.lastCommit;
    }
    return { history: { ...history, unavailable: true }, commits: [] };
  }
  builder.finish();
  if (builder.truncated) history.truncated = true;
  // A shallow clone whose history stops before max commits (read to its end, not to the repository's first commit),
  // or whose ends could not be read.
  if (boundary && (!boundary.size || (!builder.truncated && !builder.sawRoot))) {
    history.shallow = true;
    problems.push(
      "変更の履歴が途中までです（浅い clone なので、clone より前のコミットがありません）。CI では fetch-depth: 0（GitHub Actions の actions/checkout）か fetchDepth: 0（Azure Pipelines）で clone してください",
    );
  }
  return { history, commits: builder.commits };
}

/** How many problems a catalog has: the projects' and the others (for --strict). */
export function problemCount(catalog: Catalog): number {
  return catalog.problems.length + catalog.projects.reduce((n, p) => n + p.problems.length, 0) + (catalog.viewCounts?.problems.length ?? 0);
}
