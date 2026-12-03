import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { countViews, runCatalogCommand, scanAccessLogs, type Catalog } from "../src/index.js";
import { tempDir } from "./repo.js";

const IIS_FIELDS = "#Fields: date time s-ip cs-method cs-uri-stem cs-uri-query s-port cs-username c-ip cs(User-Agent) cs(Referer) sc-status sc-substatus sc-win32-status time-taken";
/** One line of IIS's default W3C fields. */
const iis = (time: string, stem: string, query: string, user: string, status: number) =>
  `${time} 10.0.0.1 GET ${stem} ${query} 443 ${user} 10.0.0.5 Mozilla/5.0+(Windows+NT+10.0) - ${status} 0 0 3`;
const view = (dashboard: string, via = "app", project = "examples%2Fsales") => `project=${project}&dashboard=${dashboard}&via=${via}`;

/** A catalog with only what counting reads: the projects' dashboards, their names before, and their sites. */
function catalogOf(projects: { path: string; site?: string; dashboards: (string | { name: string; before: string })[] }[]): Catalog {
  return {
    generatedAt: "2026-12-03T00:00:00.000Z",
    projects: projects.map((p) => ({
      path: p.path,
      open: p.site ? [{ label: "本番", url: p.site }] : [],
      dashboards: p.dashboards.map((d) =>
        typeof d === "string"
          ? { name: d, renamedFrom: [] }
          : { name: d.name, renamedFrom: [{ name: d.before, file: `${p.path ? `${p.path}/` : ""}dashboards/${d.before}.dash.json`, commit: 0 }] },
      ),
    })),
  } as unknown as Catalog;
}

const SALES = catalogOf([
  { path: "examples/sales", dashboards: ["sales", "月次", { name: "report", before: "old-report" }] },
  { path: "", site: "https://reports.corp.local/root/", dashboards: ["top"] },
]);

function logs(files: Record<string, string | Buffer>): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

