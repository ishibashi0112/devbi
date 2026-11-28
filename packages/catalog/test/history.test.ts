import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalog, gitStream, LogParser, parseLog, prOf, runCatalogCommand, type Catalog, type ProjectEntry } from "../src/index.js";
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

describe("gitStream", () => {
  it("hands the chunks over one at a time, in order, waiting for each promise", async () => {
    const { dir } = history();
    const events: string[] = [];
    let n = 0;
    const out: Buffer[] = [];
    await gitStream(dir, ["log", "-z", "--name-status", "--format=%H%x00%s%x00%b"], undefined, async (chunk) => {
      const i = n++;
      events.push(`start ${i}`);
      out.push(chunk);
      await new Promise((r) => setTimeout(r, 5));
      events.push(`end ${i}`);
    });
    events.push("done");
    expect(events).toEqual([...Array.from({ length: n }, (_, i) => [`start ${i}`, `end ${i}`]).flat(), "done"]);
    expect(Buffer.concat(out).toString("utf8")).toBe(run(dir, "log", "-z", "--name-status", "--format=%H%x00%s%x00%b"));

    // false: git is stopped, and nothing more comes
    let after = 0;
    await gitStream(dir, ["log", "--format=%H"], undefined, () => {
      after++;
      return false;
    });
    expect(after).toBe(1);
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
    expect(p.deleted).toEqual([{ name: "old", file: "dashboards/old.dash.json", path: "reports/sales/dashboards/old.dash.json", commit: 2, before: shas.rename }]);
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
      { name: "a", file: "dashboards/a.dash.json", path: "reports/dashboards/a.dash.json", commit: 0, before: c.commits[1]!.sha, movedTo: "hr/dashboards/a.dash.json" },
      { name: "gone", file: "dashboards/gone.dash.json", path: "old/sales/dashboards/gone.dash.json", commit: 2, before: c.commits[3]!.sha },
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
    expect(p.deleted).toEqual([{ name: "a", file: "dashboards/a.dash.json", path: "p/dashboards/a.dash.json", commit: 1, before: c.commits[2]!.sha }]);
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
    expect(c.problems).toEqual(["変更の履歴を読めませんでした（git が失敗しました）。履歴なしで作りました"]);
    expect([c.history, c.commits]).toEqual([{ max: 5000, unavailable: true }, []]);
    const p = project(c, "reports/sales");
    expect([p.history, p.owners, p.deleted, p.dashboards[0]!.history, p.metrics[0]!.lastCommit]).toEqual([[], [], [], [], undefined]);
    expect(JSON.stringify(c)).not.toContain("SECRET");
    expect(warned).toEqual([expect.stringContaining("fatal: could not fetch")]);
  });
});

describe("the history of changes, as git and the clone are", () => {
  it("reads the same whatever the config says, from a folder in the work tree too", async () => {
    const dir = repo({ "reports/sales/dashboards/a.dash.json": dash({ title: "a", tiles: [] }) }, "日本語の見出し");
    write(dir, { "reports/sales/dashboards/a.dash.json": dash({ title: "a2", tiles: [] }) });
    commit(dir, "二つめ", "2026-11-02T10:00:00+09:00");
    for (const [k, v] of [
      ["log.showRoot", "false"],
      ["i18n.logOutputEncoding", "Shift_JIS"],
      ["diff.relative", "true"],
      ["log.follow", "true"],
      ["diff.renames", "false"],
    ] as const) {
      run(dir, "config", k, v);
    }
    const c = await buildCatalog({ repo: path.join(dir, "reports"), env });
    expect(c.commits.map((x) => [x.subject, x.author, x.files.map((f) => `${f.status} ${f.path}`)])).toEqual([
      ["二つめ", "山田 太郎", ["M reports/sales/dashboards/a.dash.json"]],
      ["日本語の見出し", "山田 太郎", ["A reports/sales/dashboards/a.dash.json"]],
    ]);
    expect(project(c, "reports/sales").dashboards[0]!.added).toBe(1);
  });

  it("reads a bare repository's history", async () => {
    const { dir } = history();
    const bare = tempDir();
    execFileSync("git", ["clone", "-q", "--bare", `file://${dir}`, bare]);
    const c = await buildCatalog({ repo: bare, env, ref: "main" });
    expect(c.commits.length).toBe(6);
    expect(project(c, "reports/sales").dashboards[0]!.renamedFrom.map((r) => r.name)).toEqual(["sales-db"]);
  });

  it("is not a problem when a shallow clone has max commits", async () => {
    const { dir } = history();
    const clone = tempDir();
    execFileSync("git", ["clone", "-q", "--depth", "4", `file://${dir}`, clone]);
    // the data's and the metrics' commits, then the one where the clone stops: nothing is missing from two, and the
    // repository has older ones
    const c = await buildCatalog({ repo: clone, env, maxCommits: 2 });
    expect([c.history, c.commits.length, c.problems]).toEqual([{ max: 2, truncated: true }, 2, []]);
  });

  it.skipIf(process.platform === "win32")("makes the catalog without history with a Git older than 2.31", async () => {
    const { dir } = history();
    const bin = tempDir();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const fake = path.join(bin, "git");
    writeFileSync(fake, `#!/bin/sh\nif [ "$3" = version ]; then echo "git version 2.25.1"; exit 0; fi\nexec ${real} "$@"\n`);
    chmodSync(fake, 0o755);
    const saved = process.env.PATH;
    let c: Catalog;
    try {
      process.env.PATH = `${bin}${path.delimiter}${saved}`;
      c = await buildCatalog({ repo: dir, env });
    } finally {
      process.env.PATH = saved;
    }
    expect(c.problems).toEqual(["変更の履歴を読むには Git 2.31 以上が要ります（いまは 2.25）。履歴なしで作りました"]);
    expect([c.history, c.commits]).toEqual([{ max: 5000, unavailable: true }, []]);
  });
});

