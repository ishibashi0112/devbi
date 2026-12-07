// A repository with two projects and a history (a rename, a deletion, a commit whose subject is HTML), and the admin
// console made from it with the built devbi-catalog. The page's path is in DEVBI_CATALOG_PAGE for the tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/devbi-catalog.js", import.meta.url));

/** A commit's subject that would run if the page read it as HTML. */
export const XSS = `売上の見出し <img src=x onerror="window.__xss=1"></script><script>window.__xss=2</script> (#7)`;

export default function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "devbi-catalog-e2e-"));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(dir, "no-gitconfig"),
    GIT_AUTHOR_NAME: "山田 太郎",
    GIT_AUTHOR_EMAIL: "yamada@example.com",
    GIT_COMMITTER_NAME: "山田 太郎",
    GIT_COMMITTER_EMAIL: "yamada@example.com",
  };
  const repo = path.join(dir, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  const write = (files: Record<string, string | null>) => {
    for (const [file, text] of Object.entries(files)) {
      const at = path.join(repo, file);
      if (text === null) rmSync(at);
      else {
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, text);
      }
    }
  };
  const commit = (message: string, date: string, author?: [string, string]) => {
    git("add", "-A");
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", message], {
      env: {
        ...env,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
        ...(author ? { GIT_AUTHOR_NAME: author[0], GIT_AUTHOR_EMAIL: author[1] } : {}),
      },
    });
  };
  const dash = (title: string, tiles: unknown[]) => `${JSON.stringify({ title, tiles }, null, 2)}\n`;
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  // The token must not reach the page.
  git("remote", "add", "origin", "https://ci:secret-token@github.com/acme/reports.git");
  write({
    "devbi-catalog.yaml": [
      "title: 管理画面 <b>テスト</b>",
      // Shown on every screen, as text.
      "notice: <script>window.__notice=1</script>社内の人だけに見せてください",
      "projects:",
      "  reports/sales:",
      "    title: 売上",
      "    owner: 営業企画",
      "    site: https://bi.example/sales/",
    ].join("\n"),
    "reports/sales/package.json": JSON.stringify({ name: "sales", scripts: { dev: "vite", build: "vite build" }, dependencies: { devbi: "^0.1.1" } }),
    // 直すとき: read (not run) for the command and the URL.
    "reports/sales/vite.config.ts": 'import devbi from "@devbi/vite";\nexport default { plugins: [devbi()], server: { port: 5300 } };\n',
    "reports/sales/.env": "DEVBI_DB=postgres://app:db-password@db.example/sales\n",
    "reports/sales/models/sales.metrics.yaml": [
      "label: 売上",
      // and a long file that is not committed: 見ておきたいもの shows its path, which must wrap on a narrow phone
      "model: SELECT * FROM read_csv('data/sales.csv') UNION ALL SELECT * FROM read_csv('data/monthly-sales-by-region-and-customer-made-by-the-build.csv')",
      "dimensions:",
      "  region: { column: region, label: 地域 }",
      "measures:",
      "  amount: { sql: SUM(amount), label: 売上 }",
    ].join("\n"),
    "reports/sales/data/sales.csv": "region,amount\n東,1\n",
    // A long name, in the SQL tab's lists: it must wrap on a narrow phone.
    "reports/sales/api/orders.sql": "-- 受注の明細\n-- param: region text label=地域 values=regions_for_the_choice_list_of_the_orders_report\nSELECT * FROM orders WHERE region = :region\n",
    "reports/sales/api/regions_for_the_choice_list_of_the_orders_report.sql": "-- 地域の一覧\nSELECT DISTINCT region FROM orders\n",
    // What a tile writes (write-back): the 書き込み tab, and the dashboard's flow.
    "reports/sales/actions/order_note.sql": "-- 受注にメモを残す\n-- param: id integer hidden\n-- param: note text label=メモ\n-- roles: 営業\n-- expect: 1\nUPDATE orders SET note = :note, noted_by = :user.id WHERE id = :id\n",
    "reports/sales/dashboards/sales-db.dash.json": dash("売上 <i>ダッシュボード</i>", [
      { id: "total", type: "kpi", title: "売上", x: 0, y: 0, w: 6, h: 2, query: { metrics: "sales", measures: ["amount"] } },
      { id: "orders", type: "table", title: "明細", x: 6, y: 0, w: 6, h: 4, query: { dataset: "orders" } },
      { id: "note", type: "form", title: "メモ", x: 0, y: 2, w: 6, h: 3, query: { action: "order_note" }, options: { values: { id: 1 } } },
    ]),
    "reports/sales/dashboards/old.dash.json": dash("古い", []),
    "reports/hr/package.json": JSON.stringify({ name: "hr", dependencies: { devbi: "^0.1.0" } }),
    "reports/hr/dashboards/people.dash.json": dash("人", []),
    "reports/hr/dashboards/team.dash.json": dash("チーム", []),
  });
  commit("最初のコミット", "2026-11-01T10:00:00+09:00");
  // team: changed in hr, then moved to sales (sales's history has the change, though no sales file is in it)
  write({ "reports/hr/dashboards/team.dash.json": dash("チームの数", []) });
  commit("team を直す", "2026-11-05T10:00:00+09:00");
  write({ "reports/sales/data/sales.csv": "region,amount\n東,2\n" });
  commit(XSS, "2026-11-10T10:00:00+09:00", ["鈴木 花子", "suzuki@example.com"]);
  git("mv", "reports/hr/dashboards/team.dash.json", "reports/sales/dashboards/team.dash.json");
  commit("team を売上へ動かす", "2026-11-15T10:00:00+09:00");
  git("mv", "reports/sales/dashboards/sales-db.dash.json", "reports/sales/dashboards/sales.dash.json");
  write({ "reports/sales/dashboards/old.dash.json": null });
  commit("sales-db を sales にして、old を消す (#9)", "2026-11-20T10:00:00+09:00");

  const out = path.join(dir, "out");
  execFileSync(process.execPath, [bin, "--repo", repo, "--out", out], { env, stdio: "pipe" });
  process.env.DEVBI_CATALOG_PAGE = path.join(out, "index.html");

  // The same, with the views of an IIS log (Windows sign-in: the names, and the 401s before them): a few days back.
  const logs = path.join(dir, "logs", "W3SVC1");
  mkdirSync(logs, { recursive: true });
  const at = (daysBack: number, minute = 0) => new Date(Date.now() - daysBack * 86_400_000 + minute * 60_000).toISOString().slice(0, 19).replace("T", " ");
  const line = (time: string, query: string, user: string, status = 200, stem = "/sales/devbi-view.txt") =>
    `${time} 10.0.0.1 GET ${stem} ${query} 443 ${user} 10.0.0.5 Mozilla/5.0 - ${status} 0 0 3`;
  const sales = (dashboard: string, via = "app") => `project=reports%2Fsales&dashboard=${encodeURIComponent(dashboard)}&via=${via}`;
  writeFileSync(
    path.join(logs, "u_ex261201.log"),
    [
      "#Software: Microsoft Internet Information Services 10.0",
      "#Fields: date time s-ip cs-method cs-uri-stem cs-uri-query s-port cs-username c-ip cs(User-Agent) cs(Referer) sc-status sc-substatus sc-win32-status time-taken",
      line(at(100), sales("sales"), "CORP\\yamada"),
      line(at(2), sales("sales"), "-", 401),
      line(at(2), sales("sales"), "CORP\\yamada"),
      line(at(2, 5), sales("sales"), "CORP\\suzuki"),
      line(at(1), sales("sales-db", "embed"), "CORP\\sato"),
      line(at(20), sales("team"), "CORP\\yamada"),
      // hr is built with views: true too (a name it no longer has), so its dashboards can be said not to be opened
      line(at(40), "project=reports%2Fhr&dashboard=gone&via=app", "CORP\\yamada", 200, "/hr/devbi-view.txt"),
      // A name no dashboard has, that would run if the page read it as HTML
      line(at(1), sales('<img src=x onerror="window.__xss=3">'), "CORP\\yamada"),
    ].join("\r\n"),
  );
  const withViews = path.join(dir, "out-views");
  execFileSync(process.execPath, [bin, "--repo", repo, "--out", withViews, "--access-log", path.join(dir, "logs")], { env: { ...env, TZ: "Asia/Tokyo" }, stdio: "pipe" });
  process.env.DEVBI_CATALOG_VIEWS_PAGE = path.join(withViews, "index.html");
  return () => rmSync(dir, { recursive: true, force: true });
}
