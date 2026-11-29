# How Budget Board fits together

## Layout

```
Directory.Build.props        The version (one place) and shared .NET settings
build.bat                    Local build: page, tests, publish\BudgetBoard.exe
install-and-build.bat        Same, but installs the .NET 8 SDK with winget first; logs to build-log.txt
ui/
  template.html              Page shell and all CSS (colour tokens for light and dark)
  logic.js                   BudgetLogic: all maths and data rules, no DOM. Runs in Node for tests
  app.js                     The interface: pages, widgets, forms, charts, storage
  vendor/chart.umd.js        Chart.js 4.4.1 (inlined, so the app works offline)
  build.py                   Combines the above into src/BudgetBoard/ui/index.html and stamps the version
src/BudgetBoard.Core/        .NET 8, no UI: data file, backups, settings, path rules, message checks, colours
src/BudgetBoard/             WPF window hosting the page in WebView2
tests/BudgetBoard.Tests/     Core tests (a tiny runner: `dotnet run`, not `dotnet test`)
tests/ui/logic.test.mjs      Logic tests (`node --test`)
tools/release_notes.py       Takes one version's section from CHANGELOG.md for the GitHub release
.github/workflows/build.yml  CI: interface checks → Windows build → release when the version is new
```

## One interface, two ways to run it

The whole interface is one HTML page. `ui/build.py` builds it into `src/BudgetBoard/ui/index.html`, which is:

- embedded in `BudgetBoard.exe` and served by the window at `https://budgetboard.example/` (the app answers that address itself; it never reaches the internet), with a strict Content Security Policy;
- shipped in each release as `BudgetBoard-<version>.html` for Edge or Chrome.

`app.js` checks for `window.chrome.webview`. In the Windows app it saves through the host; in a browser it saves to a data file you pick (File System Access API, with the file handle remembered in IndexedDB), plus a localStorage copy. In both, the copy with the newer `savedAt` wins.

## Data

Everything is one JSON object, checked field by field by `normaliseState` in `logic.js` whenever it's loaded or imported:
`settings`, `categories` (each with a fixed colour slot), `bills`, `loan` (including `photo`, a JPEG/PNG/WebP data URL), `transactions`, `charts`, `super` (`profile`, `overrides`, `history`, `returnPreset`) and `rules` (category rules for CSV import).

## Messages between the page and the Windows host

JSON messages with a `type`; both sides check every one and ignore anything else (`Bridge.cs` on the host).

| Page → host | Host → page |
|---|---|
| `ready`, `save {json}`, `flushed`, `appearance {dark, accent}`, `reveal`, `moveFile`, `openFile`, `export {kind: csv\|json, data}` | `init {data, path, windowsAccent, version, error}`, `saved {ok, error}`, `fileChanged {path, data}`, `windowsAccent {hex}`, `exported {path}`, `error {message}`, `flush` |

On close, the host sends `flush`, the page saves anything pending and answers `flushed`, and then the window closes (after 3 seconds at most).

## CSV import

`parseCSV` → `guessMapping` (header, columns, date order, sign) → `rowsToItems` → `prepareImport`, which picks a category for each row and flags duplicates. Categories are chosen in this order:

1. Your rules (`state.rules`; the longest matching pattern wins).
2. Your bills (money out).
3. History: the category used most for the same `merchantKey`.
4. `MERCHANT_WORDS`: common Australian merchants, mapped to the default categories.
5. Money in → Income; otherwise uncategorised.

## Super figures

`SUPER_FACTS` in `logic.js` holds the Australian figures, each with its source and the date it was checked. Update it each July (new caps) and after RBA or CPI changes. Each projection rate can also be set by hand in the app.
