using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using BudgetBoard.Core;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace BudgetBoard;

/// <summary>
/// Hosts the Budget Board page in WebView2 and does the jobs a page can't:
/// reading and writing the data file, daily backups, file dialogs, and title bar colours.
/// The page and the host only talk through JSON messages, and both sides check every one.
/// </summary>
[System.Diagnostics.CodeAnalysis.SuppressMessage("Design", "CA1001", Justification = "The lock lives as long as the app; a late message must never find it disposed.")]
public partial class MainWindow : Window
{
    const string Origin = "https://budgetboard.example/";  // a private address the app answers itself; it never reaches the internet
    const string PageUrl = Origin + "index.html";
    const string ResourceName = "BudgetBoard.ui.index.html";
    static readonly TimeSpan FlushTimeout = TimeSpan.FromSeconds(3);

    static readonly string AppDataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Budget Board");
    static readonly string LocalDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Budget Board");
    static readonly string SettingsPath = Path.Combine(AppDataDir, "settings.json");
    static readonly string DefaultDataPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Budget Board", "budget-board-data.json");

    readonly AppSettings _settings;
    CoreWebView2Environment? _env;
    readonly SemaphoreSlim _writeLock = new(1, 1);
    readonly string _version;
    string _dataPath;
    string? _lastSavedJson;
    bool _closeConfirmed;
    bool _closing;
    bool _dark;
    bool _updating;
    // Updates follow redirects themselves so every hop can be checked (see Updater.AllowedHosts).
    static readonly HttpClient UpdateHttp = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromMinutes(15) };

    public MainWindow()
    {
        InitializeComponent();
        PathRules.ForbiddenRoots =
        [
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
        ];
        _settings = AppSettings.Load(SettingsPath);
        _dataPath = _settings.DataFilePath ?? DefaultDataPath;
        _version = Assembly.GetExecutingAssembly().GetName().Version is { } v ? $"{v.Major}.{v.Minor}.{v.Build}" : "";
        _dark = WindowsUsesDarkMode();
        Background = new SolidColorBrush(_dark ? Color.FromRgb(0x0f, 0x13, 0x12) : Color.FromRgb(0xed, 0xf1, 0xf0));
        Status.Foreground = new SolidColorBrush(_dark ? Color.FromRgb(0xb2, 0xbe, 0xbb) : Color.FromRgb(0x45, 0x54, 0x52));
        ApplySavedBounds();
    }

    // ---------- Window ----------

    void ApplySavedBounds()
    {
        if (_settings.Width is { } w && _settings.Height is { } h) { Width = w; Height = h; }
        if (_settings.Left is { } l && _settings.Top is { } t)
        {
            // Only use the saved spot if it's still on a screen (a monitor may have been unplugged).
            var onScreen = l + 100 > SystemParameters.VirtualScreenLeft && t >= SystemParameters.VirtualScreenTop - 10 &&
                           l < SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - 100 &&
                           t < SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - 60;
            if (onScreen) { WindowStartupLocation = WindowStartupLocation.Manual; Left = l; Top = t; }
        }
        if (_settings.Maximized) WindowState = WindowState.Maximized;
    }

    void OnSourceInitialized(object? sender, EventArgs e) => ApplyTitleBar(_dark, null);

    public void BringForward()
    {
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Show();
        Activate();
        Topmost = true;  // a nudge so Windows lets the window come to the front
        Topmost = false;
        Focus();
    }

    void ApplyTitleBar(bool dark, string? accentHex)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero) return;
        var on = dark ? 1 : 0;
        NativeMethods.DwmSetWindowAttribute(hwnd, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE, ref on, sizeof(int));
        if (accentHex is null) return;
        // Windows 11 colours the title bar with the accent, deepened until white text on it is easy to read.
        var fill = Accent.ToColorRef(Accent.TitleBarFill(accentHex));
        var white = 0x00FFFFFF;
        NativeMethods.DwmSetWindowAttribute(hwnd, NativeMethods.DWMWA_CAPTION_COLOR, ref fill, sizeof(int));
        NativeMethods.DwmSetWindowAttribute(hwnd, NativeMethods.DWMWA_TEXT_COLOR, ref white, sizeof(int));
    }

    static bool WindowsUsesDarkMode()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("AppsUseLightTheme") is int v && v == 0;
        }
        catch (Exception e) when (e is System.Security.SecurityException or IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    static string WindowsAccent()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\DWM");
            if (key?.GetValue("AccentColor") is int abgr) return Accent.FromAbgr(unchecked((uint)abgr));
        }
        catch (Exception e) when (e is System.Security.SecurityException or IOException or UnauthorizedAccessException)
        {
            // Fall through: the page uses its own teal.
        }
        return "";
    }

    void OnWindowsSettingChanged(object? sender, UserPreferenceChangedEventArgs e)
    {
        if (e.Category != UserPreferenceCategory.General && e.Category != UserPreferenceCategory.Color) return;
        Dispatcher.InvokeAsync(() =>
        {
            var hex = WindowsAccent();
            if (Accent.IsHex(hex)) Post(Bridge.WindowsAccent(hex));
        });
    }

    // ---------- WebView2 ----------

    async void OnLoaded(object? sender, RoutedEventArgs e)
    {
        try
        {
            _env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(LocalDir, "WebView2"));
            await Web.EnsureCoreWebView2Async(_env);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Status.Text = "Budget Board needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11 and most Windows 10 PCs. Install it from microsoft.com/edge/webview2, then open Budget Board again.";
            return;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            Status.Text = "Budget Board couldn't start its window: " + ex.Message;
            return;
        }

        if (Web.CoreWebView2 is not { } core) { Status.Text = "Budget Board couldn't start its window."; return; }
        var s = core.Settings;
