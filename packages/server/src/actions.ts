/**
 * Write-back (docs/design/write-back.md): the `actions/<name>.sql` files, one statement each that writes to the
 * company's own database, checked as they are read. They run through `POST …/api/action` (handler.ts) on a connection
 * of their own (`DEVBI_WRITE_DB`, write.ts), never the read-only one.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { AccessLineError, accessLines, isBareUser, isUserName, oneEditAway } from "./access.js";
import { DatasetError, bindParameters, connectionOf, datasetNamesOf, inList } from "./datasets.js";
import { ParamLineError, checkActionValue, checkValue, headerDirectives, type ActionParameter } from "./params.js";
import { insertsOneRow, parameters, splitStatements, writeStatement, type WriteKind, type WriteProblem } from "./sqltext.js";
import type { Dialect } from "./result.js";

export type { ActionParameter } from "./params.js";
export type { WriteKind } from "./sqltext.js";

/** How many rows an action must change (`-- expect:`): from `min` to `max` (`Infinity`: no upper limit). */
export interface Expect {
  min: number;
  max: number;
  /** As written: `1`, `0-1`, `1+`, `any`. */
  text: string;
}

/** One `actions/<name>.sql` file: the statement that writes, and who may run it with which values. */
export interface Action {
  name: string;
  /** The comment lines above the statement, without the lines DevBI reads (`-- param:`, `-- roles:`…). */
  description: string;
  /** The `-- connection: <name>` line: which DEVBI_WRITE_DB_<NAME> to use. Undefined: DEVBI_WRITE_DB. */
  connection?: string;
  /** The statement, without the comments above it and without a final `;`. */
  sql: string;
  /** What it does, by its first word. */
  kind: WriteKind;
  /** Parameter names (`:id` → `id`), each once, in the order they first appear. Not the user's (`:user.id`). */
  params: string[];
  /** The signed-in user's values the SQL uses (`:user.id`, `:user.section` → `id`, `section`; lower case). */
  user?: string[];
  /** The `-- roles:` line (always there): who may run it. `["*"]`: everyone signed in. */
  roles: string[];
  /** The `-- expect:` line (or 1 for an INSERT of one row). Undefined for CALL and EXEC, whose counts databases do not give right. */
  expect?: Expect;
  /** `-- log: no-values`: the record names the parameters without their values. */
  logValues: boolean;
  /** One per parameter, in the order of the `-- param:` lines: every parameter of an action has one. */
  parameters: ActionParameter[];
}

/** The names of the SQL files in `<dir>/actions`, sorted. */
export async function listActions(dir: string): Promise<string[]> {
  const folder = path.join(dir, "actions");
  if (!existsSync(folder)) return [];
  return datasetNamesOf(await readdir(folder));
}

/** The environment variable that holds an action's connection: DEVBI_WRITE_DB, or DEVBI_WRITE_DB_<NAME> for a named one. */
export function writeVariable(connection?: string): string {
  return connection ? `DEVBI_WRITE_DB_${connection.toUpperCase().replace(/[^A-Z0-9]/g, "_")}` : "DEVBI_WRITE_DB";
}

/** The text of `<dir>/actions/<name>.sql`. Throws DatasetError (404 when there is no such file). */
export async function readActionText(dir: string, name: string): Promise<string> {
  // Only names of files that are there: no paths from the request reach the file system.
  if (!(await listActions(dir)).includes(name)) throw new DatasetError(`操作 ${name} はありません（actions/${name}.sql）`, 404);
  return readFile(path.join(dir, "actions", `${name}.sql`), "utf8");
}

const COMMENT_LINE = /^\s*--/;
const EXPECT_LINE = /^\s*--\s*expect\s*:(.*)$/i;
const LOG_LINE = /^\s*--\s*log\s*:(.*)$/i;
/** Lines of `api/*.sql` that an action may not have. */
const DATASET_ONLY = /^\s*--\s*(snapshot|key|access)\s*:/i;
const FIRST_WORD = /^\s*--\s*([A-Za-z_]+)\s*:/;
const DESCRIPTION_SKIP = /^(connection|snapshot|param|key|roles|access|expect|log)\s*:/i;

/** `1`, `0-1`, `1+`, `any` (and other counts written the same ways), or undefined. */
function expectOf(text: string): Expect | undefined {
  const t = text.trim();
  if (/^any$/i.test(t)) return { min: 0, max: Infinity, text: "any" };
  let m = /^(\d{1,9})$/.exec(t);
  if (m) return { min: Number(m[1]), max: Number(m[1]), text: t };
  m = /^(\d{1,9})\s*-\s*(\d{1,9})$/.exec(t);
  if (m && Number(m[1]) <= Number(m[2])) return { min: Number(m[1]), max: Number(m[2]), text: `${m[1]}-${m[2]}` };
  m = /^(\d{1,9})\s*\+$/.exec(t);
  if (m) return { min: Number(m[1]), max: Infinity, text: `${m[1]}+` };
  return undefined;
}

