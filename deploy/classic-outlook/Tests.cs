using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using CanaryOutlook;

public static class Tests
{
    const string Site = "https://demo.example.test";
    const string PathPart = "/api/cases/00000000-0000-0000-0000-000000000001/files/00000000-0000-0000-0000-000000000002/eml-open?token=header.payload.signature";
    static int count;
    static void Check(bool ok, string name) { if (!ok) throw new Exception(name); count++; }
    static string Link(string url) { return "canary-outlook://open/?url=" + Uri.EscapeDataString(url); }
    static void Reject(string uri) { try { Handoff.DownloadUri(uri, Site); } catch (HelperException) { count++; return; } throw new Exception("Accepted an invalid link"); }
    sealed class ResponseHandler : HttpMessageHandler
    {
        readonly HttpResponseMessage response;
        public ResponseHandler(HttpResponseMessage r) { response = r; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) { return Task.FromResult(response); }
    }
    static HttpResponseMessage Response(HttpStatusCode status, string type, byte[] bytes)
    {
        var r = new HttpResponseMessage(status) { Content = new ByteArrayContent(bytes) };
        r.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(type);
        return r;
    }
    static async Task DownloadChecks()
    {
        string dir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "CanaryOutlookTests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string file = System.IO.Path.Combine(dir, "test.eml");
        byte[] original = System.Text.Encoding.UTF8.GetBytes("From: sender@example.test\r\nSubject: Original\r\n\r\nStored bytes\r\n");
        try
        {
            using (var client = new HttpClient(new ResponseHandler(Response(HttpStatusCode.OK, "message/rfc822", original))))
                await Handoff.Download(client, new Uri(Site + PathPart), file);
            Check(Convert.ToBase64String(File.ReadAllBytes(file)) == Convert.ToBase64String(original), "Preserve MIME bytes exactly");
            Handoff.MarkInternetFile(file);
            Check(File.ReadAllText(Handoff.InternetZonePath(file)) == "[ZoneTransfer]\r\nZoneId=3\r\n", "Downloaded email retains the Internet security zone on Windows NTFS");
            Check(Convert.ToBase64String(File.ReadAllBytes(file)) == Convert.ToBase64String(original), "Security zone stream does not alter the original email");
            File.Delete(file);
            foreach (var r in new[] {
                Response(HttpStatusCode.Unauthorized, "message/rfc822", original),
                Response(HttpStatusCode.Forbidden, "message/rfc822", original),
                Response(HttpStatusCode.Redirect, "message/rfc822", original),
                Response(HttpStatusCode.OK, "text/html", original),
                Response(HttpStatusCode.OK, "message/rfc822", new byte[0]) })
            {
                bool rejected = false;
                using (var client = new HttpClient(new ResponseHandler(r)))
                    try { await Handoff.Download(client, new Uri(Site + PathPart), file); } catch (HelperException) { rejected = true; }
                Check(rejected && !File.Exists(file), "Reject unavailable or invalid response without retaining a file");
            }
            var large = Response(HttpStatusCode.OK, "message/rfc822", original);
            large.Content.Headers.ContentLength = Handoff.MaxBytes + 1;
            using (var client = new HttpClient(new ResponseHandler(large)))
            {
                bool rejected = false;
                try { await Handoff.Download(client, new Uri(Site + PathPart), file); } catch (HelperException) { rejected = true; }
                Check(rejected && !File.Exists(file), "Reject excessive advertised size");
            }
        }
        finally { Directory.Delete(dir, true); }
    }
    public static int Main()
    {
        Check(Handoff.DownloadUri(Link(Site + PathPart), Site).AbsoluteUri == Site + PathPart, "Valid scoped link");
        Check(Handoff.Origin(Site + "/") == Site, "Canonical origin");
        foreach (string url in new[] {
            "http://demo.example.test" + PathPart,
            "https://evil.example.test" + PathPart,
            "https://demo.example.test.evil.test" + PathPart,
            "https://demo.example.test:444" + PathPart,
            "https://user@demo.example.test" + PathPart,
            Site + PathPart + "#fragment", Site + PathPart + "&extra=true",
            Site + PathPart.Replace("/api/", "/private/../api/"),
            Site + PathPart.Replace("/eml-open", "/download"),
            Site + PathPart.Replace("header.payload.signature", "bad-token"),
            "file:///C:/Windows/System32/cmd.exe", Site + "/api/auth/me",
            Site + PathPart.Replace("/api/", "/%61pi/") }) Reject(Link(url));
        Reject("canary-outlook://open/?url=" + Uri.EscapeDataString(Site + PathPart) + "\" --install");
        Reject("canary-outlook://setup/?url=" + Uri.EscapeDataString(Site + PathPart));
        Reject("canary-outlook://open/?url=" + new string('x', 16001));
        var launch = Handoff.LaunchInfo(@"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE", @"C:\Users\Test User\AppData\Local\Canary\Cache\0123.eml");
        Check(!launch.UseShellExecute && launch.Arguments == "/eml \"C:\\Users\\Test User\\AppData\\Local\\Canary\\Cache\\0123.eml\"", "Launch classic Outlook with a single quoted EML argument, without shell execution");
        bool blocked = false;
        try { Handoff.LaunchInfo(@"C:\Windows\System32\cmd.exe", @"C:\mail.eml"); } catch (HelperException) { blocked = true; }
        Check(blocked, "Reject alternate executable");
        var sensitive = new HttpRequestException("secret URL token and email body", new WebException("secret token", WebExceptionStatus.SecureChannelFailure));
        string diagnostic = Failure.Describe("download", sensitive);
        Check(diagnostic.Contains("download") && diagnostic.Contains("SecureChannelFailure") && !diagnostic.Contains("secret"), "Network diagnostic is actionable and does not disclose exception messages");
        diagnostic = Failure.Describe("Outlook launch", new System.ComponentModel.Win32Exception(740));
        Check(diagnostic.Contains("email downloaded") && diagnostic.Contains("Windows 740"), "Outlook launch error reports Windows code separately from download");
        Check(Failure.Describe("email protection", new UnauthorizedAccessException("secret")).Contains("Outlook has not been started"), "Zone marking failures do not claim Outlook launch");
        Check(Failure.Describe("download", new TaskCanceledException()).Contains("timed out"), "Timeout diagnostic");
        Check(Failure.Describe("setup", new IOException("secret path")).Contains("cache") && !Failure.Describe("setup", new IOException("secret path")).Contains("secret"), "Local file diagnostic does not disclose paths");
        Check(Failure.Describe("download", new HelperException("Known safe explanation")) == "Known safe explanation", "Retain deliberate safe user-facing errors");
        DownloadChecks().GetAwaiter().GetResult();
        Console.WriteLine(count + " classic Outlook helper checks passed. Outlook itself is not installed on the test runner.");
        return 0;
    }
}
