// 6.4 変更の履歴: every commit, narrowed by project, person and period (kept in the URL, so it can be linked to).
import { useState } from "react";
import { CommitRow, Empty, formerFiles, HistoryNotes, Link, href, placeOf, useCatalog, within, type Route } from "./common.js";

/** Commits shown at first (there may be thousands): more with the button. */
const PAGE = 200;

const PERIODS = [
  { days: 30, label: "30 日" },
  { days: 90, label: "90 日" },
  { days: 365, label: "1 年" },
] as const;

export function History({ project, author, days }: { project?: string; author?: string; days?: number }) {
  const c = useCatalog();
  const [shown, setShown] = useState(PAGE);
  const authors = [...new Set(c.commits.map((x) => x.author))].sort((a, b) => a.localeCompare(b, "ja"));
  // A project's commits are its history (with its dashboards' files from before they moved to it); a project that is
  // not there now (a link from before): the commits that changed files in it.
  const ofProject = project === undefined ? undefined : c.projects.find((p) => p.path === project)?.history;
  const inProjectNow = ofProject && new Set(ofProject);
  const also = formerFiles(c.projects.find((p) => p.path === project));
  const list = c.commits
    .map((commit, index) => ({ commit, index }))
    .filter(
      ({ commit, index }) =>
        (project === undefined ||
          (inProjectNow
            ? inProjectNow.has(index)
            : commit.files.some((f) => [f.path, f.from].some((x) => x !== undefined && (project === "" || x.startsWith(`${project}/`)))))) &&
        (author === undefined || commit.author === author) &&
        (days === undefined || within(c, commit, days)),
    );
  const go = (route: Partial<Extract<Route, { page: "history" }>>) => {
    const next = { project, author, days, ...route };
    location.hash = href({
      page: "history",
      ...(next.project !== undefined ? { project: next.project } : {}),
      ...(next.author !== undefined ? { author: next.author } : {}),
      ...(next.days !== undefined ? { days: next.days } : {}),
    });
  };
  const periods: { days: number; label: string }[] = [...PERIODS];
  if (days !== undefined && !periods.some((x) => x.days === days)) periods.push({ days, label: `${days} 日` });
  return (
    <div className="wrap">
      <div className="crumb">
        <Link to={{ page: "overview" }}>全体</Link>
      </div>
      <div className="top">
        <h1>変更の履歴</h1>
        <div className="asof">{c.repo.branch ? `${c.repo.branch} に入った単位` : "1 行が 1 つのコミット"}（マージ コミットか squash で 1 つ。--first-parent）</div>
      </div>
      <HistoryNotes />
      <section className="card">
        <div className="filters">
          <label>
            プロジェクト
            <select value={project ?? "\u0000"} onChange={(e) => go({ project: e.target.value === "\u0000" ? undefined : e.target.value })}>
              <option value={"\u0000"}>すべて</option>
              {c.projects.map((p) => (
                <option key={p.path} value={p.path}>
                  {placeOf(p.path)}
                </option>
              ))}
              {project !== undefined && !c.projects.some((p) => p.path === project) ? <option value={project}>{placeOf(project)}</option> : null}
            </select>
          </label>
          <label>
            人
            <select value={author ?? ""} onChange={(e) => go({ author: e.target.value || undefined })}>
              <option value="">すべて</option>
              {authors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
              {author !== undefined && !authors.includes(author) ? <option value={author}>{author}</option> : null}
            </select>
          </label>
          <label>
            期間
            <select value={days ?? ""} onChange={(e) => go({ days: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">すべて</option>
              {periods.map((x) => (
                <option key={x.days} value={x.days}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          <span className="muted" role="status">
            {list.length} 個のコミット
          </span>
        </div>
        <p className="note">期間は、この管理画面を作ったときから数えます。ダッシュボードを消したときや名前を変えたときは、そのことも書きます（前の URL が開けなくなったことも）。</p>
      </section>
      <section className="card" aria-label="コミット">
        {list.length ? (
          list.slice(0, shown).map(({ index }) => <CommitRow key={index} index={index} {...(project !== undefined ? { project, also } : {})} />)
        ) : (
          <Empty>当てはまる変更はありません。</Empty>
        )}
        {list.length > shown ? (
          <button type="button" className="more" onClick={() => setShown((n) => n + PAGE)}>
            次の {Math.min(PAGE, list.length - shown)} 個（あと {list.length - shown} 個）
          </button>
        ) : null}
      </section>
    </div>
  );
}
