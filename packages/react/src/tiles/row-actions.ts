// A dataset table's row buttons (options.actions, docs/design/write-back.md 7.1): what a button sends and asks for the
// rows it runs on. No React here (the table and its tests).
import { columnFor, rowValue, type ActionInfo, type ActionParameterInfo, type ParamValue, type Row, type TableAction } from "devbi";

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

/** The width of a cell of buttons with these labels (12px text, 8px padding each side, 4px between, the cell's 16px). */
export const buttonsWidth = (labels: readonly string[]) => Math.max(56, labels.reduce((w, l) => w + l.length * 12 + 18, 0) + 4 * Math.max(0, labels.length - 1) + 16);
