// The C# code reads, checks and binds SQL files the way the TypeScript code does: packages/server/test/
// sqlserver-parity.test.ts writes the TypeScript answers to packages/server/test/fixtures/sqlserver-cases.json.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace DevBI.Server.Tests
{
    public class ParityTests
    {
        private static readonly JsonSerializerOptions Readable = new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        private static readonly JsonNode Cases = JsonNode.Parse(File.ReadAllText(Path.Combine(Repo.Root, "packages", "server", "test", "fixtures", "sqlserver-cases.json")))!;

        private static JsonObject ErrorOf(Exception e) =>
            e is DatasetException d ? new JsonObject { ["error"] = d.Message, ["status"] = d.Status } : new JsonObject { ["error"] = e.Message };

        private static JsonArray Strings(IEnumerable<string> items) => new JsonArray(items.Select(s => (JsonNode?)JsonValue.Create(s)).ToArray());

        private static JsonNode? Value(object? v) =>
            v switch
            {
                null => null,
                string s => JsonValue.Create(s),
                // past 2^53 JavaScript writes the double (1152921504606847000 for 2^60): the same number
                long l when l > 9007199254740991 || l < -9007199254740991 => JsonValue.Create((double)l),
                long l => JsonValue.Create(l),
                double d => JsonValue.Create(d),
                bool b => JsonValue.Create(b),
                System.Collections.IList list => new JsonArray(list.Cast<object?>().Select(Value).ToArray()),
                _ => throw new InvalidOperationException(v.GetType().Name),
            };

        /// <summary>A parameter as api/schema writes it.</summary>
        private static JsonNode ParameterJson(DatasetParameter p)
        {
            using var stream = new MemoryStream();
            using (var w = new System.Text.Json.Utf8JsonWriter(stream)) p.WriteJson(w);
            return JsonNode.Parse(stream.ToArray())!;
        }

        /// <summary>Each case's answer from the C# code next to the TypeScript one; the cases that differ.</summary>
        private static void Compare(string group, Func<JsonObject, (string label, JsonNode? expected, JsonNode? actual)> check)
        {
            var differ = new List<string>();
            var cases = Cases[group]!.AsArray();
            foreach (var c in cases)
            {
                var (label, expected, actual) = check(c!.AsObject());
                if (!JsonNode.DeepEquals(expected, actual)) differ.Add($"{label}\n  TypeScript: {expected?.ToJsonString(Readable)}\n  C#:         {actual?.ToJsonString(Readable)}");
            }
            Assert.True(differ.Count == 0, $"{differ.Count} / {cases.Count} differ:\n" + string.Join("\n", differ));
            Assert.NotEmpty(cases);
        }

        [Fact]
        public void SplitsFilesIntoStatements()
        {
            Compare("statements", c =>
            {
                var text = c["text"]!.GetValue<string>();
                var actual = new JsonArray(SqlText.SplitStatements(text).Select(s => (JsonNode?)new JsonObject { ["sql"] = s.Sql, ["title"] = s.Title, ["line"] = s.Line }).ToArray());
                return (JsonSerializer.Serialize(text), c["statements"], actual);
            });
        }

        [Fact]
        public void FindsWhatIsNotReadOnly()
        {
            Compare("problems", c =>
            {
                var sql = c["sql"]!.GetValue<string>();
                var p = SqlText.ReadOnlyProblem(sql);
                return (JsonSerializer.Serialize(sql), c["problem"], p == null ? null : new JsonObject { ["code"] = p.Code, ["word"] = p.Word });
            });
        }

        [Fact]
        public void FindsParameters()
        {
            Compare("parameters", c =>
            {
                var sql = c["sql"]!.GetValue<string>();
                var actual = new JsonArray(SqlText.Parameters(sql).Select(p => (JsonNode?)new JsonObject { ["name"] = p.Name, ["start"] = p.Start, ["end"] = p.End }).ToArray());
                return (JsonSerializer.Serialize(sql), c["parameters"], actual);
            });
        }

        [Fact]
        public void ReadsFiles()
        {
            Compare("datasets", c =>
            {
                var name = c["name"]!.GetValue<string>();
                var text = c["text"]!.GetValue<string>();
                JsonNode? snapshot;
                try
                {
                    var times = Dataset.SnapshotOf(text, name);
                    snapshot = times == null ? null : Strings(times);
                }
                catch (DatasetException e)
                {
                    snapshot = ErrorOf(e);
                }
                JsonNode dataset;
                try
                {
                    var d = Dataset.Parse(name, text);
                    dataset = new JsonObject
                    {
                        ["description"] = d.Description,
                        ["connection"] = d.Connection,
                        ["snapshot"] = d.Snapshot == null ? null : Strings(d.Snapshot),
                        ["sql"] = d.Sql,
                        ["params"] = Strings(d.Params),
                        ["parameters"] = new JsonArray(d.Parameters.Select(p => (JsonNode?)ParameterJson(p)).ToArray()),
                        ["key"] = d.Key == null ? null : Strings(d.Key),
                        ["user"] = d.User == null ? null : Strings(d.User),
                        ["roles"] = d.Roles == null ? null : Strings(d.Roles),
                        ["access"] = d.Access,
                    };
                }
                catch (DatasetException e)
                {
                    dataset = ErrorOf(e);
                }
                var expected = new JsonObject { ["header"] = c["header"]!.DeepClone(), ["dataset"] = c["dataset"]!.DeepClone() };
                var actual = new JsonObject { ["header"] = new JsonObject { ["connection"] = Dataset.ConnectionOf(text), ["snapshot"] = snapshot }, ["dataset"] = dataset };
                return (name, expected, actual);
            });
        }

        [Fact]
        public void ReadsTheLinesThatSayWhoMayRead()
        {
            Compare("access", c =>
            {
                var text = c["text"]!.GetValue<string>();
                JsonNode lines;
                try
                {
                    var l = Access.Read(text, "api/x.sql");
                    lines = new JsonObject { ["roles"] = l.Roles == null ? null : Strings(l.Roles), ["access"] = l.Access };
                }
                catch (AccessLineException e)
                {
                    lines = new JsonObject { ["error"] = e.Message };
                }
                var expected = new JsonObject { ["lines"] = c["lines"]!.DeepClone(), ["signal"] = c["signal"]?.DeepClone() };
                var actual = new JsonObject { ["lines"] = lines, ["signal"] = Access.RowLevelSignal(text) };
                return (JsonSerializer.Serialize(text), expected, actual);
            });
        }

        private static readonly DateTime Epoch = new DateTime(1970, 1, 1);

        /// <summary>A value of access/user.sql's row as SqlServerQuery hands it over: dates as days, timestamps as microseconds since 1970.</summary>
        private static object? CellOf(JsonNode? v, ColumnType type)
        {
            if (v == null) return null;
            var culture = System.Globalization.CultureInfo.InvariantCulture;
            switch (type)
            {
                case ColumnType.Date:
                    return (int)(DateTime.ParseExact(v.GetValue<string>(), "yyyy-MM-dd", culture) - Epoch).TotalDays;
                case ColumnType.Timestamp:
                    return (DateTime.ParseExact(v.GetValue<string>(), new[] { "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm:ss.fff" }, culture, System.Globalization.DateTimeStyles.None) - Epoch).Ticks / 10;
                case ColumnType.Int:
                    return v.GetValue<long>();
                case ColumnType.Float:
                    return v.GetValue<double>();
                case ColumnType.Bool:
                    return v.GetValue<bool>();
                default:
                    return v.GetValue<string>();
            }
        }

        [Fact]
        public void ReadsTheRowOfAccessUserSql()
        {
            Compare("tableUsers", c =>
            {
                var columns = c["columns"]!.AsArray()
                    .Select(x => new ResultColumn(x!["name"]!.GetValue<string>(), Enum.Parse<ColumnType>(x["type"]!.GetValue<string>(), ignoreCase: true)))
                    .ToList();
                var row = c["row"] is JsonArray values ? values.Select((v, i) => CellOf(v, columns[i].Type)).ToArray() : null;
                JsonNode user;
                try
                {
                    var t = Access.TableUserOf(columns, row);
                    var attrs = new JsonObject();
                    foreach (var pair in t.Attrs) attrs[pair.Key] = Value(pair.Value);
                    user = new JsonObject { ["attrs"] = attrs, ["roles"] = Strings(t.Roles) };
                }
                catch (ArgumentException e)
                {
                    user = ErrorOf(e);
                }
                return ($"{c["columns"]!.ToJsonString(Readable)} {c["row"]?.ToJsonString(Readable)}", c["user"]!.DeepClone(), user);
            });
        }

        /// <summary>A JSON value as the API reads it from a request.</summary>
        private static object? ValueOf(JsonNode? v) => DevBIApi.ValueOf(JsonDocument.Parse(v?.ToJsonString() ?? "null").RootElement);

        [Fact]
        public void BindsParameters()
        {
            Compare("binds", c =>
            {
                var text = c["text"]!.GetValue<string>();
                // the values as the API reads them from a request's JSON
                var values = c["values"]!.AsObject().Select(p => new KeyValuePair<string, object?>(p.Key, ValueOf(p.Value))).ToList();
                // the user as the host hands it over
                DevBIUser? user = null;
                if (c["user"] is JsonObject u)
                {
                    user = new DevBIUser { Id = u["id"]!.GetValue<string>() };
                    if (u["attrs"] is JsonObject attrs)
                    {
                        foreach (var a in attrs) user.Attributes[a.Key] = ValueOf(a.Value);
                    }
                }
                var rowLevel = c["rowLevel"]?.GetValue<bool>() ?? false;
                JsonNode bound;
                try
                {
                    var b = Dataset.Parse("x", text).Bind(values, user, rowLevel);
                    bound = new JsonObject { ["sql"] = b.Sql, ["values"] = new JsonArray(b.Values.Select(Value).ToArray()) };
                }
                catch (DatasetException e)
                {
                    bound = ErrorOf(e);
                }
                return ($"{text} {c["values"]!.ToJsonString()}", c["bound"], bound);
            });
        }

        [Fact]
        public void FindsWhatAnActionMayWrite()
        {
            Compare("writeStatements", c =>
            {
                var sql = c["sql"]!.GetValue<string>();
                var (kind, p) = SqlText.WriteStatement(sql);
                var expected = new JsonObject { ["kind"] = c["kind"]?.DeepClone(), ["problem"] = c["problem"]?.DeepClone() };
                var actual = new JsonObject { ["kind"] = kind, ["problem"] = p == null ? null : new JsonObject { ["code"] = p.Code, ["word"] = p.Word } };
                return (JsonSerializer.Serialize(sql), expected, actual);
            });
        }

        [Fact]
        public void TellsAnInsertOfOneRow()
        {
            Compare("insertsOneRow", c =>
            {
                var sql = c["sql"]!.GetValue<string>();
                return (JsonSerializer.Serialize(sql), c["one"], JsonValue.Create(SqlText.InsertsOneRow(sql)));
            });
        }

        [Fact]
        public void ReadsActionFiles()
        {
            Compare("actions", c =>
            {
                var name = c["name"]!.GetValue<string>();
                var text = c["text"]!.GetValue<string>();
                JsonNode action;
                try
                {
                    var a = ActionFile.Parse(name, text);
                    action = new JsonObject
                    {
                        ["description"] = a.Description,
                        ["connection"] = a.Connection,
                        ["sql"] = a.Sql,
                        ["kind"] = a.Kind,
                        ["params"] = Strings(a.Params),
                        ["user"] = a.User == null ? null : Strings(a.User),
                        ["roles"] = Strings(a.Roles),
                        ["expect"] = a.Expect == null ? null : new JsonObject { ["min"] = a.Expect.Min, ["max"] = a.Expect.Max, ["text"] = a.Expect.Text },
                        ["logValues"] = a.LogValues,
                        ["parameters"] = new JsonArray(a.Parameters.Select(p => (JsonNode?)ParameterJson(p)).ToArray()),
                    };
                }
                catch (DatasetException e)
                {
                    action = ErrorOf(e);
                }
                return (name, c["action"], action);
            });
        }

        [Fact]
        public void ChecksTheValuesSentForAnAction()
        {
            Compare("actionValues", c =>
            {
                var text = c["text"]!.GetValue<string>();
                var sent = c["sent"]!.AsObject().Select(p => new KeyValuePair<string, object?>(p.Key, ValueOf(p.Value))).ToList();
                JsonNode result;
                try
                {
                    var (values, checkedValues) = ActionFile.Parse("x", text).Values(sent);
                    var v = new JsonObject();
                    foreach (var p in values) v[p.Key] = Value(p.Value);
                    var ch = new JsonObject();
                    foreach (var p in checkedValues) ch[p.Key] = Value(p.Value);
                    result = new JsonObject { ["values"] = v, ["checked"] = ch };
                }
                catch (DatasetException e)
                {
                    var error = ErrorOf(e);
                    error["param"] = e is ActionValueException a ? a.Param : null;
                    result = error;
                }
                return ($"{text} {c["sent"]!.ToJsonString()}", c["values"], result);
            });
        }

        [Fact]
        public void RefusesAnotherSitesPage()
        {
            Compare("crossSites", c =>
            {
                var headers = c["headers"]!.AsObject();
                var host = c["host"]?.GetValue<string>();
                var allowed = new HashSet<string>(c["allowed"]!.AsArray().Select(a => a!.GetValue<string>()));
                var problem = DevBIApi.CrossSiteProblem(headers["origin"]?.GetValue<string>(), headers["sec-fetch-site"]?.GetValue<string>(), host, allowed);
                // (the option is named as the C# host has it)
                var actual = problem?.Replace("DevBIOptions.AllowedOrigins に書きます", "allowedOrigins（devbi-serve は --allowed-origin）に書きます");
                return (headers.ToJsonString() + " " + host, c["problem"], actual == null ? null : JsonValue.Create(actual));
            });
        }

        [Fact]
        public void CutsDatasetsToWrapThem()
        {
            Compare("wraps", c =>
            {
                var sql = c["sql"]!.GetValue<string>();
                JsonNode parts;
                try
                {
                    var p = SqlWrap.Parts(sql);
                    parts = new JsonObject
                    {
                        ["head"] = p.Head,
                        ["body"] = p.Body,
                        ["option"] = p.Option,
                        ["order"] = p.Order == null ? null : new JsonArray(p.Order.Select(o => (JsonNode?)OrderJson(o)).ToArray()),
                        ["orderNotByColumns"] = p.OrderNotByColumns,
                    };
                }
                catch (WrapException e)
                {
                    parts = new JsonObject { ["error"] = e.Message };
                }
                return (JsonSerializer.Serialize(sql), c["parts"], parts);
            });
        }

        /// <summary>An ORDER BY item as the TypeScript code writes it (only the keys it has).</summary>
        private static JsonObject OrderJson(OrderItem o)
        {
            var j = new JsonObject();
            if (o.Position != null) j["position"] = o.Position.Value;
            else j["name"] = o.Name;
            if (o.Quoted) j["quoted"] = true;
            j["desc"] = o.Desc;
            if (o.Nulls != null) j["nulls"] = o.Nulls;
            return j;
        }

        [Fact]
        public void WritesTheServerSideTablesStatements()
        {
            Compare("serverSide", c =>
            {
                var what = c["what"]!.GetValue<string>();
                var bodyText = c["body"]!.ToJsonString();
                JsonNode statement;
                try
                {
                    using var doc = JsonDocument.Parse(bodyText);
                    var body = doc.RootElement;
                    var dataset = Dataset.Parse("x", c["text"]?.GetValue<string>() ?? SsText);
                    var parts = SqlWrap.Parts(dataset.Sql);
                    var columns = c["columns"] is JsonArray cols ? cols.Select(x => ColumnOf(x!)).ToList() : SsColumns.AsArray().Select(x => ColumnOf(x!)).ToList();
                    var ss = new ServerSideSql(columns, "api/x.sql");
                    var paramsNode = c["body"]!["params"] ?? (c["text"] != null ? new JsonObject() : SsParams);
                    var parameters = paramsNode.AsObject().Select(p => new KeyValuePair<string, object?>(p.Key, ValueOf(p.Value))).ToList();
                    DevBIUser? user = null;
                    if (c["user"] is JsonObject u)
                    {
                        user = new DevBIUser { Id = u["id"]!.GetValue<string>() };
                        if (u["attrs"] is JsonObject attrs) foreach (var a in attrs) user.Attributes[a.Key] = ValueOf(a.Value);
                    }
                    var viewer = Viewer.Of(user);
                    var key = dataset.Key ?? new string[0];
                    BoundSql St(string select, Func<Binder, string> tail) => ServerSideSql.Wrapped(dataset, parts, parameters, viewer, false, select, tail);
                    JsonElement? Get(string name) => JsJson.Get(body, name);
                    BoundSql? bound;
                    switch (what)
                    {
                        case "rows":
                            var start = Get("start")!.Value.GetInt64();
                            var end = Get("end")!.Value.GetInt64();
                            bound = St("*", b => SqlWrap.Tail(ss.Where(body, b), ss.OrderBy(Get("sort"), parts.Order, key), start, Math.Max(end - start, 1)));
                            break;
                        case "count":
                            bound = St("COUNT(*) AS devbi_n", b => SqlWrap.Tail(ss.Where(body, b)));
                            break;
                        case "values":
                            var col = ss.Column(Get("column"), "column");
                            var (expr, _) = ss.Listed(col);
                            var limit = Get("limit")?.GetInt32() ?? 1000;
                            bound = St($"DISTINCT {expr} AS devbi_v", b =>
                            {
                                var where = ss.Where(body, b, col.Name);
                                var search = ss.Search(col, Get("search"), b);
                                if (search != null) where.Add(search);
                                return SqlWrap.Tail(where, new[] { "devbi_v ASC" }, 0, limit + 1);
                            });
                            break;
                        case "aggregate":
                            var aggs = ss.AggregatesOf(Get("aggs"));
                            bound = aggs.Count == 0 ? new BoundSql("", new object?[0]) : St(string.Join(", ", aggs.Select((a, i) => $"{ss.Aggregate(a.col, a.fn)} AS devbi_a{i}")), b => SqlWrap.Tail(ss.Where(body, b)));
                            break;
                        default:
                            bound = St("*", b => SqlWrap.Tail(ss.Where(body, b), ss.OrderBy(Get("sort"), parts.Order, key)));
                            break;
                    }
                    statement = new JsonObject { ["sql"] = bound.Sql, ["values"] = new JsonArray(bound.Values.Select(Value).ToArray()) };
                }
                catch (DatasetException e)
                {
                    statement = ErrorOf(e);
                }
                return ($"{what} {bodyText}", c["statement"], statement);
            });
        }

        /// <summary>The dataset, its result columns and parameters of the cases without their own.</summary>
        private static string SsText => Cases["serverSideDataset"]!["text"]!.GetValue<string>();
        private static JsonNode SsColumns => Cases["serverSideDataset"]!["columns"]!;
        private static JsonNode SsParams => Cases["serverSideDataset"]!["params"]!;

        private static ColumnInfo ColumnOf(JsonNode c) =>
            new ColumnInfo(c["name"]!.GetValue<string>(), c["type"] is JsonNode t ? Enum.Parse<ColumnType>(t.GetValue<string>(), ignoreCase: true) : null, c["dbType"]?.GetValue<string>());
    }
}
