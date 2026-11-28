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

  it("gives the usual steps (undefined) when what it needs is not written out plainly", async () => {
    const config = (body: string) => `import devbi from "@devbi/vite";\n${body}`;
    const cases: Record<string, string> = {
      "port-variable": config("const port = 3000;\nexport default defineConfig({ plugins: [devbi()], server: { port } });"),
      "port-expression": config("export default defineConfig({ plugins: [devbi()], server: { port: Number(process.env.PORT) || 3000 } });"),
      "server-variable": config("const server = { port: 4000 };\nexport default defineConfig({ plugins: [devbi()], server });"),
      "server-spread": config("export default { plugins: [devbi()], server: { ...shared.server, open: true } };"),
      "options-spread": config("export default { ...shared, plugins: [devbi()] };"),
      "base-expression": config('export default { base: process.env.BASE ?? "/app/", plugins: [devbi()] };'),
      "host-variable": config("export default { plugins: [devbi()], server: { host: HOST } };"),
      "root-concatenated": config('const env = "a";\nexport default defineConfig({ root: "apps/" + env, plugins: [devbi()] });'),
      "dir-concatenated": config('export default defineConfig({ plugins: [devbi({ dir: "x" + (process.env.E2E ? "-e2e" : "") })] });'),
      "merged": config('import base from "./base";\nexport default mergeConfig(base, defineConfig({ plugins: [devbi({ dir: "." })] }));'),
      "not-exported": config("const config = defineConfig({ plugins: [devbi()] });\nexport default config;"),
      "getter": config('export default { get root() { return "src"; }, plugins: [devbi()] };'),
      "template-base": config("export default { base: `/${name}/`, plugins: [devbi()] };"),
      "too-big": config(`export default { plugins: [devbi()] };\n${"//\n".repeat(60_000)}`),
      // Templates that do not end, nested deep: given up on at once (not read again and again, not too deep).
      "unclosed-templates": config(`export default { base: ${"`${".repeat(40)}, plugins: [devbi()] };`),
      "deep-templates": config(`export default { base: ${"`${".repeat(5000)}x${"}`".repeat(5000)}, plugins: [devbi()] };`),
    };
    const files: Record<string, string> = { "pnpm-lock.yaml": "" };
    for (const [name, text] of Object.entries(cases)) {
      files[`${name}/vite.config.ts`] = text;
      files[`${name}/x/x.txt`] = "";
      files[`${name}/x.txt`] = "";
    }
    // The project's own config is a function of the mode: an e2e config pointing at it does not stand in for it.
    files["fn/vite.config.ts"] = config("export default defineConfig(async ({ mode }) => ({ plugins: [devbi()], base: mode }));");
    files["fn/e2e/fixture.vite.config.ts"] = config('export default defineConfig({ root: path.resolve(import.meta.dirname, ".."), plugins: [devbi()], server: { port: 5999 } });');
    files["fn/package.json"] = "{}";
    const dir = repo(files);
    const tree = await GitTree.read(dir, run(dir, "rev-parse", "HEAD").trim());
    for (const name of Object.keys(cases)) expect([name, await devServerOf(tree, name)]).toEqual([name, undefined]);
    expect(await devServerOf(tree, "fn")).toBeUndefined();
  });

  it("reads the function form, a regular expression with // in it, and the script's own options", async () => {
    const dir = repo({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({
        scripts: { dev: "cd web && vite", start: "cross-env NODE_ENV=development vite --host --port 4100 --base /bi/", other: "vite src" },
      }),
      "vite.config.ts": [
        'import devbi from "@devbi/vite";',
        "export default defineConfig(({ mode }) => ({",
        '  server: { proxy: { "/api": { target: `http://${host}:8080`, rewrite: (p) => p.replace(/^\\/api\\//, "") } }, port: 4000 },',
        "  define: { __A__: `${a}`, __B__: JSON.stringify(typeof x === 'string' ? x / 2 : 0), __C__: (() => { return /[\"'{]/.source; })() },",
        "  envPrefix: `VITE_`,",
        "  plugins: [devbi()],",
        "}));",
      ].join("\n"),
      "x.txt": "",
    });
    const tree = await GitTree.read(dir, run(dir, "rev-parse", "HEAD").trim());
    // dev runs Vite in web/, other gives it a root of its own (src/): start is the one, with its --port and --base.
    expect(await devServerOf(tree, "")).toEqual({ folder: "", command: "npm run start", url: "http://localhost:4100/bi/", config: "vite.config.ts" });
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
