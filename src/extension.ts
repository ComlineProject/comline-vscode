import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  workspace,
  ExtensionContext,
  window,
  commands,
  tasks,
  Task,
  TaskExecution,
  TaskScope,
  ProcessExecution,
  TaskRevealKind,
  TaskPanelKind,
  RelativePattern,
  StatusBarAlignment,
  StatusBarItem,
  QuickPickItem,
  QuickPickItemKind,
  Uri,
  languages,
  TextDocument,
  Position,
  Range,
  CompletionItem,
  CompletionItemKind,
  MarkdownString,
  Hover,
  ConfigurationTarget,
} from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';
import {
  stripNonCode,
  keyPathAt,
  tokenRangeAround,
  resolveSchemaAtPath,
  resolveFieldByPathAndWord,
  idpValueKindLabel,
  dictionaryFieldsOf,
  mapEntryOf,
  IdpFieldSchema,
} from './idpSchema';
import {
  Tool,
  Plan,
  TOOLS,
  effectiveMode,
  planProgram,
  launchFor,
  planLocation,
  systemProbe,
  verifyPlan,
} from './resolve';
import { cliDisplayVersion, coreRevMismatch, displayVersion, mismatchMessage, serverCoreRev } from './coreRev';
import {
  ActionId,
  Removal,
  Subject,
  actionFor,
  readRemoval,
  readSubjects,
  subjectArgs,
  subjectLabel,
  subjectLabels,
  subjectOfFile,
} from './subject';

const execFileAsync = promisify(execFile);

let client: LanguageClient | undefined;

/** The URL scheme of std's schemas, served by the language server (`comline/stdSource`). */
const STD_SCHEME = 'comline-std';

/** The active selection, a `Subject`'s id. The key is from when only a
 * package's directory could be one, which is still a package's id. */
const SELECTED_KEY = 'comline.selectedPackageRoot';

let extensionContext: ExtensionContext;
let packageStatusBarItem: StatusBarItem;
/** The workspace's packages and user configurations (`subject.ts`). */
let subjects: Subject[] = [];

/** What the status bar's tooltip says about the language server: where it
 * runs (`planLocation`), and its `serverInfo.version` once it has started,
 * or what went wrong. */
const serverStatus: { location?: string; version?: string; problem?: string } = {};

/** The same for the CLI, from one `comline --version` run (`loadCliStatus`),
 * whose output the core mismatch warning reads too. */
let cliStatus: { location?: string; version?: string; problem?: string } = {};
let cliVersionPromise: Promise<string | undefined> | undefined;

interface GenerationTarget {
  name: string;
  version: string;
  /** What `comline targets` says after the token: the versions it handles. */
  versions: string;
}

type TargetsState =
  | { status: 'loading' }
  | { status: 'ready'; targets: Map<string, GenerationTarget> }
  | { status: 'error'; message: string };

let targetsState: TargetsState = { status: 'loading' };
let targetsPromise: Promise<void> | undefined;

function ensureTargetsLoaded(): Promise<void> {
  if (!targetsPromise) {
    targetsPromise = fetchTargets().finally(() => {
      targetsPromise = undefined;
    });
  }
  return targetsPromise;
}

async function fetchTargets(): Promise<void> {
  try {
    const plan = await resolveProgram('cli');
    if (plan.kind === 'error') {
      throw new Error(plan.message);
    }
    const launch = launchFor(plan, ['targets'], {}, process.env);
    const { stdout } = await execFileAsync(launch.command, launch.args, {
      timeout: 5000,
      env: launch.env,
    });
    const targets = new Map<string, GenerationTarget>();
    // `rust#1.85.0  (1.85.0 or later; verified up to 1.99, ...)`: the token,
    // then what versions its generator handles.
    for (const line of stdout.split('\n')) {
      const match = /^\s*(\S+)\s*(?:\((.*)\))?\s*$/.exec(line);
      const token = match?.[1];
      const i = token?.indexOf('#') ?? -1;
      if (!token || i < 0) {
        continue;
      }
      targets.set(token, { name: token.slice(0, i), version: token.slice(i + 1), versions: match?.[2] ?? '' });
    }
    targetsState = { status: 'ready', targets };
  } catch (err) {
    targetsState = { status: 'error', message: String(err) };
    console.warn(`Comline: couldn't query code-generation targets ('comline targets' failed): ${err}`);
  }
}

