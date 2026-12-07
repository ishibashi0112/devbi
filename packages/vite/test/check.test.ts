import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDays, localDateText, Workbook } from "devbi";
import { describe, expect, it } from "vitest";
import { checkProject, formatReport } from "../src/check.js";
import { formatInspect, inspectData } from "../src/inspect.js";

const SALES = path.resolve(import.meta.dirname, "../../../examples/sales");

/** A project with examples/sales' data and models, and these files on top. */
function project(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
  cpSync(path.join(SALES, "data"), path.join(dir, "data"), { recursive: true });
  mkdirSync(path.join(dir, "models"));
  mkdirSync(path.join(dir, "dashboards"));
  cpSync(path.join(SALES, "models/sales.metrics.yaml"), path.join(dir, "models/sales.metrics.yaml"));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

const dash = (tiles: unknown[]) => JSON.stringify({ metrics: "sales", tiles });
const tile = (id: string, y: number, rest: Record<string, unknown>) => ({ id, x: 0, y, w: 6, h: 2, ...rest });
/** Today (this computer's date) as YYYY-MM-DD, and the day before: a schedule's `today` defaults. */
const today = () => localDateText(new Date());
const yesterday = () => addDays(today(), -1);

describe("devbi-check", () => {
  it("runs every model, measure, dimension and tile of examples/sales without a problem", async () => {
    const r = await checkProject(SALES);
    expect(r.findings).toEqual([]);
    expect(r.views.find((v) => v.name === "sales")).toMatchObject({ rows: 6044, measures: 7, dimensions: 4 });
    // read_api through the API's SQL on the sample SQLite database (.env).
    expect(r.views.find((v) => v.name === "sales_db")?.rows).toBe(6044);
    const sales = r.tiles.filter((t) => t.dashboard === "sales");
    expect(sales.find((t) => t.id === "monthly")?.rows).toBeGreaterThan(0);
    // A promoted tile's `query` export, read through Vite.
    expect(sales.find((t) => t.id === "top-customers")?.rows).toBe(10);
    expect(sales.find((t) => t.id === "period")?.note).toBe("データを読まないタイル");
    // The report's tables: their columns asked of the sample SQLite database (api/describe), not their rows.
    expect(r.tiles.find((t) => t.id === "customers")?.note).toBe(
      "データセット customer_totals（api/customer_totals.sql）を読むタイル。列 6 個の名前はデータベースに聞いて確かめました。行はデータベースから読むため数えていません",
    );
    expect(formatReport(r)).toMatch(/問題はありません$/);
  }, 60_000);

  it("a report's columns asked of its database: names in options and -- key: that the result does not have", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    for (const d of ["api", "dashboards", "db"]) mkdirSync(path.join(dir, d));
    cpSync(path.join(SALES, "db/sales.sqlite"), path.join(dir, "db/sales.sqlite"));
    const files: Record<string, string> = {
      "api/totals.sql": "-- key: 顧客番号\nSELECT c.id AS 顧客ID, c.region AS 地域, COUNT(*) AS 受注数 FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.id, c.region",
      "api/broken.sql": "SELECT nope FROM customers",
      "dashboards/r.dash.json": JSON.stringify({
        tiles: [
          tile("a", 0, { type: "table", query: { dataset: "totals" }, options: { columns: ["顧客名", "受注数"], groupBy: ["地方"] } }),
          tile("b", 2, { type: "table", query: { dataset: "totals" } }),
          tile("c", 4, { type: "table", query: { dataset: "broken" } }),
        ],
      }),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const r = await checkProject(dir, { env: { DEVBI_DB: "sqlite:db/sales.sqlite" } });
    expect(r.findings.map((f) => `${f.level} ${f.file} ${f.message}`)).toEqual([
      "error dashboards/r.dash.json タイル a: options.columns の「顧客名」は結果の列にありません（列: 顧客ID、地域、受注数）",
      "error dashboards/r.dash.json タイル a: options.groupBy の「地方」は結果の列にありません（列: 顧客ID、地域、受注数）",
      // once for the file, not per tile
      "error api/totals.sql -- key: の 顧客番号 は結果の列にありません（列: 顧客ID、地域、受注数）",
      "warning api/broken.sql データベースが列を答えませんでした（api/broken.sql: no such column: nope）。列の名前は確かめていません",
    ]);
    expect(r.tiles.find((t) => t.id === "c")?.note).toBe("データセット broken（api/broken.sql）を読むタイル。列の名前は確かめていません。行はデータベースから読むため数えていません");
  }, 60_000);

  it("a schedule's options, its period's parameters and its columns", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    for (const d of ["api", "dashboards", "db"]) mkdirSync(path.join(dir, d));
    cpSync(path.join(SALES, "db/sales.sqlite"), path.join(dir, "db/sales.sqlite"));
    const sql = (params: string) =>
      `${params}\nSELECT st.name AS 担当者, s.title AS 行き先, s.starts_at AS 開始, s.ends_at AS 終了 FROM staff st LEFT JOIN schedules s ON s.staff_id = st.id AND s.starts_at < :until AND s.ends_at >= :from`;
    const files: Record<string, string> = {
      "api/good.sql": sql("-- param: from date default=today hidden\n-- param: until date default=today+7 hidden"),
      "api/nodefault.sql": sql("-- param: from date hidden\n-- param: until text default=x hidden"),
      // A period of no days (until is the day after the last), and one to fill in (shown in the bar: no default needed).
      "api/empty.sql": sql("-- param: from date default=today hidden\n-- param: until date default=today hidden"),
      "api/asked.sql": sql("-- param: from date label=から\n-- param: until date default=today+7 hidden"),
      "dashboards/ok.dash.json": JSON.stringify({
        tiles: [tile("ok", 0, { type: "schedule", query: { dataset: "good" }, options: { lane: "担当者", start: "開始", end: "終了", period: { from: "from", until: "until" } } })],
      }),
      "dashboards/bad.dash.json": JSON.stringify({
        tiles: [
          tile("cols", 0, { type: "schedule", query: { dataset: "good" }, options: { lane: "担当", start: "開始", details: ["メモ"], period: { from: "from", to: "to" } } }),
          tile("opts", 2, { type: "schedule", query: { dataset: "good" }, options: { start: "開始", view: "day" } }),
        ],
      }),
      "dashboards/nodefault.dash.json": JSON.stringify({
        tiles: [tile("p", 0, { type: "schedule", query: { dataset: "nodefault" }, options: { lane: "担当者", start: "開始", period: { from: "from", until: "until" } } })],
      }),
      "dashboards/empty.dash.json": JSON.stringify({
        tiles: [tile("e", 0, { type: "schedule", query: { dataset: "empty" }, options: { lane: "担当者", start: "開始", period: { from: "from", until: "until" } } })],
      }),
      "dashboards/asked.dash.json": JSON.stringify({
        tiles: [tile("a", 0, { type: "schedule", query: { dataset: "asked" }, options: { lane: "担当者", start: "開始", period: { from: "from", until: "until" } } })],
      }),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const r = await checkProject(dir, { env: { DEVBI_DB: "sqlite:db/sales.sqlite" } });
    expect(r.findings.map((f) => `${f.level} ${f.file} ${f.message}`)).toEqual([
      'error dashboards/bad.dash.json タイル cols: options.period の to はこのダッシュボードのパラメーターにありません（SQL に -- param: to date … を書くか、dash.json の params に "type": "date" で書いてください）',
      "error dashboards/bad.dash.json タイル cols: options.lane の「担当」は結果の列にありません（列: 担当者、行き先、開始、終了）",
      "error dashboards/bad.dash.json タイル cols: options.details の「メモ」は結果の列にありません（列: 担当者、行き先、開始、終了）",
      'error dashboards/bad.dash.json タイル opts: options.lane に、行に並べる列（担当者など）の名前を書いてください（"lane": "担当者"）',
      "error dashboards/bad.dash.json タイル opts: options.view は week・two-weeks・month のどれかです",
      "error dashboards/empty.dash.json タイル e: options.period の既定値では、最後の日（" + yesterday() + "）が最初の日（" + today() + "）より前になります（until は最後の日の次の日です。default=today+7 で 1 週）",
      "error dashboards/nodefault.dash.json タイル p: options.period の from に既定値がありません。開いたときの日を、SQL の -- param: に default=today のように書いてください",
      "error dashboards/nodefault.dash.json タイル p: options.period の until は 1 つの日付（date）のパラメーターにしてください（いまは text）",
    ]);
    expect(r.tiles.find((t) => t.id === "ok")?.note).toBe(
      "データセット good（api/good.sql）を読むタイル。列 4 個の名前はデータベースに聞いて確かめました。行はデータベースから読むため数えていません",
    );
  }, 60_000);

  it("write-back: actions/*.sql as the server reads them, prepared on their database, and what dash.json asks of them", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    for (const d of ["api", "actions", "dashboards", "db"]) mkdirSync(path.join(dir, d));
    cpSync(path.join(SALES, "db/sales.sqlite"), path.join(dir, "db/sales.sqlite"));
    const files: Record<string, string> = {
      "api/entries.sql": "SELECT s.id AS 予定ID, s.version AS 版, s.title AS 行き先, s.starts_at AS 開始, s.ends_at AS 終了, st.name AS 担当者 FROM schedules s JOIN staff st ON st.id = s.staff_id",
      "api/staff.sql": "SELECT id, name FROM staff",
      "actions/rename.sql": "-- 行き先を直す\n-- param: id integer hidden\n-- param: version integer hidden\n-- param: title text max=100\n-- roles: 予定の入力\n-- expect: 1\nUPDATE schedules SET title = :title, version = version + 1 WHERE id = :id AND version = :version",
      "actions/add.sql": "-- param: staff integer values=staff\n-- param: kind text values=kinds\n-- param: day date hidden\n-- roles: *\nINSERT INTO schedules (staff_id, kind, title, starts_at, ends_at, version, updated_by) VALUES (:staff, :kind, 'x', :day, :day, 0, :user.id)",
      "actions/nocolumn.sql": "-- param: id integer\n-- roles: 予定の入力\n-- expect: 1\nUPDATE schedules SET nope = 1 WHERE id = :id",
      "actions/noroles.sql": "-- param: id integer\n-- expect: 1\nDELETE FROM schedules WHERE id = :id",
      "dashboards/w.dash.json": JSON.stringify({
        tiles: [
          tile("f1", 0, { type: "form", query: { action: "missing" } }),
          tile("f2", 2, { type: "form", query: { action: "add" }, options: { values: { staf: 1, kind: "$kind" } } }),
          tile("f3", 4, { type: "form", query: { action: "noroles" } }),
          tile("t", 6, {
            type: "table",
            query: { dataset: "entries" },
            options: {
              actions: [
                { label: "直す", action: "rename", params: { id: "予定ID", ver: "版" } },
                { label: "消す", action: "gone" },
              ],
            },
          }),
        ],
      }),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const r = await checkProject(dir, { env: { DEVBI_DB: "sqlite:db/sales.sqlite", DEVBI_WRITE_DB: "sqlite:db/sales.sqlite" } });
    expect(r.findings.map((f) => `${f.level} ${f.file} ${f.message}`)).toEqual([
      "error dashboards/w.dash.json タイル f1: query.action: 操作 actions/missing.sql がありません（あるのは add・nocolumn・noroles・rename）",
      "error dashboards/w.dash.json タイル f2: options.values の staf は actions/add.sql のパラメーターにありません（staff・kind・day）",
      "error dashboards/w.dash.json タイル f2: options.values の kind: ダッシュボードのパラメーター kind がありません",
      'error dashboards/w.dash.json タイル f2: actions/add.sql の day は hidden なので、options.values に値か "$ダッシュボードのパラメーター" を書きます',
      "error dashboards/w.dash.json タイル t: options.actions の「直す」: params の ver は actions/rename.sql のパラメーターにありません（id・version・title）",
      // the column of the same name (any case) is not there: 版 is
      'error dashboards/w.dash.json タイル t: options.actions の「直す」: actions/rename.sql の version は hidden なので、列から入れます（params に { "version": "列の名前" } を書きます）',
      "error dashboards/w.dash.json タイル t: options.actions の「消す」: 操作 actions/gone.sql がありません（あるのは add・nocolumn・noroles・rename）",
      "error actions/add.sql -- param: kind の values=kinds: データセット api/kinds.sql がありません（候補を読む SQL です）",
      "error actions/nocolumn.sql データベースがこの文を受け付けません: no such column: nope",
      "error actions/noroles.sql -- roles: がありません。この操作をしてよい役割を書きます（ログインした人ならだれでもよいときは、-- roles: * とわざと書きます）",
    ]);
    expect(r.actions).toEqual([
      { name: "add", file: "actions/add.sql", connection: "DEVBI_WRITE_DB", roles: ["*"], note: "エラー。DEVBI_WRITE_DB のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）" },
      { name: "nocolumn", file: "actions/nocolumn.sql", connection: "DEVBI_WRITE_DB", roles: ["予定の入力"], note: "エラー" },
      { name: "noroles", file: "actions/noroles.sql", connection: "DEVBI_WRITE_DB", note: "エラー" },
      { name: "rename", file: "actions/rename.sql", connection: "DEVBI_WRITE_DB", roles: ["予定の入力"], note: "DEVBI_WRITE_DB のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）" },
    ]);
    expect(formatReport(r)).toContain("actions/rename.sql: 役割 予定の入力。DEVBI_WRITE_DB のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）");
    expect(formatReport(r)).toContain("actions/add.sql: 役割 *（ログインした人すべて）。エラー。");
    // nothing was written
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(dir, "db/sales.sqlite"), { readOnly: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM schedules WHERE title = 'x'").get()).toEqual({ n: 0 });
    db.close();

    // No write connection: a note, not a finding (a server that only reads). The same user as the reads: a warning,
    // and a database that does not answer is said once.
    const none = await checkProject(dir, { env: { DEVBI_DB: "sqlite:db/sales.sqlite" } });
    // a mistake the file reading found still says so first
    expect(none.actions.find((a) => a.name === "add")?.note).toMatch(/^エラー。DEVBI_WRITE_DB がないため/);
    expect(none.actions.find((a) => a.name === "rename")?.note).toBe(
      "DEVBI_WRITE_DB がないため、データベースでは確かめていません（この接続先のないサーバーでは、この操作を使う部品は出ません）",
    );
    expect(none.findings.filter((f) => f.file.startsWith("actions/rename"))).toEqual([]);
    const same = "postgres://devbi:x@127.0.0.1:1/sales";
    const away = await checkProject(dir, { env: { DEVBI_DB: same, DEVBI_WRITE_DB: same } });
    const add = away.findings.filter((f) => f.file === "actions/add.sql").map((f) => `${f.level} ${f.message}`);
    expect(add).toContain(
      "warning DEVBI_WRITE_DB が読み取りの DEVBI_DB と同じ接続先です。書き込みには、書く表の権限だけを持つデータベースのユーザーを分けます（deploying.md の「書き込み用のデータベースのユーザー」）",
    );
    // each said once, with the first action of that connection
    expect(away.findings.filter((f) => f.message.includes("につながらないため")).length).toBe(1);
    expect(away.findings.filter((f) => f.message.includes("と同じ接続先です")).map((f) => f.file)).toEqual(["actions/add.sql"]);
    expect(away.actions.find((a) => a.name === "rename")?.note).toMatch(/^DEVBI_WRITE_DB につながらないため、データベースでは確かめていません（/);

    // Without a write connection, the SQL is read with the read connection's quoting rules (PostgreSQL's $$…$$ is one
    // string there, two statements to the rules of all databases).
    writeFileSync(path.join(dir, "actions/dollar.sql"), "-- param: id integer\n-- roles: *\n-- expect: 1\nUPDATE schedules SET note = $$a;b$$ WHERE id = :id");
    const pg = await checkProject(dir, { env: { DEVBI_DB: "postgres://devbi:x@127.0.0.1:1/sales" } });
    expect(pg.findings.filter((f) => f.file === "actions/dollar.sql")).toEqual([]);
  }, 60_000);

  it("a report whose database does not answer: its columns are not checked, and that is a note, not a warning", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    for (const d of ["api", "dashboards"]) mkdirSync(path.join(dir, d));
    const files: Record<string, string> = {
      "api/a.sql": "SELECT 1 AS x",
      "api/b.sql": "SELECT 2 AS y",
      "dashboards/r.dash.json": JSON.stringify({
        tiles: [tile("a", 0, { type: "table", query: { dataset: "a" }, options: { columns: ["nope"] } }), tile("b", 2, { type: "table", query: { dataset: "b" } })],
      }),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    // a port nothing listens on: the connection is refused when the pool first connects (the describe's error)
    const r = await checkProject(dir, { env: { DEVBI_DB: "postgres://devbi@127.0.0.1:1/x" } });
    expect(r.findings).toEqual([]);
    for (const id of ["a", "b"]) expect(r.tiles.find((t) => t.id === id)?.note).toContain("データベースにつながらないため、列の名前は確かめていません。");
  }, 60_000);

  it("names the file, the tile and what to fix", async () => {
    const dir = project({
      "models/sales.metrics.yaml": [
        "model: SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細')",
        "time: { column: 受注日 }",
        "dimensions:",
        "  region: 地域",
        "  product: 商品名",
        "measures:",
        "  revenue: SUM(金額)",
        "  quantity: SUM(数)",
        "  revenue_ly: { of: revenue, compare: previous_year, as: value }",
      ].join("\n"),
      "models/bad.metrics.yaml": "model: SELECT 金額 / 単価x AS 比 FROM read_xlsx('data/sales.xlsx')\nmeasures:\n  n: COUNT(*)\n",
      "models/gone.metrics.yaml": "model: SELECT * FROM read_csv('data/nothing.csv')\nmeasures:\n  n: COUNT(*)\n",
      "dashboards/d.dash.json": dash([
        tile("k", 0, { type: "kpi", query: { measures: ["revenue", "revenue_ly"] } }),
        tile("typo", 2, { type: "kpi", query: { measures: ["revenu"] } }),
        tile("qty", 4, { type: "kpi", query: { measures: ["quantity"] } }),
        tile("none", 6, {
          type: "barlist",
          query: { dimensions: ["region"], measures: ["revenue"], filters: [{ field: "region", in: ["沖縄"] }] },
        }),
        tile("shape", 8, { type: "barlist", query: { measures: ["revenue"] } }),
        tile("pivot", 10, {
          type: "pivot",
          query: { dimensions: ["region"], measures: ["revenue"], time: "year" },
          options: { columns: "year" },
        }),
        tile("donut", 12, { type: "donut", query: { measures: ["revenue"] } }),
        tile("noquery", 14, { type: "bar" }),
        tile("note", 16, { type: "markdown", options: { text: "メモ" } }),
        tile("period", 18, { type: "date-range", options: { metrics: "nothing" } }),
      ]),
      "dashboards/broken.dash.json": dash([
        tile("f", 0, { type: "kpi", query: { measures: ["revenue"], filters: [{ field: "region", value: "関東" }] } }),
      ]),
    });
    const r = await checkProject(dir);
    const msgs = r.findings.map((f) => `${f.level} ${f.file}: ${f.message.split("\n")[0]}`);
    expect(msgs).toEqual(
      expect.arrayContaining([
        "error models/gone.metrics.yaml: データファイル data/nothing.csv がありません",
        expect.stringMatching(/^error models\/bad\.metrics\.yaml: model: Binder Error: .*単価x/),
        expect.stringMatching(/^error models\/sales\.metrics\.yaml: 軸 product: Binder Error: .*商品名/),
        expect.stringMatching(/^error models\/sales\.metrics\.yaml: 指標 quantity: Binder Error: .*"数"/),
        "error dashboards/d.dash.json: タイル typo: 指標 revenu は sales にありません（sales の指標: revenue・quantity・revenue_ly）",
        "warning dashboards/d.dash.json: タイル none: 結果が 0 行です（query.filters や指標の式を確かめてください）",
        "error dashboards/d.dash.json: タイル shape: barlist には dimensions と measures が一つずつ要ります",
        "error dashboards/d.dash.json: タイル pivot: pivot の options.columns「year」が結果の列にありません（使える名前: region・受注日）",
        expect.stringMatching(/^error dashboards\/d\.dash\.json: タイル donut: type「donut」はありません（kpi・/),
        "error dashboards/d.dash.json: タイル noquery: bar には query（measures・dimensions など）が要ります",
        "error dashboards/d.dash.json: タイル period: options.metrics の指標ファイル models/nothing.metrics.yaml がありません",
        expect.stringMatching(/^error dashboards\/broken\.dash\.json: tiles\.0（f）\.query\.filters\.0: 絞り込みは/),
      ]),
    );
    // DuckDB's suggestion comes with it.
    expect(r.findings.find((f) => f.message.startsWith("指標 quantity"))?.message).toContain('Candidate bindings: "数量"');
    expect(msgs).toHaveLength(12);
    const tiles = Object.fromEntries(r.tiles.map((t) => [t.id, t]));
    expect(tiles.k?.rows).toBe(1);
    // Not run again for the measure already reported.
    expect(tiles.qty?.note).toBe("quantity のエラーのため確かめていません");
    expect(tiles.note?.rows).toBeUndefined();
    const text = formatReport(r);
    expect(text).toMatch(/エラー 11 件、注意 1 件$/);
    // Errors first, the metrics files before the dashboards.
    expect(text.indexOf("✗ models/gone")).toBeLessThan(text.indexOf("✗ dashboards/"));
    expect(text.indexOf("✗ dashboards/d.dash.json")).toBeLessThan(text.indexOf("⚠"));
  }, 60_000);

  it("leaves the API unchecked, with a warning, when there is no database to read", async () => {
    const dir = project({
      "models/db.metrics.yaml": "model: SELECT * FROM read_api('orders')\nmeasures:\n  n: COUNT(*)\n",
      "dashboards/d.dash.json": JSON.stringify({ metrics: "db", tiles: [tile("k", 0, { type: "kpi", query: { measures: ["n"] } })] }),
    });
    mkdirSync(path.join(dir, "api"));
    writeFileSync(path.join(dir, "api/orders.sql"), "SELECT 1 AS one");
    const r = await checkProject(dir, { env: {} });
    expect(r.findings.filter((f) => f.level === "error")).toEqual([]);
    expect(r.findings).toEqual([
      {
        level: "warning",
        file: "models/db.metrics.yaml",
        message: expect.stringContaining("確かめていません: API の orders を読んでいません"),
      },
    ]);
    expect(r.tiles[0]?.note).toMatch(/^確かめていません（API の orders/);
  });

  it("does not call SQL a mistake when only a DuckDB extension it could not download is missing (current_date needs icu)", async () => {
    const dir = project({
      "models/x.metrics.yaml":
        "model: SELECT * FROM read_xlsx('data/sales.xlsx')\nmeasures:\n  days: SUM(CASE WHEN 受注日 <= current_date THEN 1 ELSE 0 END)\n",
      "dashboards/d.dash.json": JSON.stringify({ metrics: "x", tiles: [tile("k", 0, { type: "kpi", query: { measures: ["days"] } })] }),
    });
    const r = await checkProject(dir);
    expect(r.findings.filter((f) => f.level === "error")).toEqual([]);
    // Where DuckDB downloads it (CI), all is checked; where it cannot (no internet), a warning, and the tile is left unchecked.
    for (const f of r.findings) expect(f.message).toContain("DuckDB の拡張 icu をインターネットから取ってこられないため確かめていません");
    if (r.findings.length) expect(r.tiles[0]?.note).toBe("days を確かめていないため確かめていません");
  });

  it("reports one mistake once: measures of a broken measure, and of a broken time column, are only skipped", async () => {
    const dir = project({
      "models/sales.metrics.yaml": [
        "model: SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細')",
        "time: { column: 受注日x }",
        "dimensions:",
        "  region: 地域",
        "measures:",
        "  revenue: SUM(金額x)",
        "  orders: COUNT(*)",
        "  avg_order: revenue / orders",
        "  orders_ly: { of: orders, compare: previous_year, as: value }",
      ].join("\n"),
      "dashboards/d.dash.json": dash([
        tile("avg", 0, { type: "kpi", query: { measures: ["avg_order"] } }),
        tile("ly", 2, { type: "kpi", query: { measures: ["orders_ly"] } }),
        tile("monthly", 4, { type: "bar", query: { measures: ["orders"], time: "month" } }),
        tile("region", 6, { type: "barlist", query: { dimensions: ["region"], measures: ["orders"] } }),
      ]),
    });
    const r = await checkProject(dir);
    expect(r.findings.map((f) => f.message.split(":")[0])).toEqual(["time（受注日x）", "指標 revenue"]);
    const notes = Object.fromEntries(r.tiles.map((t) => [t.id, t.note ?? t.rows]));
    expect(notes).toEqual({
      avg: "revenue のエラーのため確かめていません",
      ly: "受注日x のエラーのため確かめていません",
      monthly: "受注日x のエラーのため確かめていません",
      region: 6,
    });
  });

  it("wants dates in the time column, and reads only the files named in read_ functions, as the browser", async () => {
    const dir = project({
      "models/sales.metrics.yaml": [
        "model: SELECT strftime(受注日, '%Y/%m/%d') AS 日付, * FROM read_xlsx('data/sales.xlsx')",
        "time: { column: 日付 }",
        "measures:",
        "  n: COUNT(*)",
      ].join("\n"),
      "models/plain.metrics.yaml": "model: SELECT * FROM 'data/x.csv'\nmeasures:\n  n: COUNT(*)\n",
      "data/x.csv": "a\n1\n",
      "dashboards/d.dash.json": dash([tile("k", 0, { type: "kpi", query: { measures: ["n"] } })]),
    });
    const r = await checkProject(dir);
    const time = r.findings.find((f) => f.message.startsWith("time"))!;
    expect(time.message).toMatch(
      /^time（日付）: 日付の列になっていません（文字の列です。例: 20\d\d\/\d\d\/\d\d）。model の SQL で DATE か TIMESTAMP に/,
    );
    const plain = r.findings.find((f) => f.file === "models/plain.metrics.yaml")!;
    expect(plain.level).toBe("error");
    expect(plain.message).toMatch(/^model: IO Error: No files found/);
    expect(plain.message).toContain("read_csv('data/…') のように read_ の関数で読んでください");
    // A query without the time grain still runs.
    expect(r.tiles[0]?.rows).toBe(1);
  });

  it("uses a promoted tile's query as the browser does", async () => {
    const dir = project({
      "dashboards/d.dash.json": dash([
        // dash.json's query wins over the module's.
        tile("own", 0, { component: "./d/Good.tsx", query: { measures: ["revenu"] } }),
        tile("good", 2, { component: "./d/Good.tsx" }),
        tile("self", 4, { component: "./d/Self.tsx" }),
        tile("other", 6, { component: "./d/Other.tsx" }),
        tile("browser", 8, { component: "./d/Browser.tsx" }),
      ]),
    });
    mkdirSync(path.join(dir, "dashboards/d"));
    const tsx = (query: string) => `${query}\nexport default function T() {\n  return null;\n}\n`;
    writeFileSync(path.join(dir, "dashboards/d/Good.tsx"), tsx('export const query = { measures: ["revenue"] };'));
    writeFileSync(path.join(dir, "dashboards/d/Self.tsx"), tsx(""));
    writeFileSync(path.join(dir, "dashboards/d/Other.tsx"), tsx('export const query = { metrics: "nope", measures: ["n"] };'));
    writeFileSync(
      path.join(dir, "dashboards/d/Browser.tsx"),
      tsx("const w = window.innerWidth;\nexport const query = { measures: [String(w)] };"),
    );
    const r = await checkProject(dir);
    expect(r.findings.map((f) => `${f.level} ${f.message}`)).toEqual([
      "error タイル own: 指標 revenu は sales にありません（sales の指標: revenue・orders・quantity・avg_order・revenue_yoy・revenue_ly・revenue_fytd）",
      "error タイル other: query.metrics の指標ファイル models/nope.metrics.yaml がありません",
      expect.stringMatching(/^warning タイル browser: \.\/d\/Browser\.tsx を Node で読めないため確かめていません（.*window/),
    ]);
    const tiles = Object.fromEntries(r.tiles.map((t) => [t.id, t]));
    expect(tiles.good?.rows).toBe(1);
    expect(tiles.self?.note).toBe("自分でデータを読むタイル（query を export していない）");
  }, 60_000);

  it("warns once when the model has no rows, and lists a dashboard without tiles", async () => {
    const dir = project({
      "models/sales.metrics.yaml":
        "model: SELECT * FROM read_xlsx('data/sales.xlsx') WHERE false\ndimensions:\n  region: 地域\nmeasures:\n  n: COUNT(*)\n",
      "dashboards/d.dash.json": dash([tile("r", 0, { type: "barlist", query: { dimensions: ["region"], measures: ["n"] } })]),
      "dashboards/empty.dash.json": dash([]),
    });
    const r = await checkProject(dir);
    expect(r.findings.map((f) => `${f.file}: ${f.message}`)).toEqual([
      "models/sales.metrics.yaml: model の結果が 0 行です（データファイルと model の SQL を確かめてください）",
    ]);
    expect(formatReport(r)).toContain("dashboards/empty.dash.json: タイル 0（クエリを実行 0）");
  });

  it("runs the tiles in the date-range's first period, as the page opens, and shows their values", async () => {
    const dir = project({
      "dashboards/d.dash.json": dash([
        tile("period", 0, { type: "date-range", options: { default: "latest_month" } }),
        tile("k", 2, { type: "kpi", query: { measures: ["revenue", "revenue_ly", "revenue_yoy"] } }),
        tile("days", 4, { type: "bar", query: { measures: ["revenue"], time: "day" } }),
      ]),
      "dashboards/all.dash.json": dash([tile("k", 0, { type: "kpi", query: { measures: ["revenue", "revenue_ly"] } })]),
    });
    const r = await checkProject(dir, { values: 2 });
    expect(r.findings).toEqual([]);
    expect(r.periods).toEqual({ d: ["受注日 2026年10月（2026-10-01〜2026-10-30）"] });
    const d = r.tiles.filter((t) => t.dashboard === "d");
    // The month of the latest date; the comparisons have a value in it (SUM of integers comes back as a decimal).
    const days = d.find((t) => t.id === "days")!;
    expect(days.rows).toBeGreaterThan(2);
    expect(days.values).toEqual([
      expect.stringMatching(/^受注日 2026\/10\/1、売上 ¥[\d,]+$/),
      expect.stringMatching(/^受注日 2026\/10\/\d+、/),
    ]);
    expect(d.find((t) => t.id === "k")?.values).toEqual([expect.stringMatching(/^売上 ¥[\d,]+、売上 前年 ¥[\d,]+、売上 前年比 \d+\.\d%$/)]);
    // No period: all of the data, where a comparison is empty (as on the screen).
    expect(r.tiles.find((t) => t.dashboard === "all")?.values).toEqual([expect.stringMatching(/^売上 ¥[\d,]+、売上 前年 —$/)]);
    const text = formatReport(r);
    expect(text).toContain(
      "dashboards/d.dash.json: タイル 3（クエリを実行 2、date-range の最初の期間: 受注日 2026年10月（2026-10-01〜2026-10-30））",
    );
    expect(text).toMatch(/\n {2}k: 売上 ¥[\d,]+、/);
    expect(text).toMatch(/\n {2}days \d+ 行:\n {4}受注日 2026\/10\/1、売上 ¥[\d,]+\n {4}受注日 2026\/10\/\d+、売上 ¥[\d,]+ …\n/);
    // Without values: the row counts on one line.
    expect(formatReport(await checkProject(dir))).toMatch(/\n {2}k 1 行、days \d+ 行\n/);
  }, 60_000);

  it("applies each date-range's first period to the tiles of its time column, and warns about one the page ignores", async () => {
    const dir = project({
      // Another metrics file, its time column a day later than 受注日.
      "models/days.metrics.yaml":
        "model: SELECT CAST(受注日 AS DATE) + 1 AS 日付, 金額 FROM read_xlsx('data/sales.xlsx', sheet = '明細')\n" +
        "time: { column: 日付 }\nmeasures:\n  total: SUM(金額)\n",
      "dashboards/d.dash.json": dash([
        tile("p1", 0, { type: "date-range", options: { default: "latest_month" } }),
        tile("p2", 2, { type: "date-range", options: { default: "previous_year", metrics: "days" } }),
        tile("k1", 4, { type: "kpi", query: { measures: ["orders"] } }),
        tile("k2", 6, { type: "kpi", query: { measures: ["total"], metrics: "days" } }),
        tile("none", 8, {
          type: "bar",
          query: { measures: ["total"], time: "month", metrics: "days", filters: [{ field: "日付", between: ["2030-01-01", null] }] },
        }),
      ]),
      "dashboards/bad.dash.json": dash([
        tile("q", 0, { type: "date-range", options: { default: "this_quarter" } }),
        tile("fy", 2, { type: "date-range", options: { default: "latest_fiscal_year", metrics: "days" } }),
      ]),
    });
    const r = await checkProject(dir, { values: 1 });
    expect(r.periods).toEqual({ d: ["受注日 2026年10月（2026-10-01〜2026-10-30）", "日付 2025年（2025-01-01〜2025-12-31）"] });
    // k2 is on days: filtered by its own date-range (2025), not by 受注日.
    const sum = async (where: string) =>
      Number(
        (
          await inspectData(dir, {
            sql: `SELECT SUM(金額) AS s, COUNT(DISTINCT 受注番号) AS n FROM read_xlsx('data/sales.xlsx', sheet = '明細') WHERE ${where}`,
          })
        ).head[0]!.s,
      );
    const total2025 = await sum("CAST(受注日 AS DATE) + 1 BETWEEN '2025-01-01' AND '2025-12-31'");
    const k = (id: string) => r.tiles.find((t) => t.dashboard === "d" && t.id === id)!;
    expect(k("k2").values).toEqual([`total ${total2025.toLocaleString("en-US")}`]);
    expect(k("k1").values).toEqual([expect.stringMatching(/^受注件数 \d+$/)]);
    expect(Number(k("k1").values![0]!.split(" ")[1])).toBeLessThan(1000);
    // A 0-row tile names the period that filtered it.
    expect(r.findings.map((f) => `${f.level} ${f.file}: ${f.message}`)).toEqual([
      "warning dashboards/bad.dash.json: タイル q: options.default「this_quarter」はありません（all・latest_day・last_7_days・last_30_days・latest_week・latest_month・previous_month・latest_quarter・previous_quarter・last_12_months・latest_year・previous_year・year_to_date・latest_fiscal_year・previous_fiscal_year）。画面は全期間で開きます",
      "warning dashboards/bad.dash.json: タイル fy: options.default「latest_fiscal_year」には、models/days.metrics.yaml の time に fiscal_year_start（年度の始まりの月）が要ります。画面は全期間で開きます",
      "warning dashboards/d.dash.json: タイル none: 結果が 0 行です（date-range の最初の期間 日付 2025年（2025-01-01〜2025-12-31） で。query.filters や指標の式を確かめてください）",
    ]);
    expect(r.periods).not.toHaveProperty("bad");
  }, 60_000);

  it("compares a calendar period with the one before, and leaves a period: false tile on all of the data", async () => {
    const dir = project({
      "models/pp.metrics.yaml":
        "model: SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細')\n" +
        "time: { column: 受注日, label: 受注日 }\nmeasures:\n" +
        "  orders: COUNT(DISTINCT 受注番号)\n  orders_pp: { of: orders, compare: previous_period, as: value }\n",
      "dashboards/d.dash.json": JSON.stringify({
        metrics: "pp",
        tiles: [
          tile("period", 0, { type: "date-range", options: { default: "latest_quarter" } }),
          tile("k", 2, { type: "kpi", query: { measures: ["orders", "orders_pp"] } }),
          tile("all", 4, { type: "kpi", query: { measures: ["orders"], period: false } }),
        ],
      }),
    });
    const r = await checkProject(dir, { values: 1 });
    expect(r.findings).toEqual([]);
    expect(r.periods).toEqual({ d: ["受注日 2026年Q4（2026-10-01〜2026-10-30）"] });
    const count = async (where: string) =>
      Number(
        (
          await inspectData(dir, {
            sql: `SELECT COUNT(DISTINCT 受注番号) AS n FROM read_xlsx('data/sales.xlsx', sheet = '明細') WHERE ${where}`,
          })
        ).head[0]!.n,
      );
    const n = (v: number) => v.toLocaleString("en-US");
    // The quarter so far (Oct 1..30) against the same days of the quarter before (Jul 1..30), not the 30 days before.
    const now = await count("CAST(受注日 AS DATE) BETWEEN '2026-10-01' AND '2026-10-30'");
    const before = await count("CAST(受注日 AS DATE) BETWEEN '2026-07-01' AND '2026-07-30'");
    const k = (id: string) => r.tiles.find((t) => t.id === id)!;
    expect(k("k").values).toEqual([`orders ${n(now)}、orders 前期間 ${n(before)}`]);
    expect(k("all").values).toEqual([`orders ${n(await count("TRUE"))}`]);
  }, 60_000);

  it("counts an explore tile's rows in the period, and warns when they are more than its limit or it has measures", async () => {
    const dir = project({
      "dashboards/d.dash.json": dash([
        tile("period", 0, { type: "date-range", options: { default: "latest_month" } }),
        tile("rows", 2, { type: "explore", query: { filters: [{ field: "region", in: ["関東"] }] } }),
        tile("few", 4, { type: "explore", query: { limit: 10, measures: ["revenue"] } }),
        tile("all", 6, { type: "explore", query: { period: false } }),
        tile("none", 8, { type: "explore" }),
      ]),
    });
    const r = await checkProject(dir, { values: 1 });
    const sql = (where: string) => `SELECT COUNT(*) AS n FROM read_xlsx('data/sales.xlsx', sheet = '明細') WHERE ${where}`;
    const count = async (where: string) => Number((await inspectData(dir, { sql: sql(where) })).head[0]!.n);
    const october = "CAST(受注日 AS DATE) BETWEEN '2026-10-01' AND '2026-10-30'";
    const k = (id: string) => r.tiles.find((t) => t.id === id)!;
    expect(k("rows").rows).toBe(await count(`${october} AND 地域 = '関東'`));
    expect(k("rows").values![0]).toMatch(/^受注日 2026-10-30、受注番号 J\d+、.*地域 関東、/);
    expect(k("few").rows).toBe(10);
    expect(k("all").rows).toBe(await count("TRUE"));
    expect(k("none").rows).toBe(await count(october));
    expect(r.findings.map((f) => f.message)).toEqual([
      "タイル few: explore は明細の行を読むため、query の measures は使いません",
      "タイル few: 明細が 10 行を超えるため、新しいほうから 10 行だけを集計します（期間で絞るか、query.limit を大きくしてください）",
    ]);
    expect(formatReport(r)).toContain("rows ");
  }, 60_000);

  it("checks the datasets a report reads (api/*.sql) without metrics files, and does not run them", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    for (const d of ["api", "dashboards", "dashboards/r"]) mkdirSync(path.join(dir, d));
    const files: Record<string, string> = {
      "api/lines.sql": "-- param: from date label=いつから\n-- param: region text values=regions\nSELECT * FROM t WHERE d >= :from AND r = :region",
      "api/regions.sql": "SELECT DISTINCT r FROM t",
      "api/broken.sql": "DELETE FROM t",
      "dashboards/r.dash.json": JSON.stringify({
        tiles: [
          tile("lines", 0, { type: "table", query: { dataset: "lines", params: { regoin: "関東" } } }),
          tile("broken", 2, { type: "table", query: { dataset: "broken" } }),
          tile("gone", 4, { type: "table", query: { dataset: "gone" } }),
          tile("own", 6, { component: "./r/Own.tsx" }),
          tile("opts", 8, {
            type: "table",
            query: { dataset: "regions" },
            options: { totals: "yes", columns: [{ field: "r", agg: "median" }], click: { params: { region: "r", nope: "r" } } },
          }),
          // a server-side table of a dataset with no -- key:
          tile("paged", 10, { type: "table", query: { dataset: "regions" }, options: { rows: "server" } }),
          // cells that open other dashboards
          tile("opens", 12, {
            type: "table",
            query: { dataset: "regions" },
            options: {
              columns: [
                { field: "r", open: { dashboard: "detail", params: { region: "r", since: { param: "from" }, n: { value: "x" }, nope: "r", day: { param: "nope" } } } },
                { field: "s", open: { dashboard: "gone" } },
              ],
            },
          }),
        ],
      }),
      "dashboards/detail.dash.json": JSON.stringify({
        params: { n: { type: "integer" } },
        tiles: [tile("t", 0, { type: "table", query: { dataset: "lines" } })],
      }),
      "dashboards/r/Own.tsx": 'export const query = { dataset: "lines", params: { from: { param: "since" } } };\nexport default function T() {\n  return null;\n}\n',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    const r = await checkProject(dir);
    expect(r.findings.map((f) => `${f.level} ${f.file} ${f.message}`)).toEqual([
      // the SQL file itself (whether a dashboard reads it or not), and each dashboard that reads it
      "error api/broken.sql SELECT か WITH で始まる文だけ使えます（DELETE で始まっています）",
      "error dashboards/r.dash.json タイル lines: query.params の regoin は api/lines.sql のパラメーターにありません（あるのは from、region）",
      expect.stringMatching(/^error dashboards\/r\.dash\.json タイル broken: api\/broken\.sql: SELECT か WITH で始まる文だけ使えます/),
      "error dashboards/r.dash.json タイル gone: データセット gone がありません（api/gone.sql）",
      "error dashboards/r.dash.json タイル own: ./r/Own.tsx の query: パラメーター since の欄がありません（dash.json のタイルの query に dataset を書くか、params に type を書いてください）",
      // The table's options (the columns they name are checked once the page reads the rows); region is in the bar.
      "error dashboards/r.dash.json タイル opts: options.columns[0].agg は sum・avg・min・max・count のどれかです",
      "error dashboards/r.dash.json タイル opts: options.totals は true か false です",
      "error dashboards/r.dash.json タイル opts: options.click の nope はこのダッシュボードのパラメーターにありません（dash.json の params に type を書くか、そのパラメーターを使うデータセットの表を置いてください）",
      'error dashboards/r.dash.json タイル paged: サーバーで絞る表（"rows": "server"）には、api/regions.sql に -- key: の行が要ります（どの行も同じ順に並べ、ページの境目で行が抜けたり重なったりしないように）',
      "error dashboards/r.dash.json タイル opens: options.columns の「r」の open: ダッシュボード detail にパラメーター since・nope・day がありません（あるのは n・from・region）",
      "error dashboards/r.dash.json タイル opens: options.columns の「r」の open: このダッシュボードにパラメーター nope がありません",
      'error dashboards/r.dash.json タイル opens: options.columns の「r」の open: パラメーター n の値 "x" は整数ではありません',
      "warning dashboards/r.dash.json タイル opens: options.columns の「s」の open: ダッシュボード gone がありません（dashboards/gone.dash.json）。作るまで、この列のセルはリンクになりません",
    ]);
    expect(Object.fromEntries(r.tiles.map((t) => [t.id, t.note]))).toEqual({
      // no DEVBI_DB: the columns' names are left unchecked
      lines: "データセット lines（api/lines.sql）を読むタイル。データベースにつながらないため、列の名前は確かめていません。行はデータベースから読むため数えていません",
      broken: "エラー",
      gone: "エラー",
      own: "エラー",
      opts: "エラー",
      paged: "エラー",
      opens: "エラー",
      t: "データセット lines（api/lines.sql）を読むタイル。データベースにつながらないため、列の名前は確かめていません。行はデータベースから読むため数えていません",
    });
  }, 60_000);

  it("the options of a report's table on a table of the metrics files: an error, as the table ignores them", async () => {
    const dir = project({
      "dashboards/d.dash.json": dash([
        tile("t", 0, { type: "table", query: { dimensions: ["region"], measures: ["revenue"] }, options: { totals: true, groupBy: ["region"] } }),
      ]),
    });
    const r = await checkProject(dir);
    expect(r.findings.map((f) => f.message)).toEqual([
      "タイル t: options.groupBy・options.totals はデータセットの表（query.dataset）だけで使えます。指標ファイルの表は query の列をすべて出します",
    ]);
  }, 60_000);

  it("reports a project without metrics files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-"));
    mkdirSync(path.join(dir, "models"));
    const r = await checkProject(dir);
    expect(r.findings.map((f) => f.file)).toEqual(["models/", "dashboards/"]);
  });
});

