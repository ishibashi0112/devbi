// 6.2 プロジェクト: one folder — its dashboards, metrics files, SQL, data, row-level security and history.
import type { Catalog, DatasetEntry, ProjectEntry } from "../src/types.js";
import {
  CommitRow,
  Empty,
  Ext,
  Link,
  Problems,
  TABS,
  fileLink,
  folderLink,
  formerFiles,
  formatBytes,
  formatDate,
  formatDateTime,
  href,
  inProject,
  lastCommit,
  placeOf,
  useCatalog,
  type Tab,
} from "./common.js";
import { Tally, viewsOf } from "./views.js";

const TAB_LABEL: Record<Tab, string> = {
  dashboards: "ダッシュボード",
  metrics: "指標ファイル",
  sql: "SQL",
  data: "データのファイル",
  access: "行レベル制御",
  history: "変更の履歴",
};

function LastChange({ c, index }: { c: Catalog; index: number | undefined }) {
  const commit = index === undefined ? undefined : c.commits[index];
  if (!commit) return <span className="muted">—</span>;
  return (
    <span className="nowrap" title={commit.subject}>
      {formatDate(commit.date)} {commit.author}
      {commit.pr !== undefined ? <span className="muted">（#{commit.pr}）</span> : null}
    </span>
  );
}

function Chips({ items, empty = "—" }: { items: readonly string[]; empty?: string }) {
  if (!items.length) return <span className="muted">{empty}</span>;
  return (
    <>
      {items.map((x) => (
        <span className="chip" key={x}>
          {x}
        </span>
      ))}
    </>
  );
}

function Dashboards({ c, p }: { c: Catalog; p: ProjectEntry }) {
  return (
    <>
      {p.dashboards.length ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>名前</th>
                <th>見出し</th>
                <th className="r">タイル</th>
                <th>指標ファイル</th>
                <th>データの元</th>
                <th>最後の変更</th>
                {c.viewCounts ? <th className="r">この 30 日の閲覧</th> : null}
                <th>本番</th>
              </tr>
            </thead>
            <tbody>
              {p.dashboards.map((d) => (
                <tr key={d.name}>
                  <td className="mono nowrap">
                    <Link to={{ page: "dashboard", project: p.path, name: d.name }}>#/{d.name}</Link>
                    {d.problems.length ? <span className="pill bad">問題 {d.problems.length}</span> : null}
                  </td>
                  <td>{d.title ?? <span className="muted">—</span>}</td>
                  <td className="r">{d.tiles.length}</td>
                  <td>
                    <Chips items={d.metrics} />
                  </td>
                  <td>
                    <Chips items={[...d.data, ...d.datasets.map((n) => `api/${n}.sql`)]} />
                  </td>
                  <td>
                    <LastChange c={c} index={d.history[0]?.commit} />
                  </td>
                  {c.viewCounts ? (
                    <td className="r">
                      <Tally t={viewsOf(c, p.path, d.name)?.periods["30"]} users={c.viewCounts.users} />
                    </td>
                  ) : null}
                  <td>
                    {d.open.length ? (
                      d.open.map((o) => (
                        <span key={o.url} className="openlink">
                          <Ext url={o.url}>{o.label}</Ext>
                        </span>
                      ))
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>ダッシュボードがありません。</Empty>
      )}
      {p.deleted.length ? (
        <>
          <h3>消したダッシュボード</h3>
          <ul className="list">
            {p.deleted.map((d, i) => {
              const commit = c.commits[d.commit]!;
              const before = d.before ? fileLink(c, d.path, d.before) : undefined;
              return (
                <li key={i}>
                  <span className="pill off">消した</span>
                  <span>
                    <span className="mono">#/{d.name}</span> {formatDate(commit.date)} {commit.author}「{commit.subject}」
                    {d.movedTo ? <span className="muted">（{d.movedTo} へ動かしました）</span> : null}{" "}
                    {before ? <Ext url={before}>消す前のファイル</Ext> : d.before ? <span className="mono muted">git show {d.before.slice(0, 7)}:{d.path}</span> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </>
  );
}

function Metrics({ c, p }: { c: Catalog; p: ProjectEntry }) {
  if (!p.metrics.length) return <Empty>指標ファイル（models/*.metrics.yaml）がありません。</Empty>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>名前</th>
            <th>指標</th>
            <th>軸</th>
            <th>データの元</th>
            <th>使っているダッシュボード</th>
            <th>最後の変更</th>
          </tr>
        </thead>
        <tbody>
          {p.metrics.map((m) => (
            <tr key={m.name}>
              <td>
                <Ext url={fileLink(c, inProject(p.path, m.file))}>
                  <span className="mono">{m.name}</span>
                </Ext>
                {m.label ? <div className="muted">{m.label}</div> : null}
                {m.problems.length ? <span className="pill bad">問題 {m.problems.length}</span> : null}
              </td>
              <td>
                <Chips items={m.measures} />
              </td>
              <td>
                <Chips items={[...m.dimensions, ...(m.time ? [`${m.time}（時間）`] : [])]} />
              </td>
              <td>
                <Chips items={[...m.data, ...m.datasets.map((n) => `read_api('${n}')`), ...m.urls]} />
              </td>
              <td>
                <DashboardLinks project={p.path} names={m.usedBy} />
              </td>
              <td>
                <LastChange c={c} index={m.lastCommit} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DashboardLinks({ project, names }: { project: string; names: readonly string[] }) {
  if (!names.length) return <span className="muted">—</span>;
  return (
    <>
      {names.map((n, i) => (
        <span key={n}>
          {i ? "、" : ""}
          <Link to={{ page: "dashboard", project, name: n }} className="mono">
            {n}
          </Link>
        </span>
      ))}
    </>
  );
}

function Parameters({ d }: { d: DatasetEntry }) {
  if (!d.parameters.length) return <span className="muted">—</span>;
  return (
    <>
      {d.parameters.map((x) => (
        <div key={x.name} className="mono small">
          {x.name} <span className="muted">{x.type}</span>
          {x.label ? <span className="muted">「{x.label}」</span> : null}
          {x.values ? <span className="muted"> 候補: {x.values}</span> : null}
        </div>
      ))}
    </>
  );
}

function Sql({ c, p }: { c: Catalog; p: ProjectEntry }) {
  if (!p.datasets.length) return <Empty>SQL（api/*.sql）がありません。</Empty>;
  return (
    <div className="sqls">
      {p.datasets.map((d) => {
        const kind = p.connections.find((x) => x.variable === d.connection)?.kind;
        return (
          <div className="sql" key={d.name} id={`sql-${d.name}`}>
            <div className="sqlhead">
              <Ext url={fileLink(c, inProject(p.path, d.file))}>
                <span className="mono">{d.file}</span>
              </Ext>
              <span className="chip">{d.connection}</span>
              {kind ? <span className="muted">{kind}</span> : null}
              {d.snapshot?.length ? <span className="pill on">毎日 {d.snapshot.join("・")} に作る</span> : null}
              {d.access === "all" ? <span className="pill warn">-- access: all</span> : null}
              {d.roles?.length ? <span className="pill on">役割: {d.roles.join("・")}</span> : null}
              {d.user?.length ? <span className="pill on">:user.{d.user.join(" :user.")}</span> : null}
              {d.problems.length ? <span className="pill bad">問題 {d.problems.length}</span> : null}
            </div>
            {d.description ? <p className="desc">{d.description}</p> : null}
            <dl className="kv">
              <dt>パラメーター</dt>
              <dd>
                <Parameters d={d} />
              </dd>
              <dt>使っているダッシュボード</dt>
              <dd>
                {d.usedBy.length ? <DashboardLinks project={p.path} names={d.usedBy} /> : <span className="muted">ダッシュボードからは使っていません（API からは読めます）</span>}
              </dd>
              {d.valuesOf.length ? (
                <>
                  <dt>候補の一覧として</dt>
                  <dd>
                    <Chips items={d.valuesOf.map((n) => `api/${n}.sql`)} />
                  </dd>
                </>
              ) : null}
              <dt>最後の変更</dt>
              <dd>
                <LastChange c={c} index={d.lastCommit} />
              </dd>
            </dl>
            {d.sql !== undefined ? (
              <details>
                <summary>SQL を見る</summary>
                <pre className="code">{d.sql}</pre>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function Data({ c, p }: { c: Catalog; p: ProjectEntry }) {
  if (!p.data.length) return <Empty>データのファイルはありません（data/ のファイルと、指標ファイルが読むファイル）。</Empty>;
  return (
    <>
      <p className="note">
        コミットしたファイルの話です。本番では、サーバーで毎朝ファイルを置き換えていることもあるので、本番のファイルとは違うことがあります。Excel をコミットして新しくしているなら、最後の変更がデータを新しくした日です。
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>ファイル</th>
              <th className="r">大きさ</th>
              <th>読んでいる指標ファイル</th>
              <th>最後の変更</th>
            </tr>
          </thead>
          <tbody>
            {p.data.map((d) => (
              <tr key={d.file}>
                <td>
                  {d.committed ? (
                    <Ext url={fileLink(c, inProject(p.path, d.file))}>
                      <span className="mono">{d.file}</span>
                    </Ext>
                  ) : (
                    <span className="mono">{d.file}</span>
                  )}{" "}
                  {!d.committed ? <span className="pill off">コミットにない</span> : null}
                  {d.lfs ? <span className="pill warn" title="コミットにあるのは中身の代わりの小さな印です">Git LFS</span> : null}
                  {d.symlink ? <span className="pill off">リンク</span> : null}
                </td>
                <td className="r">{d.size !== undefined && !d.lfs ? formatBytes(d.size) : <span className="muted">—</span>}</td>
                <td>
                  <Chips items={d.usedBy} />
                </td>
                <td>
                  <LastChange c={c} index={d.lastCommit} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Access({ p }: { p: ProjectEntry }) {
  const roles = [...new Set(p.datasets.flatMap((d) => d.roles ?? []))].sort();
  return (
    <>
      <p>
        ファイルから見ると:{" "}
        {p.rowLevel.on ? <span className="pill on">行レベル制御あり</span> : <span className="pill off">行レベル制御なし</span>}{" "}
        {p.rowLevel.why ? <span className="muted">{p.rowLevel.why}</span> : null}
      </p>
      <p className="note">ホストの requireUser（ログインがいるか）は、リポジトリのファイルからはわかりません。</p>
      {p.access.length ? (
        <p>
          access/ のファイル: <Chips items={p.access} />
        </p>
      ) : null}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>SQL</th>
              <th>ログインした人の値</th>
              <th>読める役割</th>
              <th>すべての行</th>
            </tr>
          </thead>
          <tbody>
            {p.datasets.map((d) => (
              <tr key={d.name}>
                <td className="mono">{d.file}</td>
                <td>{d.user?.length ? <Chips items={d.user.map((u) => `:user.${u}`)} /> : <span className="muted">—</span>}</td>
                <td>{d.roles?.length ? <Chips items={d.roles} /> : <span className="muted">だれでも</span>}</td>
                <td>{d.access === "all" ? <span className="pill warn">-- access: all</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {roles.length ? (
        <>
          <h3>役割ごとに読める SQL</h3>
          <dl className="kv">
            {roles.map((r) => (
              <div key={r} className="kvrow">
                <dt>{r}</dt>
                <dd>
                  <Chips items={p.datasets.filter((d) => !d.roles?.length || d.roles.includes(r)).map((d) => d.file)} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </>
  );
}

function History({ p }: { p: ProjectEntry }) {
  if (!p.history.length) return <Empty>変更の履歴はありません。</Empty>;
  const also = formerFiles(p);
  return (
    <>
      {p.history.slice(0, 50).map((i) => (
        <CommitRow key={i} index={i} project={p.path} also={also} />
      ))}
      {p.history.length > 50 ? (
        <p className="note">
          <Link to={{ page: "history", project: p.path }}>ほか {p.history.length - 50} 個のコミットを、変更の履歴で見る</Link>
        </p>
      ) : null}
    </>
  );
}

export function Project({ path, tab = "dashboards" }: { path: string; tab?: Tab }) {
  const c = useCatalog();
  const p = c.projects.find((x) => x.path === path);
  if (!p) {
    return (
      <div className="wrap">
        <h1>プロジェクトがありません</h1>
        <p>
          {placeOf(path)} というプロジェクトは、このコミットにはありません。<Link to={{ page: "overview" }}>全体に戻る</Link>
        </p>
      </div>
    );
  }
  const last = lastCommit(c, p.history);
  const folder = folderLink(c, p.path);
  const count: Record<Tab, number | undefined> = {
    dashboards: p.dashboards.length,
    metrics: p.metrics.length,
    sql: p.datasets.length,
    data: p.data.length,
    access: undefined,
    history: p.history.length,
  };
  return (
    <div className="wrap">
      <div className="crumb">
        <Link to={{ page: "overview" }}>全体</Link> / プロジェクト
      </div>
      <div className="top">
        <h1>{p.title}</h1>
        <span className="mono muted">{placeOf(p.path)}</span>
      </div>
      <div className="card meta">
        <span>
          <span className="k">担当</span>
          {p.owner ?? (p.owners.length ? p.owners.map((o) => `${o.name}（${o.commits}）`).join("、") : "—")}
          {!p.owner && p.owners.length ? <span className="muted">（この 1 年によく変えた人）</span> : null}
        </span>
        {p.package ? (
          <span>
            <span className="k">パッケージ</span>
            <span className="mono">{p.package.name ?? p.package.file}</span>{" "}
            {Object.entries(p.package.devbi).map(([n, v]) => (
              <span key={n} className="chip">
                {n} {v}
              </span>
            ))}
          </span>
        ) : null}
        <span>
          <span className="k">接続先</span>
          {p.connections.length ? (
            p.connections.map((x) => (
              <span key={x.variable} className="chip" title={x.from ? `種類は ${x.from === "config" ? "設定" : x.from} から` : undefined}>
                {x.variable}
                {x.kind ? `（${x.kind}）` : ""}
              </span>
            ))
          ) : (
            <span className="muted">—</span>
          )}
        </span>
        <span>
          <span className="k">最後の変更</span>
          {last ? `${formatDateTime(last.date)} ${last.author}` : "—"}
        </span>
        {p.open.length ? (
          <span>
            <span className="k">本番</span>
            {p.open.map((o) => (
              <span key={o.url} className="openlink">
                <Ext url={o.url}>{o.label}で開く</Ext>
              </span>
            ))}
          </span>
        ) : null}
        {folder ? (
          <span>
            <Ext url={folder}>リモートでフォルダを見る</Ext>
          </span>
        ) : null}
        {p.description ? <span className="desc">{p.description}</span> : null}
      </div>
      <Problems problems={p.problems} />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <a key={t} role="tab" aria-selected={t === tab} className={t === tab ? "on" : undefined} href={href({ page: "project", path: p.path, tab: t })}>
            {TAB_LABEL[t]}
            {count[t] !== undefined ? <span className="cnt">{count[t]}</span> : null}
          </a>
        ))}
      </div>
      <section className="card" role="tabpanel" aria-label={TAB_LABEL[tab]}>
        {tab === "dashboards" ? <Dashboards c={c} p={p} /> : null}
        {tab === "metrics" ? <Metrics c={c} p={p} /> : null}
        {tab === "sql" ? <Sql c={c} p={p} /> : null}
        {tab === "data" ? <Data c={c} p={p} /> : null}
        {tab === "access" ? <Access p={p} /> : null}
        {tab === "history" ? <History p={p} /> : null}
      </section>
    </div>
  );
}