export async function activate(context: ExtensionContext): Promise<void> {
  extensionContext = context;

  packageStatusBarItem = window.createStatusBarItem(StatusBarAlignment.Right, 100);
  packageStatusBarItem.name = 'Comline Active Package';
  packageStatusBarItem.command = 'comline.packageStatusBarMenu';
  context.subscriptions.push(packageStatusBarItem);

  // Content too: a package's name is its `congregation`, and a user
  // configuration's package its `package` key.
  for (const glob of [MANIFEST_GLOB, USER_CONFIG_GLOB]) {
    const watcher = workspace.createFileSystemWatcher(glob);
    watcher.onDidCreate(() => void refreshSubjects());
    watcher.onDidDelete(() => void refreshSubjects());
    watcher.onDidChange(() => void refreshSubjects());
    context.subscriptions.push(watcher);
  }
  context.subscriptions.push(workspace.onDidChangeWorkspaceFolders(() => void refreshSubjects()));
  // Renaming or moving a directory reports the directory only, which the
  // globs don't match.
  context.subscriptions.push(workspace.onDidRenameFiles(() => void refreshSubjects()));
  context.subscriptions.push(window.onDidChangeActiveTextEditor(() => updatePackageStatusBarItem()));
  void refreshSubjects();

  // Whether a declared target is handled - unknown language, below the
  // generator's floor or a dependency's, past what it verified - is the
  // language server's diagnostics and hover: it resolves through the same
  // registry `comline package build` does.
  void ensureTargetsLoaded();
  cliVersionPromise = loadCliStatus();

  context.subscriptions.push(
    languages.registerCompletionItemProvider(
      { scheme: 'file', language: 'comline-package' },
      new LanguagesCompletionProvider(),
      '#'
    ),
    languages.registerHoverProvider(
      { scheme: 'file', language: 'comline-package' },
      new LanguagesHoverProvider()
    ),
    // The CLI commands don't depend on the language server: they're
    // registered before it is looked up, so a server that isn't found leaves
    // them working.
    commands.registerCommand('comline.build', () => runCliCommand('build')),
    commands.registerCommand('comline.check', () => runCliCommand('check')),
    // What each runs is `subject.ts`'s `actionFor`. The CLI has renamed its
    // subcommands (cli#153, cli#205); the command ids stay as they are so
    // keybindings and tasks that use them keep working.
    commands.registerCommand('comline.generate', () => runCliCommand('generate')),
    commands.registerCommand('comline.clean', () => runCliCommand('clean')),
    commands.registerCommand('comline.selectPackage', () => selectSubject()),
    commands.registerCommand('comline.packageStatusBarMenu', () => showPackageStatusBarMenu()),
    // No client-side formatting provider for `.idp` is registered here —
    // would be redundant and conflicting, not just unnecessary. Since
    // `documentSelector` below includes `comline-package` (needed to sync
    // `.idp` documents for diagnostics), `vscode-languageclient` already
    // auto-registers a formatting provider for it too, backed by the
    // server's declared `document_formatting_provider` capability — the
    // server now formats `.idp` for real (`backend.rs::formatting` has no
    // `is_idp` guard; it reuses the same brace-depth pass `.ids` uses, see
    // `handlers/formatting.rs`). A second, client-side provider for the
    // same language would just show as a confusing duplicate in VS Code's
    // "select a default formatter" picker. `comline.formatFile` below
    // still routes through `editor.action.formatDocument` either way.
    commands.registerCommand('comline.refreshLanguageTargets', () => {
      targetsPromise = undefined;
      void ensureTargetsLoaded();
    }),
    commands.registerCommand('comline.formatFile', () =>
      commands.executeCommand('editor.action.formatDocument')
    ),
    commands.registerCommand('comline.lintFile', () => {
      window.showInformationMessage(
        'Comline: Lint is not implemented yet. .ids files are already checked live by the ' +
          'language server (see Problems); .idp checking is planned.'
      );
    }),
    // `comline.menu.*`: same handlers, shorter titles — the "Comline" submenu
    // this dropdown already groups under makes the "Comline:" Command
    // Palette prefix redundant here, so these get their own short title
    // instead of reusing comline.formatFile/lintFile's. Hidden from the
    // Command Palette itself (package.json's `commandPalette` menu entries)
    // so they don't show up as confusing near-duplicates of those.
    commands.registerCommand('comline.menu.formatFile', () =>
      commands.executeCommand('comline.formatFile')
    ),
    commands.registerCommand('comline.menu.lintFile', () =>
      commands.executeCommand('comline.lintFile')
    ),
    workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('comline.cli.mode') || e.affectsConfiguration('comline.cli.customPath')) {
        targetsPromise = undefined;
        void ensureTargetsLoaded();
        cliVersionPromise = loadCliStatus();
      }
    })
  );

  const plan = await resolveProgram('server', context);
  if (plan.kind === 'error') {
    serverStatus.problem = 'not found';
    updatePackageStatusBarItem();
    window.showErrorMessage(plan.message);
    return;
  }

  const config = workspace.getConfiguration('comline');
  serverStatus.location = planLocation(
    plan,
    effectiveMode('server', config.get<string>('server.mode', TOOLS.server.defaultMode), config.get<string>('server.customPath', '').trim()).mode
  );
  const debug = config.get<boolean>('server.debug', false);

  // `comline-lsp` builds its tracing subscriber from `RUST_LOG` (see
  // `language-server/src/main.rs`'s `EnvFilter::from_default_env()`). Run on
  // the host, it doesn't get the editor's environment, so the variable goes
  // through `flatpak-spawn --env=`; `launchFor` does either.
  // eslint-disable-next-line @typescript-eslint/naming-convention
  const launch = launchFor(plan, [], debug ? { RUST_LOG: 'debug' } : {}, process.env, {
    watchBus: true,
  });
  const processOptions: { env?: Record<string, string>; cwd?: string } = {};
  if (launch.env) {
    processOptions.env = launch.env;
  }
  if (plan.kind === 'host') {
    // `flatpak-spawn --host` runs in the working directory it is started in,
    // which has to exist on the host: the home directory does, in the sandbox
    // and out of it.
    processOptions.cwd = os.homedir();
  }

  const serverOptions: ServerOptions = {
    command: launch.command,
    args: launch.args,
    transport: TransportKind.stdio,
    options: Object.keys(processOptions).length > 0 ? processOptions : undefined,
  };

  const clientOptions: LanguageClientOptions = {
    // `.idp` is synced so parse-error diagnostics flow from the server (see
    // language-server's `backend.rs::parse_and_publish_diagnostics`) — every
    // *other* request type (hover/completion/definition/etc.) is explicitly
    // guarded server-side to no-op for `.idp` (`backend.rs::is_idp`), since
    // those are already handled correctly client-side (see idpSchema.ts).
    documentSelector: [
      { scheme: 'file', language: 'comline' },
      { scheme: 'file', language: 'comline-package' },
      // `comline.toml` and `comline.<variant>.toml`: the server reads one
      // against the package it names, or the one next to it
      // (diagnostics, completion, hover, quick fixes).
      { scheme: 'file', language: 'comline-toml' },
      // `format.idf`, the formatter's config: the server reads it as the
      // formatter does (diagnostics, completion, hover).
      { scheme: 'file', language: 'comline-format' },
      // std's schemas (see the `comline-std` provider below): hover and
      // go-to-definition keep working inside them.
      { scheme: STD_SCHEME, language: 'comline' },
    ],
    synchronize: {
      fileEvents: workspace.createFileSystemWatcher('**/*.{ids,idp,idf}'),
    },
  };

  // The id (first arg) doubles as the settings section `vscode-languageclient`
  // reads `trace.server` from — must be 'comline' to match the declared
  // `comline.trace.server` setting, not the display name.
  client = new LanguageClient(
    'comline',
    'Comline Language Server',
    serverOptions,
    clientOptions
  );

  context.subscriptions.push(
    // The standard library is embedded in the server and never on disk:
    // go-to-definition into it lands on a `comline-std:/http.ids` document,
    // whose text the server serves (`comline/stdSource`). Content-provider
    // documents are read-only.
    workspace.registerTextDocumentContentProvider(STD_SCHEME, {
      async provideTextDocumentContent(uri: Uri): Promise<string> {
        if (!client) {
          return '// The Comline language server is not running.';
        }
        const source = await client.sendRequest<string | null>('comline/stdSource', {
          uri: uri.toString(),
        });
        return source ?? `// ${uri.toString()} is not part of the standard library.`;
      },
    }),
    commands.registerCommand('comline.restartServer', async () => {
      if (!client) {
        return;
      }
      await client.stop();
      await client.start();
      serverStatus.version = client.initializeResult?.serverInfo?.version;
      updatePackageStatusBarItem();
      window.showInformationMessage('Comline Language Server restarted.');
    }),
  );

  try {
    await client.start();
    console.log('Comline Language Server started successfully');
    serverStatus.version = client.initializeResult?.serverInfo?.version;
    serverStatus.problem = undefined;
    updatePackageStatusBarItem();
    const serverVersion = client.initializeResult?.serverInfo?.version;
    void cliVersionPromise?.then((cliVersion) => warnOnCoreMismatch(serverVersion, cliVersion));
  } catch (error) {
    serverStatus.problem = 'failed to start';
    updatePackageStatusBarItem();
    window.showErrorMessage(
      `Failed to start Comline Language Server: ${error}`
    );
  }
}

