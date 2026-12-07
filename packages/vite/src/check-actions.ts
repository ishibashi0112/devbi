/**
 * devbi-check for write-back (docs/design/write-back.md 11 章): each `actions/<name>.sql` as the server reads it, its
 * write connection, its statement read by its database without being run, and what dash.json asks of the actions
 * (an input tile's `query.action`, a table's and a schedule's `options.actions` and `options.add`).
 */
import type { WriteConnection } from "@devbi/server";
import {
  formOptions,
  formProblems,
  scheduleAddProblems,
  scheduleOptions,
  tableActionProblems,
  tableOptions,
  type ActionInfo,
  type TableAction,
  type TileSpec,
} from "devbi";

export interface ActionReport {
  /** `actions/<name>.sql`'s name. */
  name: string;
  file: string;
  /** Who may run it (`-- roles:`), once its file reads. */
  roles?: string[];
  /** The environment variable of its database (`DEVBI_WRITE_DB`). */
  connection?: string;
  /** How far it was checked. */
  note: string;
}

export interface ActionFinding {
  level: "error" | "warning";
  file: string;
  message: string;
}

export interface ActionFiles {
  /** Each action as api/schema lists it (its parameters, or why its file cannot be used), to check dash.json with. */
  infos: Map<string, ActionInfo>;
  findings: ActionFinding[];
  reports: ActionReport[];
}

/** How long the database may take to read one statement. */
const PREPARE_MS = 30_000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** A database's message on one line (Oracle's ends with a "Help:" line). */
const firstLine = (text: string) => text.split("\n")[0]!.trim();

/**
 * The project's `actions/*.sql`: read as the server reads them (with the quoting rules of the database their
 * connection names), the datasets their `values=` name, their write connection (not the one that reads), and each
 * statement read by its database without being run (prepared), where the connection is in `env`.
 */
export async function checkActions(dir: string, env: Record<string, string | undefined>, datasets: ReadonlySet<string>): Promise<ActionFiles> {
  const server = await import("@devbi/server");
  const infos = new Map<string, ActionInfo>();
  const findings: ActionFinding[] = [];
  const reports: ActionReport[] = [];
  const names = await server.listActions(dir);
  if (!names.length) return { infos, findings, reports };
  const connections = new Map<string, Promise<WriteConnection>>();
  /** A connection that could not be opened: said once, and its other actions are not tried again. */
  const unreachable = new Map<string, string>();
  /** Write variables already said to be the read connection too (once each). */
  const sameAsRead = new Set<string>();
  try {
    for (const name of names) {
      const file = `actions/${name}.sql`;
      const add = (level: ActionFinding["level"], text: string) => findings.push({ level, file, message: text.startsWith(`${file}: `) ? text.slice(file.length + 2) : text });
      const report: ActionReport = { name, file, note: "" };
      reports.push(report);
      let text: string;
      try {
        text = await server.readActionText(dir, name);
      } catch (e) {
        add("error", message(e));
        report.note = "エラー";
        infos.set(name, { name, parameters: [], error: message(e) });
        continue;
      }
      const connection = server.connectionOf(text);
      const variable = server.writeVariable(connection);
      report.connection = variable;
      const url = env[variable]?.trim() || undefined;
      const readVariable = server.connectionVariable(connection);
      const readUrl = env[readVariable]?.trim() || undefined;
      // Read with its database's quoting rules: the write connection's, else (none here) the read one's, which is
      // most likely the same database (PostgreSQL's $$…$$ is two statements to the rules of all of them).
      const dialect = url ? server.dialectOf(url) : readUrl ? server.dialectOf(readUrl) : undefined;
      const notYet = url ? server.writeDialectProblem(dialect) : undefined;
      let action: ReturnType<typeof server.parseAction>;
      try {
        if (notYet) throw new Error(`${variable}: ${notYet}`);
        action = server.parseAction(name, text, dialect);
      } catch (e) {
        add("error", message(e));
        report.note = "エラー";
        infos.set(name, { name, parameters: [], error: message(e) });
        continue;
      }
      report.roles = action.roles;
      infos.set(name, { name, ...(action.description ? { description: action.description } : {}), parameters: action.parameters, connection: variable });
      let wrong = false;
      for (const p of action.parameters) {
        if (p.values !== undefined && !datasets.has(p.values)) {
          add("error", `-- param: ${p.name} の values=${p.values}: データセット api/${p.values}.sql がありません（候補を読む SQL です）`);
          wrong = true;
        }
      }
      // The user that reads must not be the one that writes (a database without users, SQLite, has only its file).
      if (url && readUrl === url && dialect !== "sqlite" && !sameAsRead.has(variable) && sameAsRead.add(variable))
        add(
          "warning",
          `${variable} が読み取りの ${readVariable} と同じ接続先です。書き込みには、書く表の権限だけを持つデータベースのユーザーを分けます（deploying.md の「書き込み用のデータベースのユーザー」）`,
        );
      // `エラー。` first when the file has a mistake the lines above found
      const note = (text: string) => (report.note = wrong ? `エラー。${text}` : text);
      if (!url) {
        note(`${variable} がないため、データベースでは確かめていません（この接続先のないサーバーでは、この操作を使う部品は出ません）`);
        continue;
      }
      const away = unreachable.get(url);
      if (away) {
        note(away);
        continue;
      }
      let conn: WriteConnection;
      try {
        let opening = connections.get(url);
        if (!opening) connections.set(url, (opening = server.connectWrite(url, dir)));
        conn = await opening;
      } catch (e) {
        const why = `${variable} につながらないため、データベースでは確かめていません（${firstLine(message(e))}）`;
        unreachable.set(url, why);
        add("warning", why);
        note(why);
        continue;
      }
      try {
        const { sql, params } = server.preparedText(action, conn.dialect);
        const read = await conn.prepare(sql, params, { kind: action.kind, timeoutMs: PREPARE_MS });
        note(
          read
            ? `${variable} のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）`
            : `${variable} のデータベースは CALL を実行せずに読めないため、データベースでは確かめていません`,
        );
      } catch (e) {
        if (e instanceof server.WriteUnreachable) {
          const why = `${variable} につながらないため、データベースでは確かめていません（${firstLine(message(e))}）`;
          unreachable.set(url, why);
          add("warning", why);
          note(why);
          continue;
        }
        add("error", `データベースがこの文を受け付けません: ${firstLine(message(e))}`);
        report.note = "エラー";
      }
    }
  } finally {
    for (const c of connections.values()) await c.then((x) => x.close()).catch(() => undefined);
  }
  return { infos, findings, reports };
}

