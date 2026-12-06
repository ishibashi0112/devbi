import { expect, test } from "@playwright/test";

test("stacks tiles in one column on a phone without horizontal scrolling", async ({ page }) => {
  await page.goto("/#/sales"); // by name: local_* dashboards from `pnpm try-xlsx` add an index page at "/"
  await expect(page.locator('[data-tile="kpi-revenue"]').getByTestId("kpi-value")).toHaveText(/^¥[\d,]+$/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const a = await page.locator('[data-tile="kpi-revenue"]').boundingBox();
  const b = await page.locator('[data-tile="kpi-orders"]').boundingBox();
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
  expect(Math.round(a!.width)).toBe(Math.round(b!.width));
});

for (const [name, has] of [
  ["sales", "no 更新 button"],
  ["sales-report", "the 更新 button before it"],
] as const) {
  test(`the ファイル出力 menu stays on the screen, also when the button has wrapped to the left (${name}: ${has})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 }); // a small phone: no room for the menu on either side of the button
    await page.goto(`/#/${name}`);
    await expect(page.locator(".devbi-tile").first()).toBeVisible();
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
    const width = page.viewportSize()!.width;
    const inside = async () => {
      await page.getByRole("button", { name: "ファイル出力" }).click();
      const box = (await page.getByRole("menu", { name: "ファイル出力" }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.keyboard.press("Escape");
    };
    await inside();
    // As an error after the button does (it takes the rest of the line, and the button wraps to the left).
    await page.evaluate(() => {
      const span = document.createElement("span");
      span.className = "devbi-error";
      span.textContent = "CSV に書き出せませんでした: とても長いエラーの文がここに入り、見出しの右の列をいっぱいに使います";
      document.querySelector(".devbi-actions")!.append(span);
    });
    const button = (await page.getByRole("button", { name: "ファイル出力" }).boundingBox())!;
    expect(button.x).toBeLessThan(width / 2);
    await inside();
  });
}

test("the schedule is a list of days on a phone: one person's days kept on the device, an entry as a sheet", async ({ page }) => {
  // a day outside the days shown: no 今日 mark, whatever day the test runs
  await page.clock.setFixedTime(new Date("2026-11-20T10:00:00+09:00"));
  await page.goto("/#/schedule?from=2026-12-07&until=2026-12-14");
  const plan = page.locator('[data-tile="plan"]');
  const days = plan.locator(".devbi-sch-days > li");
  await expect(days).toHaveCount(7);
  await expect(plan.locator("table")).toHaveCount(0);
  await expect(days.first().locator("h3")).toHaveText("12/7（月）");
  // Everyone's entries of the day, each with its person.
  await expect(days.first().getByRole("button").first()).toHaveText("佐藤 健9:00–10:00週次会議");
  await expect(days.nth(6).locator(".devbi-sch-none")).toHaveText("予定なし");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // One person: kept on this device (a field worker opens their own days).
  await plan.getByLabel("担当者").selectOption("伊藤 翔太");
  await expect(days.first().getByRole("button")).toHaveText(["9:00–12:00南海製作所 点検", "13:30–17:00三河物産 納品"]);
  await page.reload();
  await expect(plan.getByLabel("担当者")).toHaveValue("伊藤 翔太");
  await expect(days.first().getByRole("button")).toHaveCount(2);
  // A tap: the entry's columns in a sheet over the screen, big enough to tap.
  const entry = days.first().getByRole("button").first();
  expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await entry.tap();
  const sheet = page.getByRole("dialog", { name: "予定: 南海製作所 点検" });
  await expect(sheet).toBeInViewport();
  await sheet.getByRole("button", { name: "閉じる" }).tap();
  await expect(sheet).toHaveCount(0);
  // The next week.
  await plan.getByRole("button", { name: "次の期間" }).tap();
  await expect(days.first().locator("h3")).toHaveText("12/14（月）");
});
