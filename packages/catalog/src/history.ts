// The history of changes (design 7): one `git log` over the commit's first parents, read once and then shared out to
// the projects and the dashboards (rather than one git per file, which is slow with many dashboards).
import { readFile } from "node:fs/promises";
import { gitStream, gitText, gitTry, joinPath } from "./git.js";
import type { CommitEntry, CommitFile, DashboardEntry, ProjectEntry } from "./types.js";

/** A commit as `git log` gives it. */
export interface LogCommit {
  sha: string;
  /** The first parent (none for the first commit, or where a shallow clone stops). */
  parent?: string;
  /** The committer date (ISO 8601, with its offset): when it went into the branch, for a merge on GitHub or Azure DevOps. */
  date: string;
  /** As .mailmap says (`%aN`), so that one person with two spellings is one. */
  author: string;
  authorEmail: string;
  committer: string;
  committerEmail: string;
  subject: string;
  /** Read only for the PR's number: not kept (its Co-authored-by: lines have addresses). */
  body: string;
  files: LogFile[];
}

export interface LogFile {
  /** `A` (added), `M`, `D` (deleted), `R` (renamed), `C` (copied), `T` (changed its kind). */
  status: string;
  /** From the repository's root. */
  path: string;
  /** For `R` and `C`: where it was. */
  from?: string;
}

/** The Git that `--diff-merges=first-parent` needs (merge commits' files, against the branch they went into). */
export const MIN_GIT = [2, 31] as const;

