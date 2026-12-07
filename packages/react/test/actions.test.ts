import type { ActionInfo, Row, ScheduleAdd, TableAction } from "devbi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError, actionErrorText, forgetActions, loadActions, postAction } from "../src/actions.js";
import { addStartOf, buttonsWidth, startOf } from "../src/tiles/row-actions.js";

// Write-back from the page: the actions list (api/schema), running one (api/action), and what a row button sends.

const API = "http://localhost/reports/api/";

/** A fetch that answers each request with the next of these, and keeps what was asked. */
function fakeFetch(...answers: (Response | Error)[]) {
  const asked: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    asked.push({ url, ...(init ? { init } : {}) });
    const a = answers.shift();
    if (!a) throw new Error("no more answers");
    if (a instanceof Error) throw a;
    return a;
  }) as unknown as typeof fetch;
  return { fetch: f, asked };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("the actions the viewer may run", () => {
  beforeEach(() => forgetActions());

  it("reads api/schema once per API and fetch", async () => {
    const add = { name: "schedule_add", parameters: [{ name: "title", type: "text" }], connection: "DEVBI_WRITE_DB" };
    const { fetch, asked } = fakeFetch(json(200, { datasets: [], actions: [add, { name: "broken", error: "-- roles: がありません" }], user: { id: "CORP\\yamada" } }));
    const list = await loadActions({ apiUrl: API, fetch });
    expect(list.supported).toBe(true);
    expect(list.signedIn).toBe(true);
    expect([...list.actions.keys()]).toEqual(["schedule_add", "broken"]);
    expect(list.actions.get("broken")).toEqual({ name: "broken", error: "-- roles: がありません", parameters: [] });
    expect(await loadActions({ apiUrl: API, fetch })).toBe(list);
    expect(asked.map((a) => a.url)).toEqual([`${API}schema`]);
  });

  it("tells a server without write-back, nobody signed in, and a failure (asked again next time)", async () => {
    // write-back closed (no actions/, or a server that does not know it): no actions key
    expect(await loadActions({ apiUrl: API, fetch: fakeFetch(json(200, { datasets: [] })).fetch })).toEqual({ supported: false, signedIn: false, actions: new Map() });
    forgetActions();
    // a static site
    expect((await loadActions({ apiUrl: API, fetch: fakeFetch(new Response("", { status: 404 })).fetch })).supported).toBe(false);
    forgetActions();
    // row-level mode without a user
    expect(await loadActions({ apiUrl: API, fetch: fakeFetch(json(401, { error: "ログインしていません", access: 1 })).fetch })).toEqual({ supported: true, signedIn: false, actions: new Map() });
    forgetActions();
    // open, nobody signed in: listed empty
    expect(await loadActions({ apiUrl: API, fetch: fakeFetch(json(200, { datasets: [], actions: [] })).fetch })).toEqual({ supported: true, signedIn: false, actions: new Map() });
    forgetActions();
    const { fetch } = fakeFetch(json(500, { error: "actions/x.sql を読めません" }), json(200, { datasets: [], actions: [] }));
    await expect(loadActions({ apiUrl: API, fetch })).rejects.toThrow("操作の一覧を読めません（actions/x.sql を読めません）");
    expect((await loadActions({ apiUrl: API, fetch })).supported).toBe(true);
  });
});

