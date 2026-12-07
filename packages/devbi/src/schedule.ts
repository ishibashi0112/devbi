/**
 * The schedule tile (`"type": "schedule"`, 予定表): a dataset's rows (one row = one entry: who, when, what) laid out
 * as a person × day table. Its options, the days it shows, and which entry goes in which cell, shared by the browser
 * and devbi-check. Dates are worked out as text (`YYYY-MM-DD`): the rows hold the database's date and time as UTC
 * (see `dateKey` in @devbi/react), and "today" is the viewer's own date, so no time zone moves an entry to another day.
 */
import { actionColumns, findParameter, tableActions, type ActionInfo, type TableAction } from "./actions.js";
import { fromText, type ParamType } from "./params.js";
import { SCHEDULE_COLORS, SCHEDULE_VIEWS, type ScheduleColor, type ScheduleView } from "./schedule-names.js";
import type { Row } from "./types.js";

export { SCHEDULE_COLORS, SCHEDULE_VIEWS, type ScheduleColor, type ScheduleView } from "./schedule-names.js";

/** The most days the tile lays out (a period longer than this shows its first days, and says so). */
export const SCHEDULE_MAX_DAYS = 62;

export interface ScheduleOptions {
  /** The column whose values are the rows (a person, a car, a room). */
  lane: string;
  /** The column of each entry's first day (a date, or a date and time). */
  start: string;
  /** The column of its last day (a date: that day is included; a date and time: it ends then). Default: `start`. */
  end?: string;
  /** The column shown in the entry. Default: the first column that is none of the others. */
  text?: string;
  /** The column whose values color the entries (a kind). */
  color?: string;
  /** Value of `color` → its color. Values not listed take the next free color, in the order they first show. */
  colors: Record<string, ScheduleColor>;
  /** The columns shown when an entry is opened. Default: every column. */
  details?: string[];
  /**
   * The dashboard's date parameters the tile reads its days from and moves (‹ 今日 › and the view): the SQL reads
   * only those days. `to` is the last day shown; `until` the day after it (for date and time columns:
   * `開始 < :until`). Without it, the tile keeps its days itself and shows the rows that fall in them.
   */
  period?: { from: string; to?: string; until?: string };
  /** The view it opens with when it keeps its days itself (default `week`). */
  view: ScheduleView;
  /** Buttons under an opened entry that run an action on its row (直す, 消す): a table's row buttons, one row each. */
  actions?: TableAction[];
  /** Adding an entry: from a cell (its lane and day), a phone's day, or the toolbar. */
  add?: ScheduleAdd;
}

/**
 * Where a value of the add's action comes from: a column of the lane's rows (担当者ID), the day chosen (`{ "day": true }`;
 * `{ "day": "09:00" }` for a date and time at that time of day), or a value (`{ "value": "訪問" }`).
 */
export type ScheduleAddValue = string | { day: true | string } | { value: string | number | boolean | null };

/** `options.add`: the action that adds an entry, and where its values come from. */
export interface ScheduleAdd {
  /** The toolbar's button and the box's title. Default 「予定を足す」. */
  label: string;
  /** `actions/<name>.sql`. */
  action: string;
  /** The action's parameter → where its first value comes from. Not written: the lane's column of the same name. */
  params: Record<string, ScheduleAddValue>;
}

/** The keys of a schedule tile's `options`. */
export const SCHEDULE_OPTION_KEYS = ["lane", "start", "end", "text", "color", "colors", "details", "period", "view", "actions", "add"] as const;
const ADD_KEYS = ["label", "action", "params"] as const;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (items: readonly string[]) => items.join("・");
const isName = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * A schedule tile's `options` as the tile uses them, and what is wrong with them (Japanese sentences naming the key).
 * Undefined options: `lane` or `start` is missing (the tile cannot lay anything out).
 */
