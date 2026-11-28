import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalog, LogParser, parseLog, prOf, type Catalog, type ProjectEntry } from "../src/index.js";
import { commit, dash, merge, repo, run, tempDir, write } from "./repo.js";

const env = {};
const project = (c: Catalog, p: string): ProjectEntry => {
  const found = c.projects.find((x) => x.path === p);
  if (!found) throw new Error(`no project ${p}: ${c.projects.map((x) => x.path).join(", ")}`);
  return found;
};
/** The commits' subjects, by their places. */
const subjects = (c: Catalog, places: readonly number[]) => places.map((i) => c.commits[i]!.subject);

const METRICS = `label: 売上
model: SELECT * FROM read_csv('data/売上.csv')
dimensions:
  region: { column: 地域 }
measures:
  revenue: { sql: SUM(金額) }
`;
const SATO: [string, string] = ["佐藤 花子", "sato@example.com"];
const SUZUKI: [string, string] = ["鈴木 一郎", "suzuki@example.com"];
const GITHUB: [string, string] = ["GitHub", "noreply@github.com"];

describe("parseLog", () => {
  const out = [
    "\x1eaaa\0p1 p2\0" + "2026-11-02T10:00:00+09:00\0山田 太郎\0yamada@example.com\0GitHub\0noreply@github.com\0M\0本文\n\0",
    "\nR087\0a/old.dash.json\0a/new.dash.json\0M\0a/日本語 の\tファイル.csv\0",
    "\x1ebbb\0\0" + "2026-11-01T10:00:00+09:00\0A\0a@x\0A\0a@x\0空のコミット\0\0",
    "\x1eccc\0\0" + "2026-10-01T10:00:00+09:00\0A\0a@x\0A\0a@x\0最初\0\0\nA\0a/old.dash.json\0",
  ].join("");

  it("reads each commit's fields and files by their places", () => {
    const commits = parseLog(out);
    expect(commits).toEqual([
      {
        sha: "aaa",
        parent: "p1",
        date: "2026-11-02T10:00:00+09:00",
        author: "山田 太郎",
        authorEmail: "yamada@example.com",
        committer: "GitHub",
        committerEmail: "noreply@github.com",
        // a subject that looks like a status is still the subject
        subject: "M",
        body: "本文\n",
        files: [
          { status: "R", path: "a/new.dash.json", from: "a/old.dash.json" },
          { status: "M", path: "a/日本語 の\tファイル.csv" },
        ],
      },
      expect.objectContaining({ sha: "bbb", subject: "空のコミット", files: [] }),
      expect.objectContaining({ sha: "ccc", files: [{ status: "A", path: "a/old.dash.json" }] }),
    ]);
    expect(commits[1]!.parent).toBeUndefined();
  });

  it("gives the same commits however the output is cut into chunks (in the middle of a character too)", () => {
    const bytes = Buffer.from(out, "utf8");
    for (const size of [1, 2, 3, 7, 64]) {
      const p = new LogParser();
      const got = [];
      for (let at = 0; at < bytes.length; at += size) got.push(...p.push(bytes.subarray(at, at + size)));
      got.push(...p.end());
      expect(got).toEqual(parseLog(out));
    }
  });
});

describe("prOf", () => {
  it("finds the PR's number as GitHub, Azure DevOps and GitLab write it", () => {
    expect(prOf("ダッシュボードの名前を変える (#41)")).toBe(41);
    expect(prOf("Merge pull request #3 from someone/feature")).toBe(3);
    expect(prOf("Merged PR 123: 売上のダッシュボード")).toBe(123);
    expect(prOf("Merge branch 'feature' into 'main'", "売上\n\nSee merge request group/reports!12\n")).toBe(12);
    expect(prOf("#41 の続き")).toBeUndefined();
    expect(prOf("Fix (#41) in the middle")).toBeUndefined();
  });
});

/**
 * main: 2025-06 最初 → 2026-03 #3 (a merge commit: two commits on a branch) → 2026-06 名前を変える (#41, squash, committed
 * by GitHub) → 2026-07 古いのを消す (#42) → 2026-08 指標 → 2026-09 データ → 2026-10 README only.
 */
