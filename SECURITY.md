# Security

Budget Board keeps everything on your PC. It has no server and no accounts. Its only internet requests are for two fonts and a once-a-day check of the latest version number on GitHub (which can be turned off).

## Reporting a problem

Please report security problems privately, through **Security → Report a vulnerability** on this repository, not in a public issue. Include the version (Preferences → About) and how to reproduce it.

## Updates

The Windows app can update itself when you click **Update now**. It only downloads from this repository's GitHub releases (the API, github.com and GitHub's release file servers, over HTTPS, with every redirect checked), only the exact files for the version it was asked for, and only installs the app if its SHA-256 matches the release's `SHA256SUMS.txt`. The app isn't code-signed, so that checksum, published by the same release, guards against corrupted or swapped downloads but not against someone who controls the repository.

## Supported versions

Only the latest release gets fixes.
