import {
  createSpreadsheetGrid,
  columnAutosizeFeature,
  columnMenuFeature,
  conditionalFormatFeature,
  exportFeature,
  filteringFeature,
  findFeature,
  groupingFeature,
  serverSideFeature,
  toolPanelFeature,
  totalRowFeature,
  type GridColumn,
  type SpreadsheetGridHandle,
  type TotalRowCellContext,
} from "@ishibashi0112/spreadsheet-grid/lite";
import "@ishibashi0112/spreadsheet-grid/style.css";
import {
  dashboardParams,
  tableColumnProblems,
  tableColumns,
  tableOptions,
  withColumnOptions,
  type DashboardParam,
  type FieldInfo,
  type ParamValue,
  type Row,
  type TableAggregate,
  type TableColumnView,
  type TableOpen,
  type TileProps,
} from "devbi";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { apiFolder, makeFormatters, serverBlockOf, useDevbi, useParamsVersion, type TableExport } from "../context.js";
import { popups, useTheme } from "./grid-theme.js";
import { openValues, typedValue } from "./open.js";
import { aggregatesOf, ServerTable } from "./server-table.js";
import { dateKey, fromDateKey } from "./util.js";

// A report's table (a dataset: api/<name>.sql): more of spreadsheet-grid than the metrics files' table (filters,
// groups, totals, data bars, search, the column list, the server-side row model), so its own grid in its own chunk,
// loaded only with a dataset table on the page. The metrics files' table (GridTable) stays as small as it was.
const Grid = createSpreadsheetGrid({
  features: {
    columnMenu: columnMenuFeature,
    columnAutosize: columnAutosizeFeature,
    filtering: filteringFeature,
    grouping: groupingFeature,
    totalRow: totalRowFeature,
    conditionalFormat: conditionalFormatFeature,
    find: findFeature,
    export: exportFeature,
    toolPanel: toolPanelFeature,
    serverSide: serverSideFeature,
  },
});

type ValueKind = "number" | "date" | "boolean" | "text";

/** What a column holds: from its kind, or its first value (a `-- key:` number is a dimension). None: no value to tell. */
function valueKind(field: FieldInfo, rows: readonly Row[]): ValueKind | undefined {
  if (field.kind === "time") return "date";
  if (field.kind === "measure") return "number";
  for (const r of rows) {
    const v = r[field.name];
    if (v === null || v === undefined) continue;
    return typeof v === "number" ? "number" : v instanceof Date ? "date" : typeof v === "boolean" ? "boolean" : "text";
  }
  return undefined;
}

const FILTERS = { number: "numberSet", date: "dateSet", boolean: "textSet", text: "textSet" } as const;
// On the server a true / false column is filtered by its values (and blanks) only: "contains" has no SQL there.
const SERVER_FILTERS = { ...FILTERS, boolean: "set" } as const;

/**
 * A column as the grid shows it: the value it sorts, filters and finds by; the text from the dashboard's formats.
 * `server`: a server-side table's (the server filters, sorts and adds up; no groups).
 */
