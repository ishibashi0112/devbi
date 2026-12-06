/**
 * Reading SQL text without running it: where quotes and comments are, whether a statement only reads, and its
 * `:name` parameters. Taken from ashiato (src/chat/sql.ts, MIT, same author); `parameters` below is DevBI's.
 */

export interface Statement {
  /** The statement as it is sent: without the comments above it and without its terminator. */
  sql: string;
  /** The comment lines right above it, without `--` / `/* *\/`: what it checks, as its writer put it. */
  title: string;
  /** Line in the file where the statement starts (1-based). */
  line: number;
}

/** How a database quotes and comments: what may hide a `;` or a keyword. */
interface Syntax {
  /** MySQL: `\'` inside '...' and "..." is an escaped quote. */
  backslash: boolean;
  /**
   * MySQL: `#` starts a comment, `--` only when a space or a control character follows (`1--1` is
   * 1 - -1), and the server runs what is inside `/*! ... *\/`.
   */
  mysqlComments: boolean;
  /** SQL Server, SQLite: [name]. Elsewhere `[` is an array subscript or an error, not a quote. */
  brackets: boolean;
  /** PostgreSQL: $$...$$ and $tag$...$tag$. */
  dollar: boolean;
  /** Oracle: q'[...]', q'{...}', q'!...!'. */
  qQuote: boolean;
  /** PostgreSQL, SQL Server: a `/* *\/` inside a `/* *\/` comment is nested, and the outer one ends at its own `*\/`. */
  nested: boolean;
}

const PLAIN: Syntax = { backslash: false, mysqlComments: false, brackets: false, dollar: false, qQuote: false, nested: false };

/**
 * The ways the dialect's statements are read: the first splits the file, all of them are checked.
 * PostgreSQL's E'...' strings and MySQL's NO_BACKSLASH_ESCAPES mode read backslashes the other way,
 * so both readings must find nothing that writes. Unknown dialects are checked every way.
 */
function syntaxes(dialect?: string): Syntax[] {
  switch (dialect) {
    case "mssql":
      return [{ ...PLAIN, brackets: true, nested: true }];
    case "sqlite":
      return [{ ...PLAIN, brackets: true }];
    case "oracle":
      return [{ ...PLAIN, qQuote: true }];
    case "postgres":
      return [{ ...PLAIN, dollar: true, nested: true }, { ...PLAIN, dollar: true, nested: true, backslash: true }];
    case "mysql":
      return [{ ...PLAIN, backslash: true, mysqlComments: true }, { ...PLAIN, mysqlComments: true }];
    default:
      return [
        PLAIN,
        { ...PLAIN, backslash: true, mysqlComments: true },
        { ...PLAIN, mysqlComments: true },
        { ...PLAIN, brackets: true },
        { ...PLAIN, brackets: true, nested: true },
        { ...PLAIN, dollar: true, nested: true },
        { ...PLAIN, qQuote: true },
      ];
  }
}

/**
 * Statements end at a `;`, at a line holding only `GO` (SQL Server's tools) or only `/` (SQL*Plus),
 * outside quotes and comments.
 */
