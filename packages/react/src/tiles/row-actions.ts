// A dataset table's row buttons (options.actions, docs/design/write-back.md 7.1): what a button sends and asks for the
// rows it runs on. No React here (the table and its tests).
import { columnFor, fromText, rowValue, type ActionInfo, type ActionParameterInfo, type ParamValue, type Row, type ScheduleAdd, type TableAction } from "devbi";

/** A row button the viewer may use: its options and the action as api/schema lists it. */
export interface RowAction {
  a: TableAction;
  info: ActionInfo;
}

/** What a row button sends and asks: hidden parameters from the rows' columns, the others asked (the row's value first). */
export interface ActionStart {
  action: RowAction;
  inputs: ActionParameterInfo[];
  initial: Record<string, ParamValue | undefined>;
  fixed: Record<string, unknown>;
  rows: Row[];
}

/**
 * A row button's values from its rows (one, or the checked ones for `multiple`): the hidden parameters and a
 * `multiple` button's list parameters from the columns, the others to ask with the row's value first. A sentence when
 * a value it needs is empty.
 */
export function startOf(action: RowAction, rows: readonly Row[], columns: readonly string[]): ActionStart | string {
  const { a, info } = action;
  const fixed: Record<string, unknown> = {};
  const initial: Record<string, ParamValue | undefined> = {};
  for (const p of info.parameters) {
    const col = columnFor(a, p, columns);
    if (col !== undefined && a.multiple && p.multiple) {
      const list = rows.map((r) => rowValue(p, r[col]));
      if (list.some((v) => v === undefined)) return `選んだ行に「${col}」が空の行があります`;
      fixed[p.name] = [...new Set(list)];
      continue;
    }
    if (p.hidden) {
      if (col === undefined) continue; // optional (tableActionProblems): sent as nothing
      const values = rows.map((r) => rowValue(p, r[col]));
      const v = values[0];
      if (values.some((x) => x !== v)) return `選んだ行で「${col}」の値が違います（1 つの値しか送れません）`;
      if (v === undefined) {
        if (!p.optional) return `この行の「${col}」が空なので、${a.label}はできません`;
        fixed[p.name] = null;
      } else fixed[p.name] = p.multiple ? [v] : v;
      continue;
    }
    if (col !== undefined && rows.length === 1) {
      // the row's value, empty when its cell is (not the parameter's default: 直す starts from what is there)
      const v = rowValue(p, rows[0]![col]);
      initial[p.name] = v === undefined ? null : p.multiple ? [v] : v;
    }
  }
  const inputs = info.parameters.filter((p) => !p.hidden && !Object.hasOwn(fixed, p.name));
  return { action, inputs, initial, fixed, rows: [...rows] };
}

/**
 * The width of a cell of buttons with these labels (12px text, 8px padding each side, 4px between, the cell's 16px;
 * on a touch screen 12px padding, action-styles.ts).
 */
export const buttonsWidth = (labels: readonly string[], touch = false) =>
  Math.max(56, labels.reduce((w, l) => w + l.length * 12 + (touch ? 26 : 18), 0) + 4 * Math.max(0, labels.length - 1) + 16);

/** Where the schedule's add was pressed: the day, and the lane when one was (a cell, or the one picked on a phone). */
export interface AddAt {
  day: string;
  /** One of the lane's rows (its columns that are the lane's own: a person's id). */
  lane?: Row;
  /** The lane column's label, to say what to pick first (担当者). */
  laneLabel: string;
  /** Said in the box above its inputs: the day and the lane (12/8（火）、佐藤 健). */
  about: string;
}

/**
 * What the schedule's add (`options.add`) sends and asks: only what its `params` say (a column of the lane's row, the
 * day chosen, a value written), never a column of the same name, the lane's row being one of its entries. Hidden
 * parameters are sent as they are, the others asked with these values first; the box always opens (a stray click adds
 * nothing). A sentence when a hidden value is missing.
 */
export function addStartOf(add: ScheduleAdd, info: ActionInfo, at: AddAt): ActionStart | string {
  const fixed: Record<string, unknown> = {};
  const initial: Record<string, ParamValue | undefined> = {};
  for (const p of info.parameters) {
    const key = Object.keys(add.params).find((k) => k.toLowerCase() === p.name.toLowerCase());
    const written = key === undefined ? undefined : add.params[key];
    let v: ParamValue | undefined;
    if (written !== undefined && typeof written === "object" && "day" in written) v = p.type === "datetime" ? `${at.day}T${written.day === true ? "00:00" : written.day}` : at.day;
    else if (written !== undefined && typeof written === "object") {
      const x = written.value;
      v = x === null ? null : typeof x === "string" && p.type !== "text" ? (fromText(p, x) ?? undefined) : x;
    } else if (written !== undefined && at.lane) v = rowValue(p, at.lane[written]);
    if (p.multiple && v !== undefined && v !== null && !Array.isArray(v)) v = [v];
    if (p.hidden) {
      if (v !== undefined && v !== null) fixed[p.name] = v;
      else if (!p.optional)
        return `${p.label ?? p.name}を決められないので、${add.label}はできません（${typeof written === "string" && at.lane ? `「${written}」が空です` : `先に${at.laneLabel}を選んでください`}）`;
      else fixed[p.name] = null;
    } else if (v !== undefined) initial[p.name] = v;
  }
  const inputs = info.parameters.filter((p) => !p.hidden);
  return { action: { a: { label: add.label, action: add.action, kind: "primary", multiple: false, confirm: at.about }, info }, inputs, initial, fixed, rows: at.lane ? [at.lane] : [] };
}
