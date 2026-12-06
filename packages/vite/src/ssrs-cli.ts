#!/usr/bin/env node
// devbi-ssrs <report.rdl | folder> … [--dir <project>] [--name <name>] [--connection <data source>=<connection>] … [--force] [--dry-run]
// Moves SSRS reports into a DevBI project: each .rdl becomes api/<report>.<dataset>.sql (with -- param: lines),
// dashboards/<report>.dash.json (the parameter bar and the tables) and ssrs/<report>.md (what a person still has to do).
import "./quiet.js";
import { ImportError, formatImport, importSsrs } from "./ssrs/run.js";

const args = process.argv.slice(2);
const usage = (message?: string): never => {
  if (message) console.error(message);
  console.error(
    "使い方: devbi-ssrs <レポート.rdl | フォルダ> … [--dir <プロジェクトのフォルダ>] [--name <名前>] [--connection <データソース>=<接続名>] … [--force] [--dry-run]",
  );
  process.exit(2);
};
let dir = ".";
let name: string | undefined;
let force = false;
let dryRun = false;
const inputs: string[] = [];
const connections: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  // `npm run ssrs -- <file>` may pass the "--" on (pnpm does): not an argument.
  if (a === "--") continue;
  if (a === "--dir") dir = args[++i] ?? usage("--dir のあとにフォルダを書いてください");
  else if (a === "--name") name = args[++i] ?? usage("--name のあとに名前を書いてください");
  else if (a === "--force") force = true;
  else if (a === "--dry-run") dryRun = true;
  else if (a === "--connection") {
    const v = args[++i] ?? usage("--connection のあとに <SSRS のデータソースの名前>=<接続名> を書いてください（DEVBI_DB にするなら 販売DB=）");
    const eq = v.lastIndexOf("=");
    if (eq <= 0) usage(`--connection は <SSRS のデータソースの名前>=<接続名> の形で書きます（${v}）`);
    connections[v.slice(0, eq)] = v.slice(eq + 1);
  } else if (a.startsWith("--")) usage(`${a} は知らないオプションです`);
  else inputs.push(a);
}
if (!inputs.length) usage("移すレポートの .rdl ファイルか、それが入ったフォルダを書いてください");

try {
  const r = await importSsrs({ dir, inputs, ...(name !== undefined ? { name } : {}), connections, force, dryRun });
  for (const e of r.errors) console.error(e);
  const text = formatImport(r, { force, dryRun });
  if (text) console.log(text);
  // Exit once the output is written.
  const code = r.errors.length || (r.existing.length && !force && !dryRun) ? 1 : 0;
  process.stdout.write("", () => process.exit(code));
} catch (e) {
  if (!(e instanceof ImportError)) throw e;
  usage(e.message);
}
