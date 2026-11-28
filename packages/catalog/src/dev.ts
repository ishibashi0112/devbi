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

/** A string literal's text ("…", '…' or `…` with no ${}), or undefined. */
const STRING = /^(["'`])((?:(?!\1)[^\\$\n]|\\.)*)\1/;
const stringAt = (text: string): string | undefined => STRING.exec(text)?.[2];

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

/** The text of the call's arguments that starts at `open` (the index of its `(`), up to its `)`. */
function argumentsAt(text: string, open: number): string | undefined {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const m = STRING.exec(text.slice(i));
      if (m) i += m[0].length - 1;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return undefined;
}

/**
 * What `key:` is set to (the text after it), the first time it is written in `text`, or undefined. `{ key }` (set to a
 * variable of that name) is "" (not something written out).
 */
function valueOf(text: string, key: string): string | undefined {
  const m = new RegExp(`(?:^|[{,\\s])${key}\\s*(?::\\s*|(?=[,}]))`).exec(text);
  return m ? (m[0].trimEnd().endsWith(":") ? text.slice(m.index + m[0].length) : "") : undefined;
}

/**
 * Where a `root:` value points: a folder from the repository's root, `cwd` + a string, or the config's folder +
 * `path.resolve(import.meta.dirname, "…")` (or `__dirname`, `fileURLToPath(new URL("…", import.meta.url))`).
 * Undefined when it is not one of these.
 */
function rootOf(value: string, cwd: string, configFolder: string): string | undefined {
  const literal = stringAt(value);
  if (literal !== undefined) return joinPath(cwd, literal);
  const here = /^(?:path\.)?(?:resolve|join)\(\s*(?:import\.meta\.dirname|__dirname)\s*(?:,\s*(["'])([^"']*)\1\s*)?\)/.exec(value);
  if (here) return joinPath(configFolder, here[2] ?? ".");
  const url = /^fileURLToPath\(\s*new URL\(\s*(["'])([^"']*)\1\s*,\s*import\.meta\.url\s*\)\s*\)/.exec(value);
  if (url) return joinPath(configFolder, url[2]!);
  if (/^(?:import\.meta\.dirname|__dirname)\b/.test(value)) return configFolder;
  return undefined;
}

/** The config's own options: `defineConfig({ … })`, else what follows `export default`, else all of it. */
function optionsOf(text: string): string {
  const define = /\bdefineConfig\s*\(/.exec(text);
  const args = define && argumentsAt(text, define.index + define[0].length - 1);
  if (args !== undefined && args !== null) return args;
  const exported = /\bexport\s+default\s+/.exec(text);
  return exported ? text.slice(exported.index + exported[0].length) : text;
}

/** The project folder the config's devbi() opens (from the repository's root), and its options without devbi()'s. */
function projectOfConfig(text: string, file: string, cwd: string): { project: string; options: string } | undefined {
  const plugin = /import\s+(\w+)\s+from\s*["']@devbi\/vite["']/.exec(text)?.[1] ?? "devbi";
  const call = new RegExp(`\\b${plugin}\\s*\\(`).exec(text);
  if (!call) return undefined;
  const args = argumentsAt(text, call.index + call[0].length - 1);
  if (args === undefined) return undefined;
  const dirValue = valueOf(args, "dir");
  const dir = dirValue === undefined ? "." : stringAt(dirValue);
  if (dir === undefined) return undefined;
  // Vite's options (devbi()'s own are not: they may have a key of the same name).
  const options = optionsOf(text).replace(args, "");
  const rootValue = valueOf(options, "root");
  const root = rootValue === undefined ? cwd : rootOf(rootValue, cwd, folderOf(file));
  const project = root === undefined ? undefined : joinPath(root, dir);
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
    const server = valueOf(found.options, "server");
    const port = Number((script && /--port(?:=|\s+)(\d+)/.exec(script[1])?.[1]) ?? (server && /^\{[^}]*?\bport\s*:\s*(\d{2,5})\b/.exec(server)?.[1]) ?? 5173);
    const host = (server && /^\{[^}]*?\bhost\s*:\s*(["'])([\w.-]+)\1/.exec(server)?.[2]) ?? "localhost";
    const baseValue = valueOf(found.options, "base");
    const base = (baseValue && stringAt(baseValue)) ?? "/";
    const url = `http://${host === "0.0.0.0" ? "localhost" : host}:${port}${base.startsWith("/") ? base.replace(/\/?$/, "/") : "/"}`;
    return { folder: cwd, command, url, config: file };
  }
  return undefined;
}
