# Changelog

All notable changes to Budget Board are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the version starts with 0, new features raise the middle number and fixes raise the last one. 1.0.0 will mark the first version proven in day-to-day use on Windows.

Versions before 0.7.0 were built before this repository existed. Their history is recorded here, but they weren't tagged and their code isn't stored separately.

## [Unreleased]

## [0.28.0] - 2026-12-08

### Added
- **Top shops** on the Overview: your biggest shops for the week, fortnight, month or year (it follows the period switch), with a bar, the total and how many purchases. Click a shop to see its transactions for that period. It sits after Spending and can be moved, resized or hidden like the other widgets.
- **Totals while you search Transactions.** Type a shop or any word (like "uber eats") to see what the matches came to this week, fortnight, month and year, plus a monthly average. Click a figure to list those transactions. Transfers between your accounts are left out, as in the other totals.
- **Spending by shop** in the chart builder (top 10 shops, the rest added up).
- Shops are grouped by name: "UBER *EATS PENDING" and "Uber Eats Sydney AU" count as Uber Eats, separate from Uber trips; Woolworths branches count as Woolworths; payment services in front of a name (Square, PayPal) are skipped. A rule that starts a shop's name (like "body fit") names that shop. Refunds come off a shop's total; income, home loan repayments and transfers aren't counted.

### Changed
- Searching Transactions ignores punctuation, so "uber eats" also finds "UBER *EATS".
- New Overview widgets now appear next to the one listed before them, not at the end.

## [0.27.0] - 2026-12-08

### Changed
- **Faster everywhere, especially Transactions.** Measured with 5,000 transactions: opening Transactions went from about 530 ms to 45 ms; searching from up to 470 ms a keystroke to about 35 ms (it now waits a moment after you stop typing); changing a row's category from 510 ms to 65 ms; Preferences and Import from over 200 ms to under 20 ms. The page draws about a tenth as much.
- Transactions shows 100 rows at a time with **Show more** and **Show all**, so older transactions can always be reached (before, only the latest 400 could be seen).
- Each row's category looks the same but becomes a dropdown only when you click it (or press Enter).

### Fixed
- The app kept at most 5,000 transactions and quietly dropped the oldest beyond that when it next loaded. It now keeps up to 50,000, and if that's ever reached it keeps the newest.
- If the browser's own copy of the data couldn't be saved (because it was full), an older copy could be mistaken for newer data at the next start. A copy that can't be saved is now cleared instead.

### Removed
- Unused styles and internal exports.

## [0.26.2] - 2026-12-07

### Fixed
- In popup forms, boxes side by side no longer stretch when the one next to them grows. A hint under one box (like "Blank means no limit") or opening **+ New category…** used to make the neighbouring box (such as Used for or Date) grow tall.
- The new-category box's first choice reads "A main category" instead of a longer label that was cut off.

## [0.26.1] - 2026-12-07

### Added
- After changing a category in the Transactions list, the message offers **Make “shop” a rule** (or **Change the “shop” rule** if a rule sends that shop somewhere else), so future imports follow it and it shows in Category rules. Ignore it and nothing changes; **Undo** takes the rule back off. Nothing is offered when a rule already sends that shop to the category you picked, or when you choose Uncategorised.

## [0.26.0] - 2026-12-07

### Added
- **Drag rules between categories.** In Category rules, drag a rule's chip (from an open category or the one-line preview of a closed one) onto another category's row to move it there. While you drag, the row under the pointer is outlined, and an **Or drop on:** strip lists categories that don't have rules yet. As when you save a rule, transactions the rule decides move with it, and the message has **Undo**. Clicking a chip still opens it for editing.

## [0.25.1] - 2026-12-07

### Fixed
- The **Switching banks** checklist now follows changes to bills and the home loan. Editing a bill's name, amount, how often or how it's paid updates its checklist item, and ticks are kept. Items that were already out of date (like a bill whose amount was changed after it joined the checklist) are corrected when the app opens.

## [0.25.0] - 2026-12-07

### Added
- **Rules that catch the wrong shops are flagged.** If a rule matches transactions you've put in another category (like "body" catching both Body Fit Training and The Body Shop), the Category rules card says so and marks the rule. **Review** lists what each rule catches, in its category and elsewhere, and offers a fix: tighten it to the words that only match the shop you meant (e.g. "body fit"), move it to the category everything it catches is in, edit it, or keep it as it is. Fixes can be undone.
- **Subcategories in charts.** Spending by category, Category spending over time and Monthly cost of bills can show each subcategory as its own bar (e.g. "Groceries › Alcohol"), in a lighter shade of its main category's colour, next to the main category. Switch it with **Split subcategories** on the chart, or in the chart's Edit form. Clicking a subcategory's bar shows just its transactions.

