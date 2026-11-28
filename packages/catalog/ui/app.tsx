// The admin console's frame: the rail (全体, 変更の履歴, the projects as a tree) and the page the URL's #/… names.
import { useEffect, useState, type CSSProperties } from "react";
import type { Catalog, ProjectEntry } from "../src/types.js";
import { CatalogContext, Ext, formatDateTime, href, parseRoute, placeOf, problemTotal, shortSha, type Route } from "./common.js";
import { Dashboard } from "./dashboard.js";
import { History } from "./history.js";
import { Overview } from "./overview.js";
import { Project } from "./project.js";

function useRoute(): [Route, string] {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return [parseRoute(hash), hash];
}

/** How deep a project is in the tree: the projects whose folder it is in. */
const depthOf = (c: Catalog, p: ProjectEntry) => c.projects.filter((q) => q !== p && (q.path === "" || p.path.startsWith(`${q.path}/`))).length;

function Brand() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="1" y="9" width="4" height="8" rx="1" className="b1" />
      <rect x="7" y="5" width="4" height="12" rx="1" className="b2" />
      <rect x="13" y="1" width="4" height="16" rx="1" className="b3" />
    </svg>
  );
}

function titleOf(c: Catalog, route: Route): string {
  switch (route.page) {
    case "overview":
      return c.title;
    case "project":
      return `${c.projects.find((p) => p.path === route.path)?.title ?? placeOf(route.path)} - ${c.title}`;
    case "dashboard":
      return `#/${route.name} - ${c.title}`;
    case "history":
      return `変更の履歴 - ${c.title}`;
  }
}

export function App({ catalog: c }: { catalog: Catalog }) {
  const [route, hash] = useRoute();
  useEffect(() => {
    document.title = titleOf(c, route);
    scrollTo(0, 0);
  }, [hash]);
  const current = route.page === "project" ? route.path : route.page === "dashboard" ? route.project : undefined;
  const at = `${c.repo.branch ?? c.repo.ref} ${shortSha(c.repo.commit)}`;
  const problems = problemTotal(c);
  return (
    <CatalogContext.Provider value={c}>
      <div className="app">
        <nav className="rail" aria-label="管理画面の中">
          <div className="brand">
            <Brand />
            {c.title}
          </div>
          <div className="repo mono">
            {c.repo.remote?.web ? <Ext url={c.repo.remote.web}>{c.repo.remote.web.replace(/^https?:\/\//, "")}</Ext> : c.repo.ref}
          </div>
          <div className="nav">
            <a href={href({ page: "overview" })} className={route.page === "overview" ? "on" : undefined} aria-current={route.page === "overview" ? "page" : undefined}>
              全体{problems ? <span className="cnt bad">問題 {problems}</span> : null}
            </a>
            <a href={href({ page: "history" })} className={route.page === "history" ? "on" : undefined} aria-current={route.page === "history" ? "page" : undefined}>
              変更の履歴<span className="cnt">{c.commits.length}</span>
            </a>
          </div>
          {c.projects.length ? (
            <>
              <div className="navhead">プロジェクト</div>
              <div className="nav tree">
                {c.projects.map((p) => (
                  <a
                    key={p.path}
                    href={href({ page: "project", path: p.path })}
                    className={current === p.path ? "on" : undefined}
                    aria-current={current === p.path && route.page === "project" ? "page" : undefined}
                    style={{ "--depth": depthOf(c, p) } as CSSProperties}
                  >
                    <span>
                      <span className="path">{placeOf(p.path)}</span>
                      <span className="ttl">{p.title}</span>
                    </span>
                    <span className="cnt">{p.dashboards.length}</span>
                  </a>
                ))}
              </div>
            </>
          ) : null}
        </nav>
        <main>
          <div className="asof">
            <span className="mono">{at}</span> の時点（{formatDateTime(c.repo.date)}）・作ったのは {formatDateTime(c.generatedAt)}
          </div>
          {c.notice ? (
            <div className="callout info notice" role="note">
              {c.notice}
            </div>
          ) : null}
          {route.page === "overview" ? <Overview /> : null}
          {route.page === "project" ? <Project key={route.path} path={route.path} {...(route.tab ? { tab: route.tab } : {})} /> : null}
          {route.page === "dashboard" ? <Dashboard key={`${route.project}\u0000${route.name}`} project={route.project} name={route.name} /> : null}
          {route.page === "history" ? <History key={hash} {...route} /> : null}
        </main>
      </div>
    </CatalogContext.Provider>
  );
}
