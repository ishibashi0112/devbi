#!/usr/bin/env node
// devbi-ssrs-pull [--db <mssql://…/ReportServer>] [--out <folder>] [--force]
// Takes every report of an SSRS report server out of its database (ReportServer): the .rdl files, in the server's
// folders, and inventory.csv (when each was last opened, how often, its subscriptions, what devbi-ssrs leaves to do).
import "./quiet.js";
import { loadEnv } from "@devbi/server";
import { formatPull, PullError, pullReports } from "./ssrs/pull.js";

const args = process.argv.slice(2);
const usage = (message?: string): never => {
  if (message) console.error(message);
  console.error("使い方: devbi-ssrs-pull [--db <mssql://ユーザー:パスワード@サーバー/ReportServer>] [--out <フォルダ>] [--force]");
  console.error("  --db を書かなければ、環境変数か .env.local の DEVBI_SSRS_DB");
  process.exit(2);
};
let db: string | undefined;
let out = "ssrs/rdl";
let force = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--") continue;
  if (a === "--db") db = args[++i] ?? usage("--db のあとに ReportServer のデータベースの URL を書いてください");
  else if (a === "--out") out = args[++i] ?? usage("--out のあとにフォルダを書いてください");
  else if (a === "--force") force = true;
  else usage(`${a} は知らないオプションです`);
}
db ??= loadEnv(process.cwd())["DEVBI_SSRS_DB"];
if (!db) usage("ReportServer のデータベースの URL がありません（--db か、.env.local の DEVBI_SSRS_DB に書きます）");

try {
  const r = await pullReports({ db: db!, out, force });
  console.log(formatPull(r, { out: out.replace(/\\/g, "/").replace(/\/+$/, ""), force }));
  const code = r.existing.length && !force ? 1 : 0;
  process.stdout.write("", () => process.exit(code));
} catch (e) {
  if (e instanceof PullError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}
