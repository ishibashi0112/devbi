// Write-back (actions/*.sql, docs/design/write-back.md) on a real SQL Server when DEVBI_TEST_MSSQL is set: the cases of
// packages/server/test/write-cases.ts and the SQL Server ones of write-databases.test.ts, on the C# API. They make a
// database of their own (devbi_wb_cs, whose text is UTF-8: apart from the Node tests' devbi_wb, so that both can run at
// once) with two small tables, and read and write through it.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Microsoft.Data.SqlClient;
using Xunit;

namespace DevBI.Server.Tests
{
    /// <summary>The database devbi_wb_cs and a project whose api/ reads it and whose actions/ write it, made once.</summary>
    public sealed class WriteBackDatabase
    {
        public readonly string? ConnectionString;
        public readonly string Directory;

        public WriteBackDatabase()
        {
            Directory = System.IO.Directory.CreateTempSubdirectory("devbi-write-").FullName;
            WriteProject(Directory);
            if (SqlServer.ConnectionString == null) return;
            using (var master = new SqlConnection(SqlServer.ConnectionString))
            {
                master.Open();
                Exec(master, "IF DB_ID('devbi_wb_cs') IS NULL CREATE DATABASE devbi_wb_cs COLLATE Latin1_General_100_CI_AS_SC_UTF8");
            }
            ConnectionString = new SqlConnectionStringBuilder(SqlServer.ConnectionString) { InitialCatalog = "devbi_wb_cs" }.ConnectionString;
            using var conn = Open();
            Exec(conn, "DROP TABLE IF EXISTS wb_visits; DROP TABLE IF EXISTS wb_results; DROP TABLE IF EXISTS wb_log; DROP PROCEDURE IF EXISTS wb_close; DROP PROCEDURE IF EXISTS wb_refuse");
            Exec(conn, "CREATE TABLE wb_visits (id INTEGER PRIMARY KEY, owner VARCHAR(20) NOT NULL, result VARCHAR(40), note VARCHAR(40), status VARCHAR(20) NOT NULL, version INTEGER NOT NULL CHECK (version >= 0), updated_by VARCHAR(20), visit_on DATE)");
            Exec(conn, "CREATE TABLE wb_results (code VARCHAR(40) PRIMARY KEY)");
        }

        public SqlConnection Open()
        {
            var conn = new SqlConnection(ConnectionString);
            conn.Open();
            return conn;
        }

        public static void Exec(SqlConnection conn, string sql)
        {
            using var command = conn.CreateCommand();
            command.CommandText = sql;
            command.ExecuteNonQuery();
        }

        public void Exec(string sql)
        {
            using var conn = Open();
            Exec(conn, sql);
        }

        public List<object?[]> Rows(string sql)
        {
            using var conn = Open();
            using var command = conn.CreateCommand();
            command.CommandText = sql;
            using var reader = command.ExecuteReader();
            var rows = new List<object?[]>();
            while (reader.Read())
            {
                var row = new object?[reader.FieldCount];
                for (var i = 0; i < row.Length; i++) row[i] = reader.IsDBNull(i) ? null : reader.GetValue(i);
                rows.Add(row);
            }
            return rows;
        }