describe("the history of changes, as the files moved", () => {
  it("keeps a dashboard deleted as its project's folder moved", async () => {
    const dir = repo({
      "old/sales/dashboards/a.dash.json": dash({ title: "a", tiles: [] }),
      "old/sales/dashboards/gone.dash.json": dash({ title: "gone", tiles: [] }),
    });
    run(dir, "mv", "old/sales", "reports");
    run(dir, "rm", "-q", "-f", "reports/dashboards/gone.dash.json");
    commit(dir, "移して消す", "2026-11-02T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    expect(c.commits[0]!.files).toEqual([
      { project: "reports", status: "D", path: "old/sales/dashboards/gone.dash.json" },
      { project: "reports", status: "R", path: "reports/dashboards/a.dash.json", from: "old/sales/dashboards/a.dash.json" },
    ]);
    expect(project(c, "reports").deleted).toEqual([{ name: "gone", file: "dashboards/gone.dash.json", path: "old/sales/dashboards/gone.dash.json", commit: 0, before: c.commits[1]!.sha }]);
    expect(project(c, "reports").history).toEqual([0, 1]);
  });

  it("does not give a project the history of a folder that one dashboard moved out of", async () => {
    const dir = repo({
      "x/dashboards/a.dash.json": dash({ title: "a", tiles: [] }),
      "x/dashboards/c.dash.json": dash({ title: "c", tiles: [] }),
      "y/dashboards/b.dash.json": dash({ title: "b", tiles: [] }),
    });
    write(dir, { "x/dashboards/c.dash.json": dash({ title: "c2", tiles: [] }) });
    commit(dir, "x の c", "2026-11-02T10:00:00+09:00");
    run(dir, "mv", "x/dashboards/a.dash.json", "y/dashboards/a.dash.json");
    commit(dir, "a を y へ", "2026-11-03T10:00:00+09:00");
    run(dir, "rm", "-q", "-r", "x");
    commit(dir, "x を消す", "2026-11-04T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    const y = project(c, "y");
    // y: its own commits and its dashboard a's (under x), not x's c
    expect(subjects(c, y.history)).toEqual(["a を y へ", "最初のコミット"]);
    expect(y.deleted).toEqual([]);
    expect(c.commits.map((x) => x.subject)).toEqual(["a を y へ", "最初のコミット"]);
    expect(c.commits[1]!.files.map((f) => f.path)).toEqual(["x/dashboards/a.dash.json", "y/dashboards/b.dash.json"]);
  });

  it("follows a dashboard made outside the projects and moved into one", async () => {
    const dir = repo({ "drafts/sales.dash.json": dash({ title: "下書き", tiles: [] }), "p/dashboards/a.dash.json": dash({ title: "a", tiles: [] }) });
    write(dir, { "drafts/sales.dash.json": dash({ title: "下書き 2", tiles: [] }), "drafts/other.txt": "x\n" });
    commit(dir, "下書きを直す", "2026-11-02T10:00:00+09:00");
    run(dir, "mv", "drafts/sales.dash.json", "p/dashboards/sales.dash.json");
    commit(dir, "出す", "2026-11-03T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    expect(c.commits.map((x) => [x.subject, x.files.map((f) => `${f.project}: ${f.status} ${f.path}`)])).toEqual([
      ["出す", ["p: R p/dashboards/sales.dash.json"]],
      ["下書きを直す", ["p: M drafts/sales.dash.json"]],
      ["最初のコミット", ["p: A drafts/sales.dash.json", "p: A p/dashboards/a.dash.json"]],
    ]);
    const d = project(c, "p").dashboards.find((x) => x.name === "sales")!;
    expect([d.renamedFrom, d.added, d.history.length]).toEqual([[{ name: "sales", file: "drafts/sales.dash.json", commit: 0 }], 2, 3]);
  });

  it("leaves out of a dashboard's history what changed in the files it reads before it was made", async () => {
    const dir = repo({
      "p/dashboards/old.dash.json": dash({ title: "old", metrics: "m", tiles: [] }),
      "p/models/m.metrics.yaml": METRICS,
      "p/data/売上.csv": "地域,金額\n",
    });
    write(dir, { "p/models/m.metrics.yaml": METRICS.replace("label: 売上", "label: 売上2") });
    commit(dir, "指標", "2026-11-02T10:00:00+09:00");
    write(dir, { "p/dashboards/new.dash.json": dash({ title: "new", metrics: "m", tiles: [] }) });
    commit(dir, "足す", "2026-11-03T10:00:00+09:00");
    write(dir, { "p/data/売上.csv": "地域,金額\n東,1\n" });
    commit(dir, "データ", "2026-11-04T10:00:00+09:00");
    const c = await buildCatalog({ repo: dir, env });
    const by = (n: string) => project(c, "p").dashboards.find((d) => d.name === n)!;
    expect(by("new").history).toEqual([
      { commit: 0, own: false },
      { commit: 1, own: true },
    ]);
    expect(by("old").history.map((h) => [c.commits[h.commit]!.subject, h.own])).toEqual([
      ["データ", false],
      ["指標", false],
      ["最初のコミット", true],
    ]);
  });
});

