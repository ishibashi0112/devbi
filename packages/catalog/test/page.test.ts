// index.html (design 12.4): the data cannot end its <script>, the page's own script and stylesheet are the only ones
// the Content-Security-Policy lets run, and the page's title is text.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderPage, scriptJson, type Catalog } from "../src/index.js";

const catalog = (subject: string, title = "DevBI 管理画面") =>
  ({
    format: 1,
    title,
    generatedAt: "2026-11-28T00:00:00.000Z",
    repo: { ref: "HEAD", commit: "0".repeat(40), date: "2026-11-28T09:00:00+09:00", links: null },
    projects: [],
    excluded: [],
    history: { max: 5000 },
    commits: [{ sha: "1".repeat(40), date: "2026-11-28T09:00:00+09:00", author: "山田", subject, files: [] }],
    problems: [],
  }) as Catalog;

const hash = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
const between = (html: string, open: string, close: string) => {
  const i = html.indexOf(open);
  return html.slice(i + open.length, html.indexOf(close, i));
};

describe("index.html", () => {
  it("keeps a commit's `</script>` inside the data, as text", () => {
    const subject = "</script><script>alert(1)</script><!-- & \u2028\u2029 '\"";
    const html = renderPage(catalog(subject), { script: "run()", style: "body{}" });
    const data = between(html, '<script type="application/json" id="devbi-catalog">', "</script>");
    expect(data).not.toMatch(/[<>&\u2028\u2029]/);
    expect((JSON.parse(data) as Catalog).commits[0]!.subject).toBe(subject);
    // One <script> for the data and one for the page: nothing a text could add.
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(scriptJson("</script>")).toBe('"\\u003c/script\\u003e"');
  });

  it("lets only the page's own script and stylesheet run (by their hashes), and nothing from elsewhere", () => {
    const html = renderPage(catalog("x"), { script: 'const s = "</script>"; run(s)', style: "body { color: red }" });
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)![1]!.replaceAll("&#39;", "'");
    const script = between(html, "<script>", "</script>");
    expect(script).toBe('const s = "<\\/script>"; run(s)');
    expect(csp).toContain(`script-src ${hash(script)}`);
    expect(csp).toContain(`style-src ${hash("body { color: red }")}`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/unsafe|https?:|\*/);
    expect(() => renderPage(catalog("x"), { script: "a = '<!--'", style: "" })).toThrow("<!--");
    expect(() => renderPage(catalog("x"), { script: "", style: "a{} </style>" })).toThrow("</style");
  });

  it("writes the title as text", () => {
    const html = renderPage(catalog("x", '<img src=x onerror="alert(1)"> & 売上'), { script: "", style: "" });
    expect(html).toContain("<title>&#60;img src=x onerror=&#34;alert(1)&#34;&#62; &#38; 売上</title>");
    expect(html).toContain('<html lang="ja">');
  });
});