## [0.24.0] - 2026-12-07

### Changed
- **Category rules** are grouped by category instead of one long table. Each category is a row you can open: closed, it shows its rules in one line and how many there are; open, every rule is a chip you click to edit, with **+ Add** for a new rule already set to that category. Open categories stay open while you work.
- A search box finds rules by shop or category name, opening the categories that match.
- The same view is used on Preferences, Transactions and the import page (the short "Showing 12" version is gone).

### Fixed
- A card's button (such as **+ Add rule**) stays at the top right when the card's description is long, instead of dropping below it.

## [0.23.1] - 2026-12-07

### Changed
- Preferences: **Updates** and **About** (now called **Version**) have their own **Updates and about** card at the bottom, instead of sitting in the middle of **Your data**. Updates works as before, with **Check now** and the status.

## [0.23.0] - 2026-12-07

### Added
- The bottom of the sidebar shows which version you're on, with a **Check for updates** link, so you no longer have to scroll to the end of Preferences. When a new version is out, the line is highlighted and says so, with **Update now** (Windows app) or **Get it** (browser version).
- The **Preferences** menu item shows a dot while an update is waiting, including after you click **Not now** on the update banner.

## [0.22.0] - 2026-12-07

### Added
- Home loan: each row in **Repayment history** has a **Remove** button, for a repayment recorded by mistake. Its principal goes back on the loan balance. If it was the latest repayment, the next due date moves back the period that recording it moved forward. The message says what changed and has Undo.

### Fixed
- Deleting a home loan repayment from the Transactions page now also moves the next due date back when it was the latest repayment (it already put the principal back).

## [0.21.4] - 2026-12-07

### Changed
- Updating: after you click **Update now**, the progress shows in a bar fixed to the bottom of the window, not in the banner at the top. It stays in view on every page and wherever you've scrolled. If the update fails, the same bar explains why and has Try again, a link to the release page and a close button. Pop-up messages move up while it's showing so they don't overlap it.

## [0.21.3] - 2026-12-07

### Fixed
- Hiding, resizing or moving a widget further down the Overview no longer jumps you back to the top of the page. Any change that redraws the page you're on (marking a bill paid, ticking a checklist item and so on) now keeps your place. Going to a different page still starts at the top.

## [0.21.2] - 2026-12-07

### Changed
- Overview: while customising, the bar with Hidden widgets, + Add chart, Reset layout and Done stays at the top of the screen as you scroll, so it's always in reach.

## [0.21.1] - 2026-12-07

### Fixed
- Overview widgets now lay themselves out by their own size rather than the window's.
  - The Money in and out figures move to two columns when the widget is a third of the page wide (or narrower), and one column at a quarter.
  - Big numbers shrink to fit, and labels wrap instead of running out of their boxes.
- The Super widget's figures no longer overlap at narrow widths, and the home loan's figures and widget headings wrap when space is tight.

## [0.21.0] - 2026-12-07

### Added
- **Update now** (Windows app): when a newer version is out, the update banner (and Preferences → Updates) can install it for you.
  - The app downloads the new version from this project's GitHub release, checks it against the release's SHA256SUMS, saves your data, replaces itself in the same folder (so shortcuts and pins keep working) and restarts into the new version.
  - Progress shows in the banner. If anything fails, nothing is changed and you can try again.
  - After restarting, a message confirms the new version.
  - If Windows won't let the app replace itself where it is, it leaves the checked download in `%LOCALAPPDATA%\Budget Board\Updates` and opens that folder.

### Security
- Updates only come from GitHub: the API, github.com and GitHub's release file servers, over HTTPS, with every redirect checked and sizes capped. Only the exact files for the requested version are used, and the app is only installed if its checksum matches. The page itself still only talks to the GitHub API, to check the version number.

## [0.20.0] - 2026-12-07

### Added
- Overview: **Customise** lets you arrange the page.
  - Drag a widget by its ⠿ handle to move it.
  - Drag its bottom-right corner to resize it. Width snaps to a quarter, third, half, two thirds, three quarters or full width; height snaps to 40px steps, and the content scrolls if it doesn't fit.
  - Double-click the corner to go back to fitting the content.
  - Hide a widget with ×, and add it back from the Hidden list.
  - **Reset layout** returns to the default.
  - The handle and corner also work from the keyboard (arrow keys).
  - The layout is saved with your data.
