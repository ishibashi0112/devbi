// Links to the remote's web pages (design 8): which kind of remote it is, from its URL, and the shape of its links.
// The remote's URL itself never goes into the catalog: in CI it may hold a token (https://user:token@…).
import { isSafeUrl } from "./url.js";

/** The kinds of remote DevBI makes links for. `bare`: a repository with no web pages (a folder, a share, ssh). */
export type RemoteKind = "github" | "azure-devops" | "gitlab" | "bare" | "unknown";

export interface Remote {
  kind: RemoteKind;
  /** The repository's web page (no user name, no password), for github, azure-devops and gitlab. */
  web?: string;
}

/**
 * How to link to the remote's pages: URLs with `{sha}` (a commit's full id), `{path}` (a file or folder, from the
 * repository's root), `{branch}` and `{pr}` in them. A link that is not here is not shown.
 */
export interface LinkTemplates {
  commit?: string;
  file?: string;
  folder?: string;
  /** A file as it is now on the branch (rather than in the commit the catalog was made from). */
  branchFile?: string;
  branchFolder?: string;
  pr?: string;
}

export const LINK_KINDS = ["commit", "file", "folder", "branchFile", "branchFolder", "pr"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** The placeholders each link must have (a link without them would point at the same page for everything). */
export const LINK_NEEDS: Record<LinkKind, readonly string[]> = {
  commit: ["{sha}"],
  file: ["{sha}", "{path}"],
  folder: ["{sha}", "{path}"],
  branchFile: ["{branch}", "{path}"],
  branchFolder: ["{branch}", "{path}"],
  pr: ["{pr}"],
};

/** `host[:port]` and the path of a URL-like remote (`https://…`, `ssh://…`, `git@host:path`), or undefined. */
function hostAndPath(url: string): { scheme: string; user: string; host: string; port: string; path: string } | undefined {
  // scp-like: git@github.com:o/r.git (no scheme, a colon before the first slash)
  const scp = /^(?:([^@/\\\s]+)@)?([^:/\\\s]+):(?!\/\/)(.+)$/.exec(url);
  if (scp && !/^[a-z]:[\\/]/i.test(url)) return { scheme: "ssh", user: scp[1] ?? "", host: scp[2]!.toLowerCase(), port: "", path: scp[3]!.replace(/^\/+/, "") };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (!["https", "http", "ssh", "git"].includes(scheme)) return undefined;
  return { scheme, user: u.username, host: u.hostname.toLowerCase(), port: u.port, path: u.pathname.replace(/^\/+/, "") };
}

const withoutGit = (p: string) => p.replace(/\/+$/, "").replace(/\.git$/, "");

/** A path part as a URL has it: encoded once (`My%20Project` stays so), never with `{` or a quote left in it. */
function urlPart(part: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(part));
  } catch {
    return encodeURIComponent(part);
  }
}

