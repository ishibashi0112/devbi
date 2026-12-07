import {
  addDays,
  daysBetween,
  daysOf,
  localDateText,
  periodOf,
  scheduleColor,
  scheduleColumnProblems,
  scheduleLayout,
  scheduleOptions,
  schedulePeriodParams,
  laneOf,
  scheduleAddProblems,
  shiftPeriod,
  tableActionProblems,
  viewOf,
  weekdayOf,
  whenMatches,
  SCHEDULE_MAX_DAYS,
  type ActionInfo,
  type Row,
  type Scalar,
  type ScheduleColor,
  type ScheduleAdd,
  type ScheduleOptions,
  type SchedulePiece,
  type ScheduleView,
  type TileProps,
} from "devbi";
import { lazy, Suspense, useEffect, useInsertionEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDevbiActions } from "../action-hooks.js";
import { actionErrorText } from "../actions.js";
import { loadChunk } from "../chunk.js";
import { useDevbi, useParamsVersion } from "../context.js";
import { injectActionStyles } from "./action-styles.js";
import { addStartOf, startOf, type ActionStart, type AddAt, type RowAction } from "./row-actions.js";
import { injectScheduleStyles } from "./schedule-styles.js";
import { useTileSize } from "./util.js";

injectScheduleStyles();

/** An action's box (its inputs, or its question): with the first write-back on the page. */
const RowActionDialog = lazy(() => loadChunk(() => import("./ActionForm.js")).then((m) => ({ default: m.RowActionDialog })));

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const VIEWS: { view: ScheduleView; label: string }[] = [
  { view: "week", label: "1週" },
  { view: "two-weeks", label: "2週" },
  { view: "month", label: "月" },
];
/** Below this width (the tile's body, in px), the days are a list, one under another (a phone). */
export const SCHEDULE_NARROW = 600;

const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const withWeekday = (day: string) => `${md(day)}（${WEEKDAYS[weekdayOf(day)]}）`;
const time = (t: string) => t.replace(/^0(\d)/, "$1");

/** The period as the toolbar says it: 2026年12月, 2026年12月7日（月）〜13日（日）. */
function periodText(first: string, last: string): string {
  const y = (d: string) => Number(d.slice(0, 4));
  const m = (d: string) => Number(d.slice(5, 7));
  const d = (x: string) => `${Number(x.slice(8, 10))}日（${WEEKDAYS[weekdayOf(x)]}）`;
  if (viewOf(first, last) === "month") return `${y(first)}年${m(first)}月`;
  const end = y(first) !== y(last) ? `${y(last)}年${m(last)}月${d(last)}` : m(first) !== m(last) ? `${m(last)}月${d(last)}` : d(last);
  return `${y(first)}年${m(first)}月${d(first)}〜${end}`;
}

/** What an entry says before its text in one day's cell: its times, or until when it goes on. */
/**
 * An entry's key: its place and its values, so that one changed or moved (written, read again) is a new button and
 * another entry never takes its old one (and the focus on it).
 */
const entryKey = (p: SchedulePiece) => [p.entry.index, p.entry.first, p.entry.last, ...Object.values(p.entry.row).map((v) => (v instanceof Date ? v.toISOString() : String(v)))].join("\u0001");

function whenText(p: SchedulePiece): string {
  const { entry: e, starts, ends } = p;
  if (starts && ends) {
    if (e.startTime && e.endTime) return `${time(e.startTime)}–${time(e.endTime)}`;
    if (e.startTime) return time(e.startTime);
    return e.endTime ? `〜${time(e.endTime)}` : "";
  }
  // Several days: until when, on each of them.
  const until = `〜${md(e.last)}${e.endTime ? ` ${time(e.endTime)}` : ""}`;
  return starts && e.startTime ? `${time(e.startTime)}${until}` : until;
}

/** The column an entry shows when `text` is not given: the first column none of the other options uses. */
function textColumn(options: ScheduleOptions, fields: readonly { name: string }[]): string | undefined {
  if (options.text) return options.text;
  const used = new Set([options.lane, options.start, options.end, options.color]);
  return fields.find((f) => !used.has(f.name))?.name;
}