#if DEBUG
        s.AreDevToolsEnabled = true;
#else
        s.AreDevToolsEnabled = false;
#endif
        s.AreHostObjectsAllowed = false;
        s.IsWebMessageEnabled = true;
        s.IsStatusBarEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.IsGeneralAutofillEnabled = false;

        core.AddWebResourceRequestedFilter(Origin + "*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += OnResourceRequested;
        core.NavigationStarting += OnNavigationStarting;
        core.NewWindowRequested += OnNewWindowRequested;
        core.WebMessageReceived += OnWebMessage;
        core.NavigationCompleted += (_, args) =>
        {
            if (args.IsSuccess) { Web.Visibility = Visibility.Visible; Status.Visibility = Visibility.Collapsed; }
            else Status.Text = "Budget Board's page didn't load (" + args.WebErrorStatus + ").";
        };
        SystemEvents.UserPreferenceChanged += OnWindowsSettingChanged;

        // Copy yesterday's data aside once a day before anything can change it.
        try { DataStore.DailyBackup(_dataPath, BackupDir(), DateTime.Now); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { /* backups are best effort */ }

        core.Navigate(PageUrl);
    }

    string BackupDir() => Path.Combine(Path.GetDirectoryName(Path.GetFullPath(_dataPath))!, "Backups");

    void OnResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (_env is not { } env) return;
        if (!e.Request.Uri.StartsWith(PageUrl, StringComparison.Ordinal))
        {
            e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "");
            return;
        }
        using var res = Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName);
        if (res is null) { e.Response = env.CreateWebResourceResponse(null, 500, "Missing", ""); return; }
        var copy = new MemoryStream();
        res.CopyTo(copy);
        copy.Position = 0;
        e.Response = env.CreateWebResourceResponse(copy, 200, "OK",
            "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n" +
            "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: blob:; connect-src https://api.github.com; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    }

    void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (e.Uri.StartsWith(Origin, StringComparison.Ordinal)) return;
        e.Cancel = true;
        OpenExternally(e.Uri);
    }

    void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        OpenExternally(e.Uri);
    }

    static void OpenExternally(string uri)
    {
        // Only ordinary web links leave the app, and they open in your normal browser.
        if (Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps)
            Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
    }

    void Post(string json)
    {
        if (Web.CoreWebView2 is { } core) core.PostWebMessageAsJson(json);
    }

    // ---------- Messages from the page ----------

    async void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin, StringComparison.Ordinal)) return;
        string raw;
        try { raw = e.WebMessageAsJson; }
        catch (ArgumentException) { return; }
        var msg = Bridge.Parse(raw);
        try
        {
            switch (msg)
            {
                case PageMessage.Ready: SendInit(); break;
                case PageMessage.Save save: await SaveAsync(save.Json); break;
                case PageMessage.Flushed: await FinishCloseAsync(); break;
                case PageMessage.Appearance a: _dark = a.Dark; ApplyTitleBar(a.Dark, a.Accent); break;
                case PageMessage.Reveal: Reveal(); break;
                case PageMessage.MoveFile: await MoveFileAsync(); break;
                case PageMessage.OpenFile: OpenFile(); break;
                case PageMessage.Export x: Export(x); break;
                case PageMessage.InstallUpdate u: await InstallUpdateAsync(u.Version); break;
                default: break; // unknown or invalid: ignored
            }
        }
        catch (DataFileException ex)
        {
            Post(Bridge.Error(ex.Message));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            Post(Bridge.Error("That didn't work: " + ex.Message));
        }
    }

    void SendInit()
    {
        string? data = null, error = null;
        try
        {
            data = DataStore.Read(_dataPath);
            _lastSavedJson = data;
        }
        catch (DataFileException ex)
        {
            // Never overwrite a file we couldn't read: move it aside and start from the app's own copy.
            try
            {
                var aside = DataStore.SetAside(_dataPath, DateTime.Now);
                error = ex.Message + " It was moved aside as " + Path.GetFileName(aside) + ", and Budget Board is using the copy it keeps itself.";
            }
            catch (Exception ex2) when (ex2 is IOException or UnauthorizedAccessException)
            {
                error = ex.Message + " Close any program using it, then reopen Budget Board.";
            }
        }
        Post(Bridge.Init(data, _dataPath, WindowsAccent(), _version, error));
    }

    async Task SaveAsync(string json)
    {
        await _writeLock.WaitAsync();
        try
        {
            var path = _dataPath;
            await Task.Run(() => DataStore.WriteAtomic(path, json));
            _lastSavedJson = json;
            Post(Bridge.Saved(true));
        }
        catch (DataFileException ex)
        {
            Post(Bridge.Saved(false, ex.Message));
        }
        finally
        {
            _writeLock.Release();
        }
    }

    void Reveal()
    {
        if (File.Exists(_dataPath))
            Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + _dataPath + "\"") { UseShellExecute = false });
        else if (Path.GetDirectoryName(_dataPath) is { } dir && Directory.Exists(dir))
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + dir + "\"") { UseShellExecute = false });
        else
            Post(Bridge.Error("The data file hasn't been saved yet. Make a change and it will be."));
    }

    const string JsonFilter = "Budget Board data (*.json)|*.json";

    async Task MoveFileAsync()
    {
        var dlg = new SaveFileDialog
        {
            Title = "Move your Budget Board data to…",
            Filter = JsonFilter,
            FileName = Path.GetFileName(_dataPath),
            InitialDirectory = Path.GetDirectoryName(Path.GetFullPath(_dataPath)) ?? "",
            OverwritePrompt = true,
            AddExtension = true,
            DefaultExt = ".json",
        };
        if (dlg.ShowDialog(this) != true) return;
        var target = dlg.FileName;
        if (PathRules.Check(target) is { } reason) { Post(Bridge.Error(reason)); return; }
        if (string.Equals(Path.GetFullPath(target), Path.GetFullPath(_dataPath), StringComparison.OrdinalIgnoreCase)) return;

        await _writeLock.WaitAsync();
        try
        {
            if (_lastSavedJson is { } json) await Task.Run(() => DataStore.WriteAtomic(target, json));
            _dataPath = target;
            SaveSettings();
        }
        finally
        {
            _writeLock.Release();
        }
        // The page then saves its current data to the new file. The old file is left where it was.
        Post(Bridge.FileChanged(_dataPath, null));
    }

    void OpenFile()
    {
        var dlg = new OpenFileDialog
        {
            Title = "Open a Budget Board data file",
            Filter = JsonFilter,
            InitialDirectory = Path.GetDirectoryName(Path.GetFullPath(_dataPath)) ?? "",
            CheckFileExists = true,
        };
        if (dlg.ShowDialog(this) != true) return;
        if (PathRules.Check(dlg.FileName) is { } reason) { Post(Bridge.Error(reason)); return; }
        var data = DataStore.Read(dlg.FileName) ?? throw new DataFileException(Path.GetFileName(dlg.FileName) + " is empty.");
        _dataPath = dlg.FileName;
        _lastSavedJson = data;
        SaveSettings();
        Post(Bridge.FileChanged(_dataPath, data));
    }

    void Export(PageMessage.Export x)
    {
        var csv = x.Kind == ExportKind.Csv;
        var dlg = new SaveFileDialog
        {
            Title = csv ? "Save transactions as CSV" : "Save a Budget Board backup",
            Filter = csv ? "CSV file (*.csv)|*.csv" : JsonFilter,
            FileName = Bridge.ExportFileName(x.Kind, DateTime.Today),
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            OverwritePrompt = true,
        };
        if (dlg.ShowDialog(this) != true) return;
        DataStore.WriteAtomic(dlg.FileName, x.Data, requireJson: !csv);
        Post(Bridge.Exported(dlg.FileName));
    }

    void SaveSettings()
    {
        _settings.DataFilePath = _dataPath == DefaultDataPath ? null : _dataPath;
        var b = WindowState == WindowState.Normal ? new Rect(Left, Top, Width, Height) : RestoreBounds;
        if (!b.IsEmpty && double.IsFinite(b.Width))
        {
            _settings.Left = b.Left; _settings.Top = b.Top; _settings.Width = b.Width; _settings.Height = b.Height;
        }
        _settings.Maximized = WindowState == WindowState.Maximized;
        try { _settings.Save(SettingsPath); }
        catch (DataFileException) { /* settings are a convenience; the data file is what matters */ }
    }

    // ---------- Updating: download, check, swap the exe, restart ----------

    async Task InstallUpdateAsync(string version)
    {
        if (_updating) return;
        if (!Updater.IsNewer(version, _version)) { Post(Bridge.UpdateStatus("failed", 0, "You already have version " + _version + ".")); return; }
        var exe = Environment.ProcessPath;
        if (exe is null || !exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || Path.GetFileName(exe).Equals("dotnet.exe", StringComparison.OrdinalIgnoreCase))
        { Post(Bridge.UpdateStatus("failed", 0, "This copy of Budget Board can't update itself. Download the new version from the release page.")); return; }
        _updating = true;
        var dir = Path.Combine(LocalDir, "Updates"); Directory.CreateDirectory(dir);
        var target = Path.Combine(dir, Updater.ExeName(version));
        try
        {
            Post(Bridge.UpdateStatus("downloading", 0));
            var last = -1.0;
            var progress = new Progress<double>(p => { if (p - last >= 0.02 || p >= 1) { last = p; Post(Bridge.UpdateStatus("downloading", p)); } });
            await Updater.FetchAsync(UpdateHttp, version, target, progress, CancellationToken.None);
            Post(Bridge.UpdateStatus("installing", 1));
            try { Updater.Swap(exe, target); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                Post(Bridge.UpdateStatus("failed", 0, "The new version downloaded and checked out, but Windows won't let Budget Board replace itself in " + Path.GetDirectoryName(exe) +
                    ". It's saved in " + dir + " (opening that folder now): close Budget Board and use it in place of this one."));
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + target + "\"") { UseShellExecute = false });
                return;
            }
            Post(Bridge.UpdateStatus("restarting", 1));
            ((App)Application.Current).RestartAfterExit = exe;
            Close();  // saves anything waiting first (see OnClosing), then App.OnExit starts the new version
        }
        catch (UpdateException ex) { Post(Bridge.UpdateStatus("failed", 0, ex.Message)); }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException) { Post(Bridge.UpdateStatus("failed", 0, "Couldn't reach GitHub. Check your internet connection and try again.")); }
        finally { _updating = false; }
    }

    // ---------- Closing: let the page save anything still waiting ----------

    void OnClosing(object? sender, CancelEventArgs e)
    {
        if (_closeConfirmed || Web.CoreWebView2 is null) { Cleanup(); return; }
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        Post(Bridge.Flush());
        // If the page doesn't answer (it may be stuck), close anyway after a moment.
        _ = Task.Delay(FlushTimeout).ContinueWith(_ => Dispatcher.InvokeAsync(() => { _ = FinishCloseAsync(); }), TaskScheduler.Default);
    }

    async Task FinishCloseAsync()
    {
        if (!_closing || _closeConfirmed) return;
        await _writeLock.WaitAsync();  // wait for a save that's still being written
        _writeLock.Release();
        _closeConfirmed = true;
        Close();
    }

    void Cleanup()
    {
        SystemEvents.UserPreferenceChanged -= OnWindowsSettingChanged;
        SaveSettings();
    }
}
