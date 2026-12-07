// Write-back (docs/design/write-back.md): POST …/api/action runs one actions/<name>.sql on its own connection
// (DevBIOptions.ConnectWrite), as the signed-in user, and records it; GET …/api/schema lists the actions each user may
// run. The same checks, order, status codes and messages as packages/server/src/handler.ts.
using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace DevBI.Server
{
    /// <summary>409: the rows an action changed are not the ones its <c>-- expect:</c> says, so nothing was kept.</summary>
    public sealed class ActionConflictException : ApiException
    {
        public ActionConflictException(string message, int? rows) : base(409, message)
        {
            Rows = rows;
        }

        /// <summary>The rows the statement changed before it was rolled back (null: the database did not say).</summary>
        public int? Rows { get; }
    }

    /// <summary>One action's record (docs/design/write-back.md 6.5), refused ones too: what <see cref="DevBIOptions.ActionLog"/> gets.</summary>
    public sealed class ActionLogEntry
    {
        private readonly List<KeyValuePair<string, object?>>? parameters;

        internal ActionLogEntry(string at, string? user, string? action, List<KeyValuePair<string, object?>>? parameters, IReadOnlyList<string>? names, int? rows, int status, long ms, string? error)
        {
            At = at;
            User = user;
            Action = action;
            this.parameters = parameters;
            Names = names;
            Rows = rows;
            Status = status;
            Ms = ms;
            Error = error;
        }

        /// <summary>When it was asked, in the server's time zone with its offset (<c>2026-12-05T10:15:03+09:00</c>).</summary>
        public string At { get; }

        /// <summary>The signed-in user's id.</summary>
        public string? User { get; }

        /// <summary>The action's name (<c>actions/&lt;name&gt;.sql</c>).</summary>
        public string? Action { get; }

        /// <summary>
        /// The values as sent (text cut at 200 characters; a list as a <c>List&lt;object?&gt;</c>). Null for an action with
        /// <c>-- log: no-values</c> (and one that could not be read): then <see cref="Names"/>.
        /// </summary>
        public IReadOnlyDictionary<string, object?>? Params => parameters?.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);

        /// <summary>The parameters' names only: an action with <c>-- log: no-values</c> (or one that could not be read).</summary>
        public IReadOnlyList<string>? Names { get; }

        /// <summary>The rows it changed.</summary>
        public int? Rows { get; }

        /// <summary>The HTTP status of the answer.</summary>
        public int Status { get; }

        /// <summary>How long it took, in milliseconds.</summary>
        public long Ms { get; }

        /// <summary>Why it was refused or failed.</summary>
        public string? Error { get; }

        /// <summary>The record as one line of JSON, as devbi-serve writes it (<c>{"at":…,"user":…,"action":…,"params":{…},"rows":1,"status":200,"ms":42}</c>).</summary>
        public string ToJson()
        {
            var parts = new List<string> { "\"at\":" + ParamLines.Js(At) };
            if (User != null) parts.Add("\"user\":" + ParamLines.Js(User));
            if (Action != null) parts.Add("\"action\":" + ParamLines.Js(Action));
            if (parameters != null) parts.Add("\"params\":{" + string.Join(",", parameters.Select(p => ParamLines.Js(p.Key) + ":" + ParamLines.Js(p.Value))) + "}");
            if (Names != null) parts.Add("\"names\":" + ParamLines.Js(Names.ToList()));
            if (Rows != null) parts.Add("\"rows\":" + Rows.Value.ToString(CultureInfo.InvariantCulture));
            parts.Add("\"status\":" + Status.ToString(CultureInfo.InvariantCulture));
            parts.Add("\"ms\":" + Ms.ToString(CultureInfo.InvariantCulture));
            if (Error != null) parts.Add("\"error\":" + ParamLines.Js(Error));
            return "{" + string.Join(",", parts) + "}";
        }
    }

    public sealed partial class DevBIApi
    {
        private const string WriteBackClosed = "このサーバーでは書き戻し（actions/）を使えません";
        /// <summary>Most parameters one record keeps: a request may send many more than an action has.</summary>
        private const int MaxLogged = 100;

        /// <summary>The write connections the host has none for (each said once in the log).</summary>
        private readonly HashSet<string> missingWrite = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The names of the SQL files in <c>actions/</c>, sorted.</summary>
        public IReadOnlyList<string> ListActions() => ListSql("actions");

        /// <summary>Whether write-back is open: the host gives write connections, and there are SQL files in <c>actions/</c>.</summary>
        private bool ActionsOpen() => options.ConnectWrite != null && ListActions().Count > 0;

        /// <summary>The text of <c>actions/&lt;name&gt;.sql</c>. Throws <see cref="DatasetException"/> (404 when there is no such file).</summary>
        private string ReadActionText(string name)
        {
            // Only names of files that are there: no paths from the request reach the file system.
            if (!ListActions().Contains(name, StringComparer.Ordinal)) throw new DatasetException($"操作 {name} はありません（actions/{name}.sql）", 404);
            return File.ReadAllText(Path.Combine(options.Directory, "actions", name + ".sql"), new UTF8Encoding(false));
        }

        /// <summary>A new, closed connection that writes, or null (said once in the log): the read connection is never used instead.</summary>
        private DbConnection? WriteConnection(string variable, string rel)
        {
            var connection = options.ConnectWrite!(variable);
            if (connection != null) return connection;
            lock (missingWrite)
            {
                if (missingWrite.Add(variable)) Log($"{rel}: 書き込み用の接続先がないので、この操作は使えません。{variable} の接続を DevBIOptions.ConnectWrite で返します（読み取りの接続先は使いません）");
            }
            return null;
        }

        /// <summary>Open a write connection. Throws <see cref="ApiException"/> (500).</summary>
        private async Task OpenWriteAsync(DbConnection connection, string variable)
        {
            try
            {
                await connection.OpenAsync(CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception e)
            {
                Log($"{variable}: {e.Message}");
                throw new ApiException(500, options.ExposeErrors ? $"書き込み用のデータベースにつなげません: {e.Message}" : "書き込み用のデータベースにつなげません（くわしくはサーバーのログにあります）");
            }
        }

        /// <summary>Whether the asker may run an action with these <c>-- roles:</c> (<c>*</c>: everyone signed in).</summary>
        private static async Task<bool> MayActAsync(IReadOnlyList<string> roles, Asker asker)
        {
            if (asker.Viewer == null) return false;
            if (roles.Contains("*")) return true;
            var v = await asker.Resolved().ConfigureAwait(false);
            return roles.Any(v.HasRole);
        }

        /// <summary>An action file's <c>-- roles:</c> (null without the line: <see cref="ActionFile.Parse"/> says what is wrong). The file is the server's: 500.</summary>
        private static IReadOnlyList<string>? ActionRoles(string text, string rel)
        {
            try
            {
                return Access.Read(text, rel).Roles;
            }
            catch (AccessLineException e)
            {
                throw new DatasetException(e.Message, 500);
            }
        }

        /// <summary><c>api/schema</c>'s <c>actions</c>: those this user may run (the others are not even named). Null when write-back is closed.</summary>
        private async Task<List<Action<Utf8JsonWriter>>?> ActionListAsync(Asker asker)
        {
            if (!ActionsOpen()) return null;
            var entries = new List<Action<Utf8JsonWriter>>();
            if (asker.Viewer == null) return entries;
            foreach (var name in ListActions())
            {
                var rel = $"actions/{name}.sql";
                try
                {
                    var text = ReadActionText(name);
                    var roles = ActionRoles(text, rel);
                    if (roles != null && !await MayActAsync(roles, asker).ConfigureAwait(false)) continue;
                    var variable = ActionFile.WriteVariable(Dataset.ConnectionOf(text));
                    using (var connection = WriteConnection(variable, rel))
                    {
                        if (connection == null) continue;
                    }
                    var a = ActionFile.Parse(name, text, rel);
                    entries.Add(w =>
                    {
                        w.WriteString("name", name);
                        w.WriteString("description", a.Description);
                        w.WriteStartArray("parameters");
                        foreach (var p in a.Parameters) p.WriteJson(w);
                        w.WriteEndArray();
                        w.WriteString("connection", variable);
                    });
                }
                catch (Exception e) when (e is DatasetException || e is IOException || e is UnauthorizedAccessException)
                {
                    var message = e.Message;
                    entries.Add(w =>
                    {
                        w.WriteString("name", name);
                        w.WriteString("error", message);
                    });
                }
            }
            return entries;
        }

        /// <summary>
        /// The first column of a <c>values=</c> dataset, as this user reads it (its roles and rows), or null when it has
        /// parameters (their values are not known here: the SQL checks instead, docs/design/write-back.md 5.3).
        /// </summary>
        private async Task<List<object?>?> CandidatesAsync(string ds, Asker asker, RowLevelMode mode, string rel)
        {
            try
            {
                var text = ReadDatasetText(ds);
                var connection = await OpenAsync(Dataset.ConnectionVariable(Dataset.ConnectionOf(text)), CancellationToken.None).ConfigureAwait(false);
                try
                {
                    var (dataset, viewer) = await AuthorizeAsync(ds, text, asker, mode).ConfigureAwait(false);
                    if (dataset.Params.Count > 0) return null;
                    var bound = dataset.BindAs(new KeyValuePair<string, object?>[0], viewer, mode.On);
                    ResultSet result;
                    try
                    {
                        result = await SqlServerQuery.RunAsync(connection, bound.Sql, bound.Values, options.MaxRows, options.Timeout, TimeoutHint, CancellationToken.None).ConfigureAwait(false);
                    }
                    catch (Exception e)
                    {
                        Log($"api/{ds}.sql: {e.Message}");
                        throw new ApiException(500, options.ExposeErrors ? $"api/{ds}.sql: {e.Message}" : $"api/{ds}.sql を実行できませんでした（くわしくはサーバーのログにあります）");
                    }
                    if (result.Columns.Count == 0) return new List<object?>();
                    var type = result.Columns[0].Type;
                    // dates and times as the text Node's drivers give (2026-04-01, 2026-04-01 09:00:00.5)
                    return result.Rows.Select(r =>
                        r[0] is int days && type == ColumnType.Date ? SqlServerQuery.DateText(days)
                        : r[0] is long micros && type == ColumnType.Timestamp ? SqlServerQuery.TimestampText(micros)
                        : r[0]).ToList();
                }
                finally
                {
                    connection.Dispose();
                }
            }
            catch (DatasetException e) when (e.Status == 400 || e.Status == 404)
            {
                // the dataset itself is wrong: the server's mistake, not the request's
                throw new ApiException(500, $"{rel}: values= の候補を読めません（{e.Message}）");
            }
        }

        /// <summary>Every value of a parameter with <c>values=</c> among its dataset's first column: 400 otherwise.</summary>
        private async Task CheckCandidatesAsync(ActionFile action, Dictionary<string, object?> checkedValues, Asker asker, RowLevelMode mode, string rel)
        {
            var lists = new Dictionary<string, List<object?>?>(StringComparer.Ordinal);
            foreach (var def in action.Parameters)
            {
                if (def.Values == null || !checkedValues.TryGetValue(def.Name.ToLowerInvariant(), out var v) || v == null) continue;
                if (!lists.TryGetValue(def.Values, out var list)) lists[def.Values] = list = await CandidatesAsync(def.Values, asker, mode, rel).ConfigureAwait(false);
                if (list == null) continue;
                foreach (var x in v is List<object?> items ? items : new List<object?> { v })
                {
                    if (!list.Any(c => SameValue(def.Type!, x!, c))) throw new ActionValueException($"{rel}: パラメーター {def.Name} の {ParamLines.Shown(x)} は候補（api/{def.Values}.sql）にありません", def.Name);
                }
            }
        }

        /// <summary>One action's record: the host's <see cref="DevBIOptions.ActionLog"/>, or a line in the log.</summary>
        private void Record(ActionLogEntry entry)
        {
            if (options.ActionLog == null)
            {
                Log($"書き戻し {entry.ToJson()}");
                return;
            }
            try
            {
                options.ActionLog(entry);
            }
            catch (Exception e)
            {
                Log($"ActionLog: {e.Message}");
            }
        }

        /// <summary>
        /// One action for this asker (docs/design/write-back.md 4 章), from its file on: the file, its roles, its
        /// connection, the values, their candidates, then its statement in a transaction kept only with the rows
        /// <c>-- expect:</c> says. The rows it changed (null for EXEC).
        /// </summary>
        private async Task<int?> ActAsAsync(string name, List<KeyValuePair<string, object?>> sent, Asker asker, RowLevelMode mode, Action<ActionFile> seen)
        {
            var rel = $"actions/{name}.sql";
            if (asker.Viewer == null) throw NotSignedIn(asker);
            var text = ReadActionText(name);
            // The roles first: someone who may not run it learns nothing more of it (its connection, its mistakes).
            var roles = ActionRoles(text, rel);
            if (roles != null && !await MayActAsync(roles, asker).ConfigureAwait(false)) throw new ApiException(403, $"{rel} をする役割がありません（利用者 {asker.Viewer.Id}）");
            var variable = ActionFile.WriteVariable(Dataset.ConnectionOf(text));
            var connection = WriteConnection(variable, rel) ?? throw new ApiException(404, $"{rel} は使えません。書き込み用の接続先がありません（{variable} の接続を DevBIOptions.ConnectWrite で返します）");
            try
            {
                // connected before the file is read further, as devbi-serve (a database that is down: 500 first)
                await OpenWriteAsync(connection, variable).ConfigureAwait(false);
                var action = ActionFile.Parse(name, text, rel);
                seen(action);
                // access/user.sql only when a check needs more than the id (the roles were checked above)
                var needsMore = !action.Roles.Contains("*") || (action.User ?? new string[0]).Any(a => a != "id");
                var viewer = needsMore ? await asker.Resolved().ConfigureAwait(false) : asker.Viewer;
                var (values, checkedValues) = action.Values(sent, rel);
                await CheckCandidatesAsync(action, checkedValues, asker, mode, rel).ConfigureAwait(false);
                var bound = action.AsDataset().BindAs(values, viewer, false, rel);
                var expect = action.Expect;
                WriteOutcome result;
                try
                {
                    result = await SqlServerWrite.WriteAsync(connection, bound.Sql, bound.Values, options.Timeout, TimeoutHint, rows => expect == null || (rows != null && expect.Accepts(rows.Value))).ConfigureAwait(false);
                }
                catch (ActionRefusedException e)
                {
                    if (e.Detail != e.Message) Log($"{rel}: {e.Detail}");
                    throw new ApiException(422, e.Message);
                }
                catch (Exception e)
                {
                    Log($"{rel}: {e.Message}");
                    throw new ApiException(500, options.ExposeErrors ? $"{rel}: {e.Message}" : $"{rel} を実行できませんでした（くわしくはサーバーのログにあります）");
                }
                // EXEC: whatever count the driver gives, it is not the procedure's rows (no `rows`)
                var changed = action.Kind == "exec" ? null : result.Rows;
                if (!result.Committed)
                {
                    throw new ActionConflictException(
                        $"ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が {(changed?.ToString(CultureInfo.InvariantCulture) ?? "?")} 行で、{rel} の -- expect: {expect!.Text} に合わないので取り消しました）",
                        changed);
                }
                return changed;
            }
            finally
            {
                connection.Dispose();
            }
        }

        /// <summary>An action, recorded whatever comes of it. <paramref name="get"/>: the checks before the file is read, and the request's name and values.</summary>
        private async Task<int?> ActRecordedAsync(Asker asker, RowLevelMode mode, Func<Task<(string name, List<KeyValuePair<string, object?>> parameters)>> get)
        {
            var at = DateTimeOffset.Now;
            var started = Stopwatch.StartNew();
            string? name = null;
            List<KeyValuePair<string, object?>>? sent = null;
            ActionFile? action = null;
            int? rows = null;
            var status = 200;
            string? error = null;
            try
            {
                (name, sent) = await get().ConfigureAwait(false);
                rows = await ActAsAsync(name, sent, asker, mode, a => action = a).ConfigureAwait(false);
                return rows;
            }
            catch (Exception e)
            {
                status = e is ApiException a ? a.Status : e is DatasetException d ? d.Status : e is OperationCanceledException ? 499 : 500;
                error = RecordedError(e, status, action);
                if (e is ActionConflictException conflict) rows = conflict.Rows;
                throw;
            }
            finally
            {
                var logged = sent?.Take(MaxLogged).ToList();
                List<KeyValuePair<string, object?>>? parameters = null;
                List<string>? names = null;
                if (logged != null)
                {
                    if (action?.LogValues == true)
                    {
                        // as Object.fromEntries: a name cut to the same text keeps its first place and its last value
                        parameters = new List<KeyValuePair<string, object?>>();
                        foreach (var p in logged)
                        {
                            var key = CutText(p.Key);
                            var i = parameters.FindIndex(q => q.Key == key);
                            var value = LoggedValue(p.Value);
                            if (i >= 0) parameters[i] = new KeyValuePair<string, object?>(key, value);
                            else parameters.Add(new KeyValuePair<string, object?>(key, value));
                        }
                    }
                    else
                    {
                        names = logged.Select(p => CutText(p.Key)).ToList();
                    }
                }
                Record(new ActionLogEntry(
                    at.ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture),
                    asker.Viewer?.Id,
                    name == null ? null : CutText(name),
                    parameters,
                    names,
                    rows,
                    status,
                    started.ElapsedMilliseconds,
                    error));
            }
        }

        /// <summary><c>POST api/action</c>: <c>{ name, params }</c> → <c>{ rows }</c>.</summary>
        private async Task<ApiResponse> ActionAsync(ApiRequest request, Asker asker, RowLevelMode mode, CancellationToken cancellationToken)
        {
            if (!ActionsOpen()) throw new ApiException(404, WriteBackClosed);
            var rows = await ActRecordedAsync(asker, mode, async () =>
            {
                // Another site's page, then nobody signed in: before anything else is read (the body, the file's name).
                var cross = CrossSiteProblem(request.Origin, request.SecFetchSite, request.Host, allowedOrigins);
                if (cross != null) throw new ApiException(403, cross);
                if (asker.Viewer == null) throw NotSignedIn(asker);
                using (var doc = await JsonBodyAsync(request, cancellationToken).ConfigureAwait(false))
                {
                    var root = doc.RootElement;
                    if (root.ValueKind != JsonValueKind.Object && root.ValueKind != JsonValueKind.Null) throw new ApiException(400, "リクエストの JSON はオブジェクトで送ってください");
                    var name = JsJson.Text(root.ValueKind == JsonValueKind.Object ? JsJson.Get(root, "name") : null);
                    if (string.IsNullOrEmpty(name)) throw new ApiException(400, "name（actions/ の SQL ファイルの名前）がありません");
                    var parameters = JsJson.Get(root, "params");
                    if (parameters.HasValue && parameters.Value.ValueKind != JsonValueKind.Object) throw new ApiException(400, "params はオブジェクトで送ってください");
                    var values = parameters.HasValue ? JsJson.Entries(parameters.Value).Select(p => new KeyValuePair<string, object?>(p.Key, ValueOf(p.Value))).ToList() : new List<KeyValuePair<string, object?>>();
                    return (name!, values);
                }
            }).ConfigureAwait(false);
            return JsonResponse(200, w =>
            {
                if (rows != null) w.WriteNumber("rows", rows.Value);
            });
        }

        /// <summary>
        /// Run <c>actions/&lt;name&gt;.sql</c> as the signed-in user with the parameters (text, numbers, booleans or null;
        /// a list such as <c>int[]</c> for a multiple-value parameter): the same checks and record as <c>api/action</c>,
        /// without the check for another site's page. The rows it changed (null for EXEC). Throws
        /// <see cref="ApiException"/> (409: <see cref="ActionConflictException"/>) or <see cref="DatasetException"/>.
        /// </summary>
        public async Task<int?> RunActionAsync(string name, IEnumerable<KeyValuePair<string, object?>>? parameters, DevBIUser? user)
        {
            if (!ActionsOpen()) throw new ApiException(404, WriteBackClosed);
            var asker = AskerOf(user, null);
            var values = (parameters ?? Enumerable.Empty<KeyValuePair<string, object?>>()).Select(p => new KeyValuePair<string, object?>(p.Key, Normalize(p.Value))).ToList();
            return await ActRecordedAsync(asker, ModeFor(asker), () => Task.FromResult((name, values))).ConfigureAwait(false);
        }

        /// <summary>
        /// An origin as the browser writes it (<c>https://portal.example</c>: the scheme, the host in lower case and a port
        /// other than the scheme's own), or null when the text is not a URL of a web origin.
        /// </summary>
        internal static string? OriginOf(string text)
        {
            if (!Uri.TryCreate(SqlText.Trim(text), UriKind.Absolute, out var u)) return null;
            var scheme = u.Scheme.ToLowerInvariant();
            if (scheme != "http" && scheme != "https" && scheme != "ws" && scheme != "wss" && scheme != "ftp") return null;
            if (u.Host.Length == 0) return null;
            var host = u.HostNameType == UriHostNameType.Dns ? u.IdnHost.ToLowerInvariant() : u.Host.ToLowerInvariant();
            return $"{scheme}://{host}{(u.IsDefaultPort ? "" : ":" + u.Port.ToString(CultureInfo.InvariantCulture))}";
        }

        /// <summary>
        /// Why a write is refused as coming from another site's page (docs/design/write-back.md 6.4), or null. Allowed: an
        /// <c>Origin</c> in <paramref name="allowed"/>; the browser's own <c>Sec-Fetch-Site: same-origin</c> (behind a
        /// proxy that changes the Host too); without that header (older browsers), an <c>Origin</c> naming the host the
        /// request was sent to. Neither header: not a browser's request from another site's page (those carry
        /// <c>Origin</c>), and JSON from another site's page needs the server's leave first (CORS), which DevBI never gives.
        /// </summary>
        internal static string? CrossSiteProblem(string? originHeader, string? secFetchSite, string? host, ISet<string> allowed)
        {
            var originText = originHeader == null ? null : SqlText.Trim(originHeader);
            if (originText?.Length == 0) originText = null;
            var origin = originText == null ? null : OriginOf(originText);
            if (origin != null && allowed.Contains(origin)) return null;
            var site = secFetchSite == null ? null : SqlText.Trim(secFetchSite).ToLowerInvariant();
            if (site?.Length == 0) site = null;
            var said = string.Join("、", new[] { site != null ? $"Sec-Fetch-Site: {site}" : "", originText != null ? $"Origin: {originText}" : "" }.Where(x => x.Length > 0));
            var refused = $"ほかのサイトのページからの書き込みなので断りました（{Access.LogSafe(said)}）。埋め込み先のページから書くときは、そのオリジンを DevBIOptions.AllowedOrigins に書きます";
            if (site != null) return site == "same-origin" ? null : refused;
            if (originText == null) return null;
            if (origin == null || host == null) return refused;
            // the host as the browser wrote it, with the origin's scheme (and its default port left out)
            return OriginOf($"{new Uri(origin).Scheme}://{SqlText.Trim(host)}") == origin ? null : refused;
        }

        /// <summary>Whether a value sent for a parameter of this type is a candidate, as its dataset's first column gives it.</summary>
        internal static bool SameValue(string type, object sent, object? candidate)
        {
            if (candidate == null) return false;
            switch (type)
            {
                case "text":
                    if (candidate is string s) return s == (string)sent;
                    return (candidate is long || candidate is double || candidate is bool) && JsText(candidate) == (string)sent;
                case "integer":
                case "number":
                    var n = sent is long l ? l : Convert.ToDouble(sent, CultureInfo.InvariantCulture);
                    if (candidate is string text) return SqlText.Trim(text).Length > 0 && JsNumberOf(text) == n;
                    return (candidate is long || candidate is double) && Convert.ToDouble(candidate, CultureInfo.InvariantCulture) == n;
                case "date":
                case "datetime":
                    return candidate is string time && SameTime(time, (string)sent);
                default:
                    return (candidate is bool b && b == (bool)sent) || ((candidate is long || candidate is double) && Convert.ToDouble(candidate, CultureInfo.InvariantCulture) == ((bool)sent ? 1 : 0));
            }
        }

        /// <summary>JavaScript's <c>String(x)</c> of a number or a boolean.</summary>
        private static string JsText(object x) =>
            x switch
            {
                bool b => b ? "true" : "false",
                long l => l.ToString(CultureInfo.InvariantCulture),
                double d => double.IsNaN(d) ? "NaN" : double.IsPositiveInfinity(d) ? "Infinity" : double.IsNegativeInfinity(d) ? "-Infinity" : ParamLines.JsNumber(d),
                _ => x.ToString() ?? "",
            };

        private static readonly Regex DecimalText = new Regex("^[+-]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][+-]?[0-9]+)?\\z", RegexOptions.CultureInvariant);

        /// <summary>JavaScript's <c>Number(text)</c>: NaN for text that is not a number.</summary>
        private static double JsNumberOf(string text)
        {
            var t = SqlText.Trim(text);
            if (t.Length == 0) return 0;
            if (t == "Infinity" || t == "+Infinity") return double.PositiveInfinity;
            if (t == "-Infinity") return double.NegativeInfinity;
            if (t.Length > 2 && t[0] == '0' && "xXoObB".IndexOf(t[1]) >= 0)
            {
                var radix = t[1] == 'x' || t[1] == 'X' ? 16 : t[1] == 'o' || t[1] == 'O' ? 8 : 2;
                double v = 0;
                foreach (var c in t.Substring(2))
                {
                    var digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 99;
                    if (digit >= radix) return double.NaN;
                    v = v * radix + digit;
                }
                return v;
            }
            return DecimalText.IsMatch(t) && double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : double.NaN;
        }

        private static readonly Regex TrailingZeros = new Regex("(\\.[0-9]*?)0+\\z", RegexOptions.CultureInvariant);

        /// <summary>Whether two dates or times are the same moment on the clock (<c>2026-04-01</c> and <c>2026-04-01 00:00:00.000</c> are).</summary>
        private static bool SameTime(string a, string b)
        {
            string? Norm(string t)
            {
                var trimmed = SqlText.Trim(t);
                var at = trimmed.IndexOf('T');
                var text = ParamLines.DatetimeText(at < 0 ? trimmed : trimmed.Substring(0, at) + " " + trimmed.Substring(at + 1));
                if (text == null) return null;
                text = TrailingZeros.Replace(text, "$1");
                return text.EndsWith(".", StringComparison.Ordinal) ? text.Substring(0, text.Length - 1) : text;
            }
            var x = Norm(a);
            return x != null && x == Norm(b);
        }

        /// <summary>Text as the record keeps it: 200 characters at most.</summary>
        private static string CutText(string t) => t.Length > 200 ? t.Substring(0, 200) + "…" : t;

        /// <summary>A value as the record keeps it: text cut at 200 characters, lists item by item, anything else as its JSON, cut.</summary>
        private static object? LoggedValue(object? v)
        {
            switch (v)
            {
                case null:
                case long _:
                case double _:
                case bool _:
                    return v;
                case string s:
                    return CutText(s);
                case System.Collections.IList list:
                    // every value a parameter takes (1,000), not more
                    return list.Cast<object?>().Take(ParamLines.MaxValues).Select(LoggedValue).ToList();
                case JsonElement e:
                    if (e.ValueKind == JsonValueKind.Array) return e.EnumerateArray().Take(ParamLines.MaxValues).Select(x => LoggedValue(x.ValueKind == JsonValueKind.Array || x.ValueKind == JsonValueKind.Object ? (object)x : ValueOf(x))).ToList();
                    if (e.ValueKind == JsonValueKind.Object) return CutText(ParamLines.Js(e));
                    return LoggedValue(ValueOf(e));
                default:
                    return CutText(ParamLines.Js(v));
            }
        }

        /// <summary>
        /// An action's error as the record keeps it. With <c>-- log: no-values</c>, none that may hold a value: a value that
        /// was refused (its message quotes it) names only its parameter, and the database's own words (a 422's, a 500's)
        /// are left out.
        /// </summary>
        private static string RecordedError(Exception e, int status, ActionFile? action)
        {
            if (action == null || action.LogValues) return e.Message;
            var rel = $"actions/{action.Name}.sql";
            if (e is ActionValueException v) return $"{rel}: パラメーター {v.Param} の値が合いません（-- log: no-values なので、値は記録しません）";
            if (status == 422) return $"{rel}: データベースが値を断りました（-- log: no-values なので、データベースの文は記録しません）";
            if (status == 500) return $"{rel} を実行できませんでした（-- log: no-values なので、くわしくはサーバーのログだけにあります）";
            return e.Message;
        }
    }
}
