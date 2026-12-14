using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CanaryOutlook
{
    public static class Handoff
    {
        public const long MaxBytes = 100L * 1024 * 1024;
        public static string Origin(string value)
        {
            Uri u;
            if (!Uri.TryCreate(value, UriKind.Absolute, out u) || u.Scheme != "https" ||
                u.UserInfo != "" || u.Query != "" || u.Fragment != "" || u.AbsolutePath != "/")
                throw new InvalidOperationException("Enter the HTTPS address of your Canary site, without a path.");
            return u.GetLeftPart(UriPartial.Authority);
        }

        public static Uri DownloadUri(string argument, string configuredOrigin)
        {
            // Restrict the wire format before URL decoding; quoted command arguments cannot be injected.
            if (argument == null || argument.Length > 16000 ||
                !Regex.IsMatch(argument, @"\Acanary-outlook://open/\?url=[A-Za-z0-9%_.!~*'()-]+\z"))
                throw new InvalidOperationException("Invalid Canary opening link.");
            string raw = Uri.UnescapeDataString(argument.Substring("canary-outlook://open/?url=".Length));
            Uri u;
            if (!Uri.TryCreate(raw, UriKind.Absolute, out u) || u.Scheme != "https" ||
                u.UserInfo != "" || u.Fragment != "" ||
                !String.Equals(u.GetLeftPart(UriPartial.Authority), Origin(configuredOrigin), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("This opening link is not from your configured Canary site.");
            // Compare raw URL too: reject normalization tricks, encoded path separators and extra queries.
            string uuid = @"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
            string endpoint = @"/api/cases/" + uuid + @"/files/" + uuid + @"/eml-open\?token=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+";
            string authority = u.GetLeftPart(UriPartial.Authority);
            if (!Regex.IsMatch(raw, @"\A" + Regex.Escape(authority) + endpoint + @"\z"))
                throw new InvalidOperationException("This is not a saved-email opening link.");
            return u;
        }

        public static async Task Download(HttpClient http, Uri url, string destination)
        {
            bool created = false;
            try
            {
                using (var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(120)))
                using (HttpResponseMessage response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, deadline.Token))
                {
                    if (response.StatusCode != HttpStatusCode.OK)
                        throw new InvalidOperationException("Canary could not provide this email. Reopen it in Canary and try again.");
                    if (response.Content.Headers.ContentType == null ||
                        response.Content.Headers.ContentType.MediaType != "message/rfc822" ||
                        response.Content.Headers.ContentLength > MaxBytes)
                        throw new InvalidOperationException("Canary did not return a supported email file (maximum 100 MB).");
                    using (Stream input = await response.Content.ReadAsStreamAsync())
                    using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    {
                        created = true;
                        byte[] buffer = new byte[65536];
                        long total = 0;
                        int count;
                        while ((count = await input.ReadAsync(buffer, 0, buffer.Length, deadline.Token)) != 0)
                        {
                            total += count;
                            if (total > MaxBytes) throw new InvalidOperationException("The email exceeds the 100 MB opening limit.");
                            await output.WriteAsync(buffer, 0, count, deadline.Token);
                        }
                        if (total == 0) throw new InvalidOperationException("Canary returned an empty email file.");
                    }
                }
            }
            catch { if (created && File.Exists(destination)) File.Delete(destination); throw; }
        }

        public static ProcessStartInfo LaunchInfo(string outlook, string eml)
        {
            if (!Path.IsPathRooted(outlook) || !String.Equals(Path.GetFileName(outlook), "OUTLOOK.EXE", StringComparison.OrdinalIgnoreCase) ||
                !Path.IsPathRooted(eml) || !eml.EndsWith(".eml", StringComparison.OrdinalIgnoreCase) ||
                outlook.IndexOf('"') >= 0 || eml.IndexOf('"') >= 0)
                throw new InvalidOperationException("Invalid classic Outlook installation or email path.");
            return new ProcessStartInfo(outlook, "/eml \"" + eml + "\"") { UseShellExecute = false };
        }
    }

    public static class Program
    {
        static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Canary", "ClassicOutlook");
        static readonly string Exe = Path.Combine(Root, "CanaryOutlook.exe");
        const string Protocol = @"Software\Classes\canary-outlook";

        [STAThread]
        public static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            try
            {
                if (args.Length == 0) { Setup(); return 0; }
                if (args.Length == 1 && args[0] == "--uninstall") { Uninstall(); return 0; }
                if (args.Length != 1) throw new InvalidOperationException("Invalid opening request.");
                Open(args[0]).GetAwaiter().GetResult();
                return 0;
            }
            catch (Exception e)
            {
                // Never display/log request URLs, signed tokens, or raw HTTP exceptions.
                string detail = e is InvalidOperationException ? e.Message :
                    "Could not open the email. Check your connection and helper setup, then try again from Canary.";
                MessageBox.Show(detail, "Canary — Open in Outlook", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        static string FindOutlook()
        {
            foreach (RegistryHive hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            using (RegistryKey root = RegistryKey.OpenBaseKey(hive, view))
            using (RegistryKey key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\OUTLOOK.EXE"))
            {
                string candidate = key == null ? "" : Convert.ToString(key.GetValue("")).Trim('"');
                if (File.Exists(candidate)) return candidate;
            }
            return "";
        }

        static void Setup()
        {
            using (Form form = new Form { Text = "Canary — Classic Outlook setup", Width = 590, Height = 290, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, StartPosition = FormStartPosition.CenterScreen })
            {
                Label help = new Label { Left = 20, Top = 15, Width = 540, Height = 50, Text = "Open saved Canary emails directly in classic Outlook. This installs a helper for your Windows account and registers canary-outlook links." };
                Label label = new Label { Left = 20, Top = 75, Width = 300, Text = "Canary site address (HTTPS)" };
                TextBox origin = new TextBox { Left = 20, Top = 100, Width = 530 };
                Label ol = new Label { Left = 20, Top = 140, Width = 300, Text = "Classic Outlook executable" };
                TextBox outlook = new TextBox { Left = 20, Top = 165, Width = 530, Text = FindOutlook() };
                if (File.Exists(Path.Combine(Root, "origin.txt"))) origin.Text = File.ReadAllText(Path.Combine(Root, "origin.txt"));
                Button install = new Button { Left = 430, Top = 205, Width = 120, Text = "Install helper" };
                install.Click += delegate
                {
                    try
                    {
                        string site = Handoff.Origin(origin.Text.Trim());
                        string app = Path.GetFullPath(outlook.Text.Trim().Trim('"'));
                        Handoff.LaunchInfo(app, Path.Combine(Root, "message.eml"));
                        if (!File.Exists(app)) throw new InvalidOperationException("Select the installed classic OUTLOOK.EXE.");
                        using (RegistryKey existing = Registry.CurrentUser.OpenSubKey(Protocol + @"\shell\open\command"))
                        {
                            string command = existing == null ? "" : Convert.ToString(existing.GetValue(""));
                            if (command != "" && command != "\"" + Exe + "\" \"%1\"")
                                throw new InvalidOperationException("Another application owns canary-outlook links. Remove its registration before installing this helper.");
                        }
                        Directory.CreateDirectory(Root);
                        string current = Application.ExecutablePath;
                        if (!String.Equals(current, Exe, StringComparison.OrdinalIgnoreCase)) File.Copy(current, Exe, true);
                        File.WriteAllText(Path.Combine(Root, "origin.txt"), site);
                        File.WriteAllText(Path.Combine(Root, "outlook.txt"), app);
                        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(Protocol))
                        {
                            key.SetValue("", "URL:Canary Outlook opener");
                            key.SetValue("URL Protocol", "");
                            using (RegistryKey command = key.CreateSubKey(@"shell\open\command")) command.SetValue("", "\"" + Exe + "\" \"%1\"");
                        }
                        MessageBox.Show("Installed. Return to Canary and choose Open in Outlook. Allow the browser to open the helper when prompted.", "Canary");
                        form.Close();
                    }
                    catch (Exception e) { MessageBox.Show(e is InvalidOperationException ? e.Message : "Setup failed. Check the address and Outlook path, then try again.", "Canary setup"); }
                };
                form.Controls.AddRange(new Control[] { help, label, origin, ol, outlook, install });
                Application.Run(form);
            }
        }

        static void Uninstall()
        {
            if (MessageBox.Show("Remove the Canary Outlook link registration and cached email copies?", "Canary", MessageBoxButtons.YesNo) != DialogResult.Yes) return;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(Protocol + @"\shell\open\command"))
            {
                if (key != null && Convert.ToString(key.GetValue("")) != "\"" + Exe + "\" \"%1\"")
                    throw new InvalidOperationException("The protocol is now owned by another application; it has not been removed.");
            }
            Registry.CurrentUser.DeleteSubKeyTree(Protocol, false);
            foreach (string name in new[] { "origin.txt", "outlook.txt" }) File.Delete(Path.Combine(Root, name));
            string cache = Path.Combine(Root, "Cache");
            if (Directory.Exists(cache)) foreach (string file in Directory.GetFiles(cache, "*.eml")) { try { File.Delete(file); } catch (IOException) { } }
            MessageBox.Show("Unregistered. You may now delete the ClassicOutlook folder in your local Canary application data.", "Canary");
        }

        static async Task Open(string argument)
        {
            if (!File.Exists(Path.Combine(Root, "origin.txt"))) throw new InvalidOperationException("Run CanaryOutlook.exe first to set up this Windows computer.");
            Uri url = Handoff.DownloadUri(argument, File.ReadAllText(Path.Combine(Root, "origin.txt")));
            string outlook = File.ReadAllText(Path.Combine(Root, "outlook.txt")).Trim();
            if (!File.Exists(outlook)) throw new InvalidOperationException("Classic Outlook was not found. Run the helper setup again.");
            string cache = Path.Combine(Root, "Cache");
            Directory.CreateDirectory(cache);
            foreach (string old in Directory.GetFiles(cache, "*.eml"))
                if (File.GetLastWriteTimeUtc(old) < DateTime.UtcNow.AddDays(-1)) { try { File.Delete(old); } catch (IOException) { } }
            string file = Path.Combine(cache, Guid.NewGuid().ToString("N") + ".eml");
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            using (HttpClientHandler handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false })
            using (HttpClient http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(120) })
            {
                http.DefaultRequestHeaders.UserAgent.ParseAdd("Canary-Classic-Outlook/1.0");
                await Handoff.Download(http, url, file).ConfigureAwait(false);
            }
            // Retain Internet-zone handling instead of treating server content as a local trusted document.
            File.WriteAllText(file + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n");
            Process.Start(Handoff.LaunchInfo(outlook, file));
        }
    }
}
