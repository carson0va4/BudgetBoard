using System.Reflection;
using System.Text.Json;
using BudgetBoard.Core;

// A tiny test runner: every static method marked [Test] runs; any exception is a failure.
var failures = 0; var count = 0;
foreach (var m in typeof(Tests).GetMethods(BindingFlags.Static | BindingFlags.Public).Where(m => m.GetCustomAttribute<TestAttribute>() is not null))
{
    count++;
    try { m.Invoke(null, null); Console.WriteLine("  pass  " + m.Name); }
    catch (TargetInvocationException e) { failures++; Console.WriteLine("  FAIL  " + m.Name + ": " + e.InnerException?.Message); }
}
Console.WriteLine($"{count - failures}/{count} passed");
return failures == 0 ? 0 : 1;

[AttributeUsage(AttributeTargets.Method)]
sealed class TestAttribute : Attribute;

static class Tests
{
    static void Is(bool ok, string what) { if (!ok) throw new InvalidOperationException(what); }
    static string TempDir() { var d = Path.Combine(Path.GetTempPath(), "bb-tests-" + Guid.NewGuid().ToString("N")[..8]); Directory.CreateDirectory(d); return d; }

    // ---- Bridge: every message is checked ----
    [Test] public static void ParsesKnownMessages()
    {
        Is(Bridge.Parse("{\"type\":\"ready\"}") is PageMessage.Ready, "ready");
        Is(Bridge.Parse("{\"type\":\"save\",\"json\":\"{\\\"a\\\":1}\"}") is PageMessage.Save { Json: "{\"a\":1}" }, "save");
        Is(Bridge.Parse("{\"type\":\"appearance\",\"dark\":true,\"accent\":\"#0e7f81\"}") is PageMessage.Appearance { Dark: true, Accent: "#0e7f81" }, "appearance");
        Is(Bridge.Parse("{\"type\":\"export\",\"kind\":\"csv\",\"data\":\"a,b\"}") is PageMessage.Export { Kind: ExportKind.Csv }, "export csv");
        Is(Bridge.Parse("{\"type\":\"moveFile\"}") is PageMessage.MoveFile, "move");
    }

    [Test] public static void RejectsBadMessages()
    {
        string?[] bad =
        [
            null, "", "[]", "\"save\"", "{}", "{\"type\":1}", "{\"type\":\"delete\"}", "{\"type\":\"save\"}",
            "{\"type\":\"save\",\"json\":\"[1,2]\"}", "{\"type\":\"save\",\"json\":\"not json\"}", "{\"type\":\"save\",\"json\":{\"a\":1}}",
            "{\"type\":\"appearance\",\"dark\":\"yes\",\"accent\":\"#000000\"}", "{\"type\":\"appearance\",\"dark\":true,\"accent\":\"red\"}",
            "{\"type\":\"export\",\"kind\":\"exe\",\"data\":\"x\"}", "{\"type\":\"export\",\"kind\":\"json\",\"data\":\"oops\"}",
            "{\"type\":\"reveal\",\"x\":[[[[[[1]]]]]]}",
        ];
        foreach (var b in bad)
            Is(Bridge.Parse(b) is null, "should reject: " + b);
    }

    [Test] public static void RejectsHugeMessages()
    {
        var huge = "{\"type\":\"save\",\"json\":\"" + new string('a', Bridge.MaxMessageChars) + "\"}";
        Is(Bridge.Parse(huge) is null, "huge message");
    }

    [Test] public static void OutgoingMessagesAreJson()
    {
        foreach (var s in new[] { Bridge.Init(null, "C:\\a b\\x.json", "#112233", "1.0.0", null), Bridge.Init("{\"q\":\"\\\"<script>\"}", "p", "", "", "err"), Bridge.Saved(false, "x"), Bridge.FileChanged("p", null), Bridge.Flush() })
        {
            using var d = JsonDocument.Parse(s);
            Is(d.RootElement.GetProperty("type").ValueKind == JsonValueKind.String, "type in " + s);
        }
        using var init = JsonDocument.Parse(Bridge.Init("{\"a\":1}", "C:\\x.json", "", "1.0.0", null));
        Is(init.RootElement.GetProperty("data").GetString() == "{\"a\":1}", "data travels as a string");
    }

    [Test] public static void ExportNames()
    {
        Is(Bridge.ExportFileName(ExportKind.Csv, new DateTime(2026, 11, 16)) == "budget-transactions-2026-11-16.csv", "csv name");
        Is(Bridge.ExportFileName(ExportKind.Json, new DateTime(2026, 1, 2)) == "budget-board-backup-2026-01-02.json", "json name");
    }

