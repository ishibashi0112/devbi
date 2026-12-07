// The server-side table's cases (server-side-cases.ts) on the C# reference (dotnet/), over HTTP: the same requests
// must get the same answers from both. DEVBI_TEST_CSHARP is the address of a running DevBI.Sample whose folder
// (DevBI__Example) is DEVBI_TEST_CSHARP_DIR (with an empty dist/ in it), on a SQL Server that has the sample's tables
// (`copy-db`): CI's dotnet job starts one. The datasets are written there before the first request. With a write
// connection (ConnectionStrings__DEVBI_WRITE_DB), the sample's antiforgery token on api/action too.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApiHandler } from "../src/index.js";
import { serverSideTests } from "./server-side-cases.js";

const url = process.env.DEVBI_TEST_CSHARP;
const dir = process.env.DEVBI_TEST_CSHARP_DIR;

/** The C# server behind the handler's `fetch`: a request that goes away is the 499 devbi-serve answers. */
function remote(base: string): ApiHandler {
  return {
    async fetch(request: Request) {
      const { pathname } = new URL(request.url);
      try {
        return await fetch(new URL(pathname.replace(/^\//, ""), base), {
          method: request.method,
          headers: request.headers,
          body: await request.text(),
          signal: request.signal,
        });
      } catch (e) {
        if (request.signal.aborted) return new Response(null, { status: 499 });
        throw e;
      }
    },
    async close() {},
  } as unknown as ApiHandler;
}

describe.runIf(url && dir)("the C# reference (dotnet/)", () => {
  serverSideTests(() => remote(url!.endsWith("/") ? url! : `${url}/`), "mssql", {
    dir: dir!,
    slow: "SELECT COUNT_BIG(*) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c WHERE CHECKSUM(a.name, b.name, c.name) = 7",
  });
});

describe.runIf(url && dir)("the C# sample's antiforgery token on api/action", () => {
  const base = url?.endsWith("/") ? url : `${url}/`;
  const action = path.join(dir ?? "", "actions", "csharp_mark.sql");
  afterAll(() => rmSync(action, { force: true }));

  it("refuses a write without the token api/schema hands out, and lets one with it through to the API", async () => {
    mkdirSync(path.dirname(action), { recursive: true });
    writeFileSync(action, "-- param: id integer\n-- roles: *\n-- expect: 1\nUPDATE devbi_nothing SET a = 1 WHERE id = :id");
    const post = (headers: Record<string, string>, at = "api/action") =>
      fetch(new URL(at, base), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ name: "csharp_mark", params: { id: 1 } }) });
    const refused = await post({});
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "書き込みの確認（偽造防止のトークン）が合わないので断りました。ページを読み直してから、もう一度送ってください" });
    // the same endpoint by another path
    expect((await post({}, "api/action/")).status).toBe(403);
    // api/schema: the token in a cookie the page's script reads (and the antiforgery cookie it goes with)
    const cookies = (await fetch(new URL("api/schema", base))).headers.getSetCookie();
    const token = cookies.map((c) => /^XSRF-TOKEN=([^;]*)/.exec(c)?.[1]).find(Boolean);
    expect(token).toBeTruthy();
    const cookie = cookies.map((c) => c.split(";")[0]).join("; ");
    // the token without its cookie, or the cookie without the token: refused
    expect((await post({ "x-xsrf-token": decodeURIComponent(token!) })).status).toBe(403);
    expect((await post({ cookie })).status).toBe(403);
    // both: the API's own answer (the sample signs nobody in)
    const passed = await post({ cookie, "x-xsrf-token": decodeURIComponent(token!) });
    expect({ status: passed.status, body: await passed.json() }).toEqual({ status: 401, body: { error: "ログインしていません", access: 1 } });
  });
});