export function scheduleOptions(raw: unknown): { options: ScheduleOptions | undefined; problems: string[] } {
  const problems: string[] = [];
  if (raw !== undefined && !isObject(raw)) return { options: undefined, problems: ["options はオブジェクトで書きます"] };
  const o = raw ?? {};
  for (const key of Object.keys(o)) {
    if (!(SCHEDULE_OPTION_KEYS as readonly string[]).includes(key)) problems.push(`options.${key} はありません（予定表の options は ${list(SCHEDULE_OPTION_KEYS)}）`);
  }
  const column = (key: "lane" | "start" | "end" | "text" | "color", required: boolean): string | undefined => {
    const v = o[key];
    if (v === undefined) {
      if (required)
        problems.push(
          key === "lane"
            ? 'options.lane に、行に並べる列（担当者など）の名前を書いてください（"lane": "担当者"）'
            : 'options.start に、予定の日（か日時）の列の名前を書いてください（"start": "開始"）',
        );
      return undefined;
    }
    if (!isName(v)) {
      problems.push(`options.${key} は列の名前（文字）で書きます`);
      return undefined;
    }
    return v;
  };
  const lane = column("lane", true);
  const start = column("start", true);
  const end = column("end", false);
  const text = column("text", false);
  const color = column("color", false);

  const colors: Record<string, ScheduleColor> = {};
  if (o.colors !== undefined) {
    if (!isObject(o.colors)) problems.push('options.colors は { "値": "色" } で書きます（{ "訪問": "blue", "休み": "gray" }）');
    else {
      for (const [value, c] of Object.entries(o.colors)) {
        if (typeof c === "string" && (SCHEDULE_COLORS as readonly string[]).includes(c)) colors[value] = c as ScheduleColor;
        else problems.push(`options.colors の「${value}」の色 ${JSON.stringify(c)} はありません（使えるのは ${list(SCHEDULE_COLORS)}）`);
      }
      if (color === undefined && Object.keys(o.colors).length) problems.push("options.colors は、options.color（色分けする列）と一緒に書きます");
    }
  }

  let details: string[] | undefined;
  if (o.details !== undefined) {
    if (Array.isArray(o.details) && o.details.every(isName)) details = [...new Set(o.details as string[])];
    else problems.push('options.details は列の名前の配列で書きます（["行き先", "メモ"]）');
  }

  let period: ScheduleOptions["period"];
  if (o.period !== undefined) {
    const p = o.period;
    if (!isObject(p)) problems.push('options.period は { "from": "パラメーター", "until": "パラメーター" } で書きます');
    else {
      for (const key of Object.keys(p)) {
        if (!["from", "to", "until"].includes(key)) problems.push(`options.period.${key} はありません（from と、to か until）`);
      }
      const name = (key: "from" | "to" | "until") => {
        if (p[key] === undefined) return undefined;
        if (isName(p[key])) return p[key] as string;
        problems.push(`options.period.${key} はパラメーターの名前（文字）で書きます`);
        return undefined;
      };
      const from = name("from");
      const to = name("to");
      const until = name("until");
      if (p.from === undefined) problems.push("options.period.from に、最初の日のパラメーターの名前を書いてください");
      if (p.to !== undefined && p.until !== undefined) problems.push("options.period は to（最後の日）か until（その次の日）のどちらか一つにしてください");
      else if (p.to === undefined && p.until === undefined) problems.push("options.period に、to（最後の日）か until（その次の日）のパラメーターの名前を書いてください");
      if (from && (to || until) && from.toLowerCase() === (to ?? until)!.toLowerCase()) problems.push("options.period の from と to（until）は別のパラメーターにしてください");
      if (from && (to || until) && !problems.some((x) => x.startsWith("options.period"))) period = { from, ...(to ? { to } : { until: until! }) };
    }
  }

  let view: ScheduleView = "week";
  if (o.view !== undefined) {
    if (typeof o.view === "string" && (SCHEDULE_VIEWS as readonly string[]).includes(o.view)) view = o.view as ScheduleView;
    else problems.push(`options.view は ${list(SCHEDULE_VIEWS)} のどれかです`);
  }

  let actions: TableAction[] | undefined;
  if (o.actions !== undefined) {
    actions = tableActions(o.actions, problems).filter((a) => {
      if (!a.multiple) return true;
      problems.push(`options.actions の「${a.label}」: 予定表のボタンは開いた予定 1 つに使います（multiple は表の options.actions だけ）`);
      return false;
    });
  }
  const add = o.add === undefined ? undefined : scheduleAdd(o.add, problems);

  if (!lane || !start) return { options: undefined, problems };
  return {
    options: {
      lane,
      start,
      ...(end ? { end } : {}),
      ...(text ? { text } : {}),
      ...(color ? { color } : {}),
      colors,
      ...(details ? { details } : {}),
      ...(period ? { period } : {}),
      view,
      ...(actions?.length ? { actions } : {}),
      ...(add ? { add } : {}),
    },
    problems,
  };
}

