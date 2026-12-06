/**
 * A table cell that opens another dashboard (a column's `open`, SSRS's drill-through): the values it passes. Apart
 * from the table so the rules can be tested without a browser.
 */
import { checkParamValues, choiceValue, paramText, type DashboardParam, type ParamScalar, type ParamValue, type Row, type TableOpen } from "devbi";

/** A row's value as a parameter's type (a number to a text parameter as its digits). Undefined: none, or it does not fit. */
export function typedValue(p: DashboardParam, raw: unknown): Exclude<ParamScalar, null> | undefined {
  const v = choiceValue(raw, p);
  if (v === undefined) return undefined;
  const one = checkParamValues([{ ...p, multiple: false }], { [p.name]: p.type === "text" ? paramText(v) : v }).values[p.name];
  return one === null || one === undefined || Array.isArray(one) ? undefined : one;
}

/**
 * The other dashboard's values from a row's cell in a column with `open`: the row's values (as that dashboard's
 * types), this dashboard's (`valueOf`) and the written ones. Undefined when the cell, or a value the row is to pass,
 * is empty or does not fit: opening with that parameter's default instead could read far more than the row's.
 * `target`: the other dashboard's parameters; every name in `open.params` is one of them (any case).
 */
export function openValues(
  open: TableOpen,
  target: readonly DashboardParam[],
  row: Row,
  column: string,
  valueOf: (param: string) => ParamValue | undefined,
): Record<string, ParamValue> | undefined {
  const cell = row[column];
  if (cell === null || cell === undefined || cell === "") return undefined;
  const values: Record<string, ParamValue> = {};
  const given: Record<string, unknown> = {};
  for (const [name, from] of Object.entries(open.params)) {
    const p = target.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!p) return undefined;
    if (typeof from === "string") {
      const v = typedValue(p, row[from]);
      if (v === undefined) return undefined;
      values[p.name] = p.multiple ? [v] : v;
    } else given[p.name] = "param" in from ? valueOf(from.param) : from.value;
  }
  // (a list to a list parameter, one value to a list of one…; what does not fit is left to the default)
  Object.assign(values, checkParamValues(target, given).values);
  return values;
}
