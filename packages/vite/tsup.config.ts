import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts", "src/check-cli.ts", "src/inspect-cli.ts", "src/ssrs-cli.ts", "src/ssrs-pull-cli.ts"],
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "node22",
  platform: "node",
  external: ["vite", "@devbi/server"],
});
