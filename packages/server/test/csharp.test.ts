// The server-side table's cases (server-side-cases.ts) on the C# reference (dotnet/), over HTTP: the same requests
// must get the same answers from both. DEVBI_TEST_CSHARP is the address of a running DevBI.Sample whose folder
// (DevBI__Example) is DEVBI_TEST_CSHARP_DIR (with an empty dist/ in it), on a SQL Server that has the sample's tables
// (`copy-db`): CI's dotnet job starts one. The datasets are written there before the first request.
import { describe } from "vitest";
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
