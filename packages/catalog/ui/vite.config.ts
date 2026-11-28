// The admin console's page (design 6), built once into dist/ui/: one script and one stylesheet, which devbi-catalog
// puts into each index.html it writes, with the catalog's data (no other file, so that it opens from file:// too).
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * What src/page.ts cannot put inline (design 12.4): `<!--` in the script (no way to write it that means the same
 * everywhere) and `</style` in the stylesheet. Stop the build here rather than every devbi-catalog later.
 */
const inlineSafe: Plugin = {
  name: "devbi-catalog-inline-safe",
  // After Vite's own plugins: app.css is in the bundle only then.
  enforce: "post",
  generateBundle(_, bundle) {
    for (const [name, out] of Object.entries(bundle)) {
      const text = out.type === "chunk" ? out.code : typeof out.source === "string" ? out.source : new TextDecoder().decode(out.source);
      if (name.endsWith(".js") && text.includes("<!--")) this.error(`${name} に <!-- があります（index.html の <script> の中に書けません）`);
      if (name.endsWith(".css") && /<\/style/i.test(text)) this.error(`${name} に </style があります（index.html の <style> の中に書けません）`);
    }
  },
};

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), inlineSafe],
  resolve: { conditions: ["source"] },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: fileURLToPath(new URL("../dist/ui", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL("main.tsx", import.meta.url)),
      formats: ["iife"],
      name: "DevbiCatalog",
      fileName: () => "app.js",
      cssFileName: "app",
    },
  },
});
