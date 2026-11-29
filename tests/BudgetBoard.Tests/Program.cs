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
}
