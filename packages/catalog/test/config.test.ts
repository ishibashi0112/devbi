import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import { configJsonSchema, excluded, openFile, parseConfig, projectKey, runCatalogCommand } from "../src/index.js";
import { dash, repo, tempDir } from "./repo.js";


/** The example in design 11. */
const EXAMPLE = `# yaml-language-server: $schema=node_modules/@devbi/catalog/catalog.schema.json
title: 社内レポートの管理画面
exclude:
  - packages/create-devbi/template
links: auto
connections:
  DEVBI_DB: mssql
projects:
  examples/sales:
    title: 売上
    owner: 営業企画 山田
    site: https://reports.corp.local/sales/
  examples/sales/e2e/rls:
    title: 担当別の売上
    dashboards:
      my-sales: https://app.corp.local/my
  reports/hr:
    url:
      本番: https://app.corp.local/Reports/Hr.aspx?d={dashboard}
      検証: https://app-test.corp.local/Reports/Hr.aspx?d={dashboard}
views: ../catalog-views/views.json
`;

describe("devbi-catalog.yaml", () => {
  it("reads the design's example", () => {
    const c = parseConfig(EXAMPLE);
    expect(c.title).toBe("社内レポートの管理画面");
    expect(c.links).toBeUndefined();
    expect(c.connections).toEqual({ DEVBI_DB: "mssql" });
    expect([...c.projects.keys()]).toEqual(["examples/sales", "examples/sales/e2e/rls", "reports/hr"]);
    expect(c.views).toBe("../catalog-views/views.json");
    expect(parseConfig("").exclude).toEqual([]);
    expect(parseConfig("links: none\n").links).toBeNull();
  });

  it.each([
    ["links: { commit: 'javascript:alert(1)//{sha}' }", "links.commit: URL は https:// か http:// で始まるもの"],
    ["links: { commit: 'https://git/x' }", "links.commit: links.commit には {sha} を書いてください"],
    ["links: { file: 'https://git/{sha}' }", "links.file: links.file には {path} を書いてください"],
    ["links: { tree: 'https://git/{sha}' }", "links"],
    ["projects: { p: { site: 'JavaScript:alert(1)' } }", "projects.p.site: URL は"],
    ["projects: { p: { site: ' javascript:alert(1)' } }", "projects.p.site: URL は"],
    ["projects: { p: { site: \"java\\tscript:alert(1)\" } }", "projects.p.site: URL は"],
    ["projects: { p: { site: '//evil.example/' } }", "projects.p.site: URL は"],
    ["projects: { p: { site: 'data:text/html,x' } }", "projects.p.site: URL は"],
    ["projects: { p: { url: 'https://app/r' } }", "projects.p.url: url には {dashboard} を書いてください"],
    ["projects: { p: { url: { 本番: 'https://app/r' } } }", "projects.p.url"],
    ["projects: { p: { dashboards: { d: 'vbscript:x' } } }", "projects.p.dashboards.d: URL は"],
    ["projects: { p: { titel: x } }", "projects.p"],
    ["projects: { p: {}, ./p/: {} }", "projects../p/: 同じフォルダがほかの書き方でも書いてあります"],
    ["connections: { DEVBI_DB: oracle12 }", "connections.DEVBI_DB"],
    ["connections: { DB: mssql }", "接続先の変数の名前は DEVBI_DB か DEVBI_DB_<名前>（書き込み用は DEVBI_WRITE_DB か DEVBI_WRITE_DB_<名前>）です"],
    ["views: 'javascript:x'", "views: URL は"],
    ["tittle: x", "tittle"],
    ["title: [", "YAML として読めません"],
  ])("refuses %s", (text, message) => {
    expect(() => parseConfig(`${text}\n`)).toThrow(message);
  });

  it("takes relative places and http", () => {
    const c = parseConfig("projects: { '.': { site: ../sales/, url: 'http://app/r?d={dashboard}' } }\n");
    expect(c.projects.get("")).toEqual({ site: "../sales/", url: "http://app/r?d={dashboard}" });
  });

  it("matches exclude's * and ** against a folder and the folders it is in", () => {
    expect(projectKey("./a/b/")).toBe("a/b");
    expect(projectKey(".")).toBe("");
    expect(excluded("packages/create-devbi/template", ["packages/create-devbi/template"])).toBe(true);
    expect(excluded("packages/create-devbi/template", ["packages/*/template"])).toBe(true);
    expect(excluded("packages/create-devbi/template", ["**/template"])).toBe(true);
    expect(excluded("template", ["**/template"])).toBe(true);
    expect(excluded("a/test/fixtures/p", ["**/test"])).toBe(true);
    expect(excluded("a/testing/p", ["**/test"])).toBe(false);
    expect(excluded("examples/sales/e2e/rls", ["examples/sales"])).toBe(true);
    expect(excluded("examples/sales2", ["examples/sales"])).toBe(false);
    expect(excluded("x.y/p", ["x?y"])).toBe(true);
    expect(excluded("xzy/p", ["x.y"])).toBe(false);
  });

  it("has a JSON Schema that editors read, and that agrees with the checks", async () => {
    const schema = configJsonSchema();
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot("../catalog.schema.json");
    const validate = new Ajv({ strict: false }).compile(schema);
    const { parse } = await import("yaml");
    expect(validate(parse(EXAMPLE))).toBe(true);
    expect(validate(parse("projects: { p: { site: 'javascript:alert(1)' } }"))).toBe(false);
    expect(validate(parse("projects: { p: { site: 'JavaScript:alert(1)' } }"))).toBe(false);
    expect(validate(parse("projects: { p: { site: 'HTTPS://reports/' } }"))).toBe(true);
    expect(validate(parse("projects: { p: { url: 'https://app/r' } }"))).toBe(false);
    expect(validate(parse("links: { commit: 'https://git/x' }"))).toBe(false);
  });
});