/** Which kind of remote a URL is, and its web page (design 8.1). Never returns the user name or the password. */
export function parseRemote(url: string): Remote {
  const u = hostAndPath(url.trim());
  if (!u) return { kind: "bare" };
  const segments = withoutGit(u.path).split("/").filter(Boolean).map(urlPart);
  const web = (host: string, p: string) => `https://${host}/${p}`;
  if (u.host === "github.com" && segments.length >= 2) return { kind: "github", web: web("github.com", segments.slice(0, 2).join("/")) };
  if (u.host === "gitlab.com" && segments.length >= 2) return { kind: "gitlab", web: web("gitlab.com", segments.join("/")) };
  if (u.host === "ssh.dev.azure.com" && segments[0] === "v3" && segments.length === 4) {
    const [, org, project, repo] = segments;
    return { kind: "azure-devops", web: web("dev.azure.com", `${org}/${project}/_git/${repo}`) };
  }
  if (u.host.endsWith(".visualstudio.com") && segments[0] === "v3" && segments.length === 4 && u.scheme === "ssh") {
    // vs-ssh.visualstudio.com:v3/org/project/repo (the old SSH address)
    const [, org, project, repo] = segments;
    return { kind: "azure-devops", web: web(`${org}.visualstudio.com`, `${project}/_git/${repo}`) };
  }
  const git = segments.indexOf("_git");
  if ((u.scheme === "https" || u.scheme === "http") && git > 0 && git === segments.length - 2) {
    // dev.azure.com/org/project/_git/repo, org.visualstudio.com/project/_git/repo, and Azure DevOps Server on a
    // company's own server (tfs.corp.local/tfs/DefaultCollection/project/_git/repo). Without `.git`, which it has not.
    const host = u.port ? `${u.host}:${u.port}` : u.host;
    return { kind: "azure-devops", web: `${u.scheme}://${host}/${segments.join("/")}` };
  }
  if (u.scheme === "https" || u.scheme === "http") return { kind: "unknown" };
  // SSH as the user `git` is how hosting services take pushes (GitHub Enterprise Server, a company's GitLab, Gitea,
  // Bitbucket): one with web pages DevBI does not know. Otherwise (ssh://server/srv/git/reports.git, a person's own
  // account, git://…): a bare repository on a server.
  return { kind: u.user === "git" || u.host === "github.com" || u.host === "gitlab.com" ? "unknown" : "bare" };
}

/** The links of a kind of remote (design 8.2), or undefined when DevBI does not know its pages. */
export function remoteLinks(remote: Remote): LinkTemplates | undefined {
  const w = remote.web;
  if (!w) return undefined;
  switch (remote.kind) {
    case "github":
      return {
        commit: `${w}/commit/{sha}`,
        file: `${w}/blob/{sha}/{path}`,
        folder: `${w}/tree/{sha}/{path}`,
        branchFile: `${w}/blob/{branch}/{path}`,
        branchFolder: `${w}/tree/{branch}/{path}`,
        pr: `${w}/pull/{pr}`,
      };
    case "azure-devops":
      return {
        commit: `${w}/commit/{sha}`,
        file: `${w}?path=/{path}&version=GC{sha}`,
        folder: `${w}?path=/{path}&version=GC{sha}`,
        branchFile: `${w}?path=/{path}&version=GB{branch}`,
        branchFolder: `${w}?path=/{path}&version=GB{branch}`,
        pr: `${w}/pullrequest/{pr}`,
      };
    case "gitlab":
      return {
        commit: `${w}/-/commit/{sha}`,
        file: `${w}/-/blob/{sha}/{path}`,
        folder: `${w}/-/tree/{sha}/{path}`,
        branchFile: `${w}/-/blob/{branch}/{path}`,
        branchFolder: `${w}/-/tree/{branch}/{path}`,
        pr: `${w}/-/merge_requests/{pr}`,
      };
    default:
      return undefined;
  }
}

/** Each `/`-separated part URL-encoded (日本語のファイル名), the slashes kept. */
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/**
 * A link of `links`, or undefined when there is no such link (or a value it needs is missing). `path`: from the
 * repository's root ("" for the root).
 */
export function linkTo(
  links: LinkTemplates | null | undefined,
  kind: LinkKind,
  values: { sha?: string; path?: string; branch?: string; pr?: number | string },
): string | undefined {
  const template = links?.[kind];
  if (!template) return undefined;
  let missing = false;
  const url = template.replace(/\{(sha|path|branch|pr)\}/g, (_, key: "sha" | "path" | "branch" | "pr") => {
    const v = values[key];
    if (v === undefined || (key !== "path" && v === "")) {
      missing = true;
      return "";
    }
    return key === "path" || key === "branch" ? encodePath(String(v)) : encodeURIComponent(String(v));
  });
  // Checked again with the values in it: `{branch}:…` with a branch named javascript would be a script.
  return missing || !isSafeUrl(url) ? undefined : url;
}