export function splitStatements(text: string, dialect?: string): Statement[] {
  const syntax = syntaxes(dialect)[0]!;
  const out: Statement[] = [];
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let comments: string[] = [];
  let start = -1;
  let line = 1;
  let startLine = 1;
  let lineHasContent = false;

  const finish = (end: number) => {
    if (start >= 0) {
      const sql = src.slice(start, end).trim();
      if (sql) out.push({ sql, title: comments.join("\n").trim(), line: startLine });
    }
    comments = [];
    start = -1;
  };
  /** The end of the line starting at i when it holds only GO (optionally a count) or only "/", otherwise -1. */
  const separatorEnd = (i: number) => {
    const nl = src.indexOf("\n", i);
    const end = nl < 0 ? src.length : nl;
    return /^\s*(go(\s+\d+)?|\/)\s*$/i.test(src.slice(i, end)) ? end : -1;
  };

  let i = 0;
  let atLineStart = true;
  while (i < src.length) {
    const c = src[i]!;
    if (atLineStart) {
      atLineStart = false;
      const end = separatorEnd(i);
      if (end >= 0) {
        finish(i);
        i = end;
        continue;
      }
    }
    if (c === "\n") {
      // a blank line between comments and a statement: those comments are not its title
      if (!lineHasContent && start < 0) comments = [];
      line++;
      atLineStart = true;
      lineHasContent = false;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    lineHasContent = true;
    const comment = commentEnd(src, i, syntax);
    if (comment > i) {
      const body = src.slice(c === "#" ? i + 1 : i + 2, src[i + 1] === "*" && src.startsWith("*/", comment - 2) ? comment - 2 : comment);
      // comments before the statement's first word are its title; inside it, they stay part of it
      if (start < 0) comments.push(...body.split("\n").map((l) => l.replace(/^\s*\*?\s?/, "").trim()));
      line += body.split("\n").length - 1;
      i = comment;
      continue;
    }
    if (c === ";") {
      finish(i);
      i++;
      continue;
    }
    if (start < 0) {
      start = i;
      startLine = line;
    }
    const close = quoteEnd(src, i, syntax);
    if (close > i) {
      line += src.slice(i, close).split("\n").length - 1;
      i = close;
      continue;
    }
    i++;
  }
  finish(src.length);
  return out;
}

/** When a comment starts at i: the index after it ends (or the end of the text). Otherwise i. */
function commentEnd(src: string, i: number, syntax: Syntax): number {
  const lineEnd = () => {
    const end = src.indexOf("\n", i);
    return end < 0 ? src.length : end;
  };
  if (src[i] === "-" && src[i + 1] === "-") {
    const after = src[i + 2];
    if (syntax.mysqlComments && after !== undefined && !/[\s\x00-\x1f]/.test(after)) return i;
    return lineEnd();
  }
  if (src[i] === "#" && syntax.mysqlComments) return lineEnd();
  if (src[i] === "/" && src[i + 1] === "*") {
    // MySQL runs the inside of /*! ... */: it is read as part of the statement
    if (syntax.mysqlComments && src[i + 2] === "!") return i;
    if (!syntax.nested) {
      const end = src.indexOf("*/", i + 2);
      return end < 0 ? src.length : end + 2;
    }
    let depth = 1;
    let j = i + 2;
    while (j < src.length) {
      if (src[j] === "*" && src[j + 1] === "/") {
        j += 2;
        if (--depth === 0) return j;
      } else if (src[j] === "/" && src[j + 1] === "*") {
        j += 2;
        depth++;
      } else j++;
    }
    return src.length;
  }
  return i;
}

/** Letters, digits and _ $ # @ continue a name, and so do non-ASCII characters other than spaces (受注番号). */
export const isNameChar = (c: string | undefined) => c !== undefined && (/[A-Za-z0-9_$#@]/.test(c) || (c > "\x7f" && !/\s/.test(c)));
/** isNameChar without # and @: PostgreSQL's operators, and MySQL's comment and variables (`a#b` is a and a comment). */
const isPlainNameChar = (c: string | undefined) => c !== undefined && c !== "#" && c !== "@" && isNameChar(c);
/** What continues a name in this way of reading. */
const nameCharIn = (syntax: Syntax) => (syntax.dollar || syntax.mysqlComments ? isPlainNameChar : isNameChar);

/**
 * PostgreSQL: whether the text just before i is a name that `$tag$` at i would continue (`a$b$` is one name). A name
 * starts with a letter, _ or any non-ASCII character and goes on with digits and $ too; PostgreSQL reads every
 * non-ASCII character as a letter, a full-width space included. After a number (`1$q$`), `#` or `@`, it is a quote.
 */
function inPostgresName(src: string, i: number): boolean {
  let j = i;
  while (j > 0 && (/[A-Za-z0-9_$]/.test(src[j - 1]!) || src[j - 1]! > "\x7f")) j--;
  return j < i && (/[A-Za-z_]/.test(src[j]!) || src[j]! > "\x7f");
}
const Q_CLOSERS: Record<string, string> = { "[": "]", "(": ")", "{": "}", "<": ">" };

/** When a quote starts at i: the index after it ends (or the end of the text). Otherwise i. */
function quoteEnd(src: string, i: number, syntax: Syntax): number {
  const c = src[i]!;
  const prev = src[i - 1];
  const afterName = nameCharIn(syntax)(prev);
  if (c === "'" || c === '"' || c === "`" || (c === "[" && syntax.brackets)) {
    const end = c === "[" ? "]" : c;
    let j = i + 1;
    while (j < src.length) {
      const d = src[j]!;
      if (syntax.backslash && d === "\\" && c !== "`") {
        j += 2;
        continue;
      }
      if (d === end) {
        // a doubled quote is an escaped quote
        if (src[j + 1] === end) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return src.length;
  }
  if (c === "$" && syntax.dollar && !inPostgresName(src, i)) {
    const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 64))?.[0];
    if (!tag) return i;
    const end = src.indexOf(tag, i + tag.length);
    return end < 0 ? src.length : end + tag.length;
  }
  if ((c === "q" || c === "Q") && syntax.qQuote && src[i + 1] === "'" && (!afterName || ((prev === "n" || prev === "N") && !isNameChar(src[i - 2])))) {
    const open = src[i + 2];
    if (open === undefined || /\s/.test(open)) return i;
    const close = `${Q_CLOSERS[open] ?? open}'`;
    const end = src.indexOf(close, i + 3);
    return end < 0 ? src.length : end + 2;
  }
  return i;
}

/** The statement's words outside quotes and comments, in upper case, in order, and whether a `;` is among them. */
function scan(sql: string, syntax: Syntax): { words: string[]; semicolon: boolean } {
  const words: string[] = [];
  const nameChar = nameCharIn(syntax);
  const wordAt = nameChar === isNameChar ? /^[A-Za-z_][A-Za-z0-9_$#@]*/ : /^[A-Za-z_][A-Za-z0-9_$]*/;
  let semicolon = false;
  let i = 0;
  while (i < sql.length) {
    const comment = commentEnd(sql, i, syntax);
    if (comment > i) {
      i = comment;
      continue;
    }
    const close = quoteEnd(sql, i, syntax);
    if (close > i) {
      i = close;
      continue;
    }
    if (sql[i] === ";") semicolon = true;
    const word = wordAt.exec(sql.slice(i, i + 256))?.[0];
    if (word && !nameChar(sql[i - 1])) {
      const upper = word.toUpperCase();
      // a name right after a dot is a column or table name (o.update_date), not a keyword; seq.NEXTVAL still counts
      if (!/\.\s*$/.test(sql.slice(Math.max(0, i - 8), i)) || upper === "NEXTVAL") words.push(upper);
      i += word.length;
      continue;
    }
    i++;
  }
  return { words, semicolon };
}

/** Words that write, lock, run code, or reach outside the database. */
const REFUSED = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "TRUNCATE", "CREATE", "ALTER", "DROP", "RENAME",
  "GRANT", "REVOKE", "DENY", "EXEC", "EXECUTE", "CALL", "INTO", "DECLARE", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT",
  "FUNCTION", "PROCEDURE", "PRAGMA", "LOCK", "UNLOCK", "USE", "SET", "SETUSER", "SHUTDOWN", "KILL", "RECONFIGURE",
  "BACKUP", "RESTORE", "DUMP", "DBCC", "VACUUM", "ATTACH", "DETACH", "WRITETEXT", "UPDATETEXT", "SEND", "RECEIVE",
  "CONVERSATION", "NEXTVAL", "SETVAL", "OPENROWSET", "OPENDATASOURCE", "OPENQUERY", "OPENXML",
  // SQL Server's table hints that hold locks until the transaction ends
  "UPDLOCK", "XLOCK", "HOLDLOCK", "TABLOCKX",
]);

/** Why a statement is not run. `message` says it in English; `code` and `word` let a report say it in another language. */
export interface Problem {
  code: "not-select" | "several" | "writes" | "locks" | "sequence";
  /** The word that was found: the statement's first word (not-select), or the word that writes or locks. */
  word?: string;
  message: string;
}

/**
 * Why the statement may not run, or undefined when it only reads: it must start with SELECT or WITH
 * and contain none of the words that write (INSERT, UPDATE, SELECT ... INTO, FOR UPDATE, WITH FUNCTION ...).
 * Strict on purpose: a column named like one of those words must be quoted. The database user should
 * still be granted SELECT only: this check is the first guard, not the last.
 */
export function readOnlyProblem(sql: string, dialect?: string): Problem | undefined {
  for (const syntax of syntaxes(dialect)) {
    const { words: w, semicolon } = scan(sql, syntax);
    const first = w[0];
    if (first !== "SELECT" && first !== "WITH") return { code: "not-select", word: first, message: `only SELECT and WITH statements are run, not ${first ?? "this"}` };
    // a ; left after splitting means the database may read a second statement where the split saw a quote
    if (semicolon) return { code: "several", message: "it may hold more than one statement: check the quotes" };
    for (let i = 0; i < w.length; i++) {
      const word = w[i]!;
      if (REFUSED.has(word)) return { code: "writes", word, message: `${word} is not allowed: only statements that read are run` };
      // FOR SHARE / FOR KEY SHARE / FOR NO KEY UPDATE lock rows (FOR UPDATE is refused above)
      if (word === "FOR" && (w[i + 1] === "SHARE" || w[i + 1] === "KEY" || w[i + 1] === "NO")) {
        return { code: "locks", word: `FOR ${w[i + 1]}`, message: `FOR ${w[i + 1]} locks rows: only statements that read are run` };
      }
      if (word === "NEXT" && w[i + 1] === "VALUE") return { code: "sequence", word: "NEXT VALUE FOR", message: "NEXT VALUE FOR moves a sequence on: only statements that read are run" };
    }
  }
  return undefined;
}

/** A `:name` parameter in the SQL text. */
export interface Parameter {
  name: string;
  start: number;
  end: number;
}

/** The characters of a parameter's name after the `:` (and of a user attribute's after `:user.`). */
const PARAM_NAME = /^[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*/;

/**
 * The `:name` parameters outside quotes and comments, in order (a name may appear more than once).
 * Not PostgreSQL's casts (`x::date`), not `:=`, and not a colon right after a name (`arr[a:b]` reads as a
 * parameter `b` only when a space or `[` comes before the colon). `:user.region` is one name with its dot
 * (`user.region`, the signed-in user's value: row-level security); `user` matches in ASCII letters only, so
 * `:USER.id` is one too. Other dots end the name (`:a.b` is `a`).
 */
export function parameters(sql: string, dialect?: string): Parameter[] {
  const syntax = syntaxes(dialect)[0]!;
  const out: Parameter[] = [];
  let i = 0;
  while (i < sql.length) {
    const comment = commentEnd(sql, i, syntax);
    if (comment > i) {
      i = comment;
      continue;
    }
    const close = quoteEnd(sql, i, syntax);
    if (close > i) {
      i = close;
      continue;
    }
    if (sql[i] === ":") {
      if (sql[i + 1] === ":" || sql[i - 1] === ":") {
        i += 2;
        continue;
      }
      let name = PARAM_NAME.exec(sql.slice(i + 1, i + 129))?.[0];
      if (name && !isNameChar(sql[i - 1])) {
        // RegExp's i without u: ASCII letters only (the C# reference is to read it the same way: docs/design/row-level-security.md 10 章の 4)
        if (/^user$/i.test(name) && sql[i + 5] === ".") {
          const attr = PARAM_NAME.exec(sql.slice(i + 6, i + 134))?.[0];
          if (attr) name = `${name}.${attr}`;
        }
        out.push({ name, start: i, end: i + 1 + name.length });
        i += 1 + name.length;
        continue;
      }
    }
    i++;
  }
  return out;
}

/**
 * A piece of a statement outside comments: a word (`upper` is it in upper case), a quoted name (`"x"`, `[x]`,
 * `` `x` ``; MySQL's `"x"` is a string), a string, a number, a `:name` parameter (`:limit` is not the word LIMIT),
 * or one other character. `depth`: how many parentheses it is inside (a `(` and its `)` are at the depth outside them).
 */
export interface Token {
  kind: "word" | "name" | "string" | "number" | "param" | "char";
  text: string;
  upper: string;
  start: number;
  end: number;
  depth: number;
}

/** The statement's pieces in order, with the dialect's quoting rules (comments and spaces left out). */
export function tokens(sql: string, dialect?: string): Token[] {
  return tokensWith(sql, syntaxes(dialect)[0]!, dialect === "mysql");
}

/** `tokens` with one way of reading quotes and comments. `mysql`: `"x"` is a string, not a name. */
function tokensWith(sql: string, syntax: Syntax, mysql: boolean): Token[] {
  const out: Token[] = [];
  const nameChar = nameCharIn(syntax);
  let depth = 0;
  let i = 0;
  const push = (kind: Token["kind"], start: number, end: number, d = depth) => {
    const text = sql.slice(start, end);
    out.push({ kind, text, upper: text.toUpperCase(), start, end, depth: d });
  };
  while (i < sql.length) {
    const comment = commentEnd(sql, i, syntax);
    if (comment > i) {
      i = comment;
      continue;
    }
    const c = sql[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // N'…' (SQL Server, Oracle's national strings) and E'…' (PostgreSQL) are strings, not a word and a string
    const prefixed = /[NnEeXxBb]/.test(c) && sql[i + 1] === "'" && !nameChar(sql[i - 1]);
    const close = quoteEnd(sql, prefixed ? i + 1 : i, syntax);
    if (close > (prefixed ? i + 1 : i)) {
      const q = sql[prefixed ? i + 1 : i]!;
      const name = q === "`" || q === "[" || (q === '"' && !mysql);
      push(name ? "name" : "string", i, close);
      i = close;
      continue;
    }
    // a parameter as parameters() reads it (`::` is PostgreSQL's cast)
    if (c === ":" && sql[i + 1] !== ":" && sql[i - 1] !== ":" && !isNameChar(sql[i - 1])) {
      const name = PARAM_NAME.exec(sql.slice(i + 1, i + 129))?.[0];
      if (name) {
        const dotted = /^user$/i.test(name) && sql[i + 5] === "." ? PARAM_NAME.exec(sql.slice(i + 6, i + 134))?.[0] : undefined;
        const end = i + 1 + name.length + (dotted ? 1 + dotted.length : 0);
        push("param", i, end);
        i = end;
        continue;
      }
    }
    // a word: letters, digits and _ $ # @ (PostgreSQL, MySQL: not # @), and non-ASCII characters other than spaces (受注番号; not U+3000)
    if ((/[A-Za-z_]/.test(c) || (c > "\x7f" && !/\s/.test(c))) && !nameChar(sql[i - 1])) {
      let end = i + 1;
      while (end < sql.length && end < i + 256 && nameChar(sql[end])) end++;
      push("word", i, end);
      i = end;
      continue;
    }
    const num = /^\d+(?:\.\d*)?(?:[eE][+-]?\d+)?/.exec(sql.slice(i, i + 64))?.[0];
    if (num) {
      push("number", i, i + num.length);
      i += num.length;
      continue;
    }
    if (c === "(") {
      push("char", i, i + 1);
      depth++;
    } else if (c === ")") {
      depth = Math.max(0, depth - 1);
      push("char", i, i + 1);
    } else push("char", i, i + 1);
    i++;
  }
  return out;
}

/** The statements an `actions/*.sql` file may hold (docs/design/write-back.md 5.2), by their first word. */
export type WriteKind = "insert" | "update" | "delete" | "merge" | "call" | "exec";

/**
 * Why a statement may not be an action. `code`: `not-write` (its first word is not one of those that write),
 * `dialect` (the database has no such statement), `several` (a `;` is left: maybe two statements), `refused` (a word
 * that changes tables or rights, runs its own transaction, builds SQL from text or reaches outside the database),
 * `late` (a word that starts a statement, past the first: maybe two statements), `into` (`SELECT … INTO`,
 * `RETURNING … INTO`), `no-where` (UPDATE or DELETE without WHERE), `dynamic` (`EXEC ('…')`: SQL from text).
 */
export interface WriteProblem {
  code: "not-write" | "dialect" | "several" | "refused" | "late" | "into" | "no-where" | "dynamic";
  /** The word that was found. */
  word?: string;
}

const WRITE_FIRST: Record<string, WriteKind> = { INSERT: "insert", UPDATE: "update", DELETE: "delete", MERGE: "merge", CALL: "call", EXEC: "exec", EXECUTE: "exec" };
/** The databases that have each kind (the others have every database). */
const WRITE_DIALECTS: Partial<Record<WriteKind, string[]>> = { merge: ["mssql", "oracle", "postgres"], call: ["postgres", "oracle", "mysql"], exec: ["mssql"] };
/** Words an action may not hold (outside quotes and comments; a name after a dot, `o.backup`, is a column). */
const WRITE_REFUSED = new Set([
  "CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "GRANT", "REVOKE", "DENY", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT",
  "PREPARE", "DECLARE", "USE", "SHUTDOWN", "KILL", "BACKUP", "RESTORE", "DBCC", "ATTACH", "DETACH", "PRAGMA", "LOCK",
  "UNLOCK", "VACUUM", "RECONFIGURE", "SETUSER",
]);
/** Names refused after a dot too (`master.dbo.xp_cmdshell`): they run SQL from text or reach outside the database. */
const WRITE_REFUSED_NAMES = new Set(["SP_EXECUTESQL", "OPENROWSET", "OPENDATASOURCE", "OPENQUERY"]);
/** Words that start a statement: past the first word, only where the first one's own syntax has them. */
const STATEMENT_WORDS = new Set(["INSERT", "UPDATE", "DELETE", "MERGE", "CALL", "EXEC", "EXECUTE"]);
/**
 * SQL Server: words that start a statement of their own (T-SQL needs no `;` between statements), refused past the first
 * word outside parentheses. `FETCH` after `OFFSET … ROWS` is not one.
 */
const TSQL_STATEMENT_WORDS = new Set([
  "IF", "WHILE", "WAITFOR", "PRINT", "RAISERROR", "GOTO", "RETURN", "BREAK", "CONTINUE", "REVERT", "OPEN", "FETCH", "CLOSE",
  "DEALLOCATE", "CHECKPOINT", "READTEXT", "WRITETEXT", "UPDATETEXT", "BULK", "TRIGGER", "SAVE", "TRAN", "TRANSACTION", "SEND",
  "RECEIVE",
]);
/** Words after which an INSERT's or MERGE's INTO is not the table it writes (`INSERT … SELECT … INTO`). */
const PAST_TARGET = new Set(["SELECT", "FROM", "VALUES", "SET", "WHERE", "RETURNING", "OUTPUT", "USING", "ON", "DEFAULT"]);

/**
 * Whether a statement may be an action, and its kind: one INSERT, UPDATE (with WHERE), DELETE (with WHERE), MERGE,
 * CALL or EXEC, without the words `WRITE_REFUSED` lists. A check against mistakes: the write user's rights in the
 * database are the guard (docs/design/write-back.md 6.1). Read with every way of quoting the dialect has (all of
 * them when it is unknown).
 */
export function writeStatement(sql: string, dialect?: string): { kind?: WriteKind; problem?: WriteProblem } {
  let kind: WriteKind | undefined;
  for (const syntax of syntaxes(dialect)) {
    const toks = tokensWith(sql, syntax, dialect === "mysql");
    const first = toks[0];
    const k = first?.kind === "word" ? WRITE_FIRST[first.upper] : undefined;
    if (!k) return { problem: { code: "not-write", ...(first ? { word: first.kind === "word" ? first.upper : first.text } : {}) } };
    kind = k;
    if (dialect && WRITE_DIALECTS[k] && !WRITE_DIALECTS[k].includes(dialect)) return { kind, problem: { code: "dialect", word: first!.upper } };
    if (toks.some((t) => t.kind === "char" && t.text === ";")) return { kind, problem: { code: "several" } };
    if (k === "call" || k === "exec") {
      const next = toks[1];
      if (!next || (next.kind !== "word" && next.kind !== "name")) return { kind, problem: { code: "dynamic", word: first!.upper } };
      // EXECUTE AS USER = …: runs what follows as someone else
      if (next.kind === "word" && next.upper === "AS") return { kind, problem: { code: "refused", word: `${first!.upper} AS` } };
    }
    let intoSeen = false;
    let pastTarget = false;
    let where = false;
    let setSeen = false;
    let selectSeen = false;
    for (let i = 1; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.kind !== "word") continue;
      const w = t.upper;
      if (WRITE_REFUSED_NAMES.has(w) || w.startsWith("XP_")) return { kind, problem: { code: "refused", word: t.text } };
      const prev = toks[i - 1]!;
      if (prev.kind === "char" && prev.text === ".") continue;
      if (WRITE_REFUSED.has(w)) return { kind, problem: { code: "refused", word: w } };
      if (STATEMENT_WORDS.has(w)) {
        const before = prev.kind === "word" ? prev.upper : "";
        const ok =
          (k === "merge" && (before === "THEN" || (w === "DELETE" && toks[i + 1]?.upper === "WHERE"))) ||
          (k === "insert" && w === "UPDATE" && (before === "DO" || before === "KEY")) ||
          // a lock on the rows a subquery reads: FOR UPDATE, FOR NO KEY UPDATE
          (w === "UPDATE" && (before === "FOR" || (before === "KEY" && toks[i - 2]?.upper === "NO")));
        if (!ok) return { kind, problem: { code: "late", word: w } };
      }
      if (w === "INTO") {
        if ((k !== "insert" && k !== "merge") || intoSeen || pastTarget) return { kind, problem: { code: "into", word: w } };
        intoSeen = true;
      }
      if (PAST_TARGET.has(w)) pastTarget = true;
      if (w === "WHERE" && t.depth === 0) where = true;
      // SQL Server runs every statement of the text, with or without a `;` between them: a second one may start with
      // SET or SELECT too. Outside parentheses, SET is UPDATE's own (its first SET, or right after UPDATE in a MERGE),
      // and SELECT is an INSERT's (its first, or after UNION, EXCEPT, INTERSECT).
      if (dialect === "mssql" && t.depth === 0) {
        const before = prev.kind === "word" ? prev.upper : "";
        if (TSQL_STATEMENT_WORDS.has(w) && !(w === "FETCH" && (before === "ROWS" || before === "ROW"))) return { kind, problem: { code: "late", word: w } };
        if (w === "SET") {
          if (!(before === "UPDATE" || (k === "update" && !setSeen))) return { kind, problem: { code: "late", word: w } };
          setSeen = true;
        }
        if (w === "SELECT") {
          if (!(k === "insert" && (!selectSeen || ["UNION", "ALL", "EXCEPT", "INTERSECT"].includes(before)))) return { kind, problem: { code: "late", word: w } };
          selectSeen = true;
        }
      }
    }
    if ((k === "update" || k === "delete") && !where) return { kind, problem: { code: "no-where", word: first!.upper } };
  }
  return { kind };
}

/**
 * Whether an INSERT writes exactly one row whatever the data: `INSERT … VALUES (…)` with one row (or `DEFAULT VALUES`,
 * MySQL's `INSERT … SET`), without `ON CONFLICT` / `ON DUPLICATE KEY` (they may change a row instead), `OR …` / `IGNORE`
 * (it may write none) or a SELECT. Its `-- expect:` is then 1 when the file does not say.
 */
export function insertsOneRow(sql: string, dialect?: string): boolean {
  const toks = tokens(sql, dialect).filter((t) => t.depth === 0);
  let values = -1;
  let set = false;
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "word") continue;
    if (["SELECT", "WITH", "ON", "OR", "IGNORE", "EXEC", "EXECUTE"].includes(t.upper)) return false;
    if (t.upper === "VALUES" && values < 0) values = i;
    if (t.upper === "SET" && values < 0) set = true;
  }
  if (values < 0) return set;
  // after VALUES: one (…) and no comma between rows (`DEFAULT VALUES`: none), up to RETURNING's columns
  const returning = toks.findIndex((t, j) => j > values && t.kind === "word" && t.upper === "RETURNING");
  const rest = toks.slice(values + 1, returning < 0 ? undefined : returning);
  return rest.filter((t) => t.kind === "char" && t.text === "(").length <= 1 && !rest.some((t) => t.kind === "char" && t.text === ",");
}