/**
 * What a tile asks of the actions that they do not give: an input tile's action and its `options.values`, a table's
 * and a schedule's row buttons (`options.actions`) and a schedule's `options.add`. `columns`: the dataset's columns,
 * when its database told them (without them, a parameter is taken to have its column of the same name).
 * `hasParam`: whether the dashboard has a parameter of that name.
 */
export function tileActionProblems(
  t: TileSpec,
  infos: ReadonlyMap<string, ActionInfo>,
  columns: readonly string[] | undefined,
  hasParam: (name: string) => boolean,
): string[] {
  const problems: string[] = [];
  /** The action's info, or undefined after saying why there is none (a file with an error is reported with the file). */
  const known = (where: string, name: string): ActionInfo | undefined => {
    const info = infos.get(name);
    if (!info) problems.push(`${where}: 操作 actions/${name}.sql がありません${infos.size ? `（あるのは ${[...infos.keys()].join("・")}）` : "（actions/ フォルダに SQL ファイルがありません）"}`);
    return info && !info.error ? info : undefined;
  };
  const buttons = (list: readonly TableAction[]) => {
    for (const a of list) {
      const info = known(`options.actions の「${a.label}」`, a.action);
      if (!info) continue;
      // Unknown columns: each parameter's of the same name (the page says the rest once it has the rows).
      const have = columns ?? [...info.parameters.map((p) => p.name), ...Object.values(a.params ?? {})];
      problems.push(...tableActionProblems(a, info, have));
    }
  };
  if (t.type === "form") {
    const name = t.query?.action;
    const info = name ? known("query.action", name) : undefined;
    const { options, problems: wrong } = formOptions(t.options);
    if (info && !wrong.length) problems.push(...formProblems(info, options, hasParam));
  } else if (t.type === "table" && t.query?.dataset !== undefined) {
    buttons(tableOptions(t.options).options.actions ?? []);
  } else if (t.type === "schedule") {
    const options = scheduleOptions(t.options).options;
    if (options) {
      buttons(options.actions ?? []);
      if (options.add) {
        const info = known("options.add", options.add.action);
        if (info) problems.push(...scheduleAddProblems(options.add, info));
      }
    }
  }
  return problems;
}