describe("running an action", () => {
  it("posts its name and values as JSON and gives the rows changed", async () => {
    const { fetch, asked } = fakeFetch(json(200, { rows: 1 }), json(200, {}));
    expect(await postAction({ apiUrl: API, fetch }, "schedule_edit", { id: 3, version: 0 })).toEqual({ rows: 1 });
    expect(asked[0]!.url).toBe(`${API}action`);
    expect(asked[0]!.init?.method).toBe("POST");
    expect((asked[0]!.init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(asked[0]!.init?.body as string)).toEqual({ name: "schedule_edit", params: { id: 3, version: 0 } });
    // a procedure: no rows
    expect(await postAction({ apiUrl: API, fetch }, "approve", {})).toEqual({});
  });

  it("sends the host's antiforgery token (the XSRF-TOKEN cookie) to the page's own origin only", async () => {
    vi.stubGlobal("location", new URL("http://localhost/reports/"));
    vi.stubGlobal("document", { cookie: "theme=dark; XSRF-TOKEN=CfDJ8%2Babc_-; other=1" });
    try {
      const { fetch, asked } = fakeFetch(json(200, { rows: 1 }), json(200, { rows: 1 }));
      await postAction({ apiUrl: API, fetch }, "schedule_edit", {});
      expect((asked[0]!.init?.headers as Record<string, string>)["X-XSRF-TOKEN"]).toBe("CfDJ8+abc_-");
      await postAction({ apiUrl: "https://reports.example.local/api/", fetch }, "schedule_edit", {});
      expect(asked[1]!.init?.headers as Record<string, string>).not.toHaveProperty("X-XSRF-TOKEN");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("throws the server's message with its status (and the rows of a 409)", async () => {
    const { fetch } = fakeFetch(
      json(409, { error: "ほかの人が先に直したか、もう対象ではありません。読み直してください", rows: 0 }),
      json(422, { error: "この日はもう予約があります" }),
      new Response("<html>", { status: 502 }),
      new TypeError("Failed to fetch"),
    );
    const api = { apiUrl: API, fetch };
    const conflict = await postAction(api, "schedule_edit", {}).catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(ActionError);
    expect(conflict).toMatchObject({ status: 409, rows: 0 });
    expect(actionErrorText(conflict, false)).toBe("ほかの人が先に直したか、もう対象ではありません。読み直してください\n画面のデータは、今のものに読み直しました。");
    await expect(postAction(api, "x", {})).rejects.toMatchObject({ status: 422, message: "この日はもう予約があります" });
    await expect(postAction(api, "x", {})).rejects.toMatchObject({ status: 502, message: "サーバーが 502 を返しました。保存できたかどうかは、読み直して確かめてください" });
    // no answer at all: it may or may not have been saved
    await expect(postAction(api, "x", {})).rejects.toMatchObject({ status: 0, message: expect.stringContaining("保存できたかどうかは、読み直して確かめてください") });
  });

  it("says on the dev server where to pick a user", () => {
    const e = new ActionError(401, "ログインしていません");
    expect(actionErrorText(e, true)).toContain("「表示する利用者」");
    expect(actionErrorText(e, false)).toBe("ログインしていません");
  });
});

describe("what a row button sends", () => {
  const edit: ActionInfo = {
    name: "schedule_edit",
    parameters: [
      { name: "id", type: "integer", hidden: true },
      { name: "version", type: "integer", hidden: true },
      { name: "staff", type: "integer", label: "担当者", values: "staff" },
      { name: "title", type: "text", label: "行き先" },
      { name: "starts_at", type: "datetime", label: "開始" },
      { name: "note", type: "text", optional: true },
    ],
  };
  const columns = ["予定ID", "版", "担当者ID", "行き先", "開始", "メモ"];
  const row = { 予定ID: 12, 版: 3, 担当者ID: 2, 行き先: "北斗商事", 開始: "2026-12-09 15:00:00", メモ: null };
  const button = (a: Partial<TableAction>): TableAction => ({
    label: "直す",
    action: "schedule_edit",
    params: { id: "予定ID", version: "版", staff: "担当者ID", title: "行き先", starts_at: "開始", note: "メモ" },
    kind: "primary",
    multiple: false,
    ...a,
  });

  it("sends the hidden ones from the row and asks the others, the row's values first", () => {
    const start = startOf({ a: button({}), info: edit }, [row], columns);
    if (typeof start === "string") throw new Error(start);
    expect(start.fixed).toEqual({ id: 12, version: 3 });
    expect(start.inputs.map((p) => p.name)).toEqual(["staff", "title", "starts_at", "note"]);
    expect(start.initial).toEqual({ staff: 2, title: "北斗商事", starts_at: "2026-12-09T15:00", note: null });
  });

  it("will not run on a row without the value it needs", () => {
    expect(startOf({ a: button({}), info: edit }, [{ ...row, 予定ID: null }], columns)).toBe("この行の「予定ID」が空なので、直すはできません");
  });

  it("sends the checked rows' column as a list, each value once", () => {
    const many: ActionInfo = { name: "schedule_delete_many", parameters: [{ name: "ids", type: "integer", multiple: true, hidden: true }] };
    const a = button({ label: "まとめて消す", action: "schedule_delete_many", params: { ids: "予定ID" }, multiple: true });
    const rows = [row, { ...row, 予定ID: 13 }, { ...row, 予定ID: 12 }];
    const start = startOf({ a, info: many }, rows, columns);
    if (typeof start === "string") throw new Error(start);
    expect(start.fixed).toEqual({ ids: [12, 13] });
    expect(start.inputs).toEqual([]);
    expect(startOf({ a, info: many }, [row, { ...row, 予定ID: null }], columns)).toBe("選んだ行に「予定ID」が空の行があります");
    // a hidden single value must be the same in every row checked
    const status: ActionInfo = { name: "set_status", parameters: [...many.parameters, { name: "section", type: "text", hidden: true }] };
    const b = button({ label: "まとめて", action: "set_status", params: { ids: "予定ID", section: "行き先" }, multiple: true });
    expect(startOf({ a: b, info: status }, [row, { ...row, 予定ID: 13, 行き先: "南" }], columns)).toBe("選んだ行で「行き先」の値が違います（1 つの値しか送れません）");
  });

  it("makes the buttons' column wide enough for their labels", () => {
    expect(buttonsWidth(["直す", "消す"])).toBe(2 * (24 + 18) + 4 + 16);
    expect(buttonsWidth(["x"])).toBe(56);
    // a touch screen: 12px padding each side
    expect(buttonsWidth(["直す", "消す"], true)).toBe(2 * (24 + 26) + 4 + 16);
  });
});

describe("what the schedule's add sends", () => {
  const info: ActionInfo = {
    name: "schedule_add",
    parameters: [
      { name: "staff", type: "integer", hidden: true },
      { name: "title", type: "text", label: "行き先" },
      { name: "starts_at", type: "datetime", label: "開始" },
      { name: "ends_at", type: "datetime", label: "終了", optional: true },
      { name: "day", type: "date", optional: true },
      { name: "kind", type: "text", optional: true },
      { name: "count", type: "integer", optional: true },
      { name: "tags", type: "text", multiple: true, optional: true },
      { name: "note", type: "text", hidden: true, optional: true },
    ],
  };
  const lane = { 担当者: "山田", 担当者ID: 2, 予定ID: 12, title: "北斗商事", 開始: "2026-12-09 15:00:00" };
  const add = (params: ScheduleAdd["params"]): ScheduleAdd => ({ label: "予定を足す", action: "schedule_add", params });
  const at = (lane?: Row) => ({ day: "2026-12-10", ...(lane ? { lane } : {}), laneLabel: "担当者", about: "12/10（木）、山田" });

  it("fills the lane's columns and the day chosen, asks the rest, and always opens its box", () => {
    const start = addStartOf(
      add({ staff: "担当者ID", starts_at: { day: "09:00" }, ends_at: { day: true }, day: { day: true }, kind: { value: "訪問" }, count: { value: "3" }, tags: { value: "急ぎ" } }),
      info,
      at(lane),
    );
    if (typeof start === "string") throw new Error(start);
    expect(start.fixed).toEqual({ staff: 2, note: null });
    expect(start.inputs.map((p) => p.name)).toEqual(["title", "starts_at", "ends_at", "day", "kind", "count", "tags"]);
    expect(start.initial).toEqual({ starts_at: "2026-12-10T09:00", ends_at: "2026-12-10T00:00", day: "2026-12-10", kind: "訪問", count: 3, tags: ["急ぎ"] });
    // (its message says the day and the lane: also the box of an add with nothing to ask, so a stray click adds nothing)
    expect(start.action.a).toEqual({ label: "予定を足す", action: "schedule_add", kind: "primary", multiple: false, confirm: "12/10（木）、山田" });
    expect(start.rows).toEqual([lane]);
  });

  it("takes no column that params leaves out: the lane's row is one of its entries", () => {
    // (title is another entry's; staff is not written)
    const start = addStartOf(add({ staff: { value: 5 } }), info, at({ ...lane, staff: 9 }));
    if (typeof start === "string") throw new Error(start);
    expect(start.fixed).toEqual({ staff: 5, note: null });
    expect(start.initial).toEqual({});
  });

  it("will not add without the hidden values it needs", () => {
    const a = add({ staff: "担当者ID", starts_at: { day: true } });
    expect(addStartOf(a, info, at())).toBe("staffを決められないので、予定を足すはできません（先に担当者を選んでください）");
    expect(addStartOf(a, info, at({ ...lane, 担当者ID: null }))).toBe("staffを決められないので、予定を足すはできません（「担当者ID」が空です）");
    expect(addStartOf(add({ starts_at: { day: true } }), info, at(lane))).toBe("staffを決められないので、予定を足すはできません（先に担当者を選んでください）");
    // a value written for a hidden one needs no lane
    const fixed = addStartOf(add({ staff: { value: 7 } }), info, at());
    if (typeof fixed === "string") throw new Error(fixed);
    expect(fixed.fixed).toEqual({ staff: 7, note: null });
    expect(fixed.rows).toEqual([]);
  });
});
