// What the admin console's screens share: the catalog, the routes (#/…), dates, links to the remote, and commits.
import { createContext, useContext, useState, type ReactNode } from "react";
import { linkTo, type LinkKind } from "../src/remote.js";
import type { Catalog, CommitEntry, CommitFile, DashboardEntry, ProjectEntry } from "../src/types.js";
import { isSafeUrl } from "../src/url.js";

export const CatalogContext = createContext<Catalog | null>(null);

export function useCatalog(): Catalog {
  const c = useContext(CatalogContext);
  if (!c) throw new Error("no catalog");
  return c;
}

// ---- Routes ----------------------------------------------------------------------------------------------------

export type Tab = "dashboards" | "metrics" | "sql" | "actions" | "data" | "access" | "history";
export const TABS: readonly Tab[] = ["dashboards", "metrics", "sql", "actions", "data", "access", "history"];

export type Route =
  | { page: "overview" }
  | { page: "project"; path: string; tab?: Tab }
  | { page: "dashboard"; project: string; name: string }
  | { page: "history"; project?: string; author?: string; days?: number };

/** `#/project?path=examples/sales&tab=sql` → the route (a page that is not there: the overview). */
export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#\/?/, "");
  const q = h.indexOf("?");
  const page = q < 0 ? h : h.slice(0, q);
  const params = new URLSearchParams(q < 0 ? "" : h.slice(q + 1));
  const get = (k: string) => params.get(k) ?? undefined;
  if (page === "project" && params.has("path")) {
    const tab = get("tab");
    return { page, path: get("path")!, ...(tab && (TABS as readonly string[]).includes(tab) ? { tab: tab as Tab } : {}) };
  }
  if (page === "dashboard" && params.has("project") && params.has("name")) return { page, project: get("project")!, name: get("name")! };
  if (page === "history") {
    const days = Number(get("days"));
    return {
      page,
      ...(get("project") !== undefined ? { project: get("project")! } : {}),
      ...(get("author") ? { author: get("author")! } : {}),
      ...(Number.isInteger(days) && days > 0 ? { days } : {}),
    };
  }
  return { page: "overview" };
}

/** The route as a link (`#/…`). */
export function href(route: Route): string {
  const q = new URLSearchParams();
  switch (route.page) {
    case "overview":
      return "#/";
    case "project":
      q.set("path", route.path);
      if (route.tab && route.tab !== "dashboards") q.set("tab", route.tab);
      return `#/project?${q}`;
    case "dashboard":
      q.set("project", route.project);
      q.set("name", route.name);
      return `#/dashboard?${q}`;
    case "history":
      if (route.project !== undefined) q.set("project", route.project);
      if (route.author) q.set("author", route.author);
      if (route.days) q.set("days", String(route.days));
      return `#/history${q.size ? `?${q}` : ""}`;
  }
}

// ---- Words and numbers ------------------------------------------------------------------------------------------

const dateTime = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const dateOnly = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit" });
const number = new Intl.NumberFormat("ja-JP");

/** In the viewer's time zone. */
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatDate = (iso: string) => dateOnly.format(new Date(iso));
export const formatNumber = (n: number) => number.format(n);

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const shortSha = (sha: string) => sha.slice(0, 7);
/** A project's folder as the screens say it. */
export const placeOf = (path: string) => path || "（ルート）";
/** A project-relative file from the repository's root. */
export const inProject = (project: string, file: string) => (project ? `${project}/${file}` : file);
const DAY = 24 * 60 * 60 * 1000;
/** Commits in the `days` before the catalog was made. */
export const within = (c: Catalog, commit: CommitEntry, days: number) => Date.parse(c.generatedAt) - Date.parse(commit.date) <= days * DAY;

// ---- Links ------------------------------------------------------------------------------------------------------

/** A link to the remote, or undefined when there are no links (or this one is not a safe one). */
export function remoteLink(c: Catalog, kind: LinkKind, values: { sha?: string; path?: string; pr?: number }): string | undefined {
  const url = linkTo(c.repo.links, kind, { ...values, ...(c.repo.branch ? { branch: c.repo.branch } : {}) });
  return url !== undefined && isSafeUrl(url) ? url : undefined;
}

/** A file in the catalog's commit (or `sha`). */
export const fileLink = (c: Catalog, path: string, sha = c.repo.commit) => remoteLink(c, "file", { sha, path });
export const folderLink = (c: Catalog, path: string) => remoteLink(c, "branchFolder", { path }) ?? remoteLink(c, "folder", { sha: c.repo.commit, path });

/** A link out of the console: only http(s) or a relative place, in a new tab, telling nothing of where it came from. */
export function Ext({ url, children, title }: { url: string | undefined; children: ReactNode; title?: string }) {
  if (url === undefined || !isSafeUrl(url)) return <>{children}</>;
  return (
    <a className="ext" href={url} target="_blank" rel="noopener noreferrer" {...(title ? { title } : {})}>
      {children}
    </a>
  );
}