    // ---- Data file ----
    [Test] public static void WritesAndReadsAtomically()
    {
        var dir = TempDir(); var p = Path.Combine(dir, "sub", "data.json");
        Is(DataStore.Read(p) is null, "missing file reads as null");
        DataStore.WriteAtomic(p, "{\"v\":1}");
        DataStore.WriteAtomic(p, "{\"v\":2}");
        Is(DataStore.Read(p) == "{\"v\":2}", "second write wins");
        Is(Directory.GetFiles(Path.GetDirectoryName(p)!).Length == 1, "no temp files left");
        Directory.Delete(dir, true);
    }

    [Test] public static void RefusesToWriteNonsense()
    {
        var dir = TempDir(); var p = Path.Combine(dir, "data.json");
        DataStore.WriteAtomic(p, "{\"keep\":true}");
        var threw = false;
        try { DataStore.WriteAtomic(p, "half a fi"); } catch (DataFileException) { threw = true; }
        Is(threw, "invalid JSON refused");
        Is(DataStore.Read(p) == "{\"keep\":true}", "file untouched");
        DataStore.WriteAtomic(Path.Combine(dir, "x.csv"), "a,b", requireJson: false);
        Directory.Delete(dir, true);
    }

    [Test] public static void ReadRejectsWrongFiles()
    {
        var dir = TempDir();
        var p = Path.Combine(dir, "data.json");
        File.WriteAllText(p, "   ");
        Is(DataStore.Read(p) is null, "blank file is a new file");
        File.WriteAllText(p, "[1,2,3]");
        var threw = false; try { DataStore.Read(p); } catch (DataFileException) { threw = true; }
        Is(threw, "array refused");
        File.WriteAllText(p, new string('[', 200) + new string(']', 200));
        threw = false; try { DataStore.Read(p); } catch (DataFileException) { threw = true; }
        Is(threw, "deep nesting refused");
        var aside = DataStore.SetAside(p, new DateTime(2026, 11, 16, 9, 30, 0));
        Is(!File.Exists(p) && File.Exists(aside) && aside.EndsWith("data.unreadable-20261116-093000.json", StringComparison.Ordinal), "set aside: " + aside);
        Directory.Delete(dir, true);
    }

    [Test] public static void DailyBackupsKeepFourteen()
    {
        var dir = TempDir(); var p = Path.Combine(dir, "data.json"); var b = Path.Combine(dir, "Backups");
        Is(DataStore.DailyBackup(p, b, DateTime.Now) is null, "nothing to back up yet");
        File.WriteAllText(p, "{}");
        var start = new DateTime(2026, 10, 1);
        for (var i = 0; i < 20; i++) DataStore.DailyBackup(p, b, start.AddDays(i));
        Is(DataStore.DailyBackup(p, b, start.AddDays(19)) is null, "once a day");
        var files = Directory.GetFiles(b).Select(Path.GetFileName).OrderBy(f => f, StringComparer.Ordinal).ToArray();
        Is(files.Length == 14, "kept " + files.Length);
        Is(files[0] == "budget-board-2026-10-07.json" && files[^1] == "budget-board-2026-10-20.json", "kept newest: " + files[0]);
        Directory.Delete(dir, true);
    }

    // ---- Settings and paths ----
    [Test] public static void SettingsFallBackOnBadValues()
    {
        var dir = TempDir(); var p = Path.Combine(dir, "settings.json");
        Is(AppSettings.Load(p).DataFilePath is null, "missing file = defaults");
        File.WriteAllText(p, "{\"DataFilePath\":\"relative.json\",\"Width\":5,\"Height\":\"big\",\"Left\":1e308,\"Maximized\":\"yes\"}");
        var s = AppSettings.Load(p);
        Is(s.DataFilePath is null && s.Width is null && s.Height is null && s.Left is null && !s.Maximized, "bad values ignored");
        File.WriteAllText(p, "not json at all");
        Is(AppSettings.Load(p).Width is null, "damaged file = defaults");
        var good = new AppSettings { DataFilePath = Path.Combine(dir, "d.json"), Width = 1200, Height = 800, Left = 10, Top = 20, Maximized = true };
        good.Save(p);
        var back = AppSettings.Load(p);
        Is(back.DataFilePath == good.DataFilePath && back.Width == 1200 && back.Maximized, "round trip");
        Directory.Delete(dir, true);
    }

