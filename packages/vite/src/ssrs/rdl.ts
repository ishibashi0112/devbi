/**
 * What an SSRS report definition (.rdl; the 2005, 2008, 2010 and 2016 schemas) says, as far as DevBI can use it:
 * data sources, datasets (the query, its parameters, its fields), report parameters, and the tables in the body.
 * Elements are read by their names without namespaces, so every schema version reads the same way.
 */
import { at, child, children, descendants, parseXml, textAt, xmlText, type XmlElement } from "./xml.js";

export interface RdlDataSource {
  name: string;
  /** A shared data source (`/Data Sources/販売DB`): its path on the report server. */
  reference?: string;
  /** An embedded one's provider: `SQL`, `ORACLE`, `OLEDB`, `ODBC`, `SQLAS`… */
  provider?: string;
  /** An embedded one's connection string (no password: the report server keeps credentials apart). */
  connectString?: string;
}

export interface RdlQueryParameter {
  /** As the query writes it: `@Year` (SQL Server), `:Year` (Oracle), or a name for `?` (OLE DB, ODBC). */
  name: string;
  /** An expression (`=Parameters!Year.Value`) or a literal value. */
  value: string;
  line: number;
}

export interface RdlField {
  /** The name the report uses (`Fields!Amount.Value`). */
  name: string;
  /** The query's column. Undefined: a calculated field (`value`). */
  dataField?: string;
  /** A calculated field's expression. */
  value?: string;
  /** `System.Decimal`, `System.DateTime`…, when the designer recorded it. */
  typeName?: string;
}

export interface RdlDataSet {
  name: string;
  line: number;
  dataSource?: string;
  /** A shared dataset (`/Datasets/地域`): its path on the report server. */
  sharedDataSet?: string;
  /** `Text` (default), `StoredProcedure` or `TableDirect`. */
  commandType: string;
  commandText: string;
  queryParameters: RdlQueryParameter[];
  fields: RdlField[];
  /** How many filters the dataset applies after the query (DevBI has none: they go into the SQL). */
  filters: number;
}

/** A parameter's value as written in `<Value>`: text (an expression when it starts with `=`), or null (`xsi:nil`). */
export type RdlValue = string | null;

export interface RdlParameter {
  name: string;
  line: number;
  /** `String` (default), `Integer`, `Float`, `DateTime`, `Boolean`. */
  dataType: string;
  nullable: boolean;
  allowBlank: boolean;
  multiValue: boolean;
  hidden: boolean;
  /** Undefined: no `<Prompt>` (an internal parameter when hidden). */
  prompt?: string;
  defaults?: { values: RdlValue[] } | { dataSet: string; valueField: string };
  validValues?: { values: { value: RdlValue; label?: string }[] } | { dataSet: string; valueField: string; labelField?: string };
}

export type RdlAction =
  | { kind: "drillthrough"; report: string; params: { name: string; value: string; omit?: string }[] }
  | { kind: "hyperlink"; value: string }
  | { kind: "bookmark"; value: string };

export interface RdlCell {
  /** The column it starts at (0-based) and how many it spans. */
  col: number;
  span: number;
  /** A text box: its text runs' values (expressions or literal text). */
  runs?: string[];
  format?: string;
  actions: RdlAction[];
  /** Not a text box: the item's type (`Image`, `Chart`, `Subreport`, `Tablix`…). */
  other?: string;
}

export interface RdlTable {
  /** The labels' row (the last row above the details outside every group, without aggregates), by column. */
  header?: RdlCell[];
  /** The first row of the details. */
  detail?: RdlCell[];
  /** How many rows the details have (more than one cannot be one table row). */
  detailRows: number;
  /** The groups around the details, outermost first (not the details group itself). */
  groups: { name: string; expressions: string[]; filters: number; sorts: number }[];
  /**
   * Rows outside the details: `group` in a group (its header or footer); `total` outside every group, below the
   * details or (`above`) a row of aggregates above them.
   */
  others: { role: "group" | "total"; cells: RdlCell[]; above?: boolean }[];
  /** Columns that are groups too (a matrix): one table row per detail cannot show them. */
  matrix: boolean;
  /** Hidden columns: `true`, or the expression that hides them. */
  hidden: Map<number, string>;
  columns: number;
  /** Filters and sorts on the table and its details. */
  filters: number;
  sorts: number;
  /** Whether the details group is missing (a table of static rows only). */
  noDetails: boolean;
}

