using System.Globalization;
using System.Text.Json;

namespace BudgetBoard.Core;

/// <summary>Messages the page sends to the host. Anything that doesn't parse into one of these is ignored.</summary>
public abstract record PageMessage
{
    public sealed record Ready : PageMessage;
    public sealed record Save(string Json) : PageMessage;
    public sealed record Flushed : PageMessage;
    public sealed record Appearance(bool Dark, string Accent) : PageMessage;
    public sealed record Reveal : PageMessage;
    public sealed record MoveFile : PageMessage;
    public sealed record OpenFile : PageMessage;
    public sealed record Export(ExportKind Kind, string Data) : PageMessage;
    public sealed record InstallUpdate(string Version) : PageMessage;
}

public enum ExportKind { Csv, Json }

/// <summary>Checks every message from the page, and builds every message to it.</summary>
public static class Bridge
{
    /// <summary>Messages longer than this are dropped before parsing.</summary>
    public const int MaxMessageChars = DataStore.MaxChars + 4096;

    public static PageMessage? Parse(string? json)
    {
        if (json is null || json.Length > MaxMessageChars) return null;
        try
        {
            using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 4 });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (!root.TryGetProperty("type", out var t) || t.ValueKind != JsonValueKind.String) return null;
            switch (t.GetString())
            {
                case "ready": return new PageMessage.Ready();
                case "flushed": return new PageMessage.Flushed();
                case "reveal": return new PageMessage.Reveal();
                case "moveFile": return new PageMessage.MoveFile();
                case "openFile": return new PageMessage.OpenFile();
                case "installUpdate":
                {
                    var v = String(root, "version", 20);
                    return Updater.IsVersion(v) ? new PageMessage.InstallUpdate(v!) : null;
                }
                case "save":
                {
                    var data = String(root, "json", DataStore.MaxChars);
                    return data is not null && DataStore.IsJsonObject(data) ? new PageMessage.Save(data) : null;
                }
                case "appearance":
                {
                    if (!root.TryGetProperty("dark", out var d) || (d.ValueKind != JsonValueKind.True && d.ValueKind != JsonValueKind.False)) return null;
                    var accent = String(root, "accent", 7);
                    return accent is not null && Accent.IsHex(accent) ? new PageMessage.Appearance(d.GetBoolean(), accent) : null;
                }
                case "export":
                {
                    var kind = String(root, "kind", 4) switch { "csv" => ExportKind.Csv, "json" => ExportKind.Json, _ => (ExportKind?)null };
                    var data = String(root, "data", DataStore.MaxChars);
                    if (kind is null || data is null) return null;
                    if (kind == ExportKind.Json && !DataStore.IsJsonObject(data)) return null;
                    return new PageMessage.Export(kind.Value, data);
                }
                default: return null;
            }
        }
        catch (JsonException)
        {
            return null;
        }
    }

    static string? String(JsonElement root, string name, int maxLength) =>
        root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && v.GetString() is { } s && s.Length <= maxLength ? s : null;

    public static string Init(string? data, string path, string windowsAccent, string version, string? error) =>
        JsonSerializer.Serialize(new { type = "init", data, path, windowsAccent, version, error });

    public static string Saved(bool ok, string? error = null) => JsonSerializer.Serialize(new { type = "saved", ok, error });
    public static string FileChanged(string path, string? data) => JsonSerializer.Serialize(new { type = "fileChanged", path, data });
    public static string WindowsAccent(string hex) => JsonSerializer.Serialize(new { type = "windowsAccent", hex });
    public static string Exported(string path) => JsonSerializer.Serialize(new { type = "exported", path });
    public static string Error(string message) => JsonSerializer.Serialize(new { type = "error", message });
    public static string Flush() => JsonSerializer.Serialize(new { type = "flush" });
    /// <summary>Update progress: stage is downloading, checking, installing, restarting or failed.</summary>
    public static string UpdateStatus(string stage, double progress = 0, string? message = null) => JsonSerializer.Serialize(new { type = "updateStatus", stage, progress = Math.Round(progress, 3), message });

    public static string ExportFileName(ExportKind kind, DateTime today) =>
        (kind == ExportKind.Csv ? "budget-transactions-" : "budget-board-backup-") + today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + (kind == ExportKind.Csv ? ".csv" : ".json");
}
