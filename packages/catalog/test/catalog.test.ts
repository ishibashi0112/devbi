import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCatalog, commitSource, defineConfig, GitTree, problemCount, type Catalog, type ProjectEntry } from "../src/index.js";
import { shownUrl } from "../src/catalog.js";
import { commit, dash, Link, repo, run, tempDir, write } from "./repo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/** No CI variables: the branch's name is only what the tests give. */
const env = {};
const project = (c: Catalog, p: string): ProjectEntry => {
  const found = c.projects.find((x) => x.path === p);
  if (!found) throw new Error(`no project ${p}: ${c.projects.map((x) => x.path).join(", ")}`);
  return found;
};

const SALES_METRICS = `label: 売上
model: SELECT * FROM read_xlsx('data/売上.xlsx') UNION ALL SELECT * FROM read_csv('data/generated.csv')
time: { column: 受注日 }
dimensions:
  region: { column: 地域, label: 地域 }
measures:
  revenue: { sql: SUM(金額), label: 売上 }
`;
const DB_METRICS = `label: 受注（データベース）
model: SELECT * FROM read_api('orders')
dimensions:
  region: { column: 地域 }
measures:
  revenue: { sql: SUM(金額) }
`;
const XLSX = Buffer.alloc(4096, 7);
const LFS_POINTER = "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";

const reports = {
  "reports/package.json": JSON.stringify({ name: "reports", dependencies: { devbi: "^0.1.1", "@devbi/react": "^0.1.1", react: "^19.0.0" }, devDependencies: { "@devbi/vite": "^0.1.1" } }),
  "reports/sales/.env": "DEVBI_DB=mssql://report:secret-pass@db01.corp.local/sales\nDEVBI_DB_HR=postgres://hr:pw2@hr01.corp.local/hr\nOTHER=x\n",
  "reports/sales/models/sales.metrics.yaml": SALES_METRICS,
  "reports/sales/models/db.metrics.yaml": DB_METRICS,
  "reports/sales/api/orders.sql": "-- 受注の明細\n-- param: region text values=regions label=地域\nSELECT * FROM orders WHERE region = :region\n",
  "reports/sales/api/regions.sql": "-- 地域の一覧\n-- snapshot: 06:00\nSELECT DISTINCT region FROM customers\n",
  "reports/sales/api/hr.sql": "-- 人事だけ\n-- connection: hr\n-- roles: 人事\nSELECT name FROM staff\n",
  "reports/sales/api/broken.sql": "DELETE FROM orders\n",
  "reports/sales/dashboards/sales.dash.json": dash({
    title: "売上",
    description: "月ごとの売上",
    metrics: "sales",
    tiles: [
      { id: "period", x: 0, y: 0, w: 12, h: 1, type: "date-range" },
      { id: "kpi", x: 0, y: 1, w: 4, h: 2, type: "kpi", title: "売上", query: { measures: ["revenue"] } },
      { id: "top", x: 4, y: 1, w: 4, h: 2, component: "./sales/Top.tsx" },
      { id: "orders", x: 8, y: 1, w: 4, h: 4, type: "table", query: { dataset: "orders" } },
      { id: "by-region", x: 0, y: 3, w: 4, h: 4, type: "bar", query: { sql: "SELECT region, SUM(金額) AS revenue FROM db GROUP BY 1" } },
    ],
  }),
  "reports/sales/dashboards/sales/Top.tsx": "export default function Top() { return null; }\n",
  "reports/sales/dashboards/broken.dash.json": dash({ title: "壊れた", tiles: "x" }),
  "reports/sales/data/売上.xlsx": XLSX,
  "reports/sales/data/lfs.xlsx": LFS_POINTER,
};

