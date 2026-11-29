using System.Windows;

namespace BudgetBoard;

[System.Diagnostics.CodeAnalysis.SuppressMessage("Design", "CA1001", Justification = "Both handles live for the whole process.")]
public partial class App : Application
{
    Mutex? _single;
    EventWaitHandle? _showEvent;

    protected override void OnStartup(StartupEventArgs e)
    {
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
    }
}
