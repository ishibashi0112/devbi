// The admin console's page (design 6), built once into dist/ui/: one script and one stylesheet, which devbi-catalog
// puts into each index.html it writes, with the catalog's data (no other file, so that it opens from file:// too).
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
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