- Each of your charts is now its own widget, so charts can sit among the other cards. New charts are added at the end. **+ Add chart** is at the top of the Overview.

### Changed
- The Week / Fortnight / Month / Year switch and the four figures are one widget, "Money in and out", which you can move, resize or hide like the others.
- On narrow windows widgets stack in one column whatever their saved width.

## [0.19.0] - 2026-12-07

### Added
- Bills: the calendar card has a **List | Month** switch, and the app remembers your choice. Month shows a Monday-to-Sunday grid with each bill and loan repayment on its day, coloured by category, with the amount underneath. Paid ones are ticked and faded, overdue days are outlined in red, and paydays (from your regular income) are green.
- A **Week** column totals what goes out (and any pay coming in) each week, and the heading gives the month's bills and paydays.
- ‹ › move between months (up to a year either way), with a "This month" button to come back. Past months show what was paid; future months show what's due.
- Click a day to see everything on it, with **Mark paid** / **Record** for the next one due and **Edit** for the bill or loan.

## [0.18.0] - 2026-12-07

### Changed
- Switching banks: each section (Money coming in, Payments going out, Other things to do) has a progress bar under its "N of M sorted" count.
- Finished items (Done or Not needed) fold away under **Sorted (n)** (**Done (n)** for the other jobs) at the bottom of their section, instead of sitting at the end of the list. Click it to open or close; it stays as you left it while you keep ticking things off. Setting an item back to To do returns it to the list.

## [0.17.0] - 2026-12-07

### Added
- Bills: **How it's paid** (Direct debit, Card charged automatically, BPAY, Bank transfer, or I pay it myself) replaces the "Paid automatically" tick box. Bills that were ticked become Direct debit; change any that are really on a card.
- Bills page: each bill shows how it's paid, the list can be filtered by method, and the "Paid automatically" tile splits direct debit from card. The 30-day calendar shows the method too.
- Making a bill from a transaction guesses the method from the statement wording (for example "Card xx1234" → Card).
- Switching banks: each bill's advice follows its method (direct debit: switch it; card: give them your new card; BPAY: add the biller; transfer: set it up again) and updates if you change it.

### Fixed
- The Edit bill form no longer says it will be added to the switching banks checklist; that note is only for new bills.

## [0.16.0] - 2026-12-07

### Added
- Rules: adding or editing a rule has a ticked option to put the transactions you already have that match it into its category. Before, rules only affected future imports.
- Rules: **Apply rules to all transactions** (under Category rules) puts every transaction a rule matches into that rule's category, with Undo. "Categorise them from rules" still only fills in uncategorised ones.

### Fixed
- Editing a transaction now goes by the rule that matches it. If your rule is "body fit", the form offers to change the other "body fit" transactions (not every description starting with "body") and to change that rule's category, instead of making a new "body" rule. When rules overlap, the longest matching one wins, the same as in imports.
- The same goes for the category picker on the Transactions page: same-shop transactions now means those that match the same rule.

## [0.15.0] - 2026-12-07

### Added
- Transactions: **Make this a bill** in the edit form (click a transaction). The bill form is filled in from that shop's payments: name, latest amount, how often (from the usual gap between payments, e.g. weekly), next due date and the most common category. Saving links those past payments to the bill. A transaction that's already part of a bill gets **Open bill** instead.
- New bills join a running switching-banks checklist automatically, whether you add them from a transaction, from "Looks like regular payments" or by hand. If the checklist already listed that shop as a regular payment, that line becomes the bill and keeps its tick. A bill marked as paid automatically is shown as a direct debit there.

## [0.14.0] - 2026-12-05

### Added
- **+ New category…** at the end of every category list: the Transactions page picker, the transaction, bill and rule forms, and the import screen (which already had it).
- In a popup form it opens a small box under the list for the name and, optionally, a main category to put it inside. The form you're filling in stays open with your typing kept, and the new category is selected for you. Duplicate names are caught, and Cancel puts the list back as it was.

## [0.13.0] - 2026-12-05

