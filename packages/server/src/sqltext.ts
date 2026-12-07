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
  /** SQL Server: `1e` and `1e+` are whole numbers (a float without exponent digits), so `1eSET` is 1e and SET. */
  tsqlNumbers: boolean;
  /** Oracle: `1f` and `1d` are numbers (BINARY_FLOAT, BINARY_DOUBLE), so `1fFOR` is 1f and FOR. */
  numberSuffix: boolean;
}

const PLAIN: Syntax = { backslash: false, mysqlComments: false, brackets: false, dollar: false, qQuote: false, nested: false, tsqlNumbers: false, numberSuffix: false };

/**
 * The ways the dialect's statements are read: the first splits the file, all of them are checked.
 * PostgreSQL's E'...' strings and MySQL's NO_BACKSLASH_ESCAPES mode read backslashes the other way,
 * so both readings must find nothing that writes. Unknown dialects are checked every way.
 */
function syntaxes(dialect?: string): Syntax[] {
  switch (dialect) {
    case "mssql":
      return [{ ...PLAIN, brackets: true, nested: true, tsqlNumbers: true }];
    case "sqlite":
      return [{ ...PLAIN, brackets: true }];
    case "oracle":
      return [{ ...PLAIN, qQuote: true, numberSuffix: true }];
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
        { ...PLAIN, brackets: true, nested: true, tsqlNumbers: true },
        { ...PLAIN, dollar: true, nested: true },
        { ...PLAIN, qQuote: true, numberSuffix: true },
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

/**
 * Spaces between words: JavaScript's `\s`, and the two more that SQL Server reads as a space, U+0085 (NEXT LINE) and
 * U+200B (ZERO WIDTH SPACE).
 */
const SPACE = /[\s\u0085\u200b]/;
/**
 * Letters, digits and _ $ # @ continue a name, and so do non-ASCII characters other than spaces and currency signs
 * (受注番号). SQL Server reads `¥1` and `€1` as money, and `¥SET` as money and SET: checked on SQL Server 2022 for every
 * character of the BMP, these are the only non-ASCII characters after which it reads a word that follows as its own.
 */
export const isNameChar = (c: string | undefined) => c !== undefined && (/[A-Za-z0-9_$#@]/.test(c) || (c > "\x7f" && !/[\s\u0085\u200b\p{Sc}]/u.test(c)));
/** isNameChar without # and @: PostgreSQL's operators, and MySQL's comment and variables (`a#b` is a and a comment). */
const isPlainNameChar = (c: string | undefined) => c !== undefined && c !== "#" && c !== "@" && isNameChar(c);
/** What continues a name in this way of reading. */
const nameCharIn = (syntax: Syntax) => (syntax.dollar || syntax.mysqlComments ? isPlainNameChar : isNameChar);
/** What starts a name: what continues one, but not a digit (a number) or `$` (SQL Server: `$1` is money). */
const startsName = (c: string, nameChar: (c: string | undefined) => boolean) => nameChar(c) && !/[0-9$]/.test(c);

const NUMBER = /(?:0[xX][0-9A-Fa-f]*|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)/y;
const TSQL_NUMBER = /(?:0[xX][0-9A-Fa-f]*|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]*)?)/y;
const SUFFIXED_NUMBER = /(?:0[xX][0-9A-Fa-f]*|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[fFdD]?)/y;

/**
 * When a number starts at i: the index after it ends, as the database reads it. Otherwise i. A word may follow right
 * after a number: `1DROP` is 1 and DROP, `1e1SELECT` is 1e1 and SELECT, `0xTRUNCATE` is 0x and TRUNCATE.
 */
function numberEnd(src: string, i: number, syntax: Syntax): number {
  const c = src[i];
  if (!(c !== undefined && c >= "0" && c <= "9") && !(c === "." && /[0-9]/.test(src[i + 1] ?? ""))) return i;
  const re = syntax.tsqlNumbers ? TSQL_NUMBER : syntax.numberSuffix ? SUFFIXED_NUMBER : NUMBER;
  re.lastIndex = i;
  return re.exec(src) ? re.lastIndex : i;
}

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
  // the dot that ends a number (`1.`): a word after it is not a name after a dot
  let numberDot = -1;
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
    const number = numberEnd(sql, i, syntax);
    if (number > i) {
      if (sql[number - 1] === ".") numberDot = number - 1;
      i = number;
      continue;
    }
    if (startsName(sql[i]!, nameChar)) {
      // the whole name (受注DROP is one name), and the word it starts with
      let end = i + 1;
      while (end < sql.length && nameChar(sql[end])) end++;
      const word = wordAt.exec(sql.slice(i, end))?.[0];
      if (word) {
        const upper = word.toUpperCase();
        // a name right after a dot is a column or table name (o.update_date), not a keyword; seq.NEXTVAL still counts
        const from = Math.max(0, i - 8);
        const dot = /\.\s*$/.exec(sql.slice(from, i));
        if (!dot || from + dot.index === numberDot || upper === "NEXTVAL") words.push(upper);
      }
      i = end;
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
    if (SPACE.test(c)) {
      i++;
      continue;
    }
    // N'…' (SQL Server, Oracle's national strings) and E'…' (PostgreSQL) are strings, not a word and a string
    const prefixed = /[NnEeXxBb]/.test(c) && sql[i + 1] === "'";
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
    // a number as the database reads it: a word may follow right after it (`1DROP`)
    const number = numberEnd(sql, i, syntax);
    if (number > i) {
      push("number", i, number);
      i = number;
      continue;
    }
    // a word: letters, digits and _ $ # @ (PostgreSQL, MySQL: not # @), and non-ASCII characters other than spaces and
    // currency signs (受注番号; not U+3000)
    if (startsName(c, nameChar)) {
      let end = i + 1;
      while (end < sql.length && nameChar(sql[end])) end++;
      push("word", i, end);
      i = end;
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
/**
 * Names refused after a dot and in quotes too (`master.dbo.xp_cmdshell`, `[sp_executesql]`): they run SQL from text,
 * change the server's settings or jobs, or reach outside the database. `XP_`, `SP_OA`, `SP_MSFOREACH` and `SP_CURSOR`
 * start more of them.
 */
const WRITE_REFUSED_NAMES = new Set([
  "SP_EXECUTESQL", "SP_EXECUTE", "SP_PREPARE", "SP_PREPEXEC", "SP_PREPEXECRPC", "SP_UNPREPARE", "SP_CONFIGURE", "SP_START_JOB",
  "SP_ADDEXTENDEDPROC", "SP_ADDLINKEDSERVER", "SP_ADDLINKEDSRVLOGIN", "SP_SERVEROPTION", "SP_SETAPPROLE", "OPENROWSET",
  "OPENDATASOURCE", "OPENQUERY",
]);
const isRefusedName = (upper: string) => WRITE_REFUSED_NAMES.has(upper) || /^(XP_|SP_OA|SP_MSFOREACH|SP_CURSOR)/.test(upper);
/** A quoted name's text without its quotes (`[a]]b]` is a]b). */
const unquoted = (t: Token) => t.text.slice(1, -1).replaceAll(t.text[t.text.length - 1]! + t.text[t.text.length - 1]!, t.text[t.text.length - 1]!);
/** Words that start a statement: past the first word, only where the first one's own syntax has them. */
const STATEMENT_WORDS = new Set(["INSERT", "UPDATE", "DELETE", "MERGE", "CALL", "EXEC", "EXECUTE"]);
/**
 * SQL Server: words that start a statement of their own (T-SQL needs no `;` between statements), refused past the first
 * word outside parentheses. `FETCH` after `OFFSET … ROWS` is not one.
 */
const TSQL_STATEMENT_WORDS = new Set([
  "IF", "WHILE", "WAITFOR", "PRINT", "RAISERROR", "GOTO", "RETURN", "BREAK", "CONTINUE", "REVERT", "OPEN", "FETCH", "CLOSE",
  "DEALLOCATE", "CHECKPOINT", "READTEXT", "WRITETEXT", "UPDATETEXT", "BULK", "TRIGGER", "SAVE", "TRAN", "TRANSACTION", "ADD",
]);
/**
 * SQL Server: statements that start with a word a column may be named (not reserved): a statement unless the word before
 * is one a name follows (`SET send = 1`, `WHERE receive = 0`). END, GET and MOVE start one before CONVERSATION.
 */
const TSQL_UNRESERVED_STATEMENT_WORDS = new Set(["SEND", "RECEIVE"]);
const NAME_FOLLOWS = new Set([
  "SET", "WHERE", "AND", "OR", "NOT", "ON", "BY", "SELECT", "DISTINCT", "WHEN", "THEN", "ELSE", "CASE", "AS", "FROM", "JOIN",
  "INTO", "UPDATE", "USING", "OUTPUT", "EXEC", "EXECUTE", "HAVING",
]);
/**
 * SQL Server: what may end a statement right before a `(`, so that `(SELECT …)` after it is a statement of its own
 * (`… WHERE id = 1 (SELECT …)`). After any other word, `(` is a function's (`ISNULL((SELECT …), 0)`); after `=`, `IN` or
 * `,` it is a subquery. Checked on SQL Server 2022.
 */
const TSQL_ENDS_BEFORE_PAREN = new Set([
  "NULL", "END", "DEFAULT", "CURRENT_TIMESTAMP", "CURRENT_USER", "SESSION_USER", "SYSTEM_USER", "USER", "IDENTITYCOL", "ROWGUIDCOL",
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
    let valuesSeen = false;
    for (let i = 1; i < toks.length; i++) {
      const t = toks[i]!;
      if (t.kind === "name" && isRefusedName(unquoted(t).toUpperCase())) return { kind, problem: { code: "refused", word: t.text } };
      // SQL Server: `(SELECT …)` where a statement may end before it is a statement of its own
      if (dialect === "mssql" && t.depth === 0 && t.kind === "char" && t.text === "(") {
        let inner = i + 1;
        while (toks[inner]?.kind === "char" && toks[inner]!.text === "(") inner++;
        if (toks[inner]?.kind === "word" && toks[inner]!.upper === "SELECT") {
          const prev = toks[i - 1]!;
          const before = toks[i - 2];
          // INSERT INTO t (a, b) (SELECT …): the INSERT's own rows
          const own = k === "insert" && !selectSeen && !valuesSeen && prev.kind === "char" && prev.text === ")";
          const ends =
            prev.kind === "number" || prev.kind === "string" || prev.kind === "param" || prev.kind === "name" ||
            (prev.kind === "char" && (prev.text === ")" || (prev.text === "*" && before?.text === "."))) ||
            (prev.kind === "word" &&
              (TSQL_ENDS_BEFORE_PAREN.has(prev.upper) || prev.upper.startsWith("@") || before?.text === "$" ||
                (prev.upper === "VALUES" && before?.kind === "word" && before.upper === "DEFAULT") ||
                (before?.kind === "word" && (before.upper === "COLLATE" || before.upper === "FOR"))));
          if (own) selectSeen = true;
          else if (ends) return { kind, problem: { code: "late", word: "(SELECT" } };
        }
      }
      if (t.kind !== "word") continue;
      const w = t.upper;
      if (isRefusedName(w)) return { kind, problem: { code: "refused", word: t.text } };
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
        const next = toks[i + 1]?.kind === "word" ? toks[i + 1]!.upper : "";
        if (TSQL_STATEMENT_WORDS.has(w) && !(w === "FETCH" && (before === "ROWS" || before === "ROW"))) return { kind, problem: { code: "late", word: w } };
        if (TSQL_UNRESERVED_STATEMENT_WORDS.has(w) && !(prev.kind === "char" && prev.text !== ")") && !NAME_FOLLOWS.has(before)) return { kind, problem: { code: "late", word: w } };
        if ((w === "END" || w === "GET" || w === "MOVE") && next === "CONVERSATION") return { kind, problem: { code: "late", word: `${w} CONVERSATION` } };
        if (w === "SET") {
          if (!(before === "UPDATE" || (k === "update" && !setSeen))) return { kind, problem: { code: "late", word: w } };
          setSeen = true;
        }
        if (w === "VALUES") valuesSeen = true;
        // an INSERT's own SELECT: its first (not after VALUES: INSERT … VALUES (…) SELECT … is two statements), or after UNION …
        if (w === "SELECT") {
          if (!(k === "insert" && ((!selectSeen && !valuesSeen) || ["UNION", "ALL", "EXCEPT", "INTERSECT"].includes(before)))) return { kind, problem: { code: "late", word: w } };
          selectSeen = true;
        }
      }
    }
    if ((k === "update" || k === "delete") && !where) return { kind, problem: { code: "no-where", word: first!.upper } };
  }
  return { kind };
}

/** Words between an action's first word and the table it names, in every database. */
const BEFORE_TARGET = new Set(["INTO", "FROM"]);
/** Words between them in one database (any of them when it is not known): MySQL's modifiers, PostgreSQL's ONLY. */
const TARGET_MODIFIERS: Record<string, string[]> = { mysql: ["LOW_PRIORITY", "DELAYED", "HIGH_PRIORITY", "QUICK", "IGNORE"], postgres: ["ONLY"] };
const ANY_MODIFIER = new Set(Object.values(TARGET_MODIFIERS).flat());
/** SQLite's `INSERT OR REPLACE`, `UPDATE OR IGNORE`… */
const CONFLICT_WORDS = new Set(["ROLLBACK", "ABORT", "REPLACE", "FAIL", "IGNORE"]);
/** Words that start a clause, so they are not a table's name or a name given to it. */
const CLAUSE_WORDS = new Set([
  "SET", "WHERE", "VALUES", "USING", "AS", "SELECT", "DEFAULT", "FROM", "INTO", "ON", "OUTPUT", "WITH", "OPTION", "ORDER",
  "LIMIT", "GROUP", "RETURNING", "WHEN", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "NATURAL",
  "STRAIGHT_JOIN", "APPLY", "PARTITION", "TABLESAMPLE",
]);
const JOIN_WORDS = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "NATURAL", "STRAIGHT_JOIN", "APPLY"]);

/**
 * What an action's statement writes to, as written (`schedules`, `dbo.schedules`, `"Sales"."Orders"`): the table of
 * an INSERT, UPDATE, DELETE or MERGE, or the procedure a CALL or EXEC runs. For the admin console. SQL Server's
 * `UPDATE o SET … FROM dbo.orders o` and `DELETE o FROM dbo.orders o …` give the table the FROM names (`dbo.orders`);
 * MySQL's `DELETE a, b FROM …` gives both (`a, b`). Undefined when the statement does not say it (MySQL's
 * `UPDATE a JOIN b … SET`, which writes the tables its SET names). Unknown dialects are read every way, the first name
 * found wins.
 */
export function writeTarget(sql: string, dialect?: string): string | undefined {
  for (const syntax of syntaxes(dialect)) {
    const target = targetIn(tokensWith(sql, syntax, dialect === "mysql"), dialect);
    if (target) return target;
  }
  return undefined;
}

function targetIn(toks: Token[], dialect: string | undefined): string | undefined {
  const first = toks[0];
  const kind = first?.kind === "word" ? WRITE_FIRST[first.upper] : undefined;
  if (!kind) return undefined;
  const word = (i: number) => (toks[i]?.kind === "word" ? toks[i]!.upper : "");
  const isName = (i: number) => toks[i]?.kind === "name" || (toks[i]?.kind === "word" && !CLAUSE_WORDS.has(toks[i]!.upper));
  const modifiers = dialect ? new Set(TARGET_MODIFIERS[dialect] ?? []) : ANY_MODIFIER;
  let i = 1;
  for (;;) {
    const w = word(i);
    if (BEFORE_TARGET.has(w) && (kind === "insert" || kind === "merge" || kind === "delete")) i++;
    // a modifier, when a name (or another word before it) follows: `DELETE FROM quick WHERE …` writes the table quick
    else if (modifiers.has(w) && (isName(i + 1) || BEFORE_TARGET.has(word(i + 1)))) i++;
    else if (w === "OR" && (kind === "insert" || kind === "update") && CONFLICT_WORDS.has(word(i + 1))) i += 2;
    // SQL Server's TOP (n) [PERCENT]
    else if (w === "TOP" && toks[i + 1]?.text === "(") {
      const depth = toks[i + 1]!.depth;
      i += 2;
      while (toks[i] && !(toks[i]!.text === ")" && toks[i]!.depth === depth)) i++;
      i++;
      if (word(i) === "PERCENT") i++;
    }
    // EXEC @result = procedure
    else if (kind === "exec" && toks[i]?.text.startsWith("@") && toks[i + 1]?.text === "=") i += 2;
    else break;
  }
  const names: string[] = [];
  for (;;) {
    const name = dottedName(toks, i, isName);
    if (!name) return undefined;
    names.push(name.text);
    i = name.next;
    if (kind !== "delete" || toks[i]?.text !== ",") break;
    i++;
  }
  if (kind !== "update" && kind !== "delete") return names[0];
  if (kind === "update" && (toks[i]?.text === "," || JOIN_WORDS.has(word(i)) || (isName(i) && JOIN_WORDS.has(word(i + 1))))) return undefined;
  // the names a FROM (or MySQL's USING) gives its tables: SQL Server's UPDATE … FROM, DELETE … FROM, MySQL's DELETE … USING
  const from = toks.findIndex((t, j) => j >= i && t.depth === 0 && t.kind === "word" && (t.upper === "FROM" || (kind === "delete" && t.upper === "USING")));
  if (from < 0) return names.join(", ");
  const tables = tablesOf(toks, from + 1, isName);
  return names.map((n) => tables.get(bare(n)) ?? n).join(", ");
}

/** The name at `i` (`t`, `dbo.t`, `db..t`, `[a].[b]`) and the place after it. */
function dottedName(toks: Token[], i: number, isName: (i: number) => boolean): { text: string; next: number } | undefined {
  if (!isName(i)) return undefined;
  let text = toks[i]!.text;
  i++;
  while (toks[i]?.text === ".") {
    let dots = "";
    while (toks[i]?.text === ".") {
      dots += ".";
      i++;
    }
    if (!(toks[i]?.kind === "word" || toks[i]?.kind === "name")) return undefined;
    text += dots + toks[i]!.text;
    i++;
  }
  return { text, next: i };
}

/** A name without its quotes, in capitals, for comparing (`[o]`, `"o"` and `o` are one). */
function bare(name: string): string {
  const last = name.split(".").pop()!;
  return (/^[[`"]/.test(last) ? last.slice(1, -1) : last).toUpperCase();
}

/** The tables a FROM lists (from `i`), by the name each is given (`dbo.orders o`: O → dbo.orders) and its own. */
function tablesOf(toks: Token[], i: number, isName: (i: number) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  const ends = new Set(["WHERE", "OPTION", "ORDER", "LIMIT", "GROUP", "RETURNING", "OUTPUT", "SET", "WINDOW", "HAVING"]);
  let start = true;
  for (; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.depth !== 0) continue;
    if (t.kind === "word" && ends.has(t.upper)) break;
    if (t.text === "," || (t.kind === "word" && t.upper === "JOIN") || (t.kind === "word" && t.upper === "APPLY")) {
      start = true;
      continue;
    }
    if (!start) continue;
    start = false;
    const name = dottedName(toks, i, isName);
    if (!name) continue;
    let j = name.next;
    if (toks[j]?.kind === "word" && toks[j]!.upper === "AS") j++;
    if (!out.has(bare(name.text))) out.set(bare(name.text), name.text);
    if (isName(j)) out.set(bare(toks[j]!.text), name.text);
    i = j - 1;
  }
  return out;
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