function history(): { dir: string; shas: Record<string, string> } {
  const dir = repo(
    {
      "reports/sales/dashboards/sales-db.dash.json": dash({ title: "売上", metrics: "sales", tiles: [] }),
      "reports/sales/dashboards/old.dash.json": dash({ title: "古い", tiles: [] }),
      "reports/sales/models/sales.metrics.yaml": METRICS,
      "reports/sales/data/売上.csv": "地域,金額\n東,1\n",
      "README.md": "x\n",
    },
    "最初のコミット",
    "2025-06-01T10:00:00+09:00",
  );
  const shas: Record<string, string> = { first: run(dir, "rev-parse", "HEAD").trim() };

  run(dir, "checkout", "-q", "-b", "feature");
  write(dir, { "reports/sales/dashboards/sales-db.dash.json": dash({ title: "売上（地域別）", metrics: "sales", tiles: [] }) });
  commit(dir, "見出しを変える", "2026-02-27T10:00:00+09:00", { author: SATO });
  write(dir, { "reports/sales/dashboards/sales-db/Chart.tsx": "export default function Chart() { return null; }\n" });
  commit(dir, "自作タイル", "2026-02-28T10:00:00+09:00", { author: SATO });
  run(dir, "checkout", "-q", "main");
  write(dir, { "README.md": "y\n" });
  commit(dir, "README だけ", "2026-02-28T12:00:00+09:00");
  shas.merge = merge(dir, "feature", "Merge pull request #3 from sato/feature", "2026-03-01T10:00:00+09:00", { author: SATO, committer: GITHUB });

  run(dir, "mv", "reports/sales/dashboards/sales-db.dash.json", "reports/sales/dashboards/sales-database.dash.json");
  run(dir, "mv", "reports/sales/dashboards/sales-db", "reports/sales/dashboards/sales-database");
  shas.rename = commit(dir, "ダッシュボードの名前を変える (#41)", "2026-06-01T10:00:00+09:00", { author: SUZUKI, committer: GITHUB });
  write(dir, { "reports/sales/dashboards/old.dash.json": null });
  shas.delete = commit(dir, "古いのを消す (#42)", "2026-07-01T10:00:00+09:00");
  write(dir, { "reports/sales/models/sales.metrics.yaml": METRICS.replace("label: 売上", "label: 売上（税込）") });
  shas.metrics = commit(dir, "指標の名前", "2026-08-01T10:00:00+09:00");
  write(dir, { "reports/sales/data/売上.csv": "地域,金額\n東,1\n西,2\n" });
  shas.data = commit(dir, "データを新しくする", "2026-09-01T10:00:00+09:00");
  write(dir, { "README.md": "z\n" });
  shas.readme = commit(dir, "README だけ", "2026-10-01T10:00:00+09:00");
  return { dir, shas };
}

