/**
 * Write-back on the screen (docs/design/write-back.md 7 章): a dataset table's row buttons (`options.actions`), the
 * input tile (`type: "form"`, `query.action`) and the actions as `api/schema` lists them for the signed-in user.
 * Shared by the browser and devbi-check; no React here.
 */
import { choiceValue, type ParamScalar, type ParamType } from "./params.js";
import type { Row } from "./types.js";

/** One parameter of an action, as `api/schema` lists it (`-- param:` of `actions/<name>.sql`: always typed). */
export interface ActionParameterInfo {
  name: string;
  type: ParamType;
  /** `integer[]` and the like: several values (the rows chosen in a table). */
  multiple?: boolean;
  label?: string;
  default?: string;
  /** The dataset whose first column holds the values it may take (the server checks them too). */
  values?: string;
  optional?: boolean;
  /** No input: from a table's column, or the form's `values`. */
  hidden?: boolean;
  /** As written: a text's most characters; a number's, a date's or a time's highest value. */
  max?: string;
  min?: string;
}

/** An action the signed-in user may run, as `api/schema` lists it; `error` when its file cannot be used. */
export interface ActionInfo {
  name: string;
  description?: string;
  parameters: ActionParameterInfo[];
  /** The environment variable of its database (`DEVBI_WRITE_DB`), for the dev server's note. */
  connection?: string;
  /** What is wrong with its file (the parameters are then empty). */
  error?: string;
}

/**
 * An action as the dev server lists it for the GUI editor (`project.dev.actions`): every file in actions/, whatever
 * the user's roles, with who may run it.
 */
export interface ProjectActionInfo extends ActionInfo {
  /** `-- roles:` (`*`: anyone signed in). */
  roles?: string[];
}

/** A dataset table's row button (`options.actions[i]`). */
export interface TableAction {
  label: string;
  /** `actions/<name>.sql`. */
  action: string;
  /** The action's parameter → the column its value comes from. Not written: the column of the same name (any case). */
  params?: Record<string, string>;
  /** Column → the values on which the button shows (any of them). A rule of the screen only: the server decides. */
  when?: Record<string, (string | number | boolean | null)[]>;
  /** Asked before it runs (with OK and キャンセル). */
  confirm?: string;
  kind: "primary" | "danger";
  /** One button above the table, for the rows checked. */
  multiple: boolean;
}

