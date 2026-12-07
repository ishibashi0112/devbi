import { describe, expect, it } from "vitest";
import {
  addDays,
  dayAndTime,
  daysOf,
  defineDashboard,
  monthEnd,
  periodOf,
  scheduleAddProblems,
  scheduleColor,
  scheduleColumnProblems,
  scheduleLayout,
  scheduleOptions,
  shiftPeriod,
  viewOf,
  weekdayOf,
  type ActionInfo,
  type ScheduleColor,
} from "../src/index.js";

describe("schedule options", () => {
  it("need the lane and the start columns", () => {
    expect(scheduleOptions(undefined)).toEqual({
      options: undefined,
      problems: [
        'options.lane に、行に並べる列（担当者など）の名前を書いてください（"lane": "担当者"）',
        'options.start に、予定の日（か日時）の列の名前を書いてください（"start": "開始"）',
      ],
    });
    expect(scheduleOptions({ lane: "担当者", start: "開始" })).toEqual({ options: { lane: "担当者", start: "開始", colors: {}, view: "week" }, problems: [] });
  });

  it("read every key, and name what is wrong", () => {
    const all = scheduleOptions({
      lane: "担当者",
      start: "開始",
      end: "終了",
      text: "行き先",
      color: "種類",
      colors: { 訪問: "blue", 休み: "gray" },
      details: ["行き先", "メモ", "メモ"],
      period: { from: "from", until: "until" },
      view: "month",
    });
    expect(all.problems).toEqual([]);
    expect(all.options).toEqual({
      lane: "担当者",
      start: "開始",
      end: "終了",
      text: "行き先",
      color: "種類",
      colors: { 訪問: "blue", 休み: "gray" },
      details: ["行き先", "メモ"],
      period: { from: "from", until: "until" },
      view: "month",
    });
    const bad = scheduleOptions({ lane: "担当者", start: 1, colors: { 訪問: "teal" }, details: "メモ", period: { from: "from", to: "to", until: "u" }, view: "day", rows: "server" });
    expect(bad.options).toBeUndefined();
    expect(bad.problems).toEqual([
      "options.rows はありません（予定表の options は lane・start・end・text・color・colors・details・period・view・actions・add）",
      "options.start は列の名前（文字）で書きます",
      'options.colors の「訪問」の色 "teal" はありません（使えるのは blue・orange・aqua・yellow・magenta・green・violet・red・gray）',
      "options.colors は、options.color（色分けする列）と一緒に書きます",
      'options.details は列の名前の配列で書きます（["行き先", "メモ"]）',
      "options.period は to（最後の日）か until（その次の日）のどちらか一つにしてください",
      "options.view は week・two-weeks・month のどれかです",
    ]);
    expect(scheduleOptions({ lane: "a", start: "b", period: { from: "from" } }).problems).toEqual([
      "options.period に、to（最後の日）か until（その次の日）のパラメーターの名前を書いてください",
    ]);
    expect(scheduleOptions({ lane: "a", start: "b", period: { from: "Day", to: "day" } }).problems).toEqual(["options.period の from と to（until）は別のパラメーターにしてください"]);
    expect(scheduleOptions({ lane: "a", start: "b", period: { from: "f", to: "t" } }).options?.period).toEqual({ from: "f", to: "t" });
  });

  it("name the columns the result does not have", () => {
    const { options } = scheduleOptions({ lane: "担当者", start: "開始", color: "種別", details: ["メモ", "住所"] });
    expect(scheduleColumnProblems(options!, ["担当者", "開始", "メモ"])).toEqual([
      "options.color の「種別」は結果の列にありません（列: 担当者、開始、メモ）",
      "options.details の「住所」は結果の列にありません（列: 担当者、開始、メモ）",
    ]);
  });

  it("read the entry's buttons, one entry each (no multiple)", () => {
    const { options, problems } = scheduleOptions({
      lane: "担当者",
      start: "開始",
      actions: [
        { label: "直す", action: "schedule_edit", params: { id: "予定ID" } },
        { label: "まとめて消す", action: "schedule_delete_many", multiple: true },
        { label: "消す", action: "schedule_delete", confirm: "消します。", kind: "danger" },
      ],
    });
    expect(problems).toEqual(["options.actions の「まとめて消す」: 予定表のボタンは開いた予定 1 つに使います（multiple は表の options.actions だけ）"]);
    expect(options?.actions?.map((a) => a.label)).toEqual(["直す", "消す"]);
    expect(options?.actions?.[1]).toMatchObject({ kind: "danger", confirm: "消します。", multiple: false });
    expect(scheduleOptions({ lane: "a", start: "b", actions: { label: "x" } }).problems).toEqual(['options.actions は配列で書きます（[{ "label": "消す", "action": "schedule_delete" }]）']);
  });

  it("read the add: a column, the day chosen (with a time), or a value", () => {
    const { options, problems } = scheduleOptions({
      lane: "担当者",
      start: "開始",
      add: { action: "schedule_add", params: { staff: "担当者ID", starts_at: { day: "09:00" }, day: { day: true }, kind: { value: "訪問" }, done: { value: false } } },
    });
    expect(problems).toEqual([]);
    expect(options?.add).toEqual({
      label: "予定を足す",
      action: "schedule_add",
      params: { staff: "担当者ID", starts_at: { day: "09:00" }, day: { day: true }, kind: { value: "訪問" }, done: { value: false } },
    });
    expect(scheduleOptions({ lane: "a", start: "b", add: { label: "訪問を足す", action: "x" } }).options?.add).toEqual({ label: "訪問を足す", action: "x", params: {} });
    const bad = scheduleOptions({ lane: "a", start: "b", add: { action: "", params: { a: { day: "9:00" }, b: { value: [1] }, c: 1 }, button: "x" } });
    expect(bad.options?.add).toBeUndefined();
    expect(bad.problems).toEqual([
      "options.add.button はありません（label・action・params）",
      "options.add.action（actions/<名前>.sql の名前）が要ります",
      'options.add.params の a: { "day": true }（選んだ日）か { "day": "09:00" }（選んだ日のその時刻）で書きます',
      'options.add.params の b は、列の名前、{ "day": true }、{ "day": "09:00" }、{ "value": 値 } のどれかで書きます',
      'options.add.params の c は、列の名前、{ "day": true }、{ "day": "09:00" }、{ "value": 値 } のどれかで書きます',
    ]);
    expect(scheduleOptions({ lane: "a", start: "b", add: "schedule_add" }).problems).toEqual([
      'options.add は { "action": "操作の名前", "params": { "パラメーター": "列の名前" } } で書きます',
    ]);
  });

  it("name what the add cannot fill for its action", () => {
    const info: ActionInfo = {
      name: "schedule_add",
      parameters: [
        { name: "staff", type: "integer", hidden: true },
        { name: "title", type: "text" },
        { name: "day", type: "date" },
        { name: "starts_at", type: "datetime" },
        { name: "count", type: "integer" },
        { name: "made_by", type: "text", hidden: true },
        { name: "note", type: "text", hidden: true, optional: true },
      ],
    };
    const add = (params: Record<string, unknown>) => scheduleOptions({ lane: "a", start: "b", add: { action: "schedule_add", params } }).options!.add!;
    const good = add({ staff: "担当者ID", day: { day: true }, starts_at: { day: "09:00" }, count: { value: "3" }, made_by: { value: "画面" } });
    expect(scheduleAddProblems(good, info)).toEqual([]);
    // a hidden one is filled only from params: the lane's row is one of its entries (a column of its name is not the new one's)
    expect(scheduleAddProblems(add({ made_by: { value: "画面" } }), info)).toEqual([
      "options.add: actions/schedule_add.sql の staff は hidden なので、params に列か { \"value\": 値 } を書きます",
    ]);
    expect(scheduleAddProblems(add({ who: "担当者", title: { day: true }, day: { day: "09:00" }, count: { value: "三" }, made_by: { value: null } }), info)).toEqual([
      "options.add: params の who は actions/schedule_add.sql のパラメーターにありません（staff・title・day・starts_at・count・made_by・note）",
      "options.add: actions/schedule_add.sql の staff は hidden なので、params に列か { \"value\": 値 } を書きます",
      "options.add: title は text なので、選んだ日（day）は入れられません（date か datetime のパラメーターに）",
      'options.add: day は日付（date）なので、時刻を付けずに { "day": true } と書きます',
      'options.add: count は integer なので、{ "value": "三" } は入れられません',
      "options.add: actions/schedule_add.sql の made_by は hidden なので、params に列か { \"value\": 値 } を書きます",
    ]);
    // values of another type than the parameter's
    expect(scheduleAddProblems(add({ staff: { value: 1.5 }, title: { value: 5 }, count: { value: true }, made_by: { value: "x" }, note: { value: null } }), info)).toEqual([
      'options.add: staff は integer なので、{ "value": 1.5 } は入れられません',
      'options.add: title は text なので、{ "value": 5 } は入れられません',
      'options.add: count は integer なので、{ "value": true } は入れられません',
    ]);
  });

  it("name the columns the buttons and the add read that the result does not have", () => {
    const { options } = scheduleOptions({
      lane: "担当者",
      start: "開始",
      actions: [{ label: "直す", action: "schedule_edit", params: { id: "予定ID" }, when: { 種類: ["訪問"] } }],
      add: { action: "schedule_add", params: { staff: "担当者ID", starts_at: { day: true } } },
    });
    expect(scheduleColumnProblems(options!, ["担当者", "開始"])).toEqual([
      "options.actions（「直す」） の「予定ID」は結果の列にありません（列: 担当者、開始）",
      "options.actions（「直す」） の「種類」は結果の列にありません（列: 担当者、開始）",
      "options.add の「担当者ID」は結果の列にありません（列: 担当者、開始）",
    ]);
  });

  it("are a tile type that reads a dataset", () => {
    const tile = (t: Record<string, unknown>) => ({ dashboard: { tiles: [{ id: "s", type: "schedule", x: 0, y: 0, w: 12, h: 6, ...t }] } });
    expect(() => defineDashboard(tile({ query: { dataset: "schedules" } }).dashboard, "d")).not.toThrow();
    expect(() => defineDashboard(tile({ query: { measures: ["m"] } }).dashboard, "d")).toThrow(/予定表（schedule）は、データセットの行を並べます/);
    expect(() => defineDashboard(tile({}).dashboard, "d")).toThrow(/予定表（schedule）は、データセットの行を並べます/);
  });
});

