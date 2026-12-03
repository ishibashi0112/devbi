import type { Project } from "./project.js";

/** Where a dashboard was shown, as a view says: `<DevbiApp>`, `devbi-embed.js` / `mountDashboard`, or React's `<Dashboard>`. */
export type ViewVia = "app" | "embed" | "react";

/** The file whose access log lines count the views (`@devbi/vite`'s `views`), under the project's `baseUrl`. */
export const VIEW_FILE = "devbi-view.txt";

/**
 * The address that counts one view of a dashboard: `devbi-view.txt?project=…&dashboard=…&via=…` under the project's
 * `baseUrl` (`?` is in the web server's access log; `#/sales` is not). Undefined when the project does not count views
 * (no `views`, or the dev server).
 */
export function viewUrl(project: Pick<Project, "baseUrl" | "views" | "dev">, dashboard: string, via: ViewVia, base: string): string | undefined {
  if (!project.views || project.dev) return undefined;
  const url = new URL(VIEW_FILE, new URL(project.baseUrl, base));
  url.search = new URLSearchParams({ project: project.views.project, dashboard, via }).toString();
  return url.href;
}

/**
 * Tell the web server that a dashboard was opened: one GET of the view file, not answered (nothing shows on the page
 * if it fails; the browser's console says so). `cache: "no-store"` so a second view is not left in the browser's
 * cache. No `keepalive`: the view goes out when the dashboard is shown, not when the page closes, and a plain request
 * is the one Windows authentication is known to sign in (the name in the log).
 */
export function sendView(project: Pick<Project, "baseUrl" | "views" | "dev">, dashboard: string, via: ViewVia): void {
  if (typeof document === "undefined" || typeof fetch !== "function") return;
  let url: string | undefined;
  try {
    url = viewUrl(project, dashboard, via, document.baseURI);
  } catch {
    return; // a baseUrl that is not a URL: the data does not load either, and says so
  }
  if (!url) return;
  try {
    void fetch(url, { cache: "no-store" }).catch(() => undefined);
  } catch {
    // a fetch that throws at once: no view, nothing else changes
  }
}
