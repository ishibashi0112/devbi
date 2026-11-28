import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { devServerOf } from "../src/dev.js";
import { GitTree } from "../src/git.js";
import { repo, run } from "./repo.js";

const here = path.resolve(import.meta.dirname, "../../..");

describe("devServerOf (6.3 直すとき: the dev server, read from the Vite config without running it)", () => {
  it("finds this repository's examples: the default config, and one given with --config", async () => {
    const head = execFileSync("git", ["-C", here, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const tree = await GitTree.read(here, head);
    expect(await devServerOf(tree, "examples/sales")).toEqual({
      folder: "examples/sales",
      command: "pnpm run dev",
      url: "http://localhost:5173/",
      config: "examples/sales/vite.config.ts",
    });
    expect(await devServerOf(tree, "examples/sales/e2e/rls")).toEqual({
      folder: "examples/sales",
      command: "pnpm exec vite --config e2e/rls.vite.config.ts",
      url: "http://127.0.0.1:5180/",
      config: "examples/sales/e2e/rls.vite.config.ts",
    });
    expect(await devServerOf(tree, "examples/oss")).toMatchObject({ folder: "examples/oss", command: "pnpm run dev" });
  });

  it("reads what is written out plainly, and nothing else", async () => {
    const dir = repo({
      "package-lock.json": "{}",
      "app/package.json": JSON.stringify({ scripts: { build: "vite build", start: "vite --port 3000", report: "vite --config bi/report.vite.config.mjs" } }),
      // Comments are not settings: root: "elsewhere", server: { port: 1 }.
      "app/vite.config.ts": [
        'import bi from "@devbi/vite";',
        "// root: \"elsewhere\"",
        "export default {",
        '  base: "/reports",',
        "  /* server: { port: 1 } */",
        '  plugins: [bi({ dir: "bi", devUsers: { a: { root: "x" } } })],',
        '  server: { host: "0.0.0.0" },',
        "};",
      ].join("\n"),
      "app/bi/report.vite.config.mjs": [
        'import devbi from "@devbi/vite";',
        'import { fileURLToPath } from "node:url";',
        'export default defineConfig({ root: fileURLToPath(new URL("../other", import.meta.url)), plugins: [devbi()] });',
      ].join("\n"),
      "app/other/x.txt": "",
      "app/bi/x.txt": "",
      "shorthand/vite.config.js": 'import devbi from "@devbi/vite";\nconst dir = "a";\nexport default { plugins: [devbi({ dir })] };',
      "shorthand/a/x.txt": "",
      // devbi(options): a variable. And a nested root: (not Vite's) and hmr's port (not the server's).
      "opts/vite.config.ts": 'import devbi from "@devbi/vite";\nexport default defineConfig({ plugins: [devbi(opts)] });',
      "opts/x.txt": "",
      "nested/vite.config.ts": 'import devbi from "@devbi/vite";\nexport default defineConfig({ build: { lib: { root: "x" } }, plugins: [devbi({ dir: "p" })], server: { hmr: { port: 1 }, port: 6000 } });',
      "nested/p/x.txt": "",
      // root set to a variable (what it is would need running the config, as e2e/editor.vite.config.ts here).
      "vars/vite.config.ts": 'import devbi from "@devbi/vite";\nconst root = here("x");\nexport default defineConfig({ root, plugins: [devbi()] });',
    });
    const tree = await GitTree.read(dir, run(dir, "rev-parse", "HEAD").trim());
    // npm (package-lock.json), the script that starts Vite (not build), its --port; host 0.0.0.0 is opened as localhost.
    expect(await devServerOf(tree, "app/bi")).toEqual({ folder: "app", command: "npm run start", url: "http://localhost:3000/reports/", config: "app/vite.config.ts" });
    // A config of another name runs from its package's folder, with the script that names it.
    expect(await devServerOf(tree, "app/other")).toEqual({ folder: "app", command: "npm run report", url: "http://localhost:5173/", config: "app/bi/report.vite.config.mjs" });
    // dir set to a variable: unknown.
    expect(await devServerOf(tree, "shorthand/a")).toBeUndefined();
    expect(await devServerOf(tree, "shorthand")).toBeUndefined();
    expect(await devServerOf(tree, "vars")).toBeUndefined();
    expect(await devServerOf(tree, "opts")).toBeUndefined();
    expect(await devServerOf(tree, "nested/p")).toMatchObject({ folder: "nested", url: "http://localhost:6000/" });
    expect(await devServerOf(tree, "")).toBeUndefined();
  });

  it("without a script for it: runs Vite itself with the package manager of the lock file", async () => {
    const dir = repo({
      "yarn.lock": "",
      "package.json": JSON.stringify({ scripts: { dev: "vite" } }),
      "e2e/bi.vite.config.ts": 'import devbi from "@devbi/vite";\nexport default { root: "e2e", plugins: [devbi({ dir: "work" })], server: { port: 5199 } };',
      "e2e/work/x.txt": "",
      // https, and a string with $ and // in it before the call (not a template, not a comment).
      "secure/vite.config.ts": 'import devbi from "@devbi/vite";\nconst note = "$5 // not a comment (";\nexport default { plugins: [devbi()], server: { https: {}, port: 8443 } };',
      "secure/x.txt": "",
    });
    const tree = await GitTree.read(dir, run(dir, "rev-parse", "HEAD").trim());
    expect(await devServerOf(tree, "e2e/work")).toEqual({ folder: "", command: "yarn vite --config e2e/bi.vite.config.ts", url: "http://localhost:5199/", config: "e2e/bi.vite.config.ts" });
    expect(await devServerOf(tree, "secure")).toEqual({ folder: "secure", command: "yarn vite", url: "https://localhost:8443/", config: "secure/vite.config.ts" });
  });
});
