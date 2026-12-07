using System.Diagnostics;
using System.Globalization;
using System.Windows;
using BudgetBoard.Core;

namespace BudgetBoard;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Design", "CA1001", Justification = "Both handles live for the whole process.")]
public partial class App : Application
{
    Mutex? _single;
    EventWaitHandle? _showEvent;

    /// <summary>Set by an update: the exe to start once this copy has closed.</summary>
    public string? RestartAfterExit { get; set; }

    protected override void OnStartup(StartupEventArgs e)
    {
        // Started by an update: wait for the old copy to finish closing (it holds the one-copy lock), then tidy up after it.
        var i = Array.IndexOf(e.Args, "--updated-from");
        if (i >= 0 && i + 1 < e.Args.Length && int.TryParse(e.Args[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out var pid))
        {
            try { using var old = Process.GetProcessById(pid); old.WaitForExit(15000); }
            catch (ArgumentException) { /* already gone */ }
            catch (InvalidOperationException) { }
        }
        if (Environment.ProcessPath is { } self) Updater.CleanUp(self);

        // One copy per Windows user: a second launch brings the first window forward and exits.
        var user = Environment.UserName;
        _single = new Mutex(true, $"Local\\BudgetBoard-{user}", out var first);
        _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, $"Local\\BudgetBoard-{user}-show");
        if (!first)
        {
            NativeMethods.AllowSetForegroundWindow(NativeMethods.ASFW_ANY);
            _showEvent.Set();
            Shutdown();
            return;
        }

        base.OnStartup(e);
        var window = new MainWindow();
        MainWindow = window;
        window.Show();

        var show = _showEvent;
        var listener = new Thread(() =>
        {
            while (show.WaitOne())
                Dispatcher.InvokeAsync(window.BringForward);
        }) { IsBackground = true, Name = "Budget Board single instance" };
        listener.Start();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _single?.Dispose();  // the show event stays open: its listener thread waits on it until the process ends
        base.OnExit(e);
        if (RestartAfterExit is { } exe)
        {
            try { Process.Start(new ProcessStartInfo(exe, "--updated-from " + Environment.ProcessId.ToString(CultureInfo.InvariantCulture)) { UseShellExecute = false }); }
            catch (System.ComponentModel.Win32Exception) { /* the new copy can still be opened by hand */ }
        }
    }
}
