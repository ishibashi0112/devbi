import { expect, test, type Page } from "@playwright/test";
import { readXlsx } from "devbi";
import { readFileSync } from "node:fs";
import { chooseExport } from "./file-menu.js";

// dashboards/sales-search.dash.json's table has `"rows": "server"`: the server filters, sorts, counts and adds up
// (api/rows, api/values, api/aggregate), and the table reads the blocks in view (100 rows each). Excel reads every
// row its filters leave (api/query with them).
const bar = (page: Page) => page.locator(".devbi-params");
const field = (page: Page, name: string) => bar(page).locator(`[data-param="${name}"]`);
const lines = (page: Page) => page.locator('[data-tile="lines"]');
const show = (page: Page) => bar(page).getByRole("button", { name: "表示" });
/** The texts of a column (the rows drawn). */
const cells = (page: Page, column: string) => lines(page).locator(`.ssg-body-row [role=gridcell][data-ssg-col-key="${column}"]`).allInnerTexts();
const totalRow = (page: Page) => lines(page).locator(".ssg-total-row").last();

type Body = Record<string, unknown> & { name: string; params: Record<string, unknown> };

function watch(page: Page) {
  const calls: { what: string; body: Body }[] = [];
  page.on("request", (r) => {
    const m = /\/api\/(rows|values|aggregate|query)$/.exec(r.url());
    if (m) calls.push({ what: m[1]!, body: r.postDataJSON() });
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const of = (what: string) => calls.filter((c) => c.what === what && c.body.name === "order_lines").map((c) => c.body);
  return { calls, errors, of };
}

async function openMenu(page: Page, column: string) {
  const header = lines(page).getByRole("columnheader", { name: new RegExp(column) });
  await header.hover();
  await header.getByRole("button", { name: "列メニュー" }).click();
}

test("rows: server reads the rows in view, and the server filters, sorts and adds them up", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/#/sales-search?from=2024-04-01&to=2024-04-30");
  await show(page).click();
  // April 2024: 172 lines, 1,667 pieces, ¥5,567,780 (as the table in the browser adds them up: report.spec.ts).
  await expect(lines(page)).toContainText("J10001");
  await expect(totalRow(page)).toContainText("1,667¥5,567,780");
  // One block with its count, the totals (and the data bar's range) of every row; never every row.
  expect(seen.of("rows").map(({ start, end, count }) => ({ start, end, count }))).toEqual([{ start: 0, end: 100, count: true }]);
  expect(seen.of("aggregate").map((b) => b.aggs)).toEqual([{ 数量: ["sum"], 金額: ["sum", "min", "max"] }]);
  expect(seen.of("query")).toEqual([]);
  await expect(lines(page).getByRole("grid")).toHaveAttribute("aria-rowcount", "174");

  // To the last row: the next block, no count again.
  await lines(page).locator('[role=gridcell][data-ssg-col-key="受注番号"]').first().click();
  await page.keyboard.press("Control+End");
  await expect.poll(() => seen.of("rows").map(({ start, count }) => [start, count ?? false])).toEqual([
    [0, true],
    [100, false],
  ]);

  // The search box: the server searches the text columns, counts again and adds up again.
  await lines(page).getByPlaceholder("表の中を検索").fill("グリス");
  await expect.poll(async () => [...new Set(await cells(page, "商品"))]).toEqual(["グリス"]);
  expect(seen.of("rows").at(-1)).toMatchObject({ start: 0, count: true, globalText: "グリス" });
  await expect.poll(() => seen.of("aggregate").at(-1)?.globalText).toBe("グリス");

  // A column's filter: its values from the server (with the search box's text), then only 関東.
  await openMenu(page, "地域");
  await page.getByRole("menuitem", { name: "フィルター…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: "関東" })).toBeVisible();
  expect(seen.of("values").at(-1)).toMatchObject({ column: "地域", globalText: "グリス" });
  await dialog.getByRole("checkbox", { name: "（すべて選択）" }).uncheck();
  await dialog.getByRole("checkbox", { name: "関東" }).check();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect.poll(async () => [...new Set(await cells(page, "地域"))]).toEqual(["関東"]);
  expect(seen.of("rows").at(-1)?.columnFilters).toHaveProperty("地域");

  // Sorted by 金額, largest first: by the server, over every row the filters leave.
  await openMenu(page, "金額");
  await page.getByRole("menuitemradio", { name: "降順で並び替え" }).click();
  await expect.poll(() => seen.of("rows").at(-1)?.sort).toEqual([{ columnKey: "金額", direction: "desc" }]);
  await expect.poll(async () => {
    const amounts = (await cells(page, "金額")).map((t) => Number(t.replace(/[¥,]/g, "")));
    return amounts.length > 1 && amounts.every((a, i) => i === 0 || amounts[i - 1]! >= a);
  }).toBe(true);
  const shown = await cells(page, "受注番号");
  const totals = await totalRow(page).innerText();

  // Excel: every row the filters leave (here all of them are on the page), in the table's order, with its totals.
  const [download] = await Promise.all([page.waitForEvent("download"), chooseExport(page, "Excel（.xlsx）")]);
  const file = readFileSync((await download.path())!);
  const sheet = await readXlsx(file, { sheet: "受注明細", header: false });
  const rows = sheet.columns[0]!.values.map((_, i) => sheet.columns.map((c) => c.values[i] as string | null));
  expect(rows[2]![0]).toBe("表の検索・列のフィルターで絞った行です");
  const at = rows.findIndex((r) => r[0] === "受注日");
  const body = rows.slice(at + 1, -1);
  expect(body.map((r) => r[1])).toEqual(shown);
  expect(new Set(body.map((r) => `${r[4]} ${r[6]}`))).toEqual(new Set(["関東 グリス"]));
  const total = rows.at(-1)!;
  expect(total[0]).toBe("合計");
  expect(total[9]).toBe(String(body.reduce((sum, r) => sum + Number(r[9]), 0)));
  expect(totals).toContain(`¥${Number(total[9]).toLocaleString("en-US")}`);
  expect(seen.of("query").at(-1)).toMatchObject({ globalText: "グリス", sort: [{ columnKey: "金額", direction: "desc" }] });

  // Other parameters: read from the top again, counted and added up again (the viewer's filters stay).
  await field(page, "to").getByLabel("受注日（まで）").fill("2024-05-31");
  await field(page, "to").getByLabel("受注日（まで）").press("Enter");
  const before = seen.of("rows").length;
  await show(page).click();
  await expect.poll(() => seen.of("rows").slice(before).some((b) => b.count && (b.params as { to: string }).to === "2024-05-31")).toBe(true);
  await expect.poll(async () => (await cells(page, "受注番号")).length).toBeGreaterThan(shown.length);
  await expect.poll(async () => [...new Set(await cells(page, "地域"))]).toEqual(["関東"]);
  expect(seen.errors).toEqual([]);
});

test("rows: server says why the server could not read a block, and reads again with the next change", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/#/sales-search?from=2024-04-01&to=2024-04-30");
  await show(page).click();
  await expect(lines(page)).toContainText("J10001");
  // A number filter the server refuses (as an old page or another program might send): its reason above the table.
  await page.route("**/api/rows", (route) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "api/order_lines.sql: 列 金額 の条件: mode \"x\" は使えません" }) }));
  await lines(page).getByPlaceholder("表の中を検索").fill("ウエス");
  // (the grid says too that a block failed, with its button to try again)
  await expect(lines(page).locator(".devbi-grid-message")).toHaveText("API の order_lines を読めません（400）: api/order_lines.sql: 列 金額 の条件: mode \"x\" は使えません");
  await expect(lines(page).getByRole("button", { name: "再試行" })).toBeVisible();
  await page.unroute("**/api/rows");
  await lines(page).getByPlaceholder("表の中を検索").fill("グリス");
  await expect.poll(async () => [...new Set(await cells(page, "商品"))]).toEqual(["グリス"]);
  await expect(lines(page).getByRole("alert")).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});