let coreRevChecked = false;

/** Warns, once per session, when the language server and the CLI were built
 * with different `comline-core` commits (`coreRev.ts`): they can then
 * disagree about the same file. Says nothing when either doesn't report its
 * commit, when there is no CLI to ask, or when `comline.warnOnCoreMismatch`
 * is off. Never throws. */
async function warnOnCoreMismatch(
  serverVersion: string | undefined,
  cliVersionOutput: string | undefined
): Promise<void> {
  if (coreRevChecked) {
    return;
  }
  coreRevChecked = true;
  try {
    const config = workspace.getConfiguration('comline');
    if (!config.get<boolean>('warnOnCoreMismatch', true) || serverCoreRev(serverVersion) === undefined) {
      return;
    }
    const mismatch = coreRevMismatch(serverVersion, cliVersionOutput);
    if (!mismatch) {
      return;
    }
    const dontShowAgain = "Don't show again";
    if ((await window.showWarningMessage(mismatchMessage(mismatch), dontShowAgain)) === dontShowAgain) {
      await config.update('warnOnCoreMismatch', false, ConfigurationTarget.Global);
    }
  } catch (err) {
    console.warn(`Comline: couldn't warn about the language server's and the CLI's core: ${err}`);
  }
}

/** Finds the CLI and runs `comline --version` once, for the status bar's
 * tooltip; resolves to its output, or undefined when there is no CLI or it
 * failed. Never throws. */
