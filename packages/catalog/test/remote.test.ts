import { describe, expect, it } from "vitest";
import { buildCatalog, linkTo, parseRemote, placesOfDashboard, remoteLinks } from "../src/index.js";
import { commit, dash, repo, run, write } from "./repo.js";

describe("parseRemote (design 8.1)", () => {
  it.each([
    ["https://github.com/o/r.git", "github", "https://github.com/o/r"],
    ["https://github.com/o/r", "github", "https://github.com/o/r"],
    ["git@github.com:o/r.git", "github", "https://github.com/o/r"],
    ["ssh://git@github.com/o/r.git", "github", "https://github.com/o/r"],
    ["https://x-access-token:ghs_secret@github.com/o/r.git", "github", "https://github.com/o/r"],
    ["https://dev.azure.com/org/proj/_git/repo", "azure-devops", "https://dev.azure.com/org/proj/_git/repo"],
    ["https://org@dev.azure.com/org/proj/_git/repo", "azure-devops", "https://dev.azure.com/org/proj/_git/repo"],
    ["https://user:pat-secret@dev.azure.com/org/My%20Project/_git/repo", "azure-devops", "https://dev.azure.com/org/My%20Project/_git/repo"],
    ["git@ssh.dev.azure.com:v3/org/proj/repo", "azure-devops", "https://dev.azure.com/org/proj/_git/repo"],
    ["org@vs-ssh.visualstudio.com:v3/org/proj/repo", "azure-devops", "https://org.visualstudio.com/proj/_git/repo"],
    ["https://org.visualstudio.com/proj/_git/repo", "azure-devops", "https://org.visualstudio.com/proj/_git/repo"],
    ["https://org.visualstudio.com/DefaultCollection/proj/_git/repo", "azure-devops", "https://org.visualstudio.com/DefaultCollection/proj/_git/repo"],
    ["https://tfs.corp.local/tfs/DefaultCollection/proj/_git/repo", "azure-devops", "https://tfs.corp.local/tfs/DefaultCollection/proj/_git/repo"],
    ["http://tfs.corp.local:8080/tfs/DefaultCollection/proj/_git/repo", "azure-devops", "http://tfs.corp.local:8080/tfs/DefaultCollection/proj/_git/repo"],
    ["https://gitlab.com/g/p.git", "gitlab", "https://gitlab.com/g/p"],
    ["git@gitlab.com:g/sub/p.git", "gitlab", "https://gitlab.com/g/sub/p"],
    ["\\\\server\\git\\reports.git", "bare", undefined],
    ["C:\\git\\reports.git", "bare", undefined],
    ["C:/git/reports.git", "bare", undefined],
    ["/srv/git/reports.git", "bare", undefined],
    ["file:///srv/git/reports.git", "bare", undefined],
    ["ssh://server/srv/git/reports.git", "bare", undefined],
    ["user@server:/srv/git/reports.git", "bare", undefined],
    ["../reports.git", "bare", undefined],
    ["git@github.corp.local:o/r.git", "unknown", undefined],
    ["ssh://git@gitlab.corp.local:2222/g/p.git", "unknown", undefined],
    ["git@bitbucket.org:o/r.git", "unknown", undefined],
    ["https://github.corp.local/o/r.git", "unknown", undefined],
    ["https://gitlab.corp.local/g/p.git", "unknown", undefined],
    ["https://gitea.corp.local/o/r.git", "unknown", undefined],
  ])("%s → %s", (url, kind, web) => {
    expect(parseRemote(url)).toEqual(web ? { kind, web } : { kind });
  });

  it("never keeps a user name, a password or a token", () => {
    for (const url of ["https://user:tok3n@github.com/o/r.git", "https://user:tok3n@dev.azure.com/org/proj/_git/repo", "https://oauth2:tok3n@gitlab.com/g/p.git"]) {
      const r = parseRemote(url);
      expect(JSON.stringify([r, remoteLinks(r)])).not.toMatch(/tok3n|user|oauth2/);
    }
  });
});