### Added
- **Subcategories**, one level deep, for example Alcohol inside Groceries. Add or edit a category and choose what it's "Inside". A subcategory uses its main category's colour and shows as "Groceries › Alcohol" in category lists.
- Totals roll up: the Overview, charts, monthly summary and Budget vs spent count a subcategory inside its main category. Clicking a main category (or its bar in a chart) shows its subcategories' transactions too, and so does filtering Transactions by it.
- Spending page: subcategories are listed under their main category with their own spending and optional budget. A main category's budget covers its subcategories, so the monthly plan doesn't count them twice.
- Deleting a subcategory moves its transactions, bills and rules back to its main category. Deleting a main category turns its subcategories into main categories.

## [0.12.0] - 2026-12-05

### Added
- Switching banks: a **Just me / Joint account** choice, with both account holders' names, when you start a checklist (and later under Checklist settings).
- On a joint checklist, jobs each person does separately (online banking login, employer, ATO, Centrelink and Medicare, PayID, cards in wallets and shops) get a tick for each of you underneath. The job is crossed off when you've both ticked it or one of you is marked "Not needed", and ticking the main box ticks both. Shared jobs keep a single tick. The wording changes for two people, for example closing a joint account usually needs both of you.
- A new "Set up online banking and the app for the new account" job.

## [0.11.0] - 2026-12-05

### Added
- Import: a category dropdown next to the Needs a category / Suggested / Matched / Duplicates / All tabs shows one category at a time, with row counts (for example, only the rows guessed as Eating out). Picking a category while on "Needs a category" switches to All.

## [0.10.0] - 2026-12-04

### Added
- **Switching banks:** start a checklist from the Bills page. It finds your regular money coming in (salary and the like), bills, subscriptions, direct debits and home loan repayments, and says how each one moves (card, direct debit, BPAY or transfer). It also lists the usual one-off jobs: the 13-month regular payments list, employer, ATO, Centrelink and Medicare, health fund, PayID, BPAY billers, scheduled transfers, cards in wallets and shops, your home loan, leaving a buffer, saving statements and closing the old account.
- Payments tick themselves off when they turn up in a CSV from your new bank, and the checklist warns about any still coming out of the old account. You can tick, untick or mark items "Not needed", add your own, look for new payments, and remove the checklist when you're done. It gets its own menu item while it's in use.
- Imported transactions now remember which bank file layout they came from. That's how the checklist tells your new bank from your old one.
- Regular money coming in is now detected as well as regular payments out.

## [0.9.0] - 2026-12-03

### Added
- Overview: a **Week / Fortnight / Month / Year** switch, remembered between visits. Weeks run Monday to Sunday, fortnights are fixed two-week blocks from Monday 1 January 2024, and years are calendar years. The money in, money out and left over figures follow it, and so does the spending card, with monthly budgets and the income target scaled to the period.
- Charts: click a bar, line point or doughnut slice to open Transactions showing just the transactions behind it (same dates, categories and money in/out, with transfers left out like the chart). Amounts in a chart's table view work the same way.
- Transactions: a removable filter chip shows what you drilled into. Clicking the Overview figures and spending rows uses it too, so the list matches the number you clicked.

## [0.8.4] - 2026-12-03

### Changed
- Import: the review list is now a to-do list. It opens on "Needs a category", and when you pick a category, that row and the same shop's other rows move down to **Your choices**.
- Import: **Your choices** (replacing "Remember for next time") has one line per shop showing the number of rows and the total. Change the category there to change all of that shop's rows. Undo puts them back as first suggested, and Uncategorised sends them back to the to-do list. The Remember tick and word still decide the rule saved for future imports.
- Import: a new "Suggested" filter shows the rows the app categorised by itself, so you can check them. The pop-up message after a choice has Undo.

## [0.8.3] - 2026-12-03

### Added
- Transactions: each row has a category list, so you can recategorise after an import. Other transactions from the same shop that were in the same category move too, and the toast has Undo.
- Editing a transaction offers to change the same shop's other transactions as well.
- Import: transfers to and from your own name ("Transfer to Jane Citizen …") are put in Transfers when money goes both ways with that name, or you've filed that name under Transfers before. Payments to other people still need a category.
- Import: more Australian shops and phrases are recognised (car servicing and tyres, fuel, takeaway and pubs, more energy and phone companies, health clinics, "Initial transfer", round-ups and sweeps).

### Changed
- Import: changing a row's category now also changes rows from other branches of the same shop (e.g. every "Bunnings" row), not only identical descriptions.

### Fixed
- Category words no longer match inside other words ("Automobiles" was matched to a bill called "Mobile phones").

## [0.8.2] - 2026-12-03