describe("countViews from IIS's W3C logs", () => {
  const dir = logs({
    "W3SVC1/u_ex261201.log": [
      "#Software: Microsoft Internet Information Services 10.0",
      "#Version: 1.0",
      "#Date: 2026-12-01 00:00:00",
      IIS_FIELDS,
      iis("2026-12-01 01:00:00", "/sales/index.html", "-", "CORP\\yamada", 200),
      // Windows sign-in (NTLM): two 401s with no name first, then the answer
      iis("2026-12-01 01:00:01", "/sales/devbi-view.txt", view("sales"), "-", 401),
      iis("2026-12-01 01:00:01", "/sales/devbi-view.txt", view("sales"), "-", 401),
      // ARR adds its own parameters
      iis("2026-12-01 01:00:01", "/sales/devbi-view.txt", `${view("sales")}&X-ARR-CACHE-HIT=0&X-ARR-LOG-ID=1f2e`, "CORP\\yamada", 200),
      // the same person, the same dashboard, the same minute: once
      iis("2026-12-01 01:00:30", "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 200),
      // another minute, the name in another case: the same person
      iis("2026-12-01 01:02:00", "/sales/devbi-view.txt", view("sales"), "corp\\YAMADA", 304),
      // 2026-12-02 in Tokyo; a Japanese name
      iis("2026-12-01 16:00:00", "/sales/devbi-view.txt", view(encodeURIComponent("月次")), "CORP\\suzuki", 200),
      "this is not a log line",
    ].join("\r\n"),
    // The fields change in the file
    "W3SVC1/u_ex261202.log": [
      "#Fields: date time cs-method cs-uri-stem cs-uri-query cs-username sc-status",
      "2026-12-02 02:00:00 GET /sales/devbi-view.txt project=examples%2Fsales&dashboard=old-report&via=embed CORP\\suzuki 200",
      "2026-12-02 02:00:00 GET /sales/devbi-view.txt project=examples%2Fsales&dashboard=gone&via=app CORP\\suzuki 200",
      "2026-12-02 03:00:00 GET /old/devbi-view.txt project=examples%2Fsales&dashboard=sales&via=app CORP\\suzuki 404",
      "2026-12-02 03:00:01 GET /sales/devbi-view.txt - CORP\\suzuki 200",
      "2026-12-02 03:00:02 HEAD /sales/devbi-view.txt project=examples%2Fsales&dashboard=sales CORP\\suzuki 200",
    ].join("\n"),
  });

  it("counts each person's opening of each dashboard once a minute, by the days of a time zone", async () => {
    const v = await countViews(SALES, { accessLogs: [dir], timeZone: "Asia/Tokyo" });
    expect(v.files).toBe(2);
    expect(v.users).toBe(true);
    expect(v.from).toBe("2026-12-01T01:00:00.000Z");
    expect(v.to).toBe("2026-12-02T03:00:02.000Z");
    const sales = v.dashboards.find((d) => d.name === "sales")!;
    expect(sales.periods).toEqual({ "7": { views: 2, users: 1 }, "30": { views: 2, users: 1 }, "90": { views: 2, users: 1 } });
    expect(sales.days).toEqual([{ date: "2026-12-01", views: 2, users: 1 }]);
    expect(sales.via).toEqual({ app: 2 });
    expect(sales.last).toBe("2026-12-01T01:02:00.000Z");
    expect(v.dashboards.find((d) => d.name === "月次")!.days).toEqual([{ date: "2026-12-02", views: 1, users: 1 }]);
    // The name it had before
    expect(v.dashboards.find((d) => d.name === "report")).toMatchObject({ project: "examples/sales", periods: { "7": { views: 1, users: 1 } }, via: { embed: 1 } });
    expect(v.unknown).toEqual({ views: 1, top: [{ project: "examples/sales", dashboard: "gone", views: 1 }] });
    expect(v.total).toBe(5);
  });

  it("says what is missing for the counts, and what makes them partial", async () => {
    const v = await countViews(SALES, { accessLogs: [dir], timeZone: "Asia/Tokyo" });
    expect(v.problems).toEqual([expect.stringMatching(/^devbi-view\.txt がありません（この 7 日に 404 が 1 行。.*: \/old\/devbi-view\.txt$/)]);
    expect(v.notes).toEqual([
      "ログは 2026-12-01 からなので、90 日の数はそれより後の分だけです",
      expect.stringMatching(/^形のわからない行が 1 行ありました.*u_ex261201\.log$/),
      "devbi-view.txt の行のうち 1 行は、project と dashboard が読めないので数えていません",
    ]);
  });

  it("finds no names in a site anyone can open, and no dashboard without cs-uri-query", async () => {
    const anonymous = logs({ "u_ex261201.log": [IIS_FIELDS, iis("2026-12-01 01:00:00", "/sales/devbi-view.txt", view("sales"), "-", 200), iis("2026-12-01 01:00:10", "/sales/devbi-view.txt", view("sales"), "-", 200)].join("\n") });
    const a = await countViews(SALES, { accessLogs: [anonymous] });
    expect(a.users).toBe(false);
    // without names, each line is a view
    expect(a.dashboards[0]!.periods["7"]).toEqual({ views: 2 });
    expect(a.notes).toContain("ログに名前がないので、人数は数えられません（回数だけ）。サイトに匿名でも入れるときは、Windows 認証にすると数えられます");

    const noQuery = logs({ "u_ex261201.log": ["#Fields: date time cs-method cs-uri-stem sc-status", "2026-12-01 01:00:00 GET /sales/devbi-view.txt 200"].join("\n") });
    const q = await countViews(SALES, { accessLogs: [noQuery] });
    expect(q.problems).toEqual([expect.stringMatching(/^ログに cs-uri-query の項目がないので/)]);
    expect(q.total).toBe(0);
    // An FTP or SMTP log (or the days before the field was added) has no cs-uri-query either: not views, no problem
    const ftp = logs({
      "FTPSVC2/u_ex261201.log": ["#Fields: date time c-ip cs-username cs-method cs-uri-stem sc-status", "2026-12-01 01:00:00 10.0.0.5 CORP\\yamada RETR /a.txt 226"].join("\n"),
      "W3SVC1/u_ex261201.log": ["#Fields: date time cs-method cs-uri-stem sc-status", "2026-12-01 00:59:00 GET /sales/index.html 200", "#Fields: date time cs-method cs-uri-stem cs-uri-query sc-status", iis("2026-12-01 01:00:00", "/sales/devbi-view.txt", view("sales"), "-", 200).split(" ").filter((_, i) => [0, 1, 3, 4, 5, 11].includes(i)).join(" ")].join("\n"),
    });
    const f = await countViews(SALES, { accessLogs: [ftp] });
    expect(f.problems).toEqual([]);
    expect(f.total).toBe(1);
    // the view lines of the second #Fields: have no cs-username: counts only
    expect(f.notes).toContain(`ログに cs-username の項目がないので、人数は数えられません（回数だけ）: ${path.join(ftp, "W3SVC1", "u_ex261201.log")}`);
  });

  it("says when there are no logs, or no lines of the view file", async () => {
    // an empty file (logrotate has just emptied it) is a file read, with no lines
    const empty = await countViews(SALES, { accessLogs: [logs({ "access.log": "" })] });
    expect(empty).toMatchObject({ files: 1, problems: [] });
    expect(empty.notes).toContain("devbi-view.txt の行がありません（ダッシュボードを views: true でビルドしたか、このサーバーのログか確かめてください）");
    const none = await countViews(SALES, { accessLogs: [tempDir()] });
    expect(none.problems).toEqual(["アクセスログのファイルがありません（IIS は u_ex….log、nginx は access.log を探します）"]);
    const missing = await countViews(SALES, { accessLogs: [path.join(tempDir(), "nope")] });
    expect(missing.problems).toEqual([expect.stringMatching(/^アクセスログを読めませんでした: .*nope: ありません$/)]);
    const other = logs({ "u_ex261201.log": [IIS_FIELDS, iis("2026-12-01 01:00:00", "/sales/index.html", "-", "CORP\\yamada", 200)].join("\n") });
    expect((await countViews(SALES, { accessLogs: [other] })).notes).toContain(
      "devbi-view.txt の行がありません（ダッシュボードを views: true でビルドしたか、このサーバーのログか確かめてください）",
    );
    // A file last written more than 400 days before: not read (a server that keeps years of logs)
    const old = logs({ "u_ex250101.log": [IIS_FIELDS, iis("2025-01-01 01:00:00", "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 200)].join("\n") });
    const longAgo = new Date("2025-01-02T00:00:00Z");
    utimesSync(path.join(old, "u_ex250101.log"), longAgo, longAgo);
    const o = await countViews(SALES, { accessLogs: [old] });
    expect(o).toMatchObject({ files: 0, total: 0, problems: [] });
    expect(o.notes).toContain("400 日より前に書いたログの 1 ファイルは、読んでいません");
  });
});

describe("countViews from nginx's logs", () => {
  it("reads the combined shape, rotated and gzipped files, and the name where $remote_user is", async () => {
    // nginx writes the bytes of what is not ASCII as \xE5…: 山田
    const yamada = [..."山田"].flatMap((c) => [...Buffer.from(c)]).map((b) => `\\x${b.toString(16).toUpperCase()}`).join("");
    const line = (time: string, target: string, user: string, status: number) => `10.0.0.9 - ${user} [${time} +0900] "GET ${target} HTTP/1.1" ${status} 120 "-" "Mozilla/5.0"`;
    const dir = logs({
      "nginx/access.log.1": [
        line("02/Dec/2026:10:00:00", "/root/devbi-view.txt?project=.&dashboard=top&via=react", "-", 200),
        // another site with a project at its root too: not this one's (the config's site is /root/)
        line("02/Dec/2026:10:00:10", "/other/devbi-view.txt?project=.&dashboard=top&via=app", "-", 200),
      ].join("\n"),
      "nginx/access.log.2.gz": gzipSync(line("01/Dec/2026:09:00:00", "/root/devbi-view.txt?project=.&dashboard=top&via=app", yamada, 304)),
      "nginx/error.log.txt": "2026/12/01 09:00:00 [error] not an access log",
    });
    const v = await countViews(SALES, { accessLogs: [dir], timeZone: "Asia/Tokyo" });
    expect(v.files).toBe(2);
    expect(v.dashboards).toEqual([
      {
        project: "",
        name: "top",
        periods: { "7": { views: 2, users: 1 }, "30": { views: 2, users: 1 }, "90": { views: 2, users: 1 } },
        days: [
          { date: "2026-12-01", views: 1, users: 1 },
          { date: "2026-12-02", views: 1, users: 0 },
        ],
        via: { app: 1, react: 1 },
        last: "2026-12-02T01:00:00.000Z",
      },
    ]);
    expect(v.from).toBe("2026-12-01T00:00:00.000Z");
    expect(v.notes).toContain("設定の site と違う場所の devbi-view.txt の行（1 行）は、数えていません（同じ名前のほかのサイト）");
  });

  it("reads lines as they come, whatever their number", async () => {
    const lines: string[] = [];
    const scan = await scanAccessLogs([logs({ "a.log": [IIS_FIELDS, iis("2026-12-01 01:00:00", "/x/DEVBI-VIEW.TXT", view("sales"), "CORP\\a+b", 200)].join("\n") })], (l) => lines.push(`${l.project} ${l.dashboard} ${l.user} ${l.path}`));
    expect(scan.files).toHaveLength(1);
    // IIS writes a space as +
    expect(lines).toEqual(["examples/sales sales CORP\\a b /x/DEVBI-VIEW.TXT"]);
  });
});

describe("what the logs are let say", () => {
  // generatedAt is 2026-12-03T00:00:00Z
  it("says a 404 of the view file only for this repository's projects, lately, and while it is still missing", async () => {
    const dir = logs({
      "u_ex261202.log": [
        IIS_FIELDS,
        // still missing: a problem
        iis("2026-12-02 01:00:00", "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 404),
        // missing while it was copied, read after: none
        iis("2026-12-02 02:00:00", "/b/devbi-view.txt", view("sales"), "CORP\\yamada", 404),
        iis("2026-12-02 02:05:00", "/b/devbi-view.txt", view("sales"), "CORP\\yamada", 200),
        // another repository's project: none
        iis("2026-12-02 03:00:00", "/x/devbi-view.txt", "project=x&dashboard=y", "CORP\\yamada", 404),
        // a path with controls (a terminal's escapes, a line break, letters that turn text around): not shown at all
        iis("2026-12-02 04:00:00", "/x%1B]0;owned%07%1B[2K%0A問題%E2%80%AE/devbi-view.txt", view("sales"), "-", 404),
      ].join("\n"),
      // more than 7 days ago: none
      "u_ex261120.log": [IIS_FIELDS, iis("2026-11-20 01:00:00", "/old/devbi-view.txt", view("sales"), "CORP\\yamada", 404)].join("\n"),
    });
    const v = await countViews(SALES, { accessLogs: [dir] });
    expect(v.problems).toEqual(["devbi-view.txt がありません（この 7 日に 404 が 1 行。ビルドした dist/ を全部置いたか確かめてください）: /sales/devbi-view.txt"]);
    expect(v.notes).toContain("devbi-view.txt の行のうち 1 行は、project と dashboard が読めないので数えていません");
    expect(JSON.stringify(v)).not.toMatch(/owned/);
  });

  it("reads logrotate's names, not error logs, and keeps what a broken .gz had before it broke", async () => {
    const line = (time: string, dashboard: string) => `10.0.0.9 - - [${time} +0900] "GET /s/devbi-view.txt?project=examples%2Fsales&dashboard=${dashboard}&via=app HTTP/2.0" 200 1 "-" "M"`;
    const many = Array.from({ length: 3000 }, (_, i) => line(`01/Dec/2026:10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, "sales")).join("\n");
    const gz = gzipSync(many);
    const dir = logs({
      "nginx/access.log-20261202": line("02/Dec/2026:10:00:00", "sales"),
      "nginx/access.log-20261130.gz": gzipSync(line("30/Nov/2026:10:00:00", "sales")),
      "nginx/error.log": "2026/12/01 09:00:00 [error] 1#1: open() failed",
      "nginx/error.log-20261201.gz": gzipSync("2026/12/01 09:00:00 [error] 1#1: open() failed"),
      "broken/access.log.3.gz": gz.subarray(0, Math.floor(gz.length * 0.8)),
    });
    const v = await countViews(SALES, { accessLogs: [path.join(dir, "nginx")], timeZone: "Asia/Tokyo" });
    expect(v.files).toBe(2);
    expect(v).toMatchObject({ total: 2, problems: [], from: "2026-11-30T01:00:00.000Z" });
    expect(v.notes.join()).not.toMatch(/形のわからない行/);

    const b = await countViews(SALES, { accessLogs: [path.join(dir, "broken")], timeZone: "Asia/Tokyo" });
    expect(b.problems).toEqual([expect.stringMatching(/^アクセスログを読めませんでした: .*access\.log\.3\.gz: /)]);
    // read part way: a file read (its views are counted), and a problem
    expect(b.files).toBe(1);
    // the lines before it broke: counted, with the times they are between
    expect(b.total).toBeGreaterThan(0);
    expect(b.from).toBe("2026-12-01T01:00:00.000Z");
    expect(b.to).toBeDefined();
  });

  it("reads a file once, by its real place (a link beside it, the same folder given twice)", async () => {
    const dir = logs({ "W3SVC1/u_ex261202.log": [IIS_FIELDS, iis("2026-12-02 01:00:00", "/sales/devbi-view.txt", view("sales"), "-", 200)].join("\n") });
    symlinkSync(path.join(dir, "W3SVC1", "u_ex261202.log"), path.join(dir, "W3SVC1", "current.log"));
    const v = await countViews(SALES, { accessLogs: [dir, path.join(dir, "W3SVC1")] });
    expect(v).toMatchObject({ files: 1, total: 1 });
  });

  it("counts no line older than 400 days, keeps 10 names no dashboard has, and says which projects the logs have", async () => {
    const dir = logs({
      "u_ex261202.log": [
        IIS_FIELDS,
        iis("2025-10-01 01:00:00", "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 200),
        iis("2026-12-02 01:00:00", "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 200),
        ...Array.from({ length: 12 }, (_, i) => iis(`2026-12-02 02:${String(i).padStart(2, "0")}:00`, "/root/devbi-view.txt", `project=.&dashboard=gone-${String(i).padStart(2, "0")}&via=app`, "CORP\\yamada", 200)),
        iis("2026-12-02 03:00:00", "/root/devbi-view.txt", "project=.&dashboard=gone-11&via=app", "CORP\\suzuki", 200),
      ].join("\n"),
    });
    const v = await countViews(SALES, { accessLogs: [dir] });
    expect(v.dashboards.find((d) => d.name === "sales")!.days).toHaveLength(1);
    expect(v.unknown.views).toBe(13);
    expect(v.unknown.top).toHaveLength(10);
    expect(v.unknown.top[0]).toEqual({ project: "", dashboard: "gone-11", views: 2 });
    // the first line of each project (the 400-day-old line is not counted)
    expect(v.projects).toEqual([
      { project: "", views: 13, from: "2026-12-02T02:00:00.000Z" },
      { project: "examples/sales", views: 1, from: "2026-12-02T01:00:00.000Z" },
    ]);
    expect(v.today).toBe(new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.parse("2026-12-03T00:00:00Z")));
  });
});

describe("devbi-catalog --access-log", () => {
  it("puts the views into catalog.json and says how many", async () => {
    const dir = logs({ "u_ex261201.log": [IIS_FIELDS, iis(new Date().toISOString().slice(0, 19).replace("T", " "), "/sales/devbi-view.txt", view("sales"), "CORP\\yamada", 200)].join("\n") });
    let stdout = "";
    let stderr = "";
    const out = tempDir();
    const status = await runCatalogCommand(["--repo", path.resolve(import.meta.dirname, "../../.."), "--max-commits", "0", "--out", out, "--access-log", dir], {
      env: {},
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      page: async () => ({ script: "/* page */", style: "/* style */" }),
    });
    expect(status).toBe(0);
    expect(stdout).toMatch(/、閲覧 1（ログ 1 ファイル）、問題 0/);
    expect(stderr).toContain("閲覧数のメモ: ログは ");
    const catalog = JSON.parse((await import("node:fs")).readFileSync(path.join(out, "catalog.json"), "utf8")) as Catalog;
    expect(catalog.viewCounts?.dashboards).toEqual([expect.objectContaining({ project: "examples/sales", name: "sales", periods: expect.objectContaining({ "7": { views: 1, users: 1 } }) })]);
  });

  it("writes each problem as one line, whatever the text in it", async () => {
    let stderr = "";
    const out = tempDir();
    const status = await runCatalogCommand(["--repo", path.resolve(import.meta.dirname, "../../.."), "--max-commits", "0", "--out", out, "--access-log", path.join(tempDir(), "a\u001b[2K\nb")], {
      env: {},
      stdout: () => undefined,
      stderr: (t) => (stderr += t),
      page: async () => ({ script: "", style: "" }),
    });
    expect(status).toBe(0);
    expect(stderr).toMatch(/^閲覧数: アクセスログを読めませんでした: .*a\?\[2K\?b: ありません$/m);
    expect(stderr).not.toMatch(/\u001b/);
  });
});
