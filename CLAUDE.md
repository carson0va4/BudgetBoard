# Notes for Claude working on Budget Board

- The version lives only in `Directory.Build.props`. For a release, bump it, add a `CHANGELOG.md` section (Keep a Changelog), run `python ui/build.py`, and push to `main`: the workflow tags and releases any version that isn't released yet. (Tag pushes from Claude's session are refused by its git proxy, so don't rely on pushing tags.)
- Edit `ui/template.html`, `ui/logic.js` and `ui/app.js`, never `src/BudgetBoard/ui/index.html` directly: rebuild it with `python ui/build.py` and commit it (CI fails if it's stale).
- Before pushing, run `node --check ui/*.js`, `node --test tests/ui/logic.test.mjs`, and the Core tests if .NET is available.
- Logic goes in `ui/logic.js` (pure, no DOM); `normaliseState` must check every new field so old data still loads.
- User text goes into the page only as text (the `el()` helper), never through `innerHTML`.
- Totals, spending and charts must use `countable(state)` so transfers between the owner's accounts aren't counted.
- The Windows app's Content Security Policy allows one outside connection (`https://api.github.com`, for the update check). Separately, the app itself (not the page) may download updates from GitHub only: `Updater.AllowedHosts` (api.github.com, github.com, objects.githubusercontent.com, release-assets.githubusercontent.com), approved by the owner on 7 Dec 2026. Don't add other connections without asking.
- Never commit budget data, backups or anything personal. Don't write, replace or delete files on the owner's PC without asking first.
- Australian super figures are in `SUPER_FACTS`, each with a source and the date it was checked. Look them up again before changing them.
