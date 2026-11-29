using System.Text.Json;

namespace BudgetBoard.Core;

/// <summary>Per-user settings, kept in %AppData%\Budget Board\settings.json. Every value is checked on load.</summary>
public sealed class AppSettings
{
    public string? DataFilePath { get; set; }
    public double? Left { get; set; }
    public double? Top { get; set; }
    public double? Width { get; set; }
    public double? Height { get; set; }
    public bool Maximized { get; set; }

    static readonly JsonSerializerOptions Options = new() { WriteIndented = true };

    public static AppSettings Load(string path)
    {
        var s = new AppSettings();
        string text;
        try
        {
            if (!File.Exists(path) || new FileInfo(path).Length > 64 * 1024) return s;
            text = File.ReadAllText(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return s;
        }
        try
        {
            using var doc = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = 4 });
            var r = doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object) return s;
            if (r.TryGetProperty(nameof(DataFilePath), out var p) && p.ValueKind == JsonValueKind.String && PathRules.Check(p.GetString()) is null)
                s.DataFilePath = p.GetString();
            s.Left = Number(r, nameof(Left), -20000, 20000);
            s.Top = Number(r, nameof(Top), -20000, 20000);
            s.Width = Number(r, nameof(Width), 420, 20000);
            s.Height = Number(r, nameof(Height), 480, 20000);
            s.Maximized = r.TryGetProperty(nameof(Maximized), out var m) && m.ValueKind == JsonValueKind.True;
        }
        catch (JsonException)
        {
            // A damaged settings file just means defaults.
        }
        return s;
    }

    static double? Number(JsonElement r, string name, double min, double max) =>
        r.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && double.IsFinite(d) && d >= min && d <= max ? d : null;

    public void Save(string path) => DataStore.WriteAtomic(path, JsonSerializer.Serialize(this, Options));
}

/// <summary>Which paths may hold the data file.</summary>
public static class PathRules
{
    /// <summary>Folders the data file must never be put in (filled in by the Windows host).</summary>
    public static IReadOnlyList<string> ForbiddenRoots { get; set; } = [];

    /// <summary>Returns null when the path is fine, otherwise the reason it isn't.</summary>
    public static string? Check(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Length > 1024) return "Choose a file name.";
        if (path.Contains('\0')) return "That file name isn't valid.";
        if (!Path.IsPathFullyQualified(path)) return "Choose a full path, such as one in Documents.";
        if (!string.Equals(Path.GetExtension(path), ".json", StringComparison.OrdinalIgnoreCase)) return "The data file has to end in .json.";
        string full;
        try { full = Path.GetFullPath(path); }
        catch (Exception e) when (e is ArgumentException or NotSupportedException or PathTooLongException) { return "That file name isn't valid."; }
        foreach (var root in ForbiddenRoots)
        {
            if (string.IsNullOrEmpty(root)) continue;
            var r = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root)) + Path.DirectorySeparatorChar;
            if (full.StartsWith(r, StringComparison.OrdinalIgnoreCase)) return "Windows system folders can't hold your data. Choose somewhere like Documents.";
        }
        return null;
    }
}
