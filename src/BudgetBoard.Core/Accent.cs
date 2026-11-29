using System.Globalization;

namespace BudgetBoard.Core;

/// <summary>Colour helpers for the accent colour and the window's title bar.</summary>
public static class Accent
{
    public const string Teal = "#0e7f81";

    public static bool IsHex(string? s) =>
        s is { Length: 7 } && s[0] == '#' && s.Skip(1).All(Uri.IsHexDigit);

    /// <summary>Windows stores its accent as 0xAABBGGRR in HKCU\Software\Microsoft\Windows\DWM\AccentColor.</summary>
    public static string FromAbgr(uint abgr) =>
        string.Create(CultureInfo.InvariantCulture, $"#{abgr & 0xFF:x2}{(abgr >> 8) & 0xFF:x2}{(abgr >> 16) & 0xFF:x2}");

    public static (byte R, byte G, byte B) Rgb(string hex)
    {
        if (!IsHex(hex)) hex = Teal;
        var n = int.Parse(hex.AsSpan(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        return ((byte)(n >> 16), (byte)((n >> 8) & 0xFF), (byte)(n & 0xFF));
    }

    public static string Hex(byte r, byte g, byte b) => string.Create(CultureInfo.InvariantCulture, $"#{r:x2}{g:x2}{b:x2}");

    static double Channel(byte c)
    {
        var v = c / 255.0;
        return v <= 0.03928 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
    }

    public static double Luminance(string hex)
    {
        var (r, g, b) = Rgb(hex);
        return 0.2126 * Channel(r) + 0.7152 * Channel(g) + 0.0722 * Channel(b);
    }

    public static double ContrastWithWhite(string hex) => 1.05 / (Luminance(hex) + 0.05);

    /// <summary>The title bar fill: the accent, deepened until white text on it reaches 4.5:1.</summary>
    public static string TitleBarFill(string hex)
    {
        if (!IsHex(hex)) hex = Teal;
        var (r, g, b) = Rgb(hex);
        var current = hex;
        for (var i = 0; i < 60 && ContrastWithWhite(current) < 4.5; i++)
        {
            r = (byte)(r * 0.93); g = (byte)(g * 0.93); b = (byte)(b * 0.93);
            current = Hex(r, g, b);
        }
        return current;
    }

    /// <summary>A Win32 COLORREF (0x00BBGGRR) for DwmSetWindowAttribute.</summary>
    public static int ToColorRef(string hex)
    {
        var (r, g, b) = Rgb(hex);
        return r | (g << 8) | (b << 16);
    }
}
