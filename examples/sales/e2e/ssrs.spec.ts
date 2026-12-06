import { expect, test } from "@playwright/test";

// dashboards/受注一覧.dash.json and api/受注一覧.*.sql: what devbi-ssrs wrote from ssrs/受注一覧.rdl (an SSRS 2012
// report). The parameter bar keeps the report's prompts, defaults and choices; the table its columns, group and totals.
const ALL = ["中国・四国", "中部", "九州・沖縄", "北海道・東北", "近畿", "関東"];

test("a report moved from SSRS: its parameters, the 表示 button, and its table grouped by region with totals", async ({ page }) => {
  const reads: { name: string; params: Record<string, unknown> }[] = [];
  const errors: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/query")) reads.push(r.postDataJSON());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  // 受注日（まで） is today by default (=Today() in the report): a fixed day in the link.
  await page.goto(`/#/${encodeURIComponent("受注一覧")}?${encodeURIComponent("終了日")}=2026-10-30`);
  const bar = page.locator(".devbi-params");
  await expect(bar.getByLabel("受注日（から）")).toHaveValue("2025-04-01");
  await expect(bar.getByLabel("受注日（まで）")).toHaveValue("2026-10-30");
  await expect(bar.locator('[data-param="地域"]').getByRole("button")).toHaveText("すべて（6）");
  // SSRS's 「レポートの表示」: the values are read when 表示 is pressed (apply: button); the defaults at once.
  await expect(bar.getByRole("button", { name: "表示" })).toBeVisible();
  const table = page.locator('[data-tile="受注の表"]');
  await expect(table.locator("[role=columnheader] .ssg-header-label")).toHaveText(["地域", "受注日", "受注番号", "顧客名", "商品", "数量", "単価", "金額"]);
  await expect(table).toContainText("北海道・東北(341件)");
  await expect(table.locator(".ssg-total-row").last()).toHaveText("合計37,266¥120,950,040");
  expect(reads.filter((r) => r.name === "受注一覧.受注").map((r) => r.params)).toEqual([{ 開始日: "2025-04-01", 終了日: "2026-10-30", 地域: ALL }]);
  expect(errors).toEqual([]);
});

const hash = (name: string, search = "") => `#/${encodeURIComponent(name)}${search ? `?${search}` : ""}`;

test("a drill-through moved from SSRS: a click on an order number opens 受注明細 with it, read at once; 戻る comes back", async ({ page }) => {
  const reads: { name: string; params: Record<string, unknown> }[] = [];
  const errors: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/query")) reads.push(r.postDataJSON());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  const list = hash("受注一覧", `${encodeURIComponent("終了日")}=2026-10-30`);
  await page.goto(`/${list}`);
  const table = page.locator('[data-tile="受注の表"]');
  // The order numbers are links (the column's open); the other cells are not.
  const link = table.locator(".ssg-body-cell.devbi-link").first();
  await expect(link).toBeVisible();
  await expect(table.locator(".ssg-body-cell.devbi-link")).not.toHaveCount(0);
  const no = (await link.textContent())!.trim();
  expect(no).toMatch(/^J\d+$/);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${hash("受注明細", `${encodeURIComponent("受注番号")}=${no}`).replace(/[?]/g, "\\?")}$`));
  await expect(page.locator(".devbi-head h1")).toHaveText("受注明細");
  await expect(page.locator(".devbi-params").getByLabel("受注番号")).toHaveValue(no);
  const lines = page.locator('[data-tile="明細の表"]');
  await expect(lines.locator("[role=columnheader] .ssg-header-label")).toHaveText(["行", "受注日", "顧客名", "商品分類", "商品", "数量", "単価", "金額"]);
  await expect(lines.locator(".ssg-total-row").last()).toHaveText(/^合計[\d,]+¥[\d,]+$/);
  expect(reads.filter((r) => r.name === "受注明細.明細").map((r) => r.params)).toEqual([{ 受注番号: no }]);

  // 戻る: the list as it was (its values in the address).
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${list.replace(/[?]/g, "\\?")}$`));
  await expect(table.locator(".ssg-total-row").last()).toHaveText("合計37,266¥120,950,040");

  // By keyboard: Enter on an order number opens it too.
  await table.locator(".ssg-body-cell.devbi-link").nth(1).click({ modifiers: ["Shift"] });
  await expect(page.locator(".devbi-head h1")).toHaveText("受注一覧");
  await page.keyboard.press("Enter");
  await expect(page.locator(".devbi-head h1")).toHaveText("受注明細");
  expect(errors).toEqual([]);
});

test("a hand-written open: the 受注数 of a customer opens 受注明細の検索 (onOpen: wait) for them with this report's period and regions, read at once", async ({ page }) => {
  const rows: Record<string, unknown>[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/rows")) rows.push(r.postDataJSON().params);
  });
  await page.goto("/#/sales-report");
  const customers = page.locator('[data-tile="customers"]');
  const link = customers.locator(".ssg-body-cell.devbi-link").first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator(".devbi-head h1")).toHaveText("受注明細の検索");
  await expect(page).toHaveURL(/#\/sales-search\?.*customer=\d+/);
  // Read without 表示, with the customer, the period and the regions of the report.
  await expect.poll(() => rows.length).toBeGreaterThan(0);
  expect(rows[0]).toEqual({ from: expect.stringMatching(/^\d{4}-04-01$/), to: null, regions: expect.arrayContaining(ALL), customer: expect.any(Number) });
  await expect(page.locator('[data-tile="lines"] .ssg-body-cell').first()).toBeVisible();

  // 戻る and 進む: the search opened by the click reads at once again (it waits only when opened by itself).
  await page.goBack();
  await expect(page.locator(".devbi-head h1")).toHaveText("受注明細レポート");
  const before = rows.length;
  await page.goForward();
  await expect(page.locator(".devbi-head h1")).toHaveText("受注明細の検索");
  await expect.poll(() => rows.length).toBeGreaterThan(before);
  await page.goto("/#/sales-search");
  await page.reload();
  await expect(page.locator(".devbi-params").getByRole("button", { name: "表示" })).toBeVisible();
  await expect(page.locator('[data-tile="lines"]')).toContainText("「表示」を押してください");
});