describe("links (design 8.2)", () => {
  const values = { sha: "3f2a1c9d", path: "examples/売上/dashboards/a b.dash.json", branch: "feature/新しい", pr: 41 };
  it.each([
    ["github", "https://github.com/o/r", [
      "https://github.com/o/r/commit/3f2a1c9d",
      "https://github.com/o/r/blob/3f2a1c9d/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://github.com/o/r/tree/3f2a1c9d/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://github.com/o/r/blob/feature/%E6%96%B0%E3%81%97%E3%81%84/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://github.com/o/r/tree/feature/%E6%96%B0%E3%81%97%E3%81%84/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://github.com/o/r/pull/41",
    ]],
    ["azure-devops", "https://dev.azure.com/org/proj/_git/repo", [
      "https://dev.azure.com/org/proj/_git/repo/commit/3f2a1c9d",
      "https://dev.azure.com/org/proj/_git/repo?path=/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json&version=GC3f2a1c9d",
      "https://dev.azure.com/org/proj/_git/repo?path=/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json&version=GC3f2a1c9d",
      "https://dev.azure.com/org/proj/_git/repo?path=/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json&version=GBfeature/%E6%96%B0%E3%81%97%E3%81%84",
      "https://dev.azure.com/org/proj/_git/repo?path=/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json&version=GBfeature/%E6%96%B0%E3%81%97%E3%81%84",
      "https://dev.azure.com/org/proj/_git/repo/pullrequest/41",
    ]],
    ["gitlab", "https://gitlab.com/g/p", [
      "https://gitlab.com/g/p/-/commit/3f2a1c9d",
      "https://gitlab.com/g/p/-/blob/3f2a1c9d/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://gitlab.com/g/p/-/tree/3f2a1c9d/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://gitlab.com/g/p/-/blob/feature/%E6%96%B0%E3%81%97%E3%81%84/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://gitlab.com/g/p/-/tree/feature/%E6%96%B0%E3%81%97%E3%81%84/examples/%E5%A3%B2%E4%B8%8A/dashboards/a%20b.dash.json",
      "https://gitlab.com/g/p/-/merge_requests/41",
    ]],
  ] as const)("%s", (kind, web, expected) => {
    const links = remoteLinks({ kind, web });
    expect((["commit", "file", "folder", "branchFile", "branchFolder", "pr"] as const).map((k) => linkTo(links, k, values))).toEqual(expected);
  });

  it("never makes a link that a browser would run, whatever is put in a template", () => {
    const links = { folder: "{path}:alert(2)//{sha}", branchFile: "{branch}:alert(1)//{path}", pr: "{pr}" };
    expect(linkTo(links, "folder", { sha: "abc", path: "javascript" })).toBeUndefined();
    expect(linkTo(links, "branchFile", { branch: "javascript", path: "p/x" })).toBeUndefined();
    expect(linkTo(links, "folder", { sha: "abc", path: "reports" })).toBeUndefined();
    expect(linkTo(links, "branchFile", { branch: "main", path: "a" })).toBeUndefined();
    expect(linkTo(links, "pr", { pr: 41 })).toBe("41");
    expect(linkTo({ file: "../src/{sha}/{path}" }, "file", { sha: "abc", path: "a/b.sql" })).toBe("../src/abc/a/b.sql");
    expect(
      placesOfDashboard({ url: "{dashboard}:alert(document.domain)//", site: "../sales/" }, "javascript"),
    ).toEqual([{ label: "本番", url: "../sales/#/javascript" }]);
  });

  it("has no link without what it needs, and none for a remote with no web pages", () => {
    const links = remoteLinks({ kind: "github", web: "https://github.com/o/r" });
    expect(linkTo(links, "branchFile", { path: "a" })).toBeUndefined();
    expect(linkTo(links, "folder", { sha: "abc", path: "" })).toBe("https://github.com/o/r/tree/abc/");
    expect(linkTo(null, "commit", { sha: "abc" })).toBeUndefined();
    expect(remoteLinks({ kind: "bare" })).toBeUndefined();
    expect(remoteLinks({ kind: "unknown" })).toBeUndefined();
  });
});