async function loadCliStatus(): Promise<string | undefined> {
  const config = workspace.getConfiguration('comline');
  const mode = effectiveMode(
    'cli',
    config.get<string>('cli.mode', TOOLS.cli.defaultMode),
    config.get<string>('cli.customPath', '').trim()
  ).mode;
  const plan = await resolveProgram('cli');
  if (plan.kind === 'error') {
    cliStatus = { problem: 'not found' };
    updatePackageStatusBarItem();
    return undefined;
  }
  cliStatus = { location: planLocation(plan, mode) };
  try {
    const launch = launchFor(plan, ['--version'], {}, process.env);
    const { stdout } = await execFileAsync(launch.command, launch.args, {
      timeout: 5000,
      env: launch.env,
    });
    cliStatus.version = cliDisplayVersion(stdout);
    return stdout;
  } catch (err) {
    cliStatus.problem = "'comline --version' failed";
    console.warn(`Comline: 'comline --version' failed: ${err}`);
    return undefined;
  } finally {
    updatePackageStatusBarItem();
  }
}

export async function deactivate(): Promise<void> {
  if (client) {
    await client.stop();
  }
}

interface SubjectQuickPickItem extends QuickPickItem {
  subject: Subject;
}

const MANIFEST_GLOB = '**/config.idp';
/** `comline.toml`, and the ones by another name that `--config` takes. */
const USER_CONFIG_GLOB = '**/{comline.toml,comline.*.toml}';

function readFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

async function findInWorkspace(glob: string): Promise<string[]> {
  const found = await Promise.all(
    (workspace.workspaceFolders ?? []).map((folder) =>
      workspace.findFiles(new RelativePattern(folder, glob), '{**/node_modules/**,**/.git/**}', 100)
    )
  );
  return found.flat().map((uri) => uri.fsPath);
}

async function refreshSubjects(): Promise<void> {
  const [manifests, tomls] = await Promise.all([
    findInWorkspace(MANIFEST_GLOB),
    findInWorkspace(USER_CONFIG_GLOB),
  ]);
  subjects = readSubjects(manifests, tomls, readFile);

  const stored = extensionContext.workspaceState.get<string>(SELECTED_KEY);
  if (stored && !subjects.some((subject) => subject.id === stored)) {
    await extensionContext.workspaceState.update(SELECTED_KEY, undefined);
  }

  updatePackageStatusBarItem();
}

/** The one picked as active, or else the one the active editor's file belongs
 * to. Only picking persists: opening a file never silently and permanently
 * pins a package. */
function currentSubject(): Subject | undefined {
  const stored = extensionContext.workspaceState.get<string>(SELECTED_KEY);
  const doc = window.activeTextEditor?.document;
  return (
    subjects.find((subject) => subject.id === stored) ??
    (doc?.uri.scheme === 'file' ? subjectOfFile(subjects, doc.uri.fsPath) : undefined)
  );
}

/** Where a subject is, relative to its workspace folder. */
function subjectPath(subject: Subject): string {
  const base = workspace.getWorkspaceFolder(Uri.file(subject.id));
  return base ? path.relative(base.uri.fsPath, subject.id) || '.' : subject.id;
}

function updatePackageStatusBarItem(): void {
  // Always visible with 1+ packages or user configurations — shows the
  // current context even when there's only one (nothing to disambiguate, but
  // still worth seeing at a glance), same idea as an editor's always-shown
  // git branch indicator. Resolution itself stays fully implicit either way
  // (resolveSubject never prompts when there's one) — this only controls
  // visibility.
  const current = currentSubject() ?? subjects[0];
  if (!current) {
    packageStatusBarItem.hide();
    return;
  }
  packageStatusBarItem.text =
    `$(comline-mark) ${current.kind === 'package' ? '$(package)' : '$(gear)'} ${current.name}`;
  packageStatusBarItem.tooltip =
    `Currently active/selected:\n${subjectLabel(current)}\n${current.id}\n\n` +
    `Language server: ${serverStatusLine()}\n` +
    (serverStatus.location ? `${serverStatus.location}\n` : '') +
    `\nCLI: ${cliStatus.version ?? cliStatus.problem ?? 'checking'}\n` +
    (cliStatus.location ? `${cliStatus.location}\n` : '') +
    `\nClick to open menu`;
  packageStatusBarItem.show();
}