### Added
- Home loan: an **Edit loan** button at the top of the page, and the balance, interest rate, repayment and offset figures can be clicked to change them. The loan widget on the Overview has an Edit button too.
- Import: **+ New category…** in each row's category list creates a category and puts the row in it.
- Import: an **Undo change** link on rows you've changed puts back what the import first suggested.

### Fixed
- Import: a row you change no longer vanishes from the "Needs a category" view, so you can change it again.
- Import: setting a row back to Uncategorised now also puts back the other rows from the same shop that followed it.

## [0.8.1] - 2026-12-03
### Fixed
- Popups (like Set up your home loan) no longer close when you select text in a box and let go of the mouse outside the popup. Clicking the dark area outside only closes a popup when the click starts and ends there.
- Clicking outside a popup or pressing Esc no longer throws away what you've typed: you're asked "Discard what you've entered?" first. Cancel still closes straight away.

## [0.8.0] - 2026-12-02
### Added
- **Imports mark bills paid.** An imported payment that matches a bill (same shop or category, a similar amount, near the due date) can mark the bill paid and move it to its next due date. Home loan repayments are recognised the same way, split into interest and principal, and the balance goes down. Each match has a tick box so you can turn it off.
- **Transfers between your own accounts.** A new Transfers category is left out of money in, money out, spending, budgets and charts. Imports spot credit card repayments, transfers to savings or offset, and transfers marked with an account number. Where the other side of the transfer is in the same file, or already in your transactions, both sides are marked. A plain "Transfer to J Smith" stays as spending.
- **Regular payments.** The Bills page lists payments that repeat weekly, fortnightly, monthly, quarterly or yearly but aren't bills yet. "Add as bill" fills in the name, amount, schedule and next due date and links the past payments; "Not a bill" stops suggesting it.
- **Monthly summary page.** Money in, money out and what you saved, spending by category against the month before and your budgets, the biggest changes from your usual, the largest purchases, bills paid and still due, loan, super and transfers. Print it or save it as a PDF.
- **Saved CSV layouts.** Each bank file's columns are remembered by its headings (or column pattern), with a name you choose, and used automatically next time. Manage them in Preferences.
- **Update check.** Once a day the app asks GitHub for the latest version number and shows a notice when a newer release is out. Turn it off or check now in Preferences; nothing about your budget is sent.
- A "Matched" filter and count on the import screen, and the import summary lists bills paid, loan repayments and transfers.
- A "This month vs last month" chart for the chart builder.
### Changed
- Category pickers include Transfers. Older data gets the Transfers category automatically.
- Shop names ignore single stray letters from payment references, so the same shop groups together from month to month.
- The Windows app allows one outside connection, to GitHub's release information, for the update check.

## [0.7.2] - 2026-11-30
### Changed
- Overview no longer has a button at the top right; the save status stays. Transactions can still be added from the Recent transactions widget on Overview, or from the Transactions page.

## [0.7.1] - 2026-11-30
### Changed
- The button at the top right of each page now does that page's main job, instead of always being "+ Add transaction": Add transaction on Overview (plus Import CSV on Transactions), Add bill on Bills, Record repayment (or Set up home loan) on Home loan, Add balance (or Set up super) on Super, and Add category on Spending. Preferences and the import screen have none.

## [0.7.0] - 2026-11-30
The first version built and released from this repository, and the first build of the Windows app on Windows itself.
### Added
- GitHub Actions build. Every push runs the logic tests and the Core tests, checks the built page matches its sources, and builds a self-contained `BudgetBoard.exe`.
- Automatic releases: when `main` builds a version that isn't released yet, the workflow tags it (`v0.7.0` …) and publishes the release. Each release ships the Windows app, the same app as a single HTML file for Edge or Chrome, and SHA-256 checksums. The release notes come from this changelog.
- The version comes from one place (`Directory.Build.props`), and the app shows it in Preferences → About and in the sidebar.
- Automated tests for the budget logic: loan, super, CSV import, auto-categorising, saved data checks and chart data.
- Contributor notes (`docs/ARCHITECTURE.md`, `CLAUDE.md`) and a security policy.
### Changed
- The Windows app is now the main way to run Budget Board; the HTML file stays available from each release.
- `.gitignore` keeps budget data files and backups out of the repository.

