// Temporary git repositories for the tests: files, then commits with fixed dates and people.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A new, empty folder that is removed after the tests. */
export function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), "devbi-catalog-"));
  made.push(d);
  return d;
}

const ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), "devbi-catalog-no-gitconfig"),
  GIT_AUTHOR_NAME: "山田 太郎",
  GIT_AUTHOR_EMAIL: "yamada@example.com",
  GIT_COMMITTER_NAME: "山田 太郎",
  GIT_COMMITTER_EMAIL: "yamada@example.com",
};

export function run(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...ENV }, encoding: "utf8" });
}

/** A symbolic link, in `write`'s files. */
export class Link {
  constructor(readonly target: string) {}
}

/** Write files (null removes one) under `dir`. */
export function write(dir: string, files: Record<string, string | Buffer | Link | null>): void {
  for (const [file, content] of Object.entries(files)) {
    const at = path.join(dir, file);
    if (content === null) {
      rmSync(at, { force: true });
      continue;
    }
    mkdirSync(path.dirname(at), { recursive: true });
    if (content instanceof Link) symlinkSync(content.target, at);
    else writeFileSync(at, content);
  }
}

/** Who wrote a commit, and who committed it (the author, when not given). */
export interface People {
  author?: [name: string, email: string];
  committer?: [name: string, email: string];
}

function envOf(date: string, people: People): Record<string, string> {
  const author = people.author ?? [ENV.GIT_AUTHOR_NAME, ENV.GIT_AUTHOR_EMAIL];
  const committer = people.committer ?? author;
  return {
    ...ENV,
    GIT_AUTHOR_NAME: author[0],
    GIT_AUTHOR_EMAIL: author[1],
    GIT_COMMITTER_NAME: committer[0],
    GIT_COMMITTER_EMAIL: committer[1],
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
}

/** Commit everything under `dir` at `date` (ISO). */
export function commit(dir: string, message: string, date = "2026-11-01T10:00:00+09:00", people: People = {}): string {
  run(dir, "add", "-A");
  execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", message], { env: { ...process.env, ...envOf(date, people) } });
  return run(dir, "rev-parse", "HEAD").trim();
}

/** Merge `branch` into the branch that is checked out, with a merge commit (as a PR is merged on GitHub). */
export function merge(dir: string, branch: string, message: string, date: string, people: People = {}): string {
  execFileSync("git", ["-C", dir, "merge", "-q", "--no-ff", "-m", message, branch], { env: { ...process.env, ...envOf(date, people) } });
  return run(dir, "rev-parse", "HEAD").trim();
}

/** A new repository (branch main) with these files in one commit. */
export function repo(files: Record<string, string | Buffer | Link | null>, message = "最初のコミット", date?: string): string {
  const dir = tempDir();
  run(dir, "init", "-q", "-b", "main");
  run(dir, "config", "core.symlinks", "true");
  write(dir, files);
  commit(dir, message, date);
  return dir;
}

export const dash = (spec: Record<string, unknown>) => `${JSON.stringify(spec, null, 2)}\n`;