describe("devbi-catalog", () => {
  const opened: string[] = [];
  let fail = false;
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
      open: async (file) => {
        if (fail) throw new Error("no browser");
        opened.push(file);
      },
    });
    return { status, stdout, stderr };
  };

  it("writes catalog.json, prints it with --json, and stops with --strict on a problem", async () => {
    const dir = repo({
      "p/dashboards/ok.dash.json": dash({ title: "ok", tiles: [] }),
      "p/dashboards/bad.dash.json": "{",
    });
    const out = tempDir();
    const r = await runCli(dir, "--out", out);
    expect(r.stderr).toContain("p/dashboards/bad.dash.json: ");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("プロジェクト 1、ダッシュボード 2、変更 1、問題 1（main の ");
    expect(r.stdout).toContain(`${path.join(out, "index.html")}: `);
    const written = JSON.parse(readFileSync(path.join(out, "catalog.json"), "utf8"));
    expect(written.projects[0].path).toBe("p");
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    expect(html).toContain("<script>/* page */</script>");
    expect(JSON.parse(/<script type="application\/json" id="devbi-catalog">(.*?)<\/script>/s.exec(html)![1]!)).toEqual(written);
    expect(opened).toEqual([]);
    expect((await runCli(dir, "--out", out, "--open")).status).toBe(0);
    expect(opened).toEqual([path.join(out, "index.html")]);
    fail = true;
    const no = await runCli(dir, "--out", out, "--open");
    expect([no.status, no.stderr]).toEqual([0, expect.stringContaining(`ブラウザで開けませんでした。${path.join(out, "index.html")} を開いてください`)]);
    fail = false;

    const json = await runCli(dir, "--json", "--no-sql");
    expect(JSON.parse(json.stdout).repo.commit).toBe(written.repo.commit);
    expect((await runCli(dir, "--json", "--strict")).status).toBe(1);
  });

  it.skipIf(process.platform !== "linux")("opens a file with xdg-open, and fails when it fails at once or is not there", async () => {
    const bin = tempDir();
    const saved = process.env.PATH;
    const opener = (code: number) => {
      writeFileSync(path.join(bin, "xdg-open"), `#!/bin/sh\necho "$1" > "${bin}/opened"\nexit ${code}\n`, { mode: 0o755 });
    };
    try {
      process.env.PATH = `${bin}${path.delimiter}${saved}`;
      opener(0);
      await expect(openFile("/a b/index.html")).resolves.toBeUndefined();
      expect(readFileSync(path.join(bin, "opened"), "utf8")).toBe("/a b/index.html\n");
      opener(3);
      await expect(openFile("/x/index.html")).rejects.toThrow("終了コード 3");
      process.env.PATH = bin;
      rmSync(path.join(bin, "xdg-open"));
      await expect(openFile("/x/index.html")).rejects.toThrow();
    } finally {
      process.env.PATH = saved;
    }
  });

  it("says what is wrong with the arguments, the repository and the config", async () => {
    const dir = repo({ "p/dashboards/ok.dash.json": dash({ title: "ok", tiles: [] }) });
    expect((await runCli(dir, "--nothing")).status).toBe(2);
    expect((await runCli(dir, "--json", "--open")).stderr).toContain("--open と --json は一緒に使えません");
    expect((await runCli(dir, "--remote=--upload-pack=x")).status).toBe(2);
    const r = await runCli(dir, "--ref", "nothing", "--json");
    expect([r.status, r.stderr]).toEqual([2, expect.stringContaining("nothing というコミットがありません")]);
    const notRepo = tempDir();
    mkdirSync(path.join(notRepo, "x"));
    const n = await runCli(path.join(notRepo, "x"), "--json");
    expect([n.status, n.stderr]).toEqual([2, expect.stringContaining("not a git repository")]);
    const config = path.join(tempDir(), "c.yaml");
    const gone = await runCli(dir, "--json", "--config", "no-such.yaml");
    expect([gone.status, gone.stderr]).toEqual([2, expect.stringMatching(/no-such\.yaml: 読めません: ENOENT/)]);
    writeFileSync(config, 'views: "javascript:x"\n');
    const c = await runCli(dir, "--json", "--config", config);
    expect([c.status, c.stderr]).toEqual([2, expect.stringContaining("views: URL は")]);
  });
});
