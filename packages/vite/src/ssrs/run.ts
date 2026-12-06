/**
 * devbi-ssrs without the command line: find the .rdl files, convert each, and write the files into the project
 * (nothing at all when one of them is already there, unless `force`).
 */
import { existsSync, lstatSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { convertReport, safeName, type ConnectionUse, type Converted, type ConvertedFile } from "./convert.js";
import { RdlError, readRdl } from "./rdl.js";

export interface ImportOptions {
  /** The project folder: api/, dashboards/ and ssrs/ are written in it. */
  dir: string;
  /** .rdl files, or folders to look in (with their subfolders). */
  inputs: string[];
  /** The report's name (only with one report). Default: the file name without `.rdl`. */
  name?: string;
  /** SSRS data source → DevBI connection (`""`: DEVBI_DB). */
  connections?: Record<string, string>;
  /** Write over files that are there. */
  force?: boolean;
  /** Convert and report, but write nothing. */
  dryRun?: boolean;
  /** For the notes' paths (default: the process's). */
  cwd?: string;
}

export interface ImportResult {
  converted: Converted[];
  /** Files that were (or, with `force`, are being written over) there already. */
  existing: ConvertedFile[];
  /** Whether anything was written. */
  written: boolean;
  /** Reports that could not be read (`<file>: <why>`). */
  errors: string[];
  /** Keys of `connections` that named no data source of the reports. */
  unusedConnections: string[];
}

export class ImportError extends Error {}

/** The .rdl files: those named, and those in the folders named (and their subfolders), sorted by name. */
async function rdlFiles(p: string): Promise<string[]> {
  if (!existsSync(p)) throw new ImportError(`${p} がありません`);
  if (!statSync(p).isDirectory()) return [p];
  const out: string[] = [];
  for (const e of (await readdir(p, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const full = path.join(p, e.name);
    if (e.isDirectory()) out.push(...(await rdlFiles(full)));
    else if (/\.rdl$/i.test(e.name)) out.push(full);
  }
  return out;
}

export async function importSsrs(options: ImportOptions): Promise<ImportResult> {
  const root = path.resolve(options.dir);
  const cwd = options.cwd ?? process.cwd();
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new ImportError(`${root} はフォルダではありません`);
  const files = (await Promise.all(options.inputs.map((i) => rdlFiles(path.resolve(cwd, i))))).flat();
  if (!files.length) throw new ImportError(`.rdl ファイルが見つかりません（${options.inputs.join("、")}）`);
  if (options.name !== undefined && files.length > 1) throw new ImportError(`--name は、レポートが 1 つのときだけ使えます（${files.length} 個あります）`);
  if (options.name !== undefined && safeName(options.name) !== options.name) {
    throw new ImportError(`--name の ${options.name} は、ファイル名とアドレスに使えない文字を含みます（例: ${safeName(options.name)}）`);
  }
  const converted: Converted[] = [];
  const errors: string[] = [];
  const names = new Map<string, string>();
  // The dashboards there will be (for drill-throughs): those in the project, and the reports being moved.
  const nameOf = (file: string) => options.name ?? safeName(path.basename(file).replace(/\.rdl$/i, ""));
  const inProject = existsSync(path.join(root, "dashboards"))
    ? (await readdir(path.join(root, "dashboards"))).filter((f) => f.endsWith(".dash.json")).map((f) => f.slice(0, -".dash.json".length))
    : [];
  const dashboards = new Set([...inProject, ...files.map(nameOf)]);
  for (const file of files) {
    // As the notes name it: from the project (or the current folder), never a full path of someone's computer.
    const near = [root, cwd].map((d) => path.relative(d, file)).find((r) => r && !r.startsWith("..") && !path.isAbsolute(r));
    const rel = (near ?? path.basename(file)).split(path.sep).join("/");
    const reportName = nameOf(file);
    const other = names.get(reportName.toLowerCase());
    if (other) {
      errors.push(`${rel}: ${other} と同じ名前 ${reportName} になるので、飛ばしました（1 つずつ --name で名前を付けてください）`);
      continue;
    }
    names.set(reportName.toLowerCase(), rel);
    try {
      converted.push(convertReport(readRdl(await readFile(file)), { name: reportName, source: rel, dashboards, ...(options.connections ? { connections: options.connections } : {}) }));
    } catch (e) {
      // One report that cannot be read does not stop the others of a folder.
      errors.push(`${rel}: ${e instanceof RdlError ? e.message : `読めませんでした（${e instanceof Error ? e.message : String(e)}）`}`);
    }
  }
  const out = converted.flatMap((c) => c.files);
  // lstat: a link counts as there (even one to nothing), and is never written through.
  const there = (f: ConvertedFile) => {
    try {
      return lstatSync(path.join(root, ...f.path.split("/")));
    } catch {
      return undefined;
    }
  };
  const links = out.filter((f) => there(f)?.isSymbolicLink());
  if (links.length) throw new ImportError(`書き出す先がリンクなので、何も書きませんでした（リンクの先のファイルを書き換えないため）: ${links.map((f) => f.path).join("、")}`);
  const existing = out.filter((f) => there(f) !== undefined);
  const used = new Set(converted.flatMap((c) => c.connectionKeys));
  const unusedConnections = Object.keys(options.connections ?? {}).filter((k) => !used.has(k));
  if (options.dryRun || (existing.length && !options.force)) return { converted, existing, written: false, errors, unusedConnections };
  for (const f of out) {
    const target = path.join(root, ...f.path.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, f.text);
  }
  return { converted, existing, written: true, errors, unusedConnections };
}

/** What the command prints after an import. */
export function formatImport(r: ImportResult, options: { force?: boolean; dryRun?: boolean }): string {
  const lines: string[] = [];
  if (r.existing.length && !options.force && !options.dryRun) {
    lines.push(`次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:`, ...r.existing.map((f) => `  ${f.path}`), "");
  }
  for (const k of r.unusedConnections) lines.push(`--connection ${k}= に当たるデータソースは、レポートにありませんでした。`);
  if (r.unusedConnections.length) lines.push("");
  for (const c of r.converted) {
    const todos = c.notes.filter((n) => n.level === "todo").length;
    lines.push(`${c.name}: ${c.files.length} 個のファイル${r.written ? "" : "（書いていません）"}。手で直すこと ${todos} 件（ssrs/${c.name}.md）`);
    for (const f of c.files) lines.push(`  ${f.path}${r.existing.includes(f) ? (r.written ? "（書き直し）" : options.dryRun ? "（もうあります: 書くには --force）" : "") : ""}`);
  }
  const vars = new Map<string, ConnectionUse>();
  for (const c of r.converted) {
    for (const u of c.connections) {
      const v = vars.get(u.variable);
      if (!v) vars.set(u.variable, { ...u, from: [...u.from], servers: [...u.servers] });
      else {
        for (const f of u.from) if (!v.from.includes(f)) v.from.push(f);
        for (const s of u.servers) if (!v.servers.includes(s)) v.servers.push(s);
      }
    }
  }
  if (vars.size) {
    lines.push("", "接続先の URL を .env.local（devbi-serve や C# なら、その置き場所の設定）に書きます:");
    for (const v of vars.values()) lines.push(`  ${v.variable}: ${v.from.join("、")}`);
    for (const v of vars.values()) {
      if (v.servers.length > 1) {
        lines.push(`  注意: ${v.variable} に、違うサーバーかデータベース（${v.servers.join("、")}）がまとまっています。別のデータベースなら、--connection <データソースの名前>=<接続名> で分けてください。`);
      }
    }
    if ([...vars.values()].some((v) => v.connection)) lines.push("  （1 つのデータベースだけなら、--connection <データソースの名前>= で DEVBI_DB にできます）");
  }
  if (r.written && r.converted.length) lines.push("", "次に: devbi-check で SQL をデータベースに流して確かめ、ssrs/ のメモの「手で直すこと」を片付けます。");
  return lines.join("\n");
}