describe("devbi-check and row-level security", () => {
  const env = { DEVBI_DB: "sqlite:db/sales.sqlite" };
  /** A project on the sample's SQLite database, with these files. */
  const rls = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-check-rls-"));
    for (const d of ["api", "dashboards", "models", "db", "data", "dist/snapshots"]) mkdirSync(path.join(dir, d), { recursive: true });
    cpSync(path.join(SALES, "db/sales.sqlite"), path.join(dir, "db/sales.sqlite"));
    cpSync(path.join(SALES, "data/sales.xlsx"), path.join(dir, "data/sales.xlsx"));
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    return dir;
  };
  const users = [
    { name: "yamada", user: { id: "CORP\\yamada", attrs: { region: "関東" } } },
    { name: "suzuki", user: { id: "CORP\\suzuki", attrs: { region: "近畿" } } },
    { name: "sato", user: { id: "sato" } },
  ];

  it("checks the files: who sees which rows, mistakes that would not protect, values the browser sets, files everyone gets", async () => {
    const dir = rls({
      "api/mine.sql": "SELECT name FROM customers WHERE region = :user.region",
      "api/forgot.sql": "SELECT name FROM customers",
      "api/typo.sql": "--- roles: 経理\n-- access: all\nSELECT 1 AS one",
      "api/byid.sql": "-- access: all\nSELECT * FROM orders WHERE customer_id = :user_id",
      // the same file twice: one warning
      "models/xlsx.metrics.yaml":
        "model: SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細') UNION ALL SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細')\nmeasures:\n  n: COUNT(*)\n",
      "dist/snapshots/orders.arrows": "everyone's rows, from before",
    });
    const r = await checkProject(dir, { env });
    expect(r.rowLevel).toBe("api/byid.sql に -- access: があるため");
    expect(r.findings.map((f) => `${f.level} ${f.file} ${f.message}`).sort()).toEqual(
      [
        "warning dashboards/ ダッシュボード（dashboards/<名前>.dash.json）がありません",
        "error api/forgot.sql だれにどの行を見せるかが書いてありません。:user.… で絞るか、全員に全部の行を見せるなら -- access: all を書いてください（行レベルのモード: api/byid.sql に -- access: があるため）",
        "error api/typo.sql 1 行目: roles: の行は、-- roles: 経理 のように -- のすぐあとに書いてください（このままでは読みません。説明の文なら、言い回しを変えてください）",
        "warning api/byid.sql :user_id は、ブラウザが値を変えられるふつうのパラメーターです。ログインした人の値なら :user.id か :user.<属性> を使います（行レベルのモード）",
        "warning models/xlsx.metrics.yaml model の data/sales.xlsx は、だれが開いても同じ行が届きます（行レベルのモード）。マスタなら問題ありません。人ごとに変えたいデータは、データベースに入れて api/*.sql から読みます",
        "error dist/snapshots/orders.arrows 今は作らないスナップショットのファイルです（-- snapshot: を消した SQL、人で絞るようになった SQL、パラメーターを変える前のもの）。devbi-serve か devbi-snapshot を動かすと消えます。IIS などに写したものは robocopy /MIR で写し先からも消します",
      ].sort(),
    );
    expect(formatReport(r)).toMatch(/^行レベルのモードです（api\/byid\.sql に -- access: があるため）。データは読んでいません（devUsers を書くか --as を付けます）/);
  }, 60_000);

  it("reads the data as each of devUsers, and warns when SQL that filters by user gives them all the same rows", async () => {
    const dir = rls({
      "api/mine.sql": "SELECT c.name AS 顧客, c.region AS 地域 FROM customers c WHERE c.region = :user.region",
      // uses :user. but does not filter: every user gets the same rows
      "api/same.sql": "SELECT COUNT(*) AS n FROM customers WHERE :user.region IS NOT NULL",
      // no rows for anyone says nothing about the filter
      "api/empty.sql": "SELECT name FROM customers WHERE region = :user.region AND 1 = 0",
      // the user's value in a column, and no WHERE: everyone's rows all the same
      "api/echo.sql": "SELECT :user.region AS 見ている地域, name FROM customers ORDER BY name DESC",
      // a number for each user
      "api/count.sql": "SELECT :user.region AS 地域, COUNT(*) AS n FROM customers WHERE region = :user.region",
      "models/m.metrics.yaml": "model: SELECT * FROM read_api('mine')\ndimensions:\n  region: { column: 地域 }\nmeasures:\n  n: COUNT(*)\n",
      "dashboards/d.dash.json": JSON.stringify({ metrics: "m", tiles: [tile("k", 0, { type: "kpi", query: { measures: ["n"] } })] }),
    });
    // nobody: the data is not read, and that is not a mistake in the files
    const none = await checkProject(dir, { env });
    expect(none.views[0]?.notChecked).toMatch(/^API の mine を読んでいません: 行レベルのモードなので、ログインした人が要ります/);
    expect(none.findings.filter((f) => f.level === "error")).toEqual([]);
    // one user (--as)
    const one = await checkProject(dir, { env, users: [users[1]!], values: 1 });
    expect(one.as).toEqual(["suzuki"]);
    expect(one.tiles.find((t) => t.id === "k")).toMatchObject({ as: "suzuki", rows: 1, values: ["n 10"] });
    // each of them: whose rows, and what only some of them got
    const all = await checkProject(dir, { env, users });
    expect(all.views.map((v) => [v.as, v.rows ?? v.notChecked])).toEqual([
      ["yamada", 16],
      ["suzuki", 10],
      ["sato", "sato は API の mine を読めません: 利用者 sato に属性 region がありません（api/mine.sql の :user.region）"],
    ]);
    expect(all.findings.map((f) => [f.level, f.file, f.as, f.message])).toEqual([
      ["warning", "models/m.metrics.yaml", ["sato"], "確かめていません: sato は API の mine を読めません: 利用者 sato に属性 region がありません（api/mine.sql の :user.region）"],
      ["warning", "api/echo.sql", undefined, "devUsers の yamada・suzuki に、同じ行を返しました（その人の値をくり返す列のほかは）。:user.… で行を絞っているか確かめてください（属性の値が同じ人どうしや、絞っても同じ行になるときは問題ありません）"],
      ["warning", "api/same.sql", undefined, "devUsers の yamada・suzuki に、同じ行を返しました（その人の値をくり返す列のほかは）。:user.… で行を絞っているか確かめてください（属性の値が同じ人どうしや、絞っても同じ行になるときは問題ありません）"],
    ]);
    const text = formatReport(all);
    expect(text).toContain("models/m.metrics.yaml（suzuki として）: 10 行");
    expect(text).toContain("dashboards/d.dash.json（yamada として）: タイル 1（クエリを実行 1）");
    expect(text).toContain("⚠ models/m.metrics.yaml: sato として: 確かめていません");
    // devbi-inspect --as: the model's rows as that user
    expect((await inspectData(dir, "models/m.metrics.yaml", { env, user: users[0]!.user, userName: "yamada" })).rows).toBe(16);
    await expect(inspectData(dir, "models/m.metrics.yaml", { env })).rejects.toThrow(/行レベルのモードなので、ログインした人が要ります/);
  }, 60_000);

  it("finds devUsers in the project's Vite config: the devbi() plugin of that folder", async () => {
    const { loadDevUsers } = await import("../src/dev-users.js");
    const root = mkdtempSync(path.join(tmpdir(), "devbi-devusers-"));
    mkdirSync(path.join(root, "proj"));
    const plugin = (dirOption: string | undefined, devUsers: unknown) => JSON.stringify({ name: "devbi", api: { devbi: { dirOption, devUsers } } });
    writeFileSync(
      path.join(root, "vite.config.mjs"),
      `export default { plugins: [[${plugin(undefined, { other: {} })}], Promise.resolve(${plugin("proj", { yamada: { attrs: { region: "関東" } } })})] };`,
    );
    writeFileSync(path.join(root, "rls.config.mjs"), `export default { root: "proj", plugins: [${plugin(undefined, { suzuki: {} })}] };`);
    expect(await loadDevUsers(path.join(root, "proj"), { cwd: root })).toEqual({ users: { yamada: { attrs: { region: "関東" } } }, config: "vite.config.mjs" });
    expect(await loadDevUsers(root, { cwd: root })).toEqual({ users: { other: {} }, config: "vite.config.mjs" });
    expect((await loadDevUsers(path.join(root, "proj"), { cwd: root, config: "rls.config.mjs" }))?.users).toEqual({ suzuki: {} });
    await expect(loadDevUsers(root, { cwd: root, config: "nope.mjs" })).rejects.toThrow(/nope\.mjs を読めません/);
    expect(await loadDevUsers(path.join(root, "elsewhere"), { cwd: root })).toBeUndefined();
    // As Vite: root, and the plugin's dir without a root, from the current folder (not the config's folder)
    mkdirSync(path.join(root, "e2e", "t1"), { recursive: true });
    writeFileSync(path.join(root, "e2e", "t1.config.mjs"), `export default { plugins: [${plugin("e2e/t1", { kanto: {} })}] };`);
    expect((await loadDevUsers(path.join(root, "e2e", "t1"), { cwd: root, config: "e2e/t1.config.mjs" }))?.users).toEqual({ kanto: {} });
    // the given config, without a devbi() of that folder: said so
    await expect(loadDevUsers(path.join(root, "elsewhere"), { cwd: root, config: "rls.config.mjs" })).rejects.toThrow("rls.config.mjs に、elsewhere を指す devbi() がありません");
    // devUsers the API would not take, as the dev server stops on them
    writeFileSync(path.join(root, "bad.config.mjs"), `export default { plugins: [${plugin(undefined, { bad: { roles: "営業" } })}] };`);
    await expect(loadDevUsers(root, { cwd: root, config: "bad.config.mjs" })).rejects.toThrow("bad.config.mjs の devUsers の bad: user.roles は文字の配列で渡してください");
    // a config found that cannot be read: said so (not "no devUsers")
    const broken = mkdtempSync(path.join(tmpdir(), "devbi-devusers-"));
    writeFileSync(path.join(broken, "vite.config.mjs"), "export default {");
    await expect(loadDevUsers(broken, { cwd: broken })).rejects.toThrow(/vite\.config\.mjs を読めません/);
  });

  it("--url: whether the API where the site is knows row-level security", async () => {
    const dir = rls({ "api/mine.sql": "SELECT name FROM customers WHERE region = :user.region" });
    const answer = (status: number, body: unknown, type = "application/json") =>
      (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": type } })) as unknown as typeof fetch;
    const at = async (f: typeof fetch) => {
      const r = await checkProject(dir, { env, url: "https://intra.example.com/devbi", fetch: f });
      return [r.url?.note, r.findings.filter((x) => x.file === "--url").map((x) => `${x.level} ${x.message}`)];
    };
    // asked without signing in: an API in row-level mode answers 401 (with "access": 1, as DevBI's own)
    expect(await at(answer(401, { error: "ログインしていません", access: 1 }))).toEqual(["ログインが要る API です（行レベルのモードで動いています）", []]);
    expect(await at(answer(200, { datasets: [], snapshots: [], access: 1, user: { id: "CORP\\yamada" } }))).toEqual(["行レベル制御を知っている API です", []]);
    // it answers everyone: the SQL there is old, or nothing hands it users
    expect(await at(answer(200, { datasets: [], snapshots: [], access: 1 }))).toEqual([
      "行レベル制御を知っている API ですが、行レベルのモードで動いていません",
      [expect.stringMatching(/^error .*api\/schema が、ログインしていない人に SQL の一覧を返しました。置いた先は行レベルのモードで動いていません/)],
    ]);
    // another login in front, with a JSON 401 of its own: not known
    expect(await at(answer(401, { error: "Unauthorized" }))).toEqual(["確かめられません（HTTP 401）", [expect.stringMatching(/^warning .* が HTTP 401 で答えました/)]]);
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await at(down)).toEqual([expect.stringMatching(/^つながりません/), [expect.stringMatching(/^warning .*api\/schema につながりません（fetch failed）/)]]);
    expect(await at(answer(200, { datasets: [], snapshots: [] }))).toEqual([
      "行レベル制御を知らない API です",
      [expect.stringMatching(/^error https:\/\/intra\.example\.com\/devbi\/api\/schema に "access": 1 がありません。行レベル制御を知らない古い DevBI の API です/)],
    ]);
    expect(await at(answer(401, "<html>login</html>", "text/html"))).toEqual(["確かめられません（HTTP 401）", [expect.stringMatching(/^warning .* が HTTP 401 で答えました/)]]);
    // not row-level: an old API is a warning, and one that answers everyone is fine
    const plain = rls({ "api/all.sql": "SELECT name FROM customers" });
    const old = await checkProject(plain, { env, url: "https://intra.example.com/devbi/", fetch: answer(200, { datasets: [], snapshots: [] }) });
    expect(old.findings.filter((x) => x.file === "--url").map((x) => x.level)).toEqual(["warning"]);
    const now = await checkProject(plain, { env, url: "https://intra.example.com/devbi/", fetch: answer(200, { datasets: [], snapshots: [], access: 1 }) });
    expect(now.findings.filter((x) => x.file === "--url")).toEqual([]);
  }, 60_000);

  it("each user's periods: they count from the latest date of that user's rows", async () => {
    const dir = rls({
      "api/mine.sql": "SELECT o.order_date AS 受注日, c.region AS 地域 FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.region = :user.region",
      "models/m.metrics.yaml": "model: SELECT CAST(受注日 AS DATE) AS 受注日, 地域 FROM read_api('mine')\ntime: { column: 受注日 }\nmeasures:\n  n: COUNT(*)\n",
      "dashboards/d.dash.json": JSON.stringify({ metrics: "m", tiles: [tile("p", 0, { type: "date-range", h: 1, options: { default: "latest_day" } }), tile("k", 1, { type: "kpi", query: { measures: ["n"] } })] }),
    });
    // 関東's rows end on 2026-10-30, 中国・四国's on 2026-10-22
    const two = [users[0]!, { name: "chugoku", user: { id: "chugoku", attrs: { region: "中国・四国" } } }];
    const one = async (u: (typeof users)[number]) => (await checkProject(dir, { env, users: [u] })).periods["d"];
    const all = await checkProject(dir, { env, users: two });
    expect(all.periods).toEqual({});
    expect(await one(two[1]!)).toEqual(["受注日 2026/10/22（2026-10-22〜2026-10-22）"]);
    expect(all.periodsAs).toEqual({ yamada: { d: await one(two[0]!) }, chugoku: { d: await one(two[1]!) } });
    const text = formatReport(all);
    for (const u of two) expect(text).toContain(`dashboards/d.dash.json（${u.name} として）: タイル 2（クエリを実行 1、date-range の最初の期間: ${(await one(u))!.join("・")}）`);
  }, 60_000);
});

