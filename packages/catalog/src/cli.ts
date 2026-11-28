// The devbi-catalog command (bin/devbi-catalog.js): see command.ts.
import { runCatalogCommand } from "./command.js";

process.exitCode = await runCatalogCommand(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