/** A value of the color column as `options.colors` names it: the value as text (1000, not 1,000), a date as shown. */
function colorKey(v: Scalar | undefined, format: TileProps["format"], column: string): string | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" || typeof v === "bigint" ? String(v) : format(v, column);
}

/** The lane the viewer picked on a narrow screen, kept on this device (a field worker opens their own days). */
function useKeptLane(key: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(key) ?? "";
    } catch {
      return "";
    }
  });
  const set = (v: string) => {
    setValue(v);
    try {
      if (v) globalThis.localStorage?.setItem(key, v);
      else globalThis.localStorage?.removeItem(key);
    } catch {
      // (storage off: kept for this page only)
    }
  };
  return [value, set];
}

/**
 * The schedule tile (`"type": "schedule"`, 予定表): a dataset's rows (one row = one entry) as a lane × day table,
 * lanes in the SQL's order. ‹ 今日 › and 1週・2週・月 move the days: with `options.period`, by setting the
 * dashboard's date parameters (the SQL reads those days); without, in the tile. A narrow tile lists the days one under
 * another, with a choice of one lane. A click on an entry shows its columns.
 */
export function Schedule({ rows, fields, tile, format, label, loading, error }: TileProps) {
  const ctx = useDevbi();
  useParamsVersion();
  const { width } = useTileSize();
  const narrow = width > 0 && width < SCHEDULE_NARROW;
  const { options, problems } = useMemo(() => scheduleOptions(tile.options), [tile.options]);
  const today = localDateText(new Date());

  // ── The days: from the period's parameters, or the tile's own ──
  const names = options ? schedulePeriodParams(options) : [];
  const fromParam = names[0] !== undefined ? ctx.params.find(names[0]) : undefined;
  const endParam = names[1] !== undefined ? ctx.params.find(names[1]) : undefined;
  const until = options?.period?.until !== undefined;
  const [own, setOwn] = useState(() => periodOf(options?.view ?? "week", today));
  // (a new `view` in the editor: the tile opens with it again)
  const firstView = useRef(options?.view);
  useEffect(() => {
    if (firstView.current === options?.view) return;
    firstView.current = options?.view;
    setOwn(periodOf(options?.view ?? "week", today));
    // (only when the option changes; today is read then)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options?.view]);
  let paramProblem: string | undefined;
  /** The period's values are wrong (none, or the last day before the first): 今日 sets them again. */
  let periodWrong = false;
  let first = own.first;
  let last = own.last;
  if (options?.period) {
    const lost = names.filter((n) => !ctx.params.find(n));
    const notDate = [fromParam, endParam].filter((p) => p && p.type !== "date").map((p) => p!.name);
    const a = fromParam ? ctx.params.value(fromParam.name) : undefined;
    const b = endParam ? ctx.params.value(endParam.name) : undefined;
    if (lost.length) paramProblem = `options.period の ${lost.join("・")} はこのダッシュボードのパラメーターにありません（SQL に -- param: ${lost[0]} date … を書くか、dash.json の params に "type": "date" で書いてください）`;
    else if (notDate.length) paramProblem = `options.period の ${notDate.join("・")} は日付（date）のパラメーターにしてください`;
    else if (typeof a !== "string" || typeof b !== "string") {
      paramProblem = `期間のパラメーター（${names.join("・")}）に値がありません。SQL の -- param: に default を書いてください（default=today と default=${until ? "today+7" : "today+6"} など）`;
      periodWrong = true;
    } else {
      first = a;
      last = until ? addDays(b, -1) : b;
      if (last < first) {
        paramProblem = `期間の最後の日（${last}）が最初の日（${first}）より前です。「今日」で今日からの期間にします`;
        periodWrong = true;
      }
    }
  }
  const view = viewOf(first, last);
  const dayCount = paramProblem ? 0 : daysBetween(first, last) + 1;
  const days = useMemo(() => (paramProblem ? [] : daysOf(first, dayCount > SCHEDULE_MAX_DAYS ? addDays(first, SCHEDULE_MAX_DAYS - 1) : last)), [first, last, dayCount, paramProblem]);
  const move = (p: { first: string; last: string }) => {
    if (!options?.period || !fromParam || !endParam) {
      setOwn(p);
      return;
    }
    ctx.params.setValues({ [fromParam.name]: p.first, [endParam.name]: until ? addDays(p.last, 1) : p.last });
  };
  const toView = (v: ScheduleView) => {
    // Today, when it is in the days shown; else their first day.
    const anchor = today >= first && today <= last ? today : first;
    move(periodOf(v, anchor));
  };

  // ── The entries in the cells ──
  const missing = useMemo(() => (options && fields.length ? scheduleColumnProblems(options, fields.map((f) => f.name)) : []), [options, fields]);
  const layout = useMemo(() => (options ? scheduleLayout(rows, options, days) : undefined), [rows, options, days]);
  const text = options ? textColumn(options, fields) : undefined;
  // A value of the color column keeps its color as the days move (for this page).
  const assigned = useRef(new Map<string, ScheduleColor>());
  const colorOf = (r: Row): ScheduleColor | undefined => {
    if (!options?.color) return undefined;
    const key = colorKey(r[options.color], format, options.color);
    return key === undefined ? undefined : scheduleColor(key, options.colors, assigned.current);
  };
  const [keptLane, setKeptLane] = useKeptLane(`devbi.schedule.${ctx.dashboard.name}.${tile.id}`);
  const lane = layout && keptLane && layout.lanes.includes(keptLane) ? keptLane : "";
  const [open, setOpen] = useState<{ piece: SchedulePiece; from: HTMLElement } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // New rows (other days, 課, 更新): the entry opened may be gone. Focus goes back to its entry, or to the tile.
  const seenRows = useRef(rows);
  useEffect(() => {
    if (seenRows.current === rows) return;
    seenRows.current = rows;
    setOpen((o) => {
      if (o) (o.from.isConnected ? o.from : root.current)?.focus();
      return null;
    });
  }, [rows]);

  // ── Write-back (options.actions under an opened entry, options.add from a cell, a day or the toolbar): the actions
  // the viewer may run (api/schema; none on a server without write-back) ──
  const writes = !!(options?.actions?.length || options?.add);
  const { list: actionList, error: actionListError } = useDevbiActions(writes);
  useInsertionEffect(() => {
    if (writes) injectActionStyles();
  }, [writes]);
  useEffect(() => {
    if (actionListError) console.warn(`DevBI: ${tile.id}: ${actionListError.message}（予定の入力を出しません）`);
  }, [actionListError, tile.id]);
  const fieldNames = useMemo(() => fields.map((f) => f.name), [fields]);
  const { entryActions, adding, actionProblems } = useMemo(() => {
    const out: RowAction[] = [];
    const problems: string[] = [];
    let add: { add: ScheduleAdd; info: ActionInfo } | undefined;
    if (!actionList?.supported || !options) return { entryActions: out, adding: add, actionProblems: problems };
    for (const a of options.actions ?? []) {
      const info = actionList.actions.get(a.action);
      // Not for this viewer (no role, nobody signed in): no button.
      if (!info) continue;
      if (info.error) problems.push(`options.actions の「${a.label}」: actions/${a.action}.sql: ${info.error}`);
      else {
        const wrong = fieldNames.length ? tableActionProblems(a, info, fieldNames) : [];
        if (wrong.length) problems.push(...wrong);
        else out.push({ a, info });
      }
    }
    const info = options.add ? actionList.actions.get(options.add.action) : undefined;
    if (options.add && info) {
      if (info.error) problems.push(`options.add: actions/${info.name}.sql: ${info.error}`);
      else {
        const wrong = scheduleAddProblems(options.add, info);
        if (wrong.length) problems.push(...wrong);
        else add = { add: options.add, info };
      }
    }
    return { entryActions: out, adding: add, actionProblems: problems };
  }, [actionList, options, fieldNames]);
  const [asking, setAsking] = useState<ActionStart | null>(null);
  const [note, setNote] = useState<{ status?: string; error?: string } | null>(null);
  const busy = useRef(false);
  // The entry an action was started from (its box goes back to it, else to the tile).
  const startedFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!note?.status || note.status.endsWith("…")) return;
    const t = setTimeout(() => setNote((n) => (n === note ? null : n)), 5000);
    return () => clearTimeout(t);
  }, [note]);
  /** Back to where an action was started (the entry, a ＋), else (gone: read again, the entry moved) to the tile. */
  const home = () => {
    const from = startedFrom.current;
    (from?.isConnected ? from : root.current)?.focus({ preventScroll: !from?.isConnected });
  };
  // Written: the dashboard reads again, and the entry the focus went back to may be gone then (moved, changed,
  // deleted: its button is a new one). The focus, dropped to the page, goes to the tile.
  const homeAfterRead = useRef(false);
  const readRows = useRef(rows);
  useEffect(() => {
    if (readRows.current === rows) return;
    readRows.current = rows;
    if (!homeAfterRead.current) return;
    homeAfterRead.current = false;
    if (!document.activeElement || document.activeElement === document.body) home();
  });
  const written = (n: typeof note) => {
    homeAfterRead.current = true;
    setNote(n);
  };
  const begin = (start: ActionStart | string) => {
    if (busy.current || asking) return home();
    if (typeof start === "string") {
      setNote({ error: start });
      return home();
    }
    // Nothing to ask, nothing to confirm: at once.
    if (!start.inputs.length && !start.action.a.confirm) {
      busy.current = true;
      setNote({ status: "保存しています…" });
      home();
      ctx.runAction(start.action.info.name, start.fixed).then(
        () => {
          busy.current = false;
          written({ status: "保存しました" });
        },
        (e: unknown) => {
          busy.current = false;
          written({ error: actionErrorText(e, !!ctx.project.dev) });
        },
      );
      return;
    }
    setNote(null);
    setAsking(start);
  };
  /** A lane's first row (its columns that are the lane's own: a person's id). */
  const laneRow = (l: string): Row | undefined => (options ? rows.find((r) => laneOf(r[options.lane]) === l) : undefined);
  const addAt = (l: string | undefined, day: string): AddAt => {
    const row = l === undefined ? undefined : laneRow(l);
    return { day, ...(row ? { lane: row } : {}), laneLabel: options ? label(options.lane) : "", about: [withWeekday(day), l].filter(Boolean).join("、") };
  };
  /** Add for a lane (none: asked) and a day, from a button (focus goes back to it) or a cell (to the tile). */
  const addFrom = (l: string | undefined, day: string, from: HTMLElement | null) => {
    if (!adding || busy.current || asking) return;
    startedFrom.current = from;
    begin(addStartOf(adding.add, adding.info, addAt(l, day)));
  };

  const todayButton = (
    <button type="button" onClick={() => move(periodOf(view ?? options?.view ?? "week", today))}>
      今日
    </button>
  );
  const problem = problems[0] ?? missing[0] ?? paramProblem;
  if (problem || !options || !layout) {
    const message = <div className="devbi-error">{problem ?? problems[0]}</div>;
    // A wrong period (from a link, or the dashboard's other controls): 今日 sets it again (its parameters are hidden).
    return periodWrong ? (
      <div className="devbi-sch">
        <div className="devbi-sch-bar">
          <div className="devbi-sch-nav">{todayButton}</div>
        </div>
        {message}
      </div>
    ) : (
      message
    );
  }

  const laneLabel = label(options.lane);
  const entryButton = (p: SchedulePiece, showLane: boolean) => {
    const r = p.entry.row;
    const color = colorOf(r);
    const when = whenText(p);
    const what = text !== undefined ? format(r[text], text) : "";
    const kind = options.color ? format(r[options.color], options.color) : "";
    return (
      <button
        type="button"
        className={`devbi-sch-entry${p.starts ? "" : " devbi-sch-cont"}${p.ends ? "" : " devbi-sch-goes-on"}`}
        data-color={color}
        // (the kind is in the name too: the color is never the only way to tell it)
        aria-label={[showLane ? p.entry.lane : "", when, what, kind && kind !== what ? `（${kind}）` : ""].filter(Boolean).join(" ")}
        onClick={(e) => {
          startedFrom.current = e.currentTarget;
          setOpen({ piece: p, from: e.currentTarget });
        }}
      >
        {showLane && <span className="devbi-sch-lane">{p.entry.lane}</span>}
        {when && <span className="devbi-sch-time">{when}</span>}
        <span className="devbi-sch-text">{what || "（なし）"}</span>
      </button>
    );
  };

  // The color column's values in these days, as a legend (each with its color and its name).
  const legend: { value: string; color: ScheduleColor }[] = [];
  if (options.color) {
    const seen = new Set<string>();
    for (const byDay of layout.cells.values())
      for (const pieces of byDay.values())
        for (const p of pieces) {
          const v = p.entry.row[options.color];
          const key = colorKey(v, format, options.color);
          if (key === undefined || seen.has(key)) continue;
          seen.add(key);
          legend.push({ value: format(v, options.color), color: scheduleColor(key, options.colors, assigned.current) });
        }
    legend.sort((a, b) => a.value.localeCompare(b.value, "ja"));
  }

  const notes: string[] = [];
  if (dayCount > days.length) notes.push(`${dayCount} 日のうち、最初の ${SCHEDULE_MAX_DAYS} 日を出しています`);
  // A read that failed (a timeout, too many rows): said here, under the toolbar, so the days can still be moved.
  if (error) notes.push(error.message);
  if (layout.invalid) notes.push(`${label(options.start)} が日付でない行が ${layout.invalid} 行あります（出していません）`);
  // The toolbar's add: on the first day shown (today when it is shown), for the lane chosen on a phone.
  const addDay = today >= first && today <= last ? today : first;
  // (the one shown: chosen on a phone, or the only one)
  const addLane = narrow && lane ? lane : layout.lanes.length === 1 ? layout.lanes[0] : undefined;
  const freeAdd = adding && typeof addStartOf(adding.add, adding.info, addAt(addLane, addDay)) !== "string";
  // An add that needs a lane (its hidden id), with several shown on a computer: a ＋ by each lane's name instead (the
  // cells take the mouse only).
  const laneAdd = !!adding && !freeAdd && !narrow;

  const toolbar = (
    <div className="devbi-sch-bar">
      <div className="devbi-sch-nav">
        <button type="button" aria-label="前の期間" onClick={() => move(shiftPeriod(first, last, -1))}>
          ‹
        </button>
        {todayButton}
        <button type="button" aria-label="次の期間" onClick={() => move(shiftPeriod(first, last, 1))}>
          ›
        </button>
      </div>
      <strong className="devbi-sch-period">{periodText(first, last)}</strong>
      {loading && (
        <span className="devbi-hint devbi-sch-reading-note" role="status">
          読んでいます…
        </span>
      )}
      <div className="devbi-chips devbi-sch-views" role="group" aria-label="出す日の数">
        {VIEWS.map((v) => (
          <button key={v.view} type="button" aria-pressed={view === v.view} onClick={() => toView(v.view)}>
            {v.label}
          </button>
        ))}
      </div>
      {freeAdd && (
        <button type="button" className="devbi-sch-add" onClick={(e) => addFrom(addLane, addDay, e.currentTarget)}>
          ＋ {adding.add.label}
        </button>
      )}
      {narrow && layout.lanes.length > 1 && (
        <select className="devbi-sch-who" aria-label={laneLabel} value={lane} onChange={(e) => setKeptLane(e.target.value)}>
          <option value="">全員</option>
          {layout.lanes.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      )}
      {legend.length > 0 && (
        <ul className="devbi-sch-legend" aria-label={label(options.color!)}>
          {legend.map((l) => (
            <li key={l.value} data-color={l.color}>
              {l.value}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  let body: ReactNode;
  if (!layout.lanes.length) {
    body = <div className="devbi-hint devbi-sch-empty">{loading ? "読んでいます…" : error ? "" : "この期間の予定はありません"}</div>;
  } else if (narrow) {
    // A phone: the days one under another; the entries of every lane (or the one picked), lanes in their order.
    const lanes = lane ? [lane] : layout.lanes;
    body = (
      <ol className="devbi-sch-days">
        {days.map((d) => {
          const pieces = lanes.flatMap((l) => layout.cells.get(l)?.get(d) ?? []);
          const wd = weekdayOf(d);
          return (
            <li key={d} data-day={d} data-weekday={wd} {...(d === today ? { "data-today": "" } : {})}>
              <h3>
                {withWeekday(d)}
                {d === today && <span className="devbi-sch-today">今日</span>}
              </h3>
              {adding && (
                <button type="button" className="devbi-sch-add-day" aria-label={`${withWeekday(d)}に${adding.add.label}`} onClick={(e) => addFrom(addLane, d, e.currentTarget)}>
                  ＋
                </button>
              )}
              {pieces.length ? (
                <ul>
                  {pieces.map((p) => (
                    <li key={entryKey(p)}>{entryButton(p, !lane)}</li>
                  ))}
                </ul>
              ) : (
                <p className="devbi-sch-none">{loading ? "…" : "予定なし"}</p>
              )}
            </li>
          );
        })}
      </ol>
    );
  } else {
    body = (
      <div className="devbi-sch-scroll">
        <table className="devbi-sch-table" data-view={view ?? "days"} {...(adding ? { "data-add": "" } : {})}>
          <thead>
            <tr>
              <th scope="col" className="devbi-sch-corner">
                {laneLabel}
              </th>
              {days.map((d) => (
                <th key={d} scope="col" data-weekday={weekdayOf(d)} {...(d === today ? { "data-today": "", "aria-current": "date" as const } : {})}>
                  {md(d)}
                  <small>（{WEEKDAYS[weekdayOf(d)]}）</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {layout.lanes.map((l) => {
              const byDay = layout.cells.get(l);
              return (
                <tr key={l}>
                  {laneAdd ? (
                    // (named by the lane alone: the ＋ in it says what it does)
                    <th scope="row" aria-label={l}>
                      <button type="button" className="devbi-sch-add-lane" aria-label={`${l}に${adding.add.label}`} onClick={(e) => addFrom(l, addDay, e.currentTarget)}>
                        ＋
                      </button>
                      {l}
                    </th>
                  ) : (
                    <th scope="row">{l}</th>
                  )}
                  {days.map((d) => {
                    const pieces = byDay?.get(d) ?? [];
                    return (
                      <td
                        key={d}
                        data-day={d}
                        data-weekday={weekdayOf(d)}
                        {...(d === today ? { "data-today": "" } : {})}
                        // A click on the cell beside its entries: add one for this lane and day (the toolbar's button
                        // does the same from the keyboard).
                        onClick={adding ? (e) => !(e.target as HTMLElement).closest(".devbi-sch-entry") && addFrom(l, d, null) : undefined}
                      >
                        {pieces.map((p) => (
                          <div key={entryKey(p)}>{entryButton(p, false)}</div>
                        ))}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    // (while the new days are read, the rows are still the last days': dimmed, and no "予定なし")
    <div ref={root} tabIndex={-1} className={`devbi-sch${narrow ? " devbi-sch-narrow" : ""}${loading ? " devbi-sch-reading" : ""}`}>
      {toolbar}
      {notes.length > 0 && <div className={`devbi-hint devbi-sch-note${error ? " devbi-error" : ""}`}>{notes.join("。")}</div>}
      {(actionProblems.length > 0 || note) && (
        <div className="devbi-sch-notes">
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
      {body}
      {asking && (
        <Suspense fallback={null}>
          <RowActionDialog
            title={asking.action.a.label}
            action={asking.action.info}
            inputs={asking.inputs}
            initial={asking.initial}
            fixed={asking.fixed}
            submit={asking.action.a.label}
            kind={asking.action.a.kind}
            {...(asking.action.a.confirm ? { message: asking.action.a.confirm } : {})}
            onDone={() => {
              setAsking(null);
              written({ status: "保存しました" });
            }}
            // Changed by someone else first: the box closes, the message goes above the days (read again).
            onStale={(message) => {
              setAsking(null);
              written({ error: message });
            }}
            onClose={() => setAsking(null)}
            home={home}
          />
        </Suspense>
      )}
      {open && (
        <ScheduleDetail
          piece={open.piece}
          columns={(options.details ?? fields.map((f) => f.name)).filter((c) => c !== options.lane)}
          format={format}
          label={label}
          title={text !== undefined ? format(open.piece.entry.row[text], text) : ""}
          lane={open.piece.entry.lane}
          laneLabel={laneLabel}
          color={colorOf(open.piece.entry.row)}
          buttons={entryActions
            .filter((x) => whenMatches(x.a.when, open.piece.entry.row))
            .map((x) => ({
              label: x.a.label,
              danger: x.a.kind === "danger",
              run: () => {
                // (the box's focus goes back to the entry: the sheet is gone, and the box's code may still be read)
                startedFrom.current = open.from;
                if (open.from.isConnected) open.from.focus({ preventScroll: true });
                setOpen(null);
                begin(startOf(x, [open.piece.entry.row], fieldNames));
              },
            }))}
          onClose={() => {
            const from = open.from;
            setOpen(null);
            // Back to the entry it was opened from (when it is still on the page).
            if (from.isConnected) from.focus();
          }}
        />
      )}
    </div>
  );
}

/** An entry's columns, over the tile (a sheet from the bottom on a phone). Escape or 閉じる closes it. */
function ScheduleDetail({
  piece,
  columns,
  format,
  label,
  title,
  lane,
  laneLabel,
  color,
  buttons,
  onClose,
}: {
  piece: SchedulePiece;
  columns: string[];
  format: TileProps["format"];
  label: TileProps["label"];
  title: string;
  lane: string;
  laneLabel: string;
  color: ScheduleColor | undefined;
  /** Its row's actions (直す, 消す): under its columns. */
  buttons: { label: string; danger: boolean; run(): void }[];
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [piece]);
  const r = piece.entry.row;
  return (
    <div className="devbi-sch-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className="devbi-sch-detail"
        role="dialog"
        aria-modal="true"
        aria-label={`予定: ${title || lane}`}
        tabIndex={-1}
        data-color={color}
        onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab") {
            // Tab stays in the box: its buttons.
            const items = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
            const at = items.indexOf(document.activeElement as HTMLElement);
            e.preventDefault();
            // (from the sheet itself: the first, or with Shift the last)
            items[at < 0 ? (e.shiftKey ? items.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
          }
        }}
      >
        <header>
          <strong>{title || "（なし）"}</strong>
          <button ref={close} type="button" onClick={onClose}>
            閉じる
          </button>
        </header>
        <dl>
          <div>
            <dt>{laneLabel}</dt>
            <dd>{lane}</dd>
          </div>
          {columns.map((c) => (
            <div key={c}>
              <dt>{label(c)}</dt>
              <dd>{r[c] === null || r[c] === undefined || r[c] === "" ? "—" : format(r[c], c)}</dd>
            </div>
          ))}
        </dl>
        {buttons.length > 0 && (
          <div className="devbi-sch-detail-actions">
            {buttons.map((b, i) => (
              <button key={i} type="button" className={`devbi-button${b.danger ? " devbi-button-danger" : ""}`} onClick={b.run}>
                {b.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
