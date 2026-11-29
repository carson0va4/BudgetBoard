"""Builds the one-page interface from template.html, logic.js, app.js and the bundled Chart.js.

Output: src/BudgetBoard/ui/index.html. The Windows app embeds it, and the release also ships it as
BudgetBoard-<version>.html for use in a browser. The version comes from Directory.Build.props.

Run: python ui/build.py   (build.bat does this for you; CI checks the committed file matches)
"""
import pathlib
import re

ui = pathlib.Path(__file__).resolve().parent
root = ui.parent

props = (root / 'Directory.Build.props').read_text(encoding='utf-8')
m = re.search(r'<Version>(\d+\.\d+\.\d+)</Version>', props)
if not m:
    raise SystemExit('No <Version>x.y.z</Version> in Directory.Build.props')
version = m.group(1)

t = (ui / 'template.html').read_text(encoding='utf-8')
cdn = '<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js"></script>'
assert t.count(cdn) == 1 and t.count('/*LOGIC*/') == 1 and t.count('/*APP*/') == 1
chart = (ui / 'vendor' / 'chart.umd.js').read_text(encoding='utf-8')
assert '</script' not in chart.lower()
app = (ui / 'app.js').read_text(encoding='utf-8')
assert app.count("'__APP_VERSION__'") == 1
app = app.replace("'__APP_VERSION__'", "'" + version + "'")
t = t.replace(cdn, '<!-- Chart.js 4.4.1, MIT licence (see THIRD-PARTY-NOTICES.md) -->\n<script>\n' + chart + '\n</script>')
t = t.replace('/*LOGIC*/', (ui / 'logic.js').read_text(encoding='utf-8')).replace('/*APP*/', app)
out = root / 'src' / 'BudgetBoard' / 'ui' / 'index.html'
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(t, encoding='utf-8', newline='\n')
print('Built', out.relative_to(root).as_posix(), 'version', version, f'({len(t) // 1024} KB)')