/**
 * The `-- expect:` and `-- log:` lines among the comment lines at the top of the file, and the lines of `api/*.sql`
 * an action may not have (`-- snapshot:`, `-- key:`, `-- access:`). Throws ParamLineError with the line.
 */
function actionLines(text: string, rel: string): { expect?: Expect; logValues: boolean } {
  let expect: { value: Expect; line: number } | undefined;
  let logLine = 0;
  let logValues = true;
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const at = `${rel}（${i + 1} 行目）`;
    if (line.trim() && !COMMENT_LINE.test(line)) {
      for (let j = i; j < lines.length; j++) {
        const late = EXPECT_LINE.test(lines[j]!) ? "-- expect:" : LOG_LINE.test(lines[j]!) ? "-- log:" : undefined;
        if (late) throw new ParamLineError(`${rel}（${j + 1} 行目）: ${late} は、ファイルの先頭から続く -- のコメントの中に書いてください（SQL や /* */ よりあとの行は読みません）`);
      }
      break;
    }
    const only = DATASET_ONLY.exec(line);
    if (only) {
      const word = only[1]!.toLowerCase();
      const why = word === "access" ? "だれが書けるかは -- roles: で決めます" : word === "key" ? "表の行を見分ける行は、読み取りの api/*.sql に書きます" : "書き込みにスナップショットはありません";
      throw new ParamLineError(`${at}: -- ${word}: は書き戻しの SQL には書けません（${why}）`);
    }
    const e = EXPECT_LINE.exec(line);
    if (e) {
      if (expect) throw new ParamLineError(`${at}: -- expect: が 2 つあります（${expect.line} 行目にも）`);
      const value = expectOf(e[1]!);
      if (!value) throw new ParamLineError(`${at}: -- expect: には、変わるはずの行の数を 1、0-1、1+、any のように書きます（${e[1]!.trim() || "空"} が書いてあります）`);
      expect = { value, line: i + 1 };
      continue;
    }
    const l = LOG_LINE.exec(line);
    if (l) {
      if (logLine) throw new ParamLineError(`${at}: -- log: が 2 つあります（${logLine} 行目にも）`);
      logLine = i + 1;
      if (l[1]!.trim().toLowerCase() !== "no-values") throw new ParamLineError(`${at}: -- log: に書けるのは no-values だけです（${l[1]!.trim() || "空"} が書いてあります）`);
      logValues = false;
      continue;
    }
    // As a person may type it: `-- expct: 1`, `-- ｌｏｇ: no-values` would otherwise do nothing.
    const plain = line.normalize("NFKC");
    if (EXPECT_LINE.test(plain) || LOG_LINE.test(plain)) throw new ParamLineError(`${at}: -- expect: と -- log: は半角の英字と : で書いてください（このままでは読みません）`);
    const w = FIRST_WORD.exec(plain)?.[1]?.toLowerCase();
    if (w) {
      for (const [near, right] of [
        ["expect", "-- expect:"],
        ["log", "-- log:"],
      ] as const) {
        if (w !== near && w.slice(0, 2) === near.slice(0, 2) && oneEditAway(w, near)) {
          throw new ParamLineError(`${at}: -- ${w}: は ${right} の書き間違いではありませんか（このままでは読みません。説明の文なら、言い回しを変えてください）`);
        }
      }
    }
  }
  return { ...(expect ? { expect: expect.value } : {}), logValues };
}

const KIND_WORD: Record<WriteKind, string> = { insert: "INSERT", update: "UPDATE", delete: "DELETE", merge: "MERGE", call: "CALL", exec: "EXEC" };

function writeProblemText(problem: WriteProblem): string {
  const word = problem.word ?? "";
  switch (problem.code) {
    case "not-write":
      return `INSERT・UPDATE・DELETE・MERGE・CALL（SQL Server は EXEC）で始まる文だけ使えます（${word || "この文"} で始まっています）`;
    case "dialect":
      if (word === "MERGE") return "MERGE はこのデータベースにはありません（SQLite・PostgreSQL は INSERT … ON CONFLICT、MySQL は INSERT … ON DUPLICATE KEY UPDATE で書きます）";
      if (word === "CALL") return "CALL はこのデータベースでは使えません（SQL Server は EXEC で書きます。SQLite にはストアドプロシージャがありません）";
      return `${word} は SQL Server の書き方です（ほかのデータベースは CALL で書きます）`;
    case "several":
      return "文が 2 つ以上あるかもしれません。引用符の閉じ忘れがないか見てください（1 つのファイルに書ける文は 1 つだけです）";
    case "refused":
      return `${word} は書き戻しの SQL では使えません（表の形や権限を変える言葉、トランザクションを動かす言葉、文字から SQL を作るもの、データベースの外に出るものは書けません。列名なら引用符で囲みます）`;
    case "late":
      if (word === "(SELECT") return "この (SELECT …) は 2 つ目の文になります（SQL Server は、文が終わりうるところのあとの (SELECT …) を別の文として実行します。副問い合わせは = や IN のあとに書きます）";
      return `${word} は文の最初にだけ書けます（1 つのファイルに書ける文は 1 つだけです。込み入った処理はストアドプロシージャに書きます）`;
    case "into":
      return "SELECT … INTO と RETURNING … INTO は使えません（書き戻しは、変わった行の数だけを返します）";
    case "no-where":
      return `${word} には WHERE が要ります（全部の行を変えるときも、WHERE 1 = 1 とわざと書きます）`;
    case "dynamic":
      return `${word} のあとには、ストアドプロシージャの名前を書きます（文字から SQL を作って実行する形は使えません）`;
  }
}