export function Link({ to, children, className }: { to: Route; children: ReactNode; className?: string }) {
  return (
    <a href={href(to)} {...(className ? { className } : {})}>
      {children}
    </a>
  );
}

// ---- Projects ---------------------------------------------------------------------------------------------------

export function projectOf(c: Catalog, path: string): ProjectEntry | undefined {
  return c.projects.find((p) => p.path === path);
}

/** The last commit that changed it, or undefined. */
export const lastCommit = (c: Catalog, history: readonly number[] | readonly { commit: number }[]): CommitEntry | undefined => {
  const first = history[0];
  return first === undefined ? undefined : c.commits[typeof first === "number" ? first : first.commit];
};

export const problemTotal = (c: Catalog) =>
  c.problems.length + c.projects.reduce((n, p) => n + p.problems.length, 0) + (c.viewCounts?.problems.length ?? 0);

export const dashboardOf = (p: ProjectEntry, name: string): DashboardEntry | undefined => p.dashboards.find((d) => d.name === name);

// ---- Commits ----------------------------------------------------------------------------------------------------

const DASH = /^dashboards\/([^/]+)\.dash\.json$/;
/** A dash.json anywhere (a file before a rename: its project's folder may have been elsewhere then). */
const DASH_END = /(?:^|\/)dashboards\/([^/]+)\.dash\.json$/;

export interface DashboardEvent {
  kind: "added" | "deleted" | "renamed" | "moved";
  project: string;
  name: string;
  /** renamed: the name before. moved: the project it was in. */
  from?: string;
  /** deleted by moving it out of its project: where it went (from the repository's root). */
  to?: string;
}

/** What a commit did to dashboards, in words: added, deleted, renamed (an old `#/<name>` no longer opens), moved. */
export function dashboardEvents(files: readonly CommitFile[]): DashboardEvent[] {
  const out: DashboardEvent[] = [];
  for (const f of files) {
    // Under its project's folder; or, before the project's folder moved (the file is where the folder was then), any
    // dash.json, unless the file came from the project's folder as it is now (then it left the project).
    const under = (path: string) => !f.project || path.startsWith(`${f.project}/`);
    const to = under(f.path) ? (f.project ? f.path.slice(f.project.length + 1) : f.path) : undefined;
    const left = to === undefined && f.from !== undefined && under(f.from);
    const name = to !== undefined ? DASH.exec(to)?.[1] : left ? undefined : DASH_END.exec(f.path)?.[1];
    if (f.status === "R" && f.from !== undefined) {
      const before = DASH_END.exec(f.from)?.[1];
      if (name !== undefined && before !== undefined) {
        if (before !== name) out.push({ kind: "renamed", project: f.project, name, from: before });
        else if (f.fromProject !== undefined) out.push({ kind: "moved", project: f.project, name, from: f.fromProject });
      } else if (name !== undefined) out.push({ kind: "added", project: f.project, name });
      else if (before !== undefined) out.push({ kind: "deleted", project: f.fromProject ?? f.project, name: before, to: f.path });
      continue;
    }
    if (name === undefined) continue;
    if (f.status === "A" || f.status === "C") out.push({ kind: "added", project: f.project, name });
    else if (f.status === "D") out.push({ kind: "deleted", project: f.project, name });
  }
  return out;
}

export function EventText({ e }: { e: DashboardEvent }) {
  switch (e.kind) {
    case "added":
      return <>ダッシュボード {e.name} を足しました</>;
    case "deleted":
      return e.to !== undefined ? (
        <>
          ダッシュボード {e.name} を {e.to} へ動かしました（このプロジェクトのダッシュボードではなくなりました）
        </>
      ) : (
        <>ダッシュボード {e.name} を消しました</>
      );
    case "renamed":
      return (
        <>
          ダッシュボード {e.from} を {e.name} に名前を変えました（前の URL #/{e.from} は開けなくなりました）
        </>
      );
    case "moved":
      return (
        <>
          ダッシュボード {e.name} を {placeOf(e.from!)} から {placeOf(e.project)} に動かしました
        </>
      );
  }
}

const STATUS: Record<string, string> = { A: "追加", M: "変更", D: "削除", R: "名前の変更", C: "コピー", T: "種類の変更" };

