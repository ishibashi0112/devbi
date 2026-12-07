// 6.3 ダッシュボード: its tiles as laid out, what it reads (and what reads what), its history, and how to change it.
import type { ReactNode } from "react";
import type { Catalog, DashboardEntry, ProjectEntry, TileEntry } from "../src/types.js";
import {
  CommitRow,
  Empty,
  Ext,
  Link,
  Problems,
  dashboardOf,
  fileLink,
  formatDate,
  formerFilesOf,
  inProject,
  placeOf,
  useCatalog,
} from "./common.js";
import { DashboardViewsCard } from "./views.js";

/** A tile's kind, for its color in the layout. */
type Kind = "kpi" | "chart" | "table" | "filter" | "input" | "text" | "custom";
const KIND_OF: Record<string, Kind> = {
  kpi: "kpi",
  bar: "chart",
  line: "chart",
  area: "chart",
  barlist: "chart",
  table: "table",
  pivot: "table",
  explore: "table",
  schedule: "table",
  select: "filter",
  form: "input",
  "date-range": "filter",
  markdown: "text",
};
const KIND_LABEL: Record<Kind, string> = { kpi: "数字", chart: "グラフ", table: "表", filter: "絞り込み", input: "入力", text: "文章", custom: "自作タイル" };
const kindOf = (t: TileEntry): Kind => (t.type === undefined ? "custom" : (KIND_OF[t.type] ?? "chart"));

