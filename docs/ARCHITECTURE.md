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

- embedded in `BudgetBoard.exe` and served by the window at `https://budgetboard.example/` (the app answers that address itself; it never reaches the internet), with a strict Content Security Policy whose only outside connection is `https://api.github.com` for the update check;
- shipped in each release as `BudgetBoard-<version>.html` for Edge or Chrome.

`app.js` checks for `window.chrome.webview`. In the Windows app it saves through the host; in a browser it saves to a data file you pick (File System Access API, with the file handle remembered in IndexedDB), plus a localStorage copy. In both, the copy with the newer `savedAt` wins.

## Data

Everything is one JSON object, checked field by field by `normaliseState` in `logic.js` whenever it's loaded or imported:
`settings` (including `overviewPeriod`, `billView` and `layouts.overview`: widget ids in order with width in twelfths, height in 40px steps or 0 to fit, and hidden), `categories` (each with a fixed colour slot; kinds `spend`, `income`, `loan`, `transfer`; optional `parentId` makes a spending or income category a subcategory, one level deep, same kind and colour as its parent, rolled up into the parent by `spendByCategory(..., state)` / `rollUp`), `bills` (each with `method`: `dd`, `card`, `bpay`, `transfer` or `manual`; `autopay` is kept in step for older readers), `loan` (including `photo`, a JPEG/PNG/WebP data URL), `transactions` (`billId` links a payment to a bill, `loan` holds interest/principal, `acct` is the `importProfiles` id of the layout it was imported with), `charts`, `super` (`profile`, `overrides`, `history`, `returnPreset`), `rules` (category rules for CSV import), `importProfiles` (saved CSV layouts) `dismissed.recurring` (merchant keys not to suggest as bills), and `switch` (the bank-switch checklist or null: `started`, bank names, `people` (empty, or two account-holder names for a joint checklist; per-person jobs store `id:0` / `id:1` in `tasks`), `newAcct`, `knownAccts` = layouts that existed when it started, `items` to move, and `status`/`tasks` you've set; `switchProgress` works out the rest).

Transactions in a `transfer` category are left out of every total: aggregates go through `countable(state)`.

## Messages between the page and the Windows host

JSON messages with a `type`; both sides check every one and ignore anything else (`Bridge.cs` on the host).

| Page → host | Host → page |
|---|---|
| `ready`, `save {json}`, `flushed`, `appearance {dark, accent}`, `reveal`, `moveFile`, `openFile`, `export {kind: csv\|json, data}` | `init {data, path, windowsAccent, version, error}`, `saved {ok, error}`, `fileChanged {path, data}`, `windowsAccent {hex}`, `exported {path}`, `error {message}`, `flush` |

On close, the host sends `flush`, the page saves anything pending and answers `flushed`, and then the window closes (after 3 seconds at most).

## CSV import

`parseCSV` → `guessMapping` (header, columns, date order, sign), or a saved layout found by `csvSignature` → `rowsToItems` → `prepareImport` → review → `applyImport`.

`prepareImport` picks a category for each row, flags duplicates, marks transfers (strong words such as "credit card payment" or "to savings"; weak words such as "transfer to" only with an account sign or an opposite amount within 3 days, in the file or already saved), and walks money-out rows in date order to match bill payments (name or category, amount within 15%/5%, within 10 days of the due date, 3 for weekly bills) and loan repayments (amount within 2%, within 7 days). `applyImport` adds the ticked rows, moves matched bills and the loan on, applies loan repayments, marks a saved transfer partner, and saves rules and the layout.

Categories are chosen in this order:

1. Your rules (`state.rules`; the longest matching pattern wins).
2. Your bills (money out).
3. History: the category used most for the same `merchantKey`.
4. `MERCHANT_WORDS`: common Australian merchants, mapped to the default categories.
5. Money in → Income; otherwise uncategorised.

## Regular payments, monthly summary, update check

- `findRecurring` groups money-out transactions by merchant key, skipping bills, the loan, transfers, income and dismissed merchants. It keeps groups with steady gaps (weekly, fortnightly, monthly, quarterly, yearly), steady amounts (largest no more than 1.25× the smallest) and a recent last payment.
- `monthlySummary` builds the Monthly summary page and the `monthCompare` chart from `countable` transactions.
- The update check (`app.js`) fetches `https://api.github.com/repos/carson0va4/BudgetBoard/releases/latest` at most once a day, checks the answer's shape and link, and compares versions with `compareVersions`. State is kept in localStorage, and it can be switched off.
- Installing an update (Windows app only): the page sends `{ type: 'installUpdate', version }`. The host checks the version is newer than its own, then `Updater.FetchAsync` (BudgetBoard.Core) reads the release for that exact tag from the GitHub API, accepts only the two assets at their exact `github.com/carson0va4/BudgetBoard/releases/download/v<version>/` addresses, follows redirects itself so every hop must be one of `Updater.AllowedHosts` over HTTPS, caps sizes, and only keeps the exe if its SHA-256 matches `SHA256SUMS.txt`. Progress goes back as `updateStatus` messages (downloading / installing / restarting / failed). `Updater.Swap` renames the running exe to `*.old`, copies the new one into its place and puts the original back on any failure. The window then closes normally (the page flushes its save first) and `App.OnExit` starts the new exe with `--updated-from <pid>`; the new copy waits for the old process to end (it holds the one-copy lock) and deletes `*.old`. The page CSP is unchanged: the page never downloads anything itself.

## Super figures

`SUPER_FACTS` in `logic.js` holds the Australian figures, each with its source and the date it was checked. Update it each July (new caps) and after RBA or CPI changes. Each projection rate can also be set by hand in the app.

## Performance

Tested with 5,000 and 15,000 transactions (0.27.0). Things that keep it quick:

- **Transactions page:** 100 rows are drawn at a time (**Show more** / **Show all** add the rest). Each row's category is a button that looks like a dropdown; the real `<select>` is made only when it's used (`txCatSelect` → `txCatDropdown`). Search waits `SEARCH_DELAY_MS` after the last key, and lower-cased descriptions are kept (`lower`).
- **Cached results:** `rev` goes up on every change (`sortTx`, `persist`), and results that scan all transactions are kept until it changes: broad rules (`broadCache`) and regular payments (`recurringNow`, also keyed by day).
- **Text work in `logic.js`:** cleaned-up descriptions (`normWords`), rule pattern forms (`patForms`) and shop names (`merchantKey`) are remembered per string (each cache clears itself past 20,000 entries). `broadRules` works out each transaction's deciding rule once.
- **Dates:** `fmtDate` reuses two `Intl.DateTimeFormat`s and remembers results.
- Storage: up to `MAX_TRANSACTIONS` (50,000) are kept, newest first. The browser's own copy is cleared if it can't be saved (`saveLocalCopy`), so a stale copy is never taken for newer data.