/**
 * Read and check an `actions/<name>.sql` file's text (docs/design/write-back.md 5 章) with the database's quoting
 * rules (all of them when it is unknown). Throws DatasetError (500: the file is the server's, not the request's).
 */
export function parseAction(name: string, text: string, dialect?: Dialect, rel = `actions/${name}.sql`): Action {
  const fail = (message: string) => new DatasetError(message, 500);
  const statements = splitStatements(text, dialect);
  if (statements.length === 0) throw fail(`${rel}: 書き込む文がありません（INSERT・UPDATE・DELETE などを 1 つ書きます）`);
  if (statements.length > 1) throw fail(`${rel}: 1 つのファイルに書ける文は 1 つだけです（${statements.length} 個あります）。込み入った処理はストアドプロシージャに書きます`);
  const st = statements[0]!;
  const { kind, problem } = writeStatement(st.sql, dialect);
  if (problem || !kind) throw fail(`${rel}: ${writeProblemText(problem ?? { code: "not-write" })}`);
  const places = parameters(st.sql, dialect);
  const params: string[] = [];
  const user: string[] = [];
  for (const p of places) {
    if (isUserName(p.name)) {
      const attr = p.name.slice("user.".length).toLowerCase();
      if (!user.includes(attr)) user.push(attr);
    } else if (!params.some((q) => q.toLowerCase() === p.name.toLowerCase())) params.push(p.name);
  }
  const bare = params.find(isBareUser);
  if (bare !== undefined) throw fail(`${rel}: 書き戻しでは :${bare} は使えません。ログインした人の ID なら :user.id と書きます`);
  let header: ReturnType<typeof headerDirectives>;
  let access: ReturnType<typeof accessLines>;
  let lines: ReturnType<typeof actionLines>;
  try {
    header = headerDirectives(text, name, params, rel, true);
    access = accessLines(text, rel);
    lines = actionLines(text, rel);
  } catch (e) {
    if (e instanceof ParamLineError || e instanceof AccessLineError) throw fail(e.message);
    throw e;
  }
  // Every value is checked against its type before it reaches the database.
  const untyped = params.find((p) => !header.parameters.some((d) => d.name.toLowerCase() === p.toLowerCase()));
  if (untyped !== undefined) throw fail(`${rel}: パラメーター :${untyped} の型がありません。書き戻しでは、SQL のパラメーターごとに -- param: ${untyped} text のように型を書きます`);
  if (!access.roles) throw fail(`${rel}: -- roles: がありません。この操作をしてよい役割を書きます（ログインした人ならだれでもよいときは、-- roles: * とわざと書きます）`);
  if (access.roles.includes("*") && access.roles.length > 1) throw fail(`${rel}: -- roles: の * （ログインした人すべて）は、ほかの役割と一緒には書けません`);
  for (const p of places) {
    const def = header.parameters.find((d) => d.name.toLowerCase() === p.name.toLowerCase());
    if (!def?.multiple || inList(st.sql, p.start, p.end)) continue;
    const line = st.line + (st.sql.slice(0, p.start).match(/\n/g)?.length ?? 0);
    throw fail(`${rel}（${line} 行目）: :${p.name} は複数の値（${def.type}[]）なので、IN (:${p.name}) の形でだけ使えます`);
  }
  let expect = lines.expect;
  if (kind === "call" || kind === "exec") {
    if (expect) throw fail(`${rel}: ${KIND_WORD[kind]} には -- expect: を書けません（データベースが変わった行の数を正しく返さないため。確かめはストアドプロシージャの中に書き、合わなければエラーを出します）`);
  } else if (!expect) {
    if (kind !== "insert" || !insertsOneRow(st.sql, dialect)) {
      const why = kind === "insert" ? "INSERT … SELECT・ON CONFLICT・ON DUPLICATE KEY・2 行以上の VALUES は、変わる行の数が決まらないため" : "変わる行の数で、ほかの人が先に直したことに気づくため";
      throw fail(`${rel}: -- expect: がありません。変わるはずの行の数を -- expect: 1 のように書きます（0-1、1+、any も書けます。${why}）`);
    }
    expect = { min: 1, max: 1, text: "1" };
  }
  const connection = connectionOf(text);
  return {
    name,
    description: st.title
      .split("\n")
      .filter((line) => !DESCRIPTION_SKIP.test(line.trim()))
      .join("\n")
      .trim(),
    ...(connection ? { connection } : {}),
    sql: st.sql,
    kind,
    params,
    ...(user.length ? { user } : {}),
    roles: access.roles,
    ...(expect ? { expect } : {}),
    logValues: lines.logValues,
    parameters: header.parameters,
  };
}

