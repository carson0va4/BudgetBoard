using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace BudgetBoard.Core;

/// <summary>Something went wrong while updating; the message is written for the person using the app.</summary>
public sealed class UpdateException(string message) : Exception(message);

/// <summary>
/// Downloads a newer Budget Board from the project's GitHub releases and checks it against the release's SHA256SUMS.txt.
/// It only talks to GitHub (the API, github.com and GitHub's file servers), only over HTTPS, and only for the
/// release asked for. The page can ask for an update but can't choose what is downloaded or from where.
/// </summary>
public static partial class Updater
{
    public const string Repo = "carson0va4/BudgetBoard";
    public const long MaxExeBytes = 300L * 1024 * 1024;
    const int MaxSmallBytes = 2 * 1024 * 1024;
    const int MaxRedirects = 5;

    /// <summary>The only hosts an update may come from (downloads redirect from github.com to GitHub's file servers).</summary>
    public static readonly IReadOnlyList<string> AllowedHosts = ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

    [GeneratedRegex(@"^\d{1,4}\.\d{1,4}\.\d{1,4}$")] private static partial Regex VersionRx();
    [GeneratedRegex(@"^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$")] private static partial Regex SumLineRx();

    public static bool IsVersion(string? v) => v is not null && VersionRx().IsMatch(v);

    /// <summary>True when <paramref name="candidate"/> is a later version than <paramref name="current"/> (both x.y.z).</summary>
    public static bool IsNewer(string candidate, string current)
    {
        if (!IsVersion(candidate) || !IsVersion(current)) return false;
        var a = candidate.Split('.').Select(s => int.Parse(s, CultureInfo.InvariantCulture)).ToArray();
        var b = current.Split('.').Select(s => int.Parse(s, CultureInfo.InvariantCulture)).ToArray();
        for (var i = 0; i < 3; i++) if (a[i] != b[i]) return a[i] > b[i];
        return false;
    }

    public static string ExeName(string version) => $"BudgetBoard-{version}-win-x64.exe";
    public static Uri ReleaseApi(string version) => new($"https://api.github.com/repos/{Repo}/releases/tags/v{version}");
    public static bool IsAllowed(Uri u) => u.Scheme == Uri.UriSchemeHttps && u.IsDefaultPort && AllowedHosts.Contains(u.Host, StringComparer.OrdinalIgnoreCase);

    /// <summary>Finds the Windows app and the checksum file in a release, but only at their exact expected addresses.</summary>
    public static (Uri Exe, Uri Sums, long Size)? PickAssets(string releaseJson, string version)
    {
        if (!IsVersion(version)) return null;
        var prefix = $"https://github.com/{Repo}/releases/download/v{version}/";
        Uri? exe = null, sums = null; long size = 0;
        try
        {
            using var doc = JsonDocument.Parse(releaseJson);
            if (!doc.RootElement.TryGetProperty("tag_name", out var tag) || tag.GetString() != "v" + version) return null;
            if (!doc.RootElement.TryGetProperty("assets", out var assets) || assets.ValueKind != JsonValueKind.Array) return null;
            foreach (var a in assets.EnumerateArray())
            {
                var name = a.TryGetProperty("name", out var n) ? n.GetString() : null;
                var url = a.TryGetProperty("browser_download_url", out var u) ? u.GetString() : null;
                if (name is null || url is null || url != prefix + name) continue;
                if (name == ExeName(version)) { exe = new Uri(url); size = a.TryGetProperty("size", out var s) && s.TryGetInt64(out var z) ? z : 0; }
                else if (name == "SHA256SUMS.txt") sums = new Uri(url);
            }
        }
        catch (JsonException) { return null; }
        return exe is not null && sums is not null && size > 0 && size <= MaxExeBytes ? (exe, sums, size) : null;
    }

    /// <summary>The expected hash for a file in a sha256sum-style list ("hash  name"), lower case, or null.</summary>
    public static string? ExpectedHash(string sums, string fileName)
    {
        foreach (var line in sums.Split('\n'))
        {
            var m = SumLineRx().Match(line.Trim());
            if (m.Success && m.Groups[2].Value == fileName) return m.Groups[1].Value.ToLowerInvariant();
        }
        return null;
    }

    public static string Sha256Hex(Stream s) => Convert.ToHexString(SHA256.HashData(s)).ToLowerInvariant();