describe("the history of changes", () => {
  it("reads main's merges and squashes, and shares them out to the project and its dashboards", async () => {
    const { dir, shas } = history();
    const c = await buildCatalog({ repo: dir, env });
    // main's first parents that change the project: not the branch's own commits, not the README's
    expect(c.commits.map((x) => x.subject)).toEqual(["データを新しくする", "指標の名前", "古いのを消す (#42)", "ダッシュボードの名前を変える (#41)", "Merge pull request #3 from sato/feature", "最初のコミット"]);
    expect(c.history).toEqual({ max: 5000 });
    expect(c.problems).toEqual([]);

    const [data, , del, rename, mergeCommit, first] = c.commits;
    expect(mergeCommit).toEqual({
      sha: shas.merge,
      date: "2026-03-01T10:00:00+09:00",
      author: "佐藤 花子",
      committer: "GitHub",
      subject: "Merge pull request #3 from sato/feature",
      pr: 3,
      // against the branch it went into: everything the PR changed
      files: [
        { project: "reports/sales", status: "M", path: "reports/sales/dashboards/sales-db.dash.json" },
        { project: "reports/sales", status: "A", path: "reports/sales/dashboards/sales-db/Chart.tsx" },
      ],
    });
    expect(rename).toMatchObject({ author: "鈴木 一郎", committer: "GitHub", pr: 41 });
    expect(rename!.files).toEqual([
      { project: "reports/sales", status: "R", path: "reports/sales/dashboards/sales-database.dash.json", from: "reports/sales/dashboards/sales-db.dash.json" },
      { project: "reports/sales", status: "R", path: "reports/sales/dashboards/sales-database/Chart.tsx", from: "reports/sales/dashboards/sales-db/Chart.tsx" },
    ]);
    // no addresses unless asked, and no body
    expect(JSON.stringify(c)).not.toMatch(/@example\.com|noreply@github/);
    expect(del).toMatchObject({ author: "山田 太郎", pr: 42 });
    expect(del!.committer).toBeUndefined();
    expect(data!.files).toEqual([{ project: "reports/sales", status: "M", path: "reports/sales/data/売上.csv" }]);
    expect(first!.files.map((f) => f.path)).toEqual([
      "reports/sales/dashboards/old.dash.json",
      "reports/sales/dashboards/sales-db.dash.json",
      "reports/sales/data/売上.csv",
      "reports/sales/models/sales.metrics.yaml",
    ]);

    const p = project(c, "reports/sales");
    expect(p.history).toEqual([0, 1, 2, 3, 4, 5]);
    // the year before the commit (2026-10-01): not the first commit (2025-06)
    expect(p.owners).toEqual([
      { name: "山田 太郎", commits: 3 },
      { name: "佐藤 花子", commits: 1 },
      { name: "鈴木 一郎", commits: 1 },
    ]);
    expect(p.deleted).toEqual([{ name: "old", file: "dashboards/old.dash.json", commit: 2, before: shas.rename }]);
    const d = p.dashboards[0]!;
    expect(d.name).toBe("sales-database");
    // its own files under its old name too; its metrics and data files (marked as not its own)
    expect(d.history).toEqual([
      { commit: 0, own: false },
      { commit: 1, own: false },
      { commit: 3, own: true },
      { commit: 4, own: true },
      { commit: 5, own: true },
    ]);
    expect(d.renamedFrom).toEqual([{ name: "sales-db", file: "reports/sales/dashboards/sales-db.dash.json", commit: 3 }]);
    expect(d.added).toBe(5);
    expect(subjects(c, [p.metrics[0]!.lastCommit!, p.data[0]!.lastCommit!])).toEqual(["指標の名前", "データを新しくする"]);
  });

  it("keeps the addresses with emails, and stops at max commits", async () => {
    const { dir } = history();
    const all = await buildCatalog({ repo: dir, env, emails: true });
    expect(all.commits[3]).toMatchObject({ author: "鈴木 一郎", email: "suzuki@example.com", committer: "GitHub", committerEmail: "noreply@github.com" });
    expect(all.commits[2]).toMatchObject({ email: "yamada@example.com" });
    expect(all.commits[2]!.committerEmail).toBeUndefined();

    const two = await buildCatalog({ repo: dir, env, maxCommits: 2 });
    expect(two.history).toEqual({ max: 2, truncated: true });
    expect(two.commits.map((x) => x.subject)).toEqual(["データを新しくする", "指標の名前"]);
    const p = project(two, "reports/sales");
    expect(p.history).toEqual([0, 1]);
    expect(p.deleted).toEqual([]);
    expect(p.dashboards[0]!.renamedFrom).toEqual([]);
    expect(p.dashboards[0]!.added).toBeUndefined();

    const none = await buildCatalog({ repo: dir, env, maxCommits: 0 });
    expect([none.history, none.commits, project(none, "reports/sales").history]).toEqual([{ max: 0 }, [], []]);
  });

  it("says when a shallow clone's history stops", async () => {
    const { dir } = history();
    const clone = tempDir();
    execFileSync("git", ["clone", "-q", "--depth", "3", `file://${dir}`, clone]);
    const c = await buildCatalog({ repo: clone, env });
    expect(c.history).toEqual({ max: 5000, shallow: true });
    expect(c.problems).toEqual([expect.stringContaining("変更の履歴が途中までです（浅い clone")]);
    // The clone has the README's commit, the data's and the metrics': the last one without its parent, so git would
    // say it added every file. It is left out.
    expect(c.commits.map((x) => x.subject)).toEqual(["データを新しくする"]);
    expect(c.commits[0]!.files).toEqual([{ project: "reports/sales", status: "M", path: "reports/sales/data/売上.csv" }]);
  });

  it("makes one person of two spellings with .mailmap", async () => {
    const dir = repo({ "p/dashboards/a.dash.json": dash({ title: "a", tiles: [] }) });
    write(dir, { "p/dashboards/b.dash.json": dash({ title: "b", tiles: [] }) });
    commit(dir, "b", "2026-11-02T10:00:00+09:00", { author: ["Taro Yamada", "taro@old.example.com"] });
    write(dir, { ".mailmap": "山田 太郎 <yamada@example.com> Taro Yamada <taro@old.example.com>\n" });
    commit(dir, "mailmap", "2026-11-03T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env, emails: true });
    expect(c.commits.map((x) => [x.subject, x.author, x.email])).toEqual([
      ["b", "山田 太郎", "yamada@example.com"],
      ["最初のコミット", "山田 太郎", "yamada@example.com"],
    ]);
    expect(project(c, "p").owners).toEqual([{ name: "山田 太郎", commits: 2 }]);
  });

  it("gives each file to its innermost project, and leaves out what exclude leaves out", async () => {
    const dir = repo({
      "a/dashboards/x.dash.json": dash({ title: "x", tiles: [] }),
      "a/e2e/rls/dashboards/y.dash.json": dash({ title: "y", tiles: [] }),
      "a/e2e/rls/api/q.sql": "SELECT 1\n",
      "template/dashboards/t.dash.json": dash({ title: "t", tiles: [] }),
    });
    write(dir, { "a/e2e/rls/api/q.sql": "SELECT 2\n", "template/dashboards/t.dash.json": dash({ title: "t2", tiles: [] }) });
    commit(dir, "SQL と雛形", "2026-11-02T10:00:00+09:00");
    write(dir, { "template/dashboards/t.dash.json": dash({ title: "t3", tiles: [] }) });
    commit(dir, "雛形だけ", "2026-11-03T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env, config: { exclude: ["template"], connections: {}, projects: new Map() } });
    expect(c.commits.map((x) => [x.subject, x.files.map((f) => `${f.project}: ${f.path}`)])).toEqual([
      ["SQL と雛形", ["a/e2e/rls: a/e2e/rls/api/q.sql"]],
      ["最初のコミット", ["a: a/dashboards/x.dash.json", "a/e2e/rls: a/e2e/rls/api/q.sql", "a/e2e/rls: a/e2e/rls/dashboards/y.dash.json"]],
    ]);
    expect([project(c, "a").history, project(c, "a/e2e/rls").history]).toEqual([[1], [0, 1]]);
    expect(project(c, "a/e2e/rls").datasets[0]!.lastCommit).toBe(0);
  });

  it("follows a project's folder when it moves, and a dashboard that moves to another project", async () => {
    const dir = repo({
      "old/sales/dashboards/a.dash.json": dash({ title: "a", tiles: [] }),
      "old/sales/dashboards/gone.dash.json": dash({ title: "gone", tiles: [] }),
      "hr/dashboards/h.dash.json": dash({ title: "h", tiles: [] }),
    });
    write(dir, { "old/sales/dashboards/gone.dash.json": null });
    commit(dir, "消す", "2026-11-02T10:00:00+09:00");
    run(dir, "mv", "old/sales", "reports");
    commit(dir, "フォルダを移す", "2026-11-03T10:00:00+09:00");
    run(dir, "mv", "reports/dashboards/a.dash.json", "hr/dashboards/a.dash.json");
    write(dir, { "reports/dashboards/b.dash.json": dash({ title: "b", tiles: [] }) });
    commit(dir, "人事へ", "2026-11-04T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    expect(c.commits.map((x) => x.subject)).toEqual(["人事へ", "フォルダを移す", "消す", "最初のコミット"]);
    expect(c.commits[0]!.files).toEqual([
      { project: "hr", status: "R", path: "hr/dashboards/a.dash.json", from: "reports/dashboards/a.dash.json", fromProject: "reports" },
      { project: "reports", status: "A", path: "reports/dashboards/b.dash.json" },
    ]);
    const reports = project(c, "reports");
    // before the move, old/sales was this project
    expect(reports.history).toEqual([0, 1, 2, 3]);
    expect(reports.deleted).toEqual([
      { name: "a", file: "dashboards/a.dash.json", commit: 0, before: c.commits[1]!.sha, movedTo: "hr/dashboards/a.dash.json" },
      { name: "gone", file: "dashboards/gone.dash.json", commit: 2, before: c.commits[3]!.sha },
    ]);
    expect(c.commits[2]!.files).toEqual([{ project: "reports", status: "D", path: "old/sales/dashboards/gone.dash.json" }]);
    const a = project(c, "hr").dashboards.find((d) => d.name === "a")!;
    expect(a.renamedFrom).toEqual([
      { name: "a", file: "reports/dashboards/a.dash.json", commit: 0 },
      { name: "a", file: "old/sales/dashboards/a.dash.json", commit: 1 },
    ]);
    expect(a.history).toEqual([0, 1, 3].map((commit) => ({ commit, own: true })));
    expect(a.added).toBe(3);
    // hr's history: its dashboards' files under their names before too
    expect(project(c, "hr").history).toEqual([0, 1, 3]);
  });

  it("does not give a dashboard made again the history of the one that was deleted", async () => {
    const dir = repo({ "p/dashboards/a.dash.json": dash({ title: "a", tiles: [] }), "p/dashboards/keep.dash.json": dash({ title: "k", tiles: [] }) });
    write(dir, { "p/dashboards/a.dash.json": null });
    commit(dir, "消す", "2026-11-02T10:00:00+09:00");
    write(dir, { "p/dashboards/a.dash.json": dash({ title: "新しい a", tiles: [] }) });
    commit(dir, "また作る", "2026-11-03T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    const p = project(c, "p");
    const a = p.dashboards.find((d) => d.name === "a")!;
    expect([a.history, a.added]).toEqual([[{ commit: 0, own: true }], 0]);
    expect(p.deleted).toEqual([{ name: "a", file: "dashboards/a.dash.json", commit: 1, before: c.commits[2]!.sha }]);
  });

  it.skipIf(process.platform === "win32")("makes the catalog without history when git log fails, without git's words in it", async () => {
    const { dir } = history();
    // a git that fails at log, as a partial clone does when it cannot fetch what a rename needs
    const bin = tempDir();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const fake = path.join(bin, "git");
    writeFileSync(fake, `#!/bin/sh\nif [ "$3" = log ]; then echo "fatal: could not fetch from https://x-access-token:ghs_SECRET@example.com/r.git" >&2; exit 128; fi\nexec ${real} "$@"\n`);
    chmodSync(fake, 0o755);
    const saved = process.env.PATH;
    const warned: string[] = [];
    let c: Catalog;
    try {
      process.env.PATH = `${bin}${path.delimiter}${saved}`;
      c = await buildCatalog({ repo: dir, env, warn: (m) => warned.push(m) });
    } finally {
      process.env.PATH = saved;
    }
    expect(c.problems).toEqual(["変更の履歴を読めませんでした（git log が失敗しました）。履歴なしで作りました"]);
    expect(c.commits).toEqual([]);
    const p = project(c, "reports/sales");
    expect([p.history, p.owners, p.deleted, p.dashboards[0]!.history, p.metrics[0]!.lastCommit]).toEqual([[], [], [], [], undefined]);
    expect(JSON.stringify(c)).not.toContain("SECRET");
    expect(warned).toEqual([expect.stringContaining("fatal: could not fetch")]);
  });
});
