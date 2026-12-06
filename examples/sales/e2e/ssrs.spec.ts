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
