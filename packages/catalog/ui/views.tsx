// The views (design 10.7): counted from the web server's access logs when the console was made (--access-log).
import type { Catalog, DashboardEntry, DashboardViews, ProjectEntry, ViewTally } from "../src/types.js";
import { Empty, Link, formatDate, formatDateTime, formatNumber, placeOf, useCatalog } from "./common.js";

const DAY = 24 * 60 * 60 * 1000;

/** A dashboard's views, when the console has them (undefined: none counted, or no logs read). */
export function viewsOf(c: Catalog, project: string, name: string): DashboardViews | undefined {
  return c.viewCounts?.dashboards.find((v) => v.project === project && v.name === name);
}

/** How many days the logs go back from when the console was made (at most the period asked). */
export function coveredDays(c: Catalog, days: number): number {
  const from = c.viewCounts?.from;
  if (!from) return 0;
  return Math.max(0, Math.min(days, Math.ceil((Date.parse(c.generatedAt) - Date.parse(from)) / DAY)));
}

/** `12 回・5 人`, or `12 回` when the logs have no names (or none for these views: a site open to anyone too). */
export function Tally({ t, users }: { t: ViewTally | undefined; users: boolean }) {
  const views = t?.views ?? 0;
  if (!views) return <span className="muted">0</span>;
  return (
    <span className="num nowrap">
      {formatNumber(views)} 回{users && t?.users ? <span className="muted">・{formatNumber(t.users)} 人</span> : null}
    </span>
  );
}

/** Whether the logs have lines of the project (built with views: true, served where the logs are). */
export function inLogs(c: Catalog, project: string): boolean {
  return projectFrom(c, project) !== undefined;
}

/** When the project's lines in the logs begin (it was built with views: true later than the logs begin): ms. */
function projectFrom(c: Catalog, project: string): number | undefined {
  const from = c.viewCounts?.projects.find((p) => p.project === project)?.from;
  return from ? Date.parse(from) : undefined;
}

/** How many days back a project's views are counted (since its lines begin, at most the period asked). */
function projectDays(c: Catalog, project: string, days: number): number {
  const from = projectFrom(c, project);
  if (from === undefined) return coveredDays(c, days);
  return Math.max(0, Math.min(days, Math.ceil((Date.parse(c.generatedAt) - from) / DAY)));
}

/** The period the logs cover, and whether they name people: what every count here depends on. */
export function ViewsPeriod({ c }: { c: Catalog }) {
  const v = c.viewCounts!;
  return (
    <p className="note">
      {v.from && v.to ? (
        <>
          Web サーバーのアクセスログ {v.files} ファイル（{formatDate(v.from)}〜{formatDate(v.to)}）から数えました。
        </>
      ) : (
        <>アクセスログから、数えられる行がありませんでした。</>
      )}
      {v.users ? "同じ人の同じダッシュボードは 1 分に 1 回まで。" : "ログに名前がないので、人数は出せません（回数だけ）。"}
      目安です（ほかのページからも数を増やせます）。
    </p>
  );
}

/** At least so many days without a view before a dashboard is said not to be opened. */
const UNOPENED_DAYS = 30;

/**
 * The dashboards no view was counted for in the last 90 days, with the days that says (since the logs begin, or since
 * the dashboard was added if later). Only of the projects the logs have lines of (a project not built with
 * views: true, or served elsewhere, has none), when the logs cover 30 days of it, and the counting had no problem (no
 * cs-uri-query would make every dashboard look unopened).
 */
export function unopened(c: Catalog): { p: ProjectEntry; d: DashboardEntry; days: number; added: boolean }[] {
  const v = c.viewCounts;
  if (!v?.from || v.problems.length) return [];
  const now = Date.parse(c.generatedAt);
  return c.projects
    .filter((p) => inLogs(c, p.path))
    .flatMap((p) => {
      // since the project's lines begin (views: true may be newer than the logs), at most 90 days
      const from = Math.max(projectFrom(c, p.path)!, now - 90 * DAY);
      return p.dashboards.flatMap((d) => {
        if (viewsOf(c, p.path, d.name)?.periods["90"].views) return [];
        const addedAt = d.added !== undefined ? Date.parse(c.commits[d.added]?.date ?? "") : NaN;
        const since = Number.isNaN(addedAt) ? from : Math.max(from, addedAt);
        const days = Math.floor((now - since) / DAY);
        return days >= UNOPENED_DAYS ? [{ p, d, days, added: since > from }] : [];
      });
    });
}

