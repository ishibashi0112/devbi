// Write-back on Vite's dev server (e2e/write.vite.config.ts): the schedule's input tile 「予定を足す」 and the row
// buttons of 「この期間の予定」 run actions/*.sql on a copy of the SQLite, as one of devUsers (「表示する利用者」); then
// the dashboard reads its data again, the schedule tile too.
import { devices, expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const WEEK = "/#/schedule?from=2026-12-07&until=2026-12-14";
/** This run's mark in the titles it writes: a server left running (reuseExistingServer) keeps an earlier run's rows. */
const RUN = Date.now().toString(36).slice(-5);
const t = (title: string) => `${title} ${RUN}`;
/** Whether the focus is in this tile (not dropped to the page). */
const focusIn = (page: Page, id: string) => page.evaluate((id) => !!document.activeElement?.closest(`[data-tile="${id}"]`), id);
const tile = (page: Page, id: string) => page.locator(`[data-tile="${id}"]`);
const cell = (page: Page, person: string, day: string) =>
  tile(page, "plan").locator("tbody tr").filter({ has: page.getByRole("rowheader", { name: person, exact: true }) }).locator(`td[data-day="${day}"]`);
/** The table's rows with this text (its 行き先): the grid keeps a row's columns, its check box and its buttons apart. */
const row = (page: Page, text: string) => tile(page, "entries").locator('.ssg-body-row[data-pane="center"]').filter({ hasText: text });

/** One row of the table, found with its search box (the grid draws only the rows in view): its buttons and check box. */
async function find(page: Page, text: string) {
  const entries = tile(page, "entries");
  await entries.getByPlaceholder("表の中を検索").fill(text);
  const found = row(page, text);
  await expect(found).toHaveCount(1);
  const index = await found.getAttribute("data-row-index");
  return {
    row: found,
    button: (name: string) => entries.locator(`.ssg-body-row[data-pane="right"][data-row-index="${index}"]`).getByRole("button", { name, exact: true }),
    check: entries.locator(`.ssg-body-row[data-pane="left"][data-row-index="${index}"]`).getByRole("checkbox"),
  };
}

async function signIn(context: BrowserContext, name: string) {
  await context.addCookies([{ name: "devbi-dev-user", value: name, url: "http://127.0.0.1:5181" }]);
}

/** The actions the page sends (name and values). */
function actions(page: Page): { name: string; params: Record<string, unknown> }[] {
  const out: { name: string; params: Record<string, unknown> }[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/action")) out.push(JSON.parse(r.postData() ?? "{}"));
  });
  return out;
}

/** Adds an entry with the API (as yamada), as another person would meanwhile. */
async function addEntry(request: APIRequestContext, title: string, day = "2026-12-10") {
  const res = await request.post("/e2e-work-write/api/action", {
    headers: { Cookie: "devbi-dev-user=yamada", Origin: "http://127.0.0.1:5181" },
    data: { name: "schedule_add", params: { staff: 2, kind: "訪問", title, starts_at: `${day}T14:00`, ends_at: `${day}T15:00` } },
  });
  expect(res.status()).toBe(200);
}

test.beforeEach(async ({ page }) => {
  // a day outside the days shown: no 今日 mark, whatever day the test runs
  await page.clock.setFixedTime(new Date("2026-11-20T10:00:00+09:00"));
});

