import { describe, expect, it } from "vitest";
import {
  checkQuery,
  columnFor,
  defineDashboard,
  findParameter,
  formLiteral,
  formOptions,
  formParamRef,
  rowValue,
  tableActionProblems,
  tableActions,
  tableColumnProblems,
  tableOptions,
  whenMatches,
  type ActionInfo,
  type TableAction,
} from "../src/index.js";

const edit: ActionInfo = {
  name: "schedule_edit",
  parameters: [
    { name: "id", type: "integer", hidden: true },
    { name: "version", type: "integer", hidden: true },
    { name: "title", type: "text", label: "行き先", max: "100" },
    { name: "note", type: "text", optional: true },
  ],
};
const many: ActionInfo = { name: "schedule_delete_many", parameters: [{ name: "ids", type: "integer", multiple: true, hidden: true }] };
const button = (a: Partial<TableAction>): TableAction => ({ label: "直す", action: "schedule_edit", kind: "primary", multiple: false, ...a });

describe("options.actions of a dataset table", () => {
  it("reads the buttons with their defaults", () => {
    const problems: string[] = [];
    expect(
      tableActions(
        [
          { label: "直す", action: "schedule_edit", params: { id: "予定ID" } },
          { label: "消す", action: "schedule_delete", confirm: "消します。", kind: "danger", when: { 状態: ["未対応", null] } },
          { label: "まとめて消す", action: "schedule_delete_many", multiple: true },
        ],
        problems,
      ),
    ).toEqual([
      { label: "直す", action: "schedule_edit", params: { id: "予定ID" }, kind: "primary", multiple: false },
      { label: "消す", action: "schedule_delete", confirm: "消します。", kind: "danger", when: { 状態: ["未対応", null] }, multiple: false },
      { label: "まとめて消す", action: "schedule_delete_many", kind: "primary", multiple: true },
    ]);
    expect(problems).toEqual([]);
  });

  it("says what is wrong, naming the key, and leaves that button out", () => {
    const problems: string[] = [];
    const out = tableActions(
      [
        { label: "", action: "x" },
        { label: "a", action: "x", kind: "warning", color: "red" },
        { label: "b", action: "x", params: { id: 1 } },
        { label: "c", action: "x", when: { 状態: [] } },
        { label: "d", action: "x", multiple: "yes" },
        "消す",
        { label: "ok", action: "y" },
      ],
      problems,
    );
    expect(out.map((a) => a.label)).toEqual(["ok"]);
    expect(problems).toEqual([
      "options.actions[0].label（ボタンの文字）が要ります",
      "options.actions[1].color はありません（label・action・params・when・confirm・kind・multiple）",
      'options.actions[1].kind は "primary" か "danger" です',
      'options.actions[2].params は { "パラメーターの名前": "列の名前" } で書きます',
      "options.actions[3].when は { \"列の名前\": [値, …] } で書きます（どれかの値の行にボタンを出す）",
      "options.actions[4].multiple は true か false です",
      'options.actions[5] は { "label": "ボタンの文字", "action": "操作の名前" } で書きます',
    ]);
    const notList: string[] = [];
    expect(tableActions({ label: "x" }, notList)).toEqual([]);
    expect(notList[0]).toContain("options.actions は配列で書きます");
  });

  it("checks the columns the buttons read with the table's options", () => {
    const { options, problems } = tableOptions({ actions: [{ label: "直す", action: "schedule_edit", params: { id: "予定番号" }, when: { 状態: ["未"] } }] });
    expect(problems).toEqual([]);
    expect(tableColumnProblems(options, ["予定ID", "行き先"])).toEqual([
      "options.actions（「直す」） の「予定番号」は結果の列にありません（列: 予定ID、行き先）",
      "options.actions（「直す」） の「状態」は結果の列にありません（列: 予定ID、行き先）",
    ]);
    expect(tableColumnProblems(options, ["予定番号", "状態"])).toEqual([]);
  });
});