function Layout({ d }: { d: DashboardEntry }) {
  const columns = Math.max(d.columns ?? 12, ...d.tiles.map((t) => t.x + t.w));
  const rows = Math.max(1, ...d.tiles.map((t) => t.y + t.h));
  const kinds = [...new Set(d.tiles.map(kindOf))];
  return (
    <>
      <div className="mini" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, 16px)` }}>
        {d.tiles.map((t) => (
          <div
            key={t.id}
            className={`ty-${kindOf(t)}`}
            style={{ gridColumn: `${t.x + 1} / span ${t.w}`, gridRow: `${t.y + 1} / span ${t.h}` }}
            title={t.id}
          >
            <b>{t.type ?? t.component ?? "自作"}</b>
            {t.title ?? t.id}
          </div>
        ))}
      </div>
      <div className="legend">
        {kinds.map((k) => (
          <span key={k}>
            <i className={`ty-${k}`} />
            {KIND_LABEL[k]}
          </span>
        ))}
      </div>
    </>
  );
}

function Node({ k, children, dash }: { k: string; children: ReactNode; dash?: boolean }) {
  return (
    <span className={`node${dash ? " dash" : ""}`}>
      <span className="k">{k}</span>
      {children}
    </span>
  );
}

const Arrow = () => <span className="arrow">→</span>;

/** What the dashboard reads: metrics files → data files and SQL → connections; dataset tiles → SQL → choices → connections. */
function Flow({ c, p, d }: { c: Catalog; p: ProjectEntry; d: DashboardEntry }) {
  const sqlOf = (name: string) => p.datasets.find((x) => x.name === name);
  const sqlLink = (name: string) => {
    const s = sqlOf(name);
    return (
      <Ext url={s ? fileLink(c, inProject(p.path, s.file)) : undefined}>
        <span className="mono">api/{name}.sql</span>
      </Ext>
    );
  };
  const connection = (name: string) => {
    const s = sqlOf(name);
    const kind = p.connections.find((x) => x.variable === s?.connection)?.kind;
    return s ? (
      <Node k="接続先">
        <span className="mono">{s.connection}</span>
        {kind ? <span className="muted">（{kind}）</span> : null}
      </Node>
    ) : null;
  };
  const reached = new Set<string>();
  const sqlChain = (k: string, name: string) => {
    // The lists of choices it reads: the SQL's values=, unless dash.json's params.<name>.values says another.
    const values = (sqlOf(name)?.values ?? []).filter((v) => d.datasets.includes(v));
    for (const v of values) reached.add(v);
    return (
      <>
        <Node k={k}>{sqlLink(name)}</Node>
        {values.length
          ? values.map((v) => (
              <span key={v} className="row">
                <Arrow />
                <Node k="候補の一覧">{sqlLink(v)}</Node>
              </span>
            ))
          : null}
        <Arrow />
        {connection(name)}
      </>
    );
  };
  const dash = (
    <Node k="ダッシュボード" dash>
      {d.name}
    </Node>
  );
  const rows: ReactNode[] = [];
  for (const name of d.metrics) {
    const m = p.metrics.find((x) => x.name === name);
    for (const s of m?.datasets ?? []) reached.add(s);
    const sources: ReactNode[] = [
      ...(m?.data ?? []).map((f) => {
        const data = p.data.find((x) => x.file === f);
        return (
          <Node key={`f${f}`} k={data?.committed ? "ファイル" : "ファイル（コミットにない）"}>
            <Ext url={data?.committed ? fileLink(c, inProject(p.path, f)) : undefined}>
              <span className="mono">{f}</span>
            </Ext>
          </Node>
        );
      }),
      ...(m?.datasets ?? []).map((s) => (
        <span key={`s${s}`} className="row">
          {sqlChain("SQL（read_api）", s)}
        </span>
      )),
      ...(m?.urls ?? []).map((u) => (
        <Node key={`u${u}`} k="URL">
          <span className="mono">{u}</span>
        </Node>
      )),
    ];
    rows.push(
      <div className="row" key={`m${name}`}>
        {dash}
        <Arrow />
        <Node k="指標ファイル">
          <Ext url={m ? fileLink(c, inProject(p.path, m.file)) : undefined}>
            <span className="mono">{m?.file ?? `models/${name}.metrics.yaml`}</span>
          </Ext>
        </Node>
        {sources.length ? (
          <>
            <Arrow />
            {sources.map((s, i) => (
              <span key={i} className="row">
                {i ? <span className="muted">・</span> : null}
                {s}
              </span>
            ))}
          </>
        ) : null}
      </div>,
    );
  }
  const tileSql = [...new Set(d.tiles.flatMap((t) => (t.dataset !== undefined ? [t.dataset] : [])))];
  for (const name of tileSql) {
    reached.add(name);
    rows.push(
      <div className="row" key={`t${name}`}>
        {dash}
        <Arrow />
        {sqlChain("データセット", name)}
      </div>,
    );
  }
  // The lists of choices of the boxes its tiles write from (an action's values=): after what writes.
  const actionsOf = (d.actions ?? []).flatMap((n) => p.actions?.find((x) => x.name === n) ?? []);
  const writeChoices = [...new Set(actionsOf.flatMap((a) => a.values))].filter((n) => d.datasets.includes(n) && !reached.has(n));
  for (const n of writeChoices) reached.add(n);
  // The rest of its SQL: the parameter bar's lists of choices.
  for (const name of d.datasets.filter((n) => !reached.has(n))) {
    rows.push(
      <div className="row" key={`c${name}`}>
        {dash}
        <Arrow />
        {sqlChain("パラメーターの候補", name)}
      </div>,
    );
  }
  // What its tiles write: the action, the table it writes (or the procedure), the write connection.
  for (const a of actionsOf) {
    const name = a.name;
    const kind = p.connections.find((x) => x.variable === a.connection)?.kind;
    const procedure = a.kind === "call" || a.kind === "exec";
    rows.push(
      <div className="row" key={`a${name}`}>
        {dash}
        <Arrow />
        <Node k="書き込み">
          <Ext url={fileLink(c, inProject(p.path, a.file))}>
            <span className="mono">{a.file}</span>
          </Ext>
        </Node>
        {a.target ? (
          <>
            <Arrow />
            <Node k={procedure ? "プロシージャ" : "書き込む表"}>
              <span className="mono">{a.target}</span>
            </Node>
          </>
        ) : null}
        <Arrow />
        <Node k="接続先">
          <span className="mono">{a.connection}</span>
          {kind ? <span className="muted">（{kind}）</span> : null}
        </Node>
      </div>,
    );
  }
  for (const name of writeChoices) {
    rows.push(
      <div className="row" key={`w${name}`}>
        {dash}
        <Arrow />
        {sqlChain("入力の候補", name)}
      </div>,
    );
  }
  return (
    <>
      <div className="flow">{rows.length ? rows : <Empty>データを読むタイルはありません。</Empty>}</div>
      {d.components.length ? (
        <p className="note">
          自作タイル（
          {d.components.map((x) => (
            <span className="chip" key={x}>
              {x}
            </span>
          ))}
          ）が .tsx の中に書いたデータは読みません。自作タイルのつながりは、dash.json に書いた分だけです。
        </p>
      ) : null}
    </>
  );
}

function Tiles({ d }: { d: DashboardEntry }) {
  if (!d.tiles.length) return <Empty>タイルがありません。</Empty>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>id</th>
            <th>種類</th>
            <th>見出し</th>
            <th>指標・軸・データセット・書き込み</th>
          </tr>
        </thead>
        <tbody>
          {d.tiles.map((t) => (
            <tr key={t.id}>
              <td className="mono">{t.id}</td>
              <td>
                <span className="pill off">{t.type ?? "自作"}</span>
                {t.lang ? <span className="chip">{t.lang}</span> : null}
              </td>
              <td>{t.title ?? <span className="muted">—</span>}</td>
              <td>
                {(t.metrics ?? []).map((x) => (
                  <span className="chip" key={`m${x}`}>
                    指標ファイル {x}
                  </span>
                ))}
                {(t.measures ?? []).map((x) => (
                  <span className="chip" key={`v${x}`}>
                    {x}
                  </span>
                ))}
                {(t.dimensions ?? []).map((x) => (
                  <span className="chip" key={`d${x}`}>
                    軸 {x}
                  </span>
                ))}
                {t.time ? <span className="chip">時間 {t.time}</span> : null}
                {t.dataset !== undefined ? <span className="chip">api/{t.dataset}.sql</span> : null}
                {(t.actions ?? []).map((x) => (
                  <span className="chip" key={`a${x}`}>
                    書き込み actions/{x}.sql
                  </span>
                ))}
                {t.component ? <span className="chip">{t.component}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The dashboard whose dash.json is (or was, before a later rename or move) at this path from the repository's root. */
function dashboardAt(c: Catalog, path: string): { project: ProjectEntry; dashboard: DashboardEntry } | undefined {
  for (const project of c.projects) {
    for (const dashboard of project.dashboards) {
      if (inProject(project.path, dashboard.file) === path || dashboard.renamedFrom.some((r) => r.file === path)) return { project, dashboard };
    }
  }
  return undefined;
}

export function Dashboard({ project, name }: { project: string; name: string }) {
  const c = useCatalog();
  const p = c.projects.find((x) => x.path === project);
  const d = p && dashboardOf(p, name);
  if (!p || !d) {
    const gone = p?.deleted.find((x) => x.name === name);
    // Renamed in this project (not a name that came from another project's dashboard as it moved here).
    const was = p && inProject(p.path, `dashboards/${name}.dash.json`);
    const renamed = p?.dashboards.find((x) => x.name !== name && x.renamedFrom.some((r) => r.name === name && r.file === was));
    // A link from before: the dashboard moved (or its project's folder did), so where it is now.
    const moved = gone?.movedTo !== undefined ? dashboardAt(c, gone.movedTo) : !p ? dashboardAt(c, inProject(project, `dashboards/${name}.dash.json`)) : undefined;
    return (
      <div className="wrap">
        <div className="crumb">
          <Link to={{ page: "overview" }}>全体</Link>
          {p ? (
            <>
              {" / "}
              <Link to={{ page: "project", path: p.path }}>{p.title}</Link>
            </>
          ) : null}
        </div>
        <h1>ダッシュボードがありません</h1>
        <p>
          {placeOf(project)} の #/{name} は、このコミットにはありません。
          {renamed ? (
            <>
              {" "}
              名前を変えて <Link to={{ page: "dashboard", project, name: renamed.name }}>#/{renamed.name}</Link> になりました。
            </>
          ) : moved ? (
            <>
              {" "}
              {gone ? <>{formatDate(c.commits[gone.commit]!.date)} に</> : null}{" "}
              <Link to={{ page: "project", path: moved.project.path }}>{placeOf(moved.project.path)}</Link> の{" "}
              <Link to={{ page: "dashboard", project: moved.project.path, name: moved.dashboard.name }}>#/{moved.dashboard.name}</Link> へ動かしました。
            </>
          ) : gone ? (
            <>
              {" "}
              {formatDate(c.commits[gone.commit]!.date)} に{gone.movedTo !== undefined ? <> {gone.movedTo} へ動かしました</> : "消しました"}
              （プロジェクトの「消したダッシュボード」を見てください）。
            </>
          ) : null}
        </p>
      </div>
    );
  }
  const own = d.history.filter((h) => h.own).length;
  const added = d.added !== undefined ? c.commits[d.added] : undefined;
  return (
    <div className="wrap">
      <div className="crumb">
        <Link to={{ page: "overview" }}>全体</Link> / <Link to={{ page: "project", path: p.path }}>{p.title}</Link> / ダッシュボード
      </div>
      <div className="top">
        <h1>{d.title ?? d.name}</h1>
        <div className="links">
          {d.open.map((o) => (
            <Ext key={o.url} url={o.url}>
              {o.label}で開く
            </Ext>
          ))}
          {fileLink(c, inProject(p.path, d.file)) ? <Ext url={fileLink(c, inProject(p.path, d.file))}>リモートでファイルを見る</Ext> : null}
        </div>
      </div>
      <section className="card">
        <dl className="kv">
          <dt>名前（URL）</dt>
          <dd className="mono">#/{d.name}</dd>
          <dt>ファイル</dt>
          <dd className="mono">{inProject(p.path, d.file)}</dd>
          {d.description ? (
            <>
              <dt>説明</dt>
              <dd>{d.description}</dd>
            </>
          ) : null}
          <dt>タイル</dt>
          <dd>
            {d.tiles.length} 個{d.columns ? `（${d.columns} 列）` : ""}
          </dd>
          {added ? (
            <>
              <dt>作ったとき</dt>
              <dd>
                {formatDate(added.date)} {added.author}「{added.subject}」
              </dd>
            </>
          ) : null}
          {d.renamedFrom.length ? (
            <>
              <dt>前の名前・場所</dt>
              <dd>
                {d.renamedFrom.map((r, i) => {
                  const date = formatDate(c.commits[r.commit]!.date);
                  // The same name as after it: the file (or its project's folder) moved, and its URL did not change.
                  const moved = r.name === (i ? d.renamedFrom[i - 1]!.name : d.name);
                  return (
                    <div key={i}>
                      {moved ? (
                        <>
                          {date} に <span className="mono">{r.file}</span> から動かしました
                        </>
                      ) : (
                        <>
                          <span className="mono">#/{r.name}</span>（{date} に名前を変えました。前の URL は開けません）
                        </>
                      )}
                    </div>
                  );
                })}
              </dd>
            </>
          ) : null}
        </dl>
      </section>
      <Problems problems={d.problems} />
      <div className="grid2">
        <section className="card" aria-labelledby="layout">
          <h2 id="layout">
            タイルの並び<span className="sub">dash.json の x・y・w・h のとおり</span>
          </h2>
          {d.tiles.length ? <Layout d={d} /> : <Empty>タイルがありません。</Empty>}
        </section>
        <section className="card" aria-labelledby="flow">
          <h2 id="flow">
            つながり<span className="sub">この SQL や指標ファイルを変えると響く</span>
          </h2>
          <Flow c={c} p={p} d={d} />
        </section>
      </div>
      <DashboardViewsCard p={p} d={d} />
      <section className="card" aria-labelledby="tiles">
        <h2 id="tiles">
          タイル<span className="sub">{d.tiles.length} 個</span>
        </h2>
        <Tiles d={d} />
      </section>
      <div className="grid2">
        <section className="card" aria-labelledby="history">
          <h2 id="history">
            変更の履歴
            <span className="sub">
              このダッシュボード {own}・つながっているファイル {d.history.length - own}
            </span>
          </h2>
          {d.history.length ? (
            d.history.map((h) => (
              <CommitRow
                key={h.commit}
                index={h.commit}
                project={p.path}
                also={formerFilesOf(d)}
                mark={<span className={`tag${h.own ? " own" : ""}`}>{h.own ? "このダッシュボード" : "つながっているファイル"}</span>}
              />
            ))
          ) : (
            <Empty>変更の履歴はありません。</Empty>
          )}
        </section>
        <section className="card" aria-labelledby="edit">
          <h2 id="edit">直すとき</h2>
          <p className="note">管理画面は見るだけです。手元の GUI エディタで直して、コミットします。</p>
          {p.dev ? (
            <>
              <ol className="steps">
                <li>
                  リポジトリの <span className="chip">{placeOf(p.dev.folder)}</span> で <span className="chip">{p.dev.command}</span> を実行して、開発サーバーを開く
                </li>
                <li>
                  <span className="mono">
                    {p.dev.url}#/{d.name}
                  </span>{" "}
                  を開いて「編集」
                </li>
                <li>保存したら、git で差分を見てコミット（PR にする）</li>
              </ol>
              <p className="note">
                コマンドと URL は <span className="chip">{p.dev.config}</span> と package.json から読みました（設定は動かしていません）。違うときは、設定のほうに合わせてください。
              </p>
            </>
          ) : (
            <ol className="steps">
              <li>
                リポジトリの <span className="chip">{placeOf(p.path)}</span> で、プロジェクトの開発サーバーを開く（<span className="chip">npm run dev</span> など）
              </li>
              <li>
                <span className="mono">#/{d.name}</span> を開いて「編集」
              </li>
              <li>保存したら、git で差分を見てコミット（PR にする）</li>
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
