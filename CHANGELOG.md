# Change Log

All notable changes to the "comline-vscode" extension will be documented in this file.

## [Unreleased]

### Added
- `comline.<variant>.toml` files are in the `comline-toml` language, as
  `comline.toml` is: the Comline icon and title bar menu, highlighting,
  diagnostics, completion, hover and quick fixes. They opened as plain TOML.
  Needs a language server that reads them (language-server#202): an older one
  takes them for schemas.
- `.idf` files, the formatter's config (`format.idf`), are their own language,
  `comline-format`: the Comline icon, highlighting, comment toggling, and
  diagnostics, completion and hover from the language server. An error is what
  `comline fmt` refuses, in its words, and all of them are shown at once. Needs
  a language server with `format.idf` support (language-server#200): an older one
  reads the file as a schema.
- User configs in the status bar menu: every `comline.toml` that names the
  package it generates (`package = "../api"`), and every
  `comline.<variant>.toml`, has a section with Check, Generate and Clean, run
  with `--config`. Sections read `test (package)` and
  `client (user config - package test)`, and typing in the menu matches them.
  A user config can be the active selection too, picked or by the open file.
  Build isn't offered on one: it records a version of the package, and the CLI
  refuses it there.
- `.idp` completion and hover know every key core reads (#31). Missing before:
  `id`, `wire.handshake` (the name, and the dictionary form with
  `comline.handshake@2`'s `scope`, `newer_consumer`, `same_version_differs` and
  `exchange`, each with its values and its default first), `settings`,
  `waives`, `wire.declares` (with `kind`, `profile` and the per-language
  `map`) and a dependency's `accept_waivers`. `wire` lists the formats and
  envelopes core declares and names `comline.call@3` as the default envelope
  (the envelope rename, core#341), and `specification_version` is
  described as the edition. Completion marks a key a dictionary needs as
  required. Dependency `group` follows core#284.
- `.idp` completion and hover come from the language server, which asks core
  what goes where the cursor is. The extension's own copy of the keys is gone,
  so a new key works once the server knows it. New with it: values complete as
  well as keys (editions, wire formats and envelopes, address schemes, and the
  registries std names, like `std::publish::MAINSTREAM_REGISTRY`), and
  go-to-definition works on what std declares. The extension still completes
  `code_generation.languages`, from the CLI. Needs a language server that serves
  them (language-server#223): with an older one, only `connections` and
  `settings` have any.
- The package status bar item's tooltip says which language server and CLI
  are in use: each one's version with its `comline-core` commit, and its path
  with how it was found (bundled, PATH, custom path, or on the host). The CLI's
  comes from the one `comline --version` run the core mismatch warning already
  makes.
- A warning when the language server and the CLI were built with different
  `comline-core` commits, since they can then disagree about a file (the
  bundled server rejected grammar `comline generation` accepted). Shown once
  per session, not modal, with "Don't show again" (`comline.warnOnCoreMismatch`).
  The server reports its commit in `comline-lsp --version` and in the
  `initialize` result's `serverInfo.version` (language-server#125), the CLI in
  `comline --version` (cli#165); nothing is said when either doesn't.
- The bundled language server moves from `8590a0a` to `c56715a`, which only
  adds that report (language-server#125).
- Renovate opens a pull request when language-server's default branch moves
  past `comline.languageServer.rev` (never merged on its own), and CI warns
  when the pin is behind that branch or the pinned server's `comline-core`
  differs from the CLI's (#32).
- The `char` type highlights as a primitive, and `max` as a keyword right
  after `[` (`char[max 32]`, `T[max N]`); a field named `max` stays an
  identifier.
- README: running a language server other than the bundled one in Flatpak
  VSCodium and VS Code.
- `host` mode for `comline.server.mode` and `comline.cli.mode`: runs the
  language server or the CLI on the host system. Inside a Flatpak that is
  `flatpak-spawn --host` (stdio and `RUST_LOG` pass through); the extension
  checks `flatpak-spawn` and the program on the host first, and says what to
  install or which setting to change. Outside a Flatpak it is the same as
  `path`. `comline.server.customPath` / `comline.cli.customPath` name the
  program to run in `host` mode, for one that isn't on the host's `PATH`
  (`~/.cargo/bin`).
- Unit tests for the server and CLI resolution (`yarn test`), run in CI, and a
  workflow that runs the same code inside Flathub's VSCodium sandbox against a
  real `flatpak-spawn --host` (`scripts/flatpak-e2e.cjs`), with the language
  server built from the rev `package.json` pins and the CLI from a pinned
  commit, in the `ci-flatpak` image (Flatpak and VSCodium at an exact Flathub
  commit, nothing installed while the job runs).
- `comline.toml` is its own language, `comline-toml`, highlighted with a
  bundled TOML grammar (Taplo's, MIT; see `syntaxes/THIRD-PARTY-NOTICES.md`)
  and served by the Comline language server: diagnostics for its shape and
  for the package it's in, completion, hover and quick fixes. Needs a
  language server with comline.toml support (language-server#90).
- `f"..."` strings highlight as interpolated, each `{path}` placeholder
  apart; `{{` and `}}` as escapes.

### Changed
- The bundled language server moves on to `01ab5d0`, where `@unverified` is
  `@waives`, as in core (core#370). In a `config.idp`, `unverified` is `waives`, a
  dependency's `accept_unverified` is `accept_waivers`, and the
  `annotations.unverified` settings are `annotations.waives`. The old names are
  errors. The CLI has the same names from cli#280 on.
- The bundled language server moves on to `9613623`, which answers for the keys
  and values of a `config.idp` (above). New errors, as in core: an annotation
  that is unknown or misplaced (language-server#220), and a format, envelope or
  handshake whose vectors file can't prove its profile (language-server#221).
  Above a declaration, completion offers only the annotations that go on it.
- The bundled language server moves on to `4a4f52d`. In a `format.idf` that
  `extends` another, `colons = after` and `annotations = spaced` now undo what
  the extended one sets. They did nothing there, as both are the default
  (formatter#15). `comline fmt` agrees from cli#265 on.
- The bundled language server moves on to `aa904b3`, which formats under a
  `format.idf` that `extends` one with a preset and a rule for the same thing.
  That was refused as "written twice", or stopped the server answering until it
  was restarted. Some files format differently: a rule in the extended file could
  lose to that file's own preset (formatter#13). `comline fmt` agrees from
  cli#263 on.
- The bundled language server moves on to `c955d9f`, which reads
  `comline.<variant>.toml`, and does nothing with a file it doesn't know instead
  of reading it as a schema (language-server#201).
- The bundled language server moves on to `7c1fd54`. It reads `format.idf`, and
  takes the generator that a language in `config.idp` was proven with
  (language-server#198). Its core is the CLI's again (`17fd623`).
- The bundled language server moves on to `8586b65`. A generator or documentation
  renderer that `comline.toml` uses, and that you haven't trusted yet, has a warning
  with the command that trusts it. Inside a Flatpak, the server reads what you trust
  on the host, as it does the installed generators.
- The bundled language server moves from `1489ffd` to `58b60b6`. It has no
  generators built in, as the CLI no longer does (cli#241): language versions and
  features are checked by the ones `comline component add` installed, so the
  editor and `comline package build` agree. A declared language whose generator
  isn't installed gets a warning with the command to install it. `comline.toml`
  accepts an installed component as `generator` or `[doc] renderer`, and
  completes its name.
- The same move brings about 50 language server changes, onto the core the CLI
  uses (`cdc2169`). Among them: two crashes while typing are fixed, positions
  after non-ASCII characters are right, rename and find references cover every
  use of a name, files are judged as `comline package build` judges them, and
  `comline.toml` is checked against the package it names.
- Inside a Flatpak, the bundled server reads the generators installed on the
  host. The sandbox has a data directory of its own, where nothing is installed.
- "Change Active Package" is "Change Active", and `Comline: Select Active
  Package` is `Comline: Select Active Package or User Config`; the command id is
  unchanged.
- Clean lists what it would remove and asks first. The CLI removes an output
  folder whole, with anything else that's in it: with `out = "src"`, that's a
  package's schemas (cli#258).
- Inside a Flatpak, `path` mode runs the program on the host through
  `flatpak-spawn --host`, since the sandbox's `PATH` is not the host's. The
  CLI's default mode is `path`, so Build/Check/Generate/Clean find a `comline`
  installed on the host. The bundled server (the server's default) is
  unaffected: it runs in the sandbox.
- Generate runs `comline generation` and Clean runs `comline generation clean`,
  as cli#153 renamed them; they need a CLI with those commands. The command
  ids (`comline.generate`, `comline.clean`) and titles are unchanged.
- The locked versions of the packages with open security advisories are raised
  within the ranges `package.json` and their dependents already allow (no range
  changed). The packaged extension's own dependencies move off the advisories
  open against them: `minimatch` 5.1.6 to 5.1.9 and `brace-expansion` 2.0.2 to
  2.1.8, both pulled in by `vscode-languageclient`. The rest is development
  tooling (`undici`, `qs`, `js-yaml`, `tmp`, `flatted`, `form-data`,
  `picomatch`, and eslint 8's `minimatch` 3 and `brace-expansion` 1), which the
  `.vsix` does not contain.
- Development tooling moves to Node 22 (22.23.5 in every workflow; Node 20 reached
  end of life in April 2026) and `@vscode/vsce` 2 to 4, which needs it. The
  `vsce package` and `ovsx publish` command lines are unchanged, and the packages
  hold the same files and bundled dependencies. vsce 4 names the README and the
  changelog in the `.vsix` `readme.md` and `changelog.md` (it was `README.md` and
  `CHANGELOG.md`), and writes the `Comline Package` language alias as the
  Marketplace tag `ComlinePackage`. It also takes the development-only advisories
  held by vsce's old `markdown-it`, `linkify-it` and `uuid` with it.
- Linting moves to ESLint 10 with typescript-eslint 8. The configuration is now
  the flat `eslint.config.mjs` (`.eslintrc.json` is gone) with the same rules as
  before: `@typescript-eslint/naming-convention`, `curly`, `eqeqeq` and
  `no-throw-literal`, all warnings. `@typescript-eslint/semi`, removed in
  typescript-eslint 8, is `@stylistic/semi`. `yarn lint` is `eslint src`.
  CI's lint step no longer ignores a failure: an error fails the job (the 24
  existing naming-convention warnings do not).

### Fixed
- **Comline: Build** and **Comline: Check** work again: they run `comline package
  build` and `comline package check`. The CLI moved both commands under
  `package` (cli#205), so the old ones failed as unknown.
- The package status bar item and its menu follow changes to the packages: a
  `congregation` renamed in `config.idp`, a package directory renamed or moved,
  and the package of the file being edited. The menu, the package picker and
  the CLI commands look for packages again before they run.
- The extension is bundled (esbuild) into one file, `dist/extension.js`, and the
  `.vsix` no longer carries `node_modules`. `vsce` had been copying the
  top-level `node_modules/<name>` of each dependency, which is whichever copy
  the development dependencies made most common, not the one the dependency
  asked for: the packages held `minimatch` 3 and `brace-expansion` 2 for
  `vscode-languageclient`, which wants `minimatch` ^5.1.0, whose own
  `brace-expansion` is ^2. The bundle resolves every `require` from the file
  that makes it, so `vscode-languageclient` gets its own `minimatch` 5.1.x. The
  bundle targets Node 16, the extension host of VS Code 1.75, and CI loads it
  on Node 16. `tsc` stays as the type check and builds `out/` for the unit
  tests (`yarn bundle` makes the bundle).
- `comline.server.mode: "path"` never worked: the extension passed the bare
  name `comline-lsp` to a file-existence check, which looks in the current
  directory, not on `PATH`. The name is now looked up on `PATH` (with
  `PATHEXT` on Windows), and the error lists the directories searched. The
  CLI's `path` mode and a bare `customPath` are resolved the same way, and a
  CLI that isn't found is reported before the task runs.
- Build, Check, Generate and Clean were not registered when the language server
  wasn't found; they no longer depend on it.
- The bundled language server moves from `b980a6e` to `8590a0a`. The old one
  linked a comline-core from before `T[max N]` bounds and `char`, so it
  reported "unexpected token `max`" on `char[max 32]`. The new one also reports
  a bare path to the package's own schema (`use types::Message`) and offers
  `package::` instead; `test-workspace/chat.ids` is updated.
- A lone `<` or `>` (a comparison, `->`) no longer shows as an unmatched
  bracket. Comline has no angle brackets.
- Accepting a `code_generation.languages` completion inserts only the
  target (`rust#1.85.0`), not the versions `comline targets` lists after it;
  those now show as the item's detail.
- `.idp` keys (`specification_version`, `languages`, a dependency's name,
  `path`) highlight as property names, apart from the `congregation`
  keyword.

### Removed
- The `tomlValidation` contribution, the Even Better TOML extension pack and
  the bundled `schemas/comline-toml.json` (with `scripts/sync-schema.sh` and
  its CI job). The language server now owns `comline.toml`, reading the
  schema from the CLI's own types, so nothing here used the copy. Even Better
  TOML only attaches to the `toml` language, so it no longer sees the file;
  other editors still get the schema from the `#:schema` line `comline new`
  writes.
- The dashed underline on a declared target, and the target hover. They
  matched `name#version` exactly, but a version is a minimum; the language
  server's diagnostics and hover check a target as `comline build` does.

## [0.1.0] - 2026-10-18

The first release.

### Added
- One package per platform (`linux-x64`, `linux-arm64`, `darwin-x64`,
  `darwin-arm64`, `win32-x64`), each bundling its own `comline-lsp`, plus a
  `universal` package without one. Linux builds are static, so they run on any
  distribution.
- Language Server Protocol integration: real-time diagnostics, hover,
  go-to-definition, find-references, document symbols and the outline view,
  auto-completion, and semantic tokens.
- Three ways to locate the language server: bundled (default), on `PATH`, or a
  custom path (`comline.server.*`), with debug logging
  (`comline.server.debug`) and LSP tracing (`comline.trace.server`).
- Syntax highlighting for `.ids` files, with comment toggling, bracket
  matching and code folding.
- Go-to-definition into the standard library (`use std::http::Request`) opens
  std's schema as a read-only `comline-std:` document, served by the language
  server (`comline/stdSource`) — std is embedded in the toolchain, never on
  disk. Hover and go-to-definition keep working inside it.
- Syntax highlighting, completion, hover, and outline/go-to-definition/
  find-references support for `.ids`'s `type` alias declaration
  (`type UserId = u64` — fully transparent, erased before code generation,
  same as Rust's own `type`).
- Syntax highlighting for `.idp` (package/congregation config) files, as
  the `comline-package` language — a separate grammar from `.ids`
  since the two share almost no vocabulary (`.idp`'s only real keyword is
  `congregation`; everything else is an ordinary identifier).
- `.idp` completion and hover for the whole schema (`specification_version`,
  `code_generation.languages`, `dependencies`, `publish_registries`, and
  each one's own sub-keys). `code_generation.languages` completion/hover is
  backed by a live `comline targets` query against the configured CLI
  (`comline.cli.*`), not a guessed list, with a dashed warning underline on
  any declared target that isn't actually registered.
- `.idp` parse-error diagnostics, from the actual `.idp` grammar via the
  language server (parse errors only — `.idp`'s deeper semantic validation
  isn't safe to run per-keystroke yet, see the language-server changelog).
- `Comline: Build` / `Check` / `Generate` / `Clean` from the Command Palette,
  run through the VS Code Tasks API with the CLI's real colored output and a
  toast reporting its exit code. These need the `comline` CLI, which is not
  bundled: on `PATH` by default, or set `comline.cli.mode` /
  `comline.cli.customPath`.
- Those commands resolve the right Comline package automatically: a single
  `config.idp` anywhere in the workspace is used with no prompt; with more
  than one, the active one is inferred from context instead. A status bar item
  (shown whenever at least one package is found, so the current context is
  always visible) opens a menu to switch the active package or to run a
  command against any other discovered package without changing it.
- An editor-title Comline button with file-scoped actions (`Format Document` /
  `Lint File`, both stubs for now — `comline` has no formatter or linter yet).
- `Comline: Restart Language Server`.
- Language icons (`icons/comline-{light,dark}.png`) and the extension's own
  icon.
