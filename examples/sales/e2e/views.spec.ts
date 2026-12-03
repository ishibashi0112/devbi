import { expect, test, type Page } from "@playwright/test";

// vite.config.ts has devbi({ views: true }): a dashboard reads devbi-view.txt?project=…&dashboard=…&via=… once each
// time it is put on the page, for the web server's access log to count (the admin console). Not for its filters.
const kpi = (page: Page) => page.locator('[data-tile="kpi-revenue"]').getByTestId("kpi-value");

function watchViews(page: Page) {
  const views: Record<string, string>[] = [];
  const statuses: number[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.endsWith("/devbi-view.txt")) views.push(Object.fromEntries(url.searchParams));
  });
  page.on("response", (r) => {
    if (new URL(r.url()).pathname.endsWith("/devbi-view.txt")) statuses.push(r.status());
  });
  return { views, statuses };
}

const view = (dashboard: string, via = "app") => ({ project: "examples/sales", dashboard, via });

test("a dashboard counts one view when it opens, not for its period or filters; the list counts none", async ({ page }) => {
  const { views, statuses } = watchViews(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "ダッシュボード", level: 1 })).toBeVisible();
  await page.locator('a[href="#/sales"]').click();
  await expect(kpi(page)).toHaveText(/^¥[\d,]+$/);
  await expect.poll(() => views).toEqual([view("sales")]);

  await page.locator('[data-tile="period"]').getByRole("button", { name: "全期間" }).click();
  await expect(kpi(page)).toHaveText("¥193,161,410");
  await page.locator('[data-tile="region"]').getByRole("button", { name: /関東/ }).click();
  await expect(page.locator(".devbi-filters")).toContainText("関東");

  await page.getByRole("link", { name: "← 一覧へ" }).click();
  await page.locator('a[href="#/sales-db"]').click();
  await expect(kpi(page)).toHaveText(/^¥[\d,]+$/);
  await expect.poll(() => views).toEqual([view("sales"), view("sales-db")]);
  // Opened again (a reload): one more
  await page.reload();
  await expect(kpi(page)).toHaveText(/^¥[\d,]+$/);
  await expect.poll(() => views).toEqual([view("sales"), view("sales-db"), view("sales-db")]);
  await expect.poll(() => statuses).toEqual([200, 200, 200]);
});

test("a parameter changed (in the bar or the address) is the same view", async ({ page }) => {
  const { views } = watchViews(page);
  await page.goto("/#/sales-report?from=2024-04-01");
  const to = page.getByLabel("受注日（まで）");
  await expect(to).toHaveValue("");
  await expect.poll(() => views).toEqual([view("sales-report")]);
  await to.fill("2024-04-30");
  await to.press("Enter");
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toContain("to=2024-04-30");
  await page.goto("/#/sales-report?from=2024-05-01");
  await expect(page.getByLabel("受注日（から）")).toHaveValue("2024-05-01");
  await page.waitForTimeout(300);
  expect(views).toEqual([view("sales-report")]);
});

test("an embedded dashboard says it was embedded", async ({ page }) => {
  const { views } = watchViews(page);
  await page.goto("/embed-demo.html");
  await expect(kpi(page)).toHaveText(/^¥[\d,]+$/);
  await expect.poll(() => views).toEqual([view("sales-db", "embed")]);
  // Another dashboard in the same place: one view of it
  await page.getByLabel("レポート").selectOption("sales");
  await expect(page.locator('[data-tile="period"]')).toBeVisible();
  await expect.poll(() => views).toEqual([view("sales-db", "embed"), view("sales", "embed")]);
  // Mounted again with another theme only, or with a name no dashboard has: no view
  await page.evaluate(async () => {
    const { mount } = (await import("./devbi-embed.js" as string)) as { mount: (el: string, o: object) => void };
    mount("#report-area", { dashboard: "sales", theme: "dark" });
    mount("#report-area", { dashboard: "no-such-dashboard" });
  });
  await expect(page.locator("#report-area")).toContainText("no-such-dashboard");
  await page.waitForTimeout(300);
  expect(views).toEqual([view("sales-db", "embed"), view("sales", "embed")]);
});
