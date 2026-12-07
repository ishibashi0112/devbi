// Write-back (docs/design/write-back.md): the actions/<name>.sql files, one statement each that writes to the
// company's own database, checked as they are read. A port of packages/server/src/actions.ts with SQL Server's rules
// (the messages are the same, word for word; packages/server/test/fixtures/sqlserver-cases.json checks both).
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace DevBI.Server
{
    /// <summary>How many rows an action must change (<c>-- expect:</c>): from <see cref="Min"/> to <see cref="Max"/>.</summary>
    public sealed class ActionExpect
    {
        internal ActionExpect(int min, int? max, string text)
        {
            Min = min;
            Max = max;
            Text = text;
        }

        public int Min { get; }

        /// <summary>Null: no upper limit (<c>1+</c>, <c>any</c>).</summary>
        public int? Max { get; }

        /// <summary>As written: <c>1</c>, <c>0-1</c>, <c>1+</c>, <c>any</c>.</summary>
        public string Text { get; }

        /// <summary>Whether a statement that changed these rows is kept.</summary>
        public bool Accepts(int rows) => rows >= Min && (Max == null || rows <= Max.Value);
    }

    /// <summary>A value sent for one parameter of an action is not one it takes (400). <see cref="Param"/> names the parameter for a record that keeps no values.</summary>
    public sealed class ActionValueException : DatasetException
    {
        public ActionValueException(string message, string param) : base(message, 400)
        {
            Param = param;
        }

        public string Param { get; }
    }

    /// <summary>One <c>actions/&lt;name&gt;.sql</c> file: the statement that writes, and who may run it with which values.</summary>
    public sealed class ActionFile
    {
        private ActionFile(
            string name,
            string description,
            string? connection,
            string sql,
            string kind,
            IReadOnlyList<string> parameters,
            IReadOnlyList<string>? user,
            IReadOnlyList<string> roles,
            ActionExpect? expect,
            bool logValues,
            IReadOnlyList<DatasetParameter> definitions)
        {
            Name = name;
            Description = description;
            Connection = connection;
            Sql = sql;
            Kind = kind;
            Params = parameters;
            User = user;
            Roles = roles;
            Expect = expect;
            LogValues = logValues;
            Parameters = definitions;
        }

        public string Name { get; }

        /// <summary>The comment lines above the statement, without the lines DevBI reads (<c>-- param:</c>, <c>-- roles:</c>…).</summary>
        public string Description { get; }

        /// <summary>The <c>-- connection: &lt;name&gt;</c> line: which DEVBI_WRITE_DB_&lt;NAME&gt; to use. Null: DEVBI_WRITE_DB.</summary>
        public string? Connection { get; }

        /// <summary>The statement, without the comments above it and without a final <c>;</c>.</summary>
        public string Sql { get; }

        /// <summary>What it does, by its first word: <c>insert</c>, <c>update</c>, <c>delete</c>, <c>merge</c> or <c>exec</c>.</summary>
        public string Kind { get; }

        /// <summary>Parameter names (<c>:id</c> → <c>id</c>), each once, in the order they first appear. Not the user's (<c>:user.id</c>).</summary>
        public IReadOnlyList<string> Params { get; }

        /// <summary>The signed-in user's values the SQL uses (<c>:user.id</c>, <c>:user.section</c> → <c>id</c>, <c>section</c>; lower case). Null: none.</summary>
        public IReadOnlyList<string>? User { get; }

        /// <summary>The <c>-- roles:</c> line (always there): who may run it. <c>["*"]</c>: everyone signed in.</summary>
        public IReadOnlyList<string> Roles { get; }

        /// <summary>The <c>-- expect:</c> line (or 1 for an INSERT of one row). Null for EXEC, whose counts are not the procedure's rows.</summary>
        public ActionExpect? Expect { get; }

        /// <summary>False with <c>-- log: no-values</c>: the record names the parameters without their values.</summary>
        public bool LogValues { get; }

        /// <summary>One per parameter, in the order of the <c>-- param:</c> lines (with <see cref="DatasetParameter.Max"/> and <see cref="DatasetParameter.Min"/>).</summary>
        public IReadOnlyList<DatasetParameter> Parameters { get; }

        /// <summary>The same file as a dataset to bind (<see cref="Dataset.BindAs"/>): its SQL, parameters and the user's values.</summary>
        internal Dataset AsDataset() => new Dataset(Name, Description, Connection, null, Sql, Params, Parameters, null, User, null, null);

        /// <summary>The name a write connection goes by: DEVBI_WRITE_DB, or DEVBI_WRITE_DB_&lt;NAME&gt; for a named one (<c>-- connection: erp</c>).</summary>
        public static string WriteVariable(string? connection) =>
            string.IsNullOrEmpty(connection) ? "DEVBI_WRITE_DB" : "DEVBI_WRITE_DB_" + Regex.Replace(connection!.ToUpperInvariant(), "[^A-Z0-9]", "_");

        private const string S = SqlText.Space;
        private const string Rest = "([^\\n\\r\\u2028\\u2029]*)\\z";

        /// <summary>A word in ASCII letters without regard to case, as JavaScript's <c>/…/i</c> reads it (not .NET's, where k is also the Kelvin sign).</summary>
        private static string Ci(string word) => string.Concat(word.Select(c => char.IsLetter(c) ? $"[{char.ToUpperInvariant(c)}{c}]" : Regex.Escape(c.ToString())));

        private static readonly Regex CommentLine = new Regex($"^[{S}]*--", RegexOptions.CultureInvariant);
        private static readonly Regex ExpectLine = new Regex($"^[{S}]*--[{S}]*{Ci("expect")}[{S}]*:{Rest}", RegexOptions.CultureInvariant);
        private static readonly Regex LogLine = new Regex($"^[{S}]*--[{S}]*{Ci("log")}[{S}]*:{Rest}", RegexOptions.CultureInvariant);
        /// <summary>Lines of <c>api/*.sql</c> that an action may not have.</summary>
        private static readonly Regex DatasetOnly = new Regex($"^[{S}]*--[{S}]*({Ci("snapshot")}|{Ci("key")}|{Ci("access")})[{S}]*:", RegexOptions.CultureInvariant);
        private static readonly Regex FirstWord = new Regex($"^[{S}]*--[{S}]*([A-Za-z_]+)[{S}]*:", RegexOptions.CultureInvariant);
        private static readonly Regex DescriptionSkip = new Regex(
            $"^({string.Join("|", new[] { "connection", "snapshot", "param", "key", "roles", "access", "expect", "log" }.Select(Ci))})[{S}]*:",
            RegexOptions.CultureInvariant);
        private static readonly Regex Count = new Regex("^([0-9]{1,9})\\z", RegexOptions.CultureInvariant);
        private static readonly Regex Range = new Regex($"^([0-9]{{1,9}})[{S}]*-[{S}]*([0-9]{{1,9}})\\z", RegexOptions.CultureInvariant);
        private static readonly Regex AtLeast = new Regex($"^([0-9]{{1,9}})[{S}]*\\+\\z", RegexOptions.CultureInvariant);

        /// <summary><c>1</c>, <c>0-1</c>, <c>1+</c>, <c>any</c> (and other counts written the same ways), or null.</summary>
        private static ActionExpect? ExpectOf(string text)
        {
            var t = SqlText.Trim(text);
            if (t.Length == 3 && (t[0] | 0x20) == 'a' && (t[1] | 0x20) == 'n' && (t[2] | 0x20) == 'y') return new ActionExpect(0, null, "any");
            var m = Count.Match(t);
            if (m.Success) return new ActionExpect(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[1].Value), t);
            m = Range.Match(t);
            if (m.Success && int.Parse(m.Groups[1].Value) <= int.Parse(m.Groups[2].Value))
            {
                return new ActionExpect(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), $"{m.Groups[1].Value}-{m.Groups[2].Value}");
            }
            m = AtLeast.Match(t);
            if (m.Success) return new ActionExpect(int.Parse(m.Groups[1].Value), null, $"{m.Groups[1].Value}+");
            return null;
        }

        private sealed class LineException : Exception
        {
            public LineException(string message) : base(message)
            {
            }
        }

        /// <summary>
        /// The <c>-- expect:</c> and <c>-- log:</c> lines among the comment lines at the top of the file, and the lines of
        /// <c>api/*.sql</c> an action may not have (<c>-- snapshot:</c>, <c>-- key:</c>, <c>-- access:</c>).
        /// </summary>
        private static (ActionExpect? expect, bool logValues) ActionLines(string text, string rel)
        {
            ActionExpect? expect = null;
            var expectLine = 0;
            var logLine = 0;
            var logValues = true;
            var lines = Dataset.Lines(text);
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var at = $"{rel}（{i + 1} 行目）";
                if (SqlText.Trim(line).Length > 0 && !CommentLine.IsMatch(line))
                {
                    for (var j = i; j < lines.Length; j++)
                    {
                        var late = ExpectLine.IsMatch(lines[j]) ? "-- expect:" : LogLine.IsMatch(lines[j]) ? "-- log:" : null;
                        if (late != null) throw new LineException($"{rel}（{j + 1} 行目）: {late} は、ファイルの先頭から続く -- のコメントの中に書いてください（SQL や /* */ よりあとの行は読みません）");
                    }
                    break;
                }
                var only = DatasetOnly.Match(line);
                if (only.Success)
                {
                    var word = only.Groups[1].Value.ToLowerInvariant();
                    var why = word == "access" ? "だれが書けるかは -- roles: で決めます" : word == "key" ? "表の行を見分ける行は、読み取りの api/*.sql に書きます" : "書き込みにスナップショットはありません";
                    throw new LineException($"{at}: -- {word}: は書き戻しの SQL には書けません（{why}）");
                }
                var e = ExpectLine.Match(line);
                if (e.Success)
                {
                    if (expect != null) throw new LineException($"{at}: -- expect: が 2 つあります（{expectLine} 行目にも）");
                    var value = ExpectOf(e.Groups[1].Value);
                    if (value == null)
                    {
                        var written = SqlText.Trim(e.Groups[1].Value);
                        throw new LineException($"{at}: -- expect: には、変わるはずの行の数を 1、0-1、1+、any のように書きます（{(written.Length > 0 ? written : "空")} が書いてあります）");
                    }
                    expect = value;
                    expectLine = i + 1;
                    continue;
                }
                var l = LogLine.Match(line);
                if (l.Success)
                {
                    if (logLine > 0) throw new LineException($"{at}: -- log: が 2 つあります（{logLine} 行目にも）");
                    logLine = i + 1;
                    var written = SqlText.Trim(l.Groups[1].Value);
                    if (written.ToLowerInvariant() != "no-values") throw new LineException($"{at}: -- log: に書けるのは no-values だけです（{(written.Length > 0 ? written : "空")} が書いてあります）");
                    logValues = false;
                    continue;
                }
                // As a person may type it: `-- expct: 1`, `-- ｌｏｇ: no-values` would otherwise do nothing.
                var plain = Access.Nfkc(line);
                if (ExpectLine.IsMatch(plain) || LogLine.IsMatch(plain)) throw new LineException($"{at}: -- expect: と -- log: は半角の英字と : で書いてください（このままでは読みません）");
                var f = FirstWord.Match(plain);
                if (f.Success)
                {
                    var w = f.Groups[1].Value.ToLowerInvariant();
                    foreach (var (near, right) in new[] { ("expect", "-- expect:"), ("log", "-- log:") })
                    {
                        if (w != near && w.Length >= 2 && w.Substring(0, 2) == near.Substring(0, 2) && Access.OneEditAway(w, near))
                        {
                            throw new LineException($"{at}: -- {w}: は {right} の書き間違いではありませんか（このままでは読みません。説明の文なら、言い回しを変えてください）");
                        }
                    }
                }
            }
            return (expect, logValues);
        }

        private static string KindWord(string kind) => kind.ToUpperInvariant();

        private static string WriteProblemText(SqlProblem problem)
        {
            var word = problem.Word ?? "";
            switch (problem.Code)
            {
                case "dialect":
                    if (word == "MERGE") return "MERGE はこのデータベースにはありません（SQLite・PostgreSQL は INSERT … ON CONFLICT、MySQL は INSERT … ON DUPLICATE KEY UPDATE で書きます）";
                    if (word == "CALL") return "CALL はこのデータベースでは使えません（SQL Server は EXEC で書きます。SQLite にはストアドプロシージャがありません）";
                    return $"{word} は SQL Server の書き方です（ほかのデータベースは CALL で書きます）";
                case "several":
                    return "文が 2 つ以上あるかもしれません。引用符の閉じ忘れがないか見てください（1 つのファイルに書ける文は 1 つだけです）";
                case "refused":
                    return $"{word} は書き戻しの SQL では使えません（表の形や権限を変える言葉、トランザクションを動かす言葉、文字から SQL を作るもの、データベースの外に出るものは書けません。列名なら引用符で囲みます）";
                case "late":
                    if (word == "(SELECT") return "この (SELECT …) は 2 つ目の文になります（SQL Server は、文が終わりうるところのあとの (SELECT …) を別の文として実行します。副問い合わせは = や IN のあとに書きます）";
                    return $"{word} は文の最初にだけ書けます（1 つのファイルに書ける文は 1 つだけです。込み入った処理はストアドプロシージャに書きます）";
                case "into":
                    return "SELECT … INTO と RETURNING … INTO は使えません（書き戻しは、変わった行の数だけを返します）";
                case "no-where":
                    return $"{word} には WHERE が要ります（全部の行を変えるときも、WHERE 1 = 1 とわざと書きます）";
                case "dynamic":
                    return $"{word} のあとには、ストアドプロシージャの名前を書きます（文字から SQL を作って実行する形は使えません）";
                default:
                    return $"INSERT・UPDATE・DELETE・MERGE・CALL（SQL Server は EXEC）で始まる文だけ使えます（{(word.Length > 0 ? word : "この文")} で始まっています）";
            }
        }

        /// <summary>
        /// Read and check an <c>actions/&lt;name&gt;.sql</c> file's text (docs/design/write-back.md 5 章) with SQL Server's
        /// rules. Throws <see cref="DatasetException"/> (500: the file is the server's, not the request's).
        /// </summary>
        public static ActionFile Parse(string name, string text, string? rel = null)
        {
            rel ??= $"actions/{name}.sql";
            DatasetException Fail(string message) => new DatasetException(message, 500);
            var statements = SqlText.SplitStatements(text);
            if (statements.Count == 0) throw Fail($"{rel}: 書き込む文がありません（INSERT・UPDATE・DELETE などを 1 つ書きます）");
            if (statements.Count > 1) throw Fail($"{rel}: 1 つのファイルに書ける文は 1 つだけです（{statements.Count} 個あります）。込み入った処理はストアドプロシージャに書きます");
            var st = statements[0];
            var (kind, problem) = SqlText.WriteStatement(st.Sql);
            if (problem != null || kind == null) throw Fail($"{rel}: {WriteProblemText(problem ?? new SqlProblem("not-write", null))}");
            var places = SqlText.Parameters(st.Sql);
            var parameters = new List<string>();
            var user = new List<string>();
            foreach (var p in places)
            {
                if (Access.IsUserName(p.Name))
                {
                    var attr = p.Name.Substring("user.".Length).ToLowerInvariant();
                    if (!user.Contains(attr)) user.Add(attr);
                }
                else if (!parameters.Any(q => q.ToLowerInvariant() == p.Name.ToLowerInvariant())) parameters.Add(p.Name);
            }
            var bare = parameters.FirstOrDefault(Access.IsBareUser);
            if (bare != null) throw Fail($"{rel}: 書き戻しでは :{bare} は使えません。ログインした人の ID なら :user.id と書きます");
            List<DatasetParameter> definitions;
            AccessLines access;
            (ActionExpect? expect, bool logValues) lines;
            try
            {
                definitions = ParamLines.HeaderDirectives(text, name, parameters, rel, true).parameters;
                access = Access.Read(text, rel);
                lines = ActionLines(text, rel);
            }
            catch (Exception e) when (e is DatasetException || e is AccessLineException || e is LineException)
            {
                throw Fail(e.Message);
            }
            // Every value is checked against its type before it reaches the database.
            var untyped = parameters.FirstOrDefault(p => !definitions.Any(d => d.Name.ToLowerInvariant() == p.ToLowerInvariant()));
            if (untyped != null) throw Fail($"{rel}: パラメーター :{untyped} の型がありません。書き戻しでは、SQL のパラメーターごとに -- param: {untyped} text のように型を書きます");
            if (access.Roles == null) throw Fail($"{rel}: -- roles: がありません。この操作をしてよい役割を書きます（ログインした人ならだれでもよいときは、-- roles: * とわざと書きます）");
            if (access.Roles.Contains("*") && access.Roles.Count > 1) throw Fail($"{rel}: -- roles: の * （ログインした人すべて）は、ほかの役割と一緒には書けません");
            foreach (var p in places)
            {
                var def = definitions.FirstOrDefault(d => d.Name.ToLowerInvariant() == p.Name.ToLowerInvariant());
                if (def == null || !def.Multiple || Dataset.InList(st.Sql, p.Start, p.End)) continue;
                var line = st.Line + st.Sql.Substring(0, p.Start).Count(c => c == '\n');
                throw Fail($"{rel}（{line} 行目）: :{p.Name} は複数の値（{def.Type}[]）なので、IN (:{p.Name}) の形でだけ使えます");
            }
            var expect = lines.expect;
            if (kind == "call" || kind == "exec")
            {
                if (expect != null) throw Fail($"{rel}: {KindWord(kind)} には -- expect: を書けません（データベースが変わった行の数を正しく返さないため。確かめはストアドプロシージャの中に書き、合わなければエラーを出します）");
            }
            else if (expect == null)
            {
                if (kind != "insert" || !SqlText.InsertsOneRow(st.Sql))
                {
                    var why = kind == "insert" ? "INSERT … SELECT・ON CONFLICT・ON DUPLICATE KEY・2 行以上の VALUES は、変わる行の数が決まらないため" : "変わる行の数で、ほかの人が先に直したことに気づくため";
                    throw Fail($"{rel}: -- expect: がありません。変わるはずの行の数を -- expect: 1 のように書きます（0-1、1+、any も書けます。{why}）");
                }
                expect = new ActionExpect(1, 1, "1");
            }
            var description = SqlText.Trim(string.Join("\n", st.Title.Split('\n').Where(l => !DescriptionSkip.IsMatch(SqlText.Trim(l)))));
            return new ActionFile(name, description, Dataset.ConnectionOf(text), st.Sql, kind, parameters, user.Count > 0 ? user : null, access.Roles, expect, lines.logValues, definitions);
        }

        /// <summary>
        /// The values sent for this action, checked (docs/design/write-back.md 5.3): only its parameters, each once (names
        /// without regard to case), none of the user's (<c>user.…</c>), every one that is not <c>optional</c> (an
        /// <c>optional</c> one left out is null, and so is empty text in one, whatever its type), of its type, within its
        /// <c>max</c> and <c>min</c>. <c>values</c>: the values to bind (with those nulls); <c>checked</c>: each value as
        /// <see cref="ParamLines.CheckValue"/> gives it, by its name in lower case. Throws <see cref="DatasetException"/> (400).
        /// </summary>
        public (List<KeyValuePair<string, object?>> values, Dictionary<string, object?> checkedValues) Values(IEnumerable<KeyValuePair<string, object?>> sent, string? rel = null)
        {
            rel ??= $"actions/{Name}.sql";
            var given = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var pair in sent)
            {
                var lower = pair.Key.ToLowerInvariant();
                if (Access.IsUserName(pair.Key)) throw new DatasetException($"{rel}: パラメーター {pair.Key} は渡せません（user. で始まる名前は、ログインした人の値のために取ってあります）", 400);
                if (given.ContainsKey(lower)) throw new DatasetException($"{rel}: パラメーター {pair.Key} が 2 回あります", 400);
                if (!Parameters.Any(d => d.Name.ToLowerInvariant() == lower))
                {
                    var known = Parameters.Count > 0 ? $"（使えるのは {string.Join(", ", Parameters.Select(d => d.Name))}）" : "（この操作にはパラメーターがありません）";
                    throw new DatasetException($"{rel}: パラメーター {pair.Key} はありません{known}", 400);
                }
                given[lower] = pair.Value;
            }
            var values = new List<KeyValuePair<string, object?>>();
            var checkedValues = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var def in Parameters)
            {
                var lower = def.Name.ToLowerInvariant();
                if (!given.TryGetValue(lower, out var v))
                {
                    if (!def.Optional) throw new ActionValueException($"{rel}: パラメーター {def.Name} の値がありません", def.Name);
                    v = null;
                }
                // a form's empty field for a number, a date or a yes/no: nothing entered, as for text
                if (def.Type != "text" && !def.Multiple && v is string blank && SqlText.Trim(blank).Length == 0)
                {
                    if (!def.Optional) throw new ActionValueException($"{rel}: パラメーター {def.Name} に値を入れてください（空にできるのは -- param: に optional を付けたパラメーターだけです）", def.Name);
                    v = null;
                }
                object? value;
                try
                {
                    value = ParamLines.CheckValue(rel, def, v);
                    ParamLines.CheckActionValue(rel, def, value);
                }
                catch (DatasetException e)
                {
                    throw new ActionValueException(e.Message, def.Name);
                }
                // nothing entered (empty text, or only spaces) in an optional one: NULL, as for a value left out
                if (def.Optional && value is string text && SqlText.Trim(text).Length == 0) value = v = null;
                values.Add(new KeyValuePair<string, object?>(def.Name, v));
                checkedValues[lower] = value;
            }
            return (values, checkedValues);
        }
    }
}
