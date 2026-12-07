// The sales example's dashboards and its api/*.sql on SQL Server, served by ASP.NET Core: what devbi-serve does,
// in C#. From dotnet/, after `pnpm --filter devbi-example-sales build` and `copy-db` (docs/reference.md):
//
//   ConnectionStrings__DEVBI_DB="Server=127.0.0.1;Database=master;User Id=devbi_reader;Password=...;TrustServerCertificate=true" \
//     dotnet run --project samples/DevBI.Sample -- --urls http://127.0.0.1:4179
//
// Then open http://127.0.0.1:4179/#/sales-db. Write-back (actions/*.sql, the schedule's input) needs a write
// connection (ConnectionStrings__DEVBI_WRITE_DB) and someone signed in: to try it without a sign-in, see DevBI:TryUser.
using System.Security.Claims;
using DevBI.Server;
using DevBI.Server.AspNetCore;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);
// examples/sales: api/*.sql, and dist/ (the built dashboards)
var example = Path.GetFullPath(builder.Configuration["DevBI:Example"] ?? Path.Combine(builder.Environment.ContentRootPath, "..", "..", "..", "examples", "sales"));
// Write-back's antiforgery token: the page sends it back in this header (DevBI's dashboards do it by themselves).
builder.Services.AddAntiforgery(o => o.HeaderName = "X-XSRF-TOKEN");
var app = builder.Build();

// To try write-back without a sign-in (docs/manual-check.md): DevBI__TryUser=sato DevBI__TryRoles=予定の入力 make every
// request that person, with those roles. Only with ASPNETCORE_ENVIRONMENT=Development: an app never lets the request
// pick its user. A real app signs people in instead (Windows authentication, OpenID Connect; see RequireUser below).
var tryUser = app.Configuration["DevBI:TryUser"];
if (!string.IsNullOrEmpty(tryUser))
{
    if (!app.Environment.IsDevelopment()) throw new InvalidOperationException("DevBI:TryUser は試すとき（ASPNETCORE_ENVIRONMENT=Development）だけ使えます");
    var claims = new List<Claim> { new(ClaimTypes.Name, tryUser) };
    claims.AddRange((app.Configuration["DevBI:TryRoles"] ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(r => new Claim(ClaimTypes.Role, r)));
    var tried = new ClaimsPrincipal(new ClaimsIdentity(claims, "try"));
    app.Use((context, next) =>
    {
        context.User = tried;
        return next(context);
    });
}

// The connection strings by name (DEVBI_DB, DEVBI_WRITE_DB, DEVBI_DB_ERP, ...): appsettings.json, or the environment
// variable ConnectionStrings__DEVBI_DB.
SqlConnection? Connection(string name) => app.Configuration.GetConnectionString(name) is { Length: > 0 } text ? new SqlConnection(text) : null;

var api = new DevBIApi(new DevBIOptions
{
    Directory = example,
    // DEVBI_DB, or DEVBI_DB_ERP for a file with "-- connection: erp". Give it a login that may only SELECT.
    Connect = Connection,
    // Write-back (actions/*.sql): DEVBI_WRITE_DB (DEVBI_WRITE_DB_ERP for "-- connection: erp"), a login that may only
    // write the tables the actions write; never the read connection. Without DEVBI_WRITE_DB, write-back is closed here.
    ConnectWrite = app.Configuration.GetConnectionString("DEVBI_WRITE_DB") is { Length: > 0 } ? Connection : null,
    Log = line => app.Logger.LogInformation("{Line}", line),
    // Each action's record (who, when, which, the values, the rows, the answer), refused ones too: to the app's log
    // here, with its parts as fields; a file or a table of the app's own is as easy.
    ActionLog = entry => app.Logger.LogInformation("書き戻し {Action} {User} {Status} {Entry}", entry.Action, entry.User, entry.Status, entry.ToJson()),
    // Rows by who signed in (api/*.sql with :user.<attr>, docs/reference.md): RequireUser = true, a sign-in
    // (Windows: builder.Services.AddAuthentication(NegotiateDefaults.AuthenticationScheme).AddNegotiate()), and
    // app.MapDevBIApi("/", api).RequireAuthorization(), and a sign-in for the static files too (snapshots/, data/:
    // a FallbackPolicy, with UseStaticFiles after UseAuthorization). HttpContext.User is then the user the SQL sees.
    // This sample has no sign-in: with DevBI__RequireUser=true (docs/manual-check.md) every API request is 401.
    RequireUser = app.Configuration.GetValue<bool>("DevBI:RequireUser"),
});

// Write-back's antiforgery token, on top of the API's own refusal of another site's page: api/schema (which the page
// reads before it writes) hands the page a token in the XSRF-TOKEN cookie, the page sends it back in the X-XSRF-TOKEN
// header with each api/action, and a write without it is refused (mayWrite: on the endpoint, whatever path reached it).
// The token is the signed-in user's.
var antiforgery = app.Services.GetRequiredService<IAntiforgery>();
app.Use((context, next) =>
{
    if (HttpMethods.IsGet(context.Request.Method) && context.Request.Path.Equals("/api/schema"))
    {
        var tokens = antiforgery.GetAndStoreTokens(context);
        context.Response.Cookies.Append("XSRF-TOKEN", tokens.RequestToken!, new CookieOptions { HttpOnly = false, SameSite = SameSiteMode.Strict, Secure = context.Request.IsHttps });
    }
    return next(context);
});
app.MapDevBIApi("/", api, mayWrite: antiforgery.IsRequestValidAsync);

// The dashboards: with the types ASP.NET Core does not know (.arrows snapshots, .arrow and .parquet data files).
var site = new PhysicalFileProvider(Path.Combine(example, "dist"));
var types = new FileExtensionContentTypeProvider();
types.Mappings[".arrows"] = DevBIApi.ArrowStreamType;
types.Mappings[".arrow"] = "application/vnd.apache.arrow.file";
types.Mappings[".parquet"] = "application/vnd.apache.parquet";
app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = site });
app.UseStaticFiles(new StaticFileOptions { FileProvider = site, ContentTypeProvider = types });

app.Run();