export interface RdlItem {
  /** `Tablix`, `Table` (2005), `Matrix`, `List`, `Chart`, `Subreport`, `Gauge`, `Map`… */
  type: string;
  name: string;
  line: number;
  dataSet?: string;
  /** Position in the body (inches): items are placed top to bottom, then left to right. */
  top: number;
  left: number;
  /** A table DevBI can read (`Tablix` that is not a matrix or a list, or a 2005 `Table`). */
  table?: RdlTable;
  /** The reports its cells open (drill-throughs) when it is not such a table (a matrix, a list): they do not move. */
  drills?: string[];
}

export interface RdlReport {
  /** `2005/01`, `2008/01`, `2010/01`, `2016/01`… (from the namespace), or `?`. */
  schema: string;
  language?: string;
  /** Whether it has custom code (`<Code>`) or references assemblies: `Code.X()` in expressions cannot move. */
  code: boolean;
  dataSources: RdlDataSource[];
  dataSets: RdlDataSet[];
  parameters: RdlParameter[];
  items: RdlItem[];
  /** The reports it shows inside it (`<Subreport>`'s `ReportName`: a name in its folder, or a path), each once. */
  subreports?: string[];
}

export class RdlError extends Error {}

const bool = (el: XmlElement | undefined, name: string) => /^\s*true\s*$/i.test(child(el, name)?.text ?? "");

/** A size such as `2.5cm`, `1in`, `10mm`, `12pt`, `1pc` in inches (0 when it cannot be read). */
export function inches(size: string | undefined): number {
  const m = /^\s*(-?[0-9.]+)\s*(in|cm|mm|pt|pc)\s*$/i.exec(size ?? "");
  if (!m) return 0;
  const n = Number(m[1]);
  return n * ({ in: 1, cm: 1 / 2.54, mm: 1 / 25.4, pt: 1 / 72, pc: 1 / 6 }[m[2]!.toLowerCase() as "in"] ?? 0);
}

function valueOf(el: XmlElement): RdlValue {
  return /^\s*true\s*$/i.test(el.attrs["nil"] ?? "") ? null : el.text;
}

function readDataSource(el: XmlElement): RdlDataSource {
  const name = el.attrs["Name"] ?? "";
  const reference = textAt(el, "DataSourceReference")?.trim();
  if (reference) return { name, reference };
  const props = child(el, "ConnectionProperties");
  return {
    name,
    ...(props && textAt(props, "DataProvider") ? { provider: textAt(props, "DataProvider")!.trim() } : {}),
    ...(props && textAt(props, "ConnectString") !== undefined ? { connectString: textAt(props, "ConnectString")!.trim() } : {}),
  };
}

function readDataSet(el: XmlElement): RdlDataSet {
  const query = child(el, "Query");
  const shared = child(el, "SharedDataSet");
  const params = children(child(query ?? shared, "QueryParameters"), "QueryParameter").map((p) => ({
    name: p.attrs["Name"] ?? "",
    value: textAt(p, "Value") ?? "",
    line: p.line,
  }));
  const fields = children(child(el, "Fields"), "Field").map((f): RdlField => {
    const dataField = textAt(f, "DataField");
    const value = textAt(f, "Value");
    const typeName = textAt(f, "TypeName");
    return {
      name: f.attrs["Name"] ?? "",
      ...(dataField !== undefined ? { dataField } : {}),
      ...(value !== undefined && dataField === undefined ? { value } : {}),
      ...(typeName ? { typeName: typeName.trim() } : {}),
    };
  });
  return {
    name: el.attrs["Name"] ?? "",
    line: el.line,
    ...(textAt(query, "DataSourceName") ? { dataSource: textAt(query, "DataSourceName")!.trim() } : {}),
    ...(shared ? { sharedDataSet: (textAt(shared, "SharedDataSetReference") ?? "").trim() } : {}),
    commandType: (textAt(query, "CommandType") ?? "Text").trim(),
    commandText: (textAt(query, "CommandText") ?? "").replace(/\r\n?/g, "\n"),
    queryParameters: params,
    fields,
    filters: children(child(el, "Filters"), "Filter").length,
  };
}

