using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Web.Script.Serialization;

// One read of the official desktop client's rendered chat. No input, focus or clipboard APIs.
internal static class CopilotReader {
    static readonly Regex Article = new Regex(
        @"^\s*(You said|Copilot said|你说|您说|你説|你說|您說|Copilot\s*[说說])\s*[:：]\s*(.+)$",
        RegexOptions.Singleline | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static bool Official(Process p) {
        string path = p.MainModule.FileName;
        foreach (var directory in new [] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles }) {
            var expected = Path.Combine(Environment.GetFolderPath(directory), @"Microsoft\Copilot\Application\copilotapp.exe");
            if (String.Equals(expected, path, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }
    // The same document window is reused when the user changes threads.
    // Only an opaque digest of the official page's conversation UUID leaves here.
    static string ChatKey(AutomationElement doc) {
        try {
            object provider;
            if (!doc.TryGetCurrentPattern(ValuePattern.Pattern, out provider)) return null;
            Uri page;
            if (!Uri.TryCreate(((ValuePattern)provider).Current.Value, UriKind.Absolute, out page) ||
                page.Scheme != "https" || !page.IsDefaultPort ||
                !String.Equals(page.Host, "cr.m365copilotapp.svc.cloud.microsoft", StringComparison.OrdinalIgnoreCase)) return null;
            var match = Regex.Match(page.AbsolutePath, @"/chat/conversation/([a-f0-9-]{36})/?$", RegexOptions.IgnoreCase);
            Guid id;
            if (!match.Success || !Guid.TryParseExact(match.Groups[1].Value,"D",out id) || id == Guid.Empty) return null;
            using (var sha = System.Security.Cryptography.SHA256.Create()) {
                return BitConverter.ToString(sha.ComputeHash(id.ToByteArray())).Replace("-","").ToLowerInvariant();
            }
        } catch (InvalidOperationException) {return null;}
          catch (ElementNotAvailableException) {return null;}
    }
    static object Read(bool summary) {
        IntPtr handle = IntPtr.Zero;
        int pid = 0;
        foreach (var p in Process.GetProcessesByName("copilotapp")) {
            using (p) {
                if (p.MainWindowHandle == IntPtr.Zero || !Official(p)) continue;
                if (handle != IntPtr.Zero) return new {state="multiple"};
                handle = p.MainWindowHandle;
                pid = p.Id;
            }
        }
        if (handle == IntPtr.Zero) return new {state="closed"};
        var window = AutomationElement.FromHandle(handle);
        if (window.Current.ProcessId != pid) return new {state="unavailable"};
        var editor = window.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.AutomationIdProperty, "m365-chat-editor-target-element"));
        if (editor == null || editor.Current.IsPassword) return new {state="noChat"};
        var scope = editor;
        while (scope != null && scope.Current.ControlType != ControlType.Document && !Automation.Compare(scope,window))
            scope = TreeWalker.ControlViewWalker.GetParent(scope);
        if (scope == null || scope.Current.ControlType != ControlType.Document) return new {state="noChat"};
        string thread = ChatKey(scope);
        var messages = new List<object>();
        int users = 0, replies = 0;
        bool generating = false;
        var wanted = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Group),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        var cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.LocalizedControlTypeProperty);
        using (cache.Activate()) {
            foreach (AutomationElement e in scope.FindAll(TreeScope.Descendants,wanted)) {
                string name = e.Cached.Name ?? "";
                if (e.Cached.ControlType == ControlType.Button) {
                    if (Regex.IsMatch(name, @"^(Stop (generating|responding|response)|停止(生成|响应|回應|回答))",RegexOptions.IgnoreCase))
                        generating = true;
                    continue;
                }
                string kind = e.Cached.LocalizedControlType ?? "";
                if (!Regex.IsMatch(kind,@"^(文章|article|群组|组|群組|group)$",RegexOptions.IgnoreCase)) continue;
                Match match = Article.Match(name);
                if (!match.Success) continue;
                string text = match.Groups[2].Value.Trim();
                if (text.Length == 0) continue;
                bool bot = match.Groups[1].Value.StartsWith("Copilot",StringComparison.OrdinalIgnoreCase);
                if (bot) replies++; else users++;
                if (!summary) messages.Add(new {role=bot?"assistant":"user",text=text});
            }
        }
        if (thread != ChatKey(scope)) return new {state="noChat"};
        if (summary) return new {state="ready",users=users,replies=replies,generating=generating,identified=thread!=null};
        return new {state="ready",window=handle.ToInt64().ToString(),thread=thread,messages=messages,generating=generating};
    }
    [MTAThread]
    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            bool summary = args.Length != 1 || args[0] != "--snapshot" || !Console.IsOutputRedirected;
            var json = new JavaScriptSerializer {MaxJsonLength=4194304};
            Console.WriteLine(json.Serialize(Read(summary)));
            return 0;
        } catch {
            Console.WriteLine("{\"state\":\"unavailable\"}");
            return 1;
        }
    }
}