    [Test] public static void PathRulesRefuseSystemFolders()
    {
        var sys = Path.Combine(Path.GetTempPath(), "fake-windows");
        PathRules.ForbiddenRoots = [sys];
        try
        {
            Is(PathRules.Check(Path.Combine(Path.GetTempPath(), "budget.json")) is null, "normal path ok");
            Is(PathRules.Check(Path.Combine(Path.GetTempPath(), "budget.JSON")) is null, "extension case");
            Is(PathRules.Check(Path.Combine(sys, "x", "budget.json")) is not null, "inside system folder");
            Is(PathRules.Check(Path.Combine(sys, "..", "fake-windows", "budget.json")) is not null, "dot-dot into system folder");
            Is(PathRules.Check(Path.Combine(Path.GetTempPath(), "budget.txt")) is not null, "wrong extension");
            Is(PathRules.Check("budget.json") is not null, "relative");
            Is(PathRules.Check("") is not null && PathRules.Check(null) is not null, "empty");
        }
        finally { PathRules.ForbiddenRoots = []; }
    }

    // ---- Colours ----
    [Test] public static void AccentColours()
    {
        Is(Accent.FromAbgr(0xFF332211) == "#112233", "ABGR to hex");
        Is(Accent.IsHex("#A1b2C3") && !Accent.IsHex("#12345") && !Accent.IsHex("123456") && !Accent.IsHex(null) && !Accent.IsHex("#12345g"), "hex check");
        Is(Accent.ToColorRef("#112233") == 0x332211, "COLORREF");
        foreach (var c in new[] { "#0e7f81", "#ffffff", "#ffd400", "#2db3b0", "#000000", "#0078d4", "#e81123" })
        {
            var fill = Accent.TitleBarFill(c);
            Is(Accent.ContrastWithWhite(fill) >= 4.5, $"{c} -> {fill} contrast {Accent.ContrastWithWhite(fill):0.00}");
        }
        Is(Accent.TitleBarFill("#000000") == "#000000", "dark colours unchanged");
        Is(Accent.TitleBarFill("bogus") == Accent.TitleBarFill(Accent.Teal), "bad colour falls back to teal");
    }

    // ---- Updater: only GitHub, only the asked-for release, only a file that matches its checksum ----
    [Test] public static void UpdaterVersions()
    {
        Is(Updater.IsNewer("0.21.0", "0.20.0") && Updater.IsNewer("0.10.0", "0.9.9") && Updater.IsNewer("1.0.0", "0.99.99"), "newer");
        Is(!Updater.IsNewer("0.20.0", "0.20.0") && !Updater.IsNewer("0.19.9", "0.20.0") && !Updater.IsNewer("v0.21.0", "0.20.0") && !Updater.IsNewer("0.21", "0.20.0"), "not newer");
        Is(Bridge.Parse("{\"type\":\"installUpdate\",\"version\":\"0.21.0\"}") is PageMessage.InstallUpdate { Version: "0.21.0" }, "bridge");
        Is(Bridge.Parse("{\"type\":\"installUpdate\",\"version\":\"../x\"}") is null && Bridge.Parse("{\"type\":\"installUpdate\"}") is null, "bridge rejects");
    }

    [Test] public static void UpdaterPicksOnlyExpectedAssets()
    {
        const string good = "{\"tag_name\":\"v0.21.0\",\"assets\":[" +
            "{\"name\":\"BudgetBoard-0.21.0-win-x64.exe\",\"size\":1000,\"browser_download_url\":\"https://github.com/carson0va4/BudgetBoard/releases/download/v0.21.0/BudgetBoard-0.21.0-win-x64.exe\"}," +
            "{\"name\":\"SHA256SUMS.txt\",\"size\":10,\"browser_download_url\":\"https://github.com/carson0va4/BudgetBoard/releases/download/v0.21.0/SHA256SUMS.txt\"}]}";
        Is(Updater.PickAssets(good, "0.21.0") is { Size: 1000 }, "good release");
        Is(Updater.PickAssets(good, "0.22.0") is null, "wrong tag");
        Is(Updater.PickAssets(good.Replace("https://github.com/carson0va4", "https://evil.example/carson0va4"), "0.21.0") is null, "other host");
        Is(Updater.PickAssets(good.Replace("\"size\":1000", "\"size\":999999999999"), "0.21.0") is null, "too big");
        Is(Updater.PickAssets("not json", "0.21.0") is null, "bad json");
        Is(Updater.ExpectedHash("AB" + new string('c', 62) + "  BudgetBoard-0.21.0-win-x64.exe\r\n", "BudgetBoard-0.21.0-win-x64.exe") == "ab" + new string('c', 62), "hash");
        Is(Updater.ExpectedHash("abc  BudgetBoard-0.21.0-win-x64.exe", "BudgetBoard-0.21.0-win-x64.exe") is null, "short hash");
        Is(Updater.IsAllowed(new Uri("https://release-assets.githubusercontent.com/x")) && !Updater.IsAllowed(new Uri("http://github.com/x")) && !Updater.IsAllowed(new Uri("https://github.com.evil.example/x")) && !Updater.IsAllowed(new Uri("https://github.com:8443/x")), "hosts");
    }