/** The Git's version as [major, minor], or undefined when it does not say. */
export async function gitVersion(repo: string): Promise<[number, number] | undefined> {
  const m = /(\d+)\.(\d+)/.exec(await gitText(repo, ["version"]));
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/** Whether a version is older than MIN_GIT. */
export const tooOld = (v: readonly [number, number]) => v[0] < MIN_GIT[0] || (v[0] === MIN_GIT[0] && v[1] < MIN_GIT[1]);

/** The PR's number in a commit's subject or body: GitHub (squash, merge), Azure DevOps and GitLab (design 8.2). */
export function prOf(subject: string, body = ""): number | undefined {
  const m =
    /\(#(\d+)\)\s*$/.exec(subject) ??
    /^Merge pull request #(\d+)\b/.exec(subject) ??
    /^Merged PR (\d+):/.exec(subject) ??
    /^See merge request \S*!(\d+)\s*$/m.exec(body);
  return m ? Number(m[1]) : undefined;
}

const FIELDS = ["%H", "%P", "%cI", "%aN", "%aE", "%cN", "%cE", "%s", "%b"];
const STATUS = /^[ACDMRTUXB]\d*$/;

/**
 * Reads `git log -z --name-status --format=%x1e<FIELDS>` as it comes: NUL-separated, each commit starting with \x1e,
 * then its fields, then its files (a status, then one path, two for a rename or a copy). Everything is read by its
 * place, so no subject or file name is ever taken for a status or a commit. Split on NUL bytes before decoding, so a
 * chunk that ends in the middle of a character is no problem (NUL is never part of a UTF-8 character).
 */
export class LogParser {
  private rest: Buffer[] = [];
  private fields: string[] | undefined;
  private current: LogCommit | undefined;
  private file: { status: string; paths: string[] } | undefined;

  /** The commits that are complete with this chunk. */
  push(chunk: Buffer): LogCommit[] {
    const out: LogCommit[] = [];
    let at = 0;
    for (let nul = chunk.indexOf(0, at); nul >= 0; nul = chunk.indexOf(0, at)) {
      this.rest.push(chunk.subarray(at, nul));
      this.token(Buffer.concat(this.rest).toString("utf8"), out);
      this.rest = [];
      at = nul + 1;
    }
    if (at < chunk.length) this.rest.push(chunk.subarray(at));
    return out;
  }

  /** The last commits, once git has written everything. */
  end(): LogCommit[] {
    const out: LogCommit[] = [];
    if (this.rest.length) this.token(Buffer.concat(this.rest).toString("utf8"), out);
    this.rest = [];
    if (this.current) out.push(this.current);
    this.current = undefined;
    return out;
  }

  private token(t: string, out: LogCommit[]): void {
    if (this.fields) {
      this.fields.push(t);
      if (this.fields.length === FIELDS.length) {
        const [sha, parents, date, author, authorEmail, committer, committerEmail, subject, body] = this.fields as [string, ...string[]];
        const parent = parents!.split(" ")[0];
        this.current = {
          sha,
          ...(parent ? { parent } : {}),
          date: date!,
          author: author!,
          authorEmail: authorEmail!,
          committer: committer!,
          committerEmail: committerEmail!,
          subject: subject!,
          body: body!,
          files: [],
        };
        this.fields = undefined;
      }
      return;
    }
    if (this.file) {
      this.file.paths.push(t);
      const [first, second] = this.file.paths;
      const two = this.file.status === "R" || this.file.status === "C";
      if (!two) this.current!.files.push({ status: this.file.status, path: first! });
      else if (second !== undefined) this.current!.files.push({ status: this.file.status, path: second, from: first! });
      else return;
      this.file = undefined;
      return;
    }
    if (t.startsWith("\x1e")) {
      if (this.current) out.push(this.current);
      this.current = undefined;
      this.fields = [t.slice(1)];
      return;
    }
    // The first status of a commit comes after a newline; the NULs between the fields and the files are empty.
    const status = t.replace(/^\n/, "");
    if (this.current && STATUS.test(status)) this.file = { status: status[0]!, paths: [] };
  }
}

/** Parse all of a `git log` (see LogParser). */
export function parseLog(out: string): LogCommit[] {
  const p = new LogParser();
  return [...p.push(Buffer.from(out, "utf8")), ...p.end()];
}

/**
 * `git log` over the first parents of `commit` (design 7.1), newest first, handed to `onCommit` one at a time until it
 * returns false: main's history one merge (or squash) at a time, each with the files it changed against the branch it
 * went into, renames found (-M), names as they are (-z). The whole repository's, not only the projects' folders: a
 * folder moved into place (a rename from outside) keeps its history.
 */
export async function readLog(
  repo: string,
  commit: string,
  except: readonly string[],
  onCommit: (c: LogCommit) => boolean | Promise<boolean>,
): Promise<void> {
  const args = [
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "-M",
    "--name-status",
    "-z",
    "--no-color",
    // Whatever the config says: paths from the root (diff.relative), no signatures in the output (log.showSignature),
    // the first commit's files too (log.showRoot), UTF-8 (i18n.logOutputEncoding, still Shift_JIS on some computers)
    "--no-relative",
    "--no-show-signature",
    "--root",
    "--encoding=UTF-8",
    // .mailmap's names (%aN, %cN), not as each computer spelled them
    "--use-mailmap",
    `--format=%x1e${FIELDS.join("%x00")}`,
    ...(except.length ? ["--stdin"] : []),
    commit,
  ];
  // The folders left out, on stdin (no command line too long for Windows): from the root (top) and as they are (literal).
  const input = except.length ? `--\n${except.map((f) => `:(top,exclude,literal)${f}\n`).join("")}` : undefined;
  const parser = new LogParser();
  let more = true;
  const feed = async (commits: LogCommit[]) => {
    for (const c of commits) {
      if (!more) return;
      more = await onCommit(c);
    }
  };
  await gitStream(repo, args, input, async (chunk) => {
    await feed(parser.push(chunk));
    return more;
  });
  if (more) await feed(parser.end());
}

/** Whether a folder's dashboards/ has a dash.json in a commit (`folder` "" for the root). */
export async function hasDashboards(repo: string, commit: string, folder: string): Promise<boolean> {
  // <commit>:<path> reads the path as it is (no pattern); a folder that is not there is no dashboards.
  const out = await gitTry(repo, ["ls-tree", "-z", "--name-only", `${commit}:${folder ? `${folder}/` : ""}dashboards`]);
  return out !== undefined && out.split("\0").some((n) => n.endsWith(".dash.json"));
}

/**
 * For a shallow clone (its history stops somewhere), the commits where it stops: git has them without their parents,
 * so each looks as if it added every file. Undefined for a full clone; empty when they cannot be read.
 */
export async function shallowCommits(repo: string): Promise<Set<string> | undefined> {
  if ((await gitText(repo, ["rev-parse", "--is-shallow-repository"])) !== "true") return undefined;
  try {
    const file = await gitText(repo, ["rev-parse", "--path-format=absolute", "--git-path", "shallow"]);
    return new Set((await readFile(file, "utf8")).split("\n").filter(Boolean));
  } catch {
    return new Set();
  }
}

const DASH = /^dashboards\/([^/]+)\.dash\.json$/;
const DAY = 24 * 60 * 60 * 1000;

/** `a/b/c` → `a/b`, `a` → "". */
const parentOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1).replace(/\.dash\.json$/, "");

/** Which project a file is in, as it was: the projects' folders, and the folders they were before a move. */
class Owners {
  /** A folder (as it was) → the project it is now. */
  private readonly folders = new Map<string, string>();

  constructor(found: readonly string[]) {
    for (const f of found) this.folders.set(f, f);
  }

  /** The innermost project folder (as it was) that the file is in, and the project that is now. */
  at(file: string): { folder: string; project: string } | undefined {
    for (let dir = parentOf(file); ; dir = parentOf(dir)) {
      const project = this.folders.get(dir);
      if (project !== undefined) return { folder: dir, project };
      if (!dir) return undefined;
    }
  }

  has(folder: string): boolean {
    return this.folders.has(folder);
  }

  /** From the commits before this one, `folder` is the project's (it was moved from there). */
  moved(folder: string, project: string): void {
    if (!this.folders.has(folder)) this.folders.set(folder, project);
  }
}

/** A dashboard as the history is read from the newest commit: its files under the names they had then. */
interface Track {
  project: ProjectEntry;
  dashboard: DashboardEntry;
  /** Its dash.json, at the commit being read (from the repository's root). */
  dash: string;
  /** `dashboards/<name>` (its custom tiles' folder), at the commit being read; undefined for a name that is not a dashboard's. */
  folder?: string;
  /** Read to its 'A': the commits before are not this dashboard's. */
  done: boolean;
}

export interface HistoryOptions {
  /** At most this many commits that change a project. */
  max: number;
  /** Keep the email addresses (`--emails`). */
  emails: boolean;
  /** The commit's date: who changed a project most is counted over the year before it. */
  date: string;
  /**
   * Whether a folder still has dashboards after a commit (`hasDashboards`): then a dashboard renamed out of it is one
   * dashboard moved, not the folder (the folder's history stays its own). Default: never.
   */
  remains?: (commit: string, folder: string) => Promise<boolean>;
}

/**
 * Shares the commits out to the projects and the dashboards (design 7.2), as they are read from the newest: fills in
 * the entries' `history`, `owners`, `deleted`, `renamedFrom`, `added` and `lastCommit`, and keeps the commits that
 * change a project (or a file a dashboard reads) for catalog.json.
 */
export class HistoryBuilder {
  readonly commits: CommitEntry[] = [];
  /** There are older commits than `max` of them. */
  truncated = false;
  /** Read to a commit without a parent that is not where a shallow clone stops: the whole history is here. */
  sawRoot = false;
  private readonly owners: Owners;
  private readonly included = new Map<string, ProjectEntry>();
  private readonly byDash = new Map<string, Track>();
  private readonly byFolder = new Map<string, Track>();
  /** Its custom tiles' files (`own`) and the files it reads, as they are now. */
  private readonly byFile = new Map<string, { track: Track; own: boolean }[]>();
  private readonly last = new Map<string, { lastCommit?: number }[]>();
  private readonly counts = new Map<ProjectEntry, Map<string, number>>();
  private readonly since: number;
  private stops: ReadonlySet<string> = new Set();

  constructor(
    found: readonly string[],
    projects: readonly ProjectEntry[],
    private readonly options: HistoryOptions,
  ) {
    this.owners = new Owners(found);
    this.since = Date.parse(options.date) - 365 * DAY;
    const at = (folder: string, file: string) => joinPath(folder, file);
    const addFile = (file: string | undefined, entry: { track: Track; own: boolean }) => {
      if (file === undefined) return;
      const list = this.byFile.get(file) ?? [];
      list.push(entry);
      this.byFile.set(file, list);
    };
    const addLast = (file: string | undefined, entry: { lastCommit?: number }) => {
      if (file === undefined) return;
      const list = this.last.get(file) ?? [];
      list.push(entry);
      this.last.set(file, list);
    };
    for (const p of projects) {
      this.included.set(p.path, p);
      for (const d of p.dashboards) {
        const dash = at(p.path, d.file);
        if (dash === undefined) continue;
        const track: Track = { project: p, dashboard: d, dash, folder: dash.replace(/\.dash\.json$/, ""), done: false };
        this.byDash.set(dash, track);
        this.byFolder.set(track.folder!, track);
        for (const c of d.components) addFile(at(p.path, c), { track, own: true });
        const metrics = d.metrics.flatMap((m) => p.metrics.find((x) => x.name === m)?.file ?? []);
        const datasets = d.datasets.flatMap((n) => p.datasets.find((x) => x.name === n)?.file ?? []);
        // (and what it writes: the actions its tiles run)
        const actions = (d.actions ?? []).flatMap((n) => p.actions?.find((x) => x.name === n)?.file ?? []);
        for (const f of [...metrics, ...datasets, ...actions, ...d.data]) addFile(at(p.path, f), { track, own: false });
      }
      for (const e of [...p.metrics, ...p.datasets, ...(p.actions ?? []), ...p.data]) addLast(at(p.path, e.file), e);
    }
  }

  /** A shallow clone's commits where it stops: the history stops before them (git has them without their parents, so their files are not known). */
  boundary(commits: ReadonlySet<string>): void {
    this.stops = commits;
  }

  /** The dashboards a file is of (`own`: theirs; else one they read), under the names it has at this commit. */
  private tracksOf(file: string): [Track, boolean][] {
    const out: [Track, boolean][] = [];
    const own = (t: Track | undefined) => {
      if (t && !t.done) out.push([t, true]);
    };
    own(this.byDash.get(file));
    for (let dir = parentOf(file); dir; dir = parentOf(dir)) own(this.byFolder.get(dir));
    for (const { track, own: mine } of this.byFile.get(file) ?? []) if (!track.done) out.push([track, mine]);
    return out;
  }

  /** Read the next (older) commit. False: there are enough. */
  async add(c: LogCommit): Promise<boolean> {
    if (this.stops.has(c.sha)) {
      // max commits, and older ones in the repository (not in the clone)
      if (this.commits.length >= this.options.max) this.truncated = true;
      return false;
    }
    if (!c.parent) this.sawRoot = true;
    // A folder moved in this commit is the project's in this commit too (a dashboard deleted as it moved).
    await this.moves(c);
    const touched = new Map<Track, boolean>();
    const files: CommitFile[] = [];
    const inc = (o: { project: string } | undefined) => (o && this.included.has(o.project) ? o.project : undefined);
    for (const f of c.files) {
      const tracks = [...this.tracksOf(f.path), ...(f.from !== undefined ? this.tracksOf(f.from) : [])];
      for (const [t, own] of tracks) touched.set(t, own || touched.get(t) === true);
      const from = f.from === undefined ? undefined : this.owners.at(f.from);
      // A dashboard's file under a name it had outside the projects (a draft moved into one): that dashboard's project.
      const project = inc(this.owners.at(f.path)) ?? inc(from) ?? tracks[0]?.[0].project.path;
      if (project === undefined) continue;
      const fromProject = inc(from);
      files.push({
        project,
        status: f.status,
        path: f.path,
        ...(f.from !== undefined ? { from: f.from } : {}),
        ...(fromProject !== undefined && fromProject !== project ? { fromProject } : {}),
      });
    }
    if (!files.length && !touched.size) return true;
    if (this.commits.length >= this.options.max) {
      this.truncated = true;
      return false;
    }
    const index = this.commits.length;
    const pr = prOf(c.subject, c.body);
    const emails = this.options.emails;
    this.commits.push({
      sha: c.sha,
      date: c.date,
      author: c.author,
      ...(emails ? { email: c.authorEmail } : {}),
      ...(c.committer !== c.author ? { committer: c.committer, ...(emails ? { committerEmail: c.committerEmail } : {}) } : {}),
      subject: c.subject,
      ...(pr !== undefined ? { pr } : {}),
      files,
    });

    const projects = new Set(files.flatMap((f) => [f.project, ...(f.fromProject !== undefined ? [f.fromProject] : [])]));
    for (const t of touched.keys()) projects.add(t.project.path);
    const recent = Date.parse(c.date) >= this.since;
    for (const path of projects) {
      const p = this.included.get(path)!;
      p.history.push(index);
      if (recent) {
        const counts = this.counts.get(p) ?? new Map<string, number>();
        counts.set(c.author, (counts.get(c.author) ?? 0) + 1);
        this.counts.set(p, counts);
      }
    }
    for (const [t, own] of touched) t.dashboard.history.push({ commit: index, own });
    for (const f of c.files) for (const e of this.last.get(f.path) ?? []) e.lastCommit ??= index;
    this.deletions(c, index);
    this.renames(c, index);
    return true;
  }

  /** Dashboards deleted (or moved away from their project's dashboards/) in this commit. */
  private deletions(c: LogCommit, index: number): void {
    for (const f of c.files) {
      if (f.status !== "D" && f.status !== "R") continue;
      const gone = f.status === "D" ? f.path : f.from!;
      const o = this.owners.at(gone);
      const p = o && this.included.get(o.project);
      if (!o || !p) continue;
      const rel = o.folder ? gone.slice(o.folder.length + 1) : gone;
      const m = DASH.exec(rel);
      if (!m) continue;
      if (f.status === "R") {
        const to = this.owners.at(f.path);
        // A rename to another of this project's dashboards: the dashboard is still there, under another name.
        if (to?.project === o.project && DASH.test(to.folder ? f.path.slice(to.folder.length + 1) : f.path)) continue;
      }
      p.deleted.push({
        name: m[1]!,
        file: rel,
        path: gone,
        commit: index,
        ...(c.parent ? { before: c.parent } : {}),
        ...(f.status === "R" ? { movedTo: f.path } : {}),
      });
    }
  }

  /** Follow the dashboards' renames (newest to oldest) and stop at their 'A'. */
  private renames(c: LogCommit, index: number): void {
    const changes: [Track, string | undefined][] = [];
    for (const f of c.files) {
      const t = this.byDash.get(f.path);
      if (!t || t.done) continue;
      if (f.status === "R") changes.push([t, f.from]);
      else if (f.status === "A" || f.status === "C") {
        t.dashboard.added = index;
        changes.push([t, undefined]);
      }
    }
    // All of them first, then the new names: two dashboards that swap their names in one commit are still two.
    for (const [t] of changes) {
      this.byDash.delete(t.dash);
      if (t.folder !== undefined) this.byFolder.delete(t.folder);
    }
    for (const [t, from] of changes) {
      if (from === undefined) {
        t.done = true;
        continue;
      }
      t.dashboard.renamedFrom.push({ name: nameOf(from), file: from, commit: index });
      t.dash = from;
      t.folder = from.endsWith(".dash.json") ? from.slice(0, -".dash.json".length) : undefined;
      this.byDash.set(t.dash, t);
      if (t.folder !== undefined) this.byFolder.set(t.folder, t);
    }
  }

  /**
   * A project's folder moved in this commit (its dashboards renamed from `<old>/dashboards/` to `<now>/dashboards/`,
   * and none left in `<old>`): from this commit back, `<old>` is that project's.
   */
  private async moves(c: LogCommit): Promise<void> {
    const moved: [string, string][] = [];
    for (const f of c.files) {
      if (f.status !== "R" || f.from === undefined) continue;
      const to = this.owners.at(f.path);
      if (!to) continue;
      const rel = to.folder ? f.path.slice(to.folder.length + 1) : f.path;
      if (!DASH.test(rel) || !(f.from === rel || f.from.endsWith(`/${rel}`))) continue;
      const old = f.from === rel ? "" : f.from.slice(0, -rel.length - 1);
      if (old !== to.folder && !this.owners.has(old) && !moved.some(([m]) => m === old)) moved.push([old, to.project]);
    }
    for (const [old, project] of moved) {
      if (!(await this.options.remains?.(c.sha, old))) this.owners.moved(old, project);
    }
  }

  /** Who changed each project most in the year before the commit: at most 3, most commits first. */
  finish(): void {
    for (const [p, counts] of this.counts) {
      p.owners = [...counts]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .slice(0, 3)
        .map(([name, commits]) => ({ name, commits }));
    }
  }
}