/** The input tile's `options`. */
export interface FormOptions {
  /** The button's text. Default 「保存」. */
  submit?: string;
  /** The inputs' first values: a value, or `"$<dashboard parameter>"`. */
  values: Record<string, string | number | boolean | null>;
  /** After a save: back to the first values (`clear`, default) or as entered (`keep`). */
  after: "clear" | "keep";
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const scalar = (v: unknown): v is string | number | boolean | null => v === null || ["string", "number", "boolean"].includes(typeof v);

const ACTION_KEYS = ["label", "action", "params", "when", "confirm", "kind", "multiple"] as const;
export const FORM_OPTION_KEYS = ["submit", "values", "after"] as const;

/** `options.actions` of a dataset table, and what is wrong with it (left out of the list). */
export function tableActions(raw: unknown, problems: string[]): TableAction[] {
  if (!Array.isArray(raw)) {
    problems.push('options.actions は配列で書きます（[{ "label": "消す", "action": "schedule_delete" }]）');
    return [];
  }
  const out: TableAction[] = [];
  raw.forEach((a: unknown, i: number) => {
    const at = `options.actions[${i}]`;
    if (!isObject(a)) {
      problems.push(`${at} は { "label": "ボタンの文字", "action": "操作の名前" } で書きます`);
      return;
    }
    for (const k of Object.keys(a)) {
      if (!(ACTION_KEYS as readonly string[]).includes(k)) problems.push(`${at}.${k} はありません（${ACTION_KEYS.join("・")}）`);
    }
    const bad = problems.length;
    if (typeof a.label !== "string" || a.label.trim() === "") problems.push(`${at}.label（ボタンの文字）が要ります`);
    if (typeof a.action !== "string" || a.action === "") problems.push(`${at}.action（actions/<名前>.sql の名前）が要ります`);
    if (a.params !== undefined && (!isObject(a.params) || !Object.values(a.params).every((v) => typeof v === "string" && v !== "")))
      problems.push(`${at}.params は { "パラメーターの名前": "列の名前" } で書きます`);
    if (a.when !== undefined && (!isObject(a.when) || !Object.values(a.when).every((v) => Array.isArray(v) && v.length > 0 && v.every(scalar))))
      problems.push(`${at}.when は { "列の名前": [値, …] } で書きます（どれかの値の行にボタンを出す）`);
    if (a.confirm !== undefined && (typeof a.confirm !== "string" || a.confirm.trim() === "")) problems.push(`${at}.confirm は確かめる文です`);
    if (a.kind !== undefined && a.kind !== "primary" && a.kind !== "danger") problems.push(`${at}.kind は "primary" か "danger" です`);
    if (a.multiple !== undefined && typeof a.multiple !== "boolean") problems.push(`${at}.multiple は true か false です`);
    if (problems.length > bad) return;
    out.push({
      label: a.label as string,
      action: a.action as string,
      ...(a.params ? { params: a.params as Record<string, string> } : {}),
      ...(a.when ? { when: a.when as TableAction["when"] } : {}),
      ...(a.confirm ? { confirm: a.confirm as string } : {}),
      kind: (a.kind as TableAction["kind"] | undefined) ?? "primary",
      multiple: a.multiple === true,
    });
  });
  return out;
}

/** The columns a row button reads (its `params` and `when`). */
export function actionColumns(a: TableAction): string[] {
  return [...Object.values(a.params ?? {}), ...Object.keys(a.when ?? {})];
}

/** The input tile's `options`, and what is wrong with them (Japanese sentences naming the key). */
export function formOptions(raw: unknown): { options: FormOptions; problems: string[] } {
  const problems: string[] = [];
  const options: FormOptions = { values: {}, after: "clear" };
  if (raw === undefined) return { options, problems };
  if (!isObject(raw)) return { options, problems: ["options はオブジェクトで書きます"] };
  for (const k of Object.keys(raw)) {
    if (!(FORM_OPTION_KEYS as readonly string[]).includes(k)) problems.push(`options.${k} はありません（入力のタイルの options は ${FORM_OPTION_KEYS.join("・")}）`);
  }
  if (raw.submit !== undefined) {
    if (typeof raw.submit === "string" && raw.submit.trim() !== "") options.submit = raw.submit;
    else problems.push("options.submit はボタンの文字です");
  }
  if (raw.values !== undefined) {
    if (isObject(raw.values) && Object.values(raw.values).every(scalar)) options.values = raw.values as FormOptions["values"];
    else problems.push('options.values は { "パラメーターの名前": 値か "$ダッシュボードのパラメーター" } で書きます');
  }
  if (raw.after !== undefined) {
    if (raw.after === "clear" || raw.after === "keep") options.after = raw.after;
    else problems.push('options.after は "clear"（最初の値に戻す）か "keep"（そのまま）です');
  }
  return { options, problems };
}

/** `"$customer"` → `customer` (a dashboard parameter); undefined for a value. `"$$x"` is the text `$x`. */
export function formParamRef(v: unknown): string | undefined {
  return typeof v === "string" && /^\$[^$]/.test(v) ? v.slice(1) : undefined;
}

/** A value written in `options.values`, as it is meant (`"$$x"` → `"$x"`). */
export function formLiteral(v: string | number | boolean | null): string | number | boolean | null {
  return typeof v === "string" && v.startsWith("$$") ? v.slice(1) : v;
}

/**
 * What is wrong with an input tile's `options.values` for its action, whatever the values are: a name that is not one
 * of its parameters, a dashboard parameter (`"$name"`) the dashboard does not have, a hidden parameter that nothing
 * fills (it cannot be asked). `hasParam`: whether the dashboard has a parameter of that name (any case).
 */
export function formProblems(info: ActionInfo, options: FormOptions, hasParam: (name: string) => boolean): string[] {
  const problems: string[] = [];
  for (const [key, written] of Object.entries(options.values)) {
    if (!findParameter(info.parameters, key))
      problems.push(`options.values の ${key} は actions/${info.name}.sql のパラメーターにありません（${info.parameters.map((p) => p.name).join("・") || "なし"}）`);
    const ref = formParamRef(written);
    if (ref !== undefined && !hasParam(ref)) problems.push(`options.values の ${key}: ダッシュボードのパラメーター ${ref} がありません`);
  }
  for (const p of info.parameters) {
    if (p.hidden && !p.optional && !Object.keys(options.values).some((k) => k.toLowerCase() === p.name.toLowerCase()))
      problems.push(`actions/${info.name}.sql の ${p.name} は hidden なので、options.values に値か "$ダッシュボードのパラメーター" を書きます`);
  }
  return problems;
}

/** A parameter's name in a list, without case (as the server and SQL compare them). */
export function findParameter<T extends { name: string }>(list: readonly T[], name: string): T | undefined {
  const lower = name.toLowerCase();
  return list.find((p) => p.name.toLowerCase() === lower);
}

/** The column a row button takes a parameter's value from: its `params`, else the column of the same name (any case). */
export function columnFor(a: TableAction, p: ActionParameterInfo, columns: readonly string[]): string | undefined {
  const given = a.params && Object.entries(a.params).find(([k]) => k.toLowerCase() === p.name.toLowerCase());
  if (given) return given[1];
  const lower = p.name.toLowerCase();
  return columns.find((c) => c.toLowerCase() === lower);
}

/**
 * What is wrong with a row button for this action and these columns (each column it names is checked with the
 * table's options: tableColumnProblems): a name in `params` that is not one of its parameters, a hidden parameter no column fills (it cannot be asked), several rows for a
 * parameter that takes one (or one row for a list, without `multiple`).
 */
export function tableActionProblems(a: TableAction, info: ActionInfo, columns: readonly string[]): string[] {
  const at = `options.actions の「${a.label}」`;
  const problems: string[] = [];
  for (const name of Object.keys(a.params ?? {})) {
    if (!findParameter(info.parameters, name))
      problems.push(`${at}: params の ${name} は actions/${info.name}.sql のパラメーターにありません（${info.parameters.map((p) => p.name).join("・") || "なし"}）`);
  }
  for (const p of info.parameters) {
    const col = columnFor(a, p, columns);
    if (p.hidden && !col && !p.optional)
      problems.push(`${at}: actions/${info.name}.sql の ${p.name} は hidden なので、列から入れます（params に { "${p.name}": "列の名前" } を書きます）`);
    if (p.multiple && !a.multiple && col)
      problems.push(`${at}: ${p.name} は ${p.type}[]（いくつもの値）なので、"multiple": true（チェックした行をまとめて実行）にします`);
    if (a.multiple && !p.multiple && col && p.hidden)
      problems.push(`${at}: ${p.name} は 1 つの値なので、まとめて実行するボタン（multiple）では列から入れられません（${p.type}[] にします）`);
  }
  return problems;
}

/** A yes/no as databases give it: true / false, 1 / 0 (SQLite, MySQL, Oracle), or that text. */
function yesNo(v: unknown): boolean | undefined {
  if (v === true || v === 1 || v === "1" || (typeof v === "string" && v.toLowerCase() === "true")) return true;
  if (v === false || v === 0 || v === "0" || (typeof v === "string" && v.toLowerCase() === "false")) return false;
  return undefined;
}

/** Whether a row's values match a button's `when` (every column: one of its values; `true` matches 1 too). */
export function whenMatches(when: TableAction["when"], row: Row): boolean {
  if (!when) return true;
  return Object.entries(when).every(([col, values]) => {
    const v = row[col];
    if (v === null || v === undefined || v === "") return values.some((x) => x === null || x === "");
    const one = choiceValue(v);
    const text = String(one);
    return values.some((x) => {
      if (x === null) return false;
      if (typeof x === "boolean" || typeof one === "boolean") return yesNo(x) !== undefined && yesNo(x) === yesNo(one);
      return String(x) === text;
    });
  });
}

/** One value of a row's column as a parameter's type, or undefined when it has none or does not fit. */
export function rowValue(p: { type?: ParamType }, raw: unknown): Exclude<ParamScalar, null> | undefined {
  const v = choiceValue(raw, p);
  if (v === undefined) return undefined;
  switch (p.type) {
    case "integer":
      return typeof v === "number" && Number.isSafeInteger(v) ? v : typeof v === "string" && /^[+-]?[0-9]+$/.test(v.trim()) && Number.isSafeInteger(Number(v)) ? Number(v) : undefined;
    case "number":
      return typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
    case "boolean":
      return yesNo(v);
    case "text":
      return typeof v === "string" ? v : String(v);
    default:
      return typeof v === "string" ? v : undefined;
  }
}