describe("a commit's projects", () => {
  it("finds every folder whose dashboards/ has a dash.json, and leaves out what exclude says", async () => {
    const dir = repo({
      ...reports,
      "reports/sales/e2e/rls/dashboards/my.dash.json": dash({ title: "担当", tiles: [] }),
      "reports/sales/e2e/rls/data/inner.csv": "a\n1\n",
      "reports/sales/data/sub/outer.csv": "a\n1\n",
      "日本語/フォルダ/dashboards/売上.dash.json": dash({ title: "売上", tiles: [] }),
      "dashboards/root.dash.json": dash({ title: "ルート", tiles: [] }),
      "template/dashboards/t.dash.json": dash({ title: "雛形", tiles: [] }),
      "packages/x/template/dashboards/t.dash.json": dash({ title: "雛形", tiles: [] }),
      "node_modules/pkg/dashboards/t.dash.json": dash({ title: "パッケージ", tiles: [] }),
      "misc/dashboards/sub/deep.dash.json": dash({ title: "深い", tiles: [] }),
      "misc/README.md": "x",
    });
    const c = await buildCatalog({ repo: dir, env, config: defineConfig({ exclude: ["template", "packages/**/template"] }) });
    expect(c.projects.map((p) => p.path)).toEqual(["", "reports/sales", "reports/sales/e2e/rls", "日本語/フォルダ"]);
    expect(c.excluded).toEqual(["packages/x/template", "template"]);
    expect(project(c, "日本語/フォルダ").dashboards.map((d) => d.name)).toEqual(["売上"]);
    expect(project(c, "日本語/フォルダ").title).toBe("フォルダ");
    expect(project(c, "").title).toBe("ルート");
    // The inner project's files are its own, not the outer one's.
    expect(project(c, "reports/sales").data.map((d) => d.file)).toEqual(["data/generated.csv", "data/lfs.xlsx", "data/sub/outer.csv", "data/売上.xlsx"]);
    expect(project(c, "reports/sales/e2e/rls").data.map((d) => d.file)).toEqual(["data/inner.csv"]);
  });

  it("reads only what is committed, and the same from a bare repository", async () => {
    const dir = repo(reports);
    write(dir, {
      "reports/sales/dashboards/new.dash.json": dash({ title: "まだコミットしていない", tiles: [] }),
      "reports/sales/dashboards/sales.dash.json": dash({ title: "書きかけ", tiles: [] }),
      "reports/sales/.env.local": "DEVBI_DB=oracle://u:p@ora/x\n",
    });
    const c = await buildCatalog({ repo: dir, env });
    const sales = project(c, "reports/sales");
    expect(sales.dashboards.map((d) => [d.name, d.title])).toEqual([
      ["broken", "壊れた"],
      ["sales", "売上"],
    ]);
    expect(sales.connections.find((x) => x.variable === "DEVBI_DB")?.kind).toBe("mssql");

    const bare = tempDir();
    execFileSync("git", ["clone", "-q", "--bare", dir, bare]);
    const b = await buildCatalog({ repo: bare, ref: "main", env });
    // The clone's origin is the folder it was cloned from: a repository with no web pages.
    expect(b.repo.remote).toEqual({ name: "origin", kind: "bare" });
    expect(c.repo.remote).toBeUndefined();
    expect({ ...b, generatedAt: "", repo: { ...b.repo, ref: "", remote: undefined } }).toEqual({ ...c, generatedAt: "", repo: { ...c.repo, ref: "", remote: undefined } });
  });

  it("reads another commit with --ref, and says when there is none", async () => {
    const dir = repo(reports);
    const first = run(dir, "rev-parse", "HEAD").trim();
    write(dir, { "reports/sales/dashboards/later.dash.json": dash({ title: "あと", tiles: [] }) });
    commit(dir, "足す", "2026-11-02T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, ref: first, env });
    expect(c.repo.commit).toBe(first);
    expect(c.repo.date).toBe("2026-11-01T10:00:00+09:00");
    expect(project(c, "reports/sales").dashboards.map((d) => d.name)).toEqual(["broken", "sales"]);
    await expect(buildCatalog({ repo: dir, ref: "nothing-like-this", env })).rejects.toThrow("nothing-like-this というコミットがありません");
    await expect(buildCatalog({ repo: dir, ref: "--output=x", env })).rejects.toThrow("というコミットがありません");
  });
});

describe("a project's contents", () => {
  it("lists dashboards, tiles, metrics, SQL and data, and how they connect", async () => {
    const dir = repo(reports);
    const c = await buildCatalog({ repo: dir, env, now: new Date("2026-11-28T00:00:00Z") });
    const p = project(c, "reports/sales");
    expect(c.generatedAt).toBe("2026-11-28T00:00:00.000Z");
    expect(p.package).toEqual({ file: "reports/package.json", name: "reports", devbi: { devbi: "^0.1.1", "@devbi/react": "^0.1.1", "@devbi/vite": "^0.1.1" } });

    const sales = p.dashboards.find((d) => d.name === "sales")!;
    expect(sales).toMatchObject({
      file: "dashboards/sales.dash.json",
      title: "売上",
      description: "月ごとの売上",
      metrics: ["sales", "db"],
      // orders through the table, and regions for its list of choices (values=)
      datasets: ["orders", "regions"],
      data: ["data/売上.xlsx", "data/generated.csv"],
      connections: ["DEVBI_DB"],
      components: ["dashboards/sales/Top.tsx"],
      open: [],
      problems: [],
    });
    expect(sales.tiles).toEqual([
      // the time column of the dashboard's metrics file
      { id: "period", type: "date-range", x: 0, y: 0, w: 12, h: 1, metrics: ["sales"] },
      { id: "kpi", type: "kpi", title: "売上", x: 0, y: 1, w: 4, h: 2, metrics: ["sales"], measures: ["revenue"] },
      { id: "top", component: "dashboards/sales/Top.tsx", x: 4, y: 1, w: 4, h: 2 },
      { id: "orders", type: "table", x: 8, y: 1, w: 4, h: 4, dataset: "orders" },
      { id: "by-region", type: "bar", x: 0, y: 3, w: 4, h: 4, metrics: ["db"], lang: "sql" },
    ]);
    const broken = p.dashboards.find((d) => d.name === "broken")!;
    expect(broken.title).toBe("壊れた");
    expect(broken.tiles).toEqual([]);
    expect(broken.problems).toHaveLength(1);
    expect(broken.problems[0]).toMatch(/^dashboards\/broken\.dash\.json: tiles: /);

    expect(p.metrics.map((m) => [m.name, m.label, m.measures, m.dimensions, m.time, m.data, m.datasets, m.usedBy, m.problems])).toEqual([
      ["db", "受注（データベース）", ["revenue"], ["region"], undefined, [], ["orders"], ["sales"], []],
      // data/generated.csv is not committed (made as the site is built): not a problem here
      ["sales", "売上", ["revenue"], ["region"], "受注日", ["data/売上.xlsx", "data/generated.csv"], [], ["sales"], []],
    ]);

    const ds = Object.fromEntries(p.datasets.map((d) => [d.name, d]));
    expect(Object.keys(ds)).toEqual(["broken", "hr", "orders", "regions"]);
    expect(ds.orders).toMatchObject({
      file: "api/orders.sql",
      description: "受注の明細",
      connection: "DEVBI_DB",
      parameters: [{ name: "region", type: "text", label: "地域", values: "regions" }],
      values: ["regions"],
      usedBy: ["sales"],
      valuesOf: [],
      problems: [],
    });
    expect(ds.orders!.sql).toContain("SELECT * FROM orders");
    expect(ds.regions).toMatchObject({ snapshot: ["06:00"], usedBy: ["sales"], valuesOf: ["orders"] });
    // read only by the API's callers: no dashboard uses it
    expect(ds.hr).toMatchObject({ connection: "DEVBI_DB_HR", roles: ["人事"], usedBy: [] });
    expect(ds.broken!.problems).toEqual([expect.stringMatching(/^api\/broken\.sql: SELECT か WITH で始まる文だけ使えます/)]);

    expect(p.data).toEqual([
      { file: "data/generated.csv", committed: false, usedBy: ["sales"] },
      { file: "data/lfs.xlsx", committed: true, size: LFS_POINTER.length, lfs: true, usedBy: [], lastCommit: 0 },
      { file: "data/売上.xlsx", committed: true, size: 4096, usedBy: ["sales"], lastCommit: 0 },
    ]);
    expect(p.connections).toEqual([
      { variable: "DEVBI_DB", kind: "mssql", from: "reports/sales/.env", usedBy: ["broken", "orders", "regions"] },
      { variable: "DEVBI_DB_HR", kind: "pg", from: "reports/sales/.env", usedBy: ["hr"] },
    ]);
    expect(p.rowLevel).toEqual({ on: true, why: "api/hr.sql に -- roles: があるため" });
    expect(p.access).toEqual([]);
    expect(p.problems).toEqual([...broken.problems, ...ds.broken!.problems]);
    expect(problemCount(c)).toBe(2);

    // The .env's URLs (servers, users, passwords) are not in the catalog: only the variables' names and kinds.
    const json = JSON.stringify(c);
    for (const secret of ["secret-pass", "db01", "report:", "pw2", "hr01", "OTHER"]) expect(json).not.toContain(secret);
  });

  it("takes a parameter's choices from dash.json's params before the SQL's values=, as the page does", async () => {
    const table = (id: string, dataset: string) => ({ id, x: 0, y: 0, w: 6, h: 4, type: "table", query: { dataset } });
    const dir = repo({
      "p/api/orders.sql": "-- param: region text values=regions\n-- param: from date\nSELECT * FROM orders WHERE region = :region AND d >= :from\n",
      "p/api/regions.sql": "SELECT DISTINCT region FROM customers\n",
      "p/api/regions2.sql": "-- param: from date\nSELECT DISTINCT region FROM customers2 WHERE d >= :from\n",
      "p/api/days.sql": "SELECT d FROM days\n",
      // dash.json says where region's choices are (regions2), and gives from choices too (whose parameter is the same from)
      "p/dashboards/own.dash.json": dash({ title: "own", params: { region: { values: "regions2" }, from: { values: "days" } }, tiles: [table("t", "orders")] }),
      "p/dashboards/sql.dash.json": dash({ title: "sql", tiles: [table("t", "orders")] }),
    });
    const p = project(await buildCatalog({ repo: dir, env }), "p");
    expect(p.dashboards.map((d) => [d.name, d.datasets, d.problems])).toEqual([
      ["own", ["orders", "regions2", "days"], []],
      ["sql", ["orders", "regions"], []],
    ]);
    expect(p.datasets.map((d) => [d.name, d.usedBy, d.valuesOf])).toEqual([
      ["days", ["own"], []],
      ["orders", ["own", "sql"], []],
      ["regions", ["sql"], ["orders"]],
      ["regions2", ["own"], []],
    ]);
  });

  it("follows a date-range tile to its own metrics file", async () => {
    const dir = repo({
      "p/models/a.metrics.yaml": DB_METRICS.replace("read_api('orders')", "read_csv('data/a.csv')"),
      "p/models/b.metrics.yaml": DB_METRICS.replace("read_api('orders')", "read_csv('data/b.csv')"),
      "p/data/a.csv": "x\n",
      "p/data/b.csv": "x\n",
      "p/dashboards/d.dash.json": dash({
        title: "d",
        metrics: "a",
        tiles: [
          { id: "period", x: 0, y: 0, w: 12, h: 1, type: "date-range", options: { metrics: "b" } },
          { id: "note", x: 0, y: 1, w: 12, h: 1, type: "markdown", options: { text: "x" } },
        ],
      }),
    });
    const d = project(await buildCatalog({ repo: dir, env }), "p").dashboards[0]!;
    expect(d.tiles.map((t) => [t.id, t.metrics])).toEqual([
      ["period", ["b"]],
      ["note", undefined],
    ]);
    expect([d.metrics, d.data]).toEqual([["a", "b"], ["data/a.csv", "data/b.csv"]]);
  });

  it("reads a partial clone without fetching its data files, and says what is behind a link", async () => {
    const dir = repo({ ...reports, "q/dashboards/d.dash.json": dash({ title: "d", tiles: [] }), "q/models/m.metrics.yaml": DB_METRICS.replace("read_api('orders')", "read_csv('data/x.csv')"), "shared/x.csv": "x\n", "q/data": new Link("../shared") });
    run(dir, "config", "uploadpack.allowFilter", "true");
    const clone = tempDir();
    execFileSync("git", ["clone", "-q", "--bare", "--filter=blob:none", `file://${dir}`, clone]);
    const xlsx = run(dir, "rev-parse", "HEAD:reports/sales/data/売上.xlsx").trim();
    const missing = () => run(clone, "rev-list", "--objects", "--no-walk", "--missing=print", "HEAD").includes(`?${xlsx}`);
    expect(missing()).toBe(true);
    const c = await buildCatalog({ repo: clone, env });
    const p = project(c, "reports/sales");
    // what the catalog reads is fetched; the data files are not (so their sizes are not known)
    expect(p.dashboards.map((d) => d.title)).toEqual(["壊れた", "売上"]);
    expect(p.data.find((d) => d.file === "data/売上.xlsx")).toEqual({ file: "data/売上.xlsx", committed: true, usedBy: ["sales"], lastCommit: 0 });
    expect(missing()).toBe(true);
    expect(c.history).toEqual({ max: 5000, partial: true });
    // q/data is a link: the dev server would follow it, a commit does not
    expect(project(c, "q").data).toEqual([{ file: "data/x.csv", committed: false, symlink: true, usedBy: ["m"] }]);
    expect(project(c, "q").problems).toEqual([]);

    // When the remote cannot be reached, each file it could not get is a problem, without git's words (the remote's place)
    const offline = tempDir();
    execFileSync("git", ["clone", "-q", "--bare", "--filter=blob:none", `file://${dir}`, offline]);
    run(offline, "remote", "set-url", "origin", "https://x-access-token:ghs_SECRET@127.0.0.1:9/o/r.git");
    const o = await buildCatalog({ repo: offline, env });
    expect(project(o, "reports/sales").dashboards[0]!.problems).toEqual([expect.stringContaining("git から中身を読めません")]);
    expect(JSON.stringify(o)).not.toMatch(/127\.0\.0\.1|SECRET|x-access-token/);
  });

  it("shows a URL a model reads without its user, password and query (they may hold a key)", async () => {
    const dir = repo({
      "p/dashboards/a.dash.json": dash({ title: "a", tiles: [] }),
      "p/models/web.metrics.yaml": [
        "model: >-",
        "  SELECT * FROM read_csv('https://user:hunter2@files.example/sales.csv?X-Amz-Signature=abc#x')",
        "  UNION ALL SELECT * FROM read_parquet('https://files.example/a%20b.parquet')",
        "measures:",
        "  n: { sql: COUNT(*) }",
      ].join("\n"),
    });
    const c = await buildCatalog({ repo: dir, env });
    expect(project(c, "p").metrics[0]!.urls).toEqual(["https://files.example/sales.csv", "https://files.example/a%20b.parquet"]);
    expect(JSON.stringify(c)).not.toMatch(/hunter2|Signature/);
    // The same text otherwise: not re-encoded, nothing dropped, and only what may hold a key taken out.
    expect(
      [
        "https://u:p@files.example:99999/a.csv?sv=1&sig=x#y",
        "https://例え.jp/データ{a,b}.csv",
        "abfss://myfs@myaccount.dfs.core.windows.net/path/f.parquet",
        "az://key:secret@container/f.parquet",
        "s3://bucket/data/2024-0?.parquet",
        "s3://bucket/f.parquet?s3_secret_access_key=abc&s3_region=x",
        "C:\\data\\x.csv",
      ].map(shownUrl),
    ).toEqual([
      "https://files.example:99999/a.csv",
      "https://例え.jp/データ{a,b}.csv",
      "abfss://myfs@myaccount.dfs.core.windows.net/path/f.parquet",
      "az://container/f.parquet",
      "s3://bucket/data/2024-0?.parquet",
      "s3://bucket/f.parquet",
      "C:\\data\\x.csv",
    ]);
  });

  it("leaves the SQL text out with sql: false", async () => {
    const dir = repo(reports);
    const c = await buildCatalog({ repo: dir, env, sql: false });
    expect(project(c, "reports/sales").datasets.every((d) => d.sql === undefined)).toBe(true);
  });

  it("takes the kinds of database from the config before .env, and reads each SQL file with its rules", async () => {
    const dir = repo({
      "p/dashboards/d.dash.json": dash({ title: "d", tiles: [{ id: "t", x: 0, y: 0, w: 4, h: 4, type: "table", query: { dataset: "brackets" } }] }),
      // [order] is a name in SQL Server; elsewhere `[` is not a quote, and the reader would see ORDER
      "p/api/brackets.sql": "SELECT [order] FROM t\n",
    });
    const none = await buildCatalog({ repo: dir, env });
    expect(project(none, "p").connections).toEqual([{ variable: "DEVBI_DB", usedBy: ["brackets"] }]);
    const mssql = await buildCatalog({ repo: dir, env, config: defineConfig({ connections: { DEVBI_DB: "mssql", DEVBI_DB_UNUSED: "pg" } }) });
    expect(project(mssql, "p").connections).toEqual([{ variable: "DEVBI_DB", kind: "mssql", from: "config", usedBy: ["brackets"] }]);
    expect(project(mssql, "p").datasets[0]!.problems).toEqual([]);
    expect(project(mssql, "p").dashboards[0]!.problems).toEqual([]);
  });

  it("lists the actions (actions/*.sql): what each writes, who may run it, and the dashboards whose tiles run it", async () => {
    const dir = repo({
      "p/dashboards/plan.dash.json": dash({
        title: "予定",
        tiles: [
          { id: "add", x: 0, y: 0, w: 4, h: 4, type: "form", title: "足す", query: { action: "plan_add" } },
          {
            id: "list",
            x: 4,
            y: 0,
            w: 8,
            h: 4,
            type: "table",
            query: { dataset: "plans" },
            options: { actions: [{ label: "消す", action: "plan_delete", params: { id: "ID" } }, { label: "閉じる", action: "plan_close", multiple: true }] },
          },
          { id: "cal", x: 0, y: 4, w: 12, h: 6, type: "schedule", query: { dataset: "plans" }, options: { lane: "担当", start: "開始", add: { action: "plan_add" } } },
        ],
      }),
      "p/api/plans.sql": "SELECT id AS ID, staff AS 担当, starts_at AS 開始 FROM plans\n",
      "p/api/staff.sql": "SELECT id FROM staff\n",
      "p/actions/plan_add.sql":
        "-- 予定を足す\n-- param: staff integer label=担当者 values=staff\n-- param: title text\n-- roles: 予定の入力\nINSERT INTO dbo.plans (staff, title, by_user) VALUES (:staff, :title, :user.id)\n",
      "p/actions/plan_delete.sql": "-- param: id integer hidden\n-- roles: 管理, 予定の入力\n-- expect: 1\nDELETE FROM plans WHERE id = :id\n",
      "p/actions/plan_unused.sql": "-- connection: hr\n-- param: id integer\n-- roles: *\nEXEC hr.close_plan @id = :id\n",
      "p/actions/plan_wrong.sql": "-- param: id integer\n-- param: note text values=nothing\n-- roles: *\n-- expect: 1\nUPDATE plans SET a = :note WHERE id = :id\n",
      // (a file the server would refuse: its problem, nothing else)
      "p/actions/plan_bad.sql": "-- roles: *\nDELETE FROM plans\n",
    });
    const c = await buildCatalog({ repo: dir, env, config: defineConfig({ connections: { DEVBI_WRITE_DB_HR: "mssql" } }) });
    const p = project(c, "p");
    expect(p.actions.map((a) => [a.name, a.kind, a.target, a.connection, a.roles, a.usedBy])).toEqual([
      ["plan_add", "insert", "dbo.plans", "DEVBI_WRITE_DB", ["予定の入力"], ["plan"]],
      ["plan_bad", undefined, undefined, "DEVBI_WRITE_DB", [], []],
      ["plan_delete", "delete", "plans", "DEVBI_WRITE_DB", ["管理", "予定の入力"], ["plan"]],
      ["plan_unused", "exec", "hr.close_plan", "DEVBI_WRITE_DB_HR", ["*"], []],
      ["plan_wrong", "update", "plans", "DEVBI_WRITE_DB", ["*"], []],
    ]);
    const add = p.actions[0]!;
    expect(add).toMatchObject({ file: "actions/plan_add.sql", description: "予定を足す", user: ["id"], values: ["staff"], problems: [] });
    expect(add.parameters.map((x) => x.name)).toEqual(["staff", "title"]);
    expect(add.sql).toContain("INSERT INTO dbo.plans");
    // the choices of plan_add's box: the dashboard whose tiles run it reads them too
    expect(p.datasets.find((d) => d.name === "staff")).toMatchObject({ usedBy: ["plan"], valuesOfActions: ["plan_add"] });
    expect(p.actions[4]!.problems).toEqual(["actions/plan_wrong.sql: values=nothing のデータセット api/nothing.sql がありません"]);
    expect(p.actions[1]!.problems).toEqual([expect.stringMatching(/^actions\/plan_bad\.sql: .*WHERE/)]);
    // The tiles that run them (a form's action, a table's buttons, a schedule's add); plan_close is not there.
    const d = p.dashboards[0]!;
    expect(d.tiles.map((t) => [t.id, t.actions])).toEqual([
      ["add", ["plan_add"]],
      ["list", ["plan_delete", "plan_close"]],
      ["cal", ["plan_add"]],
    ]);
    expect(d.actions).toEqual(["plan_add", "plan_delete"]);
    expect(d.datasets).toEqual(["plans", "staff"]);
    expect(d.connections).toEqual(["DEVBI_DB", "DEVBI_WRITE_DB"]);
    expect(d.problems).toEqual(["dashboards/plan.dash.json: タイル list: 操作 actions/plan_close.sql がありません"]);
    expect(p.problems).toEqual(expect.arrayContaining([...d.problems, ...p.actions[1]!.problems, ...p.actions[4]!.problems]));
    // The write connections, with the actions that write through them.
    expect(p.connections).toEqual([
      { variable: "DEVBI_DB", usedBy: ["plans", "staff"] },
      { variable: "DEVBI_WRITE_DB", usedBy: [], actions: ["plan_add", "plan_bad", "plan_delete", "plan_wrong"] },
      { variable: "DEVBI_WRITE_DB_HR", kind: "mssql", from: "config", usedBy: [], actions: ["plan_unused"] },
    ]);
  });

  it("tells row-level mode from an access/ folder and :user.", async () => {
    const dir = repo({
      "a/dashboards/d.dash.json": dash({ title: "d", tiles: [] }),
      "a/access/user.sql": "SELECT 1\n",
      "b/dashboards/d.dash.json": dash({ title: "d", tiles: [] }),
      "b/api/mine.sql": "SELECT * FROM t WHERE region = :user.region\n",
      "c/dashboards/d.dash.json": dash({ title: "d", tiles: [] }),
      "c/api/all.sql": "SELECT 1 AS x\n",
    });
    const c = await buildCatalog({ repo: dir, env });
    expect(project(c, "a").rowLevel).toEqual({ on: true, why: "access/ フォルダがあるため" });
    expect(project(c, "a").access).toEqual(["access/user.sql"]);
    expect(project(c, "b").rowLevel).toEqual({ on: true, why: "api/mine.sql に :user. があるため" });
    expect(project(c, "b").datasets[0]!.user).toEqual(["region"]);
    expect(project(c, "c").rowLevel).toEqual({ on: false });
  });

  it("does not read a symbolic link or a file with a byte order mark as the dev server would not", async () => {
    const dir = repo({
      "p/dashboards/bom.dash.json": `﻿${dash({ title: "BOM", tiles: [] })}`,
      "p/dashboards/real.dash.json": dash({ title: "本物", tiles: [] }),
      "p/dashboards/link.dash.json": new Link("real.dash.json"),
      "p/models/link.metrics.yaml": new Link("../shared.yaml"),
      "p/shared.yaml": DB_METRICS,
    });
    const c = await buildCatalog({ repo: dir, env });
    const p = project(c, "p");
    expect(p.dashboards.map((d) => d.name)).toEqual(["bom", "link", "real"]);
    expect(p.dashboards[0]!.problems).toEqual([expect.stringMatching(/^dashboards\/bom\.dash\.json: /)]);
    expect(p.dashboards[1]!.problems).toEqual([expect.stringContaining("シンボリックリンクなので、git のコミットからは読みません")]);
    expect(p.metrics[0]!.problems).toEqual([expect.stringContaining("シンボリックリンク")]);
  });

  it("gives the places in production from the config", async () => {
    const dir = repo({
      "p/dashboards/売上.dash.json": dash({ title: "売上", tiles: [] }),
      "p/dashboards/my.dash.json": dash({ title: "担当", tiles: [] }),
      "q/dashboards/x.dash.json": dash({ title: "x", tiles: [] }),
    });
    const config = defineConfig({
      title: "社内レポート",
      notice: "社内の人だけに見せてください。\n直すときは、各プロジェクトの担当へ。",
      views: "../catalog-views/views.json",
      projects: {
        "./p/": {
          title: "売上のプロジェクト",
          owner: "営業企画",
          site: "https://reports.corp.local/sales/",
          url: { 本番: "https://app.corp.local/r?d={dashboard}", 検証: "https://app-test.corp.local/r?d={dashboard}" },
          dashboards: { my: "https://app.corp.local/my" },
        },
        gone: { title: "ない" },
        q: { dashboards: { nothing: "https://x/" } },
      },
    });
    const c = await buildCatalog({ repo: dir, env, config });
    expect(c.title).toBe("社内レポート");
    expect(c.notice).toBe("社内の人だけに見せてください。\n直すときは、各プロジェクトの担当へ。");
    expect(c.views).toBe("../catalog-views/views.json");
    const p = project(c, "p");
    expect([p.title, p.owner]).toEqual(["売上のプロジェクト", "営業企画"]);
    expect([p.open, project(c, "q").open]).toEqual([[{ label: "本番", url: "https://reports.corp.local/sales/" }], []]);
    expect(p.dashboards.map((d) => [d.name, d.open])).toEqual([
      ["my", [{ label: "本番", url: "https://app.corp.local/my" }]],
      [
        "売上",
        [
          { label: "本番", url: "https://reports.corp.local/sales/#/%E5%A3%B2%E4%B8%8A" },
          { label: "本番", url: "https://app.corp.local/r?d=%E5%A3%B2%E4%B8%8A" },
          { label: "検証", url: "https://app-test.corp.local/r?d=%E5%A3%B2%E4%B8%8A" },
        ],
      ],
    ]);
    expect(c.problems).toEqual([
      "devbi-catalog.yaml: projects.gone: このフォルダにはプロジェクトがありません（dashboards/ に *.dash.json がありません）",
      "devbi-catalog.yaml: projects.q.dashboards.nothing: ダッシュボード nothing がありません",
    ]);
    expect(problemCount(c)).toBe(2);
  });

  it("reads devbi-catalog.yaml from the commit, and stops on one that is wrong", async () => {
    const dir = repo({
      "devbi-catalog.yaml": "title: コミットの設定\nexclude: [skip]\n",
      "p/dashboards/d.dash.json": dash({ title: "d", tiles: [] }),
      "skip/dashboards/d.dash.json": dash({ title: "d", tiles: [] }),
    });
    const c = await buildCatalog({ repo: dir, env });
    expect(c.title).toBe("コミットの設定");
    expect(c.projects.map((p) => p.path)).toEqual(["p"]);
    write(dir, { "devbi-catalog.yaml": "links: { commit: 'javascript:alert(1)//{sha}' }\n" });
    commit(dir, "設定を壊す", "2026-11-02T10:00:00+09:00");
    await expect(buildCatalog({ repo: dir, env })).rejects.toThrow("devbi-catalog.yaml: links.commit: URL は https:// か http:// で始まるもの");
  });
});

describe("the repository's own projects", () => {
  it("reads this repository's examples at HEAD", async () => {
    const root = path.resolve(here, "../../..");
    // CI's checkout may be shallow and detached: neither matters for the contents.
    const c = await buildCatalog({ repo: root, env, config: defineConfig({ exclude: ["packages/create-devbi/template"] }) });
    const paths = c.projects.map((p) => p.path);
    expect(paths).toEqual(expect.arrayContaining(["examples/oss", "examples/sales", "examples/sales/e2e/rls"]));
    expect(c.excluded).toEqual(["packages/create-devbi/template"]);
    const sales = project(c, "examples/sales");
    expect(sales.dashboards.length).toBeGreaterThanOrEqual(6);
    expect(sales.problems).toEqual([]);
    expect(sales.connections.find((x) => x.variable === "DEVBI_DB")?.kind).toBe("sqlite");
    // examples/oss/data/ is made by a script and not committed: shown as such, not as a problem
    const oss = project(c, "examples/oss");
    expect(oss.problems).toEqual([]);
    expect(oss.data.length).toBeGreaterThan(0);
    expect(oss.data.every((d) => !d.committed)).toBe(true);
    expect(project(c, "examples/sales/e2e/rls").rowLevel.on).toBe(true);
    // 直すとき: from the Vite configs (test/dev.test.ts)
    expect([sales.dev?.command, project(c, "examples/sales/e2e/rls").dev?.command]).toEqual(["pnpm run dev", "pnpm exec vite --config e2e/rls.vite.config.ts"]);
    expect(c.notice).toBeUndefined();
    // the tree the catalog reads is the commit's
    const tree = await GitTree.read(root, c.repo.commit);
    const source = commitSource(tree, "examples/sales");
    expect(source.exists("api/../models/sales.metrics.yaml")).toBe(true);
    expect(source.exists("../../package.json")).toBe(true);
    expect(source.exists("../../../outside")).toBe(false);
    expect(await source.read("models/sales.metrics.yaml")).toBe(execFileSync("git", ["-C", root, "show", `${c.repo.commit}:examples/sales/models/sales.metrics.yaml`], { encoding: "utf8" }));
    expect(readFileSync(path.join(root, "package.json"), "utf8")).toContain("devbi-monorepo");
  });
});
