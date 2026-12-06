/**
 * The parameters in a report's query text, so they can be written the DevBI way (`:name`): SQL Server's `@name`,
 * Oracle's `:name`, and OLE DB / ODBC's `?` (in the order of the query parameters). Quotes and comments are skipped.
 */

export type Marker = "@" | ":" | "?";

export interface Placeholder {
  /** Without the marker (`@Year` → `Year`). For `?`, its position (`0`, `1`…). */
  name: string;
  start: number;
  end: number;
}

const NAME_CHAR = /[\p{L}\p{N}_@#$]/u;
const NAME_START = /[\p{L}_]/u;

/** Where the placeholders are, outside quotes ('…', "…", […] for SQL Server) and comments (--, /* *\/). */
export function placeholders(sql: string, marker: Marker): Placeholder[] {
  const out: Placeholder[] = [];
  let i = 0;
  let position = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? sql.length : nl + 1;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      // SQL Server nests block comments.
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      i = j;
      continue;
    }
    if (c === "'" || c === '"' || (c === "[" && marker !== ":")) {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close) {
          if (sql[j + 1] === close) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      i = j + 1;
      continue;
    }
    if (marker === "?" && c === "?") {
      out.push({ name: String(position++), start: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === marker && marker !== "?") {
      const prev = sql[i - 1];
      // Not @@ROWCOUNT, not a name's own @ (a@b), not Oracle's := or PostgreSQL's ::.
      const after = sql[i + 1];
      if ((prev === undefined || !NAME_CHAR.test(prev)) && prev !== ":" && after !== undefined && NAME_START.test(after) && after !== "@") {
        let j = i + 1;
        while (j < sql.length && NAME_CHAR.test(sql[j]!) && !(marker === ":" && /[@#$]/.test(sql[j]!))) j++;
        out.push({ name: sql.slice(i + 1, j), start: i, end: j });
        i = j;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** The text with each placeholder replaced (by what `replace` returns for it; undefined keeps it). */
export function replacePlaceholders(sql: string, found: Placeholder[], replace: (p: Placeholder) => string | undefined): string {
  let out = "";
  let at = 0;
  for (const p of found) {
    const r = replace(p);
    if (r === undefined) continue;
    out += sql.slice(at, p.start) + r;
    at = p.end;
  }
  return out + sql.slice(at);
}
