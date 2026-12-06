// The dev server for e2e/write.spec.ts: write-back (actions/*.sql) on a copy of the sales example's schedule in
// e2e-work-write/, with its own copy of the SQLite (the tests write there, never to db/).
import { cpSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import devbi from "@devbi/vite";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const work = path.join(root, "e2e-work-write");
const copied = ["dashboards/schedule.dash.json", "api", "actions", "db/sales.sqlite"];

rmSync(work, { recursive: true, force: true });
for (const p of copied) cpSync(path.join(root, p), path.join(work, p), { recursive: true });
// Reads and writes on the copy (relative to the project folder, e2e-work-write/).
writeFileSync(path.join(work, ".env"), "DEVBI_DB=sqlite:db/sales.sqlite\nDEVBI_WRITE_DB=sqlite:db/sales.sqlite\n");

export default defineConfig({
  root,
  mode: "e2e",
  envDir: "e2e-work-write",
  base: "./",
  plugins: [
    react(),
    devbi({
      dir: "e2e-work-write",
      devUsers: {
        yamada: { id: "CORP\\yamada", roles: ["予定の入力"] },
        tanaka: { id: "CORP\\tanaka" },
      },
    }),
  ],
  resolve: { conditions: ["source", ...defaultClientConditions] },
  publicDir: false,
  server: { host: "127.0.0.1", port: 5181, strictPort: true },
  logLevel: "warn",
});
