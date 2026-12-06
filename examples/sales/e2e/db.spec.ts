import { expect, test } from "@playwright/test";

// The same orders as data/sales.xlsx, kept in db/sales.sqlite and read through api/orders.sql (devbi-serve).
const tile = (page: import("@playwright/test").Page, id: string) => page.locator(`[data-tile="${id}"]`);
const kpi = (page: import("@playwright/test").Page, id: string) => tile(page, id).getByTestId("kpi-value");

test("a dashboard reads a database through the API and shows the same numbers as the Excel one", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const api: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) api.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ""}`);
  });
  await page.goto("/#/sales-db");
  await expect(kpi(page, "kpi-revenue")).toHaveText(/^¥[\d,]+$/);
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
  await expect(page.locator(".devbi-error")).toHaveCount(0);
  await tile(page, "period").getByRole("button", { name: "全期間" }).click();
  await expect(kpi(page, "kpi-revenue")).toHaveText("¥193,161,410");
  await expect(tile(page, "region").locator("li")).toHaveCount(6);
  // One request for the whole dashboard: the browser aggregates the rows itself. The SQL stays on the server.
  expect(api).toEqual(['POST /api/query {"name":"orders","params":{"from":"2024-04-01"}}']);
  expect(errors).toEqual([]);
});

test("the API lists its SQL files and answers in Japanese when something is wrong", async ({ request }) => {
  const schema = await (await request.get("/api/schema")).json();
  const from = { name: "from", type: "date", label: "受注日（から）" };
  const regions = { name: "regions", type: "text", multiple: true, label: "地域", default: "all", values: "regions" };
  const to = { name: "to", type: "date", label: "受注日（まで）", optional: true };
  expect(schema.datasets).toEqual([
    {
      name: "customer_totals",
      description: expect.stringContaining("顧客ごとの受注の数"),
      params: ["from", "to", "regions"],
      parameters: [{ ...from, default: "fiscal_year_start" }, to, regions],
      key: ["顧客ID"],
      connection: "DEVBI_DB",
    },
    { name: "customers", description: expect.stringContaining("顧客の一覧"), params: ["regions"], parameters: [regions], connection: "DEVBI_DB" },
    {
      name: "order_lines",
      description: expect.stringContaining("受注日・地域・顧客で絞る"),
      params: ["from", "to", "regions", "customer"],
      parameters: [
        { ...from, default: "fiscal_year_start" },
        to,
        regions,
        { name: "customer", type: "integer", label: "顧客", optional: true, values: "customers" },
      ],
      key: ["受注番号", "行番号"],
      connection: "DEVBI_DB",
    },
    { name: "orders", description: expect.stringContaining("受注の明細"), params: ["from"], parameters: [from], connection: "DEVBI_DB" },
    { name: "regions", description: expect.stringContaining("地域の一覧"), params: [], parameters: [], connection: "DEVBI_DB", snapshot: ["06:00"] },
    { name: "sales_daily", description: expect.stringContaining("日・地域・商品分類"), params: ["from"], parameters: [from], connection: "DEVBI_DB", snapshot: ["06:00"] },
    // The table of the schedule's entries (dashboards/schedule.dash.json, its row buttons) and the input's choices.
    {
      name: "schedule_entries",
      description: expect.stringContaining("期間の予定の一覧"),
      params: ["until", "from", "section"],
      parameters: [
        { name: "from", type: "date", label: "期間（から）", default: "today", hidden: true },
        { name: "until", type: "date", label: "期間（の次の日）", default: "today+7", hidden: true },
        { name: "section", type: "text", label: "課", optional: true, values: "sections" },
      ],
      connection: "DEVBI_DB",
    },
    { name: "schedule_kinds", description: expect.stringContaining("予定の種類"), params: [], parameters: [], connection: "DEVBI_DB" },
    // The schedule tile's rows (dashboards/schedule.dash.json): the days it shows come in from and until (hidden).
    {
      name: "schedules",
      description: expect.stringContaining("担当者ごとの予定"),
      params: ["until", "from", "section"],
      parameters: [
        { name: "from", type: "date", label: "期間（から）", default: "today", hidden: true },
        { name: "until", type: "date", label: "期間（の次の日）", default: "today+7", hidden: true },
        { name: "section", type: "text", label: "課", optional: true, values: "sections" },
      ],
      connection: "DEVBI_DB",
    },
    { name: "sections", description: expect.stringContaining("課の一覧"), params: [], parameters: [], connection: "DEVBI_DB" },
    { name: "staff", description: expect.stringContaining("担当者の一覧"), params: [], parameters: [], connection: "DEVBI_DB" },
    // What devbi-ssrs wrote from ssrs/受注一覧.rdl (an SSRS report): its prompts, defaults and choices.
    {
      name: "受注一覧.受注",
      description: "「受注一覧」（SSRS）のデータセット 受注。",
      params: ["開始日", "終了日", "地域"],
      parameters: [
        { name: "開始日", type: "date", label: "受注日（から）", default: "2025-04-01" },
        { name: "終了日", type: "date", label: "受注日（まで）", default: "today" },
        { name: "地域", type: "text", multiple: true, default: "all", values: "受注一覧.地域一覧" },
      ],
      connection: "DEVBI_DB",
    },
    { name: "受注一覧.地域一覧", description: "「受注一覧」（SSRS）のデータセット 地域一覧。", params: [], parameters: [], connection: "DEVBI_DB" },
    {
      name: "受注明細.明細",
      description: "「受注明細」（SSRS）のデータセット 明細。",
      params: ["受注番号"],
      parameters: [{ name: "受注番号", type: "text" }],
      connection: "DEVBI_DB",
    },
  ]);
  // The snapshots, and when each was made (devbi-serve makes a missing one when it starts, or when it is asked for):
  // the read_api of models/, and the choices of a dashboard's parameter (sales-report's regions).
  expect(schema.snapshots).toEqual([
    expect.objectContaining({ name: "sales_daily", params: { from: "2024-04-01" }, times: ["06:00"], models: ["sales_daily"], dashboards: [] }),
    expect.objectContaining({ name: "regions", params: {}, times: ["06:00"], models: [], dashboards: ["sales-report", "sales-search"] }),
  ]);
  expect((await request.get(`/snapshots/${encodeURIComponent(schema.snapshots[0].file)}`)).status()).toBe(200);
  expect((await (await request.get("/api/schema")).json()).snapshots[0].updatedAt).toEqual(expect.any(String));
  const res = await request.post("/api/query", { data: { name: "orders", params: {} } });
  expect(res.status()).toBe(400);
  expect((await res.json()).error).toBe("api/orders.sql: パラメーター :from の値がありません。read_api('orders', from = ...) と書きます");
  // Several values for a text[] parameter, and the types checked (the same answers from the C# reference)
  const lines = await request.post("/api/query", { data: { name: "order_lines", params: { from: "2024-04-01", to: null, regions: ["関東", "近畿"], customer: null } } });
  expect(lines.status()).toBe(200);
  const bad = await request.post("/api/query", { data: { name: "order_lines", params: { from: "2024/04/01", to: null, regions: ["関東"], customer: null } } });
  expect([bad.status(), (await bad.json()).error]).toEqual([400, `api/order_lines.sql: パラメーター from には日付（'2024-04-01' の形の文字）を渡してください（"2024/04/01" が来ました）`]);
});

test("no rows, or a computed column with only NULLs: the tiles still work", async ({ page }) => {
  const { toArrowStream } = await import("@devbi/server");
  const columns = [
    { name: "受注日", type: "date" },
    { name: "受注番号", type: "string" },
    { name: "顧客", type: "string" },
    { name: "地域", type: "string" },
    { name: "商品分類", type: "string" },
    { name: "商品", type: "string" },
    { name: "数量", type: "int" },
    { name: "単価", type: "int" },
    // SQLite's l.qty * l.unit_price: an expression, with no values to tell its type by.
    { name: "金額", type: "null" },
  ] as const;
  for (const rows of [[], [["2026-05-01", "A-1", "顧客 1", "関東", "文具", "ノート", 2, 300, null]]]) {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/query", (route) =>
      route.fulfill({ status: 200, contentType: "application/vnd.apache.arrow.stream", body: Buffer.from(toArrowStream({ columns: [...columns], rows })) }),
    );
    await page.goto("/");
    await page.goto("/#/sales-db");
    await expect(page.locator("[data-tile]").first()).toBeVisible();
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
    await expect(page.locator(".devbi-error")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.unrouteAll();
  }
});
