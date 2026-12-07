# Budget Board

[![Build](https://github.com/carson0va4/BudgetBoard/actions/workflows/build.yml/badge.svg)](https://github.com/carson0va4/BudgetBoard/actions/workflows/build.yml)
[![Latest release](https://img.shields.io/github/v/release/carson0va4/BudgetBoard?sort=semver)](https://github.com/carson0va4/BudgetBoard/releases/latest)

A household budget app for Windows: bills, home loan, super, spending and transactions in widgets that update each other. It also has charts you build yourself and bank CSV import that sorts everything into categories. Everything stays on your PC.

## Download

Get the latest version from [Releases](https://github.com/carson0va4/BudgetBoard/releases/latest):

| File | What it is |
|---|---|
| `BudgetBoard-<version>-win-x64.exe` | The Windows app. One file, nothing to install, no admin rights needed. 64-bit Windows 10 or 11. |
| `BudgetBoard-<version>.html` | The same app as a single page for Edge or Chrome, if you can't run the .exe. |
| `SHA256SUMS.txt` | Checksums for the files above. |

The app isn't code-signed, so Windows SmartScreen may warn the first time you open it: choose **More info → Run anyway**.
It needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11 and almost every Windows 10 PC. If it's missing, the app says so.

## What it does

- **Overview:** widgets you can drag, resize (snapping to a grid) and hide with Customise; money in and out for this week, fortnight, month or year (your choice, remembered), what's due in the next 14 days, and widgets for upcoming bills, the home loan, spending against budgets, recent transactions and super.
- **Transactions:** filter, search, edit, export as CSV, and **import from your bank's CSV**. Every row is sorted into a category automatically for you to check before saving. Payments that match a bill or loan repayment can mark it paid, and transfers between your own accounts are spotted and left out of spending. Your changes become rules for next time, and each bank's column layout is remembered.
- **Bills:** regular payments with due dates. Marking one paid records the transaction and moves the due date on. Repeating payments that aren't bills yet are suggested, with one click to add them.
- **Home loan:** a photo of your home, the balance and payoff date, an extra-repayment slider showing time and interest saved, and repayment history.
- **Super:** a projection to retirement using current Australian figures, each of which you can set by hand. Also a salary-sacrifice what-if, cap checks, statement balances over time and a "Things to check" list.
- **Spending:** monthly budgets per category and a monthly plan (income minus loan, bills and budgets).
- **Monthly summary:** one month at a glance (in, out, saved, changes, largest purchases, bills, loan, super and transfers), ready to print or save as a PDF.
- **Subcategories:** put Alcohol inside Groceries, and so on. Totals, charts and budgets roll them up into the main category; the Spending page shows the breakdown.
- **Switching banks:** a checklist built from your own transactions: regular money coming in, bills, subscriptions and direct debits to move, plus the usual one-off jobs (pay details, ATO, PayID, BPAY…). Payments tick themselves off when they turn up in a CSV from your new bank.
- **Charts:** build your own from nine data sources; every chart also has a table view. Click a bar, point or slice (or an amount in the table) to see the transactions behind it.

## Your data

| What | Where (Windows app) |
|---|---|
| Your budget | `Documents\Budget Board\budget-board-data.json`. Move it from Preferences, for example to OneDrive. |
| Daily backups (last 14) | A `Backups` folder next to the data file |
| Window size and data file location | `%AppData%\Budget Board\settings.json` |
| The app's own browser storage | `%LocalAppData%\Budget Board\WebView2` |

The data file is plain JSON, written safely through a temporary file. If it's ever unreadable, the app moves it aside rather than overwriting it.
Nothing about your budget is sent anywhere. The app makes two kinds of internet request: two fonts (without a connection it uses Windows' own font), and once a day it asks GitHub for the latest version number so it can tell you about updates. Turn that off in Preferences → Your data → Updates.

**Updating.** When a new version is out, the Windows app shows a banner with **Update now**. It downloads the new app from this project's GitHub release (and nowhere else), checks it against the release's `SHA256SUMS.txt`, saves your data, swaps itself for the new version in the same folder (so shortcuts keep working) and restarts. Your data file and backups aren't touched. If Windows won't let it replace itself (for example in Program Files), it leaves the checked download in `%LOCALAPPDATA%\Budget Board\Updates` and opens that folder.
The HTML version saves to a data file you choose and asks to reconnect to it once per visit.

**Super figures are general information, not financial advice.** They were checked on 18 Nov 2026 (contribution caps change each July). See `SUPER_FACTS` in `ui/logic.js`.

## Build it yourself

Needs the [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0) (Windows x64). Python 3 and Node.js are optional.

```bat
build.bat
```

This rebuilds the page if Python is installed, runs the tests, and puts `BudgetBoard.exe` in `publish\`. `install-and-build.bat` does the same but installs the .NET 8 SDK with winget first and logs to `build-log.txt`.

| Command | What it does |
|---|---|
| `python ui/build.py` | Combines `ui/` into `src/BudgetBoard/ui/index.html` (the page the app embeds) and stamps the version |
| `node --test tests/ui/logic.test.mjs` | Logic tests: loan, super, CSV import, categorising, saved-data checks |
| `dotnet run --project tests/BudgetBoard.Tests -c Release` | Core tests: data file, backups, settings, messages, colours |

How it fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Versions and releases

Versions follow [Semantic Versioning](https://semver.org). The number lives only in `Directory.Build.props`, and every change is listed in [CHANGELOG.md](CHANGELOG.md).

To release: set `<Version>` in `Directory.Build.props`, add its section to `CHANGELOG.md`, run `python ui/build.py`, and push to `main`. When the build passes and that version has no release yet, the workflow tags the commit `vX.Y.Z` and publishes the release with notes from the changelog. Pushes that don't change the version just build.

## Licence

MIT, see [LICENSE](LICENSE). Third-party parts are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