/** `comline-lsp 0.1.0 (core 14ce546)`, or why there is none. */
function serverStatusLine(): string {
  if (serverStatus.version) {
    return `comline-lsp ${displayVersion(serverStatus.version)}`;
  }
  return serverStatus.problem ?? (serverStatus.location ? 'starting' : 'not started');
}

async function showSubjectQuickPick(
  choices: Subject[],
  preselect: Subject | undefined
): Promise<Subject | undefined> {
  const items: SubjectQuickPickItem[] = choices.map((subject) => ({
    subject,
    label: subjectLabel(subject),
    description: subjectPath(subject),
    detail: subject.id,
  }));
  const quickPick = window.createQuickPick<SubjectQuickPickItem>();
  quickPick.title = 'Select Comline Package or User Config';
  quickPick.placeholder = 'What should CLI commands act on?';
  quickPick.matchOnDescription = true;
  quickPick.items = items;
  const preselected = items.find((item) => item.subject === preselect);
  if (preselected) {
    quickPick.activeItems = [preselected];
  }

  return new Promise<Subject | undefined>((resolve) => {
    quickPick.onDidAccept(() => {
      resolve(quickPick.selectedItems[0]?.subject);
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      quickPick.dispose();
      resolve(undefined);
    });
    quickPick.show();
  });
}

// VS Code has no public API for an extension to query the keybinding
// currently bound to a command — so this is a manual mirror of
// `contributes.keybindings` in package.json, kept in sync by hand. Empty
// today (no keybindings are declared); the status bar menu only shows a
// shortcut hint for an entry present here.
const COMMAND_KEYBINDING_LABELS: Record<string, string> = {};

const ACTION_LABELS: { id: ActionId; label: string }[] = [
  { id: 'build', label: 'Build' },
  { id: 'check', label: 'Check' },
  { id: 'generate', label: 'Generate' },
  { id: 'clean', label: 'Clean' },
];

interface StatusBarMenuItem extends QuickPickItem {
  /** Absent on "Change Active" and on separators. */
  run?: { id: ActionId; subject: Subject };
}

/** One section per package and user configuration, offering the actions it
 * takes scoped to just that one — lets a command run against another than the
 * active one without switching it — followed by "Change Active" last, since
 * it acts on the whole menu rather than one section. `named` puts each row's
 * section on the row as well, for when the separators don't show. */
function buildStatusBarMenuItems(named: boolean): StatusBarMenuItem[] {
  const labels = subjectLabels(subjects, subjectPath);
  const items: StatusBarMenuItem[] = [];

  for (const subject of subjects) {
    const section = labels.get(subject.id) ?? subjectLabel(subject);
    items.push({ label: section, kind: QuickPickItemKind.Separator });
    for (const { id, label } of ACTION_LABELS) {
      if (actionFor(subject, id)) {
        items.push({ label, description: named ? section : undefined, run: { id, subject } });
      }
    }
  }

  items.push(
    { label: 'Actions', kind: QuickPickItemKind.Separator },
    {
      label: 'Change Active',
      description: COMMAND_KEYBINDING_LABELS['comline.selectPackage'],
    }
  );

  return items;
}

/** Status-bar click entry point: a run-against-this-only section per package
 * and user configuration plus "Change Active", shown before anything actually
 * runs — the Command Palette's "Comline: Select Active Package or User
 * Config" skips straight to the picker instead, since its title already says
 * what it does. */
async function showPackageStatusBarMenu(): Promise<void> {
  await refreshSubjects();

  const quickPick = window.createQuickPick<StatusBarMenuItem>();
  quickPick.title = 'Comline';
  quickPick.matchOnDescription = true;
  quickPick.items = buildStatusBarMenuItems(false);
  // The editor drops the separators while there's a filter, which would leave
  // one "Generate" per section with nothing to tell them apart.
  let named = false;
  quickPick.onDidChangeValue((value) => {
    if (named !== (value !== '')) {
      named = !named;
      quickPick.items = buildStatusBarMenuItems(named);
    }
  });
  const picked = await new Promise<StatusBarMenuItem | undefined>((resolve) => {
    quickPick.onDidAccept(() => {
      resolve(quickPick.selectedItems[0]);
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      quickPick.dispose();
      resolve(undefined);
    });
    quickPick.show();
  });

  if (picked?.run) {
    await runCliCommand(picked.run.id, picked.run.subject);
  } else if (picked) {
    await selectSubject();
  }
}