/** 全体: the most opened dashboards, and what the logs lacked. */
export function ViewsCard() {
  const c = useCatalog();
  const v = c.viewCounts;
  if (!v) return null;
  const top = [...v.dashboards].sort((a, b) => b.periods["30"].views - a.periods["30"].views || b.periods["90"].views - a.periods["90"].views).slice(0, 10);
  const days = coveredDays(c, 90);
  return (
    <section className="card" aria-labelledby="views">
      <h2 id="views">
        閲覧数<span className="sub">よく開かれているダッシュボード（この 30 日）</span>
      </h2>
      <ViewsPeriod c={c} />
      {v.notes.length ? (
        <ul className="list">
          {v.notes.map((n, i) => (
            <li key={i}>
              <span className="pill warn">メモ</span>
              <span>{n}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {top.length ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>ダッシュボード</th>
                <th>プロジェクト</th>
                <th className="r">7 日</th>
                <th className="r">30 日</th>
                <th className="r">{days < 90 ? `${days} 日（ログの分）` : "90 日"}</th>
                <th>最後に開かれた</th>
              </tr>
            </thead>
            <tbody>
              {top.map((t) => (
                <tr key={`${t.project}\n${t.name}`}>
                  <td className="mono nowrap">
                    <Link to={{ page: "dashboard", project: t.project, name: t.name }}>#/{t.name}</Link>
                  </td>
                  <td className="mono">{placeOf(t.project)}</td>
                  <td className="r">
                    <Tally t={t.periods["7"]} users={v.users} />
                  </td>
                  <td className="r">
                    <Tally t={t.periods["30"]} users={v.users} />
                  </td>
                  <td className="r">
                    <Tally t={t.periods["90"]} users={v.users} />
                  </td>
                  <td className="nowrap">{t.last ? formatDateTime(t.last) : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>開かれたダッシュボードはありません。</Empty>
      )}
      {v.unknown.views ? (
        <p className="note">
          このコミットにないダッシュボードの閲覧が {formatNumber(v.unknown.views)} 回ありました（消したもの、ほかのリポジトリの同じ場所のものなど）:{" "}
          {v.unknown.top.map((u, i) => (
            <span key={i}>
              {i ? "、" : ""}
              <span className="mono">
                {placeOf(u.project)} #/{u.dashboard}
              </span>
              （{formatNumber(u.views)}）
            </span>
          ))}
        </p>
      ) : null}
    </section>
  );
}

/** ダッシュボード: its views by period, and day by day for the last 90 days. */
export function DashboardViewsCard({ p, d }: { p: ProjectEntry; d: DashboardEntry }) {
  const c = useCatalog();
  if (!c.viewCounts) return null;
  const v = viewsOf(c, p.path, d.name);
  const users = c.viewCounts.users;
  const days = projectDays(c, p.path, 90);
  if (!v && !inLogs(c, p.path)) {
    // No line of the project at all: not built with views: true, or served where these logs are not
    return (
      <section className="card" aria-labelledby="views">
        <h2 id="views">閲覧数</h2>
        <p className="note">
          このプロジェクトの閲覧は、読んだアクセスログにありません（<span className="mono">views: true</span>{" "}
          でビルドしていないか、ほかの Web サーバーに置いているか）。
        </p>
        <ViewsPeriod c={c} />
      </section>
    );
  }
  return (
    <section className="card" aria-labelledby="views">
      <h2 id="views">
        閲覧数
        <span className="sub">{v?.last ? `最後に開かれたのは ${formatDateTime(v.last)}` : "ログの期間には開かれていません"}</span>
      </h2>
      <div className="stats small">
        {(["7", "30", "90"] as const).map((n) => (
          <div className="stat" key={n}>
            <div className="k">{n === "90" && days < 90 ? `${days} 日（ログの分）` : `この ${n} 日`}</div>
            <div className="v">
              <Tally t={v?.periods[n]} users={users} />
            </div>
          </div>
        ))}
      </div>
      {v ? <DayBars c={c} v={v} users={users} /> : null}
      {v && Object.keys(v.via).length ? (
        <p className="note">
          開かれた場所（ログの全期間）:{" "}
          {Object.entries(v.via)
            .map(([k, n]) => `${VIA[k as keyof typeof VIA] ?? k} ${formatNumber(n ?? 0)} 回`)
            .join("、")}
        </p>
      ) : null}
      <ViewsPeriod c={c} />
    </section>
  );
}

const VIA = { app: "ダッシュボードのサイト", embed: "ほかのアプリへの埋め込み", react: "React のアプリ" } as const;

/** One bar a day for the last 90 days (the days the logs cover), with each day's numbers on hover and for readers. */
function DayBars({ c, v, users }: { c: Catalog; v: DashboardViews; users: boolean }) {
  const byDate = new Map(v.days.map((d) => [d.date, d]));
  // The days back from the day the console was made, in the time zone counted in (not the viewer's), by the calendar
  const [y, m, day] = c.viewCounts!.today.split("-").map(Number) as [number, number, number];
  const days = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(y, m - 1, day - (89 - i))).toISOString().slice(0, 10));
  const max = Math.max(1, ...days.map((d) => byDate.get(d)?.views ?? 0));
  const total = days.reduce((n, d) => n + (byDate.get(d)?.views ?? 0), 0);
  const w = 6;
  const h = 56;
  return (
    <figure className="bars">
      <svg viewBox={`0 0 ${days.length * w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`この 90 日の日ごとの閲覧数（合計 ${total} 回、いちばん多い日 ${max} 回）`}>
        {days.map((day, i) => {
          const n = byDate.get(day);
          const bh = n ? Math.max(2, (n.views / max) * (h - 2)) : 0;
          return n ? (
            <rect key={day} x={i * w + 1} y={h - bh} width={w - 2} height={bh} rx={1}>
              <title>
                {day}: {n.views} 回{users && n.users ? `・${n.users} 人` : ""}
              </title>
            </rect>
          ) : null;
        })}
      </svg>
      <figcaption className="muted">
        <span>{days[0]}</span>
        <span>{days[days.length - 1]}</span>
      </figcaption>
    </figure>
  );
}