/** `options.add`, and what is wrong with it. */
function scheduleAdd(raw: unknown, problems: string[]): ScheduleAdd | undefined {
  if (!isObject(raw)) {
    problems.push('options.add は { "action": "操作の名前", "params": { "パラメーター": "列の名前" } } で書きます');
    return undefined;
  }
  const bad = problems.length;
  for (const key of Object.keys(raw)) if (!(ADD_KEYS as readonly string[]).includes(key)) problems.push(`options.add.${key} はありません（${list(ADD_KEYS)}）`);
  if (raw.label !== undefined && !isName(raw.label)) problems.push("options.add.label はボタンの文字です");
  if (!isName(raw.action)) problems.push("options.add.action（actions/<名前>.sql の名前）が要ります");
  const params: Record<string, ScheduleAddValue> = {};
  if (raw.params !== undefined) {
    if (!isObject(raw.params)) problems.push('options.add.params は { "パラメーター": "列の名前" } で書きます');
    else {
      for (const [name, v] of Object.entries(raw.params)) {
        const at = `options.add.params の ${name}`;
        if (isName(v)) params[name] = v;
        else if (isObject(v) && Object.keys(v).length === 1 && "day" in v) {
          if (v.day === true || (typeof v.day === "string" && TIME.test(v.day))) params[name] = { day: v.day };
          else problems.push(`${at}: { "day": true }（選んだ日）か { "day": "09:00" }（選んだ日のその時刻）で書きます`);
        } else if (isObject(v) && Object.keys(v).length === 1 && "value" in v && (v.value === null || ["string", "number", "boolean"].includes(typeof v.value)))
          params[name] = { value: v.value as string | number | boolean | null };
        else problems.push(`${at} は、列の名前、{ "day": true }、{ "day": "09:00" }、{ "value": 値 } のどれかで書きます`);
      }
    }
  }
  if (problems.length > bad) return undefined;
  return { label: (raw.label as string | undefined) ?? "予定を足す", action: raw.action as string, params };
}

/** The columns `options.add` reads (its `params` written as a column's name). */
export function scheduleAddColumns(add: ScheduleAdd): string[] {
  return Object.values(add.params).filter((v): v is string => typeof v === "string");
}

/**
 * What is wrong with `options.add` for its action as `api/schema` lists it: a name in `params` that is not one of its
 * parameters, a day for a parameter that is no date, a time of day for a date, a value of another type, a hidden
 * parameter nothing fills (it cannot be asked). A parameter left out of `params` takes no column: the lane's row is one
 * of its entries, whose columns (an id, a title) are not the new one's.
 */
export function scheduleAddProblems(add: ScheduleAdd, info: ActionInfo): string[] {
  const at = "options.add";
  const problems: string[] = [];
  for (const name of Object.keys(add.params)) {
    if (!findParameter(info.parameters, name))
      problems.push(`${at}: params の ${name} は actions/${info.name}.sql のパラメーターにありません（${info.parameters.map((p) => p.name).join("・") || "なし"}）`);
  }
  for (const p of info.parameters) {
    const key = Object.keys(add.params).find((k) => k.toLowerCase() === p.name.toLowerCase());
    const v = key === undefined ? undefined : add.params[key];
    if (typeof v === "object" && "day" in v) {
      if (p.type !== "date" && p.type !== "datetime") problems.push(`${at}: ${p.name} は ${p.type} なので、選んだ日（day）は入れられません（date か datetime のパラメーターに）`);
      else if (p.type === "date" && v.day !== true) problems.push(`${at}: ${p.name} は日付（date）なので、時刻を付けずに { "day": true } と書きます`);
    }
    if (typeof v === "object" && "value" in v && !valueFits(p, v.value)) problems.push(`${at}: ${p.name} は ${p.type} なので、{ "value": ${JSON.stringify(v.value)} } は入れられません`);
    if (p.hidden && !p.optional && (v === undefined || (typeof v === "object" && "value" in v && v.value === null)))
      problems.push(`${at}: actions/${info.name}.sql の ${p.name} は hidden なので、params に列か { "value": 値 } を書きます`);
  }
  return problems;
}

/** Whether a value written in `options.add` is one of the parameter's type (text as it is, the rest as text too). */
function valueFits(p: { type: ParamType }, x: string | number | boolean | null): boolean {
  if (x === null) return true;
  if (typeof x === "string") return p.type === "text" || fromText(p, x) !== undefined;
  if (typeof x === "number") return p.type === "number" ? Number.isFinite(x) : p.type === "integer" && Number.isSafeInteger(x);
  return p.type === "boolean";
}

