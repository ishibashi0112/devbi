import type { ParamValue } from "devbi";
import { createRoot, type Root } from "react-dom/client";
import type { ActionDone } from "./context.js";
import { Dashboard, type Theme } from "./Dashboard.js";
import type { ExportKind } from "./ExportMenu.js";
import type { Project } from "./project.js";

export interface MountOptions {
  /** The dashboard's name (`dashboards/<name>.dash.json`). May be left out when the project has only one. */
  dashboard?: string;
  /** Light or dark. Default `auto` (the OS setting); `light` keeps it light inside a light page. */
  theme?: Theme;
  /** Where the read-only API is (for `read_api`), when it is not `api/` next to the dashboards. */
  apiUrl?: string;
  /** Used for the API requests instead of the global `fetch`: to add a header, for example. */
  fetch?: typeof fetch;
  /** Keep the page's CSS for plain elements (h1 { … }, td { … }) out of the dashboard. Default `true`. */
  isolate?: boolean;
  /**
   * The ファイル出力 menu in the dashboard's heading (Excel, 印刷・PDF, CSV). Default `true`; `false` leaves it out, a
   * list such as `["xlsx", "pdf"]` offers only those.
   */
  exports?: boolean | readonly ExportKind[];
  /**
   * Values of the dashboard's parameters (`{ customer: 1024 }`). Mounting again with other values sets them, keeping
   * the rest of the dashboard as it is.
   */
  params?: Record<string, unknown>;
  /** Called with every parameter's value when one changes. */
  onParamsChange?: (values: Record<string, ParamValue>) => void;
  /**
   * Opens another dashboard: a click on a table cell whose column has `open` (SSRS's drill-through). Mount it with
   * `{ dashboard: name, params, readAtOnce: true }`, here or elsewhere. Without it, such cells are not links.
   */
  onOpenDashboard?: (name: string, params: Record<string, ParamValue>) => void;
  /**
   * After an action (`actions/<name>.sql`) is saved from the dashboard (an input tile, a table's row button): its name
   * and the rows it changed (`{ name, rows }`), for the page around it to bring its own lists up to date. The
   * dashboard reads its own data again by itself.
   */
  onAction?: (done: ActionDone) => void;
  /**
   * Read at once even with `"onOpen": "wait"` (opened from another dashboard's cell, with values). The dashboard
   * starts anew each time (its values are those given and the defaults), even when it is the one shown.
   */
  readAtOnce?: boolean;
}

export interface MountedDashboard {
  /** Remove the dashboard from the element (only if it is still the one this call showed). */
  unmount(): void;
}

const roots = new WeakMap<Element, { root: Root; mount: object }>();
/** Mounts with `readAtOnce`: each starts the dashboard anew. */
let opened = 0;

// The same project object for the same API and fetch, so mounting again with only another theme keeps the
// dashboard as it is (selections too).
const derived = new WeakMap<Project, Map<string, Map<typeof fetch | undefined, Project>>>();
const fetchIds = new WeakMap<typeof fetch, number>();
let nextFetchId = 1;

function projectFor(project: Project, apiUrl: string | undefined, f: typeof fetch | undefined): Project {
  if (!apiUrl && !f) return project;
  let byApi = derived.get(project);
  if (!byApi) derived.set(project, (byApi = new Map()));
  let byFetch = byApi.get(apiUrl ?? "");
  if (!byFetch) byApi.set(apiUrl ?? "", (byFetch = new Map()));
  let p = byFetch.get(f);
  if (!p) byFetch.set(f, (p = { ...project, ...(apiUrl ? { apiUrl } : {}), ...(f ? { fetch: f } : {}) }));
  return p;
}

function fetchId(f: typeof fetch | undefined): number {
  if (!f) return 0;
  let id = fetchIds.get(f);
  if (id === undefined) fetchIds.set(f, (id = nextFetchId++));
  return id;
}

/**
 * Show one dashboard inside an element of any page (a React root of its own). Mounting into the same element
 * again replaces what it shows: another dashboard, API or fetch starts fresh, another theme only changes the colors.
 * `project` is what `loadProject()` returns.
 */
/** `exports` from plain JavaScript: true, false or a list of kinds; anything else (`"xlsx,pdf"`) leaves the menu out, with an error. */
function exportsOption(value: unknown): boolean | readonly ExportKind[] {
  if (value === undefined) return true;
  if (value === null) return false;
  if (typeof value === "boolean" || Array.isArray(value)) return value as boolean | readonly ExportKind[];
  console.error(`DevBI: exports は true・false か、["xlsx", "pdf"] のような配列です（${JSON.stringify(value)} なのでメニューを出しません）`);
  return false;
}

export function mountDashboard(element: Element, project: Project, options: MountOptions = {}): MountedDashboard {
  const names = Object.keys(project.dashboards);
  const name = options.dashboard ?? (names.length === 1 ? names[0]! : "");
  const p = projectFor(project, options.apiUrl, options.fetch);
  let entry = roots.get(element);
  if (!entry) roots.set(element, (entry = { root: createRoot(element), mount: {} }));
  const mount = {};
  entry.mount = mount;
  const key = `${name}\n${options.apiUrl ?? ""}\n${fetchId(options.fetch)}${options.readAtOnce ? `\n${++opened}` : ""}`;
  entry.root.render(
    <Dashboard
      key={key}
      project={p}
      name={name}
      isolate={options.isolate ?? true}
      via="embed"
      exports={exportsOption(options.exports)}
      {...(options.theme ? { theme: options.theme } : {})}
      {...(options.params ? { params: options.params } : {})}
      {...(options.onParamsChange ? { onParamsChange: options.onParamsChange } : {})}
      {...(options.onOpenDashboard ? { onOpenDashboard: options.onOpenDashboard } : {})}
      {...(options.onAction ? { onAction: options.onAction } : {})}
      {...(options.readAtOnce ? { readAtOnce: true } : {})}
    />,
  );
  return {
    unmount: () => {
      if (roots.get(element)?.mount === mount) unmountDashboard(element);
    },
  };
}

/** Remove a dashboard that `mountDashboard` put in the element. Does nothing when there is none. */
export function unmountDashboard(element: Element): void {
  const entry = roots.get(element);
  if (!entry) return;
  roots.delete(element);
  entry.root.unmount();
}
