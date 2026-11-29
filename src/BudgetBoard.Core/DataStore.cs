using System.Text;
using System.Text.Json;

namespace BudgetBoard.Core;

/// <summary>A data file problem that should be shown to the user as-is.</summary>
public sealed class DataFileException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>Reads, writes and backs up the Budget Board data file. No UI, so it can be tested anywhere.</summary>
public static class DataStore
{
    /// <summary>Largest data file Budget Board will read or write.</summary>
    public const int MaxChars = 20 * 1024 * 1024;

    /// <summary>JSON nesting deeper than this is refused (the app's own data is about 4 levels deep).</summary>
    public const int MaxDepth = 32;

    /// <summary>Daily backups kept in the Backups folder.</summary>
    public const int BackupsToKeep = 14;

    public static bool IsJsonObject(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > MaxChars) return false;
        try
        {
            using var doc = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = MaxDepth });
            return doc.RootElement.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>Returns the file's JSON, or null when the file doesn't exist yet or is empty.</summary>
    public static string? Read(string path)
    {
        var info = new FileInfo(path);
        if (!info.Exists) return null;
        if (info.Length > MaxChars) throw new DataFileException($"{info.Name} is over 20 MB, so it isn't a Budget Board data file.");
        string text;
        try { text = File.ReadAllText(path, Encoding.UTF8); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new DataFileException($"Couldn't open {info.Name}: {e.Message}", e);
        }
        if (string.IsNullOrWhiteSpace(text)) return null;
        if (!IsJsonObject(text)) throw new DataFileException($"{info.Name} isn't a Budget Board data file.");
        return text;
    }

    /// <summary>Writes the whole file safely: a temporary file first, then swapped in, so a crash never leaves half a file.</summary>
    public static void WriteAtomic(string path, string content, bool requireJson = true)
    {
        if (content.Length > MaxChars) throw new DataFileException("There's too much data to save (over 20 MB).");
        if (requireJson && !IsJsonObject(content)) throw new DataFileException("Budget Board tried to save something that isn't valid data, so the file was left as it was.");
        var full = Path.GetFullPath(path);
        var dir = Path.GetDirectoryName(full) ?? throw new DataFileException("That isn't a folder Budget Board can save in.");
        try
        {
            Directory.CreateDirectory(dir);
            var tmp = Path.Combine(dir, "." + Path.GetFileName(full) + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp");
            try
            {
                File.WriteAllText(tmp, content, new UTF8Encoding(false));
                if (File.Exists(full))
                {
                    try { File.Replace(tmp, full, null); }
                    catch (IOException) { File.Move(tmp, full, overwrite: true); } // some synced folders refuse Replace
                }
                else
                {
                    File.Move(tmp, full);
                }
            }
            finally
            {
                if (File.Exists(tmp)) File.Delete(tmp);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new DataFileException($"Couldn't save {Path.GetFileName(full)}: {e.Message}", e);
        }
    }

    /// <summary>Copies the data file into the backup folder once per day and keeps the newest <see cref="BackupsToKeep"/>.</summary>
    /// <returns>The backup made today, or null if there was nothing to back up or it already existed.</returns>
    public static string? DailyBackup(string dataPath, string backupDir, DateTime now, int keep = BackupsToKeep)
    {
        if (!File.Exists(dataPath)) return null;
        Directory.CreateDirectory(backupDir);
        var target = Path.Combine(backupDir, "budget-board-" + now.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) + ".json");
        string? made = null;
        if (!File.Exists(target))
        {
            File.Copy(dataPath, target);
            made = target;
        }
        var old = Directory.GetFiles(backupDir, "budget-board-????-??-??.json")
            .OrderByDescending(f => Path.GetFileName(f), StringComparer.Ordinal)
            .Skip(Math.Max(1, keep));
        foreach (var f in old) File.Delete(f);
        return made;
    }

    /// <summary>Moves an unreadable data file aside so it is never overwritten, and returns where it went.</summary>
    public static string SetAside(string path, DateTime now)
    {
        var full = Path.GetFullPath(path);
        var dir = Path.GetDirectoryName(full)!;
        var stem = Path.GetFileNameWithoutExtension(full);
        var target = Path.Combine(dir, stem + ".unreadable-" + now.ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture) + ".json");
        File.Move(full, target);
        return target;
    }
}