/** The columns the options name that the result does not have (known once the dataset is read or described). */
export function scheduleColumnProblems(options: ScheduleOptions, fields: readonly string[]): string[] {
  const have = new Set(fields);
  const names = fields.join("、");
  const problems: string[] = [];
  for (const key of ["lane", "start", "end", "text", "color"] as const) {
    const name = options[key];
    if (name !== undefined && !have.has(name)) problems.push(`options.${key} の「${name}」は結果の列にありません（列: ${names}）`);
  }
  for (const name of options.details ?? []) if (!have.has(name)) problems.push(`options.details の「${name}」は結果の列にありません（列: ${names}）`);
  for (const a of options.actions ?? [])
    for (const name of actionColumns(a)) if (!have.has(name)) problems.push(`options.actions（「${a.label}」） の「${name}」は結果の列にありません（列: ${names}）`);
  for (const name of options.add ? scheduleAddColumns(options.add) : []) if (!have.has(name)) problems.push(`options.add の「${name}」は結果の列にありません（列: ${names}）`);
  return problems;
}

/** The parameters `options.period` names (from, then to or until). */
export function schedulePeriodParams(options: ScheduleOptions): string[] {
  const p = options.period;
  return p ? [p.from, (p.to ?? p.until)!] : [];
}

// ── Days as text (YYYY-MM-DD) ──

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const DAY = 86_400_000;

function fromUtc(t: number): string {
  const d = new Date(t);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function utcOf(day: string): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

/** A day `n` days after `day` (before, when negative). */
export function addDays(day: string, n: number): string {
  return fromUtc(utcOf(day) + n * DAY);
}

/** How many days from `a` to `b` (`b - a`). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utcOf(b) - utcOf(a)) / DAY);
}

/** The first day of the month `n` months after the month of `day`. */
export function monthStart(day: string, n = 0): string {
  const t = new Date(utcOf(day));
  return fromUtc(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + n, 1));
}

/** The last day of `day`'s month. */
export function monthEnd(day: string): string {
  return addDays(monthStart(day, 1), -1);
}

/** The day of the week: 0 Sunday … 6 Saturday. */
export function weekdayOf(day: string): number {
  return new Date(utcOf(day)).getUTCDay();
}

/** The days from `first` to `last`, both included. */
export function daysOf(first: string, last: string): string[] {
  const out: string[] = [];
  for (let d = first, n = 0; d <= last && n < 400; d = addDays(d, 1), n++) out.push(d);
  return out;
}

/** The days a view shows, from a day: 7 or 14 days from it, or its calendar month. */
export function periodOf(view: ScheduleView, from: string): { first: string; last: string } {
  if (view === "month") return { first: monthStart(from), last: monthEnd(from) };
  return { first: from, last: addDays(from, view === "week" ? 6 : 13) };
}

/** The view a period is (7 days, 14 days, a calendar month), if it is one. */
export function viewOf(first: string, last: string): ScheduleView | undefined {
  const n = daysBetween(first, last) + 1;
  if (first === monthStart(first) && last === monthEnd(first)) return "month";
  if (n === 7) return "week";
  if (n === 14) return "two-weeks";
  return undefined;
}

/**
 * The period before (‹, `-1`) or after (›, `1`): a month moves by a calendar month, any other period by its own
 * length.
 */
export function shiftPeriod(first: string, last: string, step: -1 | 1): { first: string; last: string } {
  if (viewOf(first, last) === "month") {
    const m = monthStart(first, step);
    return { first: m, last: monthEnd(m) };
  }
  const n = daysBetween(first, last) + 1;
  return { first: addDays(first, step * n), last: addDays(last, step * n) };
}

/** A value of a date or date-and-time column as its day and its time of day (`09:30`; none at midnight). */
export function dayAndTime(value: unknown): { day: string; time?: string } | undefined {
  if (value instanceof Date) {
    const t = value.getTime();
    if (!Number.isFinite(t)) return undefined;
    const day = fromUtc(t);
    const h = value.getUTCHours();
    const m = value.getUTCMinutes();
    const s = value.getUTCSeconds();
    return h || m || s ? { day, time: `${pad(h)}:${pad(m)}` } : { day };
  }
  if (typeof value !== "string") return undefined;
  // 2026-12-07, 2026/12/7, 2026-12-07 09:30, 2026-12-07T09:30:00.000 (as SQLite and text columns keep them)
  const m = /^\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?\s*$/.exec(value);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const day = fromUtc(t);
  // (not a day on the calendar: 2026-02-30)
  if (day !== `${pad(y, 4)}-${pad(mo)}-${pad(d)}`) return undefined;
  const h = Number(m[4] ?? 0);
  const min = Number(m[5] ?? 0);
  const s = Number(m[6] ?? 0);
  if (h > 23 || min > 59 || s > 59) return undefined;
  return h || min || s ? { day, time: `${pad(h)}:${pad(min)}` } : { day };
}

