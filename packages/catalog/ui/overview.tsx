// 6.1 全体: the numbers, the problems, what to look at, the projects and the latest changes.
import type { Catalog, ProjectEntry } from "../src/types.js";
import { CommitRow, Empty, HistoryNotes, Link, lastCommit, placeOf, problemTotal, useCatalog, within, formatDate } from "./common.js";
import { ViewsCard, unopened } from "./views.js";

/** The DevBI packages whose versions differ between projects (they may be on purpose, so not a problem). */
function versionGaps(c: Catalog): { name: string; versions: { version: string; projects: string[] }[] }[] {
  const by = new Map<string, Map<string, string[]>>();
  for (const p of c.projects) {
    for (const [name, version] of Object.entries(p.package?.devbi ?? {})) {
      const versions = by.get(name) ?? new Map<string, string[]>();
      versions.set(version, [...(versions.get(version) ?? []), p.path]);
      by.set(name, versions);
    }
  }
  return [...by]
    .filter(([, v]) => v.size > 1)
    .map(([name, v]) => ({ name, versions: [...v].map(([version, projects]) => ({ version, projects })) }));
}

/** SQL files no dashboard reads (the API still serves them, to anyone who can reach it). */
const unusedSql = (c: Catalog) =>
  c.projects.flatMap((p) => p.datasets.filter((d) => !d.usedBy.length && !d.valuesOf.length && !d.valuesOfActions?.length).map((d) => ({ p, d })));

/** Actions no dashboard's tiles run (the API still runs them, for the users with their roles). */
const unusedActions = (c: Catalog) => c.projects.flatMap((p) => (p.actions ?? []).filter((a) => !a.usedBy.length).map((a) => ({ p, a })));

function RowLevel({ p }: { p: ProjectEntry }) {
  return p.rowLevel.on ? (
    <span className="pill on" title={p.rowLevel.why}>
      あり
    </span>
  ) : (
    <span className="pill off">なし</span>
  );
}

