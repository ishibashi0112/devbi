// Reading a commit's files straight from git (no working tree needed: a bare repository works too). Only what is
// committed is read: not .env.local, not dist/, not changes that are not committed yet.
import { spawn } from "node:child_process";
import path from "node:path";
import type { ProjectSource } from "@devbi/server/project";

/** A failure of a git command, with what git said. */
export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly stderr: string,
    readonly code: number | null,
  ) {
    super(`git ${args.join(" ")}: ${stderr.trim() || `終了コード ${code}`}`);
    this.name = "GitError";
  }
}

/**
 * Run git in `repo` and hand what it writes to `onData` as it comes, one chunk at a time and in order (the next waits
 * for a promise `onData` returns). When `onData` returns false (or a promise of false), git is stopped (it has written
 * enough) and this resolves. Throws GitError when git fails.
 */
export function gitStream(
  repo: string,
  args: readonly string[],
  input: string | Buffer | undefined,
  onData: (chunk: Buffer) => boolean | void | Promise<boolean | void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", repo, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
      // Never wait for a password (a partial clone that fetches what it lacks), and git's own words in English.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      windowsHide: true,
    });
    let settled = false;
    const settle = (e?: unknown) => {
      if (settled) return;
      settled = true;
      if (e === undefined) resolve();
      else reject(e);
    };
    /** Stop git: close its pipes too (git then fails to write, even if what started it has not exited yet). */
    const stop = (e?: unknown) => {
      if (settled) return;
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill();
      settle(e);
    };
    // One chunk at a time, in order: `pause` is only a hint (chunks already read still come), so they queue here.
    let queue: Promise<void> = Promise.resolve();
    let waiting = 0;
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => {
      if (settled) return;
      waiting++;
      child.stdout.pause();
      queue = queue
        .then(async () => {
          if (settled) return;
          try {
            if ((await onData(b)) === false) stop();
          } catch (e) {
            stop(e);
          }
        })
        .finally(() => {
          waiting--;
          if (!waiting && !settled) child.stdout.resume();
        });
    });
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) =>
      settle((e as NodeJS.ErrnoException).code === "ENOENT" ? new GitError(args, "git が見つかりません（git を入れて、PATH に足してください）", null) : e),
    );
    child.on("close", (code) => {
      void queue.then(() => settle(code === 0 ? undefined : new GitError(args, Buffer.concat(err).toString("utf8"), code)));
    });
    child.stdin.on("error", () => {
      // git may stop reading before it has all of it (it failed, or it was stopped): the close above says why.
    });
    child.stdin.end(input);
  });
}

/** Run git in `repo` and return what it writes, as bytes. Throws GitError when it fails. */
export async function git(repo: string, args: readonly string[], input?: string | Buffer): Promise<Buffer> {
  const out: Buffer[] = [];
  await gitStream(repo, args, input, (b) => {
    out.push(b);
  });
  return Buffer.concat(out);
}

/**
 * Why git could not give a file's content, for catalog.json: not git's own words, which may name the remote (its
 * host and path) when a partial clone could not fetch the file.
 */
function unreadable(e: unknown): Error {
  return e instanceof GitError
    ? new Error("git から中身を読めません（ファイルを後から取りに行く clone で、リモートにつながらないときなど。git cat-file で確かめてください）")
    : (e as Error);
}

/** Run git and return its output as text, without the final newline. */
export async function gitText(repo: string, args: readonly string[]): Promise<string> {
  return (await git(repo, args)).toString("utf8").replace(/\n$/, "");
}

/** The same, or undefined when git fails (a remote that is not there, a detached HEAD). */
export async function gitTry(repo: string, args: readonly string[]): Promise<string | undefined> {
  try {
    return await gitText(repo, args);
  } catch (e) {
    if (e instanceof GitError && e.code !== null) return undefined;
    throw e;
  }
}

/** A file in a commit. */
export interface TreeEntry {
  /** `100644`, `100755` (files), `120000` (a symbolic link), `160000` (a submodule). */
  mode: string;
  /** The blob's id (a submodule's: the commit it points at). */
  oid: string;
  /** In bytes, once `GitTree.sizes` has read it. */
  size?: number;
}