        /// <summary>The project's files, as write-cases.ts writes them for SQL Server (with its MERGE and procedure).</summary>
        private static void WriteProject(string dir)
        {
            System.IO.Directory.CreateDirectory(Path.Combine(dir, "api"));
            System.IO.Directory.CreateDirectory(Path.Combine(dir, "actions"));
            var api = new Dictionary<string, string>
            {
                ["results"] = "SELECT code FROM wb_results",
                ["results_from"] = "-- param: prefix text\nSELECT code FROM wb_results WHERE code LIKE :prefix",
                ["visits"] = "SELECT id, owner, result, note, status, version FROM wb_visits ORDER BY id",
            };
            var actions = new Dictionary<string, string>
            {
                ["visit_result"] = string.Join("\n",
                    "-- 訪問の結果を入れる。担当の本人だけ。",
                    "-- param: id integer hidden",
                    "-- param: version integer hidden",
                    "-- param: result text label=結果 values=results",
                    "-- param: note text label=メモ optional max=10",
                    "-- roles: 営業",
                    "-- expect: 1",
                    "UPDATE wb_visits SET result = :result, note = :note, version = version + 1, updated_by = :user.id",
                    " WHERE id = :id AND version = :version AND owner = :user.id"),
                ["visit_new"] = string.Join("\n",
                    "-- 訪問の予定を足す。",
                    "-- param: id integer",
                    "-- param: visit_on date min=2026-01-01 max=2026-12-31",
                    "-- param: note text optional",
                    "-- param: section text optional values=results_from",
                    "-- roles: *",
                    "INSERT INTO wb_visits (id, owner, status, version, visit_on, note, result)",
                    "VALUES (:id, :user.id, '未入力', 0, :visit_on, :note, :section)"),
                ["visit_delete"] = "-- param: ids integer[]\n-- roles: 管理\n-- expect: any\n-- log: no-values\nDELETE FROM wb_visits WHERE id IN (:ids)",
                ["visit_section"] = "-- 自分の課の印を付ける（属性 section から）\n-- param: id integer\n-- roles: 営業\n-- expect: 0-1\nUPDATE wb_visits SET status = :user.section WHERE id = :id",
                ["visit_mark"] = "-- param: status text\n-- roles: 管理\n-- expect: 1\nUPDATE wb_visits SET status = :status, version = version + 1 WHERE status = '未入力'",
                ["broken"] = "-- roles: *\nUPDATE wb_visits SET status = 'x'",
                ["elsewhere"] = "-- connection: other\n-- roles: *\n-- expect: any\nDELETE FROM wb_visits WHERE 1 = 1",
                ["elsewhere_admin"] = "-- connection: other\n-- roles: 管理\n-- expect: any\nDELETE FROM wb_visits WHERE 1 = 1",
                ["visit_close"] = "-- param: id integer\n-- roles: 営業\nEXEC wb_close @id = :id",
                ["result_add"] = "-- 結果の候補を足す（もうあれば何もしない）\n-- param: code text max=40\n-- roles: 管理\n-- expect: 0-1\n" +
                    "MERGE INTO wb_results AS t USING (SELECT CAST(:code AS varchar(40)) AS code) AS s ON t.code = s.code\nWHEN NOT MATCHED THEN INSERT (code) VALUES (s.code) -- 1 行だけ",
            };
            foreach (var p in api) File.WriteAllText(Path.Combine(dir, "api", p.Key + ".sql"), p.Value);
            foreach (var p in actions) File.WriteAllText(Path.Combine(dir, "actions", p.Key + ".sql"), p.Value);
        }
    }

    // One test at a time: each starts from the same rows.
    [Collection("devbi_wb_cs")]
    public sealed class WriteBackTests : IClassFixture<WriteBackDatabase>
    {
        private readonly WriteBackDatabase db;
        private readonly DevBIApi api;
        private readonly List<ActionLogEntry> records = new List<ActionLogEntry>();
        private readonly List<string> lines = new List<string>();

        private static DevBIUser? UserOf(string? name) =>
            name switch
            {
                null => null,
                "sato" => new DevBIUser { Id = "sato", IsInRole = r => r == "営業", Attributes = { ["section"] = "東京" } },
                "suzuki" => new DevBIUser { Id = "suzuki", IsInRole = r => r == "営業" },
                "admin" => new DevBIUser { Id = "admin", IsInRole = r => r == "管理" },
                _ => new DevBIUser { Id = name },
            };

        public WriteBackTests(WriteBackDatabase db)
        {
            this.db = db;
            api = Api();
            if (db.ConnectionString == null) return;
            db.Exec("DELETE FROM wb_visits; DELETE FROM wb_results; DROP TRIGGER IF EXISTS wb_ng; DROP TRIGGER IF EXISTS wb_audit");
            db.Exec("INSERT INTO wb_results (code) VALUES ('受注見込み'), ('不在')");
            db.Exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0), (2, 'suzuki', '未入力', 0)");
        }

