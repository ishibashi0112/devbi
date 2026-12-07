// catalog.json: what the admin console shows, as data (design 4). The page reads it; so may other tools.
import type { ActionParameter, DatasetParameter, RowLevelMode, WriteKind } from "@devbi/server/project";
import type { DatabaseKind } from "./config.js";
import type { LinkTemplates, RemoteKind } from "./remote.js";

/** The version of catalog.json's shape. */
export const CATALOG_FORMAT = 1;

export interface Catalog {
  format: typeof CATALOG_FORMAT;
  /** The admin console's heading (the config's `title`). */
  title: string;
  /** Shown above every screen's heading (the config's `notice`): who may see it, and so on. */
  notice?: string;
  /** When it was made (ISO 8601, UTC). */
  generatedAt: string;
  repo: RepoInfo;
  projects: ProjectEntry[];
  /** Folders with dashboards that the config's `exclude` leaves out. */
  excluded: string[];
  /** Where views.json is, as the admin console sees it (the config's `views`). */
  views?: string;
  /** The views counted from the web server's access logs (`--access-log`), when it was given. */
  viewCounts?: ViewCounts;
  /** How much of the history there is. */
  history: HistoryInfo;
  /**
   * The commits that changed the projects' files, newest first: main's first parents (one merge or squash each), at
   * most `history.max` of them. The projects and dashboards point at these by their place in this list.
   */
  commits: CommitEntry[];
  /** Problems that are not of one project (the config's projects that are not there…). */
  problems: string[];
}

/**
 * The views of the dashboards, counted from the web server's access logs (design 10.7): the lines of
 * `devbi-view.txt?project=…&dashboard=…` that a dashboard built with `views: true` reads when it opens.
 */
export interface ViewCounts {
  /** The first and last line's time in the logs read (ISO 8601, UTC): the period they cover. */
  from?: string;
  to?: string;
  /** The time zone the days are in (the counting computer's, or TZ): `Asia/Tokyo`. */
  timeZone: string;
  /** The day the console was made, in that time zone (`2026-12-03`): the last of the days. */
  today: string;
  /** How many log files were read. */
  files: number;
  /** Whether the logs name who opened them (IIS's cs-username): else there are counts only, no people. */
  users: boolean;
  /** The views counted, of any dashboard (one person's opening of one dashboard once a minute). */
  total: number;
  /**
   * The catalog's projects ("" for the root) with lines in the logs, of any dashboard name: the projects built with
   * `views: true` and served where the logs are, and their first line's time (since when the project is counted).
   * Only their dashboards can be said not to be opened.
   */
  projects: { project: string; views: number; from: string }[];
  /** The catalog's dashboards that were opened (by their names now, the views of their names before too). */
  dashboards: DashboardViews[];
  /**
   * Views of names that no dashboard of the commit has (deleted ones, other repositories', names a page made up), the
   * most first; the project as in `projects` ("" for the root).
   */
  unknown: { views: number; top: { project: string; dashboard: string; views: number }[] };
  /** What stops the counting (no cs-uri-query, devbi-view.txt not there): problems of the catalog too. */
  problems: string[];
  /** What makes the counts partial (no names, logs shorter than 90 days, lines of another shape). */
  notes: string[];
}

export interface DashboardViews {
  /** The project's place ("" for the root) and the dashboard's name, as in `projects`. */
  project: string;
  name: string;
  /** The last 7, 30 and 90 days, back from `generatedAt`. */
  periods: { "7": ViewTally; "30": ViewTally; "90": ViewTally };
  /** The days it was opened (in the time zone of the computer that counted), oldest first; 400 days at most. */
  days: ({ date: string } & ViewTally)[];
  /** Where it was opened: DevbiApp (`app`), devbi-embed.js (`embed`), React's <Dashboard> (`react`). */
  via: Partial<Record<"app" | "embed" | "react", number>>;
  /** The last view (ISO 8601, UTC). */
  last?: string;
}

