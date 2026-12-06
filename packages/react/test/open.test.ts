import type { DashboardParam, TableOpen } from "devbi";
import { describe, expect, it } from "vitest";
import { openValues, typedValue } from "../src/tiles/open.js";

// What a table cell with `open` (SSRS's drill-through) passes to the other dashboard, and when it is not a link.
const param = (name: string, type: DashboardParam["type"], more: Partial<DashboardParam> = {}): DashboardParam => ({
  name,
  type,
  multiple: false,
  label: name,
  optional: false,
  hidden: false,
  ...more,
});

const target = [param("受注番号", "text"), param("id", "integer"), param("day", "date"), param("regions", "text", { multiple: true }), param("note", "text", { optional: true })];

describe("open", () => {
  it("passes a row's values as the other dashboard's types: a number to a text parameter as its digits", () => {
    expect(typedValue(param("x", "text"), 1001)).toBe("1001");
    expect(typedValue(param("x", "integer"), "5")).toBe(5);
    expect(typedValue(param("x", "integer"), "A-1")).toBeUndefined();
    expect(typedValue(param("x", "date"), new Date("2026-04-01T00:00:00Z"))).toBe("2026-04-01");
    expect(typedValue(param("x", "boolean"), true)).toBe(true);
    expect(typedValue(param("x", "text"), null)).toBeUndefined();
  });

  it("the row's columns, this dashboard's values and written ones; names in any case", () => {
    const open: TableOpen = { dashboard: "d", params: { 受注番号: "no", ID: "n", day: { param: "from" }, regions: "region", note: { value: "1" } } };
    const here = { from: "2026-04-01" } as Record<string, string>;
    expect(openValues(open, target, { no: 1001, n: "7", region: "関東" }, "no", (n) => here[n])).toEqual({
      受注番号: "1001",
      id: 7,
      day: "2026-04-01",
      regions: ["関東"],
      note: "1",
    });
  });

  it("not a link: an empty cell, a row without a value to pass, or one that does not fit", () => {
    const open: TableOpen = { dashboard: "d", params: { id: "n" } };
    const none = () => undefined;
    expect(openValues(open, target, { no: "", n: 1 }, "no", none)).toBeUndefined();
    expect(openValues(open, target, { no: null, n: 1 }, "no", none)).toBeUndefined();
    expect(openValues(open, target, { no: "J1", n: null }, "no", none)).toBeUndefined();
    expect(openValues(open, target, { no: "J1", n: "A-1" }, "no", none)).toBeUndefined();
    expect(openValues(open, target, { no: "J1", n: 3 }, "no", none)).toEqual({ id: 3 });
  });

  it("a value of this dashboard or a written one that does not fit: left to the other dashboard's default", () => {
    const open: TableOpen = { dashboard: "d", params: { id: { param: "x" }, day: { value: "someday" }, note: { value: 1 } } };
    expect(openValues(open, target, { no: "J1" }, "no", () => null)).toEqual({});
  });
});