describe("schedule days", () => {
  it("count days, months and weekdays as text", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
    expect(weekdayOf("2026-12-07")).toBe(1); // a Monday
    expect(daysOf("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("make the views' periods and move them", () => {
    expect(periodOf("week", "2026-12-09")).toEqual({ first: "2026-12-09", last: "2026-12-15" });
    expect(periodOf("two-weeks", "2026-12-09")).toEqual({ first: "2026-12-09", last: "2026-12-22" });
    expect(periodOf("month", "2026-12-09")).toEqual({ first: "2026-12-01", last: "2026-12-31" });
    expect(viewOf("2026-12-09", "2026-12-15")).toBe("week");
    expect(viewOf("2026-12-09", "2026-12-22")).toBe("two-weeks");
    expect(viewOf("2026-02-01", "2026-02-28")).toBe("month");
    expect(viewOf("2026-12-09", "2026-12-12")).toBeUndefined();
    expect(shiftPeriod("2026-12-09", "2026-12-15", 1)).toEqual({ first: "2026-12-16", last: "2026-12-22" });
    expect(shiftPeriod("2026-12-09", "2026-12-12", -1)).toEqual({ first: "2026-12-05", last: "2026-12-08" });
    // A month moves by a calendar month (not by 31 days).
    expect(shiftPeriod("2027-01-01", "2027-01-31", 1)).toEqual({ first: "2027-02-01", last: "2027-02-28" });
    expect(shiftPeriod("2027-03-01", "2027-03-31", -1)).toEqual({ first: "2027-02-01", last: "2027-02-28" });
  });

  it("read a date column's values as their day and time, in no time zone", () => {
    // The rows hold the database's date and time as UTC: 23:30 stays on its day.
    expect(dayAndTime(new Date(Date.UTC(2026, 11, 7, 23, 30)))).toEqual({ day: "2026-12-07", time: "23:30" });
    expect(dayAndTime(new Date(Date.UTC(2026, 11, 7)))).toEqual({ day: "2026-12-07" });
    expect(dayAndTime("2026-12-07")).toEqual({ day: "2026-12-07" });
    expect(dayAndTime("2026/12/7 9:05")).toEqual({ day: "2026-12-07", time: "09:05" });
    expect(dayAndTime("2026-12-07T09:30:00.000")).toEqual({ day: "2026-12-07", time: "09:30" });
    expect(dayAndTime("2026-12-07 00:00:00")).toEqual({ day: "2026-12-07" });
    expect(dayAndTime("2026-02-30")).toBeUndefined();
    expect(dayAndTime("2026-12-07 25:00")).toBeUndefined();
    expect(dayAndTime("来週")).toBeUndefined();
    expect(dayAndTime(20261207)).toBeUndefined();
  });
});

describe("schedule layout", () => {
  const options = { lane: "担当者", start: "開始", end: "終了" };
  const days = daysOf("2026-12-07", "2026-12-13");

  it("puts each entry in its lane's cell of its day, lanes in the rows' order", () => {
    const rows = [
      { 担当者: "佐藤", 開始: "2026-12-08 13:00:00", 終了: "2026-12-08 15:00:00", 行き先: "B" },
      { 担当者: "佐藤", 開始: "2026-12-08 09:00:00", 終了: null, 行き先: "A" },
      { 担当者: "鈴木", 開始: null, 終了: null, 行き先: null },
      { 担当者: "佐藤", 開始: "2026-12-08", 終了: "2026-12-08", 行き先: "終日" },
      { 担当者: "田中", 開始: "2026-12-20", 終了: null, 行き先: "あとの週" },
      { 担当者: null, 開始: "2026-12-09", 終了: null, 行き先: "未定" },
      { 担当者: "佐藤", 開始: "あした", 終了: null, 行き先: "?" },
    ];
    const layout = scheduleLayout(rows, options, days);
    expect(layout.lanes).toEqual(["佐藤", "鈴木", "田中", "（空欄）"]);
    expect(layout.invalid).toBe(1);
    // All day first, then by the time it starts.
    expect(layout.cells.get("佐藤")?.get("2026-12-08")?.map((p) => p.entry.row.行き先)).toEqual(["終日", "A", "B"]);
    const b = layout.cells.get("佐藤")!.get("2026-12-08")![2]!;
    expect(b.entry).toMatchObject({ first: "2026-12-08", last: "2026-12-08", startTime: "13:00", endTime: "15:00" });
    expect([b.starts, b.ends]).toEqual([true, true]);
    expect(layout.cells.has("鈴木")).toBe(false);
    expect(layout.cells.has("田中")).toBe(false);
    expect(layout.cells.get("（空欄）")?.get("2026-12-09")).toHaveLength(1);
  });

  it("shows an entry of several days on each of them, cut to the days shown", () => {
    const rows = [
      { 担当者: "佐藤", 開始: "2026-12-05 09:00:00", 終了: "2026-12-08 17:00:00" },
      { 担当者: "佐藤", 開始: "2026-12-12", 終了: "2026-12-15" },
      // An end before its start: the start's day.
      { 担当者: "佐藤", 開始: "2026-12-10 10:00:00", 終了: "2026-12-09 12:00:00" },
    ];
    const cells = scheduleLayout(rows, options, days).cells.get("佐藤")!;
    expect([...cells.keys()].sort()).toEqual(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-12", "2026-12-13"]);
    expect(cells.get("2026-12-07")!.map((p) => [p.starts, p.ends])).toEqual([[false, false]]);
    expect(cells.get("2026-12-08")!.map((p) => [p.starts, p.ends])).toEqual([[false, true]]);
    expect(cells.get("2026-12-12")!.map((p) => [p.starts, p.ends])).toEqual([[true, false]]);
    expect(cells.get("2026-12-10")![0]!.entry).toMatchObject({ first: "2026-12-10", last: "2026-12-10", startTime: "10:00" });
    expect(cells.get("2026-12-10")![0]!.entry.endTime).toBeUndefined();
  });

  it("gives the color column's values the colors written, then the free ones in the order they come", () => {
    const assigned = new Map<string, ScheduleColor>();
    const colors: Record<string, ScheduleColor> = { 訪問: "blue", 休み: "gray" };
    expect(scheduleColor("作業", colors, assigned)).toBe("orange");
    expect(scheduleColor("訪問", colors, assigned)).toBe("blue");
    expect(scheduleColor("社内", colors, assigned)).toBe("aqua");
    // Kept as the period moves.
    expect(scheduleColor("作業", colors, assigned)).toBe("orange");
    for (const v of ["a", "b", "c", "d", "e"]) scheduleColor(v, colors, assigned);
    expect(scheduleColor("f", colors, assigned)).toBe("gray");
  });
});