describe("devbi-inspect", () => {
  it("shows an Excel file's sheets, columns, ranges and common values", async () => {
    const r = await inspectData(SALES, "data/sales.xlsx", { values: 3 });
    expect(r).toMatchObject({ source: "data/sales.xlsx", sheets: ["明細", "メモ"], sheet: "明細", rows: 6044 });
    expect(r.columns.map((c) => c.name)).toEqual(["受注日", "受注番号", "顧客", "地域", "商品分類", "商品", "数量", "単価", "金額"]);
    expect(r.columns.find((c) => c.name === "受注日")).toMatchObject({ type: "DATE", min: "2024-04-01", nulls: 0 });
    expect(r.columns.find((c) => c.name === "数量")).toMatchObject({ type: "BIGINT", min: "1", max: "40", distinct: 40 });
    const region = r.columns.find((c) => c.name === "地域")!;
    expect(region).toMatchObject({ type: "VARCHAR", distinct: 6 });
    expect(region.min).toBeUndefined();
    expect(region.values).toEqual([
      { value: "関東", count: 2322 },
      { value: "近畿", count: 1325 },
      { value: "中部", count: 1037 },
    ]);
    expect(r.range).toBe("A1:I6045");
    expect(r.notes).toEqual([]);
    // A wide range: the empty columns past the table are not taken for a title row.
    expect((await inspectData(SALES, "data/sales.xlsx", { range: "A:Z", rows: 0, values: 0 })).notes).toEqual([]);
    expect(r.head).toHaveLength(10);
    expect(r.head[0]).toMatchObject({ 受注日: "2024-04-01", 顧客: "青葉商事", 数量: "3" });
    const text = formatInspect(r);
    expect(text).toContain("data/sales.xlsx（シート「明細」の A1:I6045）: 6,044 行、9 列");
    expect(text).toContain("地域: VARCHAR、6 種類\n  多い値: 関東 (2,322)、近畿 (1,325)、中部 (1,037) …");
  });

  it("reads another sheet, a CSV file outside the project, and a metrics file's model", async () => {
    await expect(inspectData(SALES, "data/sales.xlsx", { sheet: "ない" })).rejects.toThrow("シート「ない」がありません（明細・メモ）");
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-inspect-"));
    const csv = path.join(dir, "x.csv");
    writeFileSync(csv, "a,b\n1,x\n2,\n3,x\n");
    const r = await inspectData(SALES, csv);
    expect(r.source).toBe(csv);
    expect(r.columns).toEqual([
      { name: "a", type: "BIGINT", nulls: 0, distinct: 3, min: "1", max: "3" },
      { name: "b", type: "VARCHAR", nulls: 1, distinct: 1, values: [{ value: "x", count: 2 }] },
    ]);
    const m = await inspectData(SALES, "sales_daily");
    expect(m.source).toBe("models/sales_daily.metrics.yaml");
    expect(m.columns.map((c) => c.name)).toContain("明細数");
    await expect(inspectData(SALES, "nothing")).rejects.toThrow(
      "nothing はデータファイルでも指標ファイル（models/nothing.metrics.yaml）でもありません",
    );
    expect((await inspectData(SALES, "models/sales.metrics.yaml")).source).toBe("models/sales.metrics.yaml");
    await expect(inspectData(SALES, "vite.config.ts")).rejects.toThrow("vite.config.ts は読めるデータのファイルではありません");
    await expect(inspectData(SALES, csv, { sheet: "x" })).rejects.toThrow("--sheet は Excel のファイル（.xlsx）を読むときだけです");
    // A metrics file outside models/, to try a model before writing it there (its data paths are the project's).
    const probe = path.join(dir, "probe.metrics.yaml");
    writeFileSync(
      probe,
      "model: SELECT 地域, CAST(受注日 AS VARCHAR) AS 日 FROM read_xlsx('data/sales.xlsx', sheet = '明細')\nmeasures: {}\n",
    );
    const p = await inspectData(SALES, probe, { rows: 0 });
    expect([p.source, p.rows, p.columns.map((c) => `${c.name} ${c.type}`), p.head]).toEqual([
      probe,
      6044,
      ["地域 VARCHAR", "日 VARCHAR"],
      [],
    ]);
    await expect(inspectData(SALES, "models/nothing.metrics.yaml")).rejects.toThrow(
      "指標ファイル models/nothing.metrics.yaml がありません",
    );
  });

  it("notices a title above an Excel table, and reads the sheet from a row with --range", async () => {
    const book = new Workbook();
    const sheet = book.sheet("記録");
    sheet.add("問い合わせ記録（2026年10月）");
    sheet.add("番号", "受付日", "件数");
    sheet.add("Q1", new Date("2026-10-01T00:00:00Z"), 3);
    sheet.add("Q2", new Date("2026-10-02T00:00:00Z"), 5);
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-inspect-"));
    writeFileSync(path.join(dir, "log.xlsx"), await book.toBytes());
    const r = await inspectData(dir, "log.xlsx");
    expect(r.columns.map((c) => `${c.name} ${c.type}`)).toEqual([
      "問い合わせ記録（2026年10月） VARCHAR",
      "column2 VARCHAR",
      "column3 VARCHAR",
    ]);
    expect(r.notes).toEqual([
      "見出しとして読んだ 1 行目は、3 列のうち 1 列にしか値がありません（ほかの列は column2… という名前になります）。" +
        "表の上の表題などの行なら、その下の見出しの行から読んでください: --range A2:C（指標ファイルでは read_xlsx('log.xlsx', sheet = '記録', range = 'A2:C')）",
    ]);
    expect(formatInspect(r)).toContain("\n⚠ 見出しとして読んだ 1 行目は");
    // The first rows show where the header is.
    expect(r.head[0]).toEqual({ "問い合わせ記録（2026年10月）": "番号", column2: "受付日", column3: "件数" });
    const fixed = await inspectData(dir, "log.xlsx", { range: "A2:C" });
    expect(fixed).toMatchObject({ range: "A2:C4", rows: 2, notes: [] });
    expect(fixed.columns.map((c) => `${c.name} ${c.type}`)).toEqual(["番号 VARCHAR", "受付日 DATE", "件数 BIGINT"]);
  });

  it("runs a SELECT over the project's data (--sql), and shows its rows", async () => {
    const sql = "SELECT 地域, SUM(金額) AS 売上 FROM read_xlsx('data/sales.xlsx', sheet = '明細') GROUP BY 1 ORDER BY 2 DESC";
    const r = await inspectData(SALES, { sql }, { rows: 2 });
    expect(r).toMatchObject({ source: "SQL", rows: 6, head: [{ 地域: "関東" }, { 地域: "近畿" }] });
    expect(Number(r.head[0]!.売上)).toBeGreaterThan(Number(r.head[1]!.売上));
    const text = formatInspect(r);
    expect(text).toMatch(/^SQL: 6 行、2 列\n/);
    expect(text).toContain("最初の 2 行（6 行のうち。--rows <数> で変えられます）:\n地域 | 売上\n関東 | ");
    // As in a model: the browser reads only files named in read_ functions.
    await expect(inspectData(SALES, { sql: "SELECT * FROM 'data/sales.csv'" })).rejects.toThrow("read_ の関数で読んでください");
  });
});