describe("the catalog's remote and branch", () => {
  const files = { "p/dashboards/d.dash.json": dash({ title: "d", tiles: [] }) };

  it("links to origin's web pages, and to the config's links instead", async () => {
    const dir = repo(files);
    run(dir, "remote", "add", "origin", "https://ci:secret-token@dev.azure.com/org/proj/_git/reports");
    run(dir, "remote", "add", "mirror", "git@github.com:o/reports.git");
    const c = await buildCatalog({ repo: dir, env: {} });
    expect(c.repo.remote).toEqual({ name: "origin", kind: "azure-devops", web: "https://dev.azure.com/org/proj/_git/reports" });
    expect(c.repo.links?.pr).toBe("https://dev.azure.com/org/proj/_git/reports/pullrequest/{pr}");
    expect(JSON.stringify(c)).not.toContain("secret-token");
    const m = await buildCatalog({ repo: dir, env: {}, remote: "mirror" });
    expect(m.repo.links?.commit).toBe("https://github.com/o/reports/commit/{sha}");
    await expect(buildCatalog({ repo: dir, env: {}, remote: "nothing" })).rejects.toThrow("リモート nothing がありません");
    const none = await buildCatalog({ repo: dir, env: {}, config: { exclude: [], connections: {}, projects: new Map(), links: null } });
    expect(none.repo.links).toBeNull();
    const own = await buildCatalog({ repo: dir, env: {}, config: { exclude: [], connections: {}, projects: new Map(), links: { commit: "https://git.corp.local/r/commit/{sha}" } } });
    expect(own.repo.links).toEqual({ commit: "https://git.corp.local/r/commit/{sha}" });
  });

  it("names the branch from --branch, the ref, the CI, then HEAD", async () => {
    const dir = repo(files);
    run(dir, "checkout", "-q", "-b", "feature/日本語");
    write(dir, { "p/dashboards/e.dash.json": dash({ title: "e", tiles: [] }) });
    const sha = commit(dir, "ブランチ", "2026-11-02T10:00:00+09:00");
    expect((await buildCatalog({ repo: dir, env: {} })).repo.branch).toBe("feature/日本語");
    expect((await buildCatalog({ repo: dir, env: {}, branch: "release" })).repo.branch).toBe("release");
    expect((await buildCatalog({ repo: dir, env: {}, ref: "main" })).repo.branch).toBe("main");
    expect((await buildCatalog({ repo: dir, env: {}, ref: "refs/heads/main" })).repo.branch).toBe("main");
    run(dir, "update-ref", "refs/remotes/origin/main", "main");
    expect((await buildCatalog({ repo: dir, env: {}, ref: "origin/main" })).repo.branch).toBe("main");
    run(dir, "tag", "v1", "main");
    expect((await buildCatalog({ repo: dir, env: {}, ref: "v1" })).repo.branch).toBeUndefined();
    // CI checks out the commit itself (detached HEAD): the branch is in its variables
    run(dir, "checkout", "-q", "--detach", sha);
    expect((await buildCatalog({ repo: dir, env: {} })).repo.branch).toBeUndefined();
    expect((await buildCatalog({ repo: dir, env: { GITHUB_REF: "refs/heads/feature/x", GITHUB_REF_NAME: "feature/x" } })).repo.branch).toBe("feature/x");
    expect((await buildCatalog({ repo: dir, env: { GITHUB_REF: "refs/pull/41/merge", GITHUB_REF_NAME: "41/merge" } })).repo.branch).toBeUndefined();
    expect((await buildCatalog({ repo: dir, env: { BUILD_SOURCEBRANCH: "refs/heads/feature/y", BUILD_SOURCEBRANCHNAME: "y" } })).repo.branch).toBe("feature/y");
  });
});
