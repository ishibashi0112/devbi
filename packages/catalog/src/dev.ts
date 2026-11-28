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

/** A string literal at the start ("…", '…', or `…` with no ${…}). */
const STRING = /^(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/;
/** A value that is only a string literal: its text, or undefined (also for one with a \, which would need unescaping). */
function literal(value: string): string | undefined {
  const m = STRING.exec(value);
  const text = m && m[0].length === value.length ? (m[1] ?? m[2] ?? m[3]) : undefined;
  return text === undefined || text.includes("\\") ? undefined : text;
}

/** After these, a / starts a regular expression (`replace(/^\/api\//, "")`), not a division. */
const BEFORE_REGEX = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const KEYWORD_BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "instanceof", "new", "throw", "yield", "await", "else", "do"]);

/** Whether a / at `i` starts a regular expression: what comes before it (spaces left out) is not a value. */
function regexAt(text: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && /\s/.test(text[k]!)) k--;
  if (k < 0) return true;
  if (BEFORE_REGEX.has(text[k]!)) return true;
  if (!/[\w$]/.test(text[k]!)) return false;
  let w = k;
  while (w > 0 && /[\w$]/.test(text[w - 1]!)) w--;
  return KEYWORD_BEFORE_REGEX.has(text.slice(w, k + 1));
}

const STRING_AT = new RegExp(STRING.source.slice(1), "y");

/** Templates in templates (`${`${x}`}`) read at most this deep: deeper, and the literal is not read. */
const MAX_NESTING = 16;

/**
 * Where the string, template or regular expression literal that starts at `i` ends (the index after it), or -1. A
 * template's `${…}` is code: read to its `}` (with the strings and templates in it).
 */
function literalEnd(text: string, i: number, nesting = 0): number {
  const ch = text[i];
  if (ch === '"' || ch === "'") {
    STRING_AT.lastIndex = i;
    const m = STRING_AT.exec(text);
    return m ? i + m[0].length : -1;
  }
  if (ch === "`") {
    for (let j = i + 1; j < text.length; j++) {
      const c = text[j];
      if (c === "\\") j++;
      else if (c === "`") return j + 1;
      else if (c === "$" && text[j + 1] === "{") {
        if (nesting >= MAX_NESTING) return -1;
        const close = codeEnd(text, j + 2, nesting + 1);
        if (close < 0) return -1;
        j = close;
      }
    }
    return -1;
  }
  if (ch !== "/" || text[i + 1] === "/" || text[i + 1] === "*" || !regexAt(text, i)) return -1;
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\n") return -1;
    if (c === "\\") j++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return j + 1;
  }
  return -1;
}

/** The index of the } that ends the code starting at `i` (a template's `${…}`), or -1. */
function codeEnd(text: string, i: number, nesting: number): number {
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    const end = literalEnd(text, j, nesting);
    if (end > 0) {
      j = end - 1;
      continue;
    }
    // A string or template in it that does not end: neither does this code (and reading on would read it again).
    if (c === '"' || c === "'" || c === "`") return -1;
    if (c === "{") depth++;
    else if (c === "}" && depth-- === 0) return j;
  }
  return -1;
}

