import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { rowLevelMode } from "../src/handler.js";
import { folderSource, readProjectFiles, rowLevelModeOf, type ProjectSource } from "../src/project.js";

/**
 * A project held in memory, as devbi-catalog gives one from a commit: paths with "/", folders from the files. A class,
 * as a git source would be: its methods need their `this`.
 */
class MemorySource implements ProjectSource {
  private readonly folders = new Set<string>();
  constructor(private readonly files: Record<string, string>) {
    for (const f of Object.keys(files)) for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) this.folders.add(f.slice(0, i));
  }
  exists(file: string): boolean {
    const p = path.posix.normalize(file);
    return Object.hasOwn(this.files, p) || this.folders.has(p);
  }
  list(folder: string): string[] {
    return [...new Set(Object.keys(this.files).filter((f) => f.startsWith(`${folder}/`)).map((f) => f.slice(folder.length + 1).split("/")[0]!))];
  }
  async read(file: string): Promise<string> {
    if (!Object.hasOwn(this.files, file)) throw new Error(`no ${file}`);
    return this.files[file]!;
  }
}
const memorySource = (files: Record<string, string>) => new MemorySource(files);

const tile = (id: string, extra: object) => ({ id, x: 0, y: 0, w: 6, h: 3, ...extra });
const files: Record<string, string> = {
  "models/sales.metrics.yaml": "model: SELECT * FROM read_xlsx('data/sales.xlsx')\nmeasures:\n  revenue: SUM(amount)\n",
  "models/lost.metrics.yaml": "model: SELECT * FROM read_csv('data/lost.csv')\nmeasures:\n  n: COUNT(*)\n",
  "models/bad.metrics.yaml": "measures: [\n",
  "data/sales.xlsx": "xlsx",
  "api/lines.sql": "-- param: from date\n-- key: no\nSELECT no FROM t WHERE d >= :from",
  "api/broken.sql": "UPDATE t SET a = 1",
  "dashboards/sales.dash.json": JSON.stringify({ title: "売上", metrics: "sales", tiles: [tile("k", { type: "kpi", query: { measures: ["revenue"] } })] }),
  "dashboards/report.dash.json": JSON.stringify({ title: "明細", tiles: [tile("t", { type: "table", query: { dataset: "broken" } })] }),
  "dashboards/custom.dash.json": JSON.stringify({ title: "自作", tiles: [tile("c", { component: "./custom/Gone.tsx" })] }),
  "dashboards/syntax.dash.json": "{",
  "dashboards/custom/Here.tsx": "export default () => null;",
};