test("the input tile adds an entry; the schedule and the table read it again", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signIn(context, "yamada");
  const sent = actions(page);
  await page.goto(WEEK);
  const add = tile(page, "add");
  // Required inputs first: nothing is sent.
  await add.getByRole("button", { name: "足す" }).click();
  await expect(add.getByRole("alert")).toHaveText("担当者、種類、行き先、開始、終了を入れてください");
  expect(sent).toEqual([]);

  // The choices come from api/staff.sql and api/schedule_kinds.sql (values=).
  await add.getByLabel("担当者").selectOption({ label: "佐藤 健" });
  await add.getByLabel("種類").selectOption("訪問");
  await add.getByLabel("行き先").fill(t("北斗商事 打合せ"));
  await add.getByLabel("開始").fill("2026-12-09T15:00");
  await add.getByLabel("終了").fill("2026-12-09T16:30");
  await add.getByRole("button", { name: "足す" }).click();
  await expect(add.getByRole("status")).toHaveText("保存しました");
  // (the button keeps the focus: it is not disabled while the server is asked, which would drop it to the page)
  await expect(add.getByRole("button", { name: "足す" })).toBeFocused();
  expect(sent).toEqual([
    { name: "schedule_add", params: { staff: 1, kind: "訪問", title: t("北斗商事 打合せ"), starts_at: "2026-12-09T15:00", ends_at: "2026-12-09T16:30", note: null } },
  ]);
  // Back to empty for the next one.
  await expect(add.getByLabel("行き先")).toHaveValue("");
  await expect(add.getByLabel("担当者").locator("option:checked")).toHaveText("選んでください");
  // Read again: the schedule tile and the table.
  await expect(cell(page, "佐藤 健", "2026-12-09").getByRole("button", { name: t("北斗商事 打合せ") })).toHaveText(`15:00–16:30${t("北斗商事 打合せ")}`);
  await find(page, t("北斗商事 打合せ"));
  // (where it writes: on the dev server only)
  await expect(add).toContainText("書き込み先: DEVBI_WRITE_DB（開発サーバーだけの表示です）");
  expect(errors).toEqual([]);
});

test("a row's 直す asks its inputs filled from the row; 消す asks first", async ({ page, context, request }) => {
  await signIn(context, "yamada");
  await addEntry(request, t("南北工業 見積"));
  const sent = actions(page);
  await page.goto(WEEK);
  await (await find(page, t("南北工業 見積"))).button("直す").click();
  const box = page.getByRole("dialog", { name: "直す" });
  // The row's values in the inputs (the first takes the focus); its id and version go as they are.
  await expect(box.getByLabel("担当者").locator("option:checked")).toHaveText("鈴木 美咲");
  await expect(box.getByLabel("担当者")).toBeFocused();
  await expect(box.getByLabel("行き先")).toHaveValue(t("南北工業 見積"));
  // メモ is empty in the row: empty in its input too (not a default).
  await expect(box.getByLabel("メモ")).toHaveValue("");
  // Escape while an input method is converting cancels the conversion, not the box; the keys stay the box's.
  await box.getByLabel("行き先").dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
  await box.getByLabel("行き先").dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true });
  await expect(box).toBeVisible();
  await box.getByLabel("行き先").fill(t("南北工業 見積の説明"));
  await box.getByLabel("メモ").fill("資料を持っていく");
  await box.getByRole("button", { name: "直す" }).click();
  await expect(box).toHaveCount(0);
  await expect(tile(page, "entries").getByRole("status")).toHaveText("保存しました");
  // Read again, the row is no longer what the search box finds (its 行き先 changed): its button is gone, and the
  // focus goes to the table, not the page.
  await expect(row(page, t("南北工業 見積"))).toHaveCount(0);
  await expect.poll(() => focusIn(page, "entries")).toBe(true);
  expect(sent[0]).toEqual({
    name: "schedule_edit",
    params: expect.objectContaining({ id: expect.any(Number), version: 0, staff: 2, title: t("南北工業 見積の説明"), note: "資料を持っていく" }),
  });
  const edited = await find(page, t("南北工業 見積の説明"));
  await expect(edited.row).toContainText("資料を持っていく");
  await expect(cell(page, "鈴木 美咲", "2026-12-10").getByRole("button", { name: t("南北工業 見積の説明") })).toBeVisible();

  // 消す: asks first (キャンセル has the focus); Escape sends nothing.
  await edited.button("消す").click();
  const ask = page.getByRole("dialog", { name: "消す" });
  await expect(ask).toContainText("この予定を消します。");
  await expect(ask.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(edited.button("消す")).toBeFocused();
  expect(sent).toHaveLength(1);
  await edited.button("消す").click();
  await ask.getByRole("button", { name: "消す" }).click();
  await expect(ask).toHaveCount(0);
  await expect(row(page, t("南北工業 見積の説明"))).toHaveCount(0);
  expect(sent[1]).toEqual({ name: "schedule_delete", params: { id: (sent[0]!.params as { id: number }).id, version: 1 } });
});

