// The server-side table's requests (docs/design/sql-datasets.md 7.3, 8): POST …/api/rows reads one block of the
// filtered, sorted rows, …/api/values one column's values for its filter's list, …/api/aggregate the filtered rows
// added up, and …/api/query with the table's filters every row of them (its Excel). As packages/server/src/handler.ts
// answers them: the same JSON, headers, statuses and Japanese messages.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace DevBI.Server
{
    public sealed partial class DevBIApi
    {
        /// <summary>
        /// How many statements of one person's server-side tables run at once (the others wait their turn): one person
        /// scrolling fast leaves connections for the others.
        /// </summary>
        private const int PerPerson = 3;

        private const string BusyPerson = "表の読み込みが重なっています。少し待ってから、もう一度読んでください";

        /// <summary>The result columns the server-side table's requests are checked against, kept per connection and SQL text.</summary>
        private const int MaxKeptColumns = 200;

        /// <summary>Reading the statement can wait for a lock: a shorter limit than a query's, as api/describe has.</summary>
        private static readonly TimeSpan DescribeTimeout = TimeSpan.FromSeconds(20);

        // The result columns of the datasets the server-side table reads (a changed file is asked again). A failure is not kept.
        private readonly object keptLock = new object();
        private readonly Dictionary<string, (Task<IReadOnlyList<ColumnInfo>> task, LinkedListNode<string> node)> kept = new Dictionary<string, (Task<IReadOnlyList<ColumnInfo>>, LinkedListNode<string>)>(StringComparer.Ordinal);
        private readonly LinkedList<string> keptOrder = new LinkedList<string>();

        // The server-side table's statements: PerPerson at a time for one person (or address).
        private readonly object personLock = new object();
        private readonly Dictionary<string, PersonLine> personLines = new Dictionary<string, PersonLine>(StringComparer.Ordinal);

        private sealed class PersonLine
        {
            public Turns Turns { get; } = new Turns(PerPerson);

            /// <summary>Requests that hold or wait for a turn (the line goes when none is left).</summary>
            public int Users { get; set; }
        }

        /// <summary>A dataset ready to be wrapped: checked for this asker, its result columns known.</summary>
        private sealed class Wrapped
        {
            public Wrapped(string name, string connectionName, Dataset dataset, WrapParts parts, ServerSideSql ss, List<KeyValuePair<string, object?>> parameters, Viewer? viewer, bool rowLevel)
            {
                Name = name;
                ConnectionName = connectionName;
                Dataset = dataset;
                Parts = parts;
                Ss = ss;
                Parameters = parameters;
                Viewer = viewer;
                RowLevel = rowLevel;
            }

            public string Name { get; }
            public string Rel => $"api/{Name}.sql";
            public string ConnectionName { get; }
            public Dataset Dataset { get; }
            public WrapParts Parts { get; }
            public ServerSideSql Ss { get; }
            public List<KeyValuePair<string, object?>> Parameters { get; }
            public Viewer? Viewer { get; }
            public bool RowLevel { get; }
            public IReadOnlyList<string> Key => Dataset.Key ?? new string[0];

            /// <summary>The dataset wrapped: <c>SELECT &lt;select&gt; FROM (…) devbi_d &lt;tail&gt;</c>, its parameters bound first.</summary>
            public BoundSql Statement(string select, Func<Binder, string> tail) => ServerSideSql.Wrapped(Dataset, Parts, Parameters, Viewer, RowLevel, select, tail);
        }

        /// <summary>The name, the parameters and the rest of a server-side table's request (signed in is checked first).</summary>
        private async Task<(string name, List<KeyValuePair<string, object?>> parameters, JsonDocument doc)> TableRequestAsync(ApiRequest request, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            // Signed in before anything else is read (the body, the file's name).
            if (mode.On && asker.Viewer == null) throw NotSignedIn(asker);
            var doc = await JsonBodyAsync(request, cancellationToken).ConfigureAwait(false);
            try
            {
                var root = doc.RootElement;
                // (JSON's null is no body, as `?? {}`)
                if (root.ValueKind != JsonValueKind.Object && root.ValueKind != JsonValueKind.Null) throw new ApiException(400, "リクエストの JSON はオブジェクトで送ってください");
                var nameValue = root.ValueKind == JsonValueKind.Object ? JsJson.Get(root, "name") : null;
                var name = JsJson.Text(nameValue);
                if (string.IsNullOrEmpty(name)) throw new ApiException(400, "name（api/ の SQL ファイルの名前）がありません");
                var parameters = ReadParams(JsJson.Get(root, "params"));
                return (name!, parameters, doc);
            }
            catch
            {
                doc.Dispose();
                throw;
            }
        }

        /// <summary>
        /// A dataset ready to be wrapped (docs/design/sql-datasets.md 8.4), for this asker: the file, the database it
        /// reads (as api/query: one it cannot reach is a 500 before the file's rules), its rules, its roles and the
        /// user, the SQL wrapped, the parameters checked before the database is asked anything, then its result columns.
        /// </summary>
        private async Task<Wrapped> WrappedAsync(string name, List<KeyValuePair<string, object?>> parameters, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            var rel = $"api/{name}.sql";
            var text = ReadDatasetText(name);
            var connectionName = Dataset.ConnectionVariable(Dataset.ConnectionOf(text));
            (await OpenAsync(connectionName, cancellationToken).ConfigureAwait(false)).Dispose();
            var (dataset, viewer) = await AuthorizeAsync(name, text, asker, mode).ConfigureAwait(false);
            WrapParts parts;
            try
            {
                parts = SqlWrap.Parts(dataset.Sql);
            }
            catch (WrapException e)
            {
                throw new ApiException(400, $"{rel}: {e.Message}");
            }
            var values = parameters.Select(p => new KeyValuePair<string, object?>(p.Key, Normalize(p.Value))).ToList();
            dataset.BindAs(values, viewer, mode.On);
            var ss = new ServerSideSql(await ColumnsOfAsync(connectionName, dataset, rel).ConfigureAwait(false), rel);
            return new Wrapped(name, connectionName, dataset, parts, ss, values, viewer, mode.On);
        }

        /// <summary>The result's columns, asked of the database once per connection and SQL text (not stopped with one request: others may wait for the same answer).</summary>
        private Task<IReadOnlyList<ColumnInfo>> ColumnsOfAsync(string connectionName, Dataset dataset, string rel)
        {
            var key = connectionName + "\u0000" + dataset.Sql;
            lock (keptLock)
            {
                if (kept.TryGetValue(key, out var hit))
                {
                    // the latest used last: the oldest goes first
                    keptOrder.Remove(hit.node);
                    kept[key] = (hit.task, keptOrder.AddLast(key));
                    return hit.task;
                }
                var asking = Task.Run(() => DescribeColumnsAsync(connectionName, dataset, rel));
                kept[key] = (asking, keptOrder.AddLast(key));
                if (kept.Count > MaxKeptColumns)
                {
                    var oldest = keptOrder.First!;
                    keptOrder.RemoveFirst();
                    kept.Remove(oldest.Value);
                }
                asking.ContinueWith(
                    _ =>
                    {
                        lock (keptLock)
                        {
                            if (kept.TryGetValue(key, out var entry) && entry.task == asking)
                            {
                                kept.Remove(key);
                                keptOrder.Remove(entry.node);
                            }
                        }
                    },
                    CancellationToken.None,
                    TaskContinuationOptions.NotOnRanToCompletion | TaskContinuationOptions.ExecuteSynchronously,
                    TaskScheduler.Default);
                return asking;
            }
        }

        private async Task<IReadOnlyList<ColumnInfo>> DescribeColumnsAsync(string connectionName, Dataset dataset, string rel)
        {
            var bound = dataset.BindAs(dataset.DescribeValues(), Viewer.Describing(dataset.User), false);
            var connection = await OpenAsync(connectionName, CancellationToken.None).ConfigureAwait(false);
            IReadOnlyList<DescribedColumn> columns;
            try
            {
                var limit = options.Timeout > TimeSpan.Zero && options.Timeout < DescribeTimeout ? options.Timeout : options.Timeout == TimeSpan.Zero ? TimeSpan.Zero : DescribeTimeout;
                columns = await SqlServerQuery.DescribeAsync(connection, bound.Sql, bound.Values, limit, TimeoutHint, CancellationToken.None).ConfigureAwait(false);
            }
            catch (DuplicateColumnsException e)
            {
                CheckTableColumnNames(e.Names, rel);
                throw;
            }
            catch (Exception e)
            {
                Log($"{rel}: {e.Message}");
                throw new ApiException(500, options.ExposeErrors ? $"{rel}: {e.Message}" : $"{rel} の列を聞けませんでした（くわしくはサーバーのログにあります）");
            }
            finally
            {
                connection.Dispose();
            }
            CheckTableColumnNames(columns.Select(c => c.Name), rel);
            return columns.Select(c => new ColumnInfo(c.Name, c.Type, c.DbType)).ToList();
        }

        /// <summary>Every column named, and each name once (also when the database's own check found two the same).</summary>
        private static void CheckTableColumnNames(IEnumerable<string> names, string rel)
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var name in names)
            {
                if (SqlText.Trim(name).Length == 0) throw new ApiException(400, $"{rel}: 名前のない列があります。サーバーで絞る表のデータセットは、すべての列に AS で名前を付けてください");
                if (!seen.Add(name)) throw new ApiException(400, $"{rel}: 列 {name} が 2 つあります。サーバーで絞る表のデータセットは、列の名前を重ねないでください");
            }
        }

        /// <summary>
        /// Whose turns a statement waits for: the signed-in person, else the address the request came from. Null:
        /// neither is known (no turns).
        /// </summary>
        private static string? PersonOf(ApiRequest request, Asker asker) =>
            asker.Viewer != null ? "u:" + asker.Viewer.Id : !string.IsNullOrEmpty(request.Client) ? "a:" + request.Client : null;

        /// <summary>A turn among the person's statements (503 after <see cref="DevBIOptions.QueueTimeout"/>). Give it back by disposing it.</summary>
        private async Task<IDisposable> PersonTurnAsync(string person, CancellationToken cancellationToken)
        {
            PersonLine line;
            lock (personLock)
            {
                if (!personLines.TryGetValue(person, out line!)) personLines[person] = line = new PersonLine();
                line.Users++;
            }
            void Done()
            {
                lock (personLock)
                {
                    line.Users--;
                    if (line.Users == 0) personLines.Remove(person);
                }
            }
            IDisposable turn;
            try
            {
                turn = await line.Turns.TakeAsync(options.QueueTimeout, BusyPerson, cancellationToken).ConfigureAwait(false);
            }
            catch (TurnTimeoutException e)
            {
                Done();
                throw new ApiException(503, e.Message);
            }
            catch
            {
                Done();
                throw;
            }
            return new Release(() =>
            {
                turn.Dispose();
                Done();
            });
        }

        private sealed class Release : IDisposable
        {
            private Action? action;

            public Release(Action action)
            {
                this.action = action;
            }

            public void Dispose() => Interlocked.Exchange(ref action, null)?.Invoke();
        }

        /// <summary>One of the table's statements in its turn, on a connection of its own: database errors logged, and a short 500.</summary>
        private async Task<ResultSet> RunTableSqlAsync(Wrapped w, BoundSql statement, int maxRows, string? person, CancellationToken cancellationToken)
        {
            var turn = person != null ? await PersonTurnAsync(person, cancellationToken).ConfigureAwait(false) : null;
            try
            {
                var connection = await OpenAsync(w.ConnectionName, cancellationToken).ConfigureAwait(false);
                try
                {
                    return await SqlServerQuery.RunAsync(connection, statement.Sql, statement.Values, maxRows, options.Timeout, TimeoutHint, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception e) when (!cancellationToken.IsCancellationRequested)
                {
                    Log($"{w.Rel}: {e.Message}");
                    throw new ApiException(500, options.ExposeErrors ? $"{w.Rel}: {e.Message}" : $"{w.Rel} を実行できませんでした（くわしくはサーバーのログにあります）");
                }
                finally
                {
                    connection.Dispose();
                }
            }
            finally
            {
                turn?.Dispose();
            }
        }

        /// <summary>One of the server-side table's requests, with a log line (stopped ones too).</summary>
        private async Task<ApiResponse> LoggedAsync(Asker asker, string name, string what, Func<Task<(ApiResponse answer, string note)>> work, CancellationToken cancellationToken)
        {
            var started = Stopwatch.StartNew();
            try
            {
                var (answer, note) = await work().ConfigureAwait(false);
                Log($"{By(asker)}api/{name}.sql {what}: {note}、{started.ElapsedMilliseconds} ms");
                return answer;
            }
            // (an answer of its own, such as a 400 found meanwhile, is not a stopped statement: the host drops it anyway)
            catch (Exception e) when (cancellationToken.IsCancellationRequested && !(e is ApiException || e is DatasetException))
            {
                Log($"{By(asker)}api/{name}.sql {what}: 止めました（見る人が要求を取り消しました）、{started.ElapsedMilliseconds} ms");
                throw new OperationCanceledException(cancellationToken);
            }
        }

        private static string N0(long n) => n.ToString("N0", CultureInfo.InvariantCulture);

        /// <summary>A JSON number that is a whole number JavaScript holds exactly (<c>Number.isSafeInteger</c>), else null.</summary>
        private static long? SafeInteger(JsonElement? v)
        {
            if (!v.HasValue || v.Value.ValueKind != JsonValueKind.Number || !v.Value.TryGetDouble(out var d)) return null;
            return Math.Floor(d) == d && Math.Abs(d) <= 9007199254740991 ? (long)d : (long?)null;
        }

        /// <summary><c>POST api/rows</c>: one block of the filtered, sorted rows (and their count, with <c>count: true</c>).</summary>
        private async Task<ApiResponse> RowsAsync(ApiRequest request, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            var (name, parameters, doc) = await TableRequestAsync(request, asker, mode, cancellationToken).ConfigureAwait(false);
            using (doc)
            {
                var body = doc.RootElement;
                var start = SafeInteger(JsJson.Get(body, "start"));
                var end = SafeInteger(JsJson.Get(body, "end"));
                if (start == null || end == null || start < 0 || end < start) throw new ApiException(400, "start と end は 0 以上の整数で送ってください（end の行は含みません）");
                if (end - start > ServerSideSql.MaxBlock) throw new ApiException(400, $"一度に読めるのは {N0(ServerSideSql.MaxBlock)} 行までです（end - start）");
                var countValue = JsJson.Get(body, "count");
                if (countValue.HasValue && countValue.Value.ValueKind != JsonValueKind.True && countValue.Value.ValueKind != JsonValueKind.False) throw new ApiException(400, "count は true か false で送ってください");
                var count = countValue.HasValue && countValue.Value.ValueKind == JsonValueKind.True;
                var s = start.Value;
                var e = end.Value;
                return await LoggedAsync(asker, name, $"{s}–{e}", async () =>
                {
                    var w = await WrappedAsync(name, parameters, asker, mode, cancellationToken).ConfigureAwait(false);
                    if (w.Key.Count == 0) throw new ApiException(400, $"{w.Rel}: サーバーで絞る表には -- key: の行が要ります（どの行も同じ順に並べるため）");
                    // (SQL Server fetches at least one row: a request for the count alone reads one and sends none)
                    var take = Math.Max(e - s, 1);
                    var page = w.Statement("*", b => SqlWrap.Tail(w.Ss.Where(body, b), w.Ss.OrderBy(JsJson.Get(body, "sort"), w.Parts.Order, w.Key), s, take));
                    var counting = count ? w.Statement("COUNT(*) AS devbi_n", b => SqlWrap.Tail(w.Ss.Where(body, b))) : null;
                    var person = PersonOf(request, asker);
                    // Both at once (the first block of a table); the first to fail stops the other, and is the answer
                    // (as Promise.all: the other's stopping is not).
                    using (var both = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
                    {
                        Exception? failed = null;
                        void Stop(Task t)
                        {
                            Interlocked.CompareExchange(ref failed, t.Exception!.InnerException, null);
                            try
                            {
                                both.Cancel();
                            }
                            catch (ObjectDisposedException)
                            {
                            }
                        }
                        var rowsTask = RunTableSqlAsync(w, page, (int)take, person, both.Token);
                        _ = rowsTask.ContinueWith(Stop, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                        var countTask = counting != null ? RunTableSqlAsync(w, counting, 1, person, both.Token) : null;
                        if (countTask != null) _ = countTask.ContinueWith(Stop, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                        var tasks = countTask != null ? new[] { rowsTask, countTask } : new[] { rowsTask };
                        ResultSet result;
                        long? total = null;
                        try
                        {
                            await Task.WhenAll(tasks).ConfigureAwait(false);
                        }
                        catch
                        {
                            if (Volatile.Read(ref failed) is Exception first) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(first).Throw();
                            throw;
                        }
                        result = rowsTask.Result;
                        if (result.Rows.Count > e - s) result = new ResultSet(result.Columns, result.Rows.Take((int)(e - s)).ToList());
                        if (countTask != null)
                        {
                            var cell = countTask.Result.Rows.Count > 0 ? countTask.Result.Rows[0][0] : null;
                            total = cell == null ? 0 : Convert.ToInt64(cell, CultureInfo.InvariantCulture);
                        }
                        var extra = total != null ? new Dictionary<string, string> { ["X-DevBI-Total-Rows"] = total.Value.ToString(CultureInfo.InvariantCulture) } : null;
                        var answer = ArrowResponse(ArrowStream.Write(result), result.Rows.Count, request.AcceptEncoding, extra);
                        return (answer, $"{result.Rows.Count} 行{(total != null ? $"（全部で {N0(total.Value)} 行）" : "")}");
                    }
                }, cancellationToken).ConfigureAwait(false);
            }
        }

        /// <summary><c>POST api/values</c>: one column's values for its filter's list, with the other columns' filters.</summary>
        private async Task<ApiResponse> ValuesAsync(ApiRequest request, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            var (name, parameters, doc) = await TableRequestAsync(request, asker, mode, cancellationToken).ConfigureAwait(false);
            using (doc)
            {
                var body = doc.RootElement;
                var limitValue = JsJson.Get(body, "limit");
                var limit = JsJson.IsNullish(limitValue) ? ServerSideSql.MaxList : SafeInteger(limitValue);
                if (limit == null || limit < 1 || limit > ServerSideSql.MaxList) throw new ApiException(400, $"limit は 1 から {N0(ServerSideSql.MaxList)} までの整数で送ってください");
                var n = (int)limit.Value;
                return await LoggedAsync(asker, name, "values", async () =>
                {
                    var w = await WrappedAsync(name, parameters, asker, mode, cancellationToken).ConfigureAwait(false);
                    var col = w.Ss.Column(JsJson.Get(body, "column"), "column");
                    var (expr, byDay) = w.Ss.Listed(col);
                    var st = w.Statement($"DISTINCT {expr} AS devbi_v", b =>
                    {
                        var where = w.Ss.Where(body, b, col.Name);
                        var search = w.Ss.Search(col, JsJson.Get(body, "search"), b);
                        if (search != null) where.Add(search);
                        // NULL (every blank) first, so that a list cut at the limit still says there are blanks; one more
                        // than the limit tells there are more.
                        return SqlWrap.Tail(where, new[] { "devbi_v ASC" }, 0, n + 1);
                    });
                    var result = await RunTableSqlAsync(w, st, n + 1, PersonOf(request, asker), cancellationToken).ConfigureAwait(false);
                    var type = result.Columns.Count > 0 ? result.Columns[0].Type : ColumnType.String;
                    var listed = new List<object?>();
                    var blank = false;
                    foreach (var row in result.Rows)
                    {
                        var x = row[0];
                        if (x == null || (x is string text && ServerSideSql.BlankText.IsMatch(text))) blank = true;
                        else
                        {
                            var v = JsonValueOf(x, type);
                            // a day (`2026-04-01`), whether the database gives it with a time of 00:00 or not
                            listed.Add(byDay && v is string day && day.Length > 10 ? day.Substring(0, 10) : v);
                        }
                    }
                    // `""` is the blank (NULL or text of spaces only), first as in the table's list.
                    if (blank) listed.Insert(0, "");
                    var truncated = listed.Count > n;
                    var values = listed.Take(n).ToList();
                    var answer = JsonResponse(200, wr =>
                    {
                        wr.WriteStartArray("values");
                        foreach (var v in values) WriteValue(wr, v);
                        wr.WriteEndArray();
                        wr.WriteBoolean("truncated", truncated);
                    });
                    return (answer, $"{values.Count} 個{(truncated ? "（打ち切り）" : "")}");
                }, cancellationToken).ConfigureAwait(false);
            }
        }

        /// <summary><c>POST api/aggregate</c>: the filtered rows added up (<c>{ "金額": ["sum", "max"] }</c> → <c>{ "金額": { "sum": …, "max": … } }</c>).</summary>
        private async Task<ApiResponse> AggregateAsync(ApiRequest request, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            var (name, parameters, doc) = await TableRequestAsync(request, asker, mode, cancellationToken).ConfigureAwait(false);
            using (doc)
            {
                var body = doc.RootElement;
                return await LoggedAsync(asker, name, "aggregate", async () =>
                {
                    var w = await WrappedAsync(name, parameters, asker, mode, cancellationToken).ConfigureAwait(false);
                    var aggs = w.Ss.AggregatesOf(JsJson.Get(body, "aggs"));
                    if (aggs.Count == 0) return (JsonResponse(200, _ => { }), "集計なし");
                    // By position (devbi_a0, devbi_a1…): a column's name is not written again as an alias.
                    var select = string.Join(", ", aggs.Select((a, i) => $"{w.Ss.Aggregate(a.col, a.fn)} AS devbi_a{i}"));
                    var st = w.Statement(select, b => SqlWrap.Tail(w.Ss.Where(body, b)));
                    var result = await RunTableSqlAsync(w, st, 1, PersonOf(request, asker), cancellationToken).ConfigureAwait(false);
                    var row = result.Rows.Count > 0 ? result.Rows[0] : new object?[aggs.Count];
                    // each column once, in the order it first comes; its functions in order
                    var byColumn = new List<(string column, List<(string fn, object? value)> values)>();
                    for (int i = 0; i < aggs.Count; i++)
                    {
                        var (col, fn) = aggs[i];
                        var entry = byColumn.FirstOrDefault(c => c.column == col.Name);
                        if (entry.values == null)
                        {
                            entry = (col.Name, new List<(string, object?)>());
                            byColumn.Add(entry);
                        }
                        var v = i < row.Length && row[i] != null ? JsonValueOf(row[i], result.Columns[i].Type) : null;
                        var at = entry.values.FindIndex(x => x.fn == fn);
                        if (at >= 0) entry.values[at] = (fn, v);
                        else entry.values.Add((fn, v));
                    }
                    var answer = JsonResponse(200, wr =>
                    {
                        foreach (var (column, values) in byColumn)
                        {
                            wr.WriteStartObject(column);
                            foreach (var (fn, v) in values)
                            {
                                wr.WritePropertyName(fn);
                                WriteValue(wr, v);
                            }
                            wr.WriteEndObject();
                        }
                    });
                    return (answer, $"{aggs.Count} 個の集計");
                }, cancellationToken).ConfigureAwait(false);
            }
        }

        /// <summary><c>api/query</c> with the table's filters: every row they leave, in the table's order (the server-side table's Excel).</summary>
        private async Task<ApiResponse> FilteredQueryAsync(ApiRequest request, Asker asker, RowLevelMode mode, string name, List<KeyValuePair<string, object?>> parameters, JsonElement body, CancellationToken cancellationToken)
        {
            return await LoggedAsync(asker, name, "query", async () =>
            {
                var w = await WrappedAsync(name, parameters, asker, mode, cancellationToken).ConfigureAwait(false);
                var st = w.Statement("*", b => SqlWrap.Tail(w.Ss.Where(body, b), w.Ss.OrderBy(JsJson.Get(body, "sort"), w.Parts.Order, w.Key)));
                var read = options.MaxRows < int.MaxValue ? options.MaxRows + 1 : int.MaxValue;
                var result = await RunTableSqlAsync(w, st, read, PersonOf(request, asker), cancellationToken).ConfigureAwait(false);
                if (result.Rows.Count > options.MaxRows)
                {
                    throw new ApiException(422, $"api/{name}.sql の結果が {N0(options.MaxRows)} 行を超えました。表の絞り込みかパラメーターで絞ってください");
                }
                return (ArrowResponse(ArrowStream.Write(result), result.Rows.Count, request.AcceptEncoding), $"{N0(result.Rows.Count)} 行（表の絞り込み付き）");
            }, cancellationToken).ConfigureAwait(false);
        }

        /// <summary>
        /// A value of a result as the API's JSON has it, as devbi-serve writes the same value: dates <c>YYYY-MM-DD</c>,
        /// dates and times <c>YYYY-MM-DD HH:MM:SS[.fff]</c>, a whole number past 2^53 as text (exact).
        /// </summary>
        private static object? JsonValueOf(object? v, ColumnType type)
        {
            switch (v)
            {
                case null:
                    return null;
                case int days when type == ColumnType.Date:
                    return SqlServerQuery.DateText(days);
                case long micros when type == ColumnType.Timestamp:
                    return SqlServerQuery.TimestampText(micros);
                case long l when l > 9007199254740991 || l < -9007199254740991:
                    return l.ToString(CultureInfo.InvariantCulture);
                default:
                    return v;
            }
        }

        private static void WriteValue(Utf8JsonWriter w, object? v)
        {
            switch (v)
            {
                case null:
                    w.WriteNullValue();
                    break;
                case string s:
                    w.WriteStringValue(s);
                    break;
                case bool b:
                    w.WriteBooleanValue(b);
                    break;
                case long l:
                    w.WriteNumberValue(l);
                    break;
                case double d when double.IsNaN(d) || double.IsInfinity(d):
                    w.WriteNullValue();
                    break;
                case double d:
                    w.WriteNumberValue(d);
                    break;
                default:
                    w.WriteStringValue(Convert.ToString(v, CultureInfo.InvariantCulture));
                    break;
            }
        }
    }
}
