// The admin console made with --access-log (e2e/setup.ts's IIS log): the views on the overview, a project's
// dashboards and a dashboard's page, and the names from the log shown as text.
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const url = (hash = "") => `${pathToFileURL(process.env.DEVBI_CATALOG_VIEWS_PAGE!).href}${hash}`;

function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => {
    if (!r.url().startsWith("file:")) errors.push(`request: ${r.url()}`);
  });
  return errors;
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("全体: the views of the last 30 days, the most opened, the unopened, and names from the log as text", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url());
  await expect(page.locator(".stat").filter({ hasText: "この 30 日の閲覧" }).locator(".v")).toHaveText("4");
  const views = page.locator("section", { has: page.locator("h2#views") });
  await expect(views).toContainText("Web サーバーのアクセスログ 1 ファイル");
  await expect(views).toContainText("同じ人の同じダッシュボードは 1 分に 1 回まで");
  const rows = views.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  // sales: 2 by its name, 1 by the name it had before (sales-db); 3 people
  await expect(rows.first()).toContainText("#/sales");
  await expect(rows.first().locator("td").nth(2)).toHaveText("3 回・3 人");
  await expect(rows.nth(1)).toContainText("#/team");
  await expect(rows.nth(1).locator("td").nth(2)).toHaveText("0");
  await expect(rows.nth(1).locator("td").nth(3)).toHaveText("1 回・1 人");
  await expect(views).toContainText('#/<img src=x onerror="window.__xss=3">（1）');
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
  // 見ておきたいもの: the dashboard no one opened in 90 days
  // (of the projects the logs have lines of; people was added after the logs begin)
  await expect(page.locator("li", { hasText: "開かれていない" })).toContainText(/reports\/hr #\/people 足してからの \d+ 日の間、開かれていません/);
  await expect(page.locator("li", { hasText: "開かれていない" })).toHaveCount(1);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("プロジェクトとダッシュボード: the views of each dashboard, by period and by day", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url("#/project?path=reports%2Fsales"));
  const table = page.locator("table").first();
  await expect(table.locator("thead")).toContainText("この 30 日の閲覧");
  await expect(table.locator("tr", { hasText: "#/sales" }).first()).toContainText("3 回・3 人");

  await page.goto(url("#/dashboard?project=reports%2Fsales&name=sales"));
  const views = page.locator("section", { has: page.locator("h2#views") });
  await expect(views.locator(".stat").nth(0)).toContainText("この 7 日3 回・3 人");
  await expect(views.locator(".stat").nth(2)).toContainText("この 90 日3 回・3 人");
  await expect(views.locator("h2")).toContainText("最後に開かれたのは");
  // one bar for each day with views (2 days back, 1 day back)
  await expect(views.locator(".bars rect")).toHaveCount(2);
  // where: in all the logs (the view 100 days back too)
  await expect(views).toContainText("開かれた場所（ログの全期間）: ダッシュボードのサイト 3 回、ほかのアプリへの埋め込み 1 回");
  await noOverflow(page);

  await page.goto(url("#/dashboard?project=reports%2Fhr&name=people"));
  await expect(page.locator("section", { has: page.locator("h2#views") }).locator("h2")).toContainText("ログの期間には開かれていません");
  await noOverflow(page);
  expect(errors).toEqual([]);
});