describe("a row button and its action's parameters", () => {
  const columns = ["予定ID", "VERSION", "行き先"];

  it("takes a parameter from params, else the column of the same name in any case", () => {
    const a = button({ params: { id: "予定ID", Title: "行き先" } });
    expect(columnFor(a, edit.parameters[0]!, columns)).toBe("予定ID");
    expect(columnFor(a, edit.parameters[1]!, columns)).toBe("VERSION");
    expect(columnFor(a, edit.parameters[2]!, columns)).toBe("行き先");
    expect(columnFor(a, edit.parameters[3]!, columns)).toBeUndefined();
    expect(findParameter(edit.parameters, "VERSION")?.name).toBe("version");
  });

  it("is fine when every hidden parameter has a column", () => {
    expect(tableActionProblems(button({ params: { id: "予定ID" } }), edit, columns)).toEqual([]);
  });

  it("says when a hidden parameter has no column, or params names no parameter", () => {
    expect(tableActionProblems(button({ params: { ident: "予定ID" } }), edit, ["行き先"])).toEqual([
      "options.actions の「直す」: params の ident は actions/schedule_edit.sql のパラメーターにありません（id・version・title・note）",
      'options.actions の「直す」: actions/schedule_edit.sql の id は hidden なので、列から入れます（params に { "id": "列の名前" } を書きます）',
      'options.actions の「直す」: actions/schedule_edit.sql の version は hidden なので、列から入れます（params に { "version": "列の名前" } を書きます）',
    ]);
  });

  it("wants multiple for a list, and a list for multiple", () => {
    expect(tableActionProblems(button({ label: "まとめて", params: { ids: "予定ID" } }), many, columns)).toEqual([
      'options.actions の「まとめて」: ids は integer[]（いくつもの値）なので、"multiple": true（チェックした行をまとめて実行）にします',
    ]);
    expect(tableActionProblems(button({ label: "まとめて", params: { ids: "予定ID" }, multiple: true }), many, columns)).toEqual([]);
    expect(tableActionProblems(button({ label: "まとめて", params: { id: "予定ID" }, multiple: true }), edit, columns)).toEqual([
      "options.actions の「まとめて」: id は 1 つの値なので、まとめて実行するボタン（multiple）では列から入れられません（integer[] にします）",
      "options.actions の「まとめて」: version は 1 つの値なので、まとめて実行するボタン（multiple）では列から入れられません（integer[] にします）",
    ]);
  });

  it("shows on the rows its when names (empty matches null)", () => {
    expect(whenMatches(undefined, { 状態: "済" })).toBe(true);
    const when = { 状態: ["未対応", "対応中"], 担当: [null] };
    expect(whenMatches(when, { 状態: "未対応", 担当: null })).toBe(true);
    expect(whenMatches(when, { 状態: "未対応", 担当: "" })).toBe(true);
    expect(whenMatches(when, { 状態: "未対応", 担当: "佐藤" })).toBe(false);
    expect(whenMatches(when, { 状態: "済", 担当: null })).toBe(false);
    expect(whenMatches({ 版: [0] }, { 版: 0n as unknown as number })).toBe(true);
    expect(whenMatches({ 版: [0] }, { 版: 1 })).toBe(false);
    // true / false match a yes/no column as 1 / 0 too, and 1 / 0 match one as true / false
    expect(whenMatches({ 済: [true] }, { 済: 1 })).toBe(true);
    expect(whenMatches({ 済: [true] }, { 済: 0 })).toBe(false);
    expect(whenMatches({ 済: [false] }, { 済: false })).toBe(true);
    expect(whenMatches({ 済: [0] }, { 済: false })).toBe(true);
    expect(whenMatches({ 済: [true] }, { 済: "済" })).toBe(false);
  });

  it("reads a row's value as the parameter's type", () => {
    expect(rowValue({ type: "integer" }, 12)).toBe(12);
    expect(rowValue({ type: "integer" }, 12n)).toBe(12);
    expect(rowValue({ type: "integer" }, "0012")).toBe(12);
    expect(rowValue({ type: "integer" }, 1.5)).toBeUndefined();
    expect(rowValue({ type: "integer" }, 2n ** 60n)).toBeUndefined();
    expect(rowValue({ type: "number" }, "1.5")).toBe(1.5);
    expect(rowValue({ type: "text" }, 12)).toBe("12");
    expect(rowValue({ type: "boolean" }, true)).toBe(true);
    // a yes/no as SQLite, MySQL and Oracle give it
    expect(rowValue({ type: "boolean" }, 1)).toBe(true);
    expect(rowValue({ type: "boolean" }, 0)).toBe(false);
    expect(rowValue({ type: "boolean" }, "false")).toBe(false);
    expect(rowValue({ type: "boolean" }, 2)).toBeUndefined();
    expect(rowValue({ type: "date" }, new Date("2026-12-07T00:00:00Z"))).toBe("2026-12-07");
    // SQLite's text and Arrow's timestamps (without a zone: as the database has them)
    expect(rowValue({ type: "datetime" }, "2026-12-07 09:00:00")).toBe("2026-12-07T09:00");
    expect(rowValue({ type: "datetime" }, new Date("2026-12-07T09:30:00Z"))).toBe("2026-12-07T09:30");
    expect(rowValue({ type: "integer" }, null)).toBeUndefined();
  });
});

