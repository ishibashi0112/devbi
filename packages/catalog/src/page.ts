// The admin console's page (design 6, 12.4): one index.html with the page's script, its stylesheet and the catalog's
// data in it, so that it opens from a file share or file:// as well as from a web server.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Catalog } from "./types.js";

/** The page's built script and stylesheet (dist/ui/, from `vite build --config ui/vite.config.ts`). */
export interface PageAssets {
  script: string;
  style: string;
}

/** dist/ui/: next to this module in dist/, or from src/ (the tests, with the `source` condition). */
function uiDir(): string {
  for (const u of [new URL("./ui/", import.meta.url), new URL("../dist/ui/", import.meta.url)]) {
    const dir = fileURLToPath(u);
    if (existsSync(`${dir}app.js`) && existsSync(`${dir}app.css`)) return dir;
  }
  throw new Error("管理画面のファイル（dist/ui/app.js）がありません。@devbi/catalog をビルドしてください（pnpm build）");
}

let assets: Promise<PageAssets> | undefined;

/** The page's script and stylesheet, read once. */
export function pageAssets(): Promise<PageAssets> {
  assets ??= (async () => {
    const dir = uiDir();
    const [script, style] = await Promise.all([readFile(`${dir}app.js`, "utf8"), readFile(`${dir}app.css`, "utf8")]);
    return { script, style };
  })();
  return assets;
}

/** For a Content-Security-Policy: the hash of an inline script or stylesheet. */
const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * JSON to put inside a <script> element: `<`, `>`, `&` and U+2028/U+2029 as \u escapes, so that no text from the
 * repository (a commit's subject with `</script>` in it) ends the element or starts a comment (design 12.4).
 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A script inside <script>: `</script` would end it, so it is written `<\/script` (the same text in a string or a
 * regular expression, the only places a bundle has it). `<!--` changes how the rest is read, and there is no way to
 * write it that is the same everywhere (`\!` is an error in a /…/u), so the bundle must not have it.
 */
function inlineScript(js: string): string {
  if (js.includes("<!--")) throw new Error("管理画面のスクリプトに <!-- がありました");
  return js.replace(/<\/(script)/gi, "<\\/$1");
}

/** The page: index.html for this catalog. */
export function renderPage(catalog: Catalog, page: PageAssets): string {
  const script = inlineScript(page.script);
  if (/<\/style/i.test(page.style)) throw new Error("管理画面のスタイルシートに </style がありました");
  const csp = [
    "default-src 'none'",
    // Only the page's own script and stylesheet: nothing from elsewhere, and no script that a text could put in.
    `script-src ${hashOf(script)}`,
    `style-src ${hashOf(page.style)}`,
    "img-src data:",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="generator" content="devbi-catalog">
<title>${escapeHtml(catalog.title)}</title>
<style>${page.style}</style>
</head>
<body>
<div id="root"><noscript>管理画面を見るには、JavaScript を有効にしてください。</noscript></div>
<script type="application/json" id="devbi-catalog">${scriptJson(catalog)}</script>
<script>${script}</script>
</body>
</html>
`;
}
