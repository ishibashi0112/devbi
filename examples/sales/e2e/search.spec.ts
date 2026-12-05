import { expect, test, type Page } from "@playwright/test";

// dashboards/sales-search.dash.json: the same dataset as sales-report (api/order_lines.sql), with `"onOpen": "wait"`:
// like a company's lookup screen, nothing is read until the conditions are in and 表示 is pressed. Its table is a
// server-side one (`"rows": "server"`): 表示 reads its first block (api/rows), not every row.
const bar = (page: Page) => page.locator(".devbi-params");
const field = (page: Page, name: string) => bar(page).locator(`[data-param="${name}"]`);
const lines = (page: Page) => page.locator('[data-tile="lines"]');
const show = (page: Page) => bar(page).getByRole("button", { name: "表示" });

function watch(page: Page) {
  const api: { name: string; params: Record<string, unknown> }[] = [];
  const blocks: { name: string; params: Record<string, unknown>; start: number; count?: boolean }[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/query")) api.push(r.postDataJSON());
    if (r.url().endsWith("/api/rows")) blocks.push(r.postDataJSON());
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The table's readings: its first block and count, with the parameters' values.
  return { api, errors, reads: () => blocks.filter((a) => a.name === "order_lines" && a.start === 0 && a.count).map((a) => a.params) };
}

test("onOpen: wait reads nothing until 表示, then reads again only on 表示", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/#/sales-search");
  // The bar is there with its choices, the table waits.
  await expect(field(page, "regions").getByRole("button")).toHaveText("すべて（6）");
  await expect(lines(page).locator(".devbi-tile-needs")).toHaveText("条件を入れて「表示」を押してください");
  await expect(show(page)).toBeEnabled();
  await expect(page.getByRole("button", { name: "更新" })).toBeDisabled();
  // Only the choices' datasets are read (the regions may come from their morning snapshot).
  await expect.poll(() => seen.api.map((a) => a.name)).toContain("customers");
  expect(seen.reads()).toEqual([]);
  expect(seen.api.map((a) => a.name)).not.toContain("order_lines");

  // Conditions in: still nothing read.
  await field(page, "from").getByLabel("受注日（から）").fill("2024-04-01");
  await field(page, "from").getByLabel("受注日（から）").press("Enter");
  await field(page, "regions").getByRole("button").click();
  await page.getByRole("button", { name: "すべて外す" }).click();
  await page.getByRole("checkbox", { name: "関東" }).check();
  await page.keyboard.press("Escape");
  await expect(field(page, "regions").getByRole("button")).toHaveText("関東");
  await expect(lines(page).locator(".devbi-tile-needs")).toBeVisible();
  expect(seen.reads()).toEqual([]);

  // 表示: one read, with the values in the bar.
  await show(page).click();
  await expect(lines(page)).toContainText("J1");
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
  expect(seen.reads()).toEqual([{ from: "2024-04-01", to: null, regions: ["関東"], customer: null }]);
  await expect(show(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "更新" })).toBeEnabled();

  // Then as `apply: "button"`: a change waits for 表示.
  await field(page, "to").getByLabel("受注日（まで）").fill("2024-04-30");
  await field(page, "to").getByLabel("受注日（まで）").press("Enter");
  await expect(show(page)).toBeEnabled();
  expect(seen.reads()).toHaveLength(1);
  await show(page).click();
  await expect.poll(() => seen.reads().at(-1)).toEqual({ from: "2024-04-01", to: "2024-04-30", regions: ["関東"], customer: null });

  // A link with the values opens with them in the bar, and waits for 表示 too.
  const before = seen.reads().length;
  await page.reload();
  await expect(field(page, "to").getByLabel("受注日（まで）")).toHaveValue("2024-04-30");
  await expect(field(page, "regions").getByRole("button")).toHaveText("関東");
  await expect(lines(page).locator(".devbi-tile-needs")).toHaveText("条件を入れて「表示」を押してください");
  expect(seen.reads()).toHaveLength(before);
  await show(page).click();
  await expect.poll(() => seen.reads().length).toBe(before + 1);
  expect(seen.errors).toEqual([]);
});
