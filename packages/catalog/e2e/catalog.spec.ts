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
  await expect(page.locator("main > .notice")).toHaveText("<script>window.__notice=1</script>社内の人だけに見せてください");
  expect(await page.evaluate(() => (window as { __notice?: number }).__notice)).toBeUndefined();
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
  await expect(page.locator(".meta").getByRole("link", { name: "本番で開く" })).toHaveAttribute("href", "https://bi.example/sales/");
  const dashboards = page.getByRole("tabpanel");
  await expect(dashboards.getByRole("link", { name: "#/sales" })).toBeVisible();
  await expect(dashboards.locator("tr", { hasText: "#/sales" }).getByRole("link", { name: "本番" })).toHaveAttribute("href", "https://bi.example/sales/#/sales");
  await expect(dashboards).toContainText("#/old");
  await expect(dashboards.getByRole("link", { name: "消す前のファイル" })).toHaveAttribute("href", /^https:\/\/github\.com\/acme\/reports\/blob\/[0-9a-f]{40}\/reports\/sales\/dashboards\/old\.dash\.json$/);

  await page.getByRole("tab", { name: /SQL/ }).click();
  await expect(page).toHaveURL(/#\/project\?path=reports%2Fsales&tab=sql$/);
  await expect(page.getByRole("tabpanel")).toContainText("受注の明細");
  await expect(page.getByRole("tabpanel")).toContainText("api/orders.sql");
  await noOverflow(page);
  await page.getByText("SQL を見る").first().click();
  await expect(page.locator("pre.code").first()).toContainText("SELECT * FROM orders WHERE region = :region");

  await page.getByRole("tab", { name: /書き込み/ }).click();
  await expect(page).toHaveURL(/tab=actions$/);
  const action = page.getByRole("tabpanel").locator(".sql", { hasText: "actions/order_note.sql" });
  await expect(action).toContainText("受注にメモを残す");
  await expect(action).toContainText("DEVBI_WRITE_DB");
  await expect(action).toContainText("役割: 営業");
  await expect(action).toContainText(":user.id");
  await expect(action.locator(".kv")).toContainText("行を直す（UPDATE） 表 orders");
  await expect(action.locator(".kv")).toContainText("id integer 欄なし");
  await expect(action.getByRole("link", { name: "sales" })).toHaveAttribute("href", "#/dashboard?project=reports%2Fsales&name=sales");
  await noOverflow(page);
  await page.getByRole("tab", { name: /行レベル制御/ }).click();
  await expect(page.getByRole("tabpanel").locator("tr", { hasText: "actions/order_note.sql" })).toContainText("営業");

  await page.getByRole("tab", { name: /データのファイル/ }).click();
  await expect(page.getByRole("tabpanel")).toContainText("data/sales.csv");
  await expect(page.getByRole("tabpanel").locator("tbody tr", { hasText: "data/sales.csv" })).toContainText("2026/11/10");

  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/tab=sql$/);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("ダッシュボード: its tiles, what it reads, its old name, and its history", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url("#/dashboard?project=reports%2Fsales&name=sales"));
  await expect(page.locator("h1")).toHaveText("売上 <i>ダッシュボード</i>");
  await expect(page.locator(".mini > div")).toHaveCount(3);
  const flow = page.locator(".flow");
  await expect(flow).toContainText("models/sales.metrics.yaml");
  await expect(flow).toContainText("data/sales.csv");
  await expect(flow).toContainText("api/orders.sql");
  // What it writes: the action, its table and the write connection.
  await expect(flow.locator(".row", { hasText: "actions/order_note.sql" })).toContainText("書き込む表orders");
  await expect(flow.locator(".row", { hasText: "actions/order_note.sql" })).toContainText("DEVBI_WRITE_DB");
  await expect(page.locator("tr", { hasText: "note" }).first()).toContainText("書き込み actions/order_note.sql");
  await expect(page.locator(".kv")).toContainText("#/sales-db");
  const history = page.locator("section", { has: page.locator("h2#history") });
  await expect(history.locator(".commit")).toHaveCount(3);
  await expect(history.locator(".tag.own")).toHaveCount(2);
  await expect(history).toContainText("ダッシュボード sales-db を sales に名前を変えました（前の URL #/sales-db は開けなくなりました）");
  // A file as it was in that commit (the first commit's dash.json had its old name): linked at that commit.
  const first = history.locator(".commit").last();
  const firstSha = /\/commit\/([0-9a-f]{40})$/.exec((await first.locator(".by a.ext").getAttribute("href"))!)![1];
  await expect(first.getByRole("link", { name: "reports/sales/dashboards/sales-db.dash.json" })).toHaveAttribute(
    "href",
    `https://github.com/acme/reports/blob/${firstSha}/reports/sales/dashboards/sales-db.dash.json`,
  );
  const sha = history.locator(".commit .by a.ext").first();
  await expect(sha).toHaveAttribute("href", /^https:\/\/github\.com\/acme\/reports\/commit\/[0-9a-f]{40}$/);
  await expect(sha).toHaveAttribute("target", "_blank");
  await expect(sha).toHaveAttribute("rel", "noopener noreferrer");
  await expect(history.getByRole("link", { name: "#9" })).toHaveAttribute("href", "https://github.com/acme/reports/pull/9");
  // 直すとき: the command and the URL from reports/sales/vite.config.ts and package.json.
  const edit = page.locator("section", { has: page.locator("h2#edit") });
  await expect(edit.locator(".steps")).toContainText("reports/sales で npm run dev を実行して");
  await expect(edit.locator(".steps")).toContainText("http://localhost:5300/#/sales を開いて「編集」");
  await expect(edit).toContainText("reports/sales/vite.config.ts");

  await noOverflow(page);

  // The old name: where it went.
  await page.goto(url("#/dashboard?project=reports%2Fsales&name=sales-db"));
  await expect(page.getByRole("link", { name: "#/sales" })).toBeVisible();

  // A dashboard moved from another project: where it was, its history from there, and its old place's URL.
  await page.goto(url("#/dashboard?project=reports%2Fsales&name=team"));
  await expect(page.locator(".kv")).toContainText("reports/hr/dashboards/team.dash.json から動かしました");
  await expect(page.locator(".kv")).not.toContainText("名前を変えました");
  const moved = page.locator("section", { has: page.locator("h2#history") });
  await expect(moved.locator(".commit")).toHaveCount(3);
  await expect(moved.locator(".commit", { hasText: "team を直す" })).toContainText("reports/hr/dashboards/team.dash.json");
  await expect(moved.locator(".commit", { hasText: "team を売上へ動かす" })).toContainText("ダッシュボード team を reports/hr から reports/sales に動かしました");
  await page.goto(url("#/dashboard?project=reports%2Fhr&name=team"));
  await expect(page.getByRole("link", { name: "#/team" })).toHaveAttribute("href", "#/dashboard?project=reports%2Fsales&name=team");
  // A project with no Vite config that says it: the usual steps.
  await page.goto(url("#/dashboard?project=reports%2Fhr&name=people"));
  await expect(page.locator("section", { has: page.locator("h2#edit") }).locator(".steps")).toContainText("reports/hr で、プロジェクトの開発サーバーを開く（npm run dev など）");
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("変更の履歴: narrowed by project and person, in the URL", async ({ page }) => {
  const errors = errorsOf(page);
  await page.goto(url("#/history"));
  await expect(page.locator(".top .asof")).toContainText("main に入った単位");
  await expect(page.locator(".commit")).toHaveCount(5);
  await page.getByLabel("プロジェクト").selectOption("reports/hr");
  await expect(page).toHaveURL(/#\/history\?project=reports%2Fhr$/);
  await expect(page.locator(".commit")).toHaveCount(3);
  // sales: its own commits and team's from before it moved there
  await page.getByLabel("プロジェクト").selectOption("reports/sales");
  await expect(page.locator(".commit")).toHaveCount(5);
  await expect(page.locator(".commit", { hasText: "team を直す" }).locator(".files")).toContainText("reports/hr/dashboards/team.dash.json");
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
