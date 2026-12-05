// A dataset's SQL wrapped for the server-side table (docs/design/sql-datasets.md 8.4): its rows filtered, sorted and
// paged by SQL Server, counted, listed per column, and added up, without reading the SQL's grammar beyond the few
// places that matter (a leading WITH, the final ORDER BY, TOP / OFFSET / FETCH, OPTION and FOR). A port of
// packages/server/src/wrap.ts for SQL Server; the same cases are checked against both (sqlserver-cases.json).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace DevBI.Server
{
    internal enum SqlTokenKind
    {
        Word,
        Name,
        String,
        Number,
        Param,
        Char,
    }

    /// <summary>A piece of a statement outside comments (<see cref="SqlText.Tokens"/>).</summary>
    internal sealed class SqlToken
    {
        public SqlToken(SqlTokenKind kind, string text, int start, int end, int depth)
        {
            Kind = kind;
            Text = text;
            Upper = text.ToUpperInvariant();
            Start = start;
            End = end;
            Depth = depth;
        }

        public SqlTokenKind Kind { get; }
        public string Text { get; }

        /// <summary>The text in upper case (JavaScript's <c>toUpperCase()</c> for the words that matter, all ASCII).</summary>
        public string Upper { get; }

        public int Start { get; }
        public int End { get; }

        /// <summary>How many parentheses it is inside (a <c>(</c> and its <c>)</c> are at the depth outside them).</summary>
        public int Depth { get; }
    }

    /// <summary>SQL the server-side table cannot wrap (400).</summary>
    internal sealed class WrapException : Exception
    {
        public WrapException(string message) : base(message)
        {
        }
    }

    /// <summary>One item of the dataset's final ORDER BY, when it names a result column (or its position).</summary>
    internal sealed class OrderItem
    {
        /// <summary>The name as written, without its quotes; or null for a position.</summary>
        public string? Name { get; set; }

        /// <summary>Whether it was quoted (then it matches the result column's name exactly).</summary>
        public bool Quoted { get; set; }

        /// <summary><c>ORDER BY 2</c>: the second result column (1-based).</summary>
        public long? Position { get; set; }

        public bool Desc { get; set; }

        /// <summary><c>NULLS FIRST</c> / <c>NULLS LAST</c> as written.</summary>
        public string? Nulls { get; set; }
    }

    internal sealed class WrapParts
    {
        /// <summary><c>WITH … AS (…)</c> before the main statement, or "" (SQL Server has no WITH inside a derived table).</summary>
        public string Head { get; set; } = "";

        /// <summary>The main statement: without its final ORDER BY when nothing limits its rows, and without OPTION.</summary>
        public string Body { get; set; } = "";

        /// <summary><c>OPTION (…)</c> at the end, which goes to the end of the wrapped statement. Else "".</summary>
        public string Option { get; set; } = "";

        /// <summary>
        /// The final ORDER BY's items, when each is a result column's name or position: the order the table keeps when
        /// the viewer has not sorted. Null: none, or one with an expression or a table's column (<c>o.order_date</c>).
        /// </summary>
        public List<OrderItem>? Order { get; set; }

        /// <summary>There is a final ORDER BY that names something other than result columns.</summary>
        public bool OrderNotByColumns { get; set; }
    }

    internal static class SqlWrap
    {
        /// <summary>What may follow the final ORDER BY and limit the rows (LIMIT is a plain name in SQL Server).</summary>
        private static readonly HashSet<string> LimitingAfter = new HashSet<string>(StringComparer.Ordinal) { "OFFSET", "FETCH" };

        private static readonly HashSet<string> SetOperators = new HashSet<string>(StringComparer.Ordinal) { "UNION", "INTERSECT", "EXCEPT", "MINUS" };

        /// <summary>Words that are not a column's name in an ORDER BY (CASE …, NULL, a function's name comes before a <c>(</c>).</summary>
        private static readonly HashSet<string> Reserved = new HashSet<string>(StringComparer.Ordinal) { "CASE", "NULL", "SELECT", "COALESCE", "ISNULL", "NVL", "IIF", "CAST", "CONVERT" };

        /// <summary>The name of the derived table the dataset's rows are in.</summary>
        public const string Derived = "devbi_d";

        /// <summary>A keyword, not a name after a dot (<c>t.offset</c>).</summary>
        private static bool IsWord(IReadOnlyList<SqlToken> list, int k, HashSet<string> words) =>
            list[k].Kind == SqlTokenKind.Word && words.Contains(list[k].Upper) && !(k > 0 && list[k - 1].Text == ".");

        /// <summary>The pieces of a dataset's SQL (with its <c>:name</c> parameters still in it). Throws <see cref="WrapException"/>.</summary>
        public static WrapParts Parts(string sql)
        {
            var all = SqlText.Tokens(sql);
            var top = all.Where(t => t.Depth == 0).ToList();
            int headEnd = 0, mainFrom = 0;
            if (top.Count > 0 && top[0].Upper == "WITH")
            {
                var main = MainStart(all);
                if (main == null) throw new WrapException("先頭の WITH のあとの SELECT が見つかりません");
                headEnd = main.Start;
                mainFrom = all.IndexOf(main);
            }
            var rest = all.Skip(mainFrom).ToList();
            var restTop = rest.Where(t => t.Depth == 0).ToList();
            for (int k = 0; k < restTop.Count - 1; k++)
            {
                var next = restTop[k + 1].Upper;
                if (restTop[k].Upper == "FOR" && (next == "XML" || next == "JSON" || next == "BROWSE"))
                {
                    throw new WrapException($"FOR {next} の SQL は、サーバーで絞る表にできません");
                }
            }
            var end = sql.Length;
            var option = "";
            for (int k = 0; k < restTop.Count; k++)
            {
                if (restTop[k].Upper == "OPTION" && k + 1 < restTop.Count && restTop[k + 1].Text == "(")
                {
                    option = SqlText.Trim(sql.Substring(restTop[k].Start));
                    end = restTop[k].Start;
                    break;
                }
            }
            var inBody = restTop.Where(t => t.End <= end).ToList();
            // The last ORDER BY at the main statement's level (a window's or an aggregate's is inside parentheses).
            var orderAt = -1;
            for (int k = inBody.Count - 2; k >= 0; k--)
            {
                if (inBody[k].Upper == "ORDER" && inBody[k + 1].Upper == "BY")
                {
                    orderAt = k;
                    break;
                }
            }
            List<OrderItem>? order = null;
            var orderNotByColumns = false;
            var bodyEnd = end;
            if (orderAt >= 0)
            {
                // Its items run to the end, or to what limits the rows (OFFSET, FETCH)
                var tail = all.Where(t => t.Start >= inBody[orderAt + 1].End && t.End <= end).ToList();
                var stop = -1;
                for (int k = 0; k < tail.Count; k++)
                {
                    if (tail[k].Depth == 0 && IsWord(tail, k, LimitingAfter))
                    {
                        stop = k;
                        break;
                    }
                }
                var items = stop >= 0 ? tail.Take(stop).ToList() : tail;
                var limiting = stop >= 0 || Picks(inBody);
                order = OrderItems(items);
                orderNotByColumns = order == null;
                // Without TOP, OFFSET or FETCH, the order of a derived table's rows means nothing (and SQL Server refuses
                // it): taken out. With one of them it decides which rows are there, so it stays.
                if (!limiting) bodyEnd = inBody[orderAt].Start;
            }
            return new WrapParts
            {
                Head = TrimEnd(sql.Substring(0, headEnd)),
                Body = SqlText.Trim(sql.Substring(headEnd, bodyEnd - headEnd)),
                Option = option,
                Order = order,
                OrderNotByColumns = orderNotByColumns,
            };
        }

        /// <summary>JavaScript's <c>trimEnd()</c>.</summary>
        private static string TrimEnd(string s)
        {
            var end = s.Length;
            while (end > 0 && SqlText.IsSpace(s[end - 1])) end--;
            return s.Substring(0, end);
        }

        /// <summary>The main statement picks its rows by its ORDER BY with <c>SELECT TOP n</c> (of the whole statement, not of one SELECT of a UNION).</summary>
        private static bool Picks(IReadOnlyList<SqlToken> top)
        {
            for (int k = 0; k < top.Count; k++)
            {
                if (IsWord(top, k, SetOperators)) return false;
            }
            var select = -1;
            for (int k = 0; k < top.Count; k++)
            {
                if (top[k].Upper == "SELECT")
                {
                    select = k;
                    break;
                }
            }
            if (select < 0) return false;
            var j = select + 1;
            if (j < top.Count && (top[j].Upper == "ALL" || top[j].Upper == "DISTINCT")) j++;
            return j < top.Count && top[j].Upper == "TOP";
        }

        /// <summary>Where the main statement starts after <c>WITH a AS (…), b (x, y) AS (…)</c>.</summary>
        private static SqlToken? MainStart(IReadOnlyList<SqlToken> all)
        {
            SqlToken? At(int i) => i < all.Count ? all[i] : null;
            var k = 1;
            if (At(k)?.Upper == "RECURSIVE") k++;
            while (true)
            {
                // name [(columns)] AS [NOT] [MATERIALIZED] ( … )
                var name = At(k);
                if (name == null || (name.Kind != SqlTokenKind.Word && name.Kind != SqlTokenKind.Name)) return null;
                k++;
                if (At(k)?.Text == "(") k = Closing(all, k) + 1;
                if (At(k)?.Upper != "AS") return null;
                k++;
                if (At(k)?.Upper == "NOT") k++;
                if (At(k)?.Upper == "MATERIALIZED") k++;
                if (At(k)?.Text != "(") return null;
                k = Closing(all, k) + 1;
                if (At(k)?.Text == ",")
                {
                    k++;
                    continue;
                }
                return At(k);
            }
        }

        /// <summary>The index of the <c>)</c> that closes the <c>(</c> at index k.</summary>
        private static int Closing(IReadOnlyList<SqlToken> all, int k)
        {
            var depth = all[k].Depth;
            for (int j = k + 1; j < all.Count; j++)
            {
                if (all[j].Text == ")" && all[j].Depth == depth) return j;
            }
            return all.Count;
        }

        /// <summary>The items of an ORDER BY, when each is a name or a position with ASC / DESC / NULLS FIRST / LAST.</summary>
        private static List<OrderItem>? OrderItems(IReadOnlyList<SqlToken> items)
        {
            SqlToken? At(int i) => i < items.Count ? items[i] : null;
            var output = new List<OrderItem>();
            var k = 0;
            while (k < items.Count)
            {
                var t = items[k];
                if (t.Depth != 0) return null;
                OrderItem item;
                if (t.Kind == SqlTokenKind.Number && t.Text.All(c => c >= '0' && c <= '9')) item = new OrderItem { Position = PositionOf(t.Text) };
                else if (t.Kind == SqlTokenKind.Word && !Reserved.Contains(t.Upper)) item = new OrderItem { Name = t.Text };
                else if (t.Kind == SqlTokenKind.Name) item = new OrderItem { Name = Unquote(t.Text), Quoted = true };
                else return null;
                k++;
                if (At(k)?.Upper == "ASC" || At(k)?.Upper == "DESC") item.Desc = items[k++].Upper == "DESC";
                if (At(k)?.Upper == "NULLS" && (At(k + 1)?.Upper == "FIRST" || At(k + 1)?.Upper == "LAST"))
                {
                    item.Nulls = items[k + 1].Upper;
                    k += 2;
                }
                output.Add(item);
                if (k == items.Count) break;
                if (At(k)?.Text != ",") return null;
                k++;
            }
            return output.Count > 0 ? output : null;
        }

        /// <summary>JavaScript's <c>Number("0002")</c> for digits (a huge position matches no column).</summary>
        private static long PositionOf(string digits)
        {
            var v = double.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture);
            return v >= long.MaxValue ? long.MaxValue : (long)v;
        }

        private static string Unquote(string text)
        {
            var q = text[0];
            var close = q == '[' ? "]" : q.ToString();
            return text.Substring(1, text.Length - 2).Replace(close + close, close);
        }

        /// <summary>A result column's name in SQL Server's brackets.</summary>
        public static string QuoteName(string name) => "[" + name.Replace("]", "]]") + "]";

        /// <summary>
        /// The statement around the dataset: <c>&lt;head&gt; SELECT &lt;select&gt; FROM (&lt;body&gt;) devbi_d &lt;tail&gt; &lt;option&gt;</c>.
        /// <paramref name="tail"/> is what DevBI adds after the derived table (<see cref="Tail"/>).
        /// </summary>
        public static string Statement(WrapParts parts, string select, string tail)
        {
            var lines = new List<string>();
            if (parts.Head.Length > 0) lines.Add(parts.Head);
            // A new line after the body: one that ends in a `--` comment does not swallow the parenthesis.
            lines.Add($"SELECT {select} FROM (");
            lines.Add(parts.Body);
            lines.Add($") {Derived}");
            if (tail.Length > 0) lines.Add(tail);
            if (parts.Option.Length > 0) lines.Add(parts.Option);
            return string.Join("\n", lines);
        }

        /// <summary>WHERE, ORDER BY and the page (whole numbers the server checked, written as numbers).</summary>
        public static string Tail(IReadOnlyList<string>? where = null, IReadOnlyList<string>? orderBy = null, long? offset = null, long? limit = null)
        {
            var lines = new List<string>();
            if (where != null && where.Count > 0) lines.Add(" WHERE " + string.Join("\n   AND ", where));
            if (orderBy != null && orderBy.Count > 0) lines.Add(" ORDER BY " + string.Join(", ", orderBy));
            if (offset != null && limit != null)
            {
                if (offset < 0 || limit < 0) throw new WrapException("ページの位置が数ではありません");
                lines.Add($" OFFSET {offset.Value.ToString(CultureInfo.InvariantCulture)} ROWS FETCH NEXT {limit.Value.ToString(CultureInfo.InvariantCulture)} ROWS ONLY");
            }
            return string.Join("\n", lines);
        }
    }
}