        private DevBIApi Api(IList<string>? allowedOrigins = null) =>
            new DevBIApi(new DevBIOptions
            {
                Directory = db.Directory,
                Connect = name => name == "DEVBI_DB" ? new SqlConnection(db.ConnectionString) : null,
                ConnectWrite = name => name == "DEVBI_WRITE_DB" ? new SqlConnection(db.ConnectionString) : null,
                ActionLog = e =>
                {
                    lock (records) records.Add(e);
                },
                Log = l =>
                {
                    lock (lines) lines.Add(l);
                },
                AllowedOrigins = allowedOrigins,
            });

        private static async Task<(int status, string body)> Send(DevBIApi api, string action, string method, string? body, string? user, IDictionary<string, string>? headers = null, string contentType = "application/json")
        {
            headers ??= new Dictionary<string, string>();
            var answer = await api.HandleAsync(new ApiRequest
            {
                Action = action,
                Method = method,
                ContentType = contentType,
                Body = new MemoryStream(Encoding.UTF8.GetBytes(body ?? "")),
                User = UserOf(user),
                Origin = headers.TryGetValue("origin", out var o) ? o : null,
                SecFetchSite = headers.TryGetValue("sec-fetch-site", out var s) ? s : null,
                Host = "localhost",
            });
            return (answer.Status, Encoding.UTF8.GetString(answer.Body));
        }

        private Task<(int status, string body)> Ask(object body, string? user = null, IDictionary<string, string>? headers = null) =>
            Send(api, "action", "POST", JsonSerializer.Serialize(body), user, headers);