export const isFile = (e: TreeEntry) => e.mode === "100644" || e.mode === "100755";
export const isSymlink = (e: TreeEntry) => e.mode === "120000";
export const isSubmodule = (e: TreeEntry) => e.mode === "160000";

/** Every file of a commit (paths from the repository's root, with "/"), and the folders they are in. */
export class GitTree {
  readonly files = new Map<string, TreeEntry>();
  /** Folder ("" for the root) → the names directly in it (files and folders). */
  readonly folders = new Map<string, Set<string>>([["", new Set()]]);
  private readonly texts = new Map<string, Promise<string>>();
  /**
   * In a partial clone (`--filter=blob:none`, Azure Pipelines' fetchFilter): the files whose content is not here yet.
   * Asking git about them fetches each one from the remote, so their sizes are not read.
   */
  readonly notHere = new Set<string>();
  /** A partial clone: git fetches a file's content from the remote when it needs it (slow when it needs many). */
  partial = false;

  private constructor(
    readonly repo: string,
    readonly commit: string,
  ) {}

  /** The files of `commit` (a full id) in `repo`. */
  static async read(repo: string, commit: string): Promise<GitTree> {
    const tree = new GitTree(repo, commit);
    // -z: names as they are (日本語 too), not quoted as "\346…". --full-tree: from the root wherever git runs. Not -l
    // (sizes): in a partial clone (--filter=blob:none) it would fetch every file of the commit, one at a time.
    const out = (await git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit])).toString("utf8");
    for (const line of out.split("\0")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      const [mode, , oid] = line.slice(0, tab).split(" ");
      tree.add(line.slice(tab + 1), { mode: mode!, oid: oid! });
    }
    // A partial clone: a remote that is a promisor (it gives what is not here when asked), as git clone --filter sets.
    const promisor = (await gitTry(repo, ["config", "--get-regexp", "^remote\\..*\\.promisor$"])) ?? "";
    if (/ true$/im.test(promisor) || (await gitTry(repo, ["config", "--get", "extensions.partialClone"]))) {
      tree.partial = true;
      // --missing=print lists what is not here without fetching it ("?<id>").
      const missing = new Set(
        (await gitText(repo, ["rev-list", "--objects", "--no-walk", "--missing=print", commit]))
          .split("\n")
          .filter((l) => l.startsWith("?"))
          .map((l) => l.slice(1)),
      );
      for (const [file, e] of tree.files) if (missing.has(e.oid)) tree.notHere.add(file);
    }
    return tree;
  }

  private add(file: string, entry: TreeEntry): void {
    this.files.set(file, entry);
    let child = file;
    for (;;) {
      const slash = child.lastIndexOf("/");
      const folder = slash < 0 ? "" : child.slice(0, slash);
      const names = this.folders.get(folder);
      if (names) {
        names.add(child.slice(slash + 1));
        return;
      }
      this.folders.set(folder, new Set([child.slice(slash + 1)]));
      child = folder;
    }
  }

  /** Whether there is a file (a link or a submodule too) or a folder at this path. */
  has(file: string): boolean {
    return this.files.has(file) || this.folders.has(file);
  }

  /** The names directly in a folder, or [] when it is not a folder. A submodule's are not in this repository. */
  list(folder: string): string[] {
    return [...(this.folders.get(folder) ?? [])];
  }

  /**
   * Read these files' text now, with one `git cat-file --batch` (rather than one git per file). Paths that are not
   * files are left out; `text` reads them (and throws). When git fails, `text` rejects with why for these files.
   */
  async preload(files: Iterable<string>): Promise<void> {
    const wanted = [...new Set(files)].filter((f) => !this.texts.has(f) && this.files.has(f) && isFile(this.files.get(f)!));
    if (!wanted.length) return;
    const batch = git(this.repo, ["cat-file", "--batch"], wanted.map((f) => `${this.files.get(f)!.oid}\n`).join("")).then((out) => {
      const texts = new Map<string, string | Error>();
      let at = 0;
      for (const f of wanted) {
        const eol = out.indexOf(0x0a, at);
        const header = out.subarray(at, eol).toString("utf8").split(" ");
        if (header.length < 3) {
          // `<id> missing`: this one is not there (the others still are)
          texts.set(f, new Error(`git のオブジェクト ${header[0]} がありません`));
          at = eol + 1;
          continue;
        }
        const size = Number(header[2]);
        this.files.get(f)!.size = size;
        texts.set(f, out.subarray(eol + 1, eol + 1 + size).toString("utf8"));
        at = eol + 1 + size + 1;
      }
      return texts;
    }, (e: unknown) => {
      throw unreadable(e);
    });
    for (const f of wanted) {
      const text = batch.then((texts) => {
        const t = texts.get(f)!;
        if (t instanceof Error) throw t;
        return t;
      });
      // Read or not, a file's text must not be an unhandled rejection when git fails: reading it rejects then.
      text.catch(() => {});
      this.texts.set(f, text);
    }
    await batch.catch(() => {});
  }

  /**
   * Read these files' sizes (`entry.size`), with one `git cat-file --batch-check`. Only for the files that need them
   * (data files): in a partial clone, git fetches each one it does not have.
   */
  async sizes(files: Iterable<string>): Promise<void> {
    const wanted = [...new Set(files)].filter((f) => {
      const e = this.files.get(f);
      return e !== undefined && e.size === undefined && isFile(e) && !this.notHere.has(f);
    });
    if (!wanted.length) return;
    let out: string;
    try {
      out = (await git(this.repo, ["cat-file", "--batch-check=%(objectsize)"], wanted.map((f) => `${this.files.get(f)!.oid}\n`).join(""))).toString("utf8");
    } catch {
      // Sizes are something to show, not something to stop for.
      return;
    }
    out.split("\n").forEach((line, i) => {
      const f = wanted[i];
      if (f !== undefined && /^\d+$/.test(line)) this.files.get(f)!.size = Number(line);
    });
  }

  /**
   * A file's text (UTF-8, a byte order mark kept, as `readFile(file, "utf8")`). A symbolic link and a submodule are
   * not read: git keeps a link as the text of where it points, which is not the file the dev server would read.
   */
  text(file: string): Promise<string> {
    const entry = this.files.get(file);
    if (!entry) return Promise.reject(new Error(this.folders.has(file) ? `${file} はフォルダです` : `${file} はコミットにありません`));
    if (isSymlink(entry)) return Promise.reject(new Error(`${file} はシンボリックリンクなので、git のコミットからは読みません`));
    if (!isFile(entry)) return Promise.reject(new Error(`${file} はサブモジュールなので、このリポジトリからは読めません`));
    let text = this.texts.get(file);
    if (!text) {
      text = git(this.repo, ["cat-file", "blob", entry.oid]).then(
        (b) => b.toString("utf8"),
        (e: unknown) => {
          throw unreadable(e);
        },
      );
      this.texts.set(file, text);
    }
    return text;
  }
}