const NOTHING_FOUND =
  'Comline: no Comline package (config.idp) or user config (comline.toml) found in this workspace.';

async function pickActiveSubject(
  choices: Subject[],
  preselect: Subject | undefined
): Promise<Subject | undefined> {
  const picked = await showSubjectQuickPick(choices, preselect);
  if (picked) {
    await extensionContext.workspaceState.update(SELECTED_KEY, picked.id);
    updatePackageStatusBarItem();
  }
  return picked;
}

/** Always force-opens the picker, bypassing the persisted/active-file shortcuts. */
async function selectSubject(): Promise<void> {
  await refreshSubjects();
  if (subjects.length < 2) {
    window.showInformationMessage(
      subjects.length === 0
        ? NOTHING_FOUND
        : `Comline: ${subjectLabel(subjects[0])} is the only one in this workspace — nothing to switch.`
    );
    return;
  }
  await pickActiveSubject(subjects, currentSubject());
}

/** Resolves what a CLI command should run against: the active one, or the
 * only one that takes the action, or the one picked. */
async function resolveSubject(id: ActionId): Promise<Subject | undefined> {
  await refreshSubjects();
  if (subjects.length === 0) {
    window.showErrorMessage(NOTHING_FOUND);
    return undefined;
  }
  const current = currentSubject();
  if (current) {
    return current;
  }
  const choices = subjects.filter((subject) => actionFor(subject, id));
  return choices.length === 1 ? choices[0] : pickActiveSubject(choices.length > 0 ? choices : subjects, undefined);
}

/** Where the language server or the CLI is and how to run it, from the
 * `comline.server.*` / `comline.cli.*` settings (see `resolve.ts`). A plan
 * that runs on the host through `flatpak-spawn` has been checked against the
 * host: the program is there, and the editor may talk to it. Never throws;
 * what went wrong is the `error` plan's message. */
async function resolveProgram(tool: Tool, context?: ExtensionContext): Promise<Plan> {
  const info = TOOLS[tool];
  const config = workspace.getConfiguration('comline');
  const section = tool === 'server' ? 'server' : 'cli';
  const mode = config.get<string>(`${section}.mode`, info.defaultMode);
  const customPath = config.get<string>(`${section}.customPath`, '');

  const effective = effectiveMode(tool, mode, customPath);
  if (effective.notice) {
    window.showWarningMessage(effective.notice);
  }
  const bundled = effective.mode === 'bundled' && context ? getBundledServerPath(context) : null;
  return verifyPlan(tool, planProgram({ tool, mode, customPath, bundled }, systemProbe()));
}

/** An action the active user configuration doesn't take (Build): says whose
 * it is, and offers to run it there when that package is in the workspace. */
async function offerItsPackage(id: ActionId, subject: Subject): Promise<void> {
  const generates = subject.kind === 'config' ? subject.generates : undefined;
  const owner =
    generates?.kind === 'directory'
      ? subjects.find((s) => s.kind === 'package' && s.dir === generates.dir)
      : undefined;
  const run = owner && `${ACTION_LABELS.find((action) => action.id === id)?.label} ${subjectLabel(owner)}`;
  const picked = await window.showErrorMessage(
    `Comline: ${subjectLabel(subject)} only says how code is generated; '${id}' is for the package itself` +
      (generates?.kind === 'directory' ? `, in ${generates.dir}.` : '.'),
    ...(run ? [run] : [])
  );
  if (owner && picked === run) {
    await runCliCommand(id, owner);
  }
}

/** Shows what `generation clean` would remove, and asks. The CLI removes an
 * output directory whole, so that can be more than generated code. */
async function confirmRemoval(plan: Exclude<Plan, { kind: 'error' }>, subject: Subject): Promise<boolean> {
  const launch = launchFor(
    plan,
    ['--plain', ...subjectArgs(subject), 'generation', 'clean', '--dry-run'],
    {},
    process.env
  );
  let removal: Removal;
  try {
    // The CLI reports on stderr.
    const { stdout, stderr } = await execFileAsync(launch.command, launch.args, {
      timeout: 30000,
      env: launch.env,
    });
    removal = readRemoval(`${stdout}\n${stderr}`);
  } catch (err) {
    const detail = (err as { stderr?: string }).stderr?.trim() || String(err);
    window.showErrorMessage(`Comline: couldn't list what Clean would remove, so nothing was removed. ${detail}`);
    return false;
  }
  if (!removal.any) {
    window.showInformationMessage(
      [`Comline: nothing to clean for ${subjectLabel(subject)}.`, ...removal.lines].join(' ')
    );
    return false;
  }
  const remove = 'Remove';
  const answer = await window.showWarningMessage(
    `Remove the generated code of ${subjectLabel(subject)}?`,
    {
      modal: true,
      detail:
        `In ${subject.dir}:\n${removal.lines.join('\n')}\n\n` +
        `A folder is removed with everything in it, including files Comline didn't generate.`,
    },
    remove
  );
  return answer === remove;
}