export type ActionValue = string | number | boolean | null | (string | number | boolean)[];

/**
 * A value sent for one parameter is not one it takes (400). Its message may quote the value: `param` names the parameter
 * for a record that keeps no values (`-- log: no-values`).
 */
export class ActionValueError extends DatasetError {
  constructor(
    message: string,
    readonly param: string,
  ) {
    super(message, 400);
  }
}

/**
 * The values sent for an action, checked (docs/design/write-back.md 5.3): only its parameters, each once (names
 * without regard to case), none of the user's (`user.…`), every one that is not `optional` (an `optional` one left
 * out is null, and so is empty text in one, whatever its type), of its type, within its `max` and `min`, and not empty text unless
 * `optional`. `values`: the values to bind (with those nulls); `checked`: each value as `checkValue` gives it.
 * Throws DatasetError (400).
 */
export function actionValues(action: Action, sent: Record<string, unknown>, rel = `actions/${action.name}.sql`): { values: Record<string, unknown>; checked: Map<string, ActionValue> } {
  const bad = (message: string) => new DatasetError(message, 400);
  const given = new Map<string, unknown>();
  for (const [key, v] of Object.entries(sent)) {
    const lower = key.toLowerCase();
    if (isUserName(key)) throw bad(`${rel}: パラメーター ${key} は渡せません（user. で始まる名前は、ログインした人の値のために取ってあります）`);
    if (given.has(lower)) throw bad(`${rel}: パラメーター ${key} が 2 回あります`);
    if (!action.parameters.some((d) => d.name.toLowerCase() === lower)) {
      const known = action.parameters.length ? `（使えるのは ${action.parameters.map((d) => d.name).join(", ")}）` : "（この操作にはパラメーターがありません）";
      throw bad(`${rel}: パラメーター ${key} はありません${known}`);
    }
    given.set(lower, v);
  }
  const values: Record<string, unknown> = {};
  const checked = new Map<string, ActionValue>();
  for (const def of action.parameters) {
    const lower = def.name.toLowerCase();
    let v = given.get(lower);
    if (v === undefined) {
      if (!def.optional) throw new ActionValueError(`${rel}: パラメーター ${def.name} の値がありません`, def.name);
      v = null;
    }
    // a form's empty field for a number, a date or a yes/no: nothing entered, as for text
    if (def.type !== "text" && !def.multiple && typeof v === "string" && v.trim() === "") {
      if (!def.optional) throw new ActionValueError(`${rel}: パラメーター ${def.name} に値を入れてください（空にできるのは -- param: に optional を付けたパラメーターだけです）`, def.name);
      v = null;
    }
    let value: ActionValue;
    try {
      value = checkValue(rel, def, v);
      checkActionValue(rel, def, value);
    } catch (e) {
      throw new ActionValueError((e as Error).message, def.name);
    }
    // nothing entered (empty text, or only spaces) in an optional one: NULL, as for a value left out
    if (def.optional && typeof value === "string" && value.trim() === "") value = v = null;
    values[def.name] = v;
    checked.set(lower, value);
  }
  return { values, checked };
}

/** A value of each type, for a statement read without being run (`preparedText`). */
const SAMPLE: Record<ActionParameter["type"], string | number | boolean> = {
  text: "x",
  integer: 1,
  number: 1,
  date: "2000-01-01",
  datetime: "2000-01-01 00:00:00",
  boolean: true,
};

/**
 * An action's statement as the database gets it, with a value of its type for each parameter (one for a list) and for
 * the user's values: for `WriteConnection.prepare` (devbi-check), which reads it without running it.
 */
export function preparedText(action: Action, dialect: Dialect): { sql: string; params: unknown[] } {
  const values = Object.fromEntries(action.parameters.map((p) => [p.name, p.multiple ? [SAMPLE[p.type]] : SAMPLE[p.type]]));
  const attrs = new Map<string, string>((action.user ?? []).filter((a) => a !== "id").map((a) => [a, "x"]));
  return bindParameters(action, dialect, values, { user: { id: "devbi-check", attrs } });
}
