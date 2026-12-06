import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import devbi from "@devbi/vite";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig(({ command, mode }) => {
  // The dev server reads and writes (actions/*.sql) a copy of the sample's SQLite, db/work.sqlite (.env.development;
  // not in git): made here the first time. Delete it to start again from db/sales.sqlite.
  if (command === "serve" && mode === "development") {
    const work = path.resolve(import.meta.dirname, "db/work.sqlite");
    if (!existsSync(work)) copyFileSync(path.resolve(import.meta.dirname, "db/sales.sqlite"), work);
  }
  return {
    // Relative asset paths so dist/ works from any folder of a web server (IIS, nginx, GitHub Pages; not opened as a file).
    base: "./",
    plugins: [
      react(),
      devbi({
        // embed: also build devbi-embed.js, the one script that puts these dashboards into another app's page
        // (see public/embed-demo.html). views: each dashboard reads devbi-view.txt?project=examples/sales&dashboard=…
        // when it opens, for the admin console to count views from the web server's access log (devbi-catalog views).
        embed: true,
        views: true,
        // Who the dev server's API answers as (「表示する利用者」, only for pages opened on this computer): writing
        // (actions/*.sql) needs someone signed in with the role of its -- roles: line. tanaka may only look.
        devUsers: {
          yamada: { id: "CORP\\yamada", roles: ["予定の入力"] },
          tanaka: { id: "CORP\\tanaka" },
        },
      }),
    ],
    // Inside this monorepo, use the packages' TypeScript sources directly.
    resolve: { conditions: ["source", ...defaultClientConditions] },
  };
});