/** The text without its comments (strings and regular expressions kept: "http://…" and /\/api\// are not comments). */
function withoutComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const end = literalEnd(text, i);
    if (end > 0) {
      out += text.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl - 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? text.length : close + 1;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * The keys an object sets (text that starts with its `{`), with what each is set to as written (trimmed): its own keys
 * only (`hmr: { port }` is not the server's port). `{ key }` (a variable of that name) is "", which is not something
 * written out. `spread`: it has `...x` or a computed `[key]`, so any key may be set in a way not written here.
 * Undefined when the object does not end.
 */
function entriesOf(object: string): { values: Map<string, string>; spread: boolean } | undefined {
  if (!object.startsWith("{")) return undefined;
  const values = new Map<string, string>();
  let spread = false;
  let start = 1;
  const entry = (end: number) => {
    const text = object.slice(start, end).trim();
    start = end + 1;
    if (!text) return;
    if (text.startsWith("...") || text.startsWith("[")) {
      spread = true;
      return;
    }
    const m = /^(?:([A-Za-z_$][\w$]*)|"([^"\\]*)"|'([^'\\]*)')\s*(:)?\s*/.exec(text);
    // `key: value`, or `key` (a variable). Anything else (a method, a getter `get root() {…}`) may set any key.
    if (m && (m[4] || m[0].length === text.length)) values.set(m[1] ?? m[2] ?? m[3]!, m[4] ? text.slice(m[0].length) : "");
    else spread = true;
  };
  let depth = 0;
  for (let i = 0; i < object.length; i++) {
    const ch = object[i]!;
    const end = literalEnd(object, i);
    if (end > 0) {
      i = end - 1;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") {
      if (--depth === 0) {
        entry(i);
        return { values, spread };
      }
    } else if (ch === "," && depth === 1) entry(i);
  }
  return undefined;
}

/**
 * Where a `root:` value points: `cwd` + a string, or the config's folder + `path.resolve(import.meta.dirname, "…")`
 * (or `__dirname`, `fileURLToPath(new URL("…", import.meta.url))`). Undefined when it is not one of these.
 */
function rootOf(value: string, cwd: string, configFolder: string): string | undefined {
  const text = literal(value);
  if (text !== undefined) return joinPath(cwd, text);
  const here = /^(?:path\.)?(?:resolve|join)\(\s*(?:import\.meta\.dirname|__dirname)\s*(?:,\s*(["'])([^"'\\]*)\1\s*)?\)$/.exec(value);
  if (here) return joinPath(configFolder, here[2] ?? ".");
  const url = /^fileURLToPath\(\s*new URL\(\s*(["'])([^"'\\]*)\1\s*,\s*import\.meta\.url\s*\)\s*\)$/.exec(value);
  if (url) return joinPath(configFolder, url[2]!);
  if (/^(?:import\.meta\.dirname|__dirname)$/.test(value)) return configFolder;
  return undefined;
}

/**
 * The options object the config exports (from its `{`): `export default defineConfig({ … })`, `export default { … }`,
 * `export default defineConfig(({ mode }) => ({ … }))`, or the same with `module.exports =`.
 */
function optionsOf(text: string): string | undefined {
  const m = /(?:\bexport\s+default|\bmodule\.exports\s*=)\s*(?:defineConfig\s*\(\s*(?:(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\(\s*)?)?(?=\{)/.exec(text);
  return m ? text.slice(m.index + m[0].length) : undefined;
}

/** What a config is for: the project folder its devbi() opens and its options, or "unknown" (it calls devbi(), but how is not written out). */
type ConfigFor = { project: string; options: Map<string, string> } | "unknown";

/** Undefined: the config does not call devbi(). */
function projectOfConfig(text: string, file: string, cwd: string): ConfigFor | undefined {
  const plugin = /import\s+(\w+)\s+from\s*["']@devbi\/vite["']/.exec(text)?.[1] ?? "devbi";
  const call = new RegExp(`\\b${plugin}\\s*\\(\\s*`).exec(text);
  if (!call) return undefined;
  const exported = optionsOf(text);
  const options = exported === undefined ? undefined : entriesOf(exported);
  if (!options || options.spread) return "unknown";
  // devbi() (its dir is the project's folder, "."), or devbi({ … }) with dir written out; not devbi(options).
  const args = text.slice(call.index + call[0].length);
  let dir: string | undefined = ".";
  if (!args.startsWith(")")) {
    const own = entriesOf(args);
    if (!own || own.spread) return "unknown";
    const value = own.values.get("dir");
    if (value !== undefined) dir = literal(value);
  }
  const rootValue = options.values.get("root");
  const root = rootValue === undefined ? cwd : rootOf(rootValue, cwd, folderOf(file));
  const project = root === undefined || dir === undefined ? undefined : joinPath(root, dir);
  return project === undefined ? "unknown" : { project, options: options.values };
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

/** Vite's options that take a value (`--port 3000`), and those that may (`--host`, `--host 0.0.0.0`). */
const VALUE = new Set(["--config", "-c", "--port", "--base", "--mode", "-m", "--logLevel", "-l", "--configLoader", "--filter", "-f"]);
const MAYBE_VALUE = new Set(["--host", "--open"]);
/** What may come before `vite` in a script's command: `cross-env X=1 vite`, `pnpm exec vite`. */
const BEFORE_VITE = new Set(["cross-env", "npx", "bunx", "pnpm", "exec", "yarn"]);

/**
 * The options of the script's `vite` (or `vite dev`, `vite serve`) when the script starts Vite's dev server in its own
 * folder, with no root of its own (`vite src`) and not after a `cd`. Undefined otherwise.
 */
function viteOptions(script: string): Map<string, string | true> | undefined {
  for (const command of script.split(/&&|\|\||;/)) {
    const words = command.trim().split(/\s+/).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
    if (words[0] === "cd") return undefined;
    const at = words.indexOf("vite");
    if (at < 0) continue;
    if (!words.slice(0, at).every((w) => BEFORE_VITE.has(w) || /^[A-Za-z_]\w*=/.test(w))) return undefined;
    const rest = words.slice(at + 1);
    if (rest[0] === "dev" || rest[0] === "serve") rest.shift();
    const options = new Map<string, string | true>();
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]!;
      if (!w.startsWith("-")) return undefined; // build, preview, or a root
      const eq = w.indexOf("=");
      if (eq > 0) options.set(w.slice(0, eq), w.slice(eq + 1));
      else if (VALUE.has(w) && i + 1 < rest.length) options.set(w, rest[++i]!);
      else if (MAYBE_VALUE.has(w) && i + 1 < rest.length && !rest[i + 1]!.startsWith("-")) options.set(w, rest[++i]!);
      else options.set(w, true);
    }
    return options;
  }
  return undefined;
}

/** A script that starts Vite's dev server with this config (`--config <rel>`, or none for the default one). */
function devScript(scripts: Record<string, string>, rel: string | undefined): { name: string; options: Map<string, string | true> } | undefined {
  const found = Object.entries(scripts).flatMap(([name, script]) => {
    const options = viteOptions(script);
    if (!options) return [];
    const config = options.get("--config") ?? options.get("-c");
    const named = typeof config === "string" ? config.replace(/^\.\//, "") : undefined;
    return named === rel ? [{ name, options }] : [];
  });
  return found.find((x) => x.name === "dev") ?? found[0];
}

const MAX_CONFIG = 50_000;

/** What each config is for (it does not depend on the project asked about: read once). */
const configsFor = new WeakMap<GitTree, Map<string, ConfigFor | undefined>>();
function configFor(tree: GitTree, file: string, text: string, cwd: string): ConfigFor | undefined {
  let known = configsFor.get(tree);
  if (!known) configsFor.set(tree, (known = new Map()));
  if (known.has(file)) return known.get(file);
  let found: ConfigFor | undefined;
  // A config is a few KB: a much bigger one is not read, as reading it could take long. Nor one that cannot be.
  if (text.length > MAX_CONFIG) found = "unknown";
  else {
    try {
      found = projectOfConfig(withoutComments(text), file, cwd);
    } catch {
      found = "unknown";
    }
  }
  known.set(file, found);
  return found;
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

/** The command and URL, from the config's options and the script that starts it. Undefined when they are not written out plainly. */
async function entryOf(tree: GitTree, file: string, cwd: string, options: Map<string, string>): Promise<DevServerEntry | undefined> {
  const rel = isDefault(nameOf(file)) && cwd === folderOf(file) ? undefined : relative(cwd, file);
  const manager = managerOf(tree, cwd);
  const script = devScript(await scriptsOf(tree, cwd), rel);
  const command = script ? `${RUN[manager]} ${script.name}` : `${EXEC[manager]}${rel ? ` --config ${rel}` : ""}`;
  const fromScript = (key: string) => {
    const v = script?.options.get(key);
    return typeof v === "string" ? v : undefined;
  };

  const serverValue = options.get("server");
  const server = serverValue === undefined ? { values: new Map<string, string>(), spread: false } : entriesOf(serverValue);
  if (!server || server.spread) return undefined;
  const setting = (key: string) => server.values.get(key);

  const portText = fromScript("--port") ?? setting("port") ?? "5173";
  if (!/^\d{1,5}$/.test(portText)) return undefined;

  const hostValue = setting("host");
  const hostText = fromScript("--host") ?? (hostValue === undefined || hostValue === "true" ? "localhost" : literal(hostValue));
  if (hostText === undefined) return undefined;
  // 0.0.0.0, ::, "" (every address): opened on this computer.
  const host = /^[A-Za-z0-9][\w.-]*$/.test(hostText) && hostText !== "0.0.0.0" ? hostText : "localhost";

  const httpsValue = setting("https");
  if (httpsValue !== undefined && httpsValue !== "true" && httpsValue !== "false" && !httpsValue.startsWith("{")) return undefined;
  const https = httpsValue !== undefined && httpsValue !== "false";

  const baseValue = options.get("base");
  const baseText = fromScript("--base") ?? (baseValue === undefined ? "/" : literal(baseValue));
  if (baseText === undefined) return undefined;
  // "./" and "" (relative, for the build): the dev server is at /. A full URL (a CDN): at its path.
  const path = /^https?:\/\/[^/]+(\/.*)?$/.exec(baseText)?.[1] ?? baseText;
  const base = path.startsWith("/") ? path.replace(/\/?$/, "/") : "/";

  return { folder: cwd, command, url: `${https ? "https" : "http"}://${host}:${Number(portText)}${base}`, config: file };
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
      text = await tree.text(file);
    } catch {
      continue;
    }
    const folder = folderOf(file);
    const name = nameOf(file);
    // Where vite runs: the config's folder for vite.config.*, else the package's folder (`vite --config e2e/x.ts`).
    const cwd = isDefault(name) ? folder : (upward(folder).find((d) => tree.files.has(inFolder(d, "package.json"))) ?? folder);
    const found = configFor(tree, file, text, cwd);
    // The project's own config (vite.config.* here or above) that is not written out plainly: no guess from another
    // one that points here (an e2e config, which may do things of its own when it is run).
    if (found === "unknown" && isDefault(name) && near(file) < chain.length) return undefined;
    if (found === undefined || found === "unknown" || found.project !== project) continue;
    return entryOf(tree, file, cwd, found.options);
  }
  return undefined;
}
