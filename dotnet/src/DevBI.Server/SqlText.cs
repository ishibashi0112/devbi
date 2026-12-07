// Reading SQL Server text without running it: where quotes and comments are, whether a statement only reads, and
// its :name parameters. A port of packages/server/src/sqltext.ts with SQL Server's rules ([brackets], no
// backslash escapes); the same cases are checked against both (packages/server/test/fixtures/sqlserver-cases.json).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace DevBI.Server
{
    /// <summary>One statement of a SQL file.</summary>
    public sealed class SqlStatement
    {
        public SqlStatement(string sql, string title, int line)
        {
            Sql = sql;
            Title = title;
            Line = line;
        }

        /// <summary>The statement as it is sent: without the comments above it and without its terminator.</summary>
        public string Sql { get; }

        /// <summary>The comment lines right above it, without <c>--</c> / <c>/* */</c>.</summary>
        public string Title { get; }

        /// <summary>Line in the file where the statement starts (1-based).</summary>
        public int Line { get; }
    }

    /// <summary>
    /// Why a statement is not run: <c>not-select</c>, <c>several</c>, <c>writes</c>, <c>locks</c> or <c>sequence</c>
    /// (a dataset), or why it may not be an action (<see cref="SqlText.WriteStatement"/>).
    /// </summary>
    public sealed class SqlProblem
    {
        public SqlProblem(string code, string? word)
        {
            Code = code;
            Word = word;
        }

        public string Code { get; }

        /// <summary>The statement's first word (not-select, not-write), or the word that writes or locks.</summary>
        public string? Word { get; }
    }

    /// <summary>A <c>:name</c> parameter in the SQL text.</summary>
    public sealed class SqlParameterPlace
    {
        public SqlParameterPlace(string name, int start, int end)
        {
            Name = name;
            Start = start;
            End = end;
        }

        public string Name { get; }
        public int Start { get; }
        public int End { get; }
    }

    public static class SqlText
    {
        /// <summary>The characters JavaScript's <c>\s</c> matches (so both versions read the same text the same way).</summary>
        internal const string Space = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

        internal static bool IsSpace(char c) =>
            c == '\t' || c == '\n' || c == '\v' || c == '\f' || c == '\r' || c == ' ' || c == '\u00a0' || c == '\u1680' ||
            (c >= '\u2000' && c <= '\u200a') || c == '\u2028' || c == '\u2029' || c == '\u202f' || c == '\u205f' || c == '\u3000' || c == '\ufeff';

        /// <summary>JavaScript's <c>trim()</c>.</summary>
        internal static string Trim(string s)
        {
            int start = 0, end = s.Length;
            while (start < end && IsSpace(s[start])) start++;
            while (end > start && IsSpace(s[end - 1])) end--;
            return s.Substring(start, end - start);
        }

        private static readonly Regex Separator = new Regex($"^[{Space}]*(go([{Space}]+[0-9]+)?|/)[{Space}]*\\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        /// <summary>
        /// Statements end at a <c>;</c>, at a line holding only <c>GO</c> (SQL Server's tools) or only <c>/</c>, outside quotes and comments.
        /// </summary>
        public static List<SqlStatement> SplitStatements(string text)
        {
            var output = new List<SqlStatement>();
            var src = (text.Length > 0 && text[0] == '\ufeff' ? text.Substring(1) : text).Replace("\r\n", "\n").Replace('\r', '\n');
            var comments = new List<string>();
            int start = -1, line = 1, startLine = 1;
            bool lineHasContent = false;

            void Finish(int end)
            {
                if (start >= 0)
                {
                    var sql = Trim(src.Substring(start, end - start));
                    if (sql.Length > 0) output.Add(new SqlStatement(sql, Trim(string.Join("\n", comments)), startLine));
                }
                comments = new List<string>();
                start = -1;
            }

            // The end of the line starting at i when it holds only GO (optionally a count) or only "/", otherwise -1.
            int SeparatorEnd(int i)
            {
                var nl = src.IndexOf('\n', i);
                var end = nl < 0 ? src.Length : nl;
                return Separator.IsMatch(src.Substring(i, end - i)) ? end : -1;
            }

            int i = 0;
            bool atLineStart = true;
            while (i < src.Length)
            {
                var c = src[i];
                if (atLineStart)
                {
                    atLineStart = false;
                    var end = SeparatorEnd(i);
                    if (end >= 0)
                    {
                        Finish(i);
                        i = end;
                        continue;
                    }
                }
                if (c == '\n')
                {
                    // a blank line between comments and a statement: those comments are not its title
                    if (!lineHasContent && start < 0) comments = new List<string>();
                    line++;
                    atLineStart = true;
                    lineHasContent = false;
                    i++;
                    continue;
                }
                if (IsSpace(c))
                {
                    i++;
                    continue;
                }
                lineHasContent = true;
                var comment = CommentEnd(src, i);
                if (comment > i)
                {
                    var bodyStart = i + 2;
                    var bodyEnd = src[i + 1] == '*' && comment - 2 >= 0 && string.CompareOrdinal(src, comment - 2, "*/", 0, 2) == 0 ? comment - 2 : comment;
                    var body = bodyEnd > bodyStart ? src.Substring(bodyStart, bodyEnd - bodyStart) : "";
                    // comments before the statement's first word are its title; inside it, they stay part of it
                    if (start < 0) comments.AddRange(body.Split('\n').Select(l => Trim(StripCommentLead(l))));
                    line += body.Count(ch => ch == '\n');
                    i = comment;
                    continue;
                }
                if (c == ';')
                {
                    Finish(i);
                    i++;
                    continue;
                }
                if (start < 0)
                {
                    start = i;
                    startLine = line;
                }
                var close = QuoteEnd(src, i);
                if (close > i)
                {
                    line += src.Substring(i, close - i).Count(ch => ch == '\n');
                    i = close;
                    continue;
                }
                i++;
            }
            Finish(src.Length);
            return output;
        }

        /// <summary>JavaScript's <c>l.replace(/^\s*\*?\s?/, "")</c>: the spaces and the <c>*</c> that start a line of a block comment.</summary>
        private static string StripCommentLead(string l)
        {
            int k = 0;
            while (k < l.Length && IsSpace(l[k])) k++;
            if (k < l.Length && l[k] == '*') k++;
            if (k < l.Length && IsSpace(l[k])) k++;
            return l.Substring(k);
        }

        /// <summary>When a comment starts at i: the index after it ends (or the end of the text). Otherwise i.</summary>
        private static int CommentEnd(string src, int i)
        {
            if (i + 1 < src.Length && src[i] == '-' && src[i + 1] == '-')
            {
                var end = src.IndexOf('\n', i);
                return end < 0 ? src.Length : end;
            }
            if (i + 1 < src.Length && src[i] == '/' && src[i + 1] == '*')
            {
                // SQL Server nests comments: /* /* */ */ is one comment, and the outer one ends at its own */
                var depth = 1;
                var j = i + 2;
                while (j < src.Length)
                {
                    if (src[j] == '*' && j + 1 < src.Length && src[j + 1] == '/')
                    {
                        j += 2;
                        if (--depth == 0) return j;
                    }
                    else if (src[j] == '/' && j + 1 < src.Length && src[j + 1] == '*')
                    {
                        j += 2;
                        depth++;
                    }
                    else j++;
                }
                return src.Length;
            }
            return i;
        }

        /// <summary>
        /// Letters, digits and _ $ # @ continue a name, and so do non-ASCII characters other than spaces and currency signs
        /// (受注番号). SQL Server also reads U+0085 and U+200B as spaces, and <c>¥1</c> as money (<c>¥SET</c> is money and SET).
        /// </summary>
        internal static bool IsNameChar(string s, int i)
        {
            if (i < 0 || i >= s.Length) return false;
            var c = s[i];
            return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '$' || c == '#' || c == '@' ||
                (c > '\x7f' && !IsWordSpace(c) && CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.CurrencySymbol);
        }

        /// <summary>A space between words: <see cref="IsSpace"/>, U+0085 (NEXT LINE) and U+200B (ZERO WIDTH SPACE).</summary>
        private static bool IsWordSpace(char c) => IsSpace(c) || c == '\u0085' || c == '\u200b';

        /// <summary>What starts a name: what continues one, but not a digit (a number) or <c>$</c> (<c>$1</c> is money).</summary>
        private static bool StartsName(string s, int i) => IsNameChar(s, i) && !(s[i] >= '0' && s[i] <= '9') && s[i] != '$';

        /// <summary>When a quote starts at i ('…', "…", `…`, […]): the index after it ends (or the end of the text). Otherwise i.</summary>
        private static int QuoteEnd(string src, int i)
        {
            var c = src[i];
            if (c != '\'' && c != '"' && c != '`' && c != '[') return i;
            var end = c == '[' ? ']' : c;
            var j = i + 1;
            while (j < src.Length)
            {
                if (src[j] == end)
                {
                    // a doubled quote is an escaped quote
                    if (j + 1 < src.Length && src[j + 1] == end)
                    {
                        j += 2;
                        continue;
                    }
                    return j + 1;
                }
                j++;
            }
            return src.Length;
        }

        private static readonly Regex AfterDot = new Regex($"\\.[{Space}]*\\z", RegexOptions.CultureInvariant);

        /// <summary>The statement's words outside quotes and comments, in upper case, in order, and whether a <c>;</c> is among them.</summary>
        private static List<string> Scan(string sql, out bool semicolon)
        {
            var words = new List<string>();
            semicolon = false;
            // the dot that ends a number (1.): a word after it is not a name after a dot
            var numberDot = -1;
            int i = 0;
            while (i < sql.Length)
            {
                var comment = CommentEnd(sql, i);
                if (comment > i)
                {
                    i = comment;
                    continue;
                }
                var close = QuoteEnd(sql, i);
                if (close > i)
                {
                    i = close;
                    continue;
                }
                if (sql[i] == ';') semicolon = true;
                var number = NumberLength(sql, i);
                if (number > 0)
                {
                    if (sql[i + number - 1] == '.') numberDot = i + number - 1;
                    i += number;
                    continue;
                }
                if (StartsName(sql, i))
                {
                    // the whole name (受注DROP is one name), and the word it starts with
                    var end = i + 1;
                    while (end < sql.Length && IsNameChar(sql, end)) end++;
                    var length = WordLength(sql, i, end);
                    if (length > 0)
                    {
                        var upper = sql.Substring(i, length).ToUpperInvariant();
                        // a name right after a dot is a column or table name (o.update_date), not a keyword; seq.NEXTVAL still counts
                        var from = Math.Max(0, i - 8);
                        var dot = AfterDot.Match(sql.Substring(from, i - from));
                        if (!dot.Success || from + dot.Index == numberDot || upper == "NEXTVAL") words.Add(upper);
                    }
                    i = end;
                    continue;
                }
                i++;
            }
            return words;
        }

        /// <summary>JavaScript's <c>/^[A-Za-z_][A-Za-z0-9_$#@]*/</c> on the characters from i to end: the length of the word at i, or 0.</summary>
        private static int WordLength(string s, int i, int end)
        {
            bool Ascii(char c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
            if (!(Ascii(s[i]) || s[i] == '_')) return 0;
            var j = i + 1;
            while (j < end && (Ascii(s[j]) || (s[j] >= '0' && s[j] <= '9') || s[j] == '_' || s[j] == '$' || s[j] == '#' || s[j] == '@')) j++;
            return j - i;
        }

        /// <summary>Words that write, lock, run code, or reach outside the database.</summary>
        private static readonly HashSet<string> Refused = new HashSet<string>(StringComparer.Ordinal)
        {
            "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "TRUNCATE", "CREATE", "ALTER", "DROP", "RENAME",
            "GRANT", "REVOKE", "DENY", "EXEC", "EXECUTE", "CALL", "INTO", "DECLARE", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT",
            "FUNCTION", "PROCEDURE", "PRAGMA", "LOCK", "UNLOCK", "USE", "SET", "SETUSER", "SHUTDOWN", "KILL", "RECONFIGURE",
            "BACKUP", "RESTORE", "DUMP", "DBCC", "VACUUM", "ATTACH", "DETACH", "WRITETEXT", "UPDATETEXT", "SEND", "RECEIVE",
            "CONVERSATION", "NEXTVAL", "SETVAL", "OPENROWSET", "OPENDATASOURCE", "OPENQUERY", "OPENXML",
            // SQL Server's table hints that hold locks until the transaction ends
            "UPDLOCK", "XLOCK", "HOLDLOCK", "TABLOCKX",
        };

        /// <summary>
        /// Why the statement may not run, or null when it only reads: it must start with SELECT or WITH and contain none of
        /// the words that write (INSERT, UPDATE, SELECT … INTO, FOR UPDATE …). Strict on purpose: a column named like one of
        /// those words must be quoted. The database user should still be granted SELECT only: this is the first guard, not the last.
        /// </summary>
        public static SqlProblem? ReadOnlyProblem(string sql)
        {
            var w = Scan(sql, out var semicolon);
            var first = w.Count > 0 ? w[0] : null;
            if (first != "SELECT" && first != "WITH") return new SqlProblem("not-select", first);
            // a ; left after splitting means the database may read a second statement where the split saw a quote
            if (semicolon) return new SqlProblem("several", null);
            for (int i = 0; i < w.Count; i++)
            {
                var word = w[i];
                var next = i + 1 < w.Count ? w[i + 1] : null;
                if (Refused.Contains(word)) return new SqlProblem("writes", word);
                // FOR SHARE / FOR KEY SHARE / FOR NO KEY UPDATE lock rows (FOR UPDATE is refused above)
                if (word == "FOR" && (next == "SHARE" || next == "KEY" || next == "NO")) return new SqlProblem("locks", "FOR " + next);
                if (word == "NEXT" && next == "VALUE") return new SqlProblem("sequence", "NEXT VALUE FOR");
            }
            return null;
        }

        /// <summary>
        /// The <c>:name</c> parameters outside quotes and comments, in order (a name may appear more than once). Not
        /// <c>::</c> (<c>geography::Point</c>), not <c>:=</c>, and not a colon right after a name. <c>:user.region</c> is
        /// one name with its dot (<c>user.region</c>, the signed-in user's value: row-level security).
        /// </summary>
        public static List<SqlParameterPlace> Parameters(string sql)
        {
            var output = new List<SqlParameterPlace>();
            int i = 0;
            while (i < sql.Length)
            {
                var comment = CommentEnd(sql, i);
                if (comment > i)
                {
                    i = comment;
                    continue;
                }
                var close = QuoteEnd(sql, i);
                if (close > i)
                {
                    i = close;
                    continue;
                }
                if (sql[i] == ':')
                {
                    if ((i + 1 < sql.Length && sql[i + 1] == ':') || (i > 0 && sql[i - 1] == ':'))
                    {
                        i += 2;
                        continue;
                    }
                    var length = ParameterNameLength(sql, i + 1);
                    if (length > 0 && !IsNameChar(sql, i - 1))
                    {
                        // :user.region as one name with its dot: `user` in ASCII letters only (docs/design/row-level-security.md 10 章の 4)
                        if (length == 4 && Access.IsUserWord(sql, i + 1) && i + 5 < sql.Length && sql[i + 5] == '.')
                        {
                            var attr = ParameterNameLength(sql, i + 6);
                            if (attr > 0) length += 1 + attr;
                        }
                        output.Add(new SqlParameterPlace(sql.Substring(i + 1, length), i, i + 1 + length));
                        i += 1 + length;
                        continue;
                    }
                }
                i++;
            }
            return output;
        }

        /// <summary>
        /// The statement's pieces in order, outside comments: words, quoted names (<c>[x]</c>, <c>"x"</c>, <c>`x`</c>),
        /// strings (<c>N'…'</c> too), numbers, <c>:name</c> parameters and single characters, each with how many
        /// parentheses it is inside. packages/server/src/sqltext.ts <c>tokens()</c> with SQL Server's rules.
        /// </summary>
        internal static List<SqlToken> Tokens(string sql)
        {
            var output = new List<SqlToken>();
            int depth = 0, i = 0;
            void Push(SqlTokenKind kind, int start, int end, int d) => output.Add(new SqlToken(kind, sql.Substring(start, end - start), start, end, d));
            while (i < sql.Length)
            {
                var comment = CommentEnd(sql, i);
                if (comment > i)
                {
                    i = comment;
                    continue;
                }
                var c = sql[i];
                if (IsWordSpace(c))
                {
                    i++;
                    continue;
                }
                // N'…' (national strings) are strings, not a word and a string
                var prefixed = "NnEeXxBb".IndexOf(c) >= 0 && i + 1 < sql.Length && sql[i + 1] == '\'';
                var from = prefixed ? i + 1 : i;
                var close = QuoteEnd(sql, from);
                if (close > from)
                {
                    var q = sql[from];
                    Push(q == '`' || q == '[' || q == '"' ? SqlTokenKind.Name : SqlTokenKind.String, i, close, depth);
                    i = close;
                    continue;
                }
                // a parameter as Parameters() reads it
                if (c == ':' && !(i + 1 < sql.Length && sql[i + 1] == ':') && !(i > 0 && sql[i - 1] == ':') && !IsNameChar(sql, i - 1))
                {
                    var length = ParameterNameLength(sql, i + 1);
                    if (length > 0)
                    {
                        if (length == 4 && Access.IsUserWord(sql, i + 1) && i + 5 < sql.Length && sql[i + 5] == '.')
                        {
                            var attr = ParameterNameLength(sql, i + 6);
                            if (attr > 0) length += 1 + attr;
                        }
                        Push(SqlTokenKind.Param, i, i + 1 + length, depth);
                        i += 1 + length;
                        continue;
                    }
                }
                // a number as SQL Server reads it: a word may follow right after it (1DROP)
                var number = NumberLength(sql, i);
                if (number > 0)
                {
                    Push(SqlTokenKind.Number, i, i + number, depth);
                    i += number;
                    continue;
                }
                if (StartsName(sql, i))
                {
                    var end = i + 1;
                    while (end < sql.Length && IsNameChar(sql, end)) end++;
                    Push(SqlTokenKind.Word, i, end, depth);
                    i = end;
                    continue;
                }
                if (c == '(')
                {
                    Push(SqlTokenKind.Char, i, i + 1, depth);
                    depth++;
                }
                else if (c == ')')
                {
                    depth = Math.Max(0, depth - 1);
                    Push(SqlTokenKind.Char, i, i + 1, depth);
                }
                else Push(SqlTokenKind.Char, i, i + 1, depth);
                i++;
            }
            return output;
        }

        /// <summary>What an action's statement does, by its first word: one of <c>insert</c>, <c>update</c>, <c>delete</c>, <c>merge</c>, <c>call</c>, <c>exec</c>.</summary>
        private static readonly Dictionary<string, string> WriteFirst = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["INSERT"] = "insert", ["UPDATE"] = "update", ["DELETE"] = "delete", ["MERGE"] = "merge", ["CALL"] = "call", ["EXEC"] = "exec", ["EXECUTE"] = "exec",
        };

        /// <summary>Words an action may not hold (outside quotes and comments; a name after a dot, <c>o.backup</c>, is a column).</summary>
        private static readonly HashSet<string> WriteRefused = new HashSet<string>(StringComparer.Ordinal)
        {
            "CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "GRANT", "REVOKE", "DENY", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT",
            "PREPARE", "DECLARE", "USE", "SHUTDOWN", "KILL", "BACKUP", "RESTORE", "DBCC", "ATTACH", "DETACH", "PRAGMA", "LOCK",
            "UNLOCK", "VACUUM", "RECONFIGURE", "SETUSER",
        };

        /// <summary>
        /// Names refused after a dot and in quotes too (<c>master.dbo.xp_cmdshell</c>, <c>[sp_executesql]</c>): they run SQL
        /// from text, change the server's settings or jobs, or reach outside the database. <c>XP_</c>, <c>SP_OA</c>,
        /// <c>SP_MSFOREACH</c> and <c>SP_CURSOR</c> start more of them.
        /// </summary>
        private static readonly HashSet<string> WriteRefusedNames = new HashSet<string>(StringComparer.Ordinal)
        {
            "SP_EXECUTESQL", "SP_EXECUTE", "SP_PREPARE", "SP_PREPEXEC", "SP_PREPEXECRPC", "SP_UNPREPARE", "SP_CONFIGURE", "SP_START_JOB",
            "SP_ADDEXTENDEDPROC", "SP_ADDLINKEDSERVER", "SP_ADDLINKEDSRVLOGIN", "SP_SERVEROPTION", "SP_SETAPPROLE", "OPENROWSET",
            "OPENDATASOURCE", "OPENQUERY",
        };

        private static bool IsRefusedName(string upper) =>
            WriteRefusedNames.Contains(upper) || new[] { "XP_", "SP_OA", "SP_MSFOREACH", "SP_CURSOR" }.Any(p => upper.StartsWith(p, StringComparison.Ordinal));

        /// <summary>A quoted name's text without its quotes (<c>[a]]b]</c> is a]b).</summary>
        private static string Unquoted(SqlToken t)
        {
            var last = t.Text[t.Text.Length - 1].ToString();
            var inner = t.Text.Length >= 2 ? t.Text.Substring(1, t.Text.Length - 2) : "";
            return inner.Replace(last + last, last);
        }

        /// <summary>Words that start a statement: past the first word, only where the first one's own syntax has them.</summary>
        private static readonly HashSet<string> StatementWords = new HashSet<string>(StringComparer.Ordinal) { "INSERT", "UPDATE", "DELETE", "MERGE", "CALL", "EXEC", "EXECUTE" };

        /// <summary>
        /// Words that start a statement of their own (T-SQL needs no <c>;</c> between statements), refused past the first word
        /// outside parentheses. <c>FETCH</c> after <c>OFFSET … ROWS</c> is not one.
        /// </summary>
        private static readonly HashSet<string> TsqlStatementWords = new HashSet<string>(StringComparer.Ordinal)
        {
            "IF", "WHILE", "WAITFOR", "PRINT", "RAISERROR", "GOTO", "RETURN", "BREAK", "CONTINUE", "REVERT", "OPEN", "FETCH", "CLOSE",
            "DEALLOCATE", "CHECKPOINT", "READTEXT", "WRITETEXT", "UPDATETEXT", "BULK", "TRIGGER", "SAVE", "TRAN", "TRANSACTION", "ADD",
        };

        /// <summary>
        /// Statements that start with a word a column may be named (not reserved): a statement unless the word before is one
        /// a name follows (<c>SET send = 1</c>, <c>WHERE receive = 0</c>). END, GET and MOVE start one before CONVERSATION.
        /// </summary>
        private static readonly HashSet<string> TsqlUnreservedStatementWords = new HashSet<string>(StringComparer.Ordinal) { "SEND", "RECEIVE" };

        private static readonly HashSet<string> NameFollows = new HashSet<string>(StringComparer.Ordinal)
        {
            "SET", "WHERE", "AND", "OR", "NOT", "ON", "BY", "SELECT", "DISTINCT", "WHEN", "THEN", "ELSE", "CASE", "AS", "FROM", "JOIN",
            "INTO", "UPDATE", "USING", "OUTPUT", "EXEC", "EXECUTE", "HAVING",
        };

        /// <summary>
        /// What may end a statement right before a <c>(</c>, so that <c>(SELECT …)</c> after it is a statement of its own
        /// (<c>… WHERE id = 1 (SELECT …)</c>). After any other word, <c>(</c> is a function's (<c>ISNULL((SELECT …), 0)</c>);
        /// after <c>=</c>, <c>IN</c> or <c>,</c> it is a subquery. Checked on SQL Server 2022.
        /// </summary>
        private static readonly HashSet<string> TsqlEndsBeforeParen = new HashSet<string>(StringComparer.Ordinal)
        {
            "NULL", "END", "DEFAULT", "CURRENT_TIMESTAMP", "CURRENT_USER", "SESSION_USER", "SYSTEM_USER", "USER", "IDENTITYCOL", "ROWGUIDCOL",
        };

        /// <summary>Words after which an INSERT's or MERGE's INTO is not the table it writes (<c>INSERT … SELECT … INTO</c>).</summary>
        private static readonly HashSet<string> PastTarget = new HashSet<string>(StringComparer.Ordinal) { "SELECT", "FROM", "VALUES", "SET", "WHERE", "RETURNING", "OUTPUT", "USING", "ON", "DEFAULT" };

        private static readonly string[] SetOperators = { "UNION", "ALL", "EXCEPT", "INTERSECT" };

        /// <summary>
        /// Whether a statement may be an action (<c>actions/*.sql</c>), and its kind: one INSERT, UPDATE (with WHERE), DELETE
        /// (with WHERE), MERGE or EXEC, without the words that change tables or rights, run their own transaction, build SQL
        /// from text or reach outside the database. A check against mistakes: the write user's rights in the database are
        /// the guard. packages/server/src/sqltext.ts <c>writeStatement</c> with SQL Server's rules: SQL Server runs every
        /// statement of the text with or without a <c>;</c> between them, so a second one that starts with SET, SELECT, IF,
        /// WAITFOR … is refused too. Problem codes: <c>not-write</c>, <c>dialect</c>, <c>several</c>, <c>refused</c>,
        /// <c>late</c>, <c>into</c>, <c>no-where</c>, <c>dynamic</c>.
        /// </summary>
        public static (string? kind, SqlProblem? problem) WriteStatement(string sql)
        {
            var toks = Tokens(sql);
            SqlToken? At(int i) => i >= 0 && i < toks.Count ? toks[i] : null;
            var first = At(0);
            string? k = null;
            if (first != null && first.Kind == SqlTokenKind.Word) WriteFirst.TryGetValue(first.Upper, out k);
            if (k == null) return (null, new SqlProblem("not-write", first == null ? null : first.Kind == SqlTokenKind.Word ? first.Upper : first.Text));
            // SQL Server has no CALL (EXEC instead)
            if (k == "call") return (k, new SqlProblem("dialect", first!.Upper));
            if (toks.Any(t => t.Kind == SqlTokenKind.Char && t.Text == ";")) return (k, new SqlProblem("several", null));
            if (k == "exec")
            {
                var next = At(1);
                if (next == null || (next.Kind != SqlTokenKind.Word && next.Kind != SqlTokenKind.Name)) return (k, new SqlProblem("dynamic", first!.Upper));
                // EXECUTE AS USER = …: runs what follows as someone else
                if (next.Kind == SqlTokenKind.Word && next.Upper == "AS") return (k, new SqlProblem("refused", first!.Upper + " AS"));
            }
            bool intoSeen = false, pastTarget = false, where = false, setSeen = false, selectSeen = false, valuesSeen = false;
            for (var i = 1; i < toks.Count; i++)
            {
                var t = toks[i];
                if (t.Kind == SqlTokenKind.Name && IsRefusedName(Unquoted(t).ToUpperInvariant())) return (k, new SqlProblem("refused", t.Text));
                // `(SELECT …)` where a statement may end before it is a statement of its own
                if (t.Depth == 0 && t.Kind == SqlTokenKind.Char && t.Text == "(")
                {
                    var inner = i + 1;
                    while (At(inner) is SqlToken p && p.Kind == SqlTokenKind.Char && p.Text == "(") inner++;
                    if (At(inner) is SqlToken s && s.Kind == SqlTokenKind.Word && s.Upper == "SELECT")
                    {
                        var prev = toks[i - 1];
                        var before = At(i - 2);
                        // INSERT INTO t (a, b) (SELECT …): the INSERT's own rows
                        var own = k == "insert" && !selectSeen && !valuesSeen && prev.Kind == SqlTokenKind.Char && prev.Text == ")";
                        var ends =
                            prev.Kind == SqlTokenKind.Number || prev.Kind == SqlTokenKind.String || prev.Kind == SqlTokenKind.Param || prev.Kind == SqlTokenKind.Name ||
                            (prev.Kind == SqlTokenKind.Char && (prev.Text == ")" || (prev.Text == "*" && before?.Text == "."))) ||
                            (prev.Kind == SqlTokenKind.Word &&
                                (TsqlEndsBeforeParen.Contains(prev.Upper) || prev.Upper.StartsWith("@", StringComparison.Ordinal) || before?.Text == "$" ||
                                    (prev.Upper == "VALUES" && before?.Kind == SqlTokenKind.Word && before.Upper == "DEFAULT") ||
                                    (before?.Kind == SqlTokenKind.Word && (before.Upper == "COLLATE" || before.Upper == "FOR"))));
                        if (own) selectSeen = true;
                        else if (ends) return (k, new SqlProblem("late", "(SELECT"));
                    }
                }
                if (t.Kind != SqlTokenKind.Word) continue;
                var w = t.Upper;
                if (IsRefusedName(w)) return (k, new SqlProblem("refused", t.Text));
                var previous = toks[i - 1];
                if (previous.Kind == SqlTokenKind.Char && previous.Text == ".") continue;
                if (WriteRefused.Contains(w)) return (k, new SqlProblem("refused", w));
                var wordBefore = previous.Kind == SqlTokenKind.Word ? previous.Upper : "";
                if (StatementWords.Contains(w))
                {
                    var ok =
                        (k == "merge" && (wordBefore == "THEN" || (w == "DELETE" && At(i + 1)?.Upper == "WHERE"))) ||
                        (k == "insert" && w == "UPDATE" && (wordBefore == "DO" || wordBefore == "KEY")) ||
                        // a lock on the rows a subquery reads: FOR UPDATE, FOR NO KEY UPDATE
                        (w == "UPDATE" && (wordBefore == "FOR" || (wordBefore == "KEY" && At(i - 2)?.Upper == "NO")));
                    if (!ok) return (k, new SqlProblem("late", w));
                }
                if (w == "INTO")
                {
                    if ((k != "insert" && k != "merge") || intoSeen || pastTarget) return (k, new SqlProblem("into", w));
                    intoSeen = true;
                }
                if (PastTarget.Contains(w)) pastTarget = true;
                if (w == "WHERE" && t.Depth == 0) where = true;
                // Outside parentheses, SET is UPDATE's own (its first SET, or right after UPDATE in a MERGE), and SELECT is an
                // INSERT's (its first, or after UNION, EXCEPT, INTERSECT).
                if (t.Depth == 0)
                {
                    var nextWord = At(i + 1) is SqlToken n && n.Kind == SqlTokenKind.Word ? n.Upper : "";
                    if (TsqlStatementWords.Contains(w) && !(w == "FETCH" && (wordBefore == "ROWS" || wordBefore == "ROW"))) return (k, new SqlProblem("late", w));
                    if (TsqlUnreservedStatementWords.Contains(w) && !(previous.Kind == SqlTokenKind.Char && previous.Text != ")") && !NameFollows.Contains(wordBefore)) return (k, new SqlProblem("late", w));
                    if ((w == "END" || w == "GET" || w == "MOVE") && nextWord == "CONVERSATION") return (k, new SqlProblem("late", w + " CONVERSATION"));
                    if (w == "SET")
                    {
                        if (!(wordBefore == "UPDATE" || (k == "update" && !setSeen))) return (k, new SqlProblem("late", w));
                        setSeen = true;
                    }
                    if (w == "VALUES") valuesSeen = true;
                    // an INSERT's own SELECT: its first (not after VALUES: INSERT … VALUES (…) SELECT … is two statements), or after UNION …
                    if (w == "SELECT")
                    {
                        if (!(k == "insert" && ((!selectSeen && !valuesSeen) || SetOperators.Contains(wordBefore)))) return (k, new SqlProblem("late", w));
                        selectSeen = true;
                    }
                }
            }
            if ((k == "update" || k == "delete") && !where) return (k, new SqlProblem("no-where", first!.Upper));
            return (k, null);
        }

        /// <summary>
        /// Whether an INSERT writes exactly one row whatever the data: <c>INSERT … VALUES (…)</c> with one row (or
        /// <c>DEFAULT VALUES</c>), without a SELECT. Its <c>-- expect:</c> is then 1 when the file does not say.
        /// </summary>
        public static bool InsertsOneRow(string sql)
        {
            var toks = Tokens(sql).Where(t => t.Depth == 0).ToList();
            var values = -1;
            var set = false;
            for (var i = 1; i < toks.Count; i++)
            {
                var t = toks[i];
                if (t.Kind != SqlTokenKind.Word) continue;
                if (t.Upper == "SELECT" || t.Upper == "WITH" || t.Upper == "ON" || t.Upper == "OR" || t.Upper == "IGNORE" || t.Upper == "EXEC" || t.Upper == "EXECUTE") return false;
                if (t.Upper == "VALUES" && values < 0) values = i;
                if (t.Upper == "SET" && values < 0) set = true;
            }
            if (values < 0) return set;
            // after VALUES: one (…) and no comma between rows (DEFAULT VALUES: none), up to RETURNING's columns
            var returning = toks.FindIndex(values + 1, t => t.Kind == SqlTokenKind.Word && t.Upper == "RETURNING");
            var rest = toks.Skip(values + 1).Take((returning < 0 ? toks.Count : returning) - values - 1).ToList();
            return rest.Count(t => t.Kind == SqlTokenKind.Char && t.Text == "(") <= 1 && !rest.Any(t => t.Kind == SqlTokenKind.Char && t.Text == ",");
        }

        /// <summary>
        /// How many result sets an action may give: one for an OUTPUT clause (outside parentheses), none otherwise, any for
        /// EXEC (a procedure's own; <see cref="int.MaxValue"/>). More means a second statement ran
        /// (<c>… WHERE id = 1 (SELECT …)</c>): nothing is committed.
        /// </summary>
        internal static int ResultSetsAllowed(string sql)
        {
            var top = Tokens(sql).Where(t => t.Depth == 0).ToList();
            if (top.Count > 0 && top[0].Kind == SqlTokenKind.Word && (top[0].Upper == "EXEC" || top[0].Upper == "EXECUTE")) return int.MaxValue;
            for (var i = 0; i < top.Count; i++)
            {
                if (top[i].Kind == SqlTokenKind.Word && top[i].Upper == "OUTPUT" && !(i > 0 && top[i - 1].Text == ".")) return 1;
            }
            return 0;
        }

        /// <summary>
        /// When a number starts at i, its length as SQL Server reads it, otherwise 0: JavaScript's
        /// <c>/(?:0[xX][0-9A-Fa-f]*|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]*)?)/y</c>. <c>1e</c> and <c>1e+</c> are
        /// numbers too, and a word may follow right after one: <c>1DROP</c> is 1 and DROP, <c>0xTRUNCATE</c> 0x and TRUNCATE.
        /// </summary>
        private static int NumberLength(string s, int i)
        {
            bool Digit(int k) => k < s.Length && s[k] >= '0' && s[k] <= '9';
            bool Hex(int k) => Digit(k) || (k < s.Length && ((s[k] >= 'A' && s[k] <= 'F') || (s[k] >= 'a' && s[k] <= 'f')));
            if (!Digit(i) && !(s[i] == '.' && Digit(i + 1))) return 0;
            var j = i;
            if (s[i] == '0' && i + 1 < s.Length && (s[i + 1] == 'x' || s[i + 1] == 'X'))
            {
                j = i + 2;
                while (Hex(j)) j++;
                return j - i;
            }
            while (Digit(j)) j++;
            if (j < s.Length && s[j] == '.')
            {
                j++;
                while (Digit(j)) j++;
            }
            if (j < s.Length && (s[j] == 'e' || s[j] == 'E'))
            {
                j++;
                if (j < s.Length && (s[j] == '+' || s[j] == '-')) j++;
                while (Digit(j)) j++;
            }
            return j - i;
        }

        /// <summary>JavaScript's <c>/^[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*/</c> on the next 128 characters.</summary>
        private static int ParameterNameLength(string s, int i)
        {
            bool Letter(char c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_' || c >= '\u0080';
            if (i >= s.Length || !Letter(s[i])) return 0;
            var limit = Math.Min(s.Length, i + 128);
            var j = i + 1;
            while (j < limit && (Letter(s[j]) || (s[j] >= '0' && s[j] <= '9'))) j++;
            return j - i;
        }
    }
}
