using System.Runtime.InteropServices;

namespace BudgetBoard;

internal static partial class NativeMethods
{
    internal const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    internal const int DWMWA_CAPTION_COLOR = 35;  // Windows 11 only; ignored on Windows 10
    internal const int DWMWA_TEXT_COLOR = 36;     // Windows 11 only

    [LibraryImport("dwmapi.dll")]
    internal static partial int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool AllowSetForegroundWindow(int processId);

    internal const int ASFW_ANY = -1;
}