function readParameter(el: XmlElement): RdlParameter {
  const def = child(el, "DefaultValue");
  const valid = child(el, "ValidValues");
  const ref = (r: XmlElement | undefined) => r && { dataSet: textAt(r, "DataSetName")?.trim() ?? "", valueField: textAt(r, "ValueField")?.trim() ?? "" };
  const defaultRef = ref(child(def, "DataSetReference"));
  const validRef = child(valid, "DataSetReference");
  const prompt = child(el, "Prompt");
  return {
    name: el.attrs["Name"] ?? "",
    line: el.line,
    dataType: (textAt(el, "DataType") ?? "String").trim(),
    nullable: bool(el, "Nullable"),
    allowBlank: bool(el, "AllowBlank"),
    multiValue: bool(el, "MultiValue"),
    hidden: bool(el, "Hidden"),
    ...(prompt ? { prompt: prompt.text } : {}),
    ...(defaultRef ? { defaults: defaultRef } : def ? { defaults: { values: children(child(def, "Values"), "Value").map(valueOf) } } : {}),
    ...(validRef
      ? {
          validValues: {
            ...ref(validRef)!,
            ...(textAt(validRef, "LabelField")?.trim() ? { labelField: textAt(validRef, "LabelField")!.trim() } : {}),
          },
        }
      : valid
        ? {
            validValues: {
              values: children(child(valid, "ParameterValues"), "ParameterValue").map((v) => {
                const value = child(v, "Value");
                const label = textAt(v, "Label");
                return { value: value ? valueOf(value) : null, ...(label !== undefined ? { label } : {}) };
              }),
            },
          }
        : {}),
  };
}

function readActions(el: XmlElement | undefined): RdlAction[] {
  if (!el) return [];
  // 2008+: <ActionInfo><Actions><Action>; 2005: <Action> right in the text box.
  const actions = [...children(at(el, "ActionInfo/Actions"), "Action"), ...children(el, "Action")];
  return actions.flatMap((a): RdlAction[] => {
    const drill = child(a, "Drillthrough");
    if (drill) {
      return [
        {
          kind: "drillthrough",
          report: (textAt(drill, "ReportName") ?? "").trim(),
          params: children(child(drill, "Parameters"), "Parameter").map((p) => ({
            name: p.attrs["Name"] ?? "",
            value: textAt(p, "Value") ?? "",
            ...(textAt(p, "Omit") !== undefined ? { omit: textAt(p, "Omit")!.trim() } : {}),
          })),
        },
      ];
    }
    const link = textAt(a, "Hyperlink");
    if (link !== undefined) return [{ kind: "hyperlink", value: link }];
    const mark = textAt(a, "BookmarkLink");
    if (mark !== undefined) return [{ kind: "bookmark", value: mark }];
    return [];
  });
}

/** A text box's runs, format and actions (2008+: paragraphs and text runs; 2005: one `<Value>`). */
function readTextbox(tb: XmlElement, col: number, span: number): RdlCell {
  const paragraphs = children(child(tb, "Paragraphs"), "Paragraph");
  const runs = paragraphs.flatMap((p) => children(child(p, "TextRuns"), "TextRun"));
  const format = runs.map((r) => textAt(r, "Style/Format")).find((f) => f !== undefined && f !== "") ?? textAt(tb, "Style/Format");
  return {
    col,
    span,
    runs: runs.length ? runs.map((r) => textAt(r, "Value") ?? "") : textAt(tb, "Value") !== undefined ? [textAt(tb, "Value")!] : [],
    ...(format ? { format: format.trim() } : {}),
    actions: [...readActions(tb), ...runs.flatMap((r) => readActions(r))],
  };
}

