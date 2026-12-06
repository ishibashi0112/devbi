/**
 * The SSRS expressions (Visual Basic) DevBI can read: a field, a parameter, an aggregate of a field, the signed-in
 * user, a literal, and the usual "today"-based defaults. Anything else is left for a person (the notes say where).
 */

/** A name as SSRS writes it after `Fields!` / `Parameters!` (a .NET identifier, so letters of any language). */
const ID = String.raw`([\p{L}_][\p{L}\p{N}_]*)`;

const FIELD = new RegExp(String.raw`^=\s*Fields\s*!\s*${ID}\s*\.\s*Value\s*$`, "iu");
const PARAM = new RegExp(String.raw`^=\s*Parameters\s*!\s*${ID}\s*\.\s*Value\s*$`, "iu");
const AGG = new RegExp(String.raw`^=\s*(Sum|Avg|Min|Max|Count)\s*\(\s*Fields\s*!\s*${ID}\s*\.\s*Value\s*(?:,\s*"[^"]*"\s*)?\)\s*$`, "iu");
const COUNT_ROWS = /^=\s*CountRows\s*\(\s*(?:"[^"]*"\s*)?\)\s*$/i;

/** `=Fields!金額.Value` → `金額`. */
export function fieldRef(expr: string | undefined): string | undefined {
  return expr === undefined ? undefined : FIELD.exec(expr.trim())?.[1];
}

/** `=Parameters!Year.Value` → `Year`. */
export function paramRef(expr: string | undefined): string | undefined {
  return expr === undefined ? undefined : PARAM.exec(expr.trim())?.[1];
}

export type Agg = "sum" | "avg" | "min" | "max" | "count";

/** `=Sum(Fields!金額.Value)` → `{ fn: "sum", field: "金額" }`; `=CountRows()` → `{ fn: "count" }`. */
export function aggregateRef(expr: string | undefined): { fn: Agg; field?: string } | undefined {
  if (expr === undefined) return undefined;
  const t = expr.trim();
  if (COUNT_ROWS.test(t)) return { fn: "count" };
  const m = AGG.exec(t);
  return m ? { fn: m[1]!.toLowerCase() as Agg, field: m[2]! } : undefined;
}

/** `=User!UserID` (the signed-in Windows account, `CORP\yamada`). */
export function isUserId(expr: string | undefined): boolean {
  return expr !== undefined && /^=\s*User\s*!\s*UserID\s*$/i.test(expr.trim());
}

export function isExpression(text: string | null | undefined): boolean {
  return typeof text === "string" && text.trimStart().startsWith("=");
}

/** A literal inside an expression: `="関東"` → `関東`, `=10` → `10`, `=True` → `true`. Undefined for anything else. */
export function literalExpr(expr: string): string | undefined {
  const t = expr.trim().replace(/^=\s*/, "");
  const s = /^"((?:[^"]|"")*)"$/.exec(t);
  if (s) return s[1]!.replace(/""/g, '"');
  if (/^[+-]?[0-9]+(\.[0-9]+)?$/.test(t)) return t;
  if (/^(true|false)$/i.test(t)) return t.toLowerCase();
  return undefined;
}

const TODAY = String.raw`(?:today(?:\(\))?|now(?:\(\))?|datetime\.(?:today|now)|date\.(?:today|now))`;
const N = String.raw`([+-]?[0-9]{1,5})`;
const DAY_EXPRS: [RegExp, (m: RegExpExecArray) => string][] = [
  [new RegExp(`^${TODAY}$`), () => "today"],
  // DateAdd("d", -7, Today()), DateAdd(DateInterval.Day, -7, Today())
  [new RegExp(`^dateadd\\((?:"d"|"dd"|"y"|"dy"|dateinterval\\.day(?:ofyear)?),${N},${TODAY}\\)$`), (m) => days("today", Number(m[1]))],
  // Today().AddDays(-7), Today.AddDays(-7), DateTime.Today.AddDays(-7)
  [new RegExp(`^${TODAY}\\.adddays\\(${N}\\)$`), (m) => days("today", Number(m[1]))],
  // DateSerial(Year(Today()), Month(Today()), 1): this month's first day (and the months around it, and the last day before it)
  [new RegExp(`^dateserial\\(year\\(${TODAY}\\),month\\(${TODAY}\\)([+-]1)?,(1|0)\\)$`), (m) => monthWord(m[1], m[2])],
  // Today.AddDays(1 - Today.Day): this month's first day
  [new RegExp(`^${TODAY}\\.adddays\\(1-${TODAY}\\.day\\)$`), () => "month_start"],
  // DateSerial(Year(Today()), 1, 1): this year's first day
  [new RegExp(`^dateserial\\(year\\(${TODAY}\\),1,1\\)$`), () => "year_start"],
  [new RegExp(`^dateadd\\((?:"d"|dateinterval\\.day),${N},dateserial\\(year\\(${TODAY}\\),month\\(${TODAY}\\),1\\)\\)$`), (m) => days("month_start", Number(m[1]))],
];

