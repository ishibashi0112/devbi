import { expect, test, type Page } from "@playwright/test";

// The schedule tile (dashboards/schedule.dash.json, api/schedules.sql): people × days, the days in the dashboard's
// hidden parameters from and until, so the SQL reads only those days.
const tile = (page: Page) => page.locator('[data-tile="plan"]');
const cell = (page: Page, person: string, day: string) => tile(page).locator("tbody tr").filter({ has: page.getByRole("rowheader", { name: person, exact: true }) }).locator(`td[data-day="${day}"]`);
const period = (page: Page) => tile(page).locator(".devbi-sch-period");

/** The dataset requests the page makes (their parameters). */
function reads(page: Page): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/query")) return;
    const body = JSON.parse(r.postData() ?? "{}") as { name: string; params: Record<string, unknown> };
    if (body.name === "schedules") out.push(body.params);
  });
  return out;
}

test("lays out a week of entries, person by person, and moves by the week and the month", async ({ page }) => {
  // a day outside the days shown: no 今日 mark, whatever day the test runs
  await page.clock.setFixedTime(new Date("2026-11-20T10:00:00+09:00"));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const params = reads(page);
  await page.goto("/#/schedule?from=2026-12-07&until=2026-12-14");
  await expect(period(page)).toHaveText("2026年12月7日（月）〜13日（日）");
  await expect(tile(page).getByRole("button", { name: "1週" })).toHaveAttribute("aria-pressed", "true");
  // Every person in the SQL's order, also one with nothing that week (the SQL starts from the people).
  await expect(tile(page).getByRole("rowheader")).toHaveText(["佐藤 健", "鈴木 美咲", "高橋 大輔", "田中 優子", "伊藤 翔太", "渡辺 由美", "山本 拓也", "中村 彩", "小林 誠"]);
  await expect(tile(page).locator("thead th")).toHaveText(["担当者", "12/7（月）", "12/8（火）", "12/9（水）", "12/10（木）", "12/11（金）", "12/12（土）", "12/13（日）"]);
  // A cell: the times as in the database (no shift by the browser's time zone), in time order.
  await expect(cell(page, "佐藤 健", "2026-12-07").getByRole("button")).toHaveText(["9:00–10:00週次会議"]);
  await expect(cell(page, "伊藤 翔太", "2026-12-07").getByRole("button")).toHaveText(["9:00–12:00南海製作所 点検", "13:30–17:00三河物産 納品"]);
  await expect(tile(page).locator('tbody tr:last-child td button')).toHaveCount(0);
  // The kinds' colors, each named in the legend.
  await expect(tile(page).locator(".devbi-sch-legend li")).toHaveText(["休み", "作業", "社内", "訪問"]);
  await expect(cell(page, "佐藤 健", "2026-12-07").getByRole("button")).toHaveAttribute("data-color", "yellow");
  expect(params).toEqual([{ from: "2026-12-07", until: "2026-12-14", section: null }]);

  // › : the next 7 days, read from the database (the URL keeps them, for a link).
  await tile(page).getByRole("button", { name: "次の期間" }).click();
  await expect(period(page)).toHaveText("2026年12月14日（月）〜20日（日）");
  await expect(page).toHaveURL(/#\/schedule\?from=2026-12-14&until=2026-12-21$/);
  // (the period and the URL change before the request goes out: wait for it)
  await expect.poll(() => params.at(-1)).toEqual({ from: "2026-12-14", until: "2026-12-21", section: null });
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
  await expect(tile(page).locator('tbody td[data-day="2026-12-14"] button').first()).toBeVisible();

  // 2週, then 月: a calendar month; ‹ moves by a month.
  await tile(page).getByRole("button", { name: "2週" }).click();
  await expect(period(page)).toHaveText("2026年12月14日（月）〜27日（日）");
  await tile(page).getByRole("button", { name: "月", exact: true }).click();
  await expect(period(page)).toHaveText("2026年12月");
  await expect(tile(page).locator("thead th")).toHaveCount(32);
  await expect.poll(() => params.at(-1)).toEqual({ from: "2026-12-01", until: "2027-01-01", section: null });
  await tile(page).getByRole("button", { name: "前の期間" }).click();
  await expect(period(page)).toHaveText("2026年11月");
  await expect(tile(page).locator("thead th")).toHaveCount(31);
  expect(errors).toEqual([]);
});

test("an entry of several days shows on each, saying until when", async ({ page }) => {
  // a day outside the days shown: no 今日 mark, whatever day the test runs
  await page.clock.setFixedTime(new Date("2026-11-20T10:00:00+09:00"));
  await page.goto("/#/schedule?from=2026-12-01&until=2026-12-08");
  // 伊藤 翔太: work at one place from 12/1 9:00 to 12/3 17:00.
  const first = cell(page, "伊藤 翔太", "2026-12-01").getByRole("button");
  await expect(first).toHaveText(["9:00〜12/3 17:00青葉物産 設置作業"]);
  await expect(cell(page, "伊藤 翔太", "2026-12-02").getByRole("button")).toHaveText(["〜12/3 17:00青葉物産 設置作業"]);
  await expect(cell(page, "伊藤 翔太", "2026-12-03").getByRole("button")).toHaveClass(/devbi-sch-cont/);
  await expect(cell(page, "伊藤 翔太", "2026-12-04").getByRole("button")).toHaveText(["9:00–12:00三河工業 納品", "13:30–17:00青葉物産 修理"]);
});

test("a click on an entry shows its columns; Escape closes it and goes back to the entry", async ({ page }) => {
  // a day outside the days shown: no 今日 mark, whatever day the test runs
  await page.clock.setFixedTime(new Date("2026-11-20T10:00:00+09:00"));
  await page.goto("/#/schedule?from=2026-12-07&until=2026-12-14");
  const entry = cell(page, "鈴木 美咲", "2026-12-08").getByRole("button").first();
  await entry.click();
  const dialog = page.getByRole("dialog", { name: "予定: 瀬戸工業" });
  await expect(dialog).toBeFocused();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog.locator("dt")).toHaveText(["担当者", "種類", "行き先", "開始", "終了", "顧客", "メモ", "課"]);
  await expect(dialog.locator("dd")).toHaveText(["鈴木 美咲", "訪問", "瀬戸工業", /^2026\/12\/8 0?13:00$/, /^2026\/12\/8 0?14:00$/, "瀬戸工業", "定期訪問", "営業"]);
  // Tab stays in the box (a modal over the page).
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "閉じる" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "閉じる" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  // 閉じる, and a click beside the box (anywhere on the page)
  await entry.click();
  await page.getByRole("button", { name: "閉じる" }).click();
  await expect(dialog).toHaveCount(0);
  await entry.click();
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
});

