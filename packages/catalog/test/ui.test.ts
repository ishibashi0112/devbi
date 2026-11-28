// The page's own logic that needs no browser: its routes (#/…) and what a commit did to dashboards, in words.
import { describe, expect, it } from "vitest";
import type { CommitFile } from "../src/types.js";
import { dashboardEvents, href, parseRoute, type Route } from "../ui/common.js";

describe("the page's routes", () => {
  it("goes there and back, the root project too", () => {
    const routes: Route[] = [
      { page: "overview" },
      { page: "project", path: "examples/sales" },
      { page: "project", path: "", tab: "sql" },
      { page: "dashboard", project: "日本語/売上", name: "a&b=c" },
      { page: "history" },
      { page: "history", project: "", author: "山田 太郎", days: 30 },
    ];
    for (const r of routes) expect(parseRoute(href(r))).toEqual(r);
    expect(parseRoute("#/nothing")).toEqual({ page: "overview" });
    expect(parseRoute("#/project?path=p&tab=x")).toEqual({ page: "project", path: "p" });
    expect(parseRoute("#/history?days=-1")).toEqual({ page: "history" });
  });
});

describe("what a commit did to dashboards", () => {
  const events = (...files: CommitFile[]) => dashboardEvents(files);
  it("tells added, deleted, renamed and moved", () => {
    expect(
      events(
        { project: "p", status: "A", path: "p/dashboards/a.dash.json" },
        { project: "p", status: "D", path: "p/dashboards/b.dash.json" },
        { project: "p", status: "R", path: "p/dashboards/d.dash.json", from: "p/dashboards/c.dash.json" },
        { project: "q", status: "R", path: "q/dashboards/e.dash.json", from: "p/dashboards/e.dash.json", fromProject: "p" },
        { project: "p", status: "M", path: "p/dashboards/f.dash.json" },
        { project: "p", status: "A", path: "p/models/x.metrics.yaml" },
      ),
    ).toEqual([
      { kind: "added", project: "p", name: "a" },
      { kind: "deleted", project: "p", name: "b" },
      { kind: "renamed", project: "p", name: "d", from: "c" },
      { kind: "moved", project: "q", name: "e", from: "p" },
    ]);
  });

  it("reads a project's files from before its folder moved (they are where the folder was then)", () => {
    expect(
      events(
        { project: "new", status: "A", path: "old/dashboards/a.dash.json" },
        { project: "new", status: "R", path: "old/dashboards/b.dash.json", from: "old/dashboards/a.dash.json" },
        { project: "new", status: "D", path: "old/dashboards/c.dash.json" },
      ),
    ).toEqual([
      { kind: "added", project: "new", name: "a" },
      { kind: "renamed", project: "new", name: "b", from: "a" },
      { kind: "deleted", project: "new", name: "c" },
    ]);
  });

  it("says where a dashboard went when it left its project for a folder that is no project now", () => {
    expect(events({ project: "sales", status: "R", path: "archive/dashboards/a.dash.json", from: "sales/dashboards/a.dash.json" })).toEqual([
      { kind: "deleted", project: "sales", name: "a", to: "archive/dashboards/a.dash.json" },
    ]);
  });
});