/** `target` runs against a specific package or user configuration without
 * touching the persisted active selection — used by the status bar menu's
 * per-section actions. Omit it to resolve the active one normally. */
async function runCliCommand(id: ActionId, target?: Subject): Promise<void> {
  if (!workspace.workspaceFolders?.length) {
    window.showErrorMessage('Comline: no workspace folder open.');
    return;
  }

  const subject = target ?? (await resolveSubject(id));
  if (!subject) {
    return;
  }
  const action = actionFor(subject, id);
  if (!action) {
    await offerItsPackage(id, subject);
    return;
  }

  // No `--plain`, plus CLICOLOR_FORCE: the CLI colors its output via
  // `anstream`, which auto-detects a real terminal and disables color
  // otherwise — a ProcessExecution-spawned task may not get a PTY, so
  // `CLICOLOR_FORCE` (which `anstream` explicitly honors, bypassing TTY
  // detection) guarantees color here the same as typing the command by hand.
  const plan = await resolveProgram('cli');
  if (plan.kind === 'error') {
    window.showErrorMessage(plan.message);
    return;
  }
  if (action.confirmRemoval && !(await confirmRemoval(plan, subject))) {
    return;
  }

  const name = action.subcommand.join(' ');
  const exitCode = await runCliTask(plan, subject, action.subcommand);
  if (exitCode !== 0) {
    window.showErrorMessage(`Comline: ${name} failed (exit ${exitCode}). See the terminal for details.`);
    return;
  }
  window.showInformationMessage(`Comline: ${action.label} succeeded.`);
}

/** Runs one CLI subcommand as a task in the shared terminal panel and
 * resolves with its exit code once it ends. */
async function runCliTask(
  plan: Exclude<Plan, { kind: 'error' }>,
  subject: Subject,
  subcommand: string[]
): Promise<number | undefined> {
  const name = subcommand.join(' ');
  // eslint-disable-next-line @typescript-eslint/naming-convention
  const launch = launchFor(plan, [...subjectArgs(subject), ...subcommand], { CLICOLOR_FORCE: '1' }, process.env);
  const task = new Task(
    { type: 'comline', subcommand: name },
    TaskScope.Workspace,
    `Comline: ${name} (${subject.name})`,
    'comline',
    new ProcessExecution(launch.command, launch.args, launch.env ? { env: launch.env } : {})
  );
  task.presentationOptions = {
    reveal: TaskRevealKind.Always,
    panel: TaskPanelKind.Shared,
  };

  // Subscribed before the task starts, so a fast exit isn't missed.
  let execution: TaskExecution | undefined;
  const ended: { execution: TaskExecution; exitCode: number | undefined }[] = [];
  return new Promise((resolve) => {
    const disposable = tasks.onDidEndTaskProcess((e) => {
      if (execution === undefined) {
        ended.push(e);
      } else if (e.execution === execution) {
        disposable.dispose();
        resolve(e.exitCode);
      }
    });
    void tasks.executeTask(task).then((started) => {
      execution = started;
      const early = ended.find((e) => e.execution === started);
      if (early) {
        disposable.dispose();
        resolve(early.exitCode);
      }
    });
  });
}

class LanguagesCompletionProvider {
  async provideCompletionItems(doc: TextDocument, pos: Position): Promise<CompletionItem[]> {
    const clean = stripNonCode(doc.getText());
    const offset = doc.offsetAt(pos);
    const path = keyPathAt(clean, offset);
    const resolved = resolveSchemaAtPath(path);
    if (!resolved) {
      return [];
    }

    const [start, end] = tokenRangeAround(doc.getText(), offset);
    const range = new Range(doc.positionAt(start), doc.positionAt(end));

    if ('isRegistry' in resolved) {
      await ensureTargetsLoaded();
      if (targetsState.status !== 'ready') {
        return [];
      }
      return [...targetsState.targets.values()].map((t) => {
        const label = `${t.name}#${t.version}`;
        const item = new CompletionItem(label, CompletionItemKind.EnumMember);
        item.insertText = label; // the whole opaque token — the grammar never splits it
        item.range = range;
        item.detail = t.versions || 'comline generation target';
        item.documentation = new MarkdownString(
          'Its generator is installed (`comline component list`). The version is a minimum: any later ' +
            'one the generator handles works too. Write `{}` for the value — no options here; ' +
            'per-target config lives in `comline.toml`.'
        );
        return item;
      });
    }

    return resolved.fields.map((field) => {
      const item = new CompletionItem(field.key, CompletionItemKind.Field);
      item.insertText = field.key;
      item.range = range;
      item.detail = `${idpValueKindLabel(field.value)}${field.required ? ' (required)' : ''}`;
      item.documentation = new MarkdownString(field.description);
      return item;
    });
  }
}

