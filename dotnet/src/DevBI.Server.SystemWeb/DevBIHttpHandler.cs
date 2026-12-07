// DevBI's API in ASP.NET on .NET Framework (WebForms, MVC 5, Web API 2). Set the API once when the app
// starts (Global.asax):
//
//   protected void Application_Start(object sender, EventArgs e)
//   {
//       DevBIHttpHandler.Api = new DevBIApi(new DevBIOptions
//       {
//           Directory = Server.MapPath("~/App_Data/devbi"),   // api/*.sql: where IIS does not send files
//           Connect = name => name == "DEVBI_DB" ? new SqlConnection(ConfigurationManager.ConnectionStrings["DevBI"].ConnectionString) : null,
//       });
//   }
//
// and send the requests under the dashboards' api/ folder to it (web.config, IIS integrated pipeline). The signed-in
// user (HttpContext.User: Windows authentication's CORP\yamada and AD groups) goes to the API for row-level security;
// to take it from elsewhere, derive from DevBIHttpHandler, override UserOf and register that type instead. The same for
// write-back (api/action, with DevBIOptions.ConnectWrite): override MayWrite to check the app's antiforgery token
// (docs/reference.md).
//
//   <location path="Scripts/devbi/api">
//     <system.webServer>
//       <handlers>
//         <add name="DevBI" path="*" verb="*" type="DevBI.Server.SystemWeb.DevBIHttpHandler, DevBI.Server.SystemWeb" preCondition="integratedMode" />
//       </handlers>
//     </system.webServer>
//   </location>
using System;
using System.Threading;
using System.Threading.Tasks;
using System.Web;

namespace DevBI.Server.SystemWeb
{
    public class DevBIHttpHandler : HttpTaskAsyncHandler
    {
        /// <summary>The API every request goes to. Set it in <c>Application_Start</c>.</summary>
        public static DevBIApi? Api { get; set; }

        public override bool IsReusable => true;

        public override async Task ProcessRequestAsync(HttpContext context)
        {
            var api = Api ?? throw new InvalidOperationException("DevBIHttpHandler.Api がありません。Global.asax の Application_Start で設定してください");
            var request = context.Request;
            var response = context.Response;
            // IIS would put its own error page in place of the API's JSON.
            response.TrySkipIisCustomErrors = true;
            var cancel = Disconnected(response);
            ApiResponse answer;
            try
            {
                var action = DevBIApi.ActionOf(request.Path) ?? "";
                // (POST in any case: the API reads the method so)
                answer = action == "action" && string.Equals(request.HttpMethod, "POST", StringComparison.OrdinalIgnoreCase) && !MayWrite(context) ? DevBIApi.ErrorResponse(403, DevBIApi.WriteRefused) : await api.HandleAsync(
                    new ApiRequest
                    {
                        Action = action,
                        Method = request.HttpMethod,
                        ContentType = request.ContentType,
                        AcceptEncoding = request.Headers["Accept-Encoding"],
                        Body = request.GetBufferlessInputStream(),
                        User = UserOf(context),
                        Client = request.UserHostAddress,
                        // api/action: another site's page is refused
                        Origin = request.Headers["Origin"],
                        SecFetchSite = request.Headers["Sec-Fetch-Site"],
                        Host = request.Headers["Host"],
                    },
                    cancel);
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested)
            {
                // The browser went away (another filter was picked): nobody to answer.
                return;
            }
            response.StatusCode = answer.Status;
            foreach (var header in answer.Headers)
            {
                switch (header.Key)
                {
                    case "Content-Type":
                        // "application/json; charset=utf-8": ASP.NET adds the charset itself when it is set apart.
                        var at = header.Value.IndexOf("; charset=", StringComparison.Ordinal);
                        response.ContentType = at < 0 ? header.Value : header.Value.Substring(0, at);
                        response.Charset = at < 0 ? "" : header.Value.Substring(at + "; charset=".Length);
                        break;
                    case "Cache-Control":
                        // ASP.NET writes Cache-Control from its cache policy.
                        response.Cache.SetCacheability(HttpCacheability.NoCache);
                        response.Cache.SetNoStore();
                        break;
                    default:
                        response.AppendHeader(header.Key, header.Value);
                        break;
                }
            }
            if (request.HttpMethod != "HEAD") response.OutputStream.Write(answer.Body, 0, answer.Body.Length);
        }

        /// <summary>
        /// The signed-in user (row-level security): <c>User.Identity.Name</c> as the id and <c>User.IsInRole</c> for
        /// <c>-- roles:</c>. Null when nobody is signed in. Override it to take the id from another claim.
        /// </summary>
        protected virtual DevBIUser? UserOf(HttpContext context)
        {
            var principal = context.User;
            if (principal?.Identity?.IsAuthenticated != true) return null;
            return new DevBIUser { Id = principal.Identity.Name, IsInRole = principal.IsInRole };
        }

        /// <summary>
        /// Whether a write (<c>POST api/action</c>) may go to the API: override it to check the app's antiforgery token
        /// (MVC 5: <c>AntiForgery.Validate(cookie, header)</c>). No: 403 with <see cref="DevBIApi.WriteRefused"/>. Default: yes (the
        /// API itself still refuses another site's page and anyone not signed in).
        /// </summary>
        protected virtual bool MayWrite(HttpContext context) => true;

        /// <summary>Cancelled when the browser goes away (IIS integrated pipeline); elsewhere never.</summary>
        private static CancellationToken Disconnected(HttpResponse response)
        {
            try
            {
                return response.ClientDisconnectedToken;
            }
            catch (PlatformNotSupportedException)
            {
                return CancellationToken.None;
            }
        }
    }
}