/** `a/./b/../c` → `a/c`; undefined for a path that leaves the root (`../x`) or is absolute. */
export function normalizePath(file: string): string | undefined {
  if (file.startsWith("/") || /^[a-z]:/i.test(file)) return undefined;
  const p = path.posix.normalize(file.replaceAll("\\", "/"));
  if (p === ".." || p.startsWith("../")) return undefined;
  return p === "." ? "" : p.replace(/\/$/, "");
}

/** The repository-relative path of a project-relative one (`folder` "" is the root). */
export function joinPath(folder: string, file: string): string | undefined {
  return normalizePath(folder ? `${folder}/${file}` : file);
}

/**
 * A project folder of a commit, as the dev server would read it from a checkout: paths relative to `folder` ("" for
 * the repository's root), `.` and `..` resolved (nothing outside the repository is there).
 */
export function commitSource(tree: GitTree, folder: string): ProjectSource {
  return {
    exists(file) {
      const p = joinPath(folder, file);
      return p !== undefined && tree.has(p);
    },
    list(sub) {
      const p = joinPath(folder, sub);
      return p === undefined ? [] : tree.list(p);
    },
    read(file) {
      const p = joinPath(folder, file);
      return p === undefined ? Promise.reject(new Error(`${file} はリポジトリの外です`)) : tree.text(p);
    },
  };
}