    sealed class FakeGitHub(Func<Uri, HttpResponseMessage> answer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage r, CancellationToken ct) => Task.FromResult(answer(r.RequestUri!));
    }
    static HttpResponseMessage Ok(byte[] b) => new(System.Net.HttpStatusCode.OK) { Content = new ByteArrayContent(b) };
    static HttpResponseMessage Redirect(string to) { var m = new HttpResponseMessage(System.Net.HttpStatusCode.Found); m.Headers.Location = new Uri(to); return m; }

    static void Fetch(Func<Uri, HttpResponseMessage> answer, string target) =>
        Updater.FetchAsync(new HttpClient(new FakeGitHub(answer)), "0.21.0", target, null, CancellationToken.None).GetAwaiter().GetResult();

    [Test] public static void UpdaterDownloadsAndChecks()
    {
        var exe = System.Text.Encoding.ASCII.GetBytes("pretend new app");
        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(exe)).ToLowerInvariant();
        var release = "{\"tag_name\":\"v0.21.0\",\"assets\":[{\"name\":\"BudgetBoard-0.21.0-win-x64.exe\",\"size\":" + exe.Length + ",\"browser_download_url\":\"https://github.com/carson0va4/BudgetBoard/releases/download/v0.21.0/BudgetBoard-0.21.0-win-x64.exe\"}," +
            "{\"name\":\"SHA256SUMS.txt\",\"size\":10,\"browser_download_url\":\"https://github.com/carson0va4/BudgetBoard/releases/download/v0.21.0/SHA256SUMS.txt\"}]}";
        HttpResponseMessage Good(Uri u, string sums) => u.Host == "api.github.com" ? Ok(System.Text.Encoding.UTF8.GetBytes(release))
            : u.Host == "github.com" ? Redirect("https://release-assets.githubusercontent.com/f" + u.AbsolutePath.Split('/')[^1])
            : u.AbsolutePath.EndsWith("SHA256SUMS.txt", StringComparison.Ordinal) ? Ok(System.Text.Encoding.ASCII.GetBytes(sums)) : Ok(exe);
        var dir = TempDir(); var target = Path.Combine(dir, "new.exe");

        Fetch(u => Good(u, hash + "  BudgetBoard-0.21.0-win-x64.exe\r\n"), target);
        Is(File.ReadAllText(target) == "pretend new app", "downloaded and checked");
        File.Delete(target);

        var failed = false;
        try { Fetch(u => Good(u, new string('0', 64) + "  BudgetBoard-0.21.0-win-x64.exe"), target); } catch (UpdateException) { failed = true; }
        Is(failed && !File.Exists(target) && !File.Exists(target + ".part"), "wrong checksum: nothing kept");

        failed = false;
        try { Fetch(u => u.Host == "github.com" ? Redirect("https://evil.example/x") : Good(u, hash + "  BudgetBoard-0.21.0-win-x64.exe"), target); } catch (UpdateException) { failed = true; }
        Is(failed && !File.Exists(target), "redirect away from GitHub is refused");
    }

    [Test] public static void UpdaterSwapsAndPutsBackOnFailure()
    {
        var dir = TempDir(); var running = Path.Combine(dir, "BudgetBoard.exe"); var fresh = Path.Combine(dir, "fresh.exe");
        File.WriteAllText(running, "old"); File.WriteAllText(fresh, "new");
        Updater.Swap(running, fresh);
        Is(File.ReadAllText(running) == "new" && File.ReadAllText(running + ".old") == "old" && !File.Exists(fresh), "swapped");
        Updater.CleanUp(running); Is(!File.Exists(running + ".old"), "cleaned up");
        var threw = false;
        try { Updater.Swap(running, Path.Combine(dir, "missing.exe")); } catch (FileNotFoundException) { threw = true; }
        Is(threw && File.ReadAllText(running) == "new", "original put back when the new file can't be copied");
    }
}