/** The files a commit changed, each linked as it was in that commit. */
function Files({ c, sha, files }: { c: Catalog; sha: string; files: readonly CommitFile[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, 8);
  return (
    <div className="files">
      {shown.map((f, i) => (
        <div className="f" key={i}>
          <span className={`st ${f.status}`}>{STATUS[f.status] ?? f.status}</span>
          <span className="p">
            {f.from !== undefined ? (
              <>
                {f.from} <span className="muted">→</span>{" "}
              </>
            ) : null}
            {f.status === "D" ? f.path : <Ext url={fileLink(c, f.path, sha)}>{f.path}</Ext>}
          </span>
        </div>
      ))}
      {files.length > shown.length ? (
        <button type="button" className="more" onClick={() => setAll(true)}>
          ほか {files.length - shown.length} 個のファイル
        </button>
      ) : null}
    </div>
  );
}

/**
 * A dashboard's files under its names and places before (from the repository's root): its dash.json, and its folder
 * of custom tiles (`dashboards/<name>/`, ending in `/`).
 */
export const formerFilesOf = (d: DashboardEntry): string[] => d.renamedFrom.flatMap((r) => [r.file, r.file.replace(/\.dash\.json$/, "/")]);
/** All of a project's dashboards' files before. */
export const formerFiles = (p: ProjectEntry | undefined): string[] => p?.dashboards.flatMap(formerFilesOf) ?? [];
const isIn = (also: readonly string[], path: string) => also.some((a) => (a.endsWith("/") ? path.startsWith(a) : path === a));

/**
 * One commit: when, what (its PR), who, and the files it changed: of `project` only, when given, with the files in
 * `also` (a dashboard's files under their names and places before; all of them when none is left).
 */
export function CommitRow({ index, project, also = [], mark }: { index: number; project?: string; also?: readonly string[]; mark?: ReactNode }) {
  const c = useCatalog();
  const commit = c.commits[index]!;
  const own =
    project === undefined
      ? commit.files
      : commit.files.filter((f) => f.project === project || f.fromProject === project || isIn(also, f.path) || (f.from !== undefined && isIn(also, f.from)));
  const files = own.length ? own : commit.files;
  const events = dashboardEvents(files);
  const sha = remoteLink(c, "commit", { sha: commit.sha });
  const pr = commit.pr !== undefined ? remoteLink(c, "pr", { pr: commit.pr }) : undefined;
  // GitHub's squash merges end the subject with " (#41)": the link to the PR says it once.
  const subject = commit.pr !== undefined ? commit.subject.replace(new RegExp(`\\s*\\(#${commit.pr}\\)$`), "") : commit.subject;
  return (
    <div className="commit">
      <div className="when num">{formatDateTime(commit.date)}</div>
      <div>
        <div className="subj">
          {mark}
          {subject}
          {commit.pr !== undefined ? (
            <>
              {" "}
              <Ext url={pr}>#{commit.pr}</Ext>
            </>
          ) : null}
        </div>
        <div className="by">
          <span>{commit.author}</span>
          {commit.committer ? <span className="muted">入れた人: {commit.committer}</span> : null}
          {sha ? (
            <Ext url={sha}>
              <span className="mono">{shortSha(commit.sha)}</span>
            </Ext>
          ) : (
            <span className="mono" title="リモートへのリンクがないリポジトリです">
              git show {shortSha(commit.sha)}
            </span>
          )}
          {project === undefined
            ? [...new Set(commit.files.flatMap((f) => (f.fromProject !== undefined ? [f.fromProject, f.project] : [f.project])))].map((p) => (
                <Link key={p} to={{ page: "project", path: p }} className="tag">
                  {placeOf(p)}
                </Link>
              ))
            : null}
        </div>
        {events.length ? (
          <ul className="events">
            {events.map((e, i) => (
              <li key={i}>
                <EventText e={e} />
              </li>
            ))}
          </ul>
        ) : null}
        <Files c={c} sha={commit.sha} files={files} />
      </div>
    </div>
  );
}

/** A callout for what the history is missing (a shallow clone, --max-commits, could not be read). */
export function HistoryNotes() {
  const c = useCatalog();
  const h = c.history;
  return (
    <>
      {h.unavailable ? <div className="callout">変更の履歴を読めませんでした。「問題」を見てください。</div> : null}
      {h.max === 0 ? <div className="callout info">変更の履歴は読んでいません（--max-commits 0）。</div> : null}
      {h.shallow ? (
        <div className="callout">
          変更の履歴が途中までです（浅い clone）。CI では fetch-depth: 0（GitHub Actions）か fetchDepth: 0（Azure Pipelines）で clone してください。
        </div>
      ) : null}
      {h.truncated ? (
        <div className="callout info">
          新しいほうから {formatNumber(h.max)} 個のコミットまでです（それより前は --max-commits で省いています）。
        </div>
      ) : null}
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Problems({ problems }: { problems: readonly string[] }) {
  if (!problems.length) return null;
  return (
    <div className="callout bad">
      <b>問題 {problems.length}</b>
      <ul>
        {problems.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
    </div>
  );
}