## [0.6.0] - 2026-11-30
### Added
- Import transactions from a bank CSV, with every row sorted into a category automatically and shown for review before anything is saved.
- Works with Australian bank exports with or without a header row: one amount column or separate money-out/money-in columns, day/month dates, decimal commas, and comma, semicolon or tab separators. A Columns panel corrects anything detected wrongly.
- How categories are chosen, in order: your rules, your bills, shops you've categorised before, then a list of common Australian merchants. Each row shows which one picked its category.
- Changing a row's category also changes other rows from the same shop and offers to save a rule. Saved rules apply to every later import.
- Rows already in your transactions are flagged as duplicates and left out.
- A Category rules manager (Transactions and Preferences), "Categorise them from rules" for older uncategorised transactions, and a "use this category in future imports" option when editing a transaction.

## [0.5.0] - 2026-11-18
### Added
- Super screen: a projection to retirement in today's or future dollars, with bands for returns 2% lower and higher, and ASFA's comfortable retirement benchmark.
- Starts from current Australian figures (super guarantee 12%, 2026–27 contribution caps, Moneysmart return assumptions, RBA cash rate, CPI) with a source link for each. Any rate can be set by hand and reset.
- A what-if slider for extra salary sacrifice, before-tax cap checks, a "Things to check" list, a log of statement balances with a chart, and a year-by-year table.
- A Super widget on Overview, and two Super charts in the chart builder.

## [0.4.0] - 2026-11-18
### Added
- A photo of your home at the top of the Home loan page. Choose it or drag it in; it's resized and kept in your data, and can be changed or removed.
### Changed
- Backups up to 20 MB can be restored, so ones with a photo fit.

## [0.3.0] - 2026-11-17
### Added
- Windows desktop app source: a WPF window hosting the interface in WebView2, built as one self-contained `.exe`.
- The desktop app reads and writes `Documents\Budget Board\budget-board-data.json` with no permission prompts. It saves safely through a temporary file, keeps a dated backup each day (the last 14), and moves an unreadable data file aside instead of overwriting it.
- Preferences to show the data file in Explorer, move it (for example to OneDrive) or open another. Exports go through normal Save dialogs.
- A Windows accent colour option (the title bar follows it on Windows 11), a single running copy, remembered window size and position, and saving anything pending on close.
### Known issues
- This version was never compiled on Windows; 0.7.0 is the first real build.

## [0.2.0] - 2026-11-16
### Added
- Runs as one HTML file on your PC in Edge or Chrome, with no internet needed: the chart library is built in.
- Saves to a data file you choose (with a copy kept in the browser). It asks to reconnect once per visit, and whichever copy is newer wins.
### Removed
- Saving to a Claude account (from 0.1.0).

## [0.1.0] - 2026-11-16
### Added
- First version, as a hosted web page.
- Overview with linked widgets for upcoming bills, home loan, spending against budgets, and recent transactions, all reading one shared ledger.
- Paying a bill records a transaction and moves its due date on. A loan repayment splits into interest and principal and lowers the balance.
- Pages for transactions, bills, home loan (with an extra-repayment slider and payoff forecast), spending budgets with a monthly plan, and preferences.
- A chart builder (bar, line, stacked, doughnut) with a table view for every chart.
- Example data to explore, light and dark themes, and teal or custom accent colours.

[Unreleased]: https://github.com/carson0va4/BudgetBoard/compare/v0.8.1...HEAD
[0.28.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.28.0
[0.27.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.27.0
[0.26.2]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.26.2
[0.26.1]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.26.1
[0.26.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.26.0
[0.25.1]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.25.1
[0.25.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.25.0
[0.24.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.24.0
[0.23.1]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.23.1
[0.23.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.23.0
[0.22.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.22.0
[0.21.4]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.21.4
[0.21.3]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.21.3
[0.21.2]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.21.2
[0.21.1]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.21.1
[0.21.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.21.0
[0.20.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.20.0
[0.19.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.19.0
[0.18.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.18.0
[0.17.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.17.0
[0.16.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.16.0
[0.15.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.15.0
[0.14.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.14.0
[0.13.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.13.0
[0.12.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.12.0
[0.11.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.11.0
[0.10.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.10.0
[0.9.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.9.0
[0.8.4]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.8.4
[0.8.3]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.8.3
[0.8.2]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.8.2
[0.8.1]: https://github.com/carson0va4/BudgetBoard/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/carson0va4/BudgetBoard/compare/v0.7.2...v0.8.0
[0.7.2]: https://github.com/carson0va4/BudgetBoard/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/carson0va4/BudgetBoard/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/carson0va4/BudgetBoard/releases/tag/v0.7.0
