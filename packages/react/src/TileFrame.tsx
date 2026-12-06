import {
  checkQuery,
  componentProblem,
  customQuery,
  customSelectable,
  resolveComponent,
  type BuiltinTileType,
  type Filter,
  type Query,
  type TileProps,
  type TileSpec,
} from "devbi";
import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useDevbiActions } from "./action-hooks.js";
import { makeFormatters, queryView, useDevbi, useDevbiQuery, useSelectionVersion } from "./context.js";
import { formatMadeAt } from "./describe.js";
import { ParamsNeeded } from "./param-store.js";
import type { TileModule } from "./project.js";
import { builtinTiles } from "./tiles/index.js";
import { TileSizeContext } from "./tiles/util.js";

class ErrorBoundary extends Component<{ children: ReactNode; resetKey: unknown }, { error: Error | null; key: unknown }> {
  override state: { error: Error | null; key: unknown } = { error: null, key: undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  static getDerivedStateFromProps(props: { resetKey: unknown }, state: { error: Error | null; key: unknown }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }
  override render() {
    return this.state.error ? <div className="devbi-error">{this.state.error.message}</div> : this.props.children;
  }
}

function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: Math.floor(el.clientWidth), height: Math.floor(el.clientHeight) });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function useTileModule(tile: TileSpec, dashboardPath: string) {
  const { project } = useDevbi();
  const [state, setState] = useState<{ mod: TileModule | null; error: Error | null }>({ mod: null, error: null });
  useEffect(() => {
    if (!tile.component) return;
    const path = resolveComponent(dashboardPath, tile.component);
    const load = project.components[path];
    if (!load) {
      const problem = componentProblem(path);
      setState({ mod: null, error: new Error(problem ? `${tile.component}: ${problem}` : `タイルのファイル ${path} がありません`) });
      return;
    }
    let live = true;
    load().then(
      (mod) => live && setState({ mod, error: null }),
      (e: unknown) => live && setState({ mod: null, error: e instanceof Error ? e : new Error(String(e)) }),
    );
    return () => {
      live = false;
    };
  }, [tile.component, dashboardPath, project]);
  return state;
}

/** One grid cell: title, loading state, errors, and the tile component with {@link TileProps}. */
export function TileFrame({ tile, style }: { tile: TileSpec; style: CSSProperties }) {
  const ctx = useDevbi();
  const builtin = tile.type && Object.hasOwn(builtinTiles, tile.type) ? builtinTiles[tile.type as BuiltinTileType] : undefined;
  const mod = useTileModule(tile, ctx.dashboard.path);
  // A promoted tile's `query` export is checked here; a bad one is this tile's error, not the dashboard's.
  const { query, queryError } = useMemo((): { query: Query | null; queryError: Error | null } => {
    if (builtin?.noQuery) return { query: null, queryError: null };
    if (tile.query) return { query: tile.query, queryError: null };
    if (!mod.mod?.query) return { query: null, queryError: null };
    try {
      return { query: checkQuery(mod.mod.query, tile.component ?? tile.id) as Query, queryError: null };
    } catch (e) {
      return { query: null, queryError: e instanceof Error ? e : new Error(String(e)) };
    }
  }, [builtin, tile, mod.mod]);
  // A server-side table (`rows: "server"`) reads its first block here, the rest as it scrolls (DatasetTable). A table
  // written out as code exports its options.
  const options = tile.component ? mod.mod?.options : tile.type === "table" ? tile.options : undefined;
  const server = query?.dataset !== undefined && options?.rows === "server";
  const data = useDevbiQuery(query, { tileId: tile.id, server });
  useSelectionVersion();
  const selection = ctx.selection.own(tile.id);
  const view = useMemo(() => {
    if (query) return queryView(ctx, query);
    try {
      return ctx.view(tile.options?.metrics as string | undefined);
    } catch {
      return undefined;
    }
  }, [ctx, query, tile.options?.metrics]);
  // A Malloy or SQL tile selects only on its view's dimensions and time (a column of its own filters nothing else).
  const custom = !!customQuery(query);
  const selectable = useMemo(() => (custom ? customSelectable(data.fields, view) : undefined), [custom, data.fields, view]);
  // A dataset tile selects nothing: its columns are not the metrics files' dimensions (no cross-filtering yet).
  const isDataset = query?.dataset !== undefined;
  const select = useCallback(
    (f: Filter | Filter[] | null) => {
      if (isDataset) return;
      let list = f === null ? null : Array.isArray(f) ? f : [f];
      if (list && selectable) list = list.filter((x) => selectable.has(x.field));
      ctx.selection.set(tile.id, list?.length ? list : null);
    },
    [ctx.selection, tile.id, selectable, isDataset],
  );
  // (A dataset table takes its columns' labels and formats from its options itself: DatasetTable.)
  const fields = data.fields;
  const { format, label } = useMemo(() => makeFormatters(view, fields), [view, fields]);
  const [ref, size] = useSize();
  // An input tile the viewer may not use (no role, nobody signed in): not shown, except on the dev server, which says
  // why. On a server without write-back it is shown, and says so.
  const form = tile.type === "form";
  const { list: actions } = useDevbiActions(form);

  const unknownType = tile.type && !builtin;
  const Body = builtin?.component ?? mod.mod?.default;
  const error =
    (unknownType ? new Error(`タイルの種類 ${tile.type} はありません（使えるのは ${Object.keys(builtinTiles).join(", ")}）`) : null) ??
    mod.error ??
    queryError ??
    (builtin?.showsErrors && data.error && !(data.error instanceof ParamsNeeded) ? null : data.error);
  const props: TileProps = {
    rows: data.rows,
    fields,
    query: query ?? {},
    selection,
    filters: data.filters,
    select,
    format,
    label,
    loading: data.loading,
    error: data.error,
    tile,
  };
  if (form && !ctx.project.dev && actions?.supported && !actions.actions.has(tile.query?.action ?? "")) return null;
  return (
    <section
      className={`devbi-tile devbi-tile-${tile.type ?? "component"}${data.loading ? " devbi-loading" : ""}`}
      style={style}
      data-tile={tile.id}
      aria-busy={data.loading}
    >
      {tile.title && (
        <header className="devbi-tile-title">
          <h2>{tile.title}</h2>
          {data.snapshot && !data.loading && (
            <small className="devbi-tile-note" title={`毎朝のスナップショット（snapshots/${data.snapshot.file}）を読んでいます。「更新」を押すか、パラメーターを変えると、データベースから読みます`}>
              {formatMadeAt(data.snapshot.at)} の時点
            </small>
          )}
          {selection.length > 0 && (
            <button type="button" className="devbi-clear" onClick={() => select(null)} aria-label={`${tile.title}の選択を解除`}>
              解除
            </button>
          )}
        </header>
      )}
      <div className="devbi-tile-body" ref={ref}>
        <TileSizeContext.Provider value={size}>
          {error instanceof ParamsNeeded ? (
            <div className="devbi-hint devbi-tile-needs">{error.message}</div>
          ) : error ? (
            <div className="devbi-error">{error.message}</div>
          ) : Body ? (
            <ErrorBoundary resetKey={data.rows}>
              <Suspense fallback={<div className="devbi-tile-pending" aria-busy="true" />}>
                <Body {...props} />
              </Suspense>
            </ErrorBoundary>
          ) : null}
        </TileSizeContext.Provider>
      </div>
    </section>
  );
}
