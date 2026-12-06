#!/usr/bin/env node
// devbi-serve [--dir <project>] [--static <dir>] [--port 8080] [--host 127.0.0.1] [--allowed-hosts a,b] [--max-rows N] [--timeout <seconds>] [--debug]
//             [--user-header X-DevBI-User] [--trusted-proxy 127.0.0.1,::1] [--proxy-secret-file <file>] [--user-lowercase] [--user-cache <seconds>] [--require-user]
//             [--action-log <file>] [--no-actions] [--allowed-origin https://portal.example.local]
// Serves the built site (dist/), the read-only API (api/*.sql) and write-back (actions/*.sql) from one process.
import { closeSync, createWriteStream, openSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { listActions, writeVariable } from "./actions.js";
import { dialectOf } from "./connect.js";
import { connectionOf } from "./datasets.js";
import { loadEnv } from "./env.js";
import { serve } from "./serve.js";
import { writeDialectProblem } from "./write.js";

const usage = (message?: string): never => {
  if (message) console.error(message);
  console.error(
    [
      "使い方: devbi-serve [--dir <プロジェクトのフォルダ>] [--static <ビルドしたフォルダ>] [--port 8080] [--host 127.0.0.1]",
      "                    [--allowed-hosts reports.example.local] [--max-rows 1000000] [--timeout 60] [--debug]",
      "                    [--user-header X-DevBI-User] [--trusted-proxy 127.0.0.1,::1] [--proxy-secret-file <ファイル>]",
      "                    [--user-lowercase] [--user-cache 60] [--require-user]",
      "                    [--action-log <ファイル>] [--no-actions] [--allowed-origin https://portal.example.local]",
      "接続先は環境変数 DEVBI_DB（名前つきは DEVBI_DB_<名前>）か、プロジェクトの .env / .env.local に書きます。",
      "書き戻し（actions/*.sql）の接続先は DEVBI_WRITE_DB（名前つきは DEVBI_WRITE_DB_<名前>）です。",
    ].join("\n"),
  );
  process.exit(2);
};

let values;
try {
  ({ values } = parseArgs({
    options: {
      dir: { type: "string", default: "." },
      static: { type: "string" },
      port: { type: "string", default: "8080" },
      host: { type: "string", default: "127.0.0.1" },
      "allowed-hosts": { type: "string" },
      "max-rows": { type: "string" },
      timeout: { type: "string" },
      debug: { type: "boolean", default: false },
      "user-header": { type: "string" },
      "trusted-proxy": { type: "string" },
      "proxy-secret-file": { type: "string" },
      "user-lowercase": { type: "boolean", default: false },
      "user-cache": { type: "string" },
      "require-user": { type: "boolean", default: false },
      "action-log": { type: "string" },
      "no-actions": { type: "boolean", default: false },
      "allowed-origin": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  }));
} catch (e) {
  usage((e as Error).message);
}
if (values!.help) usage();
const number = (text: string | undefined, name: string) => {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) usage(`--${name} には数を書いてください`);
  return n;
};
const dir = path.resolve(values!.dir!);
const timeout = number(values!.timeout, "timeout");
const maxRows = number(values!["max-rows"], "max-rows");
const hosts = values!["allowed-hosts"];
const allowedHosts = hosts === undefined ? undefined : hosts.trim() === "all" ? true : hosts.split(",").map((h) => h.trim()).filter(Boolean);
// Row-level security: the signed-in user from the server in front (nginx with oauth2-proxy, …).
const userHeader = values!["user-header"]?.trim();
if (values!["user-header"] !== undefined && !userHeader) usage("--user-header のあとにヘッダーの名前を書いてください（X-DevBI-User）");
for (const o of ["trusted-proxy", "proxy-secret-file", "user-lowercase", "user-cache"] as const) {
  if (values![o] !== undefined && values![o] !== false && !userHeader) usage(`--${o} は --user-header と一緒に使います`);
}
const trustedProxies = values!["trusted-proxy"]?.split(",").map((a) => a.trim()).filter(Boolean);
if (trustedProxies && !trustedProxies.length) usage("--trusted-proxy のあとに IP アドレスを書いてください（127.0.0.1,::1）");
let proxySecret: string | undefined;
if (values!["proxy-secret-file"] !== undefined) {
  try {
    proxySecret = readFileSync(path.resolve(values!["proxy-secret-file"]), "utf8").trim();
  } catch (e) {
    usage(`--proxy-secret-file の ${values!["proxy-secret-file"]} を読めません: ${(e as Error).message}`);
  }
  if (!proxySecret) usage(`--proxy-secret-file の ${values!["proxy-secret-file"]} が空です`);
}
const userCache = number(values!["user-cache"], "user-cache");
// Write-back: each action's record as one JSON line, appended to the file.
if (values!["action-log"] !== undefined && !values!["action-log"].trim()) usage("--action-log のあとに記録のファイルを書いてください");
if (values!["action-log"] !== undefined && values!["no-actions"]) usage("--action-log と --no-actions は一緒に使えません");
const allowedOrigins = values!["allowed-origin"]?.split(",").map((o) => o.trim()).filter(Boolean);
if (allowedOrigins && !allowedOrigins.length) usage("--allowed-origin のあとにオリジンを書いてください（https://portal.example.local）");
let actionLog: ((entry: unknown) => void) | undefined;
let closeActionLog = async () => {};
if (values!["action-log"] !== undefined) {
  const file = path.resolve(values!["action-log"]);
  try {
    // Opened now, so a folder that is not there or cannot be written stops the start, not the first action.
    closeSync(openSync(file, "a"));
  } catch (e) {
    usage(`--action-log の ${file} に書けません: ${(e as Error).message}`);
  }
  const out = createWriteStream(file, { flags: "a" });
  out.on("error", (e) => console.error(`${new Date().toISOString()} --action-log の ${file} に書けません: ${e.message}`));
  actionLog = (entry) => out.write(`${JSON.stringify(entry)}\n`);
  // the last lines reach the file before the process ends
  closeActionLog = () => new Promise<void>((resolve) => out.end(resolve));
}
const env = loadEnv(dir);
try {
  const running = await serve({
    dir,
    ...(values!.static ? { staticDir: path.resolve(values!.static) } : {}),
    port: number(values!.port, "port")!,
    host: values!.host!,
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    env,
    ...(maxRows !== undefined ? { maxRows } : {}),
    ...(timeout !== undefined ? { timeoutMs: timeout * 1000 } : {}),
    exposeErrors: values!.debug,
    ...(userHeader ? { userHeader } : {}),
    ...(trustedProxies ? { trustedProxies } : {}),
    ...(proxySecret !== undefined ? { proxySecret } : {}),
    ...(values!["user-lowercase"] ? { userLowercase: true } : {}),
    ...(userCache !== undefined ? { userCacheMs: userCache * 1000 } : {}),
    ...(values!["require-user"] ? { requireUser: true } : {}),
    ...(values!["no-actions"] ? { actions: false } : {}),
    ...(actionLog ? { actionLog } : {}),
    ...(allowedOrigins ? { allowedOrigins } : {}),
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  });
  console.log(`DevBI: ${running.url} で開いています（止めるときは Ctrl+C）`);
  if (userHeader) {
    const from = (trustedProxies ?? ["127.0.0.1", "::1"]).join("・");
    console.log(`ログインした人: ${from} からのリクエストの ${userHeader}${proxySecret !== undefined ? "（合言葉つき）" : ""}${values!["user-lowercase"] ? "、小文字にそろえる" : ""}。行レベルのモードです`);
  } else if (values!["require-user"]) {
    console.log("行レベルのモードです（--require-user）。--user-header がないので、どのリクエストもログインしていない人です");
  }
  const actions = values!["no-actions"] ? [] : await listActions(dir);
  if (actions.length) {
    const { readFile } = await import("node:fs/promises");
    const variables = new Set<string>();
    for (const name of actions) variables.add(writeVariable(connectionOf(await readFile(path.join(dir, "actions", `${name}.sql`), "utf8").catch(() => ""))));
    const missing = [...variables].filter((v) => !env[v]?.trim());
    const notYet = [...variables].flatMap((v) => {
      const problem = env[v]?.trim() ? writeDialectProblem(dialectOf(env[v]!.trim())) : undefined;
      return problem ? [`${v}: ${problem}`] : [];
    });
    console.log(
      `書き戻し: actions/ の ${actions.length} 個の操作（書き込み用の接続先 ${[...variables].join("・")}${missing.length ? `。${missing.join("・")} がないので、その接続先の操作は使えません` : ""}${notYet.length ? `。${notYet.join("。")}` : ""}）。記録は${values!["action-log"] !== undefined ? ` ${path.resolve(values!["action-log"])}` : "このログ"}`,
    );
    if (!userHeader) console.log("書き戻しには、ログインした人が要ります（--user-header）。今はだれも書き込めません（401）");
  }
  const stop = () => {
    void running
      .close()
      .then(closeActionLog)
      .then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