/** One `key: type  // summary` line per field, column-aligned, as plain text
 * meant for a `comline-package`-tagged code block — real tokens (identifiers,
 * `//` comments) the grammar actually colors, not markdown bold/backticks. */
function renderFieldsBlock(fields: IdpFieldSchema[]): string {
  const lines = fields.map((f) => ({
    keyType: `${f.key}: ${idpValueKindLabel(f.value)}`,
    summary: f.required ? `required. ${f.summary}` : f.summary,
  }));
  const width = Math.max(...lines.map((l) => l.keyType.length));
  return lines.map((l) => `${l.keyType.padEnd(width)}  // ${l.summary}`).join('\n');
}

/** `key: type` colored via the `comline-package` grammar (a real fenced code
 * block, not markdown bold/backticks — those never get syntax tokenization),
 * a separator, the full description, then (for a `dictionary`/`map` field) a
 * "Fields" section — another colored block, one short `summary` per line
 * rather than each sub-field's full `description`, which reads better in a
 * packed list; hovering that sub-field directly shows its full description. */
function renderFieldHover(field: IdpFieldSchema): MarkdownString {
  const md = new MarkdownString();
  md.appendCodeblock(`${field.key}: ${idpValueKindLabel(field.value)}`, 'comline-package');
  md.appendMarkdown('---\n\n');
  md.appendMarkdown(`${field.description}\n`);

  const fields = dictionaryFieldsOf(field.value);
  const entry = mapEntryOf(field.value);
  const entryFields = entry ? dictionaryFieldsOf(entry.value) : undefined;
  if (fields && fields.length > 0) {
    md.appendMarkdown('\n---\n\n#### Fields\n\n');
    md.appendCodeblock(renderFieldsBlock(fields), 'comline-package');
  } else if (entry && entryFields && entryFields.length > 0) {
    md.appendMarkdown(`\n---\n\n#### Each entry (${entry.key})\n\n`);
    md.appendMarkdown(`${entry.description}\n\n`);
    md.appendCodeblock(renderFieldsBlock(entryFields), 'comline-package');
  }

  return md;
}

class LanguagesHoverProvider {
  provideHover(doc: TextDocument, pos: Position): Hover | undefined {
    const text = doc.getText();
    const clean = stripNonCode(text);
    const offset = doc.offsetAt(pos);
    const [start, end] = tokenRangeAround(text, offset);
    if (start === end) {
      return undefined;
    }
    const word = text.slice(start, end);
    const range = new Range(doc.positionAt(start), doc.positionAt(end));
    const path = keyPathAt(clean, offset);

    // A code_generation.languages entry (`name#version`) is the language
    // server's hover: what its generator supports at that version.
    const field = resolveFieldByPathAndWord(path, word);
    return field ? new Hover(renderFieldHover(field), range) : undefined;
  }
}

function getBundledServerPath(context: ExtensionContext): string | null {
  const platform = process.platform;
  const arch = process.arch;
  let binaryName = 'comline-lsp';

  if (platform === 'win32') {
    binaryName = 'comline-lsp.exe';
  }

  // Multi-platform structure for production releases
  // Try platform-specific subdirectory first (e.g., bin/linux-x64/comline-lsp)
  const platformDir = getPlatformIdentifier(platform, arch);
  const platformSpecificPath = context.asAbsolutePath(
    path.join('bin', platformDir, binaryName)
  );

  if (fs.existsSync(platformSpecificPath)) {
    ensureExecutable(platformSpecificPath, platform);
    return platformSpecificPath;
  }

  // Fallback to single binary in bin/ for development (e.g., bin/comline-lsp)
  const simplePath = context.asAbsolutePath(path.join('bin', binaryName));

  if (fs.existsSync(simplePath)) {
    ensureExecutable(simplePath, platform);
    return simplePath;
  }

  window.showWarningMessage(
    `Bundled Comline Language Server not found. Searched:\n- ${platformSpecificPath}\n- ${simplePath}\n\nPlease ensure the binary is available or configure a custom path.`
  );

  return null;
}

function getPlatformIdentifier(platform: string, arch: string): string {
  // Map Node.js platform/arch to VSCode platform identifiers
  if (platform === 'win32') {
    return arch === 'x64' ? 'win32-x64' : `win32-${arch}`;
  } else if (platform === 'darwin') {
    return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  } else if (platform === 'linux') {
    return arch === 'x64' ? 'linux-x64' : `linux-${arch}`;
  }
  return `${platform}-${arch}`;
}

function ensureExecutable(filePath: string, platform: string): void {
  if (platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch (error) {
      console.error('Failed to set executable permissions:', error);
    }
  }
}