/** Whether a row has an aggregate (`=Sum(…)`, `=CountRows()`…): a totals row, not the labels. */
const AGGREGATE = /^\s*=.*\b(Sum|Avg|Min|Max|Count|CountRows|CountDistinct|StDev|StDevP|Var|VarP|Aggregate)\s*\(/i;
const hasAggregate = (cells: RdlCell[]) => cells.some((c) => c.runs?.some((r) => AGGREGATE.test(r)));

/** The item in a cell: a text box, or something else (its type). */
function readCellItem(container: XmlElement | undefined, col: number, span: number): RdlCell | undefined {
  const item = container?.children.find((c) => c.name !== "ColSpan" && c.name !== "RowSpan");
  if (!item) return undefined;
  if (item.name === "Textbox") return readTextbox(item, col, span);
  return { col, span, actions: [], other: item.name };
}

interface Member {
  group?: { name: string; expressions: string[]; filters: number };
  sorts: number;
  hidden?: string;
  members: Member[];
}

function readMembers(el: XmlElement | undefined): Member[] {
  return children(child(el, "TablixMembers"), "TablixMember").map((m) => {
    const g = child(m, "Group");
    const hidden = textAt(m, "Visibility/Hidden");
    return {
      ...(g
        ? {
            group: {
              name: g.attrs["Name"] ?? "",
              expressions: children(child(g, "GroupExpressions"), "GroupExpression").map((e) => e.text),
              filters: children(child(g, "Filters"), "Filter").length,
            },
          }
        : {}),
      sorts: children(child(m, "SortExpressions"), "SortExpression").length,
      ...(hidden !== undefined && hidden.trim() !== "" && !/^\s*false\s*$/i.test(hidden) ? { hidden: hidden.trim() } : {}),
      members: readMembers(m),
    };
  });
}

/** The leaves of a hierarchy, each with the members above it (outermost first, itself last). */
function leaves(members: Member[], above: Member[] = []): Member[][] {
  return members.flatMap((m) => (m.members.length ? leaves(m.members, [...above, m]) : [[...above, m]]));
}

function readTablix(el: XmlElement): RdlTable {
  const body = child(el, "TablixBody");
  const columns = children(child(body, "TablixColumns"), "TablixColumn").length;
  const rows = children(child(body, "TablixRows"), "TablixRow").map((r) =>
    children(child(r, "TablixCells"), "TablixCell").flatMap((c, col) => {
      const contents = child(c, "CellContents");
      const span = Number(textAt(contents, "ColSpan") ?? "1") || 1;
      const cell = readCellItem(contents, col, span);
      return cell ? [cell] : [];
    }),
  );
  const rowLeaves = leaves(readMembers(child(el, "TablixRowHierarchy")));
  const colLeaves = leaves(readMembers(child(el, "TablixColumnHierarchy")));
  const matrix = colLeaves.some((path) => path.some((m) => m.group));
  const hidden = new Map<number, string>();
  colLeaves.forEach((path, i) => {
    const h = path.map((m) => m.hidden).find((x) => x !== undefined);
    if (h !== undefined) hidden.set(i, h);
  });
  const isDetails = (m: Member) => m.group !== undefined && m.group.expressions.length === 0;
  const detailAt = rowLeaves.findIndex((path) => path.some(isDetails));
  const table: RdlTable = {
    detailRows: rowLeaves.filter((path) => path.some(isDetails)).length,
    groups: [],
    others: [],
    matrix,
    hidden,
    columns,
    filters: children(child(el, "Filters"), "Filter").length,
    sorts: children(child(el, "SortExpressions"), "SortExpression").length,
    noDetails: detailAt < 0,
  };
  if (detailAt >= 0) {
    const path = rowLeaves[detailAt]!;
    table.detail = rows[detailAt] ?? [];
    table.groups = path.filter((m) => m.group && !isDetails(m)).map((m) => ({ ...m.group!, sorts: m.sorts }));
    const details = path.find(isDetails)!;
    table.filters += details.group!.filters;
    table.sorts += details.sorts;
    // The labels: the static row (outside every group) closest above the details that is not a row of totals.
    for (let i = detailAt - 1; i >= 0; i--) {
      if (rowLeaves[i]!.every((m) => !m.group) && !hasAggregate(rows[i] ?? [])) {
        table.header = rows[i] ?? [];
        break;
      }
    }
  }
  rowLeaves.forEach((path, i) => {
    if (i === detailAt || path.some(isDetails) || rows[i] === table.header) return;
    const inGroup = path.some((m) => m.group);
    if (inGroup) table.others.push({ role: "group", cells: rows[i] ?? [] });
    else if (detailAt >= 0 && i > detailAt) table.others.push({ role: "total", cells: rows[i] ?? [] });
    else if (detailAt >= 0 && hasAggregate(rows[i] ?? [])) table.others.push({ role: "total", cells: rows[i] ?? [], above: true });
  });
  return table;
}

/** A 2005 `<Table>`: header, details, table groups and footer rows. */
function readTable2005(el: XmlElement): RdlTable {
  const rowsOf = (section: XmlElement | undefined) =>
    children(child(section, "TableRows"), "TableRow").map((r) => {
      let col = 0;
      return children(child(r, "TableCells"), "TableCell").flatMap((c) => {
        const span = Number(textAt(c, "ColSpan") ?? "1") || 1;
        const cell = readCellItem(child(c, "ReportItems"), col, span);
        col += span;
        return cell ? [cell] : [];
      });
    });
  const cols = children(child(el, "TableColumns"), "TableColumn");
  const hidden = new Map<number, string>();
  cols.forEach((c, i) => {
    const h = textAt(c, "Visibility/Hidden");
    if (h !== undefined && h.trim() !== "" && !/^\s*false\s*$/i.test(h)) hidden.set(i, h.trim());
  });
  const headerRows = rowsOf(child(el, "Header"));
  const header = headerRows.filter((r) => !hasAggregate(r));
  const details = child(el, "Details");
  const detail = rowsOf(details);
  const groups = children(child(el, "TableGroups"), "TableGroup");
  const others: RdlTable["others"] = [];
  for (const g of groups) for (const s of ["Header", "Footer"]) for (const cells of rowsOf(child(g, s))) others.push({ role: "group", cells });
  for (const cells of headerRows.filter(hasAggregate)) others.push({ role: "total", cells, above: true });
  for (const cells of rowsOf(child(el, "Footer"))) others.push({ role: "total", cells });
  return {
    ...(header.length ? { header: header[header.length - 1]! } : {}),
    ...(detail.length ? { detail: detail[0]! } : {}),
    detailRows: detail.length,
    groups: groups.map((g) => {
      const grouping = child(g, "Grouping");
      return {
        name: grouping?.attrs["Name"] ?? "",
        expressions: children(child(grouping, "GroupExpressions"), "GroupExpression").map((e) => e.text),
        filters: children(child(grouping, "Filters"), "Filter").length,
        sorts: children(child(g, "Sorting"), "SortBy").length,
      };
    }),
    others,
    matrix: false,
    hidden,
    columns: cols.length,
    filters: children(child(el, "Filters"), "Filter").length + children(at(details, "Grouping/Filters"), "Filter").length,
    sorts: children(child(details, "Sorting"), "SortBy").length,
    noDetails: !details,
  };
}

const CONTAINERS = new Set(["Rectangle"]);
const IGNORED = new Set(["Textbox", "Line", "Image"]);

function readItems(reportItems: XmlElement | undefined, top = 0, left = 0, out: RdlItem[] = []): RdlItem[] {
  for (const el of reportItems?.children ?? []) {
    const t = top + inches(textAt(el, "Top"));
    const l = left + inches(textAt(el, "Left"));
    if (CONTAINERS.has(el.name)) {
      readItems(child(el, "ReportItems"), t, l, out);
      continue;
    }
    if (IGNORED.has(el.name)) continue;
    const item: RdlItem = {
      type: el.name,
      name: el.attrs["Name"] ?? "",
      line: el.line,
      ...(textAt(el, "DataSetName") ? { dataSet: textAt(el, "DataSetName")!.trim() } : {}),
      top: t,
      left: l,
    };
    if (el.name === "Tablix") {
      const table = readTablix(el);
      // A list (its details: a rectangle holding other items) is a Tablix too. An image or an indicator in a cell of
      // a table leaves the table a table (that cell is left for a person).
      const detail = table.detail ?? [];
      if (table.matrix) item.type = "Matrix";
      else if (detail.length && detail.every((c) => c.other === "Rectangle")) item.type = "List";
      else item.table = table;
    } else if (el.name === "Table") {
      item.table = readTable2005(el);
    }
    if (!item.table) {
      const drills = [...new Set(descendants(el, "Drillthrough").map((d) => (textAt(d, "ReportName") ?? "").trim()))];
      if (drills.length) item.drills = drills;
    }
    out.push(item);
  }
  return out;
}

/** Read a report definition (.rdl) from its bytes. Throws RdlError when it is not one. */
export function readRdl(bytes: Uint8Array): RdlReport {
  let root: XmlElement;
  try {
    root = parseXml(xmlText(bytes));
  } catch (e) {
    throw new RdlError(`XML として読めません: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (root.name !== "Report") throw new RdlError(`レポートの定義（<Report>）ではありません（<${root.qname}>）`);
  const ns = root.attrs["xmlns"] ?? "";
  const schema = /reporting\/(\d{4}\/\d{2})\/reportdefinition/.exec(ns)?.[1] ?? "?";
  const bodies = [child(root, "Body"), ...children(child(root, "ReportSections"), "ReportSection").map((s) => child(s, "Body"))].filter(
    (b): b is XmlElement => b !== undefined,
  );
  const items = bodies.flatMap((b) => readItems(child(b, "ReportItems")));
  items.sort((a, b) => a.top - b.top || a.left - b.left);
  const language = textAt(root, "Language")?.trim();
  const subreports = [...new Set(bodies.flatMap((b) => descendants(b, "Subreport")).map((s) => (textAt(s, "ReportName") ?? "").trim()))].filter(Boolean);
  return {
    schema,
    ...(language ? { language } : {}),
    code: child(root, "Code") !== undefined || child(root, "CodeModules") !== undefined || child(root, "Classes") !== undefined,
    dataSources: children(child(root, "DataSources"), "DataSource").map(readDataSource),
    dataSets: children(child(root, "DataSets"), "DataSet").map(readDataSet),
    parameters: children(child(root, "ReportParameters"), "ReportParameter").map(readParameter),
    items,
    ...(subreports.length ? { subreports } : {}),
  };
}
