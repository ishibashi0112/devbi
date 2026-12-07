// Write-back from the page (docs/design/write-back.md 7 章): the actions the signed-in user may run, as api/schema
// lists them, and running one (POST api/action). Small and in the main bundle: the hooks are the API's; the form and
// the row buttons that use them come with their own chunks.
import type { ActionInfo } from "devbi";

/** What the server says of write-back for the person viewing the page. */
export interface ActionsList {
  /** The server knows write-back and it is open (api/schema lists `actions`). */
  supported: boolean;
  /** Someone is signed in (write-back always needs a user). */
  signedIn: boolean;
  /** The actions this user may run, by name (one whose file cannot be used has `error`). */
  actions: ReadonlyMap<string, ActionInfo>;
}

/** An action the server refused or could not run: its status (0: no answer) and its message. */
export class ActionError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The rows it would have changed, when `-- expect:` did not hold (409). */
    readonly rows?: number,
  ) {
    super(message);
    this.name = "ActionError";
  }
}

/** Where and how the page asks its API. */
export interface ActionApi {
  /** `<apiUrl>schema`, `<apiUrl>action`: absolute, with its trailing slash. */
  apiUrl: string;
  fetch: typeof fetch;
}

const lists = new Map<string, Promise<ActionsList>>();
const fetchIds = new WeakMap<typeof fetch, number>();
let nextFetchId = 1;
const fetchKey = (f: typeof fetch) => {
  let id = fetchIds.get(f);
  if (id === undefined) fetchIds.set(f, (id = nextFetchId++));
  return id;
};

const errorOf = (body: unknown): string | undefined =>
  typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : undefined;

/**
 * The actions this page's user may run (read once per API and fetch: the page loads again for another user on the dev
 * server, and for a changed actions/ file). A server without write-back, or without api/schema: none, unsupported.
 */
export function loadActions(api: ActionApi): Promise<ActionsList> {
  const key = `${api.apiUrl}\n${fetchKey(api.fetch)}`;
  let p = lists.get(key);
  if (p) return p;
  p = (async (): Promise<ActionsList> => {
    let res: Response;
    try {
      res = await api.fetch(`${api.apiUrl}schema`, { headers: { Accept: "application/json" } });
    } catch (e) {
      throw new Error(`操作の一覧を読めません（サーバーにつながりません: ${(e as Error).message}）`);
    }
    // Row-level mode and nobody signed in: nothing to run (the API's own 401 says it knows users).
    if (res.status === 401) return { supported: true, signedIn: false, actions: new Map() };
    // A static site, or an API that has no api/schema: no write-back.
    if (res.status === 404 || res.status === 405) return { supported: false, signedIn: false, actions: new Map() };
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) throw new Error(`操作の一覧を読めません（${errorOf(body) ?? `api/schema が ${res.status} を返しました`}）`);
    const b = (body ?? {}) as { actions?: unknown; user?: unknown };
    const signedIn = typeof b.user === "object" && b.user !== null;
    if (!Array.isArray(b.actions)) return { supported: false, signedIn, actions: new Map() };
    const actions = new Map<string, ActionInfo>();
    for (const a of b.actions as ActionInfo[]) {
      if (typeof a?.name !== "string") continue;
      actions.set(a.name, { ...a, parameters: Array.isArray(a.parameters) ? a.parameters : [] });
    }
    return { supported: true, signedIn, actions };
  })();
  lists.set(key, p);
  // (a failure is not kept: the next dashboard asks again)
  p.catch(() => lists.delete(key));
  return p;
}

/** Forget the lists read (tests; a page that signs in without loading again). */
export function forgetActions(): void {
  lists.clear();
}

/**
 * The host's antiforgery token for a write to the page's own origin: the `XSRF-TOKEN` cookie, sent back in the
 * `X-XSRF-TOKEN` header (ASP.NET Core's convention, docs/reference.md). None elsewhere: a token is never sent away.
 */
function xsrfHeader(url: string): Record<string, string> {
  try {
    if (new URL(url, location.href).origin !== location.origin) return {};
    const m = /(?:^|;\s*)XSRF-TOKEN=([^;]*)/.exec(document.cookie);
    return m ? { "X-XSRF-TOKEN": decodeURIComponent(m[1]!) } : {};
  } catch {
    // no page (a test), or a cookie that is not URL-encoded text
    return {};
  }
}

/** Run an action: `{ rows }` (the rows it changed; none for a procedure), or throws {@link ActionError}. */
export async function postAction(api: ActionApi, name: string, params: Record<string, unknown>): Promise<{ rows?: number }> {
  let res: Response;
  try {
    res = await api.fetch(`${api.apiUrl}action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...xsrfHeader(`${api.apiUrl}action`) },
      body: JSON.stringify({ name, params }),
    });
  } catch (e) {
    throw new ActionError(0, `サーバーにつながりません。保存できたかどうかは、読み直して確かめてください（${(e as Error).message}）`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const rows = typeof body === "object" && body !== null && typeof (body as { rows?: unknown }).rows === "number" ? (body as { rows: number }).rows : undefined;
  if (!res.ok) {
    const message =
      errorOf(body) ??
      (res.status === 404 ? "このサーバーは入力に対応していません（api/action がありません）" : `サーバーが ${res.status} を返しました。保存できたかどうかは、読み直して確かめてください`);
    throw new ActionError(res.status, message, rows);
  }
  return rows === undefined ? {} : { rows };
}

/** What to say for an action's error: the server's message, and on the dev server how to pick a user. */
export function actionErrorText(e: unknown, dev: boolean): string {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof ActionError && e.status === 401 && dev) {
    return `${message}\n開発サーバーでは、上の「表示する利用者」で利用者を選びます（vite.config.ts の devbi({ devUsers })）`;
  }
  // (runAction has read the dashboard's data again)
  if (e instanceof ActionError && e.status === 409) return `${message}\n画面のデータは、今のものに読み直しました。`;
  return message;
}
