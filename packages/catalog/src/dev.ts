// 6.3 直すとき: how to open a project on its dev server (to change it with the GUI editor), from the Vite config that
// points `devbi({ dir })` at its folder. The config is read as text, never run (it is the repository's code): only
// what is written out plainly is understood (a string for `dir` and `root`, `path.resolve(import.meta.dirname, "..")`
// for `root`, a number for the port). Anything else, and there are no steps but the usual ones.
import { isFile, joinPath, type GitTree } from "./git.js";
import type { DevServerEntry } from "./types.js";

const EXTENSIONS = ["js", "mjs", "ts", "cjs", "mts", "cts"];
/** `vite.config.ts`, `e2e/rls.vite.config.ts`. */
const CONFIG = new RegExp(`^(?:[^/]+\\.)?vite\\.config\\.(?:${EXTENSIONS.join("|")})$`);
/** The name Vite looks for when no --config is given. */
const isDefault = (name: string) => /^vite\.config\.[a-z]+$/.test(name);

const folderOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const upward = (folder: string): string[] => {
  const out = [folder];
  while (folder) out.push((folder = folderOf(folder)));
  return out;
};
const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
/** From `from` to `to` (both from the repository's root). */
function relative(from: string, to: string): string {
  const a = from ? from.split("/") : [];
  const b = to ? to.split("/") : [];
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/") || ".";
}