describe("devbi-catalog and the history", () => {
  const opened: string[] = [];
  const runCli = async (cwd: string, ...args: string[]) => {
    let stdout = "";
    let stderr = "";
    const status = await runCatalogCommand(args, {
      cwd,
      env: {},
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      // The page's own script is tested in e2e/ (it is built by vite): here, only that the page is written.
      page: async () => ({ script: "/* page */", style: "/* style */" }),
      open: async (file) => void opened.push(file),
    });
    return { status, stdout, stderr };
  };

  it("takes --max-commits and --emails, and stops with --strict where a shallow clone's history stops", async () => {
    const { dir } = history();
    expect((await runCli(dir, "--json", "--max-commits", "x")).status).toBe(2);
    expect((await runCli(dir, "--json", "--max-commits", "-1")).status).toBe(2);
    const two = await runCli(dir, "--json", "--max-commits", "2", "--emails");
    expect(two.status).toBe(0);
    const c = JSON.parse(two.stdout) as Catalog;
    expect([c.history, c.commits[0]!.email]).toEqual([{ max: 2, truncated: true }, "yamada@example.com"]);
    const out = tempDir();
    expect((await runCli(dir, "--out", out, "--max-commits", "2")).stdout).toContain("変更 2（それより前は --max-commits で省きました）");

    const clone = tempDir();
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, clone]);
    const shallow = await runCli(clone, "--json", "--strict");
    expect(shallow.status).toBe(1);
    expect(shallow.stderr).toContain("変更の履歴が途中までです");
  });

  it("notes that a partial clone may be slow", async () => {
    const { dir } = history();
    run(dir, "config", "uploadpack.allowFilter", "true");
    const clone = tempDir();
    execFileSync("git", ["clone", "-q", "--bare", "--filter=blob:none", `file://${dir}`, clone]);
    const r = await runCli(clone, "--json");
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("ファイルの中身を後から取りに行く clone");
    expect((JSON.parse(r.stdout) as Catalog).commits.length).toBe(6);
  });
});
