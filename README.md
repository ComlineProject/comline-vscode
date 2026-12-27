# Published reports

This branch is written by CI only; don't push to it by hand. It holds the
latest report of `main`, which the
[Comline Observatory](https://comlineproject.github.io/observatory/) charts
from this branch's history:

- `vscode.size.json`: bytes and gzip bytes of each `.vsix` of a dev build: one
  per target but macOS's, which dev builds leave out, and the `universal` one,
  which carries no language server. Written by `.github/workflows/release.yml`
  on every push to `main` that builds the extension.

The report names the `main` commit it measured. Every publish is one commit
here, so `git log -- vscode.size.json` is the series. The publishing step is
langsframew's `publish-report` action.