describe("the input tile", () => {
  it("reads its options with their defaults", () => {
    expect(formOptions(undefined)).toEqual({ options: { values: {}, after: "clear" }, problems: [] });
    expect(formOptions({ submit: "足す", values: { staff: "$staff", kind: "訪問", note: null }, after: "keep" })).toEqual({
      options: { submit: "足す", values: { staff: "$staff", kind: "訪問", note: null }, after: "keep" },
      problems: [],
    });
    expect(formOptions({ submit: "", values: { a: [1] }, after: "reset", color: "red" }).problems).toEqual([
      "options.color はありません（入力のタイルの options は submit・values・after）",
      "options.submit はボタンの文字です",
      'options.values は { "パラメーターの名前": 値か "$ダッシュボードのパラメーター" } で書きます',
      'options.after は "clear"（最初の値に戻す）か "keep"（そのまま）です',
    ]);
  });

  it("reads $name as a dashboard parameter, and $$ as a $", () => {
    expect(formParamRef("$staff")).toBe("staff");
    expect(formParamRef("staff")).toBeUndefined();
    expect(formParamRef("$$5")).toBeUndefined();
    expect(formParamRef(5)).toBeUndefined();
    expect(formLiteral("$$5")).toBe("$5");
    expect(formLiteral("訪問")).toBe("訪問");
    expect(formLiteral(null)).toBeNull();
  });

  it("is written with query.action, and only the input tile has one", () => {
    const form = { id: "add", x: 0, y: 0, w: 4, h: 5, type: "form", title: "予定を足す", query: { action: "schedule_add" } };
    expect(defineDashboard({ tiles: [form] }, "s").tiles[0]!.query).toEqual({ action: "schedule_add" });
    expect(() => defineDashboard({ tiles: [{ ...form, query: {} }] }, "s")).toThrow("入力のタイル（form）は、query に実行する操作を書きます");
    expect(() => defineDashboard({ tiles: [{ ...form, query: { action: "schedule_add", limit: 5 } }] }, "s")).toThrow("action のクエリには limit を書けません");
    expect(() => defineDashboard({ tiles: [{ ...form, type: "table", query: { action: "schedule_add" } }] }, "s")).toThrow(
      "操作（query.action）を書けるのは入力のタイル（type: \"form\"）です",
    );
    // A tile of your own runs actions with useDevbiAction, not its query.
    expect(() => checkQuery({ action: "schedule_add" }, "Mine.tsx")).toThrow("useDevbiAction");
  });
});
