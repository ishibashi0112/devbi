import { describe, expect, it } from "vitest";
import type { Catalog } from "../src/types.js";
import { unopened } from "../ui/views.js";

const DAY = 86_400_000;
const now = Date.parse("2026-12-03T00:00:00Z");
const ago = (days: number) => new Date(now - days * DAY).toISOString();

/** A catalog with two projects of two dashboards, `old` added 200 days ago and `new` 10 days ago, and its views. */
function catalogOf(views: { from: string; projects: { project: string; from: string }[]; opened?: string[] }): Catalog {
  const project = (path: string) => ({
    path,
    dashboards: [
      { name: "old", added: 0 },
      { name: "new", added: 1 },
      { name: "opened", added: 0 },
    ],
  });
  return {
    generatedAt: new Date(now).toISOString(),
    commits: [{ date: ago(200) }, { date: ago(10) }],
    projects: [project("a"), project("b")],
    viewCounts: {
      from: views.from,
      problems: [],
      projects: views.projects.map((p) => ({ ...p, views: 1 })),
      dashboards: (views.opened ?? []).map((name) => ({ project: "a", name, periods: { "90": { views: 1 } } })),
    },
  } as unknown as Catalog;
}

describe("開かれていない", () => {
  it("is said of a project's dashboards only since its views begin in the logs, for 30 days at least", () => {
    // IIS keeps its logs: they begin long before views: true; the project's views begin 60 days ago
    const c = catalogOf({ from: ago(300), projects: [{ project: "a", from: ago(60) }], opened: ["opened"] });
    expect(unopened(c).map(({ p, d, days, added }) => `${p.path} ${d.name} ${days} ${added}`)).toEqual(["a old 60 false"]);
    // views since 20 days only: too soon to say
    expect(unopened(catalogOf({ from: ago(300), projects: [{ project: "a", from: ago(20) }] }))).toEqual([]);
    // 90 days at most
    expect(unopened(catalogOf({ from: ago(300), projects: [{ project: "a", from: ago(200) }], opened: ["opened"] })).map((u) => u.days)).toEqual([90]);
  });

  it("is not said when the counting had a problem", () => {
    const c = catalogOf({ from: ago(300), projects: [{ project: "a", from: ago(60) }] });
    c.viewCounts!.problems.push("devbi-view.txt がありません");
    expect(unopened(c)).toEqual([]);
  });
});