// ── Which entry goes in which cell ──

/** One row of the dataset as an entry. */
export interface ScheduleEntry {
  row: Row;
  /** Its place in the rows (keeps the SQL's order among entries at the same time). */
  index: number;
  lane: string;
  first: string;
  last: string;
  /** Its start time on its first day, its end time on its last (none: all day). */
  startTime?: string;
  endTime?: string;
}

/** An entry in one day's cell: whether it starts or ends that day (a trip of several days shows on each). */
export interface SchedulePiece {
  entry: ScheduleEntry;
  starts: boolean;
  ends: boolean;
}

export interface ScheduleLayout {
  /** The lanes, in the order their first row comes (the SQL's ORDER BY): lanes without entries too. */
  lanes: string[];
  /** Lane → day → the entries in that cell (all-day first, then by time). */
  cells: Map<string, Map<string, SchedulePiece[]>>;
  /** Rows whose start is not a date (left out). */
  invalid: number;
}

/** The text of a lane's value (none: `（空欄）`). */
export function laneOf(value: unknown): string {
  if (value === null || value === undefined || value === "") return "（空欄）";
  if (value instanceof Date) return fromUtc(value.getTime());
  return String(value);
}

/**
 * The rows as entries in the cells of these days. A row whose start is empty only names its lane (a person with no
 * entries in the period: `LEFT JOIN` the people). An end before the start counts as the start's day.
 */
export function scheduleLayout(rows: readonly Row[], options: Pick<ScheduleOptions, "lane" | "start" | "end">, days: readonly string[]): ScheduleLayout {
  const lanes: string[] = [];
  const seen = new Set<string>();
  const cells = new Map<string, Map<string, SchedulePiece[]>>();
  let invalid = 0;
  const shown = new Set(days);
  const first = days[0];
  const last = days[days.length - 1];
  rows.forEach((row, index) => {
    const lane = laneOf(row[options.lane]);
    if (!seen.has(lane)) {
      seen.add(lane);
      lanes.push(lane);
    }
    const raw = row[options.start];
    if (raw === null || raw === undefined || raw === "") return;
    const s = dayAndTime(raw);
    if (!s) {
      invalid++;
      return;
    }
    const e = options.end !== undefined ? dayAndTime(row[options.end]) : undefined;
    const end = e && e.day >= s.day ? e : undefined;
    const entry: ScheduleEntry = {
      row,
      index,
      lane,
      first: s.day,
      last: end?.day ?? s.day,
      ...(s.time ? { startTime: s.time } : {}),
      ...(end?.time ? { endTime: end.time } : {}),
    };
    if (first === undefined || last === undefined || entry.last < first || entry.first > last) return;
    let byDay = cells.get(lane);
    if (!byDay) cells.set(lane, (byDay = new Map()));
    const from = entry.first < first ? first : entry.first;
    const to = entry.last > last ? last : entry.last;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (!shown.has(d)) continue;
      let pieces = byDay.get(d);
      if (!pieces) byDay.set(d, (pieces = []));
      pieces.push({ entry, starts: d === entry.first, ends: d === entry.last });
    }
  });
  // All day (or going on from the day before) first, then by the time it starts, then as the SQL had them.
  const timeIn = (p: SchedulePiece) => (p.starts ? (p.entry.startTime ?? "") : "");
  for (const byDay of cells.values()) {
    for (const pieces of byDay.values()) pieces.sort((a, b) => timeIn(a).localeCompare(timeIn(b)) || a.entry.index - b.entry.index);
  }
  return { lanes, cells, invalid };
}

/**
 * The colors of the `color` column's values: those `colors` gives, then the free series colors in the order the
 * values first come (kept in `assigned`, so a value keeps its color as the period moves). Past eight, gray.
 */
export function scheduleColor(value: string, colors: Record<string, ScheduleColor>, assigned: Map<string, ScheduleColor>): ScheduleColor {
  const given = Object.hasOwn(colors, value) ? colors[value] : undefined;
  if (given) return given;
  const had = assigned.get(value);
  if (had) return had;
  const taken = new Set<ScheduleColor>([...Object.values(colors), ...assigned.values()]);
  const next = SCHEDULE_COLORS.slice(0, 8).find((c) => !taken.has(c)) ?? "gray";
  assigned.set(value, next);
  return next;
}
