// The project's actions (actions/*.sql) as the dev server lists them: for the GUI editor's 入力 tile
// (`project.dev.actions`) and for `pnpm gen`'s types. Read from the files only: no database is asked.
import { existsSync } from "node:fs";
import path from "node:path";
import type { ProjectActionInfo } from "devbi";

/**
 * Every action in actions/, by file name (one that does not parse is still listed, with `error`), read with the
 * quoting rules of the database its write connection names, else its read connection's (most likely the same
 * database: PostgreSQL's $$…$$ is two statements to the rules of all of them); all of them when neither is set.
 */
export async function actionList(dir: string, env?: Record<string, string | undefined>): Promise<ProjectActionInfo[]> {
  if (!existsSync(path.join(dir, "actions"))) return [];
  const server = await import("@devbi/server");
  const vars = env ?? server.loadEnv(dir);
  const out: ProjectActionInfo[] = [];
  for (const name of await server.listActions(dir)) {
    let text: string;
    try {
      text = await server.readActionText(dir, name);
    } catch {
      continue; // removed since it was listed
    }
    const connection = server.connectionOf(text);
    const variable = server.writeVariable(connection);
    try {
      const write = vars[variable]?.trim();
      // (as api/schema says it: a database write-back cannot write to)
      const notYet = write ? server.writeDialectProblem(server.dialectOf(write)) : undefined;
      if (notYet) throw new Error(notYet);
      const url = write || vars[server.connectionVariable(connection)]?.trim() || "";
      const a = server.parseAction(name, text, server.dialectOf(url));
      out.push({
        name,
        ...(a.description ? { description: a.description } : {}),
        parameters: a.parameters,
        connection: variable,
        roles: a.roles,
      });
    } catch (e) {
      out.push({ name, parameters: [], connection: variable, error: (e as Error).message });
    }
  }
  return out;
}
