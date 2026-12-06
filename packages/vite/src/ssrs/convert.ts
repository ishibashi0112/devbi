/**
 * An SSRS report (as read by rdl.ts) as DevBI files: one `api/<report>.<dataset>.sql` per dataset (with `-- param:`
 * lines from the report's parameters), `dashboards/<report>.dash.json` (the parameter bar and one table per table of
 * the report), and `ssrs/<report>.md`: what moved, and what a person still has to do.
 */
import { DatasetError, connectionVariable, parseDataset, type Dialect } from "@devbi/server";
import { formatDashboardJson } from "devbi";
import { aggregateRef, dateLiteral, dayWordOf, fieldRef, isExpression, isUserId, literalExpr, numberFormat, paramRef, type Agg } from "./expr.js";
import { placeholders, replacePlaceholders, type Marker } from "./query.js";
import type { RdlCell, RdlDataSet, RdlDataSource, RdlParameter, RdlReport, RdlTable } from "./rdl.js";

export interface ConvertOptions {
  /** The report's name in DevBI: `dashboards/<name>.dash.json`, `api/<name>.<dataset>.sql`, `#/<name>`. */
  name: string;
  /** Where the report came from, for the notes (`ssrs/受注一覧.rdl`). */
  source: string;
  /**
   * SSRS data source → DevBI connection (`-- connection:`): by the data source's name, or a shared one's name or
   * path. `""` is the default connection (DEVBI_DB, no line). Others: the database's name in the connection string,
   * or the shared data source's name.
   */
  connections?: Record<string, string>;
  /**
   * The dashboards the project will have (those there and those being written): a drill-through to a report that is
   * not one of them is left in the notes. Undefined: not known (nothing said).
   */
  dashboards?: ReadonlySet<string>;
  /**
   * The parameters (in the bar) of a dashboard a drill-through opens, when known: a value for one it does not have is
   * left out, with a note (else that table would show an error). Undefined: not known.
   */
  targetParams?: (dashboard: string) => readonly string[] | undefined;
}

export interface ConvertedFile {
  /** Relative to the project, with `/`. */
  path: string;
  text: string;
}

export interface Note {
  /** `todo`: a person has to do something before the report works as it did. `info`: how something was moved. */
  level: "todo" | "info";
  text: string;
}

export interface ConnectionUse {
  /** The `-- connection:` name, or undefined for DEVBI_DB. */
  connection?: string;
  variable: string;
  /** What it stands for in SSRS: `共有データソース /Data Sources/販売DB`, `DataSource1（Data Source=…;Initial Catalog=…）`. */
  from: string[];
  /** The servers and databases of embedded data sources (`dbserver/Sales`, lower case): more than one is a mix-up. */
  servers: string[];
}

export interface Converted {
  name: string;
  files: ConvertedFile[];
  notes: Note[];
  connections: ConnectionUse[];
  /** The keys of `options.connections` that named a data source of this report. */
  connectionKeys: string[];
}