describe("readProjectFiles", () => {
  it("reads every file, never throws, and gives each file its own problems", async () => {
    const read = await readProjectFiles(memorySource(files), {});
    expect(Object.keys(read.metrics).sort()).toEqual(["bad", "lost", "sales"]);
    expect(read.metrics.sales).toMatchObject({ file: "models/sales.metrics.yaml", data: ["data/sales.xlsx"], problems: [] });
    expect(read.metrics.sales!.view?.measures).toHaveProperty("revenue");
    expect(read.metrics.lost!.problems).toEqual(["models/lost.metrics.yaml: データファイル data/lost.csv がありません"]);
    // Kept apart too (devbi-catalog shows a file that is not committed as such, not as a problem)
    expect(read.metrics.lost!.missing).toEqual([{ file: "data/lost.csv", problem: read.metrics.lost!.problems[0] }]);
    expect(read.metrics.sales!.missing).toEqual([]);
    expect(read.metrics.lost!.view).toBeDefined();
    expect(read.metrics.bad!.spec).toBeUndefined();
    expect(read.metrics.bad!.problems).toHaveLength(1);
    expect(read.data).toEqual(["data/sales.xlsx"]);

    expect(read.dashboards.sales).toMatchObject({ file: "dashboards/sales.dash.json", problems: [] });
    expect(read.dashboards.sales!.dashboard?.title).toBe("売上");
    // A dataset that does not parse: that file's own message, for the dashboard that reads it.
    expect(read.dashboards.report!.problems).toEqual([expect.stringMatching(/^dashboards\/report\.dash\.json: タイル t: api\/broken\.sql: SELECT か WITH で始まる文だけ使えます/)]);
    expect(read.dashboards.report!.dashboard).toBeDefined();
    expect(read.dashboards.custom!.problems).toEqual(["dashboards/custom.dash.json: タイル c のファイル ./custom/Gone.tsx がありません"]);
    expect(read.dashboards.syntax!.spec).toBeUndefined();
    expect(read.dashboards.syntax!.dashboard).toBeUndefined();
    expect(read.dashboards.syntax!.problems).toHaveLength(1);

    expect(read.datasets.datasets).toEqual({ lines: { parameters: [{ name: "from", type: "date" }], key: ["no"] } });
    expect(Object.keys(read.datasets.errors)).toEqual(["broken"]);
    // All of them: the metrics files first, then the dashboards, each in name order.
    expect(read.problems).toEqual([
      ...read.metrics.bad!.problems,
      ...read.metrics.lost!.problems,
      ...read.dashboards.custom!.problems,
      ...read.dashboards.report!.problems,
      ...read.dashboards.syntax!.problems,
    ]);
  });

  it("reads a folder the same as the same files in memory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-project-files-"));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    const fromFolder = await readProjectFiles(folderSource(dir), {});
    const fromMemory = await readProjectFiles(memorySource(files), {});
    expect(fromFolder.problems).toEqual(fromMemory.problems);
    expect(JSON.stringify(fromFolder)).toBe(JSON.stringify(fromMemory));
  });

  it("keeps a file named __proto__ as a name like any other", async () => {
    const read = await readProjectFiles(memorySource({ "dashboards/__proto__.dash.json": "{" }), {});
    expect(Object.keys(read.dashboards)).toEqual(["__proto__"]);
    expect(read.dashboards["__proto__"]!.file).toBe("dashboards/__proto__.dash.json");
    expect(read.problems).toHaveLength(1);
  });

  it("is empty for an empty project", async () => {
    const read = await readProjectFiles(memorySource({}), {});
    expect(read).toEqual({ metrics: {}, dashboards: {}, datasets: { datasets: {}, errors: {} }, data: [], problems: [] });
  });
});

describe("rowLevelModeOf", () => {
  const cases: [string, Record<string, string>, { on: boolean; why?: string }][] = [
    ["no SQL", {}, { on: false }],
    ["SQL that filters nothing", { "api/a.sql": "SELECT 1 AS x" }, { on: false }],
    ["an access/ folder", { "access/user.sql": "SELECT 1", "api/a.sql": "SELECT 1 AS x" }, { on: true, why: "access/ フォルダがあるため" }],
    ["a :user. attribute", { "api/a.sql": "SELECT 1 AS x", "api/b.sql": "SELECT * FROM t WHERE r = :user.region" }, { on: true, why: "api/b.sql に :user. があるため" }],
    ["a roles: line", { "api/a.sql": "-- roles: 経理\nSELECT 1 AS x" }, { on: true, why: "api/a.sql に -- roles: があるため" }],
    ["a comment that only says Access", { "api/a.sql": "-- Access log\nSELECT 1 AS x" }, { on: false }],
  ];
  it.each(cases)("%s: the same from a folder (rowLevelMode) and from memory", async (_, project, mode) => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-row-level-"));
    for (const [file, text] of Object.entries(project)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    expect(await rowLevelModeOf(memorySource(project))).toEqual(mode);
    expect(await rowLevelMode(dir)).toEqual(mode);
    expect(await rowLevelMode(dir, { requireUser: true })).toEqual({ on: true, why: "ホストの設定 requireUser" });
  });

  it("is on when a SQL file cannot be read", async () => {
    const source = memorySource({ "api/a.sql": "SELECT 1" });
    source.read = () => Promise.reject(new Error("no"));
    expect(await rowLevelModeOf(source)).toEqual({ on: true, why: "api/a.sql を読めないため" });
  });
});
