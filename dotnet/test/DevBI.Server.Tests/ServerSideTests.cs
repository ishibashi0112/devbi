// The server-side table on a real SQL Server (DEVBI_TEST_MSSQL), what only C# can show: the statement stopped in the
// database when the request goes away, the turns of one person, and the answers' headers and JSON. The behaviour of
// the filters, sorts and lists is the same cases as devbi-serve's (packages/server/test/csharp.test.ts runs them on
// the C# sample over HTTP), and the SQL is compared with TypeScript's in ParityTests.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Apache.Arrow;
using Apache.Arrow.Ipc;
using Microsoft.Data.SqlClient;
using Xunit;

namespace DevBI.Server.Tests
{
    [Collection("SQL Server")]
    public class ServerSideTests
    {
        // (grouped: SQL Server counts the rows of a lone COUNT_BIG(*) as 1 without running it)
        private const string Slow = "SELECT a.name AS n, COUNT_BIG(*) AS c FROM sys.all_objects a CROSS JOIN sys.all_objects b CROSS JOIN sys.all_objects c WHERE CHECKSUM(a.name, b.name, c.name) = 7 GROUP BY a.name";

        private readonly SqlServer db;
        private readonly string dir;

        public ServerSideTests(SqlServer db)
        {
            this.db = db;
            dir = Directory.CreateTempSubdirectory("devbi-mssql-ss-").FullName;
            Directory.CreateDirectory(Path.Combine(dir, "api"));
            File.WriteAllText(Path.Combine(dir, "api", "ss_slow.sql"), "-- key: n\n" + Slow + " -- devbi_ss_slow");
            File.WriteAllText(Path.Combine(dir, "api", "ss_customers.sql"), "-- 顧客\n-- key: id\nSELECT id, name AS 顧客, region AS 地域 FROM customers ORDER BY 地域, id");
        }

        private DevBIApi Api(List<string>? log = null, TimeSpan? queue = null) =>
            new DevBIApi(new DevBIOptions
            {
                Directory = dir,
                Connect = name => name == "DEVBI_DB" ? new SqlConnection(SqlServer.ConnectionString) : null,
                ExposeErrors = true,
                Log = log == null ? null : line => { lock (log) log.Add(line); },
                QueueTimeout = queue ?? TimeSpan.FromSeconds(30),
            });

        private static ApiRequest Post(string action, string json, DevBIUser? user = null, string? acceptEncoding = null) =>
            new ApiRequest
            {
                Action = action,
                Method = "POST",
                ContentType = "application/json",
                AcceptEncoding = acceptEncoding,
                Body = new MemoryStream(Encoding.UTF8.GetBytes(json)),
                User = user,
                Client = "10.0.0.1",
            };

        /// <summary>How many statements with the marker run in SQL Server now.</summary>
        private static int Running(string marker)
        {
            using var conn = new SqlConnection(SqlServer.ConnectionString);
            conn.Open();
            using var command = conn.CreateCommand();
            command.CommandText = "SELECT COUNT(*) FROM sys.dm_exec_requests r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) t WHERE t.text LIKE @m AND r.session_id <> @@SPID";
            command.Parameters.AddWithValue("@m", "%" + marker + "%");
            return (int)command.ExecuteScalar()!;
        }

        private static async Task<int> RunningSoon(string marker, int want)
        {
            for (int i = 0; i < 50; i++)
            {
                var n = Running(marker);
                if (n == want) return n;
                await Task.Delay(100);
            }
            return Running(marker);
        }

        [SqlServerFact]
        public async Task StopsTheStatementInSqlServerWhenTheRequestGoesAway()
        {
            var log = new List<string>();
            var api = Api(log);
            using var gone = new CancellationTokenSource();
            var started = Stopwatch.StartNew();
            var asked = api.HandleAsync(Post("rows", "{\"name\":\"ss_slow\",\"start\":0,\"end\":100,\"count\":true}"), gone.Token);
            Assert.Equal(2, await RunningSoon("devbi_ss_slow", 2));
            gone.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => asked);
            Assert.True(started.ElapsedMilliseconds < 6000, $"{started.ElapsedMilliseconds} ms");
            // both statements (the block and its count) are gone from the database
            Assert.Equal(0, await RunningSoon("devbi_ss_slow", 0));
            Assert.Matches("^api/ss_slow\\.sql 0–100: 止めました（見る人が要求を取り消しました）、[0-9]+ ms$", Assert.Single(log));
        }