/** A name for a file and an address (`#/<name>`): no path separators, spaces or characters URLs and files dislike. */
export function safeName(name: string): string {
  const s = name
    .normalize("NFC")
    .replace(/[\s\\/:*?"<>|#%&.+'`^~{}[\]$;=!@,]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 100);
  return s === "" || s === "." || s === ".." ? "report" : s;
}

/** The last part of a report server path (`/Data Sources/販売DB` → `販売DB`). */
export function lastPart(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

const MDX = /^(SQLAS|OLEDB-MD|ESSBASE|SAPBW|HYPERION|ADOMD|PowerQuery|XML|SHAREPOINTLIST|SAPHANA)/i;

interface Source {
  connection?: string;
  /** `server/database` of an embedded data source (lower case). */
  server?: string;
  /** The key of the connections option that named it. */
  key?: string;
  dialect: Dialect;
  marker: Marker;
  /** Not a relational database (Analysis Services, XML…): its queries cannot move. */
  unsupported?: string;
}

/** The provider's quoting and parameter marker: `@` (SQL Server), `:` (Oracle), `?` (OLE DB, ODBC). */
function sourceOf(ds: RdlDataSource | undefined, connections: Record<string, string>): Source & { from: string } {
  const provider = ds?.provider ?? "";
  // Data source names are not case-sensitive in SSRS.
  let key: string | undefined;
  const pick = (...names: (string | undefined)[]): string | undefined => {
    for (const n of names) {
      const k = n === undefined ? undefined : Object.keys(connections).find((c) => c.toLowerCase() === n.toLowerCase());
      if (k !== undefined) {
        key = k;
        return connections[k];
      }
    }
    return undefined;
  };
  let server: string | undefined;
  let connection: string | undefined;
  let from: string;
  if (!ds) {
    connection = undefined;
    from = "（データソースの指定なし）";
  } else if (ds.reference) {
    const name = lastPart(ds.reference);
    connection = pick(ds.reference, name, ds.name) ?? name;
    from = `共有データソース ${ds.reference}`;
  } else {
    const database = /(?:^|;)\s*(?:Initial Catalog|Database)\s*=\s*([^;]+)/i.exec(ds.connectString ?? "")?.[1]?.trim();
    const host = /(?:^|;)\s*(?:Data Source|Server|Address|Addr)\s*=\s*([^;]+)/i.exec(ds.connectString ?? "")?.[1]?.trim();
    connection = pick(ds.name, database) ?? database ?? ds.name;
    if (host || database) server = `${host ?? ""}/${database ?? ""}`.toLowerCase();
    from = `データソース ${ds.name}（${[host && `サーバー ${host}`, database && `データベース ${database}`, provider && `種類 ${provider}`].filter(Boolean).join("、") || "接続文字列なし"}）`;
  }
  const conn = connection === "" || connection === undefined ? undefined : safeName(connection);
  const base = { ...(conn !== undefined ? { connection: conn } : {}), ...(server !== undefined ? { server } : {}), ...(key !== undefined ? { key } : {}), from };
  if (MDX.test(provider)) return { ...base, dialect: "mssql", marker: "@", unsupported: provider };
  if (/^(ORACLE|OracleClient)/i.test(provider)) return { ...base, dialect: "oracle", marker: ":" };
  if (/^(OLEDB|ODBC|TERADATA)/i.test(provider)) return { ...base, dialect: "mssql", marker: "?" };
  return { ...base, dialect: "mssql", marker: "@" };
}

/** A value in a `-- param:` line: as is, or in "…" when it has spaces or a quote. */
function word(v: string): string {
  return /[\s"]/.test(v) || v === "" ? `"${v.replace(/"/g, '""')}"` : v;
}

interface ParamPlan {
  rdl: RdlParameter;
  name: string;
  type: "text" | "integer" | "number" | "date" | "datetime" | "boolean";
  multiple: boolean;
  label?: string;
  /** For the `-- param:` line (`today-7`, `all`, `関東,近畿`), or a list for dash.json (values with `,`). */
  default?: string | string[];
  values?: string;
  optional: boolean;
  hidden: boolean;
  /** `=User!UserID` and hidden: the query reads `:user.id` instead. */
  userId?: boolean;
}

const TYPES: Record<string, ParamPlan["type"]> = { String: "text", Integer: "integer", Float: "number", DateTime: "date", Boolean: "boolean" };

/**
 * A literal for the SQL text (a constant query parameter written into the query, a choice). Text stays text even
 * when it looks like a number (`001`, a code): SSRS passes a literal value as a string.
 */
function sqlLiteral(v: string, dialect: Dialect, kind: "text" | "number" | "boolean" = "text"): string {
  if (kind === "number" && /^[+-]?[0-9]+(\.[0-9]+)?$/.test(v.trim())) return v.trim();
  if (kind === "boolean" && /^(true|false)$/i.test(v.trim())) return /^true$/i.test(v.trim()) ? "1" : "0";
  return `${dialect === "mssql" ? "N" : ""}'${v.replace(/'/g, "''")}'`;
}

/** A statement before the query that only sets up the session (after comments, which stay): `SET NOCOUNT ON;`. */
const SESSION_SET =
  /^((?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*)SET\s+(?:(?:NOCOUNT|ANSI_WARNINGS|ANSI_NULLS|ANSI_PADDING|ARITHABORT|QUOTED_IDENTIFIER|CONCAT_NULL_YIELDS_NULL)\s+(?:ON|OFF)|TRANSACTION\s+ISOLATION\s+LEVEL\s+(READ\s+UNCOMMITTED|READ\s+COMMITTED|REPEATABLE\s+READ|SNAPSHOT|SERIALIZABLE))\s*;?[ \t]*\r?\n?/i;

/** The kind of a literal in an expression: `=10` is a number, `=True` a Boolean, `="10"` text. */
function literalKind(expr: string): "text" | "number" | "boolean" {
  const t = expr.trim().replace(/^=\s*/, "");
  return /^[+-]?[0-9]+(\.[0-9]+)?$/.test(t) ? "number" : /^(true|false)$/i.test(t) ? "boolean" : "text";
}

export function convertReport(report: RdlReport, options: ConvertOptions): Converted {
  const name = options.name;
  const notes: Note[] = [];
  const todo = (text: string) => notes.push({ level: "todo", text });
  const info = (text: string) => notes.push({ level: "info", text });
  const files: ConvertedFile[] = [];
  const connections = options.connections ?? {};
  const datasetName = (ds: RdlDataSet) => (ds.sharedDataSet ? safeName(lastPart(ds.sharedDataSet)) : `${name}.${safeName(ds.name)}`);
  const byName = new Map(report.dataSets.map((d) => [d.name.toLowerCase(), d]));
  const sourceByName = new Map(report.dataSources.map((s) => [s.name.toLowerCase(), s]));
  const currency = report.language === undefined || isExpression(report.language) || /^ja/i.test(report.language) ? "¥" : /^en-US$/i.test(report.language) ? "$" : undefined;
  if (report.code) todo("レポートに独自のコード（`<Code>` かアセンブリ）があります。式の中の `Code.…` は移していません。要る計算は SQL に書いてください。");

  // ---- Parameters ---------------------------------------------------------------------------------------------
  const plans: ParamPlan[] = [];
  for (const p of report.parameters) {
    const type = TYPES[p.dataType] ?? "text";
    if (!TYPES[p.dataType]) todo(`パラメーター ${p.name}: 型 ${p.dataType} は分からないので text にしました。`);
    // `user` is the signed-in user's in DevBI (`:user.id`): another name for SSRS's parameter User.
    const devbiName = /^user$/i.test(p.name) ? `${p.name}_` : p.name;
    if (devbiName !== p.name) info(`パラメーター ${p.name}: DevBI では user が、ログインした人の値のために取ってあるので、${devbiName} にしました（URL で値を渡していたなら、名前を直してください）。`);
    const plan: ParamPlan = {
      rdl: p,
      name: devbiName,
      type,
      multiple: p.multiValue,
      optional: p.nullable || (p.allowBlank && type === "text" && !p.multiValue),
      hidden: p.hidden,
    };
    // One line in `-- param:`: a prompt written on two lines reads as one.
    const prompt = p.prompt?.replace(/\s+/g, " ").trim();
    if (prompt !== undefined && prompt !== "" && prompt !== p.name) {
      if (isExpression(prompt)) info(`パラメーター ${p.name}: 表示名が式（${prompt}）なので、名前のままにしました。`);
      else plan.label = prompt;
    }
    if (p.allowBlank && !p.nullable && type === "text" && !p.multiValue) {
      info(`パラメーター ${p.name}: 「空白を許可」は、空のとき NULL を送る形（optional）にしました。SQL で \`= ''\` と比べていたら \`IS NULL\` に直してください。`);
    }
    if (p.hidden && p.prompt === undefined) {
      info(`パラメーター ${p.name}: SSRS の「内部」のパラメーターでした。DevBI の hidden は URL や埋め込みから値を変えられます。変えられては困る値なら、SQL に直接書いてください。`);
    }
    // Default values.
    const d = p.defaults;
    if (d && "dataSet" in d) {
      const v = p.validValues;
      if (v && "dataSet" in v && v.dataSet.toLowerCase() === d.dataSet.toLowerCase() && v.valueField.toLowerCase() === d.valueField.toLowerCase() && p.multiValue) {
        plan.default = "all";
      } else {
        todo(`パラメーター ${p.name}: 既定値をデータセット ${d.dataSet} の ${d.valueField} から取っていました。DevBI の既定値は決まった値か日付の言葉（today など）なので、dash.json の params の default を書いてください。`);
      }
    } else if (d && d.values.length) {
      const values: string[] = [];
      for (const v of d.values) {
        // xsi:nil and =Nothing: no value (an empty field).
        if (v === null || /^=\s*Nothing\s*$/i.test(v)) continue;
        if (isUserId(v)) {
          if (p.hidden && !p.multiValue) plan.userId = true;
          else todo(`パラメーター ${p.name}: 既定値がログインした人（User!UserID）でした。見る人が変えられる欄なので、移していません。人で絞るなら SQL に :user.id と書いてください。`);
          continue;
        }
        let text = v;
        if (isExpression(v)) {
          const day = type === "date" ? dayWordOf(v) : undefined;
          const lit = literalExpr(v);
          if (day) values.push(day);
          else if (lit === undefined) todo(`パラメーター ${p.name}: 既定値の式（${v.trim()}）は移していません。dash.json の params の default に、決まった値か日付の言葉（today、month_start、today-7 など）を書いてください。`);
          if (day || lit === undefined) continue;
          // ="2025/04/01", =10: the literal as if written plainly.
          text = lit;
        }
        if (/[\r\n]/.test(text)) {
          todo(`パラメーター ${p.name}: 既定値に改行があるので移していません。`);
          continue;
        }
        if (type === "date") {
          const dl = dateLiteral(text);
          if (!dl) {
            todo(`パラメーター ${p.name}: 既定値 ${text} を日付として読めませんでした。`);
            continue;
          }
          if (dl.time) plan.type = "datetime";
          values.push(dl.time ? `${dl.date}T${dl.time}` : dl.date);
          continue;
        }
        if (type === "boolean") values.push(/^true$/i.test(text.trim()) ? "true" : "false");
        else values.push(type === "text" ? text : text.trim());
      }
      if (values.length) {
        if (!p.multiValue) plan.default = values[0]!;
        else if (values.some((v) => v.includes(",") || v.trim() !== v || v === "")) plan.default = values;
        else plan.default = values.join(",");
      }
    }
    plans.push(plan);
  }
  /** By the name SSRS's expressions use (`Parameters!X`). */
  const planOf = (n: string) => plans.find((p) => p.rdl.name.toLowerCase() === n.toLowerCase());
  /** By the name in DevBI (`:X`). */
  const planNamed = (n: string) => plans.find((p) => p.name.toLowerCase() === n.toLowerCase());

  // The connections the files use (for the notes and the command's list of environment variables).
  const connUses = new Map<string, ConnectionUse>();
  const connectionKeys = new Set<string>();
  const useSource = (src: Source & { from: string }) => {
    const key = src.connection ?? "";
    if (!connUses.has(key)) connUses.set(key, { ...(src.connection ? { connection: src.connection } : {}), variable: connectionVariable(src.connection), from: [], servers: [] });
    const use = connUses.get(key)!;
    if (!use.from.includes(src.from)) use.from.push(src.from);
    if (src.server !== undefined && !use.servers.includes(src.server)) use.servers.push(src.server);
    if (src.key !== undefined) connectionKeys.add(src.key);
  };
  const sourceOfDataSet = (ds: RdlDataSet) => sourceOf(ds.dataSource ? sourceByName.get(ds.dataSource.toLowerCase()) : report.dataSources[0], connections);

  // Choices: a dataset's rows (its first two fields must be the value and the label), or a list written in the report.
  const valuesFiles: ConvertedFile[] = [];
  for (const plan of plans) {
    const v = plan.rdl.validValues;
    if (!v) continue;
    if ("dataSet" in v) {
      const ds = byName.get(v.dataSet.toLowerCase());
      if (!ds) {
        todo(`パラメーター ${plan.name}: 候補のデータセット ${v.dataSet} がレポートにありません。`);
        continue;
      }
      plan.values = datasetName(ds);
      const cols = ds.fields.filter((f) => f.dataField !== undefined).map((f) => f.name.toLowerCase());
      const vi = cols.indexOf(v.valueField.toLowerCase());
      const li = v.labelField ? cols.indexOf(v.labelField.toLowerCase()) : vi;
      const fieldText = (f: string) => ds.fields.find((x) => x.name.toLowerCase() === f.toLowerCase())?.dataField ?? f;
      if (vi !== 0 || !(li === 0 || li === 1)) {
        todo(
          `パラメーター ${plan.name}: 候補は api/${plan.values}.sql の 1 列目を値、2 列目を表示名にします。SSRS では値が ${fieldText(v.valueField)}${v.labelField ? `、表示名が ${fieldText(v.labelField)}` : ""} だったので、SELECT の列をその順に並べてください。`,
        );
      } else if (li === 0 && cols.length > 1) {
        todo(`パラメーター ${plan.name}: 候補の表示名は、DevBI では api/${plan.values}.sql の 2 列目です。SSRS では値（${fieldText(v.valueField)}）をそのまま表示していたので、2 列目を表示名にするか、列を 1 つにしてください。`);
      }
    } else {
      const items = v.values.filter((x): x is { value: string; label?: string } => x.value !== null && !isExpression(x.value));
      if (items.length !== v.values.length) todo(`パラメーター ${plan.name}: 候補の一覧にある式や空の値は移していません。`);
      if (!items.length) continue;
      plan.values = `${name}.${safeName(plan.name)}_values`;
      // The list runs where the queries that read the parameter run (else where the first relational one does).
      const reader = report.dataSets.find((d) => !d.sharedDataSet && d.queryParameters.some((q) => paramRef(q.value)?.toLowerCase() === plan.rdl.name.toLowerCase()));
      const readerSource = reader ? sourceOfDataSet(reader) : undefined;
      const src =
        readerSource && !readerSource.unsupported
          ? readerSource
          : (report.dataSources.map((d) => sourceOf(d, connections)).find((x) => !x.unsupported) ?? sourceOf(undefined, connections));
      useSource(src);
      const lit = (x: string) => {
        if (plan.type === "integer" || plan.type === "number") return sqlLiteral(x, src.dialect, "number");
        if (plan.type === "date") return `'${dateLiteral(x)?.date ?? x.replace(/'/g, "''")}'`;
        return sqlLiteral(x, src.dialect);
      };
      const dual = src.dialect === "oracle" ? " FROM dual" : "";
      const rows = items.map((x, i) => `${i === 0 ? "  SELECT" : "  UNION ALL SELECT"} ${i + 1}${i === 0 ? " AS n" : ""}, ${lit(x.value)}${i === 0 ? " AS value" : ""}, ${sqlLiteral(x.label ?? x.value, src.dialect)}${i === 0 ? " AS label" : ""}${dual}`);
      valuesFiles.push({
        path: `api/${plan.values}.sql`,
        text: [
          `-- 「${name}」（SSRS）のパラメーター ${plan.name} の候補（レポートに書いてあった一覧）。1 列目が値、2 列目が表示名。`,
          ...(src.connection ? [`-- connection: ${src.connection}`] : []),
          `SELECT value, label FROM (`,
          ...rows,
          `) t`,
          `ORDER BY n`,
          ``,
        ].join("\n"),
      });
    }
  }

  // ---- Datasets ----------------------------------------------------------------------------------------------
  const used = new Map<string, Set<string>>(); // dataset name → DevBI parameter names (lower case) it reads
  const usesUser = new Set<string>();
  const sqlFiles: ConvertedFile[] = [];
  for (const ds of report.dataSets) {
    const dsName = datasetName(ds);
    const rel = `api/${dsName}.sql`;
    if (ds.sharedDataSet) {
      todo(`データセット ${ds.name}: 共有データセット ${ds.sharedDataSet} を使っていました。その .rsd を api/${dsName}.sql に移してください（パラメーターの名前は、このレポートのパラメーターと同じにします）。`);
      used.set(dsName, new Set(ds.queryParameters.map((q) => paramRef(q.value)?.toLowerCase()).filter((x): x is string => !!x)));
      continue;
    }
    const src = sourceOfDataSet(ds);
    useSource(src);
    const description = `-- 「${name}」（SSRS）のデータセット ${ds.name}。`;
    const header = (lines: string[]) => [description, ...(src.connection ? [`-- connection: ${src.connection}`] : []), ...lines];
    if (src.unsupported) {
      todo(`データセット ${ds.name}: データソースの種類 ${src.unsupported}（Analysis Services の MDX や XML など）は、DevBI では読めません。リレーショナルなデータベースの SELECT に書き直してください。`);
      sqlFiles.push({ path: rel, text: [...header([]), "-- TODO（SSRS から移すとき）: 下のクエリは SQL ではないので、SELECT に書き直してください。", ...ds.commandText.split("\n").map((l) => `-- ${l}`), ""].join("\n") });
      continue;
    }
    if (isExpression(ds.commandText)) {
      todo(`データセット ${ds.name}: クエリが式（実行のたびに組み立てる SQL）でした。DevBI は SQL をファイルに決めて書くので、1 つの SELECT とパラメーター（:名前）に書き直してください。`);
      sqlFiles.push({ path: rel, text: [...header([]), "-- TODO（SSRS から移すとき）: クエリが式（実行のたびに組み立てる SQL）でした。1 つの SELECT とパラメーターに書き直してください。", ...ds.commandText.trim().split("\n").map((l) => `-- ${l}`), ""].join("\n") });
      continue;
    }
    const mapping = new Map<string, string>(); // query parameter (lower case, without marker) → replacement
    const readsParams = new Set<string>();
    const qnames: string[] = [];
    for (const q of ds.queryParameters) {
      const qn = q.name.replace(/^[@:?]/, "");
      qnames.push(qn);
      const ref = paramRef(q.value);
      let replacement: string;
      if (ref !== undefined) {
        const plan = planOf(ref);
        if (!plan) {
          todo(`データセット ${ds.name}: クエリのパラメーター ${q.name} が、ないパラメーター ${ref} を使っています。`);
          replacement = `:${qn}`;
        } else if (plan.userId) {
          replacement = ":user.id";
          usesUser.add(dsName);
        } else {
          replacement = `:${plan.name}`;
          readsParams.add(plan.name.toLowerCase());
        }
      } else if (isUserId(q.value)) {
        replacement = ":user.id";
        usesUser.add(dsName);
      } else if (!isExpression(q.value) || literalExpr(q.value) !== undefined) {
        const v = isExpression(q.value) ? literalExpr(q.value)! : q.value;
        replacement = sqlLiteral(v, src.dialect, isExpression(q.value) ? literalKind(q.value) : "text");
        info(`データセット ${ds.name}: クエリのパラメーター ${q.name} はいつも ${v} だったので、SQL に値を直接書きました。`);
      } else {
        replacement = `:${qn}`;
        todo(`データセット ${ds.name}: クエリのパラメーター ${q.name} の値は式（${q.value.trim()}）でした。DevBI のパラメーターは欄の値をそのまま渡すので、計算は SQL の中に書いてください（今は :${qn} のまま、値を渡す欄がありません）。`);
      }
      mapping.set(qn.toLowerCase(), replacement);
    }
    let sql: string;
    if (ds.commandType.toLowerCase() === "storedprocedure") {
      const procParams = ds.queryParameters.map((q) => mapping.get(q.name.replace(/^[@:?]/, "").toLowerCase())).join(", ");
      todo(
        `データセット ${ds.name}: ストアドプロシージャ ${ds.commandText.trim()} を呼んでいました。DevBI は SELECT か WITH の文を 1 つだけ読むので、api/${dsName}.sql に中身の SELECT を書いてください（または、データベースでインラインの表値関数にして \`SELECT * FROM ${ds.commandText.trim()}(${procParams})\` と書きます）。`,
      );
      const lines = [...ds.queryParameters].flatMap((q) => {
        const r = mapping.get(q.name.replace(/^[@:?]/, "").toLowerCase());
        const plan = r?.startsWith(":") && !r.startsWith(":user.") ? planNamed(r.slice(1)) : undefined;
        return plan ? [`-- TODO param: ${paramLine(plan, false).slice("-- param: ".length)}`] : [];
      });
      sqlFiles.push({
        path: rel,
        text: [
          ...header([]),
          `-- TODO（SSRS から移すとき）: ストアドプロシージャ ${ds.commandText.trim()}（${ds.queryParameters.map((q) => q.name).join(", ") || "パラメーターなし"}）の中身の SELECT を書き、`,
          "-- 下の「-- TODO param:」の行を「-- param:」にしてください。",
          ...lines,
          "",
        ].join("\n"),
      });
      for (const r of readsParams) used.set(dsName, (used.get(dsName) ?? new Set()).add(r));
      continue;
    }
    if (ds.commandType.toLowerCase() === "tabledirect") sql = `SELECT * FROM ${ds.commandText.trim()}`;
    else {
      const found = placeholders(ds.commandText, src.marker);
      const unknown = new Set<string>();
      sql = replacePlaceholders(ds.commandText, found, (p) => {
        const key = src.marker === "?" ? (qnames[Number(p.name)] ?? "").toLowerCase() : p.name.toLowerCase();
        const r = mapping.get(key);
        if (r === undefined) unknown.add(`${src.marker === "?" ? "?" : src.marker + p.name}`);
        return r;
      });
      if (unknown.size) {
        todo(`データセット ${ds.name}: クエリの ${[...unknown].join("、")} は、クエリのパラメーターにありません（クエリの中の変数なら、1 つの SELECT に書き直してください）。`);
      }
      // SET NOCOUNT ON and the like before the SELECT only set up the session: DevBI reads one SELECT.
      for (let m: RegExpExecArray | null; (m = SESSION_SET.exec(sql)); ) {
        sql = m[1]! + sql.slice(m[0].length);
        if (m[2]) info(`データセット ${ds.name}: クエリの前の SET TRANSACTION ISOLATION LEVEL ${m[2].replace(/\s+/g, " ").toUpperCase()} は外しました。${/uncommitted/i.test(m[2]) ? "同じ読み方にするなら、表の名前の後ろに WITH (NOLOCK) を書きます。" : ""}`);
      }
      sql = sql.replace(/^(?:[ \t]*\r?\n)+/, "");
    }
    used.set(dsName, readsParams);
    const paramLines = plans.filter((p) => readsParams.has(p.name.toLowerCase())).map((p) => paramLine(p, true));
    const text = [...header(paramLines), sql.replace(/\s+$/, ""), ""].join("\n");
    try {
      parseDataset(dsName, text, src.dialect);
    } catch (e) {
      if (!(e instanceof DatasetError)) throw e;
      todo(`データセット ${ds.name}: ${e.message}`);
    }
    if (ds.filters) todo(`データセット ${ds.name}: クエリのあとの絞り込み（フィルター ${ds.filters} 個）は移していません。SQL の WHERE に書いてください。`);
    sqlFiles.push({ path: rel, text });
  }
  if (usesUser.size) {
    todo(
      `${[...usesUser].map((d) => `api/${d}.sql`).join("、")} は、ログインした人（SSRS の User!UserID）で絞るので :user.id にしました。DevBI では行レベル制御になります: ホストからログインした人（Windows 認証なら CORP\\yamada の形）を渡し、プロジェクトのほかの api/*.sql にも :user. か -- access: all が要ります（リファレンスの「行レベルのモード」）。`,
    );
  }

  for (const c of connUses.values()) {
    // DEVBI_DB_<NAME> keeps only A–Z and 0–9: 基幹DB and 販売DB would both be DEVBI_DB___DB.
    if (c.connection && /[^\x00-\x7f]/.test(c.connection)) {
      todo(`接続名 ${c.connection} は、環境変数が ${c.variable} になり、ほかの日本語の名前と重なることがあります。--connection ${c.connection}=kikan のように英数字の名前を付けて、書き出し直してください。`);
    }
  }

  // ---- Tables ------------------------------------------------------------------------------------------------
  const tiles: Record<string, unknown>[] = [];
  let y = 0;
  const choiceSets = new Set(
    report.parameters.flatMap((p) => [
      ...(p.validValues && "dataSet" in p.validValues ? [p.validValues.dataSet.toLowerCase()] : []),
      ...(p.defaults && "dataSet" in p.defaults ? [p.defaults.dataSet.toLowerCase()] : []),
    ]),
  );
  const tableItems = report.items.filter((i) => i.table || i.type === "Matrix");
  for (const item of report.items) {
    if (item.table || item.type === "Matrix") continue;
    const what: Record<string, string> = { Chart: "グラフ", Subreport: "サブレポート", Gauge: "ゲージ", GaugePanel: "ゲージ", Map: "地図", List: "一覧（リスト）", Matrix: "マトリックス", DataBar: "データバー", Sparkline: "スパークライン", Indicator: "インジケーター" };
    todo(
      `${what[item.type] ?? item.type} ${item.name} は移していません（${
        item.type === "Subreport" ? "サブレポートの中身を同じダッシュボードの表にするか、別のダッシュボードにします" : item.type === "List" ? "中の項目を表の列にするか、自作タイル（JSX）で書きます" : "DevBI のグラフは指標ファイル（models/）から作るか、データセットを読む自作タイル（JSX）で書きます"
      }）。${lostDrills(item.drills)}`,
    );
  }
  for (const item of tableItems) {
    const ds = item.dataSet ? byName.get(item.dataSet.toLowerCase()) : report.dataSets.length === 1 ? report.dataSets[0] : undefined;
    if (!ds) {
      todo(`表 ${item.name}: データセットが分からないので移していません。`);
      continue;
    }
    const tile: Record<string, unknown> = { id: item.name, x: 0, y, w: 12, h: tableItems.length === 1 ? 10 : 8, type: "table" };
    if (tableItems.length > 1) tile.title = item.name;
    tile.query = { dataset: datasetName(ds) };
    if (item.type === "Matrix" || !item.table) {
      todo(`マトリックス ${item.name}（列のグループのある表）は、DevBI の表では同じ形にできないので、データセットの列をそのまま並べました。列で分けて見るなら、指標ファイルの表かピボット（探索のタイル）にします。${lostDrills(item.drills)}`);
    } else {
      const tableOpts = tableOptions(item.name, item.table, ds, currency, todo, info, {
        paramName: (n) => planOf(n)?.name,
        ...(options.dashboards ? { dashboards: options.dashboards } : {}),
        ...(options.targetParams ? { targetParams: options.targetParams } : {}),
      });
      if (Object.keys(tableOpts).length) tile.options = tableOpts;
    }
    tiles.push(tile);
    y += tile.h as number;
  }
  if (!tableItems.length) {
    const main = report.dataSets.filter((d) => !choiceSets.has(d.name.toLowerCase()));
    for (const ds of main) {
      tiles.push({ id: safeName(ds.name), x: 0, y, w: 12, h: 10, type: "table", ...(main.length > 1 ? { title: ds.name } : {}), query: { dataset: datasetName(ds) } });
      y += 10;
    }
    if (main.length) info("表（Tablix）が見つからないので、パラメーターの候補ではないデータセットを、列をそのまま並べた表にしました。");
  }

  // ---- Dashboard ---------------------------------------------------------------------------------------------
  const readBy = new Set<string>();
  const datasetsShown = new Set(tiles.map((t) => (t.query as { dataset: string }).dataset));
  const addReads = (dsName: string) => {
    for (const p of used.get(dsName) ?? []) {
      if (readBy.has(p)) continue;
      readBy.add(p);
      const v = planNamed(p)?.values;
      if (v) addReads(v);
    }
  };
  for (const d of datasetsShown) addReads(d);
  const params: Record<string, Record<string, unknown>> = {};
  for (const plan of plans) {
    if (plan.userId) continue;
    if (!readBy.has(plan.name.toLowerCase())) {
      todo(`パラメーター ${plan.name} は、表のデータセットとその候補のクエリで使われていないので、欄を作っていません（表の絞り込みや式で使っていたなら、SQL の WHERE に書いてください）。`);
      continue;
    }
    params[plan.name] = Array.isArray(plan.default) ? { default: plan.default } : {};
  }
  // A drill-through's values from this report's parameters: only those with a field in the bar.
  for (const t of tiles) {
    const columns = (t.options as { columns?: unknown[] } | undefined)?.columns ?? [];
    for (const c of columns) {
      const open = typeof c === "object" && c !== null ? (c as { field: string; label?: string; open?: { dashboard: string; params: Record<string, unknown> } }) : undefined;
      if (!open?.open) continue;
      for (const [k, v] of Object.entries(open.open.params)) {
        const from = typeof v === "object" && v !== null && "param" in v ? (v as { param: string }).param : undefined;
        if (from === undefined || Object.hasOwn(params, from)) continue;
        delete open.open.params[k];
        todo(`表 ${t.id} の「${open.label ?? open.field}」の列: クリックでレポート ${open.open.dashboard} を開くとき、パラメーター ${from} の値を ${k} に渡していました。${from} はこのダッシュボードの欄にないので、渡していません。`);
      }
    }
  }
  const dashboard = {
    $schema: "../.devbi/dash.schema.json",
    title: name,
    apply: "button",
    ...(Object.keys(params).length ? { params } : {}),
    tiles,
  };
  if (!tiles.length) todo("表にできるものがなかったので、ダッシュボードにタイルがありません。");
  files.push({ path: `dashboards/${name}.dash.json`, text: formatDashboardJson(dashboard as never) });
  files.push(...sqlFiles, ...valuesFiles);
  const conns = [...connUses.values()];
  files.push({ path: `ssrs/${name}.md`, text: notesMarkdown(name, options.source, report, plans, files, conns, notes) });
  return { name, files, notes, connections: conns, connectionKeys: [...connectionKeys] };
}

function paramLine(p: ParamPlan, withDefault: boolean): string {
  const parts = [`-- param: ${p.name} ${p.type}${p.multiple ? "[]" : ""}`];
  if (p.label) parts.push(`label=${word(p.label)}`);
  if (withDefault && typeof p.default === "string") parts.push(`default=${word(p.default)}`);
  if (p.values) parts.push(`values=${word(p.values)}`);
  if (p.optional && !p.multiple) parts.push("optional");
  if (p.hidden) parts.push("hidden");
  return parts.join(" ");
}

function cellText(cell: RdlCell | undefined): string | undefined {
  if (!cell?.runs || !cell.runs.length) return undefined;
  if (cell.runs.every((r) => !isExpression(r))) return cell.runs.join("").trim();
  if (cell.runs.length === 1) return cell.runs[0]!.trim();
  return undefined;
}

/** What a table's drill-throughs need to know of this report and the others. */
interface DrillContext {
  /** This report's parameter (by its RDL name) as the dashboard names it, if it has a field in the bar. */
  paramName: (rdlName: string) => string | undefined;
  dashboards?: ReadonlySet<string>;
  targetParams?: (dashboard: string) => readonly string[] | undefined;
}

/** The end of a note on an item that does not move as a table: the reports its cells opened. */
function lostDrills(reports: readonly string[] | undefined): string {
  return reports?.length ? `セルのクリックで開いていたレポート（${reports.join("、")}）も移していません。` : "";
}

/** The table's `options`: its columns (labels, formats, hidden, drill-throughs), groups and totals. */
function tableOptions(
  tableName: string,
  table: RdlTable,
  ds: RdlDataSet,
  currency: string | undefined,
  todo: (t: string) => void,
  info: (t: string) => void,
  reports: DrillContext,
): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  const field = (n: string) => ds.fields.find((f) => f.name.toLowerCase() === n.toLowerCase());
  const column = (n: string): string | undefined => {
    const f = field(n);
    if (!f) {
      todo(`表 ${tableName}: フィールド ${n} がデータセット ${ds.name} にありません。`);
      return undefined;
    }
    if (f.dataField === undefined) {
      todo(`表 ${tableName}: ${n} は計算フィールド（${(f.value ?? "").trim()}）なので移していません。SQL に列として書いてください。`);
      return undefined;
    }
    return f.dataField;
  };
  if (!table.detail || table.noDetails) {
    todo(`表 ${tableName}: 明細の行がない表なので、データセットの列をそのまま並べました。`);
    return options;
  }
  if (table.detailRows > 1) todo(`表 ${tableName}: 明細が ${table.detailRows} 行で 1 件を出していました。DevBI の表は 1 件 1 行なので、1 行目の列だけを移しています。`);
  const aggs = new Map<string, Agg>();
  let totals = false;
  let totalsAbove = false;
  for (const row of table.others) {
    for (const cell of row.cells) {
      const a = aggregateRef(cellText(cell));
      if (!a) continue;
      if (row.role === "total") totals = true;
      if (row.role === "total" && row.above) totalsAbove = true;
      const detail = table.detail.find((c) => c.col === cell.col);
      const target = a.field ?? fieldRef(cellText(detail));
      if (target === undefined) continue;
      const col = field(target)?.dataField;
      if (col !== undefined && !aggs.has(col)) aggs.set(col, a.fn);
    }
  }
  const columns: unknown[] = [];
  const seen = new Set<string>();
  for (const cell of [...table.detail].sort((a, b) => a.col - b.col)) {
    const text = cellText(cell);
    const label = cellText(table.header?.find((c) => c.col === cell.col));
    const where = `表 ${tableName} の${label ? `「${label}」の` : ` ${cell.col + 1} 列目の`}列`;
    // A cell that does not become a column of the table (fixed text such as 「詳細」, an expression, an image…): its
    // drill-through has no cell to open from.
    const unmoved = () => {
      for (const a of cell.actions) {
        if (a.kind === "drillthrough") todo(`${where}: クリックでレポート ${a.report} を開いていました。DevBI でクリックで開けるのは SQL の列をそのまま出すセルなので、移していません（開くときに渡す値の列の open に書きます）。`);
      }
    };
    if (cell.other) {
      unmoved();
      const what: Record<string, string> = { Image: "画像", Chart: "グラフ（データバー・スパークライン）", GaugePanel: "ゲージ（インジケーター）", Rectangle: "四角形", Subreport: "サブレポート", Tablix: "入れ子の表" };
      todo(`${where}: セルの中の${what[cell.other] ?? ` ${cell.other}`}は移していません。${cell.other === "GaugePanel" || cell.other === "Chart" ? "表の options の列の style（\"bar\" や \"scale\"）で近い形にできます。" : ""}`);
      continue;
    }
    if (text === undefined || text === "") {
      unmoved();
      continue;
    }
    const ref = fieldRef(text);
    if (ref === undefined) {
      if (isExpression(text)) todo(`${where}: 式（${text}）は移していません。SQL に列として書いてください。`);
      unmoved();
      continue;
    }
    const col = column(ref);
    if (col === undefined || seen.has(col)) {
      unmoved();
      continue;
    }
    seen.add(col);
    const spec: Record<string, unknown> = { field: col };
    if (label && !isExpression(label) && label !== col) spec.label = label;
    const f = field(ref);
    if (cell.format && f?.typeName === undefined && /^[dDfF]$/.test(cell.format.trim())) {
      // d and f are a date's (short date, full date and time) or a number's: without the field's type, neither.
      info(`${where}: 書式 ${cell.format.trim()} は、日付のものか数字のものか分からないので移していません。`);
    } else if (cell.format && !/DateTime/i.test(f?.typeName ?? "")) {
      const nf = numberFormat(cell.format, currency);
      if (nf.format) spec.format = nf.format;
      if (nf.note) info(`${where}: ${nf.note}。`);
    }
    const hidden = table.hidden.get(cell.col);
    if (hidden !== undefined) {
      if (/^true$/i.test(hidden)) spec.hidden = true;
      else todo(`${where}: 列を出すかどうかが式（${hidden}）でした。DevBI では見る人が列のメニューで出し入れするので、移していません。`);
    }
    const agg = aggs.get(col);
    if (agg) spec.agg = agg;
    let opens = false;
    for (const a of cell.actions) {
      if (a.kind === "drillthrough" && !opens) {
        const open = drillThrough(a, where, column, todo, reports);
        if (open) {
          spec.open = open;
          opens = true;
          info(`${where}: クリックでレポート ${a.report} を開いていたので、セルのクリックでダッシュボード ${open.dashboard} を開く形（open）にしました。`);
        }
      } else if (a.kind === "drillthrough") {
        todo(`${where}: クリックで開くレポートが 2 つ以上ありました。DevBI のセルが開くのは 1 つなので、${a.report} は移していません。`);
      } else if (a.kind === "hyperlink") {
        todo(`${where}: クリックで URL（${a.value.trim()}）を開いていました。今はまだ移していません。`);
      }
    }
    columns.push(Object.keys(spec).length === 1 ? col : spec);
  }
  if (columns.length) options.columns = columns;
  for (const row of table.others) {
    for (const cell of row.cells) {
      for (const a of cell.actions) {
        if (a.kind === "drillthrough") todo(`表 ${tableName}: ${row.role === "group" ? "グループ" : "合計"}の行のクリックでレポート ${a.report} を開いていました。DevBI で開けるのは明細の行のセルからなので、移していません。`);
      }
    }
  }
  const groupBy: string[] = [];
  for (const g of table.groups) {
    const refs = g.expressions.map((e) => fieldRef(e));
    if (!refs.length || refs.some((r) => r === undefined)) {
      todo(`表 ${tableName}: グループ ${g.name} の式（${g.expressions.map((e) => e.trim()).join("、")}）は移していません。`);
      continue;
    }
    for (const r of refs) {
      const col = column(r!);
      if (col !== undefined && !groupBy.includes(col)) groupBy.push(col);
    }
    if (g.filters) todo(`表 ${tableName}: グループ ${g.name} の絞り込み（フィルター ${g.filters} 個）は移していません。SQL に書いてください。`);
  }
  if (groupBy.length) options.groupBy = groupBy;
  if (totals) options.totals = true;
  if (totalsAbove) info(`表 ${tableName}: SSRS では合計の行が明細の上にありました。DevBI の合計の行は、表のいちばん下です。`);
  if (table.filters) todo(`表 ${tableName}: 表の絞り込み（フィルター ${table.filters} 個）は移していません。SQL の WHERE に書いてください。`);
  if (table.sorts || table.groups.some((g) => g.sorts)) info(`表 ${tableName}: SSRS の表の並べ替えは移していません。最初の並びは SQL の ORDER BY です（見る人は列の見出しで並べ替えられます）。`);
  return options;
}

/**
 * A drill-through (「レポートに移動」) as a column's `open`: the report's DevBI name, and its parameters' values from
 * the row's fields, this report's parameters or written values. What cannot move goes to the notes.
 */
function drillThrough(
  a: Extract<RdlCell["actions"][number], { kind: "drillthrough" }>,
  where: string,
  column: (field: string) => string | undefined,
  todo: (t: string) => void,
  reports: DrillContext,
): { dashboard: string; params: Record<string, unknown> } | undefined {
  if (a.report === "" || isExpression(a.report)) {
    todo(`${where}: クリックで開くレポートが式（${a.report}）でした。移していません。`);
    return undefined;
  }
  // The report's name as devbi-ssrs names its file (SharePoint mode gives `…/受注明細.rdl`); SSRS ignores case.
  const base = safeName(lastPart(a.report).replace(/\.rdl$/i, ""));
  const known = reports.dashboards ? [...reports.dashboards].find((d) => d.toLowerCase() === base.toLowerCase()) : undefined;
  const dashboard = known ?? base;
  if (reports.dashboards && known === undefined) {
    todo(`${where}: クリックでレポート ${a.report} を開きます。そのレポートも devbi-ssrs で移してください（dashboards/${dashboard}.dash.json）。`);
  }
  const theirs = reports.targetParams?.(dashboard);
  const params: Record<string, unknown> = {};
  for (const p of a.params) {
    // <Omit>true</Omit>: not passed. An expression decides it per row: DevBI passes it always.
    if (p.omit !== undefined && /^=?\s*true$/i.test(p.omit)) continue;
    if (p.omit !== undefined && isExpression(p.omit) && !/^=\s*false$/i.test(p.omit.trim())) {
      todo(`${where}: クリックで開くレポートのパラメーター ${p.name} を渡すかどうかが式（${p.omit.trim()}）でした。DevBI ではいつも渡します。`);
    }
    let name = /^user$/i.test(p.name) ? `${p.name}_` : p.name;
    if (theirs) {
      const same = theirs.find((n) => n.toLowerCase() === name.toLowerCase());
      if (same === undefined) {
        todo(`${where}: クリックで開くレポート ${a.report} にパラメーター ${p.name} を渡していました。ダッシュボード ${dashboard} にはその欄がない（そのレポートのデータセットが使っていない）ので、渡していません。`);
        continue;
      }
      name = same;
    }
    const f = fieldRef(p.value);
    const ref = paramRef(p.value);
    if (f !== undefined) {
      const col = column(f);
      if (col !== undefined) params[name] = col;
    } else if (ref !== undefined) {
      const here = reports.paramName(ref);
      if (here !== undefined) params[name] = { param: here };
      else todo(`${where}: クリックで開くレポートに、ないパラメーター ${ref} を渡していました。`);
    } else if (!isExpression(p.value) || literalExpr(p.value) !== undefined) {
      // As text in the parameter's own form (the other dashboard reads it as its type: "1" for an integer is 1).
      const v = isExpression(p.value) ? literalExpr(p.value)! : p.value;
      const d = dateLiteral(v);
      params[name] = { value: d ? (d.time ? `${d.date}T${d.time}` : d.date) : /^(true|false)$/i.test(v.trim()) ? v.trim().toLowerCase() : v };
    } else {
      todo(`${where}: クリックで開くレポートのパラメーター ${p.name} の値が式（${p.value.trim()}）でした。移していません（SQL の列にすれば、列の名前で渡せます）。`);
    }
  }
  return { dashboard, params };
}

function notesMarkdown(
  name: string,
  source: string,
  report: RdlReport,
  plans: ParamPlan[],
  files: ConvertedFile[],
  conns: ConnectionUse[],
  notes: Note[],
): string {
  const todos = notes.filter((n) => n.level === "todo");
  const infos = notes.filter((n) => n.level === "info");
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [
    `# ${name}（SSRS から移したときのメモ）`,
    "",
    `\`devbi-ssrs\` で ${source}（レポート定義のスキーマ ${report.schema}）から書き出しました。手で直すことが済んだら、このファイルは消してかまいません。`,
    "",
    "## 書き出したファイル",
    "",
    ...files.map((f) => `- ${f.path}`),
    "",
    "## 接続",
    "",
    ...conns.map((c) => `- \`${c.variable}\`: ${c.from.join("、")}`),
    "",
  ];
  if (plans.length) {
    lines.push("## パラメーター", "", "| 名前 | 型 | 表示名 | 既定値 | 候補 | |", "| --- | --- | --- | --- | --- | --- |");
    for (const p of plans) {
      const def = p.userId ? "（ログインした人: :user.id）" : Array.isArray(p.default) ? p.default.join(", ") : (p.default ?? "");
      const flags = [p.optional && !p.multiple ? "空でよい" : "", p.hidden ? "隠す" : ""].filter(Boolean).join("、");
      lines.push(`| ${cell(p.name)} | ${p.type}${p.multiple ? "[]" : ""} | ${cell(p.label ?? "")} | ${cell(def)} | ${cell(p.values ?? "")} | ${flags} |`);
    }
    lines.push("");
  }
  lines.push("## 手で直すこと", "");
  if (todos.length) lines.push(...todos.map((n) => `- [ ] ${n.text}`));
  else lines.push("ありません。`devbi-check` で、データベースに流して確かめてください。");
  lines.push("");
  if (infos.length) lines.push("## 移し方のメモ", "", ...infos.map((n) => `- ${n.text}`), "");
  return lines.join("\n");
}