test("someone else changed the row meanwhile: 409, the box closes and the page reads it again", async ({ page, context, request }) => {
  await signIn(context, "yamada");
  await addEntry(request, t("東西電機 点検"));
  await page.goto(WEEK);
  await (await find(page, t("東西電機 点検"))).button("直す").click();
  const box = page.getByRole("dialog", { name: "直す" });
  await expect(box.getByLabel("行き先")).toHaveValue(t("東西電機 点検"));
  // Another person (another tab) edits it first: its version goes from 0 to 1.
  const other = await context.newPage();
  await other.goto(WEEK);
  await (await find(other, t("東西電機 点検"))).button("直す").click();
  const otherBox = other.getByRole("dialog", { name: "直す" });
  await otherBox.getByLabel("行き先").fill(t("東西電機 点検（午前）"));
  await otherBox.getByRole("button", { name: "直す" }).click();
  await expect(otherBox).toHaveCount(0);
  // This page still has version 0: refused, nothing changed, its data is read again, and the box (with the old
  // version) closes: the message is above the table.
  await box.getByLabel("行き先").fill(t("東西電機 点検（午後）"));
  await box.getByRole("button", { name: "直す" }).click();
  await expect(box).toHaveCount(0);
  const alert = tile(page, "entries").getByRole("alert");
  await expect(alert).toContainText("ほかの人が先に直したか、もう対象ではありません。読み直してください");
  await expect(alert).toContainText("画面のデータは、今のものに読み直しました。");
  // Again from the row read again: saved.
  const now = await find(page, t("東西電機 点検（午前）"));
  await expect(row(page, t("東西電機 点検（午後）"))).toHaveCount(0);
  await now.button("直す").click();
  await box.getByLabel("行き先").fill(t("東西電機 点検（午後）"));
  await box.getByRole("button", { name: "直す" }).click();
  await expect(box).toHaveCount(0);
  await expect(tile(page, "entries").getByRole("status")).toHaveText("保存しました");
  await find(page, t("東西電機 点検（午後）"));
});

test("まとめて消す: the rows checked on the left, in one action", async ({ page, context, request }) => {
  await signIn(context, "yamada");
  const name = `まとめ${RUN}`;
  await addEntry(request, `${name} A`, "2026-12-11");
  await addEntry(request, `${name} B`, "2026-12-11");
  const sent = actions(page);
  await page.goto(WEEK);
  const entries = tile(page, "entries");
  const many = entries.getByRole("button", { name: /^まとめて消す/ });
  await expect(many).toBeDisabled();
  // (both in view: the table's search keeps only the rows it finds)
  const search = entries.getByPlaceholder("表の中を検索");
  const checks = entries.locator('.ssg-body-row[data-pane="left"]').getByRole("checkbox");
  await search.fill(name);
  await expect(row(page, name)).toHaveCount(2);
  // Another search: nothing stays checked (a row it hides would be run without being seen).
  await checks.nth(0).click();
  await expect(many).toHaveText("まとめて消す（1 行）");
  await search.fill(`${name} B`);
  await expect(row(page, name)).toHaveCount(1);
  await expect(many).toBeDisabled();
  await search.fill(name);
  await expect(row(page, name)).toHaveCount(2);
  await entries.locator('.ssg-body-row[data-pane="left"]').getByRole("checkbox").nth(0).click();
  await entries.locator('.ssg-body-row[data-pane="left"]').getByRole("checkbox").nth(1).click();
  await expect(many).toHaveText("まとめて消す（2 行）");
  await many.click();
  const ask = page.getByRole("dialog", { name: "まとめて消す（2 行）" });
  await expect(ask).toContainText("選んだ予定を消します。");
  await ask.getByRole("button", { name: "まとめて消す" }).click();
  await expect(ask).toHaveCount(0);
  await expect(entries.getByRole("status")).toHaveText("保存しました（2 行）");
  await expect(row(page, name)).toHaveCount(0);
  expect(sent).toEqual([{ name: "schedule_delete_many", params: { ids: [expect.any(Number), expect.any(Number)] } }]);
  await expect(many).toBeDisabled();
  // (the button it was opened from is disabled now: the focus goes to the table, not the page)
  await expect.poll(() => focusIn(page, "entries")).toBe(true);
});