test("the bar's parameter narrows the people; 今日 goes back to the days from today", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T10:00:00+09:00"));
  const params = reads(page);
  await page.goto("/#/schedule");
  // Opened without days: the SQL's defaults (today, and today + 7 for until).
  await expect(period(page)).toHaveText("2026年12月9日（水）〜15日（火）");
  await expect(tile(page).locator("thead th[aria-current=date]")).toHaveText("12/9（水）");
  await expect.poll(() => params[0]).toEqual({ from: "2026-12-09", until: "2026-12-16", section: null });
  await page.getByLabel("課").selectOption("サービス");
  await expect(tile(page).getByRole("rowheader")).toHaveText(["伊藤 翔太", "渡辺 由美", "山本 拓也", "中村 彩", "小林 誠"]);
  await tile(page).getByRole("button", { name: "月", exact: true }).click();
  await expect(period(page)).toHaveText("2026年12月");
  await tile(page).getByRole("button", { name: "次の期間" }).click();
  await expect(period(page)).toHaveText("2027年1月");
  // 小林 誠 starts in January.
  await expect(tile(page).locator("tbody tr:last-child td button").first()).toBeVisible();
  await tile(page).getByRole("button", { name: "今日" }).click();
  await expect(period(page)).toHaveText("2026年12月");
  await tile(page).getByRole("button", { name: "1週" }).click();
  await expect(period(page)).toHaveText("2026年12月9日（水）〜15日（火）");
  // (read once, when サービス was chosen: the dashboard keeps its last few results)
  expect(params).toContainEqual({ from: "2026-12-09", until: "2026-12-16", section: "サービス" });
  expect(params.at(-1)).toEqual({ from: "2027-01-01", until: "2027-02-01", section: "サービス" });
  // A link keeps the days it showed: from (today, its default) is written with until. Today's week is not written.
  await expect(page).toHaveURL(/#\/schedule\?section=/);
  await tile(page).getByRole("button", { name: "2週" }).click();
  await expect(page).toHaveURL(/[?&]from=2026-12-09&until=2026-12-23/);
  await tile(page).getByRole("button", { name: "1週" }).click();
  await expect(page).not.toHaveURL(/from=|until=/);
});

test("a period that is no period (from a link written by hand): 今日 sets the days again", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T10:00:00+09:00"));
  await page.goto("/#/schedule?from=2026-12-14&until=2026-12-07");
  await expect(tile(page).locator(".devbi-error")).toHaveText("期間の最後の日（2026-12-06）が最初の日（2026-12-14）より前です。「今日」で今日からの期間にします");
  await tile(page).getByRole("button", { name: "今日" }).click();
  await expect(period(page)).toHaveText("2026年12月9日（水）〜15日（火）");
  await expect(tile(page).locator(".devbi-error")).toHaveCount(0);
});