function days(word: string, n: number): string {
  return n === 0 ? word : `${word}${n > 0 ? "+" : ""}${n}`;
}

function monthWord(offset: string | undefined, day: string | undefined): string {
  const word = offset === "-1" ? "previous_month_start" : offset === "+1" ? "next_month_start" : "month_start";
  // Day 0 is the day before the 1st.
  return day === "0" ? `${word}-1` : word;
}

/**
 * A default date written as an expression, in DevBI's words (`today`, `today-7`, `month_start`, `year_start`…).
 * Undefined when it is not one of the usual forms.
 */
export function dayWordOf(expr: string): string | undefined {
  const t = expr.trim().replace(/^=\s*/, "").replace(/\s+/g, "").toLowerCase();
  for (const [re, word] of DAY_EXPRS) {
    const m = re.exec(t);
    if (m) return word(m);
  }
  return undefined;
}

/** A date or date-time written as text (`2024-04-01`, `2024/4/1`, `2024-04-01T09:30:00`): `YYYY-MM-DD` and the time, if any but 0:00. */
export function dateLiteral(text: string): { date: string; time?: string } | undefined {
  const m = /^\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*$/.exec(text);
  if (!m) return undefined;
  const date = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) return undefined;
  const h = Number(m[4] ?? 0);
  const min = Number(m[5] ?? 0);
  const s = Number(m[6] ?? 0);
  if (h === 0 && min === 0 && s === 0) return { date };
  return { date, time: `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}${s ? `:${String(s).padStart(2, "0")}` : ""}` };
}

/**
 * A .NET format string of a number (`N0`, `C0`, `P1`, `#,##0.00`, `#,##0 kg`) in DevBI's format (Excel's), or none
 * (`G`, an expression, a date format), with a note when it was not moved. `currency`: the symbol `C` stands for (from the report's language).
 */
export function numberFormat(format: string, currency: string | undefined): { format?: string; note?: string } {
  const f = format.trim();
  if (f === "" || isExpression(f)) return isExpression(f) ? { note: `書式が式です（${f}）` } : {};
  const std = /^([NnCcPpFfDdEe])(\d{0,2})$/.exec(f);
  if (std) {
    const kind = std[1]!.toUpperCase();
    const digits = std[2] === "" ? undefined : Number(std[2]);
    const frac = (n: number) => (n > 0 ? `.${"0".repeat(n)}` : "");
    switch (kind) {
      case "N":
        return { format: `#,##0${frac(digits ?? 2)}` };
      case "F":
        return { format: `0${frac(digits ?? 2)}` };
      case "D":
        return { format: "0".repeat(Math.max(1, digits ?? 1)) };
      case "E":
        return { format: `0${frac(digits ?? 6)}E+000` };
      case "P":
        return { format: `0${frac(digits ?? 2)}%` };
      case "C":
        if (currency === undefined) return { format: `#,##0${frac(digits ?? 0)}`, note: `通貨の書式 ${f} の記号は付けていません（レポートの言語が分からないため）` };
        return { format: `${currency}#,##0${frac(digits ?? (currency === "¥" ? 0 : 2))}` };
    }
  }
  // Other standard formats: G and R (as the number is) need none, nor do those of dates (t, M, Y…); X, N100… have no Excel form.
  if (/^[A-Za-z]\d*$/.test(f)) return /^([GgRr]\d*|[tTMmYysuUoO])$/.test(f) ? {} : { note: `書式 ${f} は移していません` };
  // A custom format. Without 0 or # outside quotes it is a date or time format (yyyy/MM/dd, HH:mm): DevBI shows dates its own way.
  if (!/[0#]/.test(f.replace(/'[^']*'?|"[^"]*"?|\\./g, ""))) return {};
  // A number format: the same placeholders as Excel's. Text ('kg', "件", or letters as is: #,##0 kg) is "text" in DevBI.
  let out = "";
  let text = "";
  const flush = () => {
    if (text) out += `"${text}"`;
    text = "";
  };
  for (let i = 0; i < f.length; i++) {
    const c = f[i]!;
    if (c === "'" || c === '"') {
      const close = f.indexOf(c, i + 1);
      text += f.slice(i + 1, close < 0 ? f.length : close).replace(/"/g, "");
      i = close < 0 ? f.length : close;
      continue;
    }
    if (c === "\\") {
      text += (f[i + 1] ?? "").replace(/"/g, "");
      i++;
      continue;
    }
    // An exponent (0.00E+00) stays as it is.
    if ((c === "E" || c === "e") && /^[+-]?0/.test(f.slice(i + 1))) {
      flush();
      out += c;
      continue;
    }
    if (/[0#.,%‰;()\-+$¥￥€£ ]/.test(c)) {
      flush();
      out += c;
      continue;
    }
    text += c === '"' ? "" : c;
  }
  flush();
  return { format: out };
}
