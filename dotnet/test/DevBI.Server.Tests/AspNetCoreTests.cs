// app.MapDevBIApi(...) in an ASP.NET Core app: the paths, every method, the headers, HEAD.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using DevBI.Server.AspNetCore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Xunit;

namespace DevBI.Server.Tests
{
    public class AspNetCoreTests
    {
        private static async Task<(WebApplication app, HttpClient client)> Start(string prefix, List<string>? log = null)
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            var app = builder.Build();
            app.MapDevBIApi(prefix, new DevBIApi(new DevBIOptions { Directory = Repo.Sample, Connect = _ => null, Log = log == null ? null : log.Add }));
            await app.StartAsync();
            return (app, app.GetTestClient());
        }

        /// <summary>
        /// An app whose users sign in (here: who the X-Test-User header says, with the roles of X-Test-Roles), the API in
        /// row-level mode on a folder with one file only 経理 may read.
        /// </summary>
        private static async Task<(WebApplication app, HttpClient client)> StartSignedIn(Func<HttpContext, DevBIUser?>? user = null)
        {
            var dir = Directory.CreateTempSubdirectory("devbi-aspnet-").FullName;
            Directory.CreateDirectory(Path.Combine(dir, "api"));
            File.WriteAllText(Path.Combine(dir, "api", "all.sql"), "-- access: all\nSELECT 1 AS one");
            File.WriteAllText(Path.Combine(dir, "api", "pay.sql"), "-- roles: 経理\n-- access: all\nSELECT 1 AS one");
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            var app = builder.Build();
            app.Use((context, next) =>
            {
                var name = context.Request.Headers["X-Test-User"].ToString();
                if (name.Length > 0)
                {
                    var claims = new List<Claim> { new Claim(ClaimTypes.Name, name), new Claim("oid", "oid-" + name) };
                    claims.AddRange(context.Request.Headers["X-Test-Roles"].ToString().Split(',', StringSplitOptions.RemoveEmptyEntries).Select(r => new Claim(ClaimTypes.Role, r)));
                    context.User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test"));
                }
                return next(context);
            });
            app.MapDevBIApi("/", new DevBIApi(new DevBIOptions { Directory = dir, Connect = _ => null, RequireUser = true }), user);
            await app.StartAsync();
            return (app, app.GetTestClient());
        }

