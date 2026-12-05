// The server-side table's requests (docs/design/sql-datasets.md 8.3, 8.5): the spreadsheet-grid's filters, sort and
// search box, checked against a fixed shape and the dataset's result columns, made into WHERE and ORDER BY with every
// value a parameter. Nothing from the browser is written into the SQL but a result column's name, in brackets.
// A port of packages/server/src/server-side.ts for SQL Server: the same SQL and the same messages, word for word
// (the cases in sqlserver-cases.json are checked against both).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace DevBI.Server
{
    /// <summary>A result column as SQL Server describes it (<see cref="Type"/> null: only its values tell, as sql_variant).</summary>
    internal sealed class ColumnInfo
    {
        public ColumnInfo(string name, ColumnType? type, string? dbType)
        {
            Name = name;
            Type = type;
            DbType = dbType;
        }

        public string Name { get; }
        public ColumnType? Type { get; }

        /// <summary>The database's name for its type (<c>nvarchar(20)</c>, <c>datetimeoffset(7)</c>), where it says one.</summary>
        public string? DbType { get; }
    }

    /// <summary>A request's JSON read the way JavaScript reads it (a key that comes twice: its first place, its last value).</summary>
    internal static class JsJson
    {
        /// <summary>The value of a key (the last one when it comes twice, like JSON.parse), or null when it is not there (undefined).</summary>
        public static JsonElement? Get(JsonElement obj, string name) =>
            obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var v) ? v : (JsonElement?)null;

        public static bool IsObject(JsonElement? v) => v.HasValue && v.Value.ValueKind == JsonValueKind.Object;

        /// <summary>undefined or null.</summary>
        public static bool IsNullish(JsonElement? v) => !v.HasValue || v.Value.ValueKind == JsonValueKind.Null;

        public static bool IsString(JsonElement? v) => v.HasValue && v.Value.ValueKind == JsonValueKind.String;

        /// <summary>The text of a string, else null.</summary>
        public static string? Text(JsonElement? v) => IsString(v) ? v!.Value.GetString() : null;

        /// <summary>
        /// <c>Object.entries(JSON.parse(…))</c>: a key that comes twice keeps its first place and its last value, and keys
        /// that are array indexes ("0", "12") come first, in number order.
        /// </summary>
        public static List<KeyValuePair<string, JsonElement>> Entries(JsonElement obj)
        {
            var order = new List<string>();
            var values = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            foreach (var p in obj.EnumerateObject())
            {
                if (!values.ContainsKey(p.Name)) order.Add(p.Name);
                values[p.Name] = p.Value;
            }
            var indexes = order.Where(IsArrayIndex).OrderBy(k => double.Parse(k, CultureInfo.InvariantCulture)).ToList();
            return indexes.Concat(order.Where(k => !IsArrayIndex(k))).Select(k => new KeyValuePair<string, JsonElement>(k, values[k])).ToList();
        }

        private static bool IsArrayIndex(string k)
        {
            if (k.Length == 0 || k.Length > 10 || !k.All(c => c >= '0' && c <= '9') || (k.Length > 1 && k[0] == '0')) return false;
            return double.Parse(k, CultureInfo.InvariantCulture) < 4294967295;
        }

        /// <summary>A value as a message shows it: as JSON, cut at <paramref name="n"/> characters ("（なし）" when it was not sent).</summary>
        public static string Shown(JsonElement? v, int n)
        {
            if (!v.HasValue) return "（なし）";
            var s = ParamLines.Js(v.Value);
            return s.Length <= n ? s : s.Substring(0, n);
        }

        /// <summary>A string as a message shows it: as JSON, cut at <paramref name="n"/> characters.</summary>
        public static string Shown(string v, int n)
        {
            var s = ParamLines.Js(v);
            return s.Length <= n ? s : s.Substring(0, n);
        }
    }

    /// <summary>Placeholders for the values DevBI adds, numbered after the dataset's own (<c>@p5</c>).</summary>
    internal sealed class Binder
    {
        public Binder(IEnumerable<object?> first)
        {
            Params = new List<object?>(first);
        }

        public List<object?> Params { get; }

        /// <summary>The value's place in the SQL, with the cast its type needs (dates and times).</summary>
        public string Add(object? value, string? type)
        {
            var ph = Place(value);
            return type == "date" ? $"CAST({ph} AS date)" : type == "datetime" ? $"CAST({ph} AS datetime2)" : ph;
        }

        /// <summary>The value's place, without a cast.</summary>
        public string Place(object? value)
        {
            Params.Add(value);
            return "@p" + Params.Count.ToString(CultureInfo.InvariantCulture);
        }
    }

    /// <summary>Reading a request against the dataset's result columns, and writing its SQL pieces for SQL Server.</summary>
    internal sealed class ServerSideSql
    {
        /// <summary>The most rows one <c>api/rows</c> request reads.</summary>
        public const int MaxBlock = 1000;

        /// <summary>The most values <c>api/values</c> lists.</summary>
        public const int MaxList = 1000;

        /// <summary>The most values one column's filter may pick.</summary>
        public const int MaxFilterValues = 1000;

        /// <summary>The longest text a filter, the search box or a list's search may hold.</summary>
        public const int MaxFilterText = 1000;

        public static readonly string[] Aggregates = { "sum", "avg", "min", "max", "count" };

        /// <summary>Blank as the grid has it (JavaScript's trim(), for the characters a database's text holds).</summary>
        public static readonly Regex BlankText = new Regex("^[ 　\t\r\n]*\\z", RegexOptions.CultureInvariant);

        private static readonly Regex DateKey = new Regex("^([0-9]{4})-([0-9]{2})-([0-9]{2})\\z", RegexOptions.CultureInvariant);
        private static readonly Regex NumberText = new Regex("^[+-]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][+-]?[0-9]+)?\\z", RegexOptions.CultureInvariant);
        private static readonly Regex WholeText = new Regex("^[+-]?[0-9]+\\z", RegexOptions.CultureInvariant);

        /// <summary>Types SQL Server cannot sort, compare for equality, or list with DISTINCT.</summary>
        private static readonly Regex Unorderable = new Regex("^(n?text|image|xml)\\z", RegexOptions.CultureInvariant);

        /// <summary>The characters a blank may hold besides spaces (U+3000, tab, LF, CR).</summary>
        private static readonly string[] BlankChars = { "N' '", "NCHAR(12288)", "NCHAR(9)", "NCHAR(10)", "NCHAR(13)" };

        private readonly Dictionary<string, ColumnInfo> byName = new Dictionary<string, ColumnInfo>(StringComparer.Ordinal);

        public ServerSideSql(IReadOnlyList<ColumnInfo> columns, string rel)
        {
            Columns = columns;
            Rel = rel;
            foreach (var c in columns) byName[c.Name] = c;
        }

        public IReadOnlyList<ColumnInfo> Columns { get; }
        public string Rel { get; }

        private static DatasetException Bad(string message) => new DatasetException(message, 400);

        /// <summary>A day of the calendar as JavaScript's Date takes it (years 0 to 99 are 1900 to 1999 there: not the day sent).</summary>
        private static bool IsDay(int y, int m, int d) => y >= 100 && m >= 1 && m <= 12 && d >= 1 && d <= DateTime.DaysInMonth(y, m);

        /// <summary>The day after a <c>YYYY-MM-DD</c> (the end of a day range is the next day's 0:00, not included).</summary>
        private static string NextDay(string key)
        {
            var m = DateKey.Match(key);
            var day = new DateTime(int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture));
            // (JavaScript's toISOString of the year 10000, cut at 10 characters)
            if (day == DateTime.MaxValue.Date) return "+010000-01";
            return day.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        }

        private static string DateKeyOf(JsonElement? v, string what)
        {
            if (!JsJson.IsString(v)) throw Bad($"{what}: 日付は \"2026-04-01\" の形の文字で送ってください");
            var text = v!.Value.GetString()!;
            var m = DateKey.Match(text);
            var ok = m.Success && IsDay(int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture));
            if (!ok) throw Bad($"{what}: {JsJson.Shown(v, 40)} は日付（2026-04-01 の形）ではありません");
            return text;
        }

        private static string DateKeyOf(string v, string what)
        {
            var m = DateKey.Match(v);
            var ok = m.Success && IsDay(int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture), int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture));
            if (!ok) throw Bad($"{what}: {JsJson.Shown(v, 40)} は日付（2026-04-01 の形）ではありません");
            return v;
        }

        /// <summary>A number as the driver sends it (<see cref="long"/> when whole, else <see cref="double"/>); a whole number past 2^53 sent as text stays text, exact.</summary>
        private static object NumberOf(JsonElement? v, string what)
        {
            if (v.HasValue && v.Value.ValueKind == JsonValueKind.Number && v.Value.TryGetDouble(out var d) && !double.IsInfinity(d)) return Whole(d);
            if (JsJson.IsString(v)) return NumberOf(v!.Value.GetString()!, what, v);
            throw Bad($"{what}: {JsJson.Shown(v, 40)} は数ではありません");
        }

        private static object NumberOf(string s, string what, JsonElement? shown = null)
        {
            var t = SqlText.Trim(s);
            if (NumberText.IsMatch(t))
            {
                // (.NET Framework does not read a number past the double range; .NET Core reads ±Infinity, as JavaScript does)
                if (!double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) d = t[0] == '-' ? double.NegativeInfinity : double.PositiveInfinity;
                if (WholeText.IsMatch(t) && Math.Abs(d) > 9007199254740991) return t;
                if (!double.IsInfinity(d)) return Whole(d);
            }
            throw Bad($"{what}: {(shown.HasValue ? JsJson.Shown(shown, 40) : JsJson.Shown(s, 40))} は数ではありません");
        }

        /// <summary>A JavaScript number as the driver sends it: whole ones as <see cref="long"/> (up to BIGINT), others as <see cref="double"/>.</summary>
        private static object Whole(double d) => Math.Floor(d) == d && d >= -9223372036854775808.0 && d < 9223372036854775808.0 ? (object)(long)d : d;

        private static string TextOf(JsonElement? v, string what)
        {
            if (!JsJson.IsString(v)) throw Bad($"{what}: 文字で送ってください");
            var s = v!.Value.GetString()!;
            if (s.Length > MaxFilterText) throw Bad($"{what}: 文字が長すぎます（{MaxFilterText.ToString("N0", CultureInfo.InvariantCulture)} 文字まで）");
            return s;
        }

        private enum Kind
        {
            Number,
            Text,
            Date,
            Bool,
        }

        /// <summary>What the WHERE treats a column as: its type when the database says, else the filter's kind.</summary>
        private static Kind KindOf(ColumnInfo col, Kind fallback)
        {
            switch (col.Type)
            {
                case ColumnType.Int:
                case ColumnType.Float:
                    return Kind.Number;
                case ColumnType.Date:
                case ColumnType.Timestamp:
                    return Kind.Date;
                case ColumnType.Bool:
                    return Kind.Bool;
                case ColumnType.String:
                    return Kind.Text;
                default:
                    return fallback;
            }
        }

        /// <summary>The type's name without its size, in lower case (<c>nvarchar(20)</c> → <c>nvarchar</c>).</summary>
        private static string BaseOf(ColumnInfo col)
        {
            var t = col.DbType ?? "";
            var at = t.IndexOf('(');
            return SqlText.Trim(at < 0 ? t : t.Substring(0, at)).ToLowerInvariant();
        }

        /// <summary>A result column by its exact name (what the grid's column key is). 400 for any other.</summary>
        public ColumnInfo Column(JsonElement? name, string what = "列")
        {
            var text = JsJson.Text(name);
            if (text == null || !byName.ContainsKey(text)) throw NotAColumn(JsJson.Shown(name, 80), what);
            return byName[text];
        }

        public ColumnInfo Column(string name, string what = "列")
        {
            if (!byName.ContainsKey(name)) throw NotAColumn(JsJson.Shown(name, 80), what);
            return byName[name];
        }

        private DatasetException NotAColumn(string shown, string what) =>
            Bad($"{Rel}: {what} {shown} は結果の列にありません（列: {string.Join(", ", Columns.Select(c => c.Name))}）");

        public static string Q(ColumnInfo col) => SqlWrap.QuoteName(col.Name);

        /// <summary>Blank as the grid has it: NULL, or text of spaces only. Those characters taken out, nothing is left.</summary>
        private static string Blank(ColumnInfo col, Kind kind)
        {
            var x = Q(col);
            if (kind != Kind.Text) return $"{x} IS NULL";
            var left = x;
            foreach (var c in BlankChars) left = $"REPLACE({left}, {c}, '')";
            return $"({x} IS NULL OR {left} = N'')";
        }

        /// <summary>400 for a column the database cannot sort or list (text, ntext, image, xml).</summary>
        private void Orderable(ColumnInfo col, string what)
        {
            if (Unorderable.IsMatch(BaseOf(col))) throw Bad($"{Rel}: 列 {col.Name}（{col.DbType}）は{what}に使えません");
        }

        /// <summary>A number's place, as the column's type where it matters (a real is 0.1f, not the double 0.1).</summary>
        private static string Num(ColumnInfo col, object v, Binder b) => BaseOf(col) == "real" ? $"CAST({b.Place(v)} AS real)" : b.Add(v, "number");

        /// <summary>Case aside, as the grid compares. The pattern's own <c>%</c> <c>_</c> <c>[</c> are escaped by <see cref="EscapeLike"/>.</summary>
        private static string Like(ColumnInfo col, string pattern, Binder b) => $"LOWER({Q(col)}) LIKE LOWER({b.Add(pattern, "text")}) ESCAPE '!'";

        /// <summary><c>!</c> escapes; SQL Server's LIKE also has [ ] sets.</summary>
        private static string EscapeLike(string text)
        {
            var sb = new System.Text.StringBuilder(text.Length);
            foreach (var c in text)
            {
                if (c == '!' || c == '%' || c == '_' || c == '[') sb.Append('!');
                sb.Append(c);
            }
            return sb.ToString();
        }

        /// <summary>One value of a set (always text in the grid), as the column's type.</summary>
        private string SetValue(ColumnInfo col, Kind kind, string v, Binder b)
        {
            var what = $"{Rel}: 列 {col.Name} の絞り込みの値";
            switch (kind)
            {
                case Kind.Number:
                    return Num(col, NumberOf(v, what), b);
                case Kind.Bool:
                    var t = v.ToLowerInvariant();
                    if (!new[] { "true", "false", "1", "0", "はい", "いいえ" }.Contains(t)) throw Bad($"{what}: {JsJson.Shown(v, 40)} は真偽ではありません");
                    return b.Add(t == "true" || t == "1" || t == "はい", "boolean");
                default:
                    return b.Add(v, "text");
            }
        }

        /// <summary><c>include</c> / <c>exclude</c> of a value list (<c>""</c> = blank).</summary>
        private string? Set(ColumnInfo col, Kind kind, JsonElement? set, Binder b)
        {
            if (JsJson.IsNullish(set)) return null;
            if (!JsJson.IsObject(set)) throw Bad($"{Rel}: 列 {col.Name} の set はオブジェクトで送ってください");
            var modeValue = JsJson.Get(set!.Value, "mode");
            var mode = JsJson.IsNullish(modeValue) ? "include" : JsJson.Text(modeValue);
            if (mode != "include" && mode != "exclude")
            {
                throw Bad($"{Rel}: 列 {col.Name} の set.mode {JsJson.Shown(modeValue, 40)} は使えません（include か exclude）");
            }
            var list = JsJson.Get(set.Value, "values");
            if (!list.HasValue || list.Value.ValueKind != JsonValueKind.Array) throw Bad($"{Rel}: 列 {col.Name} の set.values は配列で送ってください");
            if (list.Value.GetArrayLength() > MaxFilterValues)
            {
                throw Bad($"{Rel}: 列 {col.Name} の絞り込みの値が多すぎます（{MaxFilterValues.ToString("N0", CultureInfo.InvariantCulture)} 個まで）");
            }
            var values = list.Value.EnumerateArray().Select(v => TextOf(v, $"{Rel}: 列 {col.Name} の絞り込みの値")).ToList();
            var blank = values.Contains("");
            var others = values.Where(v => v != "").ToList();
            var x = Q(col);
            var terms = new List<string>();
            if (kind == Kind.Date)
            {
                // A day each, whether the column holds dates or dates and times
                foreach (var v in others)
                {
                    var day = DateKeyOf(v, $"{Rel}: 列 {col.Name} の絞り込みの値");
                    terms.Add(col.Type == ColumnType.Date ? $"{x} = {b.Add(day, "date")}" : $"({x} >= {b.Add(day, "date")} AND {x} < {b.Add(NextDay(day), "date")})");
                }
            }
            else if (others.Count > 0)
            {
                Orderable(col, "値の一覧での絞り込み");
                terms.Add($"{x} IN ({string.Join(", ", others.Select(v => SetValue(col, kind, v, b)))})");
            }
            if (mode == "include")
            {
                if (blank) terms.Add(Blank(col, kind));
                return terms.Count > 0 ? $"({string.Join(" OR ", terms)})" : "1 = 0";
            }
            // exclude: what is not picked (a NULL is not "in" a list: it stays unless blank is excluded)
            string? part = null;
            if (blank) part = $"NOT {Blank(col, kind)}";
            else if (terms.Count > 0) part = $"{x} IS NULL";
            if (terms.Count == 0) return part;
            var notIn = $"NOT ({string.Join(" OR ", terms)})";
            return blank ? $"({part} AND {notIn})" : $"({part} OR {notIn})";
        }

        private static readonly Dictionary<string, string> Operators = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            [">"] = ">", [">="] = ">=", ["<"] = "<", ["<="] = "<=", ["="] = "=", ["!="] = "<>",
        };

        private string NumberCondition(ColumnInfo col, JsonElement c, Binder b)
        {
            var x = Q(col);
            var what = $"{Rel}: 列 {col.Name} の条件";
            var mode = JsJson.Get(c, "mode");
            switch (JsJson.Text(mode))
            {
                case "blank":
                    return $"{x} IS NULL";
                case "notBlank":
                    return $"{x} IS NOT NULL";
                case "range":
                    var min = Num(col, NumberOf(JsJson.Get(c, "min"), what), b);
                    return $"({x} >= {min} AND {x} <= {Num(col, NumberOf(JsJson.Get(c, "max"), what), b)})";
                case "comparison":
                    var op = JsJson.Get(c, "operator");
                    var text = JsJson.Text(op);
                    if (text == null || !Operators.TryGetValue(text, out var sql)) throw Bad($"{what}: operator {JsJson.Shown(op, 20)} は使えません");
                    return $"{x} {sql} {Num(col, NumberOf(JsJson.Get(c, "value"), what), b)}";
                default:
                    throw Bad($"{what}: mode {JsJson.Shown(mode, 20)} は使えません");
            }
        }

        private string TextCondition(ColumnInfo col, Kind kind, JsonElement c, Binder b)
        {
            var what = $"{Rel}: 列 {col.Name} の条件";
            var mode = JsJson.Get(c, "mode");
            var m = JsJson.Text(mode);
            if (m == "blank") return Blank(col, kind);
            if (m == "notBlank") return $"NOT {Blank(col, kind)}";
            if (kind == Kind.Bool) throw Bad($"{what}: 真偽の列は、値の一覧か空・空でないで絞ります");
            var v = TextOf(JsJson.Get(c, "value"), what);
            var e = EscapeLike(v);
            switch (m)
            {
                case "contains":
                    return Like(col, $"%{e}%", b);
                case "startsWith":
                    return Like(col, $"{e}%", b);
                case "endsWith":
                    return Like(col, $"%{e}", b);
                case "equals":
                    return Like(col, e, b);
                default:
                    throw Bad($"{what}: mode {JsJson.Shown(mode, 20)} は使えません");
            }
        }

        private string DateCondition(ColumnInfo col, JsonElement c, Binder b)
        {
            var x = Q(col);
            var what = $"{Rel}: 列 {col.Name} の条件";
            string Day(string key) => DateKeyOf(JsJson.Get(c, key), what);
            var mode = JsJson.Get(c, "mode");
            switch (JsJson.Text(mode))
            {
                case "blank":
                    return $"{x} IS NULL";
                case "notBlank":
                    return $"{x} IS NOT NULL";
                case "range":
                    {
                        var from = Day("from");
                        var to = Day("to");
                        if (string.CompareOrdinal(from, to) > 0) (from, to) = (to, from);
                        return $"({x} >= {b.Add(from, "date")} AND {x} < {b.Add(NextDay(to), "date")})";
                    }
                case "onOrAfter":
                    return $"{x} >= {b.Add(Day("value"), "date")}";
                case "onOrBefore":
                    return $"{x} < {b.Add(NextDay(Day("value")), "date")}";
                case "equals":
                    {
                        var d = Day("value");
                        return $"({x} >= {b.Add(d, "date")} AND {x} < {b.Add(NextDay(d), "date")})";
                    }
                case "notEquals":
                    {
                        var d = Day("value");
                        return $"({x} < {b.Add(d, "date")} OR {x} >= {b.Add(NextDay(d), "date")})";
                    }
                case "preset":
                    throw Bad($"{what}: 今日・今月などは、ブラウザで日付の範囲にしてから送ってください");
                default:
                    throw Bad($"{what}: mode {JsJson.Shown(mode, 20)} は使えません");
            }
        }

        private static readonly Dictionary<string, Kind> FilterKinds = new Dictionary<string, Kind>(StringComparer.Ordinal)
        {
            ["numberSet"] = Kind.Number, ["textSet"] = Kind.Text, ["dateSet"] = Kind.Date,
        };

        /// <summary>One column's filter (<c>numberSet</c>, <c>textSet</c>, <c>dateSet</c>: the kinds DevBI's table sets).</summary>
        private List<string> Filter(string name, JsonElement value, Binder b)
        {
            var col = Column(name, "絞り込みの列");
            if (value.ValueKind != JsonValueKind.Object) throw Bad($"{Rel}: 列 {name} の絞り込みはオブジェクトで送ってください");
            var kindValue = JsJson.Get(value, "kind");
            var kindName = JsJson.Text(kindValue);
            if (kindName == null || !FilterKinds.TryGetValue(kindName, out var fallback))
            {
                throw Bad($"{Rel}: 列 {name} の絞り込みの kind {JsJson.Shown(kindValue, 20)} は使えません（numberSet・textSet・dateSet）");
            }
            var kind = KindOf(col, fallback);
            var fits = kindName == "numberSet" ? kind == Kind.Number : kindName == "dateSet" ? kind == Kind.Date : kind == Kind.Text || kind == Kind.Bool;
            if (!fits) throw Bad($"{Rel}: 列 {name} は {kindName} では絞れません（列の型が違います）");
            var output = new List<string>();
            var c = JsJson.Get(value, "condition");
            if (!JsJson.IsNullish(c))
            {
                if (!JsJson.IsObject(c)) throw Bad($"{Rel}: 列 {name} の condition はオブジェクトで送ってください");
                output.Add(kind == Kind.Number ? NumberCondition(col, c!.Value, b) : kind == Kind.Date ? DateCondition(col, c!.Value, b) : TextCondition(col, kind, c!.Value, b));
            }
            var s = Set(col, kind, JsJson.Get(value, "set"), b);
            if (s != null) output.Add(s);
            return output;
        }

        /// <summary>
        /// The WHERE of the table's filters and search box. <paramref name="except"/>: a column whose own filter is left
        /// out (its list of values shows what the other filters leave).
        /// </summary>
        public List<string> Where(JsonElement body, Binder b, string? except = null)
        {
            var output = new List<string>();
            var filters = JsJson.Get(body, "columnFilters");
            if (!JsJson.IsNullish(filters))
            {
                if (!JsJson.IsObject(filters)) throw Bad($"{Rel}: columnFilters はオブジェクトで送ってください");
                foreach (var pair in JsJson.Entries(filters!.Value))
                {
                    if (pair.Key != except) output.AddRange(Filter(pair.Key, pair.Value, b));
                }
            }
            var text = JsJson.Get(body, "globalText");
            if (!JsJson.IsNullish(text))
            {
                var t = SqlText.Trim(TextOf(text, $"{Rel}: globalText"));
                // The text columns only: a number's or a date's text in the database is not what the table shows.
                var cols = Columns.Where(c => c.Type == ColumnType.String || c.Type == null).ToList();
                if (t.Length > 0) output.Add(cols.Count > 0 ? $"({string.Join(" OR ", cols.Select(c => Like(c, $"%{EscapeLike(t)}%", b)))})" : "1 = 0");
            }
            return output;
        }

        /// <summary>Text, or a column whose type only its values tell (blanks may be '' there too).</summary>
        private static Kind Textish(ColumnInfo col) => col.Type == ColumnType.String || col.Type == null ? Kind.Text : Kind.Number;

        /// <summary>The order of one column: blanks last whichever way (as the grid sorts), then the values.</summary>
        private IEnumerable<string> SortBy(ColumnInfo col, bool desc)
        {
            Orderable(col, "並べ替え");
            return new[] { $"CASE WHEN {Blank(col, Textish(col))} THEN 1 ELSE 0 END", $"{Q(col)} {(desc ? "DESC" : "ASC")}" };
        }

        /// <summary>A <c>-- key:</c> column: its exact name, else the one column whose name differs only in case.</summary>
        public ColumnInfo KeyColumn(string name)
        {
            if (byName.TryGetValue(name, out var exact)) return exact;
            var loose = Columns.Where(c => c.Name.ToLowerInvariant() == name.ToLowerInvariant()).ToList();
            if (loose.Count == 1) return loose[0];
            return Column(name, "-- key: の列");
        }

        /// <summary>
        /// ORDER BY: the viewer's sort, else the dataset's own ORDER BY when it names result columns, then the
        /// <c>-- key:</c> columns (one order for every page).
        /// </summary>
        public List<string> OrderBy(JsonElement? sort, IReadOnlyList<OrderItem>? own, IReadOnlyList<string> key)
        {
            var output = new List<string>();
            var used = new HashSet<string>(StringComparer.Ordinal);
            if (!JsJson.IsNullish(sort))
            {
                if (sort!.Value.ValueKind != JsonValueKind.Array) throw Bad($"{Rel}: sort は配列で送ってください");
                if (sort.Value.GetArrayLength() > Columns.Count) throw Bad($"{Rel}: sort が多すぎます");
                foreach (var s in sort.Value.EnumerateArray())
                {
                    if (s.ValueKind != JsonValueKind.Object) throw Bad($"{Rel}: sort の要素は {{ columnKey, direction }} で送ってください");
                    var col = Column(JsJson.Get(s, "columnKey"), "並べ替えの列");
                    var direction = JsJson.Get(s, "direction");
                    var d = JsJson.Text(direction);
                    if (d != "asc" && d != "desc") throw Bad($"{Rel}: 並べ替えの向き {JsJson.Shown(direction, 20)} は使えません（asc か desc）");
                    if (!used.Add(col.Name)) continue;
                    output.AddRange(SortBy(col, d == "desc"));
                }
            }
            // Then the dataset's own order (rows the viewer's sort ties keep it, as in the browser), then the key.
            if (own != null)
            {
                foreach (var (col, desc, nulls) in OwnOrder(own) ?? new List<(ColumnInfo, bool, string?)>())
                {
                    if (!used.Add(col.Name)) continue;
                    output.Add($"{Q(col)} {(desc ? "DESC" : "ASC")}{(nulls != null ? " NULLS " + nulls : "")}");
                }
            }
            foreach (var k in key)
            {
                var col = KeyColumn(k);
                if (!used.Add(col.Name)) continue;
                output.Add($"{Q(col)} ASC");
            }
            return output;
        }

        /// <summary>The dataset's ORDER BY as result columns, or null when one item is not one.</summary>
        public List<(ColumnInfo col, bool desc, string? nulls)>? OwnOrder(IReadOnlyList<OrderItem> own)
        {
            var output = new List<(ColumnInfo, bool, string?)>();
            foreach (var item in own)
            {
                ColumnInfo? col;
                if (item.Position != null) col = item.Position >= 1 && item.Position <= Columns.Count ? Columns[(int)item.Position - 1] : null;
                else
                {
                    var loose = Columns.Where(c => c.Name.ToLowerInvariant() == item.Name!.ToLowerInvariant()).ToList();
                    col = byName.TryGetValue(item.Name!, out var exact) ? exact : loose.Count == 1 ? loose[0] : null;
                }
                if (col == null) return null;
                output.Add((col, item.Desc, item.Nulls));
            }
            return output;
        }

        /// <summary>
        /// A column's values as its filter's list has them: a column of dates and times by day, and every blank text as
        /// NULL (one blank in the list, whether NULL, '' or spaces).
        /// </summary>
        public (string expr, bool byDay) Listed(ColumnInfo col)
        {
            Orderable(col, "値の一覧");
            if (col.Type == ColumnType.Timestamp) return (DayOf(col), true);
            if (Textish(col) == Kind.Text) return ($"CASE WHEN {Blank(col, Kind.Text)} THEN NULL ELSE {Q(col)} END", false);
            return (Q(col), false);
        }

        /// <summary>A day of a column that holds dates and times (a moment with its offset: its day in UTC, as DevBI shows it).</summary>
        public static string DayOf(ColumnInfo col)
        {
            var x = Q(col);
            return BaseOf(col) == "datetimeoffset" ? $"CAST(SWITCHOFFSET({x}, '+00:00') AS date)" : $"CAST({x} AS date)";
        }

        /// <summary><c>SUM(x)</c> and the others, as SQL Server adds up without running over (SUM(int), AVG of whole numbers).</summary>
        public string Aggregate(ColumnInfo col, string fn)
        {
            var x = Q(col);
            var numeric = col.Type == null || col.Type == ColumnType.Int || col.Type == ColumnType.Float;
            if ((fn == "sum" || fn == "avg") && !numeric) throw Bad($"{Rel}: 列 {col.Name} は数ではないので {fn} できません");
            if ((fn == "min" || fn == "max") && col.Type == ColumnType.Bool) throw Bad($"{Rel}: 列 {col.Name} は真偽なので {fn} できません");
            if (fn == "min" || fn == "max") Orderable(col, fn);
            switch (fn)
            {
                case "count":
                    return "COUNT(*)";
                case "sum":
                    return col.Type == ColumnType.Int ? $"SUM(CAST({x} AS bigint))" : $"SUM({x})";
                case "avg":
                    // AVG of whole numbers drops the fraction
                    return $"AVG(CAST({x} AS float))";
                default:
                    return $"{fn.ToUpperInvariant()}({x})";
            }
        }

        /// <summary>The <c>aggs</c> of <c>api/aggregate</c>: <c>{ "金額": ["sum", "max"] }</c>, checked.</summary>
        public List<(ColumnInfo col, string fn)> AggregatesOf(JsonElement? aggs)
        {
            if (!JsJson.IsObject(aggs)) throw Bad($"{Rel}: aggs は {{ \"列\": [\"sum\", …] }} の形で送ってください");
            var output = new List<(ColumnInfo, string)>();
            foreach (var pair in JsJson.Entries(aggs!.Value))
            {
                var col = Column(pair.Key, "集計の列");
                if (pair.Value.ValueKind != JsonValueKind.Array) throw Bad($"{Rel}: aggs の {pair.Key} は [\"sum\", …] の配列で送ってください");
                // new Set(fns): each text once (other values fail below anyway)
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (var fn in pair.Value.EnumerateArray())
                {
                    if (fn.ValueKind != JsonValueKind.String || seen.Add(fn.GetString()!))
                    {
                        var name = fn.ValueKind == JsonValueKind.String ? fn.GetString() : null;
                        if (name == null || !Aggregates.Contains(name)) throw Bad($"{Rel}: 集計 {JsJson.Shown(fn, 20)} は使えません（{string.Join("・", Aggregates)}）");
                        output.Add((col, name));
                    }
                }
            }
            if (output.Count > 200) throw Bad($"{Rel}: 集計が多すぎます（200 まで）");
            return output;
        }

        /// <summary>
        /// One statement of a server-side table's request: <c>SELECT &lt;select&gt; FROM (&lt;the dataset&gt;) devbi_d &lt;tail&gt;</c>,
        /// with the dataset's own parameters bound first (its <c>:name</c> read from its text; the mark where the tail goes
        /// is a comment), then DevBI's values after them. Throws <see cref="DatasetException"/> (400) for too many values.
        /// </summary>
        public static BoundSql Wrapped(Dataset dataset, WrapParts parts, IEnumerable<KeyValuePair<string, object?>> parameters, Viewer? viewer, bool rowLevel, string select, Func<Binder, string> tail)
        {
            var rel = $"api/{dataset.Name}.sql";
            var mark = $"/*devbi:{Guid.NewGuid():N}*/";
            var bound = dataset.WithSql(SqlWrap.Statement(parts, select, mark)).BindAs(parameters, viewer, rowLevel);
            var b = new Binder(bound.Values);
            var at = bound.Sql.IndexOf(mark, StringComparison.Ordinal);
            if (at < 0) throw new DatasetException($"{rel}: 包んだ SQL を作れませんでした", 500);
            var sql = bound.Sql.Substring(0, at) + tail(b) + bound.Sql.Substring(at + mark.Length);
            if (b.Params.Count > ParamLines.MaxPlaceholders)
            {
                throw Bad($"{rel}: 値が多すぎます（パラメーターと表の絞り込みを合わせて {ParamLines.MaxPlaceholders.ToString("N0", CultureInfo.InvariantCulture)} 個まで。値の一覧で選ぶ数を減らしてください）");
            }
            return new BoundSql(sql, b.Params);
        }

        /// <summary>The list's search box (<c>api/values</c>'s <c>search</c>): text columns only.</summary>
        public string? Search(ColumnInfo col, JsonElement? text, Binder b)
        {
            if (JsJson.IsNullish(text)) return null;
            var t = SqlText.Trim(TextOf(text, $"{Rel}: search"));
            if (t.Length == 0) return null;
            if (KindOf(col, Kind.Text) != Kind.Text) throw Bad($"{Rel}: search で探せるのは文字の列だけです（{col.Name}）");
            return Like(col, $"%{EscapeLike(t)}%", b);
        }
    }
}