        [SqlServerFact]
        public async Task RunsThreeStatementsOfOnePersonAtOnce()
        {
            var api = Api(queue: TimeSpan.FromMilliseconds(300));
            var yamada = new DevBIUser { Id = "yamada" };
            using var stop = new CancellationTokenSource();
            var slow = Enumerable.Range(0, 3).Select(_ => api.HandleAsync(Post("rows", "{\"name\":\"ss_slow\",\"start\":0,\"end\":1}", yamada), stop.Token)).ToList();
            try
            {
                Assert.Equal(3, await RunningSoon("devbi_ss_slow", 3));
                // a fourth waits its turn, then 503
                var r = await api.HandleAsync(Post("values", "{\"name\":\"ss_customers\",\"column\":\"地域\"}", yamada));
                Assert.Equal((503, "{\"error\":\"表の読み込みが重なっています。少し待ってから、もう一度読んでください\"}"), (r.Status, Encoding.UTF8.GetString(r.Body)));
                // someone else is not kept waiting
                r = await api.HandleAsync(Post("values", "{\"name\":\"ss_customers\",\"column\":\"地域\"}", new DevBIUser { Id = "suzuki" }));
                Assert.Equal(200, r.Status);
            }
            finally
            {
                stop.Cancel();
                foreach (var t in slow) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => t);
            }
            Assert.Equal(0, await RunningSoon("devbi_ss_slow", 0));
            // the turns were given back
            Assert.Equal(200, (await api.HandleAsync(Post("values", "{\"name\":\"ss_customers\",\"column\":\"地域\"}", yamada))).Status);
        }

        [SqlServerFact]
        public async Task AnswersAsDevbiServeDoes()
        {
            var log = new List<string>();
            var api = Api(log);
            var r = await api.HandleAsync(Post("rows", "{\"name\":\"ss_customers\",\"start\":2,\"end\":5,\"count\":true,\"sort\":[{\"columnKey\":\"id\",\"direction\":\"desc\"}]}"));
            Assert.Equal(200, r.Status);
            Assert.Equal(("application/vnd.apache.arrow.stream", "no-store", "3", "Accept-Encoding"), (r.Headers["Content-Type"], r.Headers["Cache-Control"], r.Headers["X-DevBI-Rows"], r.Headers["Vary"]));
            int customers;
            using (var conn = new SqlConnection(SqlServer.ConnectionString))
            {
                conn.Open();
                using var command = conn.CreateCommand();
                command.CommandText = "SELECT COUNT(*) FROM customers";
                customers = (int)command.ExecuteScalar()!;
            }
            Assert.Equal(customers.ToString(), r.Headers["X-DevBI-Total-Rows"]);
            using (var reader = new ArrowStreamReader(new MemoryStream(r.Body)))
            {
                var batch = reader.ReadNextRecordBatch();
                Assert.Equal(new long?[] { customers - 2, customers - 3, customers - 4 }, ((Int64Array)batch.Column("id")).ToArray());
            }
            // every row with the table's filters (the Excel file)
            r = await api.HandleAsync(Post("query", "{\"name\":\"ss_customers\",\"globalText\":\" \",\"sort\":[{\"columnKey\":\"顧客\",\"direction\":\"asc\"}]}", acceptEncoding: "gzip, br"));
            Assert.Equal(200, r.Status);
            Assert.False(r.Headers.ContainsKey("X-DevBI-Total-Rows"));
            Assert.Equal(customers.ToString(), r.Headers["X-DevBI-Rows"]);
            // the list of a column's values, and the rows added up
            r = await api.HandleAsync(Post("values", "{\"name\":\"ss_customers\",\"column\":\"地域\",\"limit\":2}"));
            Assert.Equal("application/json; charset=utf-8", r.Headers["Content-Type"]);
            using (var doc = JsonDocument.Parse(r.Body))
            {
                Assert.Equal(2, doc.RootElement.GetProperty("values").GetArrayLength());
                Assert.True(doc.RootElement.GetProperty("truncated").GetBoolean());
            }
            r = await api.HandleAsync(Post("aggregate", "{\"name\":\"ss_customers\",\"aggs\":{\"id\":[\"count\",\"max\",\"sum\"],\"顧客\":[\"min\"]},\"columnFilters\":{\"id\":{\"kind\":\"numberSet\",\"condition\":{\"mode\":\"comparison\",\"operator\":\"<=\",\"value\":3}}}}"));
            Assert.Equal("{\"id\":{\"count\":3,\"max\":3,\"sum\":6},\"顧客\":{\"min\":" + JsonSerializer.Serialize(MinName(3), new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }) + "}}", Encoding.UTF8.GetString(r.Body));
            r = await api.HandleAsync(Post("aggregate", "{\"name\":\"ss_customers\",\"aggs\":{}}"));
            Assert.Equal("{}", Encoding.UTF8.GetString(r.Body));
            Assert.Equal(
                new[]
                {
                    $"api/ss_customers.sql 2–5: 3 行（全部で {customers:N0} 行）",
                    $"api/ss_customers.sql query: {customers:N0} 行（表の絞り込み付き）",
                    "api/ss_customers.sql values: 2 個（打ち切り）",
                    "api/ss_customers.sql aggregate: 4 個の集計",
                    "api/ss_customers.sql aggregate: 集計なし",
                },
                log.Select(l => Regex.Replace(l, "、[0-9]+ ms$", "")));
            // a dataset without -- key: is not paged
            File.WriteAllText(Path.Combine(dir, "api", "ss_nokey.sql"), "SELECT id FROM customers");
            r = await api.HandleAsync(Post("rows", "{\"name\":\"ss_nokey\",\"start\":0,\"end\":10}"));
            Assert.Equal((400, "{\"error\":\"api/ss_nokey.sql: サーバーで絞る表には -- key: の行が要ります（どの行も同じ順に並べるため）\"}"), (r.Status, Encoding.UTF8.GetString(r.Body)));
            // nor one whose columns have no names
            File.WriteAllText(Path.Combine(dir, "api", "ss_noname.sql"), "-- key: id\nSELECT id, id + 1 FROM customers");
            r = await api.HandleAsync(Post("rows", "{\"name\":\"ss_noname\",\"start\":0,\"end\":10}"));
            Assert.Equal((400, "{\"error\":\"api/ss_noname.sql: 名前のない列があります。サーバーで絞る表のデータセットは、すべての列に AS で名前を付けてください\"}"), (r.Status, Encoding.UTF8.GetString(r.Body)));
        }

        [SqlServerFact]
        public async Task ReadsOddRequestsAsJavaScriptDoes()
        {
            var api = Api();
            async Task<(int, string)> Ask(string action, string json)
            {
                var r = await api.HandleAsync(Post(action, json));
                return (r.Status, Encoding.UTF8.GetString(r.Body));
            }
            // the same aggregate twice, however its text is written: one (new Set)
            Assert.Equal((200, "{\"id\":{\"max\":3}}"), await Ask("aggregate", "{\"name\":\"ss_customers\",\"aggs\":{\"id\":[\"max\",\"\\u006dax\"]},\"columnFilters\":{\"id\":{\"kind\":\"numberSet\",\"condition\":{\"mode\":\"comparison\",\"operator\":\"<=\",\"value\":3}}}}"));
            // an object in a message as JSON.stringify writes it: a name once, with its last value; whole-number names first
            Assert.Equal(
                (400, "{\"error\":\"api/ss_customers.sql: 列 id の絞り込みの kind {\\\"0\\\":2,\\\"b\\\":3} は使えません（numberSet・textSet・dateSet）\"}"),
                await Ask("rows", "{\"name\":\"ss_customers\",\"start\":0,\"end\":1,\"columnFilters\":{\"id\":{\"kind\":{\"b\":1,\"0\":2,\"b\":3}}}}"));
            // the smallest BIGINT, as text (past 2^53)
            File.WriteAllText(Path.Combine(dir, "api", "ss_least.sql"), "-- key: v\nSELECT CAST(-9223372036854775808 AS bigint) AS v");
            Assert.Equal((200, "{\"v\":{\"min\":\"-9223372036854775808\",\"max\":\"-9223372036854775808\"}}"), await Ask("aggregate", "{\"name\":\"ss_least\",\"aggs\":{\"v\":[\"min\",\"max\"]}}"));
            Assert.Equal((200, "{\"values\":[\"-9223372036854775808\"],\"truncated\":false}"), await Ask("values", "{\"name\":\"ss_least\",\"column\":\"v\"}"));
            // two columns of the same name, or two without one: the table's 400, not SQL Server's own check's 500
            File.WriteAllText(Path.Combine(dir, "api", "ss_twice.sql"), "-- key: id\nSELECT id, name, region AS name FROM customers");
            Assert.Equal((400, "{\"error\":\"api/ss_twice.sql: 列 name が 2 つあります。サーバーで絞る表のデータセットは、列の名前を重ねないでください\"}"), await Ask("values", "{\"name\":\"ss_twice\",\"column\":\"id\"}"));
            File.WriteAllText(Path.Combine(dir, "api", "ss_nonames.sql"), "-- key: id\nSELECT id, id + 1, id + 2 FROM customers");
            Assert.Equal((400, "{\"error\":\"api/ss_nonames.sql: 名前のない列があります。サーバーで絞る表のデータセットは、すべての列に AS で名前を付けてください\"}"), await Ask("values", "{\"name\":\"ss_nonames\",\"column\":\"id\"}"));
        }

        private static string MinName(int upTo)
        {
            using var conn = new SqlConnection(SqlServer.ConnectionString);
            conn.Open();
            using var command = conn.CreateCommand();
            command.CommandText = "SELECT MIN(name) FROM customers WHERE id <= @n";
            command.Parameters.AddWithValue("@n", upTo);
            return (string)command.ExecuteScalar()!;
        }
    }
}