        private static async Task<(HttpStatusCode, string)> Schema(HttpClient client, string? user = null, string? roles = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "/api/schema");
            if (user != null) request.Headers.Add("X-Test-User", user);
            if (roles != null) request.Headers.Add("X-Test-Roles", roles);
            var r = await client.SendAsync(request);
            return (r.StatusCode, await r.Content.ReadAsStringAsync());
        }

        private static string[] Names(string schema) =>
            JsonDocument.Parse(schema).RootElement.GetProperty("datasets").EnumerateArray().Select(d => d.GetProperty("name").GetString()!).ToArray();

        [Fact]
        public async Task HandsTheSignedInUserToTheApi()
        {
            var (app, client) = await StartSignedIn();
            await using var _ = app;
            Assert.Equal((HttpStatusCode.Unauthorized, "{\"error\":\"ログインしていません\",\"access\":1}"), await Schema(client));
            var (status, text) = await Schema(client, "CORP\\yamada");
            Assert.Equal(HttpStatusCode.OK, status);
            Assert.Equal(new[] { "all" }, Names(text));
            Assert.Equal("CORP\\yamada", JsonDocument.Parse(text).RootElement.GetProperty("user").GetProperty("id").GetString());
            // roles through User.IsInRole
            Assert.Equal(new[] { "all", "pay" }, Names((await Schema(client, "CORP\\keiri", "営業,経理")).Item2));
        }

        [Fact]
        public async Task TakesTheUserFromTheAppsOwnFunction()
        {
            var (app, client) = await StartSignedIn(context => new DevBIUser
            {
                Id = context.User.FindFirst("oid")?.Value,
                IsInRole = role => role == "経理" && context.User.IsInRole("CORP\\Managers"),
            });
            await using var _ = app;
            Assert.Equal(HttpStatusCode.Unauthorized, (await Schema(client)).Item1);
            var text = (await Schema(client, "CORP\\yamada", "CORP\\Managers")).Item2;
            Assert.Equal("oid-CORP\\yamada", JsonDocument.Parse(text).RootElement.GetProperty("user").GetProperty("id").GetString());
            Assert.Equal(new[] { "all", "pay" }, Names(text));
        }

        [Fact]
        public async Task AnswersUnderThePrefix()
        {
            var (app, client) = await Start("/reports/");
            await using var _ = app;
            var r = await client.GetAsync("/reports/api/schema");
            Assert.Equal(HttpStatusCode.OK, r.StatusCode);
            Assert.Equal("application/json; charset=utf-8", r.Content.Headers.ContentType!.ToString());
            Assert.Equal("no-store", r.Headers.CacheControl!.ToString());
            using var doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync());
            Assert.Equal(14, doc.RootElement.GetProperty("datasets").GetArrayLength());
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/schema")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/reports/api/other")).StatusCode);
            // HEAD: the headers without the body
            var head = await client.SendAsync(new HttpRequestMessage(HttpMethod.Head, "/reports/api/schema"));
            Assert.Equal(HttpStatusCode.OK, head.StatusCode);
            Assert.Empty(await head.Content.ReadAsByteArrayAsync());
        }

        [Fact]
        public async Task SendsWrongMethodsAndBodiesTheApisAnswers()
        {
            var log = new List<string>();
            var (app, client) = await Start("/", log);
            await using var _ = app;
            var r = await client.GetAsync("/api/query");
            Assert.Equal((HttpStatusCode.MethodNotAllowed, "{\"error\":\"POST で呼んでください\"}"), (r.StatusCode, await r.Content.ReadAsStringAsync()));
            r = await client.DeleteAsync("/api/schema");
            Assert.Equal((HttpStatusCode.MethodNotAllowed, "{\"error\":\"GET で呼んでください\"}"), (r.StatusCode, await r.Content.ReadAsStringAsync()));
            r = await client.PostAsync("/api/query", new StringContent("{\"name\":\"orders\"}", Encoding.UTF8, "text/plain"));
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, r.StatusCode);
            r = await client.PostAsync("/api/query", new StringContent("{\"name\":\"orders\",\"params\":{\"from\":\"2024-04-01\"}}", Encoding.UTF8, "application/json"));
            Assert.Equal((HttpStatusCode.InternalServerError, "{\"error\":\"接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください\"}"), (r.StatusCode, await r.Content.ReadAsStringAsync()));
            Assert.Equal("接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください", log.Single());
        }

        [Fact]
        public async Task MapsWriteBackAndHandsItTheOriginAndHost()
        {
            // the sample has actions/ but no ConnectWrite: closed
            var (closedApp, closed) = await Start("/");
            await using (closedApp)
            {
                var r = await closed.PostAsync("/api/action", new StringContent("{\"name\":\"schedule_add\"}", Encoding.UTF8, "application/json"));
                Assert.Equal((HttpStatusCode.NotFound, "{\"error\":\"このサーバーでは書き戻し（actions/）を使えません\"}"), (r.StatusCode, await r.Content.ReadAsStringAsync()));
                using var schema = JsonDocument.Parse(await closed.GetStringAsync("/api/schema"));
                Assert.False(schema.RootElement.TryGetProperty("actions", out _));
            }
            var dir = Directory.CreateTempSubdirectory("devbi-aspnet-write-").FullName;
            Directory.CreateDirectory(Path.Combine(dir, "actions"));
            File.WriteAllText(Path.Combine(dir, "actions", "mark.sql"), "-- param: id integer\n-- roles: *\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id");
            var log = new List<string>();
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            var app = builder.Build();
            app.Use((context, next) =>
            {
                context.User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim(ClaimTypes.Name, "CORP\\yamada") }, "test"));
                return next(context);
            });
            app.MapDevBIApi("/reports", new DevBIApi(new DevBIOptions { Directory = dir, Connect = _ => null, ConnectWrite = _ => null, Log = log.Add }));
            await app.StartAsync();
            await using var running = app;
            var client = app.GetTestClient();
            async Task<(HttpStatusCode, string)> Post(params (string name, string value)[] headers)
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, "/reports/api/action") { Content = new StringContent("{\"name\":\"mark\",\"params\":{\"id\":1}}", Encoding.UTF8, "application/json") };
                foreach (var (name, value) in headers) request.Headers.Add(name, value);
                var r = await client.SendAsync(request);
                return (r.StatusCode, await r.Content.ReadAsStringAsync());
            }
            // another site's page: by Origin against the Host (TestServer's: localhost), or by the browser's Sec-Fetch-Site
            var (status, body) = await Post(("Origin", "https://evil.example"));
            Assert.Equal(HttpStatusCode.Forbidden, status);
            Assert.Contains("ほかのサイトのページからの書き込みなので断りました（Origin: https://evil.example）", body);
            Assert.Equal(HttpStatusCode.Forbidden, (await Post(("Sec-Fetch-Site", "cross-site"))).Item1);
            // the same origin: on to the action, whose write connection the host does not give
            const string missing = "{\"error\":\"actions/mark.sql は使えません。書き込み用の接続先がありません（DEVBI_WRITE_DB の接続を DevBIOptions.ConnectWrite で返します）\"}";
            Assert.Equal((HttpStatusCode.NotFound, missing), await Post(("Origin", "http://localhost"), ("Sec-Fetch-Site", "same-origin")));
            Assert.Equal((HttpStatusCode.NotFound, missing), await Post(("Origin", "http://localhost")));
            Assert.Equal((HttpStatusCode.NotFound, missing), await Post());
            Assert.Equal(HttpStatusCode.MethodNotAllowed, (await client.GetAsync("/reports/api/action")).StatusCode);
            // listed for nobody: it cannot run here
            using var listed = JsonDocument.Parse(await client.GetStringAsync("/reports/api/schema"));
            Assert.Equal(0, listed.RootElement.GetProperty("actions").GetArrayLength());
            // said once in the log, and each refusal recorded there (no ActionLog)
            Assert.Single(log, l => l.StartsWith("actions/mark.sql: 書き込み用の接続先がないので", StringComparison.Ordinal));
            Assert.Equal(new[] { 403, 403, 404, 404, 404 }, log.Where(l => l.StartsWith("書き戻し ", StringComparison.Ordinal)).Select(l => JsonDocument.Parse(l.Substring(5)).RootElement.GetProperty("status").GetInt32()));
        }

        [Fact]
        public async Task AsksTheAppWhetherAWriteMayGoOnWhateverPathReachedIt()
        {
            var dir = Directory.CreateTempSubdirectory("devbi-aspnet-maywrite-").FullName;
            Directory.CreateDirectory(Path.Combine(dir, "actions"));
            File.WriteAllText(Path.Combine(dir, "actions", "mark.sql"), "-- param: id integer\n-- roles: *\n-- expect: 1\nUPDATE t SET a = 1 WHERE id = :id");
            var asked = new List<string>();
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            var app = builder.Build();
            app.MapDevBIApi("/", new DevBIApi(new DevBIOptions { Directory = dir, Connect = _ => null, ConnectWrite = _ => null, Log = _ => { } }), mayWrite: context =>
            {
                asked.Add(context.Request.Path);
                return Task.FromResult(context.Request.Headers["X-Token"] == "ok");
            });
            await app.StartAsync();
            await using var running = app;
            var client = app.GetTestClient();
            async Task<(HttpStatusCode, string)> Post(string path, string? token = null)
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent("{\"name\":\"mark\",\"params\":{\"id\":1}}", Encoding.UTF8, "application/json") };
                if (token != null) request.Headers.Add("X-Token", token);
                var r = await client.SendAsync(request);
                return (r.StatusCode, await r.Content.ReadAsStringAsync());
            }
            var refused = (HttpStatusCode.Forbidden, "{\"error\":\"" + DevBIApi.WriteRefused + "\"}");
            Assert.Equal(refused, await Post("/api/action"));
            Assert.Equal(refused, await Post("/api/action/"));
            Assert.Equal(refused, await Post("/API/Action"));
            // with it: on to the API (nobody is signed in here)
            Assert.Equal(HttpStatusCode.Unauthorized, (await Post("/api/action/", "ok")).Item1);
            // reads are not asked
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/schema")).StatusCode);
            Assert.Equal(HttpStatusCode.MethodNotAllowed, (await client.GetAsync("/api/action")).StatusCode);
            Assert.Equal(new[] { "/api/action", "/api/action/", "/API/Action", "/api/action/" }, asked);
        }

        [Fact]
        public async Task MapsTheServerSideTablesPaths()
        {
            var log = new List<string>();
            var (app, client) = await Start("/", log);
            await using var _ = app;
            async Task<(HttpStatusCode, string)> Post(string path, string body)
            {
                var r = await client.PostAsync(path, new StringContent(body, Encoding.UTF8, "application/json"));
                return (r.StatusCode, await r.Content.ReadAsStringAsync());
            }
            // the request is read and checked before the database is asked anything
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"start と end は 0 以上の整数で送ってください（end の行は含みません）\"}"), await Post("/api/rows", "{\"name\":\"order_lines\",\"start\":-1,\"end\":10}"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"一度に読めるのは 1,000 行までです（end - start）\"}"), await Post("/api/rows", "{\"name\":\"order_lines\",\"start\":0,\"end\":1001}"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"count は true か false で送ってください\"}"), await Post("/api/rows", "{\"name\":\"order_lines\",\"start\":0,\"end\":10,\"count\":1}"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"limit は 1 から 1,000 までの整数で送ってください\"}"), await Post("/api/values", "{\"name\":\"order_lines\",\"column\":\"地域\",\"limit\":1001}"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"name（api/ の SQL ファイルの名前）がありません\"}"), await Post("/api/aggregate", "null"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"リクエストの JSON はオブジェクトで送ってください\"}"), await Post("/api/aggregate", "[1]"));
            Assert.Equal((HttpStatusCode.BadRequest, "{\"error\":\"params はオブジェクトで送ってください\"}"), await Post("/api/values", "{\"name\":\"order_lines\",\"params\":null}"));
            Assert.Equal(HttpStatusCode.NotFound, (await Post("/api/rows", "{\"name\":\"nope\",\"start\":0,\"end\":1}")).Item1);
            Assert.Equal(HttpStatusCode.MethodNotAllowed, (await client.GetAsync("/api/values")).StatusCode);
            // then the database (none here): the same 500 as api/query
            Assert.Equal(
                (HttpStatusCode.InternalServerError, "{\"error\":\"接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください\"}"),
                await Post("/api/rows", "{\"name\":\"order_lines\",\"params\":{\"from\":\"2024-04-01\",\"to\":null,\"regions\":[\"関東\"],\"customer\":null},\"start\":0,\"end\":100}"));
            // the database before the file's rules, as devbi-serve: api/query with the table's filters too
            Assert.Equal(
                (HttpStatusCode.InternalServerError, "{\"error\":\"接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください\"}"),
                await Post("/api/values", "{\"name\":\"order_lines\",\"params\":{\"from\":\"2024-04-01\"},\"column\":\"地域\"}"));
            Assert.Equal(
                (HttpStatusCode.InternalServerError, "{\"error\":\"接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください\"}"),
                await Post("/api/query", "{\"name\":\"order_lines\",\"params\":{\"from\":\"2024-04-01\",\"to\":null,\"customer\":null},\"globalText\":\"a\"}"));
        }
    }
}
