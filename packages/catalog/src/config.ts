// devbi-catalog.yaml (design 11): one file at the repository's root, written by whoever runs the admin console.
import { z } from "zod";
import { parse as parseYaml } from "yaml";
import { LINK_KINDS, LINK_NEEDS, type LinkTemplates } from "./remote.js";

/** The kinds of database a connection can be (`connections.<変数>`): as the URL of DEVBI_DB begins. */
export const DATABASE_KINDS = ["mssql", "oracle", "mysql", "pg", "sqlite"] as const;
export type DatabaseKind = (typeof DATABASE_KINDS)[number];

// Only http(s) or a relative place: never `javascript:` or any other scheme a link could run. Browsers drop tabs and
// line breaks inside a URL and spaces before it (`java\tscript:`), so none of those either.
// (No `i` flag: the JSON Schema's pattern has none, and it must refuse `JavaScript:` too.)
const URL_PATTERN = /^(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s\u0000-\u001f\u007f]+|(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/\/)[^\s\u0000-\u001f\u007f\\]*)$/;
const URL_MESSAGE = "URL は https:// か http:// で始まるもの、または相対の場所だけ書けます";

const url = z.string().regex(URL_PATTERN, URL_MESSAGE);
/** One place, or several by label (`本番`, `検証`). */
const places = (item: z.ZodString) => z.union([item, z.record(z.string().min(1), item)]);
const withDashboard = url.regex(/\{dashboard\}/, "url には {dashboard} を書いてください（ダッシュボードの名前に置き換えます）");

const linkTemplate = (kind: (typeof LINK_KINDS)[number]) =>
  LINK_NEEDS[kind].reduce(
    (s, need) => s.regex(new RegExp(need.replace(/[{}]/g, "\\$&")), `links.${kind} には ${need} を書いてください`),
    url,
  );

const linksSchema = z.union([
  z.literal("auto"),
  z.literal("none"),
  z.strictObject(Object.fromEntries(LINK_KINDS.map((k) => [k, linkTemplate(k).optional()])) as Record<(typeof LINK_KINDS)[number], z.ZodOptional<z.ZodString>>),
]);

const projectSchema = z.strictObject({
  title: z.string().min(1).optional().describe("プロジェクトの名前。既定はフォルダの名前"),
  owner: z.string().min(1).optional().describe("担当"),
  description: z.string().optional().describe("説明"),
  site: places(url).optional().describe("dist/ をそのまま置いた場所。ダッシュボードは <site>#/<名前>"),
  url: places(withDashboard).optional().describe("埋め込んだ画面の URL。{dashboard} をダッシュボードの名前に置き換える"),
  dashboards: z.record(z.string().min(1), places(url)).optional().describe("ダッシュボードごとの本番の場所（site・url より先に使う）"),
});

export const configSchema = z.strictObject({
  title: z.string().min(1).optional().describe("管理画面の見出し。既定は「DevBI 管理画面」"),
  exclude: z.array(z.string().min(1)).optional().describe("プロジェクトにしないフォルダ（雛形、テストの材料など）。* と ** が使える"),
  links: linksSchema.optional().describe("リモートへのリンクの形: auto（既定。リモートの URL から）、none、または { commit, file, folder, branchFile, branchFolder, pr }"),
  connections: z
    .record(z.string().regex(/^DEVBI_DB(?:_[A-Z0-9_]+)?$/), z.enum(DATABASE_KINDS), {
      error: (issue) => (issue.code === "invalid_key" ? "接続先の変数の名前は DEVBI_DB か DEVBI_DB_<名前> です" : undefined),
    })
    .optional()
    .describe("接続先のデータベースの種類（本物の URL は .env.local にあって読めないため）"),
  projects: z.record(z.string().min(1), projectSchema).optional().describe("プロジェクトごとの設定。キーはリポジトリのルートから見たフォルダ（ルートは .）"),
  views: url.optional().describe("管理画面から見た views.json の場所"),
});

export type ProjectConfig = z.infer<typeof projectSchema>;

export interface CatalogConfig {
  title?: string;
  exclude: string[];
  /** undefined: auto (from the remote). null: none. */
  links?: LinkTemplates | null;
  connections: Partial<Record<string, DatabaseKind>>;
  /** By the project's folder, normalized ("" for the root). */
  projects: Map<string, ProjectConfig>;
  views?: string;
}

export class ConfigError extends Error {
  constructor(
    readonly file: string,
    readonly issues: string[],
  ) {
    super(`${file}: ${issues.join("\n")}`);
    this.name = "ConfigError";
  }
}

/** A project's folder as the config writes it (`./examples/sales/`, `.`) → as the catalog has it (`examples/sales`, ""). */
export function projectKey(key: string): string {
  return key
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "")
    .replace(/^\.$/, "");
}

/** Check a parsed devbi-catalog.yaml. Throws ConfigError listing every problem. */
export function defineConfig(data: unknown, file = "devbi-catalog.yaml"): CatalogConfig {
  // An empty file is a file with nothing set.
  const parsed = configSchema.safeParse(data ?? {}, { error: z.locales.ja().localeError });
  if (!parsed.success) {
    throw new ConfigError(
      file,
      parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)),
    );
  }
  const c = parsed.data;
  const projects = new Map<string, ProjectConfig>();
  const issues: string[] = [];
  for (const [key, p] of Object.entries(c.projects ?? {})) {
    const k = projectKey(key);
    if (projects.has(k)) issues.push(`projects.${key}: 同じフォルダがほかの書き方でも書いてあります`);
    projects.set(k, p);
  }
  if (issues.length) throw new ConfigError(file, issues);
  return {
    ...(c.title ? { title: c.title } : {}),
    exclude: c.exclude ?? [],
    ...(c.links === undefined || c.links === "auto" ? {} : { links: c.links === "none" ? null : c.links }),
    connections: c.connections ?? {},
    projects,
    ...(c.views ? { views: c.views } : {}),
  };
}

/** Parse and check devbi-catalog.yaml's text. Throws ConfigError. */
export function parseConfig(text: string, file = "devbi-catalog.yaml"): CatalogConfig {
  let data: unknown;
  try {
    data = parseYaml(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new ConfigError(file, [`YAML として読めません: ${(e as Error).message}`]);
  }
  return defineConfig(data, file);
}

/** JSON Schema (draft-07) of devbi-catalog.yaml, for editor completion (yaml-language-server). */
export function configJsonSchema(): Record<string, unknown> {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "devbi-catalog.yaml",
    ...(z.toJSONSchema(configSchema, { target: "draft-7", io: "input", unrepresentable: "any" }) as Record<string, unknown>),
  };
}

/** `*` (within a folder) and `**` (any folders) → a RegExp over a whole path. */
function globPattern(glob: string): RegExp {
  const g = projectKey(glob);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*" && g[i + 1] === "*") {
      // `**/` matches no folder too (a/**/b is a/b as well)
      if (g[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i++;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Whether `folder` (or a folder it is in) is one that `exclude` leaves out. */
export function excluded(folder: string, exclude: readonly string[]): boolean {
  if (!exclude.length) return false;
  const patterns = exclude.map(globPattern);
  const parts = folder ? folder.split("/") : [];
  for (let n = parts.length; n >= 0; n--) {
    const p = parts.slice(0, n).join("/");
    if (patterns.some((re) => re.test(p))) return true;
  }
  return false;
}