/** How often, and by how many people (only when the logs have names). */
export interface ViewTally {
  views: number;
  users?: number;
}

export interface RepoInfo {
  /** The ref as given (`HEAD`, `main`, `origin/main`). */
  ref: string;
  /** The commit's full id. */
  commit: string;
  /** The commit's committer date (ISO 8601, with its offset). */
  date: string;
  /** The branch's name (`--branch`, the ref's, the CI's, or HEAD's), when known: for the links to a file as it is now. */
  branch?: string;
  /** The remote the links are to, by its kind and web page: never its URL as configured (it may hold a token). */
  remote?: { name: string; kind: RemoteKind; web?: string };
  /** How to link to commits, files, folders and PRs; null: no links (show `git show <sha>` instead). */
  links: LinkTemplates | null;
}

/** A place in production: `本番`, `検証`, … */
export interface Place {
  label: string;
  url: string;
}

export interface ProjectEntry {
  /** The folder, from the repository's root ("" for the root). */
  path: string;
  title: string;
  owner?: string;
  description?: string;
  /** The nearest package.json (the folder's, or a folder it is in), and the DevBI packages' versions it asks for. */
  package?: { file: string; name?: string; devbi: Record<string, string> };
  /** The connections its SQL uses and its .env names, with their kind of database (never the URL). */
  connections: ConnectionEntry[];
  /** Row-level mode as the files say it (the host's `requireUser` is not in the files). */
  rowLevel: RowLevelMode;
  /** The files in access/ (`access/user.sql`). */
  access: string[];
  dashboards: DashboardEntry[];
  metrics: MetricsEntry[];
  datasets: DatasetEntry[];
  /** What it writes to the database (actions/*.sql, write-back). */
  actions: ActionEntry[];
  data: DataEntry[];
  /** Every problem of this project's files. Data files that are not committed are not problems (see `data`). */
  problems: string[];
  /** The commits that changed its files (places in `commits`, newest first). */
  history: number[];
  /**
   * Who changed it most in the year before the commit (by commits, among those in `commits`), at most 3: for when the
   * config names no `owner`.
   */
  owners: { name: string; commits: number }[];
  /** Dashboards that are no longer there, newest first. */
  deleted: DeletedDashboard[];
  /** Where its built site is in production (the config's `site`): the list of its dashboards. */
  open: Place[];
  /** How to open it on the dev server to change it, as its Vite config says (read as text, never run). */
  dev?: DevServerEntry;
}

/** Where to start Vite's dev server for a project, and where it opens (design 6.3 直すとき). */
export interface DevServerEntry {
  /** Where to run `command`, from the repository's root ("" for the root). */
  folder: string;
  /** `pnpm run dev`, `npx vite --config e2e/rls.vite.config.ts`. */
  command: string;
  /** `http://localhost:5173/`: the dashboards are at `<url>#/<name>`. */
  url: string;
  /** The Vite config that says it (`examples/sales/vite.config.ts`). */
  config: string;
}

export interface HistoryInfo {
  /** `--max-commits` (0: the history was not read, as asked). */
  max: number;
  /** There are older commits than those in `commits`. */
  truncated?: true;
  /**
   * The history stops where a shallow clone does, before `max` commits (a problem: CI should clone with fetch-depth:
   * 0). Not when `max` commits are read first.
   */
  shallow?: true;
  /** The history could not be read (a Git older than 2.31, or git log failed: `problems` says which). */
  unavailable?: true;
  /** A partial clone (--filter=blob:none): files are fetched as git needs them, which is slow for renames. */
  partial?: true;
}

export interface CommitEntry {
  /** The full id. */
  sha: string;
  /** The committer date (ISO 8601, with its offset). */
  date: string;
  /** As .mailmap says. */
  author: string;
  /** With `--emails` only. */
  email?: string;
  /** Who committed it, when not the author (a merge on GitHub: GitHub). */
  committer?: string;
  committerEmail?: string;
  subject: string;
  /** The PR's (merge request's) number, from the subject or the body. */
  pr?: number;
  /** The projects' files it changed. */
  files: CommitFile[];
}