    /// <summary>
    /// Downloads <paramref name="version"/> to <paramref name="targetPath"/> and checks its SHA-256.
    /// The file only appears at <paramref name="targetPath"/> once it has passed the check.
    /// </summary>
    public static async Task FetchAsync(HttpClient http, string version, string targetPath, IProgress<double>? progress, CancellationToken ct)
    {
        if (!IsVersion(version)) throw new UpdateException("That isn't a version number.");
        var release = Encoding.UTF8.GetString(await GetSmallAsync(http, ReleaseApi(version), ct));
        var assets = PickAssets(release, version) ?? throw new UpdateException($"Version {version} on GitHub doesn't have the Windows app and its checksums yet. Try again in a few minutes.");
        var sums = Encoding.UTF8.GetString(await GetSmallAsync(http, assets.Sums, ct));
        var expected = ExpectedHash(sums, ExeName(version)) ?? throw new UpdateException("The release's checksum file doesn't list the Windows app, so it can't be checked.");

        var part = targetPath + ".part";
        try
        {
            await using (var file = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
                await DownloadAsync(http, assets.Exe, file, assets.Size, progress, ct);
            string actual;
            await using (var check = File.OpenRead(part)) actual = Sha256Hex(check);
            if (actual != expected) throw new UpdateException("The downloaded file didn't match the release's checksum, so it wasn't used. Try again later.");
            File.Move(part, targetPath, true);
        }
        finally { try { if (File.Exists(part)) File.Delete(part); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    }

    static async Task<byte[]> GetSmallAsync(HttpClient http, Uri url, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        await DownloadAsync(http, url, ms, MaxSmallBytes, null, ct);
        return ms.ToArray();
    }

    /// <summary>Follows redirects itself so that every hop is checked against <see cref="AllowedHosts"/>, and stops at <paramref name="maxBytes"/>.</summary>
    static async Task DownloadAsync(HttpClient http, Uri url, Stream dest, long maxBytes, IProgress<double>? progress, CancellationToken ct)
    {
        for (var hop = 0; hop <= MaxRedirects; hop++)
        {
            if (!IsAllowed(url)) throw new UpdateException("The download tried to go somewhere other than GitHub, so it was stopped.");
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.UserAgent.ParseAdd("BudgetBoard-updater");
            if (url.Host == "api.github.com") req.Headers.Accept.ParseAdd("application/vnd.github+json");
            using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if ((int)res.StatusCode is >= 300 and < 400 && res.Headers.Location is { } loc) { url = loc.IsAbsoluteUri ? loc : new Uri(url, loc); continue; }
            if (res.StatusCode == HttpStatusCode.NotFound) throw new UpdateException("GitHub doesn't have that version.");
            if (!res.IsSuccessStatusCode) throw new UpdateException($"GitHub answered {(int)res.StatusCode}. Try again later.");
            var total = res.Content.Headers.ContentLength ?? maxBytes;
            if (total > maxBytes) throw new UpdateException("The download is bigger than expected, so it was stopped.");
            await using var src = await res.Content.ReadAsStreamAsync(ct);
            var buf = new byte[81920]; long got = 0; int n;
            while ((n = await src.ReadAsync(buf, ct)) > 0)
            {
                got += n; if (got > maxBytes) throw new UpdateException("The download is bigger than expected, so it was stopped.");
                await dest.WriteAsync(buf.AsMemory(0, n), ct);
                progress?.Report(Math.Min(1, (double)got / total));
            }
            return;
        }
        throw new UpdateException("GitHub redirected too many times.");
    }

    /// <summary>
    /// Puts the checked new exe where the running one is: the running file is renamed to "*.old" (Windows allows that),
    /// the new one takes its name, and on any failure the original is put back. Returns the path to start.
    /// </summary>
    public static string Swap(string runningExe, string newExe)
    {
        var old = runningExe + ".old";
        try { if (File.Exists(old)) File.Delete(old); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        File.Move(runningExe, old);
        try { File.Copy(newExe, runningExe, false); }
        catch
        {
            try { if (File.Exists(runningExe)) File.Delete(runningExe); File.Move(old, runningExe); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
        try { File.Delete(newExe); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        return runningExe;
    }

    /// <summary>Removes the previous version left behind by <see cref="Swap"/>, once it's no longer running.</summary>
    public static void CleanUp(string runningExe)
    {
        try { if (File.Exists(runningExe + ".old")) File.Delete(runningExe + ".old"); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}