/** A string literal at the start ("…", '…', or `…` with no ${…}): its text, or undefined (also for one with a \). */
const STRING = /^(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/;
const stringAt = (text: string): string | undefined => {
  const m = STRING.exec(text);
  const value = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
  return value === undefined || value.includes("\\") ? undefined : value;
};

/** The text without its comments (strings kept as they are: "http://…" is not a comment). */
function withoutComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const m = STRING.exec(text.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length - 1;
        continue;
      }
    } else if (ch === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end - 1;
      continue;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * What the object (text that starts with its `{`) sets `key` to: the text after `key:`, for its own key only (not one
 * of an object inside it: `hmr: { port }` is not the server's port). `{ key }` (a variable of that name) is "", which is
 * not something written out. Undefined when it does not set it.
 */
function ownValue(object: string, key: string): string | undefined {
  if (!object.startsWith("{")) return undefined;
  const at = new RegExp(`^${key}\\s*(?::\\s*|(?=[,}]))`);
  let depth = 0;
  for (let i = 0; i < object.length; i++) {
    const ch = object[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const m = STRING.exec(object.slice(i));
      if (m) i += m[0].length - 1;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") {
      if (--depth === 0) return undefined;
    } else if (depth === 1 && /[{,\s]/.test(object[i - 1]!)) {
      const m = at.exec(object.slice(i));
      if (m) return m[0].trimEnd().endsWith(":") ? object.slice(i + m[0].length) : "";
    }
  }
  return undefined;
}

/**
 * Where a `root:` value points: a folder from the repository's root, `cwd` + a string, or the config's folder +
 * `path.resolve(import.meta.dirname, "…")` (or `__dirname`, `fileURLToPath(new URL("…", import.meta.url))`).
 * Undefined when it is not one of these.
 */
function rootOf(value: string, cwd: string, configFolder: string): string | undefined {
  const literal = stringAt(value);
  if (literal !== undefined) return joinPath(cwd, literal);
  const here = /^(?:path\.)?(?:resolve|join)\(\s*(?:import\.meta\.dirname|__dirname)\s*(?:,\s*(["'])([^"'\\]*)\1\s*)?\)/.exec(value);
  if (here) return joinPath(configFolder, here[2] ?? ".");
  const url = /^fileURLToPath\(\s*new URL\(\s*(["'])([^"'\\]*)\1\s*,\s*import\.meta\.url\s*\)\s*\)/.exec(value);
  if (url) return joinPath(configFolder, url[2]!);
  if (/^(?:import\.meta\.dirname|__dirname)\s*[,}]/.test(value)) return configFolder;
  return undefined;
}

/** The config's options object (from its `{`): `defineConfig({ … })` or `export default { … }`. */
function optionsOf(text: string): string | undefined {
  const define = /\bdefineConfig\s*\(\s*(?=\{)/.exec(text) ?? /\bexport\s+default\s+(?=\{)/.exec(text);
  return define ? text.slice(define.index + define[0].length) : undefined;
}

/** The project folder the config's devbi() opens (from the repository's root), and the config's options. */
function projectOfConfig(text: string, file: string, cwd: string): { project: string; options: string } | undefined {
  const plugin = /import\s+(\w+)\s+from\s*["']@devbi\/vite["']/.exec(text)?.[1] ?? "devbi";
  const call = new RegExp(`\\b${plugin}\\s*\\(\\s*`).exec(text);
  const options = optionsOf(text);
  if (!call || options === undefined) return undefined;
  // devbi() (dir: the project's folder, "." when not given) or devbi({ … }); not devbi(options), a variable.
  const args = text.slice(call.index + call[0].length);
  const dirValue = args.startsWith(")") ? undefined : ownValue(args, "dir");
  if (!args.startsWith(")") && !args.startsWith("{")) return undefined;
  const dir = dirValue === undefined ? "." : stringAt(dirValue);
  const rootValue = ownValue(options, "root");
  const root = rootValue === undefined ? cwd : rootOf(rootValue, cwd, folderOf(file));
  const project = root === undefined || dir === undefined ? undefined : joinPath(root, dir);
  return project === undefined ? undefined : { project, options };
}

/** The package manager the folder's (or a folder above's) lock file says. */
function managerOf(tree: GitTree, folder: string): "pnpm" | "yarn" | "bun" | "npm" {
  for (const dir of upward(folder)) {
    const has = (name: string) => tree.files.has(inFolder(dir, name));
    if (has("pnpm-lock.yaml")) return "pnpm";
    if (has("yarn.lock")) return "yarn";
    if (has("bun.lockb") || has("bun.lock")) return "bun";
    if (has("package-lock.json")) return "npm";
  }
  return "npm";
}

const RUN = { pnpm: "pnpm run", yarn: "yarn", bun: "bun run", npm: "npm run" } as const;
const EXEC = { pnpm: "pnpm exec vite", yarn: "yarn vite", bun: "bunx vite", npm: "npx vite" } as const;

/** package.json's scripts in `folder`, or none. */
async function scriptsOf(tree: GitTree, folder: string): Promise<Record<string, string>> {
  const file = inFolder(folder, "package.json");
  const e = tree.files.get(file);
  if (!e || !isFile(e)) return {};
  try {
    const scripts = (JSON.parse((await tree.text(file)).replace(/^﻿/, "")) as { scripts?: unknown }).scripts;
    return scripts && typeof scripts === "object" ? Object.fromEntries(Object.entries(scripts).filter((x): x is [string, string] => typeof x[1] === "string")) : {};
  } catch {
    return {};
  }
}

/** A script that starts Vite's dev server with this config (`--config <rel>`, or none for the default one). */
function devScript(scripts: Record<string, string>, rel: string | undefined): [string, string] | undefined {
  const starts = Object.entries(scripts).filter(([, v]) => /(?:^|&&\s*|\s)vite(?:\s+(?:dev|serve))?(?:\s|$)/.test(v) && !/\bvite\s+(?:build|preview|optimize)\b/.test(v));
  const config = (v: string) => /\s(?:--config|-c)(?:=|\s+)(\S+)/.exec(v)?.[1]?.replace(/^\.\//, "").replace(/^(["'])(.*)\1$/, "$2");
  const ok = starts.filter(([, v]) => config(v) === rel);
  return ok.find(([k]) => k === "dev") ?? ok[0];
}

const configsIn = new WeakMap<GitTree, string[]>();
function configsOf(tree: GitTree): string[] {
  let list = configsIn.get(tree);
  if (!list) {
    list = [...tree.files]
      .filter(([file, e]) => isFile(e) && CONFIG.test(nameOf(file)) && !file.split("/").includes("node_modules"))
      .map(([file]) => file);
    configsIn.set(tree, list);
  }
  return [...list];
}

/** The dev server for the project in `project` (from the repository's root), when a Vite config says it. */
export async function devServerOf(tree: GitTree, project: string): Promise<DevServerEntry | undefined> {
  // Every Vite config of the commit: those in the project's folder and the folders it is in first (the nearest first,
  // vite.config.* before e2e/x.vite.config.ts), then the others (one elsewhere may point its root here).
  const chain = upward(project);
  const near = (file: string) => {
    const i = chain.indexOf(folderOf(file));
    return i < 0 ? chain.length : i;
  };
  const configs = configsOf(tree).sort((a, b) => near(a) - near(b) || Number(isDefault(nameOf(b))) - Number(isDefault(nameOf(a))) || a.localeCompare(b));
  for (const file of configs) {
    let text: string;
    try {
      text = withoutComments(await tree.text(file));
    } catch {
      continue;
    }
    const folder = folderOf(file);
    const name = nameOf(file);
    // Where vite runs: the config's folder for vite.config.*, else the package's folder (`vite --config e2e/x.ts`).
    const cwd = isDefault(name) ? folder : (upward(folder).find((d) => tree.files.has(inFolder(d, "package.json"))) ?? folder);
    const found = projectOfConfig(text, file, cwd);
    if (found?.project !== project) continue;
    const rel = isDefault(name) && cwd === folder ? undefined : relative(cwd, file);
    const manager = managerOf(tree, cwd);
    const script = devScript(await scriptsOf(tree, cwd), rel);
    const command = script ? `${RUN[manager]} ${script[0]}` : `${EXEC[manager]}${rel ? ` --config ${rel}` : ""}`;
    const server = ownValue(found.options, "server");
    const setting = (key: string) => (server === undefined ? undefined : ownValue(server, key));
    const port = Number((script && /--port(?:=|\s+)(\d+)/.exec(script[1])?.[1]) ?? /^\d{2,5}\b/.exec(setting("port") ?? "")?.[0] ?? 5173);
    const host = stringAt(setting("host") ?? "");
    const https = setting("https") !== undefined && !/^false\b/.test(setting("https")!);
    const baseValue = ownValue(found.options, "base");
    const base = (baseValue && stringAt(baseValue)) ?? "/";
    const url = `${https ? "https" : "http"}://${host === undefined || !/^[\w.-]+$/.test(host) || host === "0.0.0.0" ? "localhost" : host}:${port}${base.startsWith("/") ? base.replace(/\/?$/, "/") : "/"}`;
    return { folder: cwd, command, url, config: file };
  }
  return undefined;
}
