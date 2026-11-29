"""Prints the CHANGELOG.md section for one version, for the GitHub release notes.

Usage: python tools/release_notes.py 0.7.0
"""
import pathlib
import re
import sys

if len(sys.argv) != 2 or not re.fullmatch(r'\d+\.\d+\.\d+', sys.argv[1]):
    raise SystemExit('Usage: release_notes.py x.y.z')
version = sys.argv[1]
text = (pathlib.Path(__file__).resolve().parent.parent / 'CHANGELOG.md').read_text(encoding='utf-8')
m = re.search(r'^## \[' + re.escape(version) + r'\][^\n]*\n(.*?)(?=^## \[|\Z)', text, re.S | re.M)
if not m:
    raise SystemExit(f'No "## [{version}]" section in CHANGELOG.md')
body = re.sub(r'^\[[^\]]+\]: .*$', '', m.group(1), flags=re.M).strip()
print(body)
print()
print('**Downloads:** `BudgetBoard-' + version + '-win-x64.exe` is the Windows app (64-bit Windows 10/11, nothing to install). '
      '`BudgetBoard-' + version + '.html` is the same app for Edge or Chrome. `SHA256SUMS.txt` lets you check the files.')
print()
print('The app isn\'t code-signed, so Windows SmartScreen may warn the first time: choose **More info → Run anyway**.')