export interface CommitFile {
  /** The project it is in (the innermost one). */
  project: string;
  /** `A`, `M`, `D`, `R` (renamed), `C` (copied), `T`. */
  status: string;
  /** From the repository's root. */
  path: string;
  /** Where it was, for `R` and `C` (from the repository's root). */
  from?: string;
  /** The project it was in, when it moved from another one. */
  fromProject?: string;
}

export interface DeletedDashboard {
  name: string;
  /** From the project, as it was. */
  file: string;
  /** From the repository's root, as it was (the project's folder may have moved since). */
  path: string;
  /** The commit that deleted it (a place in `commits`). */
  commit: number;
  /** The commit before that one (its first parent), where the file still is. */
  before?: string;
  /** Where it went, when it was renamed to a file that is not one of this project's dashboards (from the repository's root). */
  movedTo?: string;
}

export interface ConnectionEntry {
  /** `DEVBI_DB`, `DEVBI_DB_HR`. */
  variable: string;
  kind?: DatabaseKind;
  /** Where the kind is from: `config` (the config's `connections`), or the committed .env (from the repository's root). */
  from?: "config" | string;
  /** The datasets that use it. */
  usedBy: string[];
  /** The actions that write through it (a write connection: `DEVBI_WRITE_DB`). */
  actions?: string[];
}

export interface DashboardEntry {
  /** The file's name: the page's `#/<name>`. */
  name: string;
  /** From the project: `dashboards/<name>.dash.json`. */
  file: string;
  title?: string;
  description?: string;
  /** The grid's columns (dash.json's `columns`, else 12), when its dash.json could be read: the tiles' x and w are in these. */
  columns?: number;
  tiles: TileEntry[];
  /** The metrics files it reads (by name). */
  metrics: string[];
  /**
   * The SQL files it reads: through its metrics (`read_api`), its tiles (`query.dataset`), and its parameters' lists of
   * choices (dash.json's `params.<name>.values`, else the SQL's `values=`).
   */
  datasets: string[];
  /** The data files it reads, through its metrics. */
  data: string[];
  /** The actions its tiles run (an input tile's `query.action`, the buttons of a table or a schedule). */
  actions: string[];
  /** The connections of its SQL (and of its actions: the write ones). */
  connections: string[];
  /** Its custom tiles' files (from the project): what they read in their .tsx is not known here. */
  components: string[];
  /** Where it is in production (the config's `site`, `url`, `dashboards`). */
  open: Place[];
  problems: string[];
  /**
   * The commits that changed it: its own files (`own`: the dash.json, `dashboards/<name>/`, its custom tiles, under
   * their old names too) or the files it reads (its metrics files, SQL and data files as they are now) and the actions
   * its tiles run.
   */
  history: { commit: number; own: boolean }[];
  /**
   * Its names before, newest first: the commit that renamed (or moved) its dash.json, and the file as it was (from the
   * repository's root). A new name is a new `#/<name>`: the old one no longer opens.
   */
  renamedFrom: { name: string; file: string; commit: number }[];
  /** The commit that added it, when that is in `commits`. */
  added?: number;
}

export interface TileEntry {
  id: string;
  /** A built-in type; undefined for a custom tile. */
  type?: string;
  /** A custom tile's file, from the project. */
  component?: string;
  title?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The metrics files it reads. */
  metrics?: string[];
  measures?: string[];
  dimensions?: string[];
  time?: string;
  /** The SQL file whose rows it shows (`query.dataset`). */
  dataset?: string;
  /** Its query is Malloy or SQL (the metrics files it reads are those it names). */
  lang?: "malloy" | "sql";
  /** The actions it runs: an input tile's (`query.action`), a table's or a schedule's buttons (`options.actions`, `options.add`). */
  actions?: string[];
}