function gridColumn(v: TableColumnView, kind: ValueKind, format: TileProps["format"], server: boolean, link: ((r: Row) => boolean) | undefined): GridColumn<Row> {
  const { field: f, column: c } = v;
  const numeric = kind === "number";
  const style = c.style;
  return {
    key: f.name,
    title: f.label,
    width: c.width ?? (numeric ? 110 : 140),
    // A width written in the options is kept (fitting the widths to the data leaves it).
    ...(c.width !== undefined ? { suppressAutoSize: true } : {}),
    align: c.align ?? (numeric ? "right" : "left"),
    ...(c.pin ? { pinned: c.pin } : {}),
    ...(c.hidden ? { visible: false } : {}),
    // Every column can group from its menu ("この列でグループ化"); groupBy's group at first. Not on the server.
    ...(server ? {} : { rowGroup: v.group, groupLabel: "formatted" as const }),
    ...(c.filter !== false ? { filterType: (server ? SERVER_FILTERS : FILTERS)[kind] } : {}),
    // (on the server, the totals row's values come from the server: TOTAL_CAPTIONS)
    ...(v.agg && !server ? { aggFunc: v.agg } : {}),
    // A number that is a key (an order number) is not added up when cells are selected.
    ...(numeric && f.kind !== "measure" ? { selectionAggregate: false } : {}),
    ...(style
      ? { conditionalFormat: style === "bar" ? { dataBar: {} } : style === "scale" ? { colorScale: {} } : { chips: style.chips } }
      : {}),
    getValue: (r: Row) => {
      const x = r[f.name];
      if (x instanceof Date) return dateKey(x);
      if (typeof x === "boolean") return x ? "はい" : "いいえ";
      return x;
    },
    // A group's row and the totals row pass no row, only their value (a sum): format that.
    valueFormatter: ({ row, value }) => format(row ? row[f.name] : value, f.name),
    // Copy what is shown (¥1,200 / 2026/4/1): Excel reads these as numbers and dates.
    formatClipboardValue: (_value: unknown, row: Row) => format(row[f.name], f.name),
    // A cell that opens another dashboard (`open`) shows as a link: one with a value, in a row with every value to pass.
    ...(link ? { cellClassName: ({ row }: { row?: Row }) => (row && link(row) ? "devbi-link" : undefined) } : {}),
  };
}

/** A column's `open` as the table uses it: the other dashboard's parameters, or what is wrong. */
interface Opener {
  open: TableOpen;
  target: DashboardParam[];
  problem?: string;
}

/** What the totals row writes before a value that is not a sum (as the grid writes it in a table in the browser). */
const TOTAL_CAPTIONS: Partial<Record<TableAggregate, string>> = { avg: "平均", min: "最小", max: "最大", count: "個数" };

/** A number the API answered (a 64-bit integer comes as text). */
const numberOf = (x: unknown): number | undefined => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : undefined);

/** A data bar's or a color scale's range: from the server (every filtered row), not from the rows read so far. */
function withRange(c: GridColumn<Row>, totals: Record<string, Record<string, unknown>>): GridColumn<Row> {
  const f = c.conditionalFormat;
  const min = numberOf(totals[c.key]?.min);
  const max = numberOf(totals[c.key]?.max);
  if (!f || (!f.dataBar && !f.colorScale) || min === undefined || max === undefined) return c;
  return {
    ...c,
    conditionalFormat: {
      ...f,
      ...(f.dataBar ? { dataBar: { ...f.dataBar, min, max } } : {}),
      ...(f.colorScale ? { colorScale: { ...f.colorScale, min, max } } : {}),
    },
  };
}

/**
 * Widths for a server-side table's columns (the grid fits none to its values there): the widest of the header and
 * the first block's text, as the page draws it.
 */
function fitWidths(columns: GridColumn<Row>[], first: readonly Row[], format: TileProps["format"], font: string): GridColumn<Row>[] {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return columns;
  ctx.font = font;
  const width = (text: string) => ctx.measureText(text).width;
  return columns.map((c) => {
    if (c.suppressAutoSize) return c;
    let w = width(c.title ?? c.key) + 44; // the menu button and the sort and filter marks
    for (const r of first.slice(0, 100)) w = Math.max(w, width(format(r[c.key], c.key)) + 20);
    return { ...c, width: Math.min(400, Math.max(56, Math.ceil(w))) };
  });
}

