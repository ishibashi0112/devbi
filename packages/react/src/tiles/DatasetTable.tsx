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
  tableActionProblems,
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
  whenMatches,
} from "devbi";
import { lazy, Suspense, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDevbiActions } from "../action-hooks.js";
import { ActionError, actionErrorText } from "../actions.js";
import { loadChunk } from "../chunk.js";
import { apiFolder, makeFormatters, serverBlockOf, useDevbi, useParamsVersion, type TableExport } from "../context.js";
import { injectActionStyles } from "./action-styles.js";
import { popups, useCoarsePointer, useTheme } from "./grid-theme.js";
import { buttonsWidth, startOf, type ActionStart, type RowAction } from "./row-actions.js";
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

/** The column of the row buttons (options.actions): a key no SQL result has. */
const ACTIONS_KEY = "\u0000devbi-actions";

// The box a row's button opens (its inputs, or its question): with the first one, in write-back's chunk.
const RowActionDialog = lazy(() => loadChunk(() => import("./ActionForm.js")).then((m) => ({ default: m.RowActionDialog })));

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
  const coarse = useCoarsePointer();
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

  // ── Row buttons (options.actions): those the viewer may run (api/schema; none on a server without write-back), in a
  // column of their own at the right; `multiple` ones above the table, for the rows checked ──
  const { list: actionList, error: actionListError } = useDevbiActions(!!options.actions?.length);
  useInsertionEffect(() => {
    if (options.actions?.length) injectActionStyles();
  }, [options.actions]);
  useEffect(() => {
    if (actionListError) console.warn(`DevBI: ${tile.id}: ${actionListError.message}（行のボタンを出しません）`);
  }, [actionListError, tile.id]);
  const fieldNames = useMemo(() => fields.map((f) => f.name), [fields]);
  const { rowActions, actionProblems } = useMemo(() => {
    const out: RowAction[] = [];
    const problems: string[] = [];
    if (!actionList?.supported) return { rowActions: out, actionProblems: problems };
    for (const a of options.actions ?? []) {
      const info = actionList.actions.get(a.action);
      // Not for this viewer (no role, nobody signed in): no button.
      if (!info) continue;
      if (info.error) {
        problems.push(`options.actions の「${a.label}」: actions/${a.action}.sql: ${info.error}`);
        continue;
      }
      const wrong = fieldNames.length ? tableActionProblems(a, info, fieldNames) : [];
      if (a.multiple && server) wrong.push(`options.actions の「${a.label}」: まとめて実行するボタン（multiple）は、行をブラウザで持つ表だけで使えます`);
      if (wrong.length) problems.push(...wrong);
      else out.push({ a, info });
    }
    return { rowActions: out, actionProblems: problems };
  }, [actionList, options.actions, fieldNames, server]);
  const single = rowActions.filter((x) => !x.a.multiple);
  const multiple = rowActions.filter((x) => x.a.multiple);
  // The buttons of a row (the column keeps one function: it reads the table as it is now).
  const rowButtons = useRef<(r: Row) => ReactNode>(() => null);
  const rowIds = useRef(new WeakMap<Row, number>());
  const nextRowId = useRef(0);
  const idOf = (r: Row) => {
    let id = rowIds.current.get(r);
    if (id === undefined) rowIds.current.set(r, (id = nextRowId.current++));
    return id;
  };
  const signature = JSON.stringify([views, kinds, server, linkColumns, single.map((x) => [x.a.label, x.a.action]), single.length ? coarse : false]);
  const base = useMemo(
    () => {
      const cols = views.map((v, i) => gridColumn(v, kinds[i]!, format, server, linkColumns.includes(v.field.name) ? (r) => isLink.current(r, v.field.name) : undefined));
      if (!single.length) return cols;
      const buttons: GridColumn<Row> = {
        key: ACTIONS_KEY,
        title: "操作",
        width: buttonsWidth(single.map((x) => x.a.label), coarse),
        suppressAutoSize: true,
        pinned: "right",
        // Not written to Excel or CSV, not added up when cells are selected.
        exportable: false,
        selectionAggregate: false,
        getValue: () => "",
        renderCell: ({ row }) => (row ? rowButtons.current(row) : null),
      };
      return [...cols, buttons];
    },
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
  // A row button pressed: its box (inputs or a question), or at once; then what came of it, above the table.
  const [asking, setAsking] = useState<ActionStart | null>(null);
  const [note, setNote] = useState<{ status?: string; error?: string } | null>(null);
  const [checked, setChecked] = useState<Row[]>([]);
  const busy = useRef(false);
  useEffect(() => {
    if (!note?.status || note.status.endsWith("…")) return;
    const t = setTimeout(() => setNote((n) => (n === note ? null : n)), 5000);
    return () => clearTimeout(t);
  }, [note]);
  // Other rows (another value, 更新, after an action): nothing stays checked (a row's place may hold another row now).
  useEffect(() => {
    grid.current?.clearRowSelection();
    setChecked([]);
  }, [rows]);
  // Written: the dashboard reads again, and the row whose button the focus went back to may be gone then (deleted,
  // or changed so that the search box no longer finds it). The focus, dropped to the page, goes to the table.
  const homeAfterRead = useRef(false);
  const readRows = useRef(rows);
  useEffect(() => {
    if (readRows.current === rows) return;
    readRows.current = rows;
    if (!homeAfterRead.current) return;
    homeAfterRead.current = false;
    const dropped = () => {
      if (!document.activeElement || document.activeElement === document.body) grid.current?.focus();
    };
    dropped();
    // (and once the grid has drawn the new rows, if it draws them after this)
    const frame = requestAnimationFrame(dropped);
    return () => cancelAnimationFrame(frame);
  }, [rows]);
  const saved = (start: ActionStart, done: { rows?: number }) => {
    homeAfterRead.current = true;
    setNote({ status: done.rows !== undefined && done.rows > 1 ? `保存しました（${done.rows.toLocaleString("ja-JP")} 行）` : "保存しました" });
    if (start.action.a.multiple) grid.current?.clearRowSelection();
  };
  const begin = (action: RowAction, from: Row[]) => {
    if (busy.current || asking) return;
    const start = startOf(action, from, fieldNames);
    if (typeof start === "string") {
      setNote({ error: start });
      return;
    }
    // Nothing to ask, nothing to confirm: at once.
    if (!start.inputs.length && !action.a.confirm) {
      busy.current = true;
      setNote({ status: "保存しています…" });
      ctx.runAction(action.info.name, start.fixed).then(
        (done) => {
          busy.current = false;
          saved(start, done);
        },
        (e: unknown) => {
          busy.current = false;
          // (changed by someone else first: read again too)
          if (e instanceof ActionError && e.status === 409) homeAfterRead.current = true;
          setNote({ error: actionErrorText(e, !!ctx.project.dev) });
        },
      );
      return;
    }
    setNote(null);
    setAsking(start);
  };
  rowButtons.current = (r: Row) => {
    const shownButtons = single.filter((x) => whenMatches(x.a.when, r));
    if (!shownButtons.length) return null;
    return (
      <div className="devbi-row-actions" data-devbi-row={idOf(r)}>
        {shownButtons.map((x, i) => (
          <button
            key={i}
            type="button"
            className={`devbi-button${x.a.kind === "danger" ? " devbi-button-danger" : ""}`}
            // (the grid does not take the press: no cell is chosen, no row clicked)
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              begin(x, [r]);
            }}
          >
            {x.a.label}
          </button>
        ))}
      </div>
    );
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
    // The row buttons' cell: its one button, or the first of them to Tab through.
    if (active.current.column === ACTIONS_KEY) {
      const r = active.current.row;
      const shownButtons = single.filter((x) => whenMatches(x.a.when, r));
      if (!shownButtons.length) return;
      e.preventDefault();
      if (shownButtons.length === 1) begin(shownButtons[0]!, [r]);
      else ref.current?.querySelector<HTMLButtonElement>(`[data-devbi-row="${idOf(r)}"] button`)?.focus();
      return;
    }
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

  const hasActions = !!options.actions?.length;
  // The right pane holds only the row buttons (no column pinned right): left out of print, as the buttons are.
  const buttonsPane = single.length > 0 && columns.every((c) => c.key === ACTIONS_KEY || c.pinned !== "right");
  return (
    <div
      ref={ref}
      className={`devbi-grid-wrap${click.length ? " devbi-grid-clickable" : ""}${server ? " devbi-grid-server" : ""}${hasActions ? " devbi-grid-has-actions" : ""}${buttonsPane ? " devbi-grid-buttons-pane" : ""}`}
      onKeyDown={onKeyDown}
    >
      {server && (messages.rows || messages.totals) && (
        <div className="devbi-error devbi-grid-message" role="alert">
          {messages.rows ?? messages.totals}
        </div>
      )}
      {multiple.length > 0 && (
        <div className="devbi-grid-actions" role="toolbar" aria-label={`${tile.title ?? tile.id}の選んだ行の操作`}>
          {multiple.map((x, i) => {
            const fits = checked.every((r) => whenMatches(x.a.when, r));
            return (
              <button
                key={i}
                type="button"
                className={`devbi-button${x.a.kind === "danger" ? " devbi-button-danger" : ""}`}
                disabled={!checked.length || !fits}
                title={checked.length && !fits ? "選んだ行に、この操作をできない行があります" : undefined}
                onClick={() => begin(x, checked)}
              >
                {x.a.label}
                {checked.length > 0 && `（${checked.length.toLocaleString("ja-JP")} 行）`}
              </button>
            );
          })}
          {!checked.length && <span className="devbi-hint">行の左のチェックで選びます</span>}
        </div>
      )}
      {hasActions && (actionProblems.length > 0 || note) && (
        <div className="devbi-grid-notes">
          {actionProblems.length > 0 && <p className="devbi-error">{actionProblems.join("\n")}</p>}
          {note?.error && (
            <p className="devbi-error" role="alert">
              {note.error}
            </p>
          )}
          {note?.status && (
            <p className="devbi-action-status" role="status">
              {note.status}
            </p>
          )}
        </div>
      )}
      {asking && (
        <Suspense fallback={null}>
          <RowActionDialog
            title={asking.action.a.multiple ? `${asking.action.a.label}（${asking.rows.length.toLocaleString("ja-JP")} 行）` : asking.action.a.label}
            action={asking.action.info}
            inputs={asking.inputs}
            initial={asking.initial}
            fixed={asking.fixed}
            submit={asking.action.a.label}
            kind={asking.action.a.kind}
            {...(asking.action.a.confirm ? { message: asking.action.a.confirm } : {})}
            onDone={(done) => {
              const start = asking;
              setAsking(null);
              saved(start, done);
            }}
            // Changed by someone else first: what it would send is the old row's, so the box closes and the
            // message goes above the table (the rows are being read again).
            onStale={(message) => {
              homeAfterRead.current = true;
              setAsking(null);
              setNote({ error: message });
            }}
            onClose={() => setAsking(null)}
            home={() => grid.current?.focus()}
          />
        </Suspense>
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
        // (on a touch screen, a row with buttons is 44px high: buttons a finger can press, the text as small as before)
        rowHeight={coarse && single.length ? 44 : undefined}
        height="100%"
        autoSizeColumns={server ? false : "onMount"}
        noRowsText="行がありません"
        ariaLabel={tile.title ?? tile.id}
        getRowClassName={(r) => (selected(r) ? "devbi-selected" : undefined)}
        onActiveCellChange={(cell) => {
          active.current = cell ? { row: cell.row, column: cell.columnKey } : null;
        }}
        {...(multiple.length
          ? {
              enableRowSelection: true,
              onRowSelectionChange: () => setChecked(grid.current?.getSelectedRowData() ?? []),
              // Another search or filter: nothing stays checked (a row it hides would be run without being seen).
              onFiltersChange: () => {
                grid.current?.clearRowSelection();
                setChecked([]);
              },
            }
          : {})}
        onCellClick={({ row: r, columnKey, event }) => {
          // Shift / Ctrl / ⌘ + click extend or add to the selected cells for copying; they open and put nothing.
          if (event.shiftKey || event.ctrlKey || event.metaKey) return;
          // (the row buttons' cell: its buttons act)
          if (columnKey === ACTIONS_KEY) return;
          const opens = opensFrom(r, columnKey);
          if (opens) opens();
          else toggle(r);
        }}
      />
    </div>
  );
}