        private static string Json(object body) => JsonSerializer.Serialize(body, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });

        private static string ErrorOf(string body) => JsonNode.Parse(body)!["error"]!.GetValue<string>();

        private List<object?[]> Visits() => db.Rows("SELECT id, owner, result, note, status, version, updated_by FROM wb_visits ORDER BY id");

        [SqlServerFact]
        public async Task RunsAnUpdateAsTheSignedInUserInItsTransactionAndRecordsIt()
        {
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "受注見込み", note = "来週" } }, "sato"));
            var rows = Visits();
            Assert.Equal(new object?[] { 1, "sato", "受注見込み", "来週", "未入力", 1, "sato" }, rows[0]);
            Assert.Equal(new object?[] { 2, "suzuki", null, null, "未入力", 0, null }, rows[1]);
            var r = Assert.Single(records);
            Assert.Equal(("sato", "visit_result", 1, 200), (r.User, r.Action, r.Rows, r.Status));
            Assert.Equal(new Dictionary<string, object?> { ["id"] = 1L, ["version"] = 0L, ["result"] = "受注見込み", ["note"] = "来週" }, r.Params);
            Assert.Matches("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}[+-]\\d{2}:\\d{2}$", r.At);
            Assert.StartsWith("{\"at\":\"", r.ToJson());
            Assert.EndsWith(",\"user\":\"sato\",\"action\":\"visit_result\",\"params\":{\"id\":1,\"version\":0,\"result\":\"受注見込み\",\"note\":\"来週\"},\"rows\":1,\"status\":200,\"ms\":" + r.Ms + "}", r.ToJson());
            // and the read side sees it
            Assert.Equal(200, (await Send(api, "query", "POST", "{\"name\":\"visits\"}", null)).status);
        }

        [SqlServerFact]
        public async Task RollsBackAndAnswers409WhenTheRowsAreNotTheOnesExpectSays()
        {
            Assert.Equal(200, (await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "不在" } }, "sato")).status);
            // the same version again: 0 rows
            Assert.Equal(
                (409, Json(new { error = "ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が 0 行で、actions/visit_result.sql の -- expect: 1 に合わないので取り消しました）", rows = 0 })),
                await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "受注見込み" } }, "sato"));
            // another person's row: 0 rows, nothing changed
            Assert.Equal(409, (await Ask(new { name = "visit_result", @params = new { id = 2, version = 0, result = "不在" } }, "sato")).status);
            Assert.Equal(new object?[] { "不在", null }, Visits().Select(r => r[2]).ToArray());
            Assert.Equal(new[] { (200, (int?)1), (409, 0), (409, 0) }, records.Select(r => (r.Status, r.Rows)).ToArray());
            // DELETE … -- expect: any: as many rows as there are
            db.Exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (3, 'sato', '未入力', 0)");
            Assert.Equal((200, "{\"rows\":2}"), await Ask(new { name = "visit_delete", @params = new { ids = new[] { 2, 3 } } }, "admin"));
        }

        [SqlServerFact]
        public async Task RollsBackRowsTheStatementDidChangeWhenTheyAreMoreThanExpectSays()
        {
            db.Exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (3, 'sato', '未入力', 0)");
            var before = Visits();
            var (status, body) = await Ask(new { name = "visit_mark", @params = new { status = "確認" } }, "admin");
            Assert.Equal(409, status);
            Assert.Contains("変わる行が 3 行で、actions/visit_mark.sql の -- expect: 1 に合わないので取り消しました", ErrorOf(body));
            Assert.Equal(3, JsonNode.Parse(body)!["rows"]!.GetValue<int>());
            Assert.Equal(before, Visits());
            // and the connection is not left in a transaction: the next write is kept
            db.Exec("UPDATE wb_visits SET status = '済' WHERE id IN (2, 3)");
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "visit_mark", @params = new { status = "確認" } }, "admin"));
            Assert.Equal(new object?[] { "確認", "済", "済" }, Visits().Select(r => r[4]).ToArray());
        }

        [SqlServerFact]
        public async Task InsertsOneRowWithoutExpectOptionalValuesAsNullAndDatesInTheirRange()
        {
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "visit_new", @params = new { id = 10, visit_on = "2026-12-07" } }, "tanaka"));
            Assert.Equal(new object?[] { 10, "tanaka", null, null, "未入力", 0, null }, Visits().Single(r => (int)r[0]! == 10));
            Assert.Equal(
                (400, Json(new { error = "actions/visit_new.sql: パラメーター visit_on は 2026-01-01 以降にしてください（\"2025-12-31\" が来ました）" })),
                await Ask(new { name = "visit_new", @params = new { id = 11, visit_on = "2025-12-31" } }, "tanaka"));
            Assert.Contains("2026-12-31 以前にしてください", ErrorOf((await Ask(new { name = "visit_new", @params = new { id = 11, visit_on = "2027-01-01" } }, "tanaka")).body));
            Assert.Contains("visit_on には日付", ErrorOf((await Ask(new { name = "visit_new", @params = new { id = 11, visit_on = "12/7" } }, "tanaka")).body));
        }

        [SqlServerFact]
        public async Task ChecksTheValues()
        {
            async Task<string> T(Dictionary<string, object?> more)
            {
                var p = new Dictionary<string, object?> { ["id"] = 1, ["version"] = 0, ["result"] = "不在" };
                foreach (var m in more) p[m.Key] = m.Value;
                return ErrorOf((await Ask(new { name = "visit_result", @params = p }, "sato")).body);
            }
            Assert.Contains("id には整数", await T(new Dictionary<string, object?> { ["id"] = "1" }));
            Assert.Equal("actions/visit_result.sql: パラメーター note の文字が長すぎます（10 文字まで）", await T(new Dictionary<string, object?> { ["note"] = "12345678901" }));
            Assert.Contains("result に値を入れてください", await T(new Dictionary<string, object?> { ["result"] = " " }));
            Assert.Contains("result の値がありません", await T(new Dictionary<string, object?> { ["result"] = null }));
            Assert.Contains("owner はありません（使えるのは id, version, result, note）", await T(new Dictionary<string, object?> { ["owner"] = "suzuki" }));
            Assert.Contains("user.id は渡せません", await T(new Dictionary<string, object?> { ["user.id"] = "suzuki" }));
            Assert.Contains("id の値がありません", ErrorOf((await Ask(new { name = "visit_result", @params = new { version = 0, result = "不在" } }, "sato")).body));
            Assert.Equal(0, Visits()[0][5]);
            Assert.All(records, r => Assert.Equal(400, r.Status));
        }

        [SqlServerFact]
        public async Task ChecksAValuesParameterAgainstItsDatasetUnlessThatHasParameters()
        {
            Assert.Equal(
                (400, Json(new { error = "actions/visit_result.sql: パラメーター result の \"成約\" は候補（api/results.sql）にありません" })),
                await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "成約" } }, "sato"));
            // results_from has a parameter: not checked here
            Assert.Equal(200, (await Ask(new { name = "visit_new", @params = new { id = 12, visit_on = "2026-12-07", section = "どれでも" } }, "tanaka")).status);
        }

        [SqlServerFact]
        public async Task NeedsASignedInUserWithOneOfTheRoles()
        {
            Assert.Equal((401, "{\"error\":\"ログインしていません\",\"access\":1}"), await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "不在" } }));
            Assert.Equal(
                (403, Json(new { error = "actions/visit_result.sql をする役割がありません（利用者 tanaka）" })),
                await Ask(new { name = "visit_result", @params = new { id = 1, version = 0, result = "不在" } }, "tanaka"));
            Assert.Equal(403, (await Ask(new { name = "visit_delete", @params = new { ids = new[] { 1 } } }, "sato")).status);
            Assert.Equal(2, Visits().Count);
            Assert.Equal(new[] { (401, (string?)null), (403, "tanaka"), (403, "sato") }, records.Select(r => (r.Status, r.User)).ToArray());
        }

        [SqlServerFact]
        public async Task TakesTheUsersAttributesAndRefusesAUserWithout()
        {
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "visit_section", @params = new { id = 2 } }, "sato"));
            Assert.Equal("東京", Visits()[1][4]);
            Assert.Equal(
                (403, Json(new { error = "利用者 suzuki に属性 section がありません（actions/visit_section.sql の :user.section）" })),
                await Ask(new { name = "visit_section", @params = new { id = 2 } }, "suzuki"));
        }

        [SqlServerFact]
        public async Task ShowsTheDatabasesOwnRefusals()
        {
            db.Exec("CREATE OR ALTER TRIGGER wb_ng ON wb_visits AFTER INSERT AS IF EXISTS (SELECT 1 FROM inserted WHERE note = 'ng') THROW 50001, N'この日はもう予約があります', 1;");
            Assert.Equal((422, Json(new { error = "この日はもう予約があります" })), await Ask(new { name = "visit_new", @params = new { id = 20, visit_on = "2026-12-07", note = "ng" } }, "tanaka"));
            Assert.Equal((422, Json(new { error = "同じものがもうあります" })), await Ask(new { name = "visit_new", @params = new { id = 1, visit_on = "2026-12-07" } }, "tanaka"));
            Assert.Equal(2, Visits().Count);
            // the database's words for the key go to the server's log only
            Assert.Contains(lines, l => l.StartsWith("actions/visit_new.sql: ", StringComparison.Ordinal));
        }

        [SqlServerFact]
        public async Task RefusesAnotherSitesPageUnlessItsOriginIsAllowed()
        {
            var body = new { name = "visit_result", @params = new { id = 1, version = 0, result = "不在" } };
            Assert.Equal(403, (await Ask(body, "sato", new Dictionary<string, string> { ["sec-fetch-site"] = "cross-site", ["origin"] = "https://evil.example" })).status);
            Assert.Equal(403, (await Ask(body, "sato", new Dictionary<string, string> { ["sec-fetch-site"] = "same-site", ["origin"] = "https://other.localhost" })).status);
            Assert.Equal(
                "ほかのサイトのページからの書き込みなので断りました（Origin: https://evil.example）。埋め込み先のページから書くときは、そのオリジンを DevBIOptions.AllowedOrigins に書きます",
                ErrorOf((await Ask(body, "sato", new Dictionary<string, string> { ["origin"] = "https://evil.example" })).body));
            Assert.Equal(0, Visits()[0][5]);
            // the same origin (by the browser's word, or the Host) is fine
            Assert.Equal(200, (await Ask(body, "sato", new Dictionary<string, string> { ["sec-fetch-site"] = "same-origin", ["origin"] = "https://reports.example" })).status);
            Assert.Equal(200, (await Ask(new { name = "visit_result", @params = new { id = 1, version = 1, result = "不在" } }, "sato", new Dictionary<string, string> { ["origin"] = "http://localhost" })).status);
            var allowed = Api(new[] { "https://Portal.example:443/" });
            var (status, _) = await Send(allowed, "action", "POST", JsonSerializer.Serialize(new { name = "visit_result", @params = new { id = 1, version = 2, result = "不在" } }), "sato", new Dictionary<string, string> { ["sec-fetch-site"] = "cross-site", ["origin"] = "https://portal.example" });
            Assert.Equal(200, status);
            Assert.Throws<ArgumentException>(() => Api(new[] { "portal.example" }));
        }

        [SqlServerFact]
        public async Task TakesJsonOnlyAndTellsUnknownBrokenAndUnconnectedActions()
        {
            Assert.Equal(415, (await Send(api, "action", "POST", "{}", "sato", contentType: "text/plain")).status);
            Assert.Equal(405, (await Send(api, "action", "GET", null, "sato")).status);
            Assert.Equal((404, Json(new { error = "操作 nothing はありません（actions/nothing.sql）" })), await Ask(new { name = "nothing" }, "sato"));
            Assert.Equal(404, (await Ask(new { name = "../api/visits" }, "sato")).status);
            Assert.Equal(
                (500, Json(new { error = "actions/broken.sql: UPDATE には WHERE が要ります（全部の行を変えるときも、WHERE 1 = 1 とわざと書きます）" })),
                await Ask(new { name = "broken" }, "sato"));
            // DEVBI_WRITE_DB_OTHER is not there: never DEVBI_DB_OTHER or DEVBI_DB instead
            Assert.Equal(
                (404, Json(new { error = "actions/elsewhere.sql は使えません。書き込み用の接続先がありません（DEVBI_WRITE_DB_OTHER の接続を DevBIOptions.ConnectWrite で返します）" })),
                await Ask(new { name = "elsewhere" }, "sato"));
            // the roles come first: someone who may not run it learns nothing of its connection
            Assert.Equal((403, Json(new { error = "actions/elsewhere_admin.sql をする役割がありません（利用者 sato）" })), await Ask(new { name = "elsewhere_admin" }, "sato"));
            Assert.Single(lines, l => l.Contains("DEVBI_WRITE_DB_OTHER"));
            Assert.Equal(2, Visits().Count);
            // the request's own mistakes
            Assert.Equal((400, Json(new { error = "リクエストの JSON はオブジェクトで送ってください" })), await Send(api, "action", "POST", "[1]", "sato"));
            Assert.Equal((400, Json(new { error = "name（actions/ の SQL ファイルの名前）がありません" })), await Send(api, "action", "POST", "null", "sato"));
            Assert.Equal((400, Json(new { error = "params はオブジェクトで送ってください" })), await Send(api, "action", "POST", "{\"name\":\"visit_result\",\"params\":[1]}", "sato"));
        }

        [SqlServerFact]
        public async Task NoValuesRecordsTheNamesOnlyAndNoErrorThatQuotesAValue()
        {
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "visit_delete", @params = new { ids = new[] { 1 } } }, "admin"));
            Assert.Equal(("admin", "visit_delete", 1, 200), (records[0].User, records[0].Action, records[0].Rows, records[0].Status));
            Assert.Equal(new[] { "ids" }, records[0].Names);
            Assert.Null(records[0].Params);
            // the person who sent it sees the value; the record does not keep it
            Assert.Contains("\"secret-4321\" が来ました", ErrorOf((await Ask(new { name = "visit_delete", @params = new { ids = new[] { "secret-4321" } } }, "admin")).body));
            Assert.Equal((400, "actions/visit_delete.sql: パラメーター ids の値が合いません（-- log: no-values なので、値は記録しません）"), (records[1].Status, records[1].Error));
            Assert.DoesNotContain(records, r => r.ToJson().Contains("secret-4321"));
        }

        [SqlServerFact]
        public async Task SchemaListsTheActionsEachUserMayRun()
        {
            async Task<JsonNode> Schema(string? user) => JsonNode.Parse((await Send(api, "schema", "GET", null, user)).body)!;
            var sato = (await Schema("sato"))["actions"]!.AsArray();
            Assert.Equal(new[] { "broken", "visit_close", "visit_new", "visit_result", "visit_section" }, sato.Select(a => a!["name"]!.GetValue<string>()));
            Assert.Contains("WHERE が要ります", sato[0]!["error"]!.GetValue<string>());
            Assert.Equal(
                "{\"name\":\"visit_result\",\"description\":\"訪問の結果を入れる。担当の本人だけ。\",\"parameters\":[{\"name\":\"id\",\"type\":\"integer\",\"hidden\":true},{\"name\":\"version\",\"type\":\"integer\",\"hidden\":true},{\"name\":\"result\",\"type\":\"text\",\"label\":\"結果\",\"values\":\"results\"},{\"name\":\"note\",\"type\":\"text\",\"label\":\"メモ\",\"optional\":true,\"max\":\"10\"}],\"connection\":\"DEVBI_WRITE_DB\"}",
                sato.Single(a => a!["name"]!.GetValue<string>() == "visit_result")!.ToJsonString(new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
            Assert.Equal(new[] { "broken", "result_add", "visit_delete", "visit_mark", "visit_new" }, (await Schema("admin"))["actions"]!.AsArray().Select(a => a!["name"]!.GetValue<string>()));
            Assert.Empty((await Schema(null))["actions"]!.AsArray());
            // without ConnectWrite: closed, no actions key, api/action 404
            var closed = new DevBIApi(new DevBIOptions { Directory = db.Directory, Connect = _ => null });
            Assert.Null(JsonNode.Parse((await Send(closed, "schema", "GET", null, "sato")).body)!["actions"]);
            Assert.Equal((404, Json(new { error = "このサーバーでは書き戻し（actions/）を使えません" })), await Send(closed, "action", "POST", "{\"name\":\"visit_result\"}", "sato"));
        }

        [SqlServerFact]
        public async Task RunActionAsyncDoesTheSameForTheHostAndIsRecorded()
        {
            Assert.Equal(1, await api.RunActionAsync("visit_result", new Dictionary<string, object?> { ["id"] = 1, ["version"] = 0, ["result"] = "不在" }, UserOf("sato")));
            var conflict = await Assert.ThrowsAsync<ActionConflictException>(() => api.RunActionAsync("visit_result", new Dictionary<string, object?> { ["id"] = 1, ["version"] = 0, ["result"] = "不在" }, UserOf("sato")));
            Assert.Equal((409, (int?)0), (conflict.Status, conflict.Rows));
            Assert.Equal(401, (await Assert.ThrowsAsync<ApiException>(() => api.RunActionAsync("visit_result", null, null))).Status);
            Assert.Equal(1, await api.RunActionAsync("visit_delete", new Dictionary<string, object?> { ["ids"] = new[] { 2 } }, UserOf("admin")));
            Assert.Equal(new[] { 200, 409, 401, 200 }, records.Select(r => r.Status));
        }

        [SqlServerFact]
        public async Task MergeAddsARowOnceThenNone()
        {
            Assert.Equal((200, "{\"rows\":1}"), await Ask(new { name = "result_add", @params = new { code = "成約" } }, "admin"));
            Assert.Equal((200, "{\"rows\":0}"), await Ask(new { name = "result_add", @params = new { code = "成約" } }, "admin"));
            Assert.Equal(new[] { "不在", "受注見込み", "成約" }.OrderBy(x => x, StringComparer.Ordinal), db.Rows("SELECT code FROM wb_results").Select(r => (string)r[0]!).OrderBy(x => x, StringComparer.Ordinal));
        }

        [SqlServerFact]
        public async Task AStoredProcedureHasNoRowsToCount()
        {
            db.Exec("CREATE OR ALTER PROCEDURE wb_close @id int AS UPDATE wb_visits SET status = '完了' WHERE id = @id");
            Assert.Equal((200, "{}"), await Ask(new { name = "visit_close", @params = new { id = 1 } }, "sato"));
            Assert.Equal("完了", Visits()[0][4]);
            Assert.Null(records.Single().Rows);
        }

        [SqlServerFact]
        public async Task ATimeLimitStopsAStatementThatWaitsForALockAndNothingOfItStays()
        {
            using var holder = db.Open();
            using var held = holder.BeginTransaction();
            using (var hold = holder.CreateCommand())
            {
                hold.Transaction = held;
                hold.CommandText = "UPDATE wb_visits SET version = 5 WHERE id = 1";
                hold.ExecuteNonQuery();
            }
            var started = Stopwatch.StartNew();
            using (var conn = db.Open())
            {
                var e = await Assert.ThrowsAsync<TimeoutException>(() => SqlServerWrite.WriteAsync(conn, "UPDATE wb_visits SET status = 'x' WHERE id = 1", new object?[0], TimeSpan.FromSeconds(1), "", null));
                Assert.Contains("1 秒を過ぎたので止めました", e.Message);
            }
            Assert.True(started.ElapsedMilliseconds < 8000, $"{started.ElapsedMilliseconds} ms");
            held.Rollback();
            Assert.Equal(new object?[] { "未入力", 0 }, db.Rows("SELECT status, version FROM wb_visits WHERE id = 1").Single());
            // it writes again
            using (var conn = db.Open())
            {
                var done = await SqlServerWrite.WriteAsync(conn, "UPDATE wb_visits SET status = 'y' WHERE id = 1", new object?[0], TimeSpan.FromSeconds(5), "", null);
                Assert.Equal((1, true), (done.Rows, done.Committed));
            }
        }

        [SqlServerFact]
        public async Task ATriggersOwnChangesAreNotCountedAndTheDatabasesRefusalsAre422()
        {
            db.Exec("DROP TABLE IF EXISTS wb_log; CREATE TABLE wb_log (n INT)");
            db.Exec("CREATE OR ALTER TRIGGER wb_audit ON wb_visits AFTER UPDATE AS INSERT INTO wb_log (n) SELECT 1 UNION ALL SELECT 2");
            using (var conn = db.Open())
            {
                var done = await SqlServerWrite.WriteAsync(conn, "UPDATE wb_visits SET status = 'x' WHERE id = 1", new object?[0], TimeSpan.FromSeconds(30), "", rows => rows == 1);
                Assert.Equal((1, true), (done.Rows, done.Committed));
            }
            Assert.Equal(2, db.Rows("SELECT COUNT(*) FROM wb_log").Single()[0]);
            db.Exec("CREATE OR ALTER PROCEDURE wb_refuse AS RAISERROR(N'締め済みです', 16, 1)");
            using (var conn = db.Open())
            {
                var refused = await Assert.ThrowsAsync<ActionRefusedException>(() => SqlServerWrite.WriteAsync(conn, "EXEC wb_refuse", new object?[0], TimeSpan.FromSeconds(30), "", null));
                Assert.Equal("締め済みです", refused.Message);
            }
        }

        [SqlServerFact]
        public async Task ASecondStatementThatGivesRowsIsRolledBack()
        {
            using (var conn = db.Open())
            {
                var e = await Assert.ThrowsAsync<InvalidOperationException>(() => SqlServerWrite.WriteAsync(conn, "UPDATE wb_visits SET status = 'x' WHERE id = 1 (SELECT 1 AS n)", new object?[0], TimeSpan.FromSeconds(30), "", null));
                Assert.Contains("結果の行を返しました", e.Message);
            }
            Assert.Equal("未入力", db.Rows("SELECT status FROM wb_visits WHERE id = 1").Single()[0]);
            // an OUTPUT clause's rows are its own
            using (var conn = db.Open())
            {
                var done = await SqlServerWrite.WriteAsync(conn, "UPDATE wb_visits SET status = 'y' OUTPUT inserted.id WHERE id = 1", new object?[0], TimeSpan.FromSeconds(30), "", null);
                Assert.Equal((1, true), (done.Rows, done.Committed));
            }
        }

        [Fact]
        public void TheRecordKeepsTextShortAndListsAsLists()
        {
            var e = new ActionLogEntry("2026-12-07T10:00:00+09:00", "sato", "x", new List<KeyValuePair<string, object?>> { new("a", "b\"c"), new("ids", new List<object?> { 1L, 2L }), new("n", null) }, null, null, 400, 3, "だめ");
            Assert.Equal("{\"at\":\"2026-12-07T10:00:00+09:00\",\"user\":\"sato\",\"action\":\"x\",\"params\":{\"a\":\"b\\\"c\",\"ids\":[1,2],\"n\":null},\"status\":400,\"ms\":3,\"error\":\"だめ\"}", e.ToJson());
            Assert.Equal("{\"at\":\"t\",\"names\":[\"a\"],\"status\":401,\"ms\":0}", new ActionLogEntry("t", null, null, null, new[] { "a" }, null, 401, 0, null).ToJson());
        }
    }
}
