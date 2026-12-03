import { afterEach, describe, expect, it, vi } from "vitest";
import { loadProject } from "../src/project.js";
import { sendView, viewUrl } from "../src/views.js";

const page = "https://reports.corp.local/sales/index.html";

describe("viewUrl", () => {
  it("is devbi-view.txt under the data's folder, with the project, the dashboard and where it was shown after ?", () => {
    const project = { baseUrl: "./", views: { project: "examples/sales" } };
    expect(viewUrl(project, "売上 月次", "app", page)).toBe(
      "https://reports.corp.local/sales/devbi-view.txt?project=examples%2Fsales&dashboard=%E5%A3%B2%E4%B8%8A+%E6%9C%88%E6%AC%A1&via=app",
    );
    // The embed script: baseUrl is where it sits
    expect(viewUrl({ baseUrl: "https://reports.corp.local/sales/", views: { project: "." } }, "a&b=c", "embed", "https://app.corp.local/orders")).toBe(
      "https://reports.corp.local/sales/devbi-view.txt?project=.&dashboard=a%26b%3Dc&via=embed",
    );
    expect(viewUrl({ baseUrl: "/reports/examples/sales/", views: { project: "examples/sales" } }, "x", "react", page)).toBe(
      "https://reports.corp.local/reports/examples/sales/devbi-view.txt?project=examples%2Fsales&dashboard=x&via=react",
    );
  });

  it("is nothing without views, and nothing on the dev server", () => {
    expect(viewUrl({ baseUrl: "./" }, "x", "app", page)).toBeUndefined();
    expect(viewUrl({ baseUrl: "./", views: { project: "." }, dev: {} as never }, "x", "app", page)).toBeUndefined();
  });

  it("is kept by loadProject", () => {
    const input = { dashboards: {}, metrics: {}, duckdb: { mainModule: "m", mainWorker: "w" } };
    expect(loadProject({ ...input, views: { project: "examples/sales" } }).views).toEqual({ project: "examples/sales" });
    expect(loadProject(input).views).toBeUndefined();
  });
});

describe("sendView", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the file once, not from the browser's cache, and does not wait or complain", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("document", { baseURI: page });
    vi.stubGlobal("fetch", fetch);
    sendView({ baseUrl: "./", views: { project: "." } }, "sales", "app");
    expect(fetch).toHaveBeenCalledWith("https://reports.corp.local/sales/devbi-view.txt?project=.&dashboard=sales&via=app", { cache: "no-store", keepalive: true });
    await Promise.resolve();
    sendView({ baseUrl: "./" }, "sales", "app");
    expect(fetch).toHaveBeenCalledTimes(1);
    // a fetch that throws at once
    vi.stubGlobal("fetch", () => {
      throw new TypeError("keepalive");
    });
    expect(() => sendView({ baseUrl: "./", views: { project: "." } }, "sales", "app")).not.toThrow();
  });
});