/** A clicked row's value for a parameter (as its type; a list of one for a list). Undefined: none to put. */
function paramValueOf(p: DashboardParam, raw: unknown): ParamValue | undefined {
  const v = typedValue(p, raw);
  if (v === undefined) return p.optional && !p.multiple ? null : undefined;
  return p.multiple ? [v] : v;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The console warnings already given (a column's `open` to a dashboard that is not there): once each. */
const warned = new Set<string>();

/**
 * The `table` tile of a dataset (a report): the SQL's rows in a read-only spreadsheet-grid, with the columns, groups,
 * totals and styles of its `options`. The viewer sorts, filters (each column's menu, and the search box), groups and
 * shows hidden columns, all in the browser. `options.click` puts a clicked row's values in the dashboard's
 * parameters (a second click puts them back to their default). With `rows: "server"` the server filters, sorts and
 * adds up, and the table reads the rows in view (`rows` is then the first block: {@link serverBlockOf}).
 */
export function DatasetTable({ rows, fields: resultFields, tile, query }: TileProps) {
  const ctx = useDevbi();
  useParamsVersion();
  const ref = useRef<HTMLDivElement>(null);
  const grid = useRef<SpreadsheetGridHandle<Row>>(null);
  const theme = useTheme(ref);
  const { options, problems } = useMemo(() => tableOptions(tile.options), [tile.options]);
  // A server-side table: its first block (the tile's query read it so; otherwise every row, as a table in the browser).
  const block = options.rows === "server" ? serverBlockOf(rows) : undefined;
  const server = block !== undefined;
  // A result with no rows can say less about its columns (SQLite: an expression's type comes from its values, so
  // 金額 = qty * price is no longer a number): the columns as the last rows had them.
  const last = useRef(new Map<string, FieldInfo>());
  const settled = useMemo(() => {
    if (!rows.length) return resultFields.map((f) => last.current.get(f.name) ?? f);
    last.current = new Map(resultFields.map((f) => [f.name, f]));
    return resultFields;
  }, [resultFields, rows]);
  // The labels and formats of its options, here: a tile written out as code ("コードにする") passes its options to
  // this component itself.
  const fields = useMemo(() => withColumnOptions(settled, options), [settled, options]);
  const { format } = useMemo(() => makeFormatters(undefined, fields), [fields]);
  const missing = useMemo(() => (fields.length ? tableColumnProblems(options, fields.map((f) => f.name)) : []), [options, fields]);
  const views = useMemo(() => tableColumns(fields, options), [fields, options]);
  // The columns change with the result's columns and the options, not with each new set of rows: the viewer's
  // changes (pins, groups, shown columns) stay while the parameters change. A column with no value in these rows (none
  // at all, or only empty ones) keeps the kind it had.
  const known = useRef(new Map<string, ValueKind>());
  const kinds = views.map((v) => {
    const kind = valueKind(v.field, rows);
    if (kind) known.current.set(v.field.name, kind);
    return kind ?? known.current.get(v.field.name) ?? "text";
  });
  // Cells that open another dashboard (a column's `open`), where something can open one.
  const canOpen = ctx.openDashboard !== undefined;
  const openers = useMemo(() => {
    const out = new Map<string, Opener>();
    for (const c of options.columns ?? []) {
      if (!c.open) continue;
      const where = `options.columns の「${c.field}」の open`;
      const name = c.open.dashboard;
      const target = Object.hasOwn(ctx.project.dashboards, name) ? ctx.project.dashboards[name]! : undefined;
      if (!target) {
        // Not there (yet): the table shows, and the column's cells are not links.
        const text = `DevBI: ${where}: ダッシュボード ${name} がありません（dashboards/${name}.dash.json）。この列のセルはリンクにしません`;
        if (!warned.has(text)) {
          warned.add(text);
          console.warn(text);
        }
        continue;
      }
      const list = dashboardParams(target, ctx.project.datasets).params;
      const lost = Object.keys(c.open.params).filter((n) => !list.some((p) => p.name.toLowerCase() === n.toLowerCase()));
      const here = Object.values(c.open.params).flatMap((v) => (typeof v === "object" && "param" in v && !ctx.params.find(v.param) ? [v.param] : []));
      const problem = lost.length
        ? `${where}: ダッシュボード ${name} にパラメーター ${lost.join("、")} がありません${list.length ? `（あるのは ${list.map((p) => p.name).join("、")}）` : ""}`
        : here.length
          ? `${where}: このダッシュボードにパラメーター ${here.join("、")} がありません`
          : undefined;
      out.set(c.field, { open: c.open, target: list, ...(problem ? { problem } : {}) });
    }
    return out;
  }, [options.columns, ctx.project, ctx.params]);
  const linkColumns = canOpen ? [...openers].filter(([, o]) => !o.problem).map(([field]) => field) : [];
  // Whether a row's cell is a link (the columns keep one function: it reads the table as it is now).
  const isLink = useRef<(r: Row, column: string) => boolean>(() => false);
  const signature = JSON.stringify([views, kinds, server, linkColumns]);
  const base = useMemo(
    () => views.map((v, i) => gridColumn(v, kinds[i]!, format, server, linkColumns.includes(v.field.name) ? (r) => isLink.current(r, v.field.name) : undefined)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );
  const [columns, setColumns] = useState(base);
  const [shown, setShown] = useState(base);
  if (shown !== base) {
    setShown(base);
    setColumns(base);
  }
  // The grid fits no widths on the server: from the first block, in the table's font, before it is drawn.
  useLayoutEffect(() => {
    if (!server || !ref.current) return;
    const style = getComputedStyle(ref.current);
    setColumns((cols) => fitWidths(cols, rows, format, `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const info = query.dataset !== undefined && Object.hasOwn(ctx.project.datasets, query.dataset) ? ctx.project.datasets[query.dataset] : undefined;
  const key = info?.key?.length && info.key.every((k) => fields.some((f) => f.name === k)) ? info.key : undefined;

  // ── The server-side table: blocks from api/rows, lists from api/values, the totals row and the styles' ranges from
  // api/aggregate (every filtered row) ──
  const [totals, setTotals] = useState<Record<string, Record<string, unknown>>>({});
  const [messages, setMessages] = useState<{ rows?: string; totals?: string }>({});
  const setMessage = (what: "rows" | "totals", message: string | null) =>
    setMessages((m) => (m[what] === (message ?? undefined) ? m : { ...m, [what]: message ?? undefined }));
  const aggs = useMemo(
    () =>
      aggregatesOf(
        views.map((v, i) => ({ name: v.field.name, ...(v.agg ? { agg: v.agg } : {}), range: kinds[i] === "number" && (v.column.style === "bar" || v.column.style === "scale") })),
        options.totals,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature, options.totals],
  );
  const table = useRef<ServerTable | null>(null);
  if (block && !table.current) {
    const api = { apiUrl: apiFolder(ctx.project).apiUrl, fetch: ctx.project.fetch ?? fetch.bind(globalThis) };
    table.current = new ServerTable(rows, block, api, info?.key ?? [], aggs, setTotals, setMessage);
  }
  useEffect(() => table.current?.setAggregates(aggs), [aggs]);
  // Other parameters or 更新: a new first block. The table reads from the top again (counts and totals too).
  const firstRows = useRef(rows);
  useEffect(() => {
    if (!block || !table.current || firstRows.current === rows) return;
    firstRows.current = rows;
    setMessages({});
    table.current.restart(rows, block);
    grid.current?.scrollToTop();
    grid.current?.refreshServerSide();
  }, [rows, block]);
  const totalRow = useMemo(() => {
    if (!options.totals) return false;
    if (!server) return true;
    const values: Record<string, unknown> = {};
    const captions = new Map<string, string>();
    for (const v of views) {
      const x = v.agg ? totals[v.field.name]?.[v.agg] : undefined;
      if (x === undefined || x === null) continue;
      // A count is a number of rows, not of the column's format (¥).
      values[v.field.name] = v.agg === "count" ? (numberOf(x) ?? 0).toLocaleString("en-US") : (numberOf(x) ?? x);
      const caption = TOTAL_CAPTIONS[v.agg!];
      if (caption) captions.set(v.field.name, caption);
    }
    return {
      values,
      renderCell: ({ column, text }: TotalRowCellContext<Row>) => (
        <span className="ssg-total-value">
          {captions.has(column.key) && text !== "" && <span className="ssg-total-caption">{captions.get(column.key)}</span>}
          {text}
        </span>
      ),
    };
  }, [options.totals, server, views, totals]);
  const gridColumns = useMemo(() => (server ? columns.map((c) => withRange(c, totals)) : columns), [server, columns, totals]);

  // A click on a row: its columns' values into the dashboard's parameters.
  const click = useMemo(
    () => Object.entries(options.click?.params ?? {}).map(([param, column]) => ({ param, column, p: ctx.params.find(param) })),
    [options.click, ctx.params],
  );
  const unknown = click.filter((c) => !c.p).map((c) => c.param);
  const selected = (r: Row): boolean =>
    click.length > 0 && click.every(({ p, column }) => p !== undefined && same(ctx.params.value(p.name), paramValueOf(p, r[column])));
  const toggle = (r: Row) => {
    if (!click.length || unknown.length) return;
    if (selected(r)) {
      ctx.params.reset(click.map((c) => c.p!.name));
      return;
    }
    const values: Record<string, ParamValue> = {};
    for (const { p, column } of click) {
      const v = paramValueOf(p!, r[column]);
      if (v !== undefined) values[p!.name] = v;
    }
    ctx.params.setValues(values);
  };
  // A cell whose column has `open`: the other dashboard's values from its row, when it opens one.
  const valuesFrom = (r: Row, column: string): Record<string, ParamValue> | undefined => {
    const o = openers.get(column);
    return o && !o.problem && ctx.openDashboard ? openValues(o.open, o.target, r, column, (n) => ctx.params.value(n)) : undefined;
  };
  isLink.current = (r, column) => valuesFrom(r, column) !== undefined;
  const opensFrom = (r: Row, column: string): (() => void) | undefined => {
    const values = valuesFrom(r, column);
    const open = ctx.openDashboard;
    const o = openers.get(column);
    return values && open && o ? () => open(o.open.dashboard, values) : undefined;
  };
  const active = useRef<{ row: Row; column: string } | null>(null);
  // New rows (another parameter's value): the grid keeps its active cell's place without saying so, so Enter waits
  // until a cell is chosen again rather than act on a row no longer shown.
  useEffect(() => {
    active.current = null;
  }, [rows]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter / Space on the active cell clicks it (not with Shift, Ctrl, ⌘ or Alt); not in the search box or the find bar.
    if ((e.key !== "Enter" && e.key !== " ") || e.nativeEvent.isComposing || !active.current) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest("input, textarea, select, button, [contenteditable]")) return;
    const opens = opensFrom(active.current.row, active.current.column);
    if (!opens && !click.length) return;
    e.preventDefault();
    if (opens) opens();
    else toggle(active.current.row);
  };

  // What the Excel button writes: the table as the viewer has it (filtered, sorted, the columns shown; every row of a
  // collapsed group too, the grouping columns first).
  const byName = useMemo(() => new Map(fields.map((f) => [f.name, f])), [fields]);
  useEffect(() => {
    const dates = new Set(views.flatMap((v, i) => (kinds[i] === "date" ? [v.field.name] : [])));
    const shownFieldsOf = (cols: { key: string; title: string }[]) =>
      cols.flatMap((c) => {
        const f = byName.get(c.key);
        return f ? [{ ...f, label: c.title || f.label }] : [];
      });
    // A server-side table: every row its filters leave, in its order, and their totals, from the server.
    const readServer = async (): Promise<TableExport | undefined> => {
      const t = table.current;
      if (!grid.current || !t) return undefined;
      const state = grid.current.getState();
      const { columns: cols } = grid.current.getExportData({ scope: "view", rows: { start: 0, count: 1 } });
      const q = { columnFilters: state.filters.columnFilters, sort: state.sort, globalText: state.filters.globalText };
      const sums: Record<string, TableAggregate[]> = {};
      if (options.totals) for (const v of views) if (v.agg) sums[v.field.name] = [v.agg];
      const [{ rows: all }, added] = await Promise.all([t.readAll(q), Object.keys(sums).length ? t.sumsOf(q, sums) : undefined]);
      const out = all.map((r) => {
        const row: Row = {};
        for (const c of cols) {
          const v = r[c.key];
          row[c.key] = typeof v === "boolean" ? (v ? "はい" : "いいえ") : (v ?? null);
        }
        return row;
      });
      let total: Row | undefined;
      if (options.totals) {
        total = {};
        for (const v of views) if (v.agg) total[v.field.name] = numberOf(added?.[v.field.name]?.[v.agg]) ?? null;
      }
      return {
        fields: shownFieldsOf(cols),
        rows: out,
        ...(total ? { total } : {}),
        filtered: state.filters.globalText.trim() !== "" || Object.keys(state.filters.columnFilters).length > 0,
      };
    };
    const read = (): TableExport | undefined => {
      // Not drawn (an error in its place): the sheet writes the rows as they came.
      if (!grid.current) return undefined;
      const data = grid.current.getExportData({ scope: "view", includeTotalRow: options.totals });
      const state = grid.current.getState();
      const shownFields = shownFieldsOf(data.columns);
      const typed = (cells: { value: unknown }[]): Row => {
        const row: Row = {};
        data.columns.forEach((c, i) => {
          const v = cells[i]?.value;
          // Dates come back as the grid's text (dateKey): the sheet writes them as dates. はい / いいえ stay as shown.
          row[c.key] = typeof v === "string" && dates.has(c.key) ? (fromDateKey(v) ?? v) : ((v ?? null) as Row[string]);
        });
        return row;
      };
      const out: Row[] = [];
      let total: Row | undefined;
      data.rows.forEach((cells, i) => {
        if (data.rowKinds?.[i] === "total") total = typed(cells);
        else out.push(typed(cells));
      });
      return {
        fields: shownFields,
        rows: out,
        ...(total ? { total } : {}),
        filtered: (state.filters.globalText.trim() !== "" || Object.keys(state.filters.columnFilters).length > 0),
      };
    };
    const reader = server ? readServer : read;
    ctx.tables.set(tile.id, reader);
    return () => {
      if (ctx.tables.get(tile.id) === reader) ctx.tables.delete(tile.id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, tile.id, byName, options.totals, signature, server]);

  const problem =
    problems[0] ??
    missing[0] ??
    [...openers.values()].find((o) => o.problem)?.problem ??
    (unknown.length
      ? `options.click の ${unknown.join("、")} はこのダッシュボードのパラメーターにありません（dash.json の params に type を書くか、そのパラメーターを使うデータセットの表を置いてください）`
      : undefined);
  // The ref here too: the grid's light / dark is read from the first element drawn.
  if (problem)
    return (
      <div ref={ref} className="devbi-error">
        {problem}
      </div>
    );

  return (
    <div ref={ref} className={`devbi-grid-wrap${click.length ? " devbi-grid-clickable" : ""}${server ? " devbi-grid-server" : ""}`} onKeyDown={onKeyDown}>
      {server && (messages.rows || messages.totals) && (
        <div className="devbi-error devbi-grid-message" role="alert">
          {messages.rows ?? messages.totals}
        </div>
      )}
      <Grid<Row>
        // (the grid's rows are read once: a table that changes to or from the server is drawn again)
        key={server ? "server" : "client"}
        ref={grid}
        className="devbi-table-grid devbi-dataset-grid"
        classNames={popups}
        {...(server && table.current
          ? {
              dataSource: table.current.dataSource,
              getFilterOptions: table.current.filterOptions,
              serverSideRefetch: "keep" as const,
              onServerSideLoadError: (e: unknown) => setMessage("rows", e instanceof Error ? e.message : String(e)),
            }
          : { rows })}
        rowKeyGetter={key ? (r) => JSON.stringify(key.map((k) => (r[k] instanceof Date ? (r[k] as Date).getTime() : r[k]))) : undefined}
        columns={gridColumns}
        onColumnsChange={setColumns}
        readOnly
        showTopBar={options.search}
        // The search box alone; the filters in use show as chips under it (each with a ×).
        showTopBarSummary={false}
        globalFilterPlaceholder="表の中を検索"
        globalFilterMatch="both"
        showFilterChipBar
        // (on the server, Ctrl+F would find only the rows read so far: the search box searches them all)
        find={!server}
        showBottomBar={false}
        totalRow={totalRow}
        theme={theme}
        density="compact"
        height="100%"
        autoSizeColumns={server ? false : "onMount"}
        noRowsText="行がありません"
        ariaLabel={tile.title ?? tile.id}
        getRowClassName={(r) => (selected(r) ? "devbi-selected" : undefined)}
        onActiveCellChange={(cell) => {
          active.current = cell ? { row: cell.row, column: cell.columnKey } : null;
        }}
        onCellClick={({ row: r, columnKey, event }) => {
          // Shift / Ctrl / ⌘ + click extend or add to the selected cells for copying; they open and put nothing.
          if (event.shiftKey || event.ctrlKey || event.metaKey) return;
          const opens = opensFrom(r, columnKey);
          if (opens) opens();
          else toggle(r);
        }}
      />
    </div>
  );
}