export interface MetricsEntry {
  name: string;
  file: string;
  label?: string;
  description?: string;
  measures: string[];
  dimensions: string[];
  /** The time column. */
  time?: string;
  /** The data files its model reads (from the project), committed or not. */
  data: string[];
  /** The SQL files its model reads (`read_api('name')`). */
  datasets: string[];
  /** The URLs its model reads (`read_parquet('https://…')`), without a user, password, query or fragment (they may hold a key). */
  urls: string[];
  /** The dashboards that read it. */
  usedBy: string[];
  problems: string[];
  /** The last commit that changed it (a place in `commits`). */
  lastCommit?: number;
}

export interface DatasetEntry {
  name: string;
  /** From the project: `api/<name>.sql`. */
  file: string;
  /** The comment lines above the SELECT, without the `connection:`, `param:`… lines. */
  description?: string;
  /** The connection's variable (`DEVBI_DB`, `DEVBI_DB_HR`). */
  connection: string;
  /** The times of day its snapshot is made. */
  snapshot?: string[];
  parameters: DatasetParameter[];
  /** The signed-in user's values it uses (`:user.region` → `region`). */
  user?: string[];
  /** `-- roles:`: only users with one of these may read it. */
  roles?: string[];
  /** `-- access: all`: every signed-in user gets every row, on purpose. */
  access?: "all";
  key?: string[];
  /** The SQL files its parameters take their choices from (`values=`). */
  values: string[];
  /** The dashboards that read it (directly, or for a list of choices). None: it is read only by the API's callers. */
  usedBy: string[];
  /** The SQL files whose parameters take their choices from it. */
  valuesOf: string[];
  /** The actions whose parameters take their choices from it (`values=`). */
  valuesOfActions?: string[];
  /** The file's text (not with `--no-sql`). */
  sql?: string;
  problems: string[];
  /** The last commit that changed it (a place in `commits`). */
  lastCommit?: number;
}

/** An action (`actions/<name>.sql`): one statement that writes to the database, run from a dashboard's tiles. */
export interface ActionEntry {
  name: string;
  /** From the project: `actions/<name>.sql`. */
  file: string;
  /** The comment lines above the statement, without the `connection:`, `param:`… lines. */
  description?: string;
  /** The write connection's variable (`DEVBI_WRITE_DB`, `DEVBI_WRITE_DB_HR`). */
  connection: string;
  /** Its statement: insert, update, delete, merge, or a stored procedure (call, exec). */
  kind?: WriteKind;
  /** The table it writes, or the procedure it runs, as written (`schedules`, `dbo.close_order`). */
  target?: string;
  parameters: ActionParameter[];
  /** The signed-in user's values it uses (`:user.id` → `id`). */
  user?: string[];
  /** `-- roles:`: only users with one of these may run it (`*`: anyone signed in). */
  roles: string[];
  /** The SQL files its parameters take their choices from (`values=`). */
  values: string[];
  /** The dashboards whose tiles run it. None: only the API's callers (useDevbiAction in a tile's code is not read here). */
  usedBy: string[];
  /** The file's text (not with `--no-sql`). */
  sql?: string;
  problems: string[];
  /** The last commit that changed it (a place in `commits`). */
  lastCommit?: number;
}

export interface DataEntry {
  /** From the project. */
  file: string;
  /** In bytes, as committed. */
  size?: number;
  /** false: a metrics file reads it but it is not in the commit (made as the site is built, or not committed). */
  committed: boolean;
  /** A Git LFS pointer: the commit has a small stand-in, not the file. */
  lfs?: true;
  /** A symbolic link, or behind one (data/ is a link): not followed in a commit. */
  symlink?: true;
  /** The metrics files that read it. */
  usedBy: string[];
  /** The last commit that changed it (a place in `commits`): for a data file committed again and again, when it was updated. */
  lastCommit?: number;
}
