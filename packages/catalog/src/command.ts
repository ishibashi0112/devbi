// devbi-catalog [--repo <repository>] [--ref HEAD] [--branch main] [--remote origin] [--config devbi-catalog.yaml]
//               [--out catalog] [--open] [--json] [--no-sql] [--max-commits 5000] [--emails] [--strict]
//               [--access-log <folder or file>]...
// The admin console of a repository's DevBI projects, read from one commit: index.html (the page, with the data in it)
// and catalog.json (the same data, for other tools).
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildCatalog, problemCount } from "./catalog.js";
import { ConfigError } from "./config.js";
import { GitError } from "./git.js";
import { pageAssets, renderPage, type PageAssets } from "./page.js";

const USAGE = [
  "使い方: devbi-catalog [--repo <リポジトリ>] [--ref HEAD] [--branch main] [--remote origin]",
  "                      [--config devbi-catalog.yaml] [--out catalog] [--open] [--json] [--no-sql]",
  "                      [--max-commits 5000] [--emails] [--strict] [--access-log <ログのフォルダ>]...",
  "  --repo     リポジトリ（作業フォルダのどこか、または bare リポジトリ）。既定はいまのフォルダ",
  "  --ref      読むコミット（ブランチの名前、コミットの番号）。既定は HEAD。コミットしたファイルだけを読みます",
  "  --branch   ブランチの名前（ブランチの今の中身へのリンクに使う）。既定は --ref、CI の環境変数、HEAD の順",
  "  --remote   リンクを作るリモート。既定は origin",
  "  --config   設定ファイル。既定は、コミットの中の devbi-catalog.yaml（なくても動きます）",
  "  --out      書き出すフォルダ（管理画面の index.html と、同じ中身の catalog.json を書きます）。既定は catalog",
  "  --open     作った管理画面（index.html）をブラウザで開く",
  "  --json     ファイルに書かず、catalog.json の中身をそのまま出す",
  "  --no-sql   SQL のファイルの中身を入れない",
  "  --max-commits  変更の履歴に入れるコミットの数（プロジェクトのファイルを変えた、新しいほうから）。既定は 5000。0 で履歴なし",
  "  --emails   変更の履歴に、メールアドレスも入れる（既定は名前だけ）",
  "  --strict   読めないファイルや浅い clone などの問題があれば、終了コード 1",
  "  --access-log  Web サーバーのアクセスログ（IIS の W3C、nginx の combined）のフォルダかファイル。ダッシュボードの閲覧数を数えて入れる。何度でも書ける",
].join("\n");

/**
 * A problem as one line of the terminal: the repository's and the logs' text may hold controls (escape sequences that
 * set the window's title or erase a line), line breaks (a line that looks like another), or letters that turn text
 * around. Each becomes a `?`.
 */
function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, "?");
}

export interface CommandIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Where relative paths are from. Default: the current folder. */
  cwd?: string;
  /** The CI's variables (the branch's name). Default: process.env. */
  env?: Record<string, string | undefined>;
  /** The page's script and stylesheet. Default: the built ones (dist/ui/). */
  page?: () => Promise<PageAssets>;
  /** Open a file in the browser (--open). Default: the system's way (open, xdg-open, explorer). */
  open?: (file: string) => Promise<void>;
}

/** How long to wait for the program that opens the page to fail (xdg-open on a server with no browser does, at once). */
const OPEN_WAIT = 1500;

/**
 * Open a file with the system's program for it. Rejects when that program cannot be started, or ends at once with an
 * error (not on Windows: explorer.exe ends with 1 when it has opened the file).
 */
export function openFile(file: string): Promise<void> {
  const windows = process.platform === "win32";
  const [command, args]: [string, string[]] =
    process.platform === "darwin" ? ["open", [file]] : windows ? ["explorer.exe", [file]] : ["xdg-open", [file]];
  return new Promise((resolve, reject) => {
    // No shell: the path is one argument, whatever is in it.
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    const timer = setTimeout(() => {
      child.unref();
      resolve();
    }, OPEN_WAIT);
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code && !windows) reject(new Error(`${command} が終了コード ${code} で終わりました`));
      else resolve();
    });
  });
}

