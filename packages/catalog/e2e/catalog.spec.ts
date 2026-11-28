// The admin console from e2e/setup.ts's repository: the four screens, the links, and that nothing from the
// repository runs as a script or leaves the page.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const file = process.env.DEVBI_CATALOG_PAGE!;
const url = (hash = "") => `${pathToFileURL(file).href}${hash}`;

/** Every error the page logs (a script error, or a Content-Security-Policy that refused something). */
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

test("全体: the numbers, the projects and the latest changes, with repository text as text", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url());
  await expect(page.locator("h1")).toHaveText("管理画面 <b>テスト</b>");
  await expect(page).toHaveTitle("管理画面 <b>テスト</b>");
  await expect(page.locator(".stat").filter({ hasText: "プロジェクト" }).locator(".v")).toHaveText("2");
  await expect(page.locator(".stat").filter({ hasText: "問題" }).locator(".v")).toHaveText("0");
  const projects = page.locator("section", { has: page.locator("h2#projects") });
  await expect(projects.locator("tbody tr")).toHaveCount(2);
  await expect(projects.locator("tbody tr").filter({ hasText: "reports/sales" })).toContainText("売上");
  // 見ておきたいもの: devbi ^0.1.0 in one project, ^0.1.1 in the other.
  await expect(page.getByText("版がちがう")).toBeVisible();
  // The subject is shown as it is: no element made from it, nothing run.
  await expect(page.locator(".commit .subj").filter({ hasText: "売上の見出し" })).toContainText('<img src=x onerror="window.__xss=1"></script>');
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("the page has no password, token or address of the database in it", () => {
  const html = readFileSync(file, "utf8");
  expect(html).not.toContain("secret-token");
  expect(html).not.toContain("db-password");
  expect(html).not.toContain("db.example");
  expect(html).toContain("https://github.com/acme/reports");
});

test("プロジェクト: its tabs, its SQL, its data and its deleted dashboard", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url());
  await page.locator(".rail").getByRole("link", { name: /reports\/sales/ }).click();
  await expect(page.locator("h1")).toHaveText("売上");
  await expect(page.locator(".meta")).toContainText("営業企画");
  await expect(page.locator(".meta")).toContainText("DEVBI_DB（pg）");
  const dashboards = page.getByRole("tabpanel");
  await expect(dashboards.getByRole("link", { name: "#/sales" })).toBeVisible();
  await expect(dashboards.getByRole("link", { name: "本番" })).toHaveAttribute("href", "https://bi.example/sales/#/sales");
  await expect(dashboards).toContainText("#/old");
  await expect(dashboards.getByRole("link", { name: "消す前のファイル" })).toHaveAttribute("href", /^https:\/\/github\.com\/acme\/reports\/blob\/[0-9a-f]{40}\/reports\/sales\/dashboards\/old\.dash\.json$/);

  await page.getByRole("tab", { name: /SQL/ }).click();
  await expect(page).toHaveURL(/#\/project\?path=reports%2Fsales&tab=sql$/);
  await expect(page.getByRole("tabpanel")).toContainText("受注の明細");
  await page.getByText("SQL を見る").click();
  await expect(page.locator("pre.code")).toContainText("SELECT * FROM orders WHERE region = :region");

  await page.getByRole("tab", { name: /データのファイル/ }).click();
  await expect(page.getByRole("tabpanel")).toContainText("data/sales.csv");
  await expect(page.getByRole("tabpanel").locator("tbody tr").first()).toContainText("2026/11/10");

  await page.goBack();
  await expect(page).toHaveURL(/tab=sql$/);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("ダッシュボード: its tiles, what it reads, its old name, and its history", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url("#/dashboard?project=reports%2Fsales&name=sales"));
  await expect(page.locator("h1")).toHaveText("売上 <i>ダッシュボード</i>");
  await expect(page.locator(".mini > div")).toHaveCount(2);
  const flow = page.locator(".flow");
  await expect(flow).toContainText("models/sales.metrics.yaml");
  await expect(flow).toContainText("data/sales.csv");
  await expect(flow).toContainText("api/orders.sql");
  await expect(page.locator(".kv")).toContainText("#/sales-db");
  const history = page.locator("section", { has: page.locator("h2#history") });
  await expect(history.locator(".commit")).toHaveCount(3);
  await expect(history.locator(".tag.own")).toHaveCount(2);
  await expect(history).toContainText("ダッシュボード sales-db を sales に名前を変えました（前の URL #/sales-db は開けなくなりました）");
  const sha = history.locator(".commit .by a.ext").first();
  await expect(sha).toHaveAttribute("href", /^https:\/\/github\.com\/acme\/reports\/commit\/[0-9a-f]{40}$/);
  await expect(sha).toHaveAttribute("target", "_blank");
  await expect(sha).toHaveAttribute("rel", "noopener noreferrer");
  await expect(history.getByRole("link", { name: "#9" })).toHaveAttribute("href", "https://github.com/acme/reports/pull/9");

  // The old name: where it went.
  await page.goto(url("#/dashboard?project=reports%2Fsales&name=sales-db"));
  await expect(page.getByRole("link", { name: "#/sales" })).toBeVisible();
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("変更の履歴: narrowed by project and person, in the URL", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url("#/history"));
  await expect(page.locator(".commit")).toHaveCount(3);
  await page.getByLabel("プロジェクト").selectOption("reports/hr");
  await expect(page).toHaveURL(/#\/history\?project=reports%2Fhr$/);
  await expect(page.locator(".commit")).toHaveCount(1);
  await page.getByLabel("プロジェクト").selectOption({ label: "すべて" });
  await page.getByLabel("人").selectOption("鈴木 花子");
  await expect(page.locator(".commit")).toHaveCount(1);
  await expect(page.locator(".commit")).toContainText("売上の見出し");
  await page.reload();
  await expect(page.getByLabel("人")).toHaveValue("鈴木 花子");
  await page.goto(url("#/history?days=1"));
  await expect(page.getByText("当てはまる変更はありません。")).toBeVisible();
  await noOverflow(page);
  expect(errors).toEqual([]);
});