export function Overview() {
  const c = useCatalog();
  const dashboards = c.projects.reduce((n, p) => n + p.dashboards.length, 0);
  const sql = c.projects.reduce((n, p) => n + p.datasets.length, 0);
  const recent = c.commits.filter((x) => within(c, x, 30)).length;
  const problems = problemTotal(c);
  const gaps = versionGaps(c);
  const unused = unusedSql(c);
  const unusedWrites = unusedActions(c);
  const notCommitted = c.projects.flatMap((p) => p.data.filter((d) => !d.committed).map((d) => ({ p, d })));
  const notOpened = unopened(c);
  const views30 = c.viewCounts?.dashboards.reduce((n, d) => n + d.periods["30"].views, 0);
  return (
    <div className="wrap">
      <div className="top">
        <h1>{c.title}</h1>
      </div>
      <div className="stats">
        <Stat k="プロジェクト" v={c.projects.length} />
        <Stat k="ダッシュボード" v={dashboards} />
        <Stat k="SQL" v={sql} />
        <Stat k="この 30 日の変更" v={recent} to={{ page: "history", days: 30 }} />
        {views30 !== undefined ? <Stat k="この 30 日の閲覧" v={views30} /> : null}
        <Stat k="問題" v={problems} tone={problems ? "bad" : "ok"} />
      </div>
      <HistoryNotes />
      {problems ? (
        <section className="card" aria-labelledby="problems">
          <h2 id="problems">問題</h2>
          <ul className="list">
            {c.problems.map((p, i) => (
              <li key={`c${i}`}>{p}</li>
            ))}
            {c.viewCounts?.problems.map((p, i) => (
              <li key={`v${i}`}>
                <span className="pill bad">閲覧数</span> {p}
              </li>
            ))}
            {c.projects.flatMap((p) =>
              p.problems.map((x, i) => (
                <li key={`${p.path}${i}`}>
                  <Link to={{ page: "project", path: p.path }} className="mono">
                    {placeOf(p.path)}
                  </Link>{" "}
                  {x}
                </li>
              )),
            )}
          </ul>
        </section>
      ) : null}
      <section className="card" aria-labelledby="projects">
        <h2 id="projects">
          プロジェクト<span className="sub">dashboards/ に *.dash.json があるフォルダ</span>
        </h2>
        {c.projects.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>場所</th>
                  <th>名前</th>
                  <th className="r">ダッシュボード</th>
                  <th className="r">SQL</th>
                  <th className="r">書き込み</th>
                  <th>行レベル制御</th>
                  <th>最後の変更</th>
                  <th className="r">問題</th>
                </tr>
              </thead>
              <tbody>
                {c.projects.map((p) => {
                  const last = lastCommit(c, p.history);
                  return (
                    <tr key={p.path}>
                      <td className="mono">
                        <Link to={{ page: "project", path: p.path }}>{placeOf(p.path)}</Link>
                      </td>
                      <td>{p.title}</td>
                      <td className="r">{p.dashboards.length}</td>
                      <td className="r">{p.datasets.length}</td>
                      <td className="r">{p.actions?.length ?? 0}</td>
                      <td>
                        <RowLevel p={p} />
                      </td>
                      <td className="nowrap">
                        {last ? (
                          <>
                            {formatDate(last.date)} {last.author}
                            {last.pr !== undefined ? <span className="muted">（#{last.pr}）</span> : null}
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="r">{p.problems.length ? <span className="pill bad">{p.problems.length}</span> : <span className="muted">0</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>プロジェクトがありません（dashboards/ に *.dash.json があるフォルダを探します）。</Empty>
        )}
        {c.excluded.length ? <p className="note">設定の exclude で外したもの: {c.excluded.map(placeOf).join("、")}</p> : null}
      </section>
      <ViewsCard />
      {gaps.length || unused.length || unusedWrites.length || notCommitted.length || notOpened.length ? (
        <section className="card" aria-labelledby="watch">
          <h2 id="watch">
            見ておきたいもの<span className="sub">問題ではありません（わざとそうしていることもあります）</span>
          </h2>
          <ul className="list">
            {gaps.map((g) => (
              <li key={g.name}>
                <span className="pill warn">版がちがう</span>
                <span>
                  <span className="mono">{g.name}</span>:{" "}
                  {g.versions.map((v, i) => (
                    <span key={v.version}>
                      {i ? "、" : ""}
                      <span className="chip">{v.version}</span>（{v.projects.map(placeOf).join("、")}）
                    </span>
                  ))}
                </span>
              </li>
            ))}
            {unused.map(({ p, d }) => (
              <li key={`${p.path}/${d.name}`}>
                <span className="pill off">使っていない SQL</span>
                <span>
                  <Link to={{ page: "project", path: p.path, tab: "sql" }} className="mono">
                    {placeOf(p.path)}/{d.file}
                  </Link>{" "}
                  ダッシュボードからは使っていません（API からは読めます）
                </span>
              </li>
            ))}
            {unusedWrites.map(({ p, a }) => (
              <li key={`${p.path}/${a.name}`}>
                <span className="pill off">使っていない書き込み</span>
                <span>
                  <Link to={{ page: "project", path: p.path, tab: "actions" }} className="mono">
                    {placeOf(p.path)}/{a.file}
                  </Link>{" "}
                  ダッシュボードのタイルからは使っていません（役割のある人は API から実行できます）
                </span>
              </li>
            ))}
            {notOpened.map(({ p, d, days, added }) => (
              <li key={`${p.path}#${d.name}`}>
                <span className="pill off">開かれていない</span>
                <span>
                  <Link to={{ page: "dashboard", project: p.path, name: d.name }} className="mono">
                    {placeOf(p.path)} #/{d.name}
                  </Link>{" "}
                  {added ? `足してからの ${days} 日の間` : days < 90 ? `ログに閲覧のある ${days} 日の間` : "この 90 日"}、開かれていません（片付けるか、知らせるか）
                </span>
              </li>
            ))}
            {notCommitted.map(({ p, d }) => (
              <li key={`${p.path}/${d.file}`}>
                <span className="pill off">コミットにない</span>
                <span>
                  <Link to={{ page: "project", path: p.path, tab: "data" }} className="mono">
                    {placeOf(p.path)}/{d.file}
                  </Link>{" "}
                  指標ファイルが読むデータのファイルが、コミットにありません（ビルドのときに作るものなど）
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="card" aria-labelledby="recent">
        <h2 id="recent">
          最近の変更
          <Link to={{ page: "history" }} className="sub">
            すべての変更
          </Link>
        </h2>
        {c.commits.length ? c.commits.slice(0, 8).map((_, i) => <CommitRow key={i} index={i} />) : <Empty>変更の履歴はありません。</Empty>}
      </section>
    </div>
  );
}

function Stat({ k, v, tone, to }: { k: string; v: number; tone?: "ok" | "bad"; to?: Parameters<typeof Link>[0]["to"] }) {
  const value = <div className="v num">{v.toLocaleString("ja-JP")}</div>;
  return (
    <div className={`stat${tone ? ` ${tone}` : ""}`}>
      <div className="k">{k}</div>
      {to ? <Link to={to}>{value}</Link> : value}
    </div>
  );
}