/** Run devbi-catalog with these arguments. Returns the exit code: 0, 1 (--strict and problems), 2 (could not make it). */
export async function runCatalogCommand(args: string[], io: CommandIo): Promise<number> {
  const fail = (message?: string) => {
    if (message) io.stderr(`${message}\n`);
    io.stderr(`${USAGE}\n`);
    return 2;
  };
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        repo: { type: "string", default: "." },
        ref: { type: "string", default: "HEAD" },
        branch: { type: "string" },
        remote: { type: "string" },
        config: { type: "string" },
        out: { type: "string", default: "catalog" },
        json: { type: "boolean", default: false },
        open: { type: "boolean", default: false },
        "no-sql": { type: "boolean", default: false },
        "max-commits": { type: "string" },
        emails: { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        "access-log": { type: "string", multiple: true },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    return fail((e as Error).message);
  }
  if (values.help) return fail();
  if (values.json && values.open) return fail("--open と --json は一緒に使えません（--json はファイルを書きません）");
  // A name git would read as one of its options (--upload-pack=…).
  if (values.remote?.startsWith("-")) return fail(`--remote にはリモートの名前を書いてください: ${values.remote}`);
  const maxCommits = values["max-commits"];
  if (maxCommits !== undefined && !/^\d+$/.test(maxCommits)) return fail(`--max-commits には 0 以上の整数を書いてください: ${maxCommits}`);
  const cwd = io.cwd ?? process.cwd();
  try {
    const catalog = await buildCatalog({
      repo: path.resolve(cwd, values.repo),
      ref: values.ref,
      ...(values.branch ? { branch: values.branch } : {}),
      ...(values.remote ? { remote: values.remote } : {}),
      ...(values.config ? { config: path.resolve(cwd, values.config) } : {}),
      sql: !values["no-sql"],
      ...(maxCommits !== undefined ? { maxCommits: Number(maxCommits) } : {}),
      emails: values.emails,
      ...(io.env ? { env: io.env } : {}),
      warn: (message) => io.stderr(`${oneLine(message)}\n`),
      ...(values["access-log"]?.length ? { accessLogs: values["access-log"].map((p) => path.resolve(cwd, p)) } : {}),
    });
    const json = `${JSON.stringify(catalog, null, 2)}\n`;
    const count = problemCount(catalog);
    if (values.json) {
      io.stdout(json);
    } else {
      const html = renderPage(catalog, await (io.page ?? pageAssets)());
      const out = path.resolve(cwd, values.out);
      const page = path.join(out, "index.html");
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, "catalog.json"), json);
      await writeFile(page, html);
      const dashboards = catalog.projects.reduce((n, p) => n + p.dashboards.length, 0);
      const at = `${catalog.repo.branch ?? catalog.repo.ref} の ${catalog.repo.commit.slice(0, 7)}`;
      const commits = `変更 ${catalog.commits.length}${catalog.history.truncated ? "（それより前は --max-commits で省きました）" : ""}`;
      const views = catalog.viewCounts ? `、閲覧 ${catalog.viewCounts.total}（ログ ${catalog.viewCounts.files} ファイル${catalog.viewCounts.users ? "" : "、人数なし"}）` : "";
      io.stdout(`${page}: プロジェクト ${catalog.projects.length}、ダッシュボード ${dashboards}、${commits}${views}、問題 ${count}（${at}）\n`);
      if (values.open) {
        try {
          await (io.open ?? openFile)(page);
        } catch {
          io.stderr(`ブラウザで開けませんでした。${page} を開いてください\n`);
        }
      }
    }
    if (catalog.history.partial) {
      io.stderr("メモ: ファイルの中身を後から取りに行く clone（--filter=blob:none）なので、名前の変更を探すときに git がファイルを取りに行き、時間がかかることがあります\n");
    }
    for (const p of catalog.problems) io.stderr(`${oneLine(p)}\n`);
    for (const project of catalog.projects) for (const p of project.problems) io.stderr(`${oneLine(`${project.path ? `${project.path}/` : ""}${p}`)}\n`);
    for (const p of catalog.viewCounts?.problems ?? []) io.stderr(`閲覧数: ${oneLine(p)}\n`);
    for (const p of catalog.viewCounts?.notes ?? []) io.stderr(`閲覧数のメモ: ${oneLine(p)}\n`);
    return values.strict && count > 0 ? 1 : 0;
  } catch (e) {
    // Exit code 2, never 1 (which is --strict's: CI must tell a problem in the files from a run that failed).
    io.stderr(`${e instanceof GitError || e instanceof ConfigError ? e.message : ((e as Error).stack ?? String(e))}\n`);
    return 2;
  }
}