test("the schedule: a click beside a cell's entries adds one for its person and day; an opened entry has 直す and 消す", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signIn(context, "yamada");
  const sent = actions(page);
  await page.goto(WEEK);
  const plan = tile(page, "plan");
  // Beside the cell's entries (its bottom edge): the box asks with the person and the day filled in.
  const target = cell(page, "佐藤 健", "2026-12-08");
  const size = (await target.boundingBox())!;
  await target.click({ position: { x: size.width - 6, y: size.height - 2 } });
  const box = page.getByRole("dialog", { name: "予定を足す" });
  await expect(box.locator(".devbi-action-message")).toHaveText("12/8（火）、佐藤 健");
  await expect(box.getByLabel("担当者").locator("option:checked")).toHaveText("佐藤 健");
  await expect(box.getByLabel("開始")).toHaveValue("2026-12-08T09:00");
  await expect(box.getByLabel("終了")).toHaveValue("2026-12-08T10:00");
  await box.getByLabel("種類").selectOption("作業");
  await box.getByLabel("行き先").fill(t("西東物産 納品"));
  await box.getByRole("button", { name: "予定を足す" }).click();
  await expect(box).toHaveCount(0);
  await expect(plan.locator(".devbi-sch-notes").getByRole("status")).toHaveText("保存しました");
  expect(sent).toEqual([
    { name: "schedule_add", params: { staff: 1, kind: "作業", title: t("西東物産 納品"), starts_at: "2026-12-08T09:00", ends_at: "2026-12-08T10:00", note: null } },
  ]);
  // Read again: in its cell (and in the table under it).
  const entry = target.getByRole("button", { name: t("西東物産 納品") });
  await expect(entry).toHaveText(`9:00–10:00${t("西東物産 納品")}`);
  await find(page, t("西東物産 納品"));
  // A click on an entry opens it (it adds nothing).
  await entry.click();
  const detail = page.getByRole("dialog", { name: `予定: ${t("西東物産 納品")}` });
  await expect(detail.getByRole("button", { name: "直す" })).toBeVisible();
  await expect(box).toHaveCount(0);
  expect(sent).toHaveLength(1);

  // 直す: from the opened entry, its values filled in; Tab stays in the sheet (閉じる, 直す, 消す).
  await detail.getByRole("button", { name: "閉じる" }).focus();
  await page.keyboard.press("Tab");
  await expect(detail.getByRole("button", { name: "直す" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(detail.getByRole("button", { name: "消す" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(detail.getByRole("button", { name: "閉じる" })).toBeFocused();
  await detail.getByRole("button", { name: "直す" }).click();
  await expect(detail).toHaveCount(0);
  const edit = page.getByRole("dialog", { name: "直す" });
  await expect(edit.getByLabel("担当者").locator("option:checked")).toHaveText("佐藤 健");
  await expect(edit.getByLabel("行き先")).toHaveValue(t("西東物産 納品"));
  await expect(edit.getByLabel("開始")).toHaveValue("2026-12-08T09:00");
  await edit.getByLabel("開始").fill("2026-12-09T13:00");
  await edit.getByLabel("終了").fill("2026-12-09T14:00");
  await edit.getByRole("button", { name: "直す" }).click();
  await expect(edit).toHaveCount(0);
  await expect(plan.locator(".devbi-sch-notes").getByRole("status")).toHaveText("保存しました");
  expect(sent[1]).toEqual({
    name: "schedule_edit",
    params: expect.objectContaining({ id: expect.any(Number), version: 0, staff: 1, kind: "作業", starts_at: "2026-12-09T13:00", ends_at: "2026-12-09T14:00" }),
  });
  await expect(target.getByRole("button", { name: t("西東物産 納品") })).toHaveCount(0);
  const moved = cell(page, "佐藤 健", "2026-12-09").getByRole("button", { name: t("西東物産 納品") });
  await expect(moved).toHaveText(`13:00–14:00${t("西東物産 納品")}`);
  // The entry it was opened from is gone (moved, read again): the focus goes to the tile, not another entry.
  await expect(plan.locator(".devbi-sch")).toBeFocused();

  // 消す: asks first; キャンセル sends nothing.
  await moved.click();
  await detail.getByRole("button", { name: "消す" }).click();
  const ask = page.getByRole("dialog", { name: "消す" });
  await expect(ask).toContainText("この予定を消します。");
  await ask.getByRole("button", { name: "キャンセル" }).click();
  await expect(ask).toHaveCount(0);
  expect(sent).toHaveLength(2);
  await moved.click();
  await detail.getByRole("button", { name: "消す" }).click();
  await ask.getByRole("button", { name: "消す" }).click();
  await expect(ask).toHaveCount(0);
  await expect(moved).toHaveCount(0);
  expect(sent[2]).toEqual({ name: "schedule_delete", params: { id: (sent[1]!.params as { id: number }).id, version: 1 } });
  await expect(row(page, t("西東物産 納品"))).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the schedule's ＋ button adds from the keyboard: nobody chosen, the first day shown", async ({ page, context }) => {
  await signIn(context, "yamada");
  const sent = actions(page);
  await page.goto(WEEK);
  const button = tile(page, "plan").getByRole("button", { name: "＋ 予定を足す" });
  await button.focus();
  await page.keyboard.press("Enter");
  const box = page.getByRole("dialog", { name: "予定を足す" });
  await expect(box.getByLabel("担当者").locator("option:checked")).toHaveText("選んでください");
  await expect(box.getByLabel("開始")).toHaveValue("2026-12-07T09:00");
  await expect(box.locator(".devbi-action-message")).toHaveText("12/7（月）");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(sent).toEqual([]);
});

test("an add whose person is hidden: a ＋ by each person's name on a computer; on a phone, pick the person first", async ({ page, context }) => {
  // An action whose staff is not asked, and a dashboard that adds with it (written to the dev server's copy).
  const work = path.resolve(import.meta.dirname, "../e2e-work-write");
  const action = path.join(work, "actions/schedule_add_hidden.sql");
  const dashboard = path.join(work, "dashboards/schedule-hidden.dash.json");
  writeFileSync(
    action,
    [
      "-- param: staff integer label=担当者 hidden",
      "-- param: kind text label=種類 values=schedule_kinds",
      "-- param: title text label=行き先 max=100",
      "-- param: starts_at datetime label=開始",
      "-- param: ends_at datetime label=終了",
      "-- roles: 予定の入力",
      "INSERT INTO schedules (staff_id, kind, title, starts_at, ends_at, version, updated_by, updated_at)",
      "VALUES (:staff, :kind, :title, :starts_at, :ends_at, 0, :user.id, CURRENT_TIMESTAMP)",
      "",
    ].join("\n"),
  );
  writeFileSync(
    dashboard,
    JSON.stringify({
      title: "担当者の予定（担当者はマスから）",
      tiles: [
        {
          id: "plan",
          x: 0,
          y: 0,
          w: 12,
          h: 10,
          type: "schedule",
          query: { dataset: "schedules" },
          options: {
            lane: "担当者",
            start: "開始",
            end: "終了",
            text: "行き先",
            period: { from: "from", until: "until" },
            add: { action: "schedule_add_hidden", params: { staff: "担当者ID", starts_at: { day: "09:00" }, ends_at: { day: "10:00" } } },
          },
        },
      ],
    }),
  );
  try {
    await signIn(context, "yamada");
    const sent = actions(page);
    const url = "/#/schedule-hidden?from=2026-12-07&until=2026-12-14";
    const plan = tile(page, "plan");
    await expect(async () => {
      await page.goto(url);
      await expect(page.getByRole("rowheader", { name: "佐藤 健", exact: true })).toBeVisible({ timeout: 3000 });
    }).toPass();
    // No ＋ above (it could not say whose); one by each person's name, from the keyboard too.
    await expect(plan.locator(".devbi-sch-add")).toHaveCount(0);
    const add = plan.getByRole("button", { name: "佐藤 健に予定を足す" });
    await add.focus();
    await page.keyboard.press("Enter");
    const box = page.getByRole("dialog", { name: "予定を足す" });
    await expect(box.locator(".devbi-action-message")).toHaveText("12/7（月）、佐藤 健");
    await expect(box.getByLabel("担当者")).toHaveCount(0);
    await expect(box.getByLabel("開始")).toHaveValue("2026-12-07T09:00");
    await box.getByLabel("種類").selectOption("社内");
    await box.getByLabel("行き先").fill(t("朝礼"));
    await box.getByRole("button", { name: "予定を足す" }).click();
    await expect(box).toHaveCount(0);
    expect(sent).toEqual([{ name: "schedule_add_hidden", params: { staff: 1, kind: "社内", title: t("朝礼"), starts_at: "2026-12-07T09:00", ends_at: "2026-12-07T10:00" } }]);
    await expect(cell(page, "佐藤 健", "2026-12-07").getByRole("button", { name: t("朝礼") })).toBeVisible();
    await expect(add).toBeFocused();

    // On a phone, everyone's days: a day's ＋ asks for the person first.
    await page.setViewportSize({ width: 412, height: 839 });
    await expect(plan.locator(".devbi-sch-days")).toBeVisible();
    await plan.getByRole("button", { name: "12/9（水）に予定を足す" }).click();
    await expect(plan.locator(".devbi-sch-notes").getByRole("alert")).toHaveText("担当者を決められないので、予定を足すはできません（先に担当者を選んでください）");
    await expect(box).toHaveCount(0);
    await plan.getByLabel("担当者").selectOption("佐藤 健");
    await plan.getByRole("button", { name: "12/9（水）に予定を足す" }).click();
    await expect(box.locator(".devbi-action-message")).toHaveText("12/9（水）、佐藤 健");
    await page.keyboard.press("Escape");
    expect(sent).toHaveLength(1);
  } finally {
    rmSync(action, { force: true });
    rmSync(dashboard, { force: true });
  }
});

test("only someone with the role writes: tanaka sees no buttons, nobody signed in is told to pick someone", async ({ page, context }) => {
  await signIn(context, "tanaka");
  await page.goto(WEEK);
  await expect(row(page, "週次会議").first()).toBeVisible();
  await expect(tile(page, "entries").getByRole("button", { name: "直す" })).toHaveCount(0);
  await expect(tile(page, "entries").getByRole("button", { name: /まとめて消す/ })).toHaveCount(0);
  // The schedule: no ＋, a cell adds nothing, an opened entry has only 閉じる.
  const plan = tile(page, "plan");
  await expect(plan.getByRole("button", { name: /予定を足す/ })).toHaveCount(0);
  await expect(plan.locator("table[data-add]")).toHaveCount(0);
  await plan.locator(".devbi-sch-entry").first().click();
  const detail = page.getByRole("dialog", { name: /^予定: / });
  await expect(detail.getByRole("button")).toHaveText(["閉じる"]);
  await page.keyboard.press("Escape");
  // (the dev server says why the input tile is not there; elsewhere it is left out)
  await expect(tile(page, "add")).toContainText("操作 schedule_add がないか、この利用者にはその役割がありません");

  await context.clearCookies();
  await page.reload();
  await expect(tile(page, "add")).toContainText("表示する利用者");
  await expect(row(page, "週次会議").first()).toBeVisible();
  await expect(tile(page, "entries").getByRole("button", { name: "直す" })).toHaveCount(0);
});

test.describe("on a phone", () => {
  // (a describe cannot change the browser: the rest of Pixel 7, in the write project's Chromium)
  const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
  test.use(phone);

  test("a day's ＋ adds for the person chosen; the entry's sheet has 直す and 消す", async ({ page, context }) => {
    await signIn(context, "yamada");
    const sent = actions(page);
    await page.goto(WEEK);
    const plan = tile(page, "plan");
    await expect(plan.locator(".devbi-sch-days")).toBeVisible();
    await plan.getByLabel("担当者").selectOption("佐藤 健");
    await plan.getByRole("button", { name: "12/10（木）に予定を足す" }).tap();
    const box = page.getByRole("dialog", { name: "予定を足す" });
    await expect(box.getByLabel("担当者").locator("option:checked")).toHaveText("佐藤 健");
    await expect(box.getByLabel("開始")).toHaveValue("2026-12-10T09:00");
    await box.getByLabel("種類").selectOption("訪問");
    await box.getByLabel("行き先").fill(t("南町 現場"));
    await box.getByRole("button", { name: "予定を足す" }).tap();
    await expect(box).toHaveCount(0);
    expect(sent[0]).toEqual({ name: "schedule_add", params: expect.objectContaining({ staff: 1, title: t("南町 現場"), starts_at: "2026-12-10T09:00", ends_at: "2026-12-10T10:00" }) });
    const day = plan.locator('.devbi-sch-days > li[data-day="2026-12-10"]');
    const entry = day.getByRole("button", { name: t("南町 現場") });
    await expect(entry).toBeVisible();

    // The sheet: its buttons are big enough to tap.
    await entry.tap();
    const detail = page.getByRole("dialog", { name: `予定: ${t("南町 現場")}` });
    const edit = detail.getByRole("button", { name: "直す" });
    expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await edit.tap();
    const form = page.getByRole("dialog", { name: "直す" });
    await form.getByLabel("メモ").fill("鍵を受け取る");
    await form.getByRole("button", { name: "直す" }).tap();
    await expect(form).toHaveCount(0);
    expect(sent[1]).toEqual({ name: "schedule_edit", params: expect.objectContaining({ title: t("南町 現場"), note: "鍵を受け取る", version: 0 }) });
    await entry.tap();
    await detail.getByRole("button", { name: "消す" }).tap();
    await page.getByRole("dialog", { name: "消す" }).getByRole("button", { name: "消す" }).tap();
    await expect(entry).toHaveCount(0);
    expect(sent[2]).toEqual({ name: "schedule_delete", params: expect.objectContaining({ version: 1 }) });
  });

  test("what a finger presses is 44px high, a field's text 16px (iOS zooms into a smaller one), a row with buttons 44px", async ({ page, context }) => {
    await signIn(context, "yamada");
    await page.goto(WEEK);
    await expect(tile(page, "plan").locator(".devbi-sch-days")).toBeVisible();
    // (the row buttons come with the actions the server allows, after the rows)
    await expect(tile(page, "entries").locator(".devbi-row-actions").first()).toBeVisible();
    const first = row(page, "週次会議").first();
    expect(Math.round((await first.boundingBox())!.height)).toBe(44);
    // DevBI's own controls: the toolbar, the parameter, the schedule, the input tile, the row buttons (36px in their
    // 44px row). Not the grid's own (its search box, column menus and check boxes are the library's).
    const small = await page.evaluate(() =>
      [...document.querySelectorAll(".devbi-root :is(button, select, input, textarea, a[href])")].flatMap((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || el.matches("[class*='ssg-'], [type='checkbox']")) return [];
        const field = el.matches("select, input, textarea");
        const least = el.closest(".devbi-row-actions") ? 36 : 44;
        const size = parseFloat(getComputedStyle(el).fontSize);
        return r.height < least - 0.5 || (field && size < 16) ? [`${el.outerHTML.slice(0, 80)} ${r.height}px, text ${size}px`] : [];
      }),
    );
    expect(small).toEqual([]);
  });
});
