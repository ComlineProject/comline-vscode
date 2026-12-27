// What the CLI commands run against: a package, or a user configuration.
//
// A package is a directory with a `config.idp`. A user configuration is a
// `comline.toml` that names the package it generates (`package = "../api"`)
// and lives in the tree of whoever uses that package; `--config` also takes
// one by another name, `comline.<variant>.toml`, so a directory can hold
// several. A package's own `comline.toml` is neither: it is the settings the
// package's own commands already read.
//
// Pure on purpose, like `resolve.ts`: files are read through the `ReadFile`
// it is handed, so `subject.test.ts` can run it under `node --test`.

import * as path from 'path';
import { parse } from 'smol-toml';

export interface Package {
  kind: 'package';
  /** What the active selection is stored as: its directory. */
  id: string;
  dir: string;
  name: string;
}

export interface UserConfig {
  kind: 'config';
  /** What the active selection is stored as: the file. */
  id: string;
  file: string;
  dir: string;
  name: string;
  generates: Generates;
}

export type Subject = Package | UserConfig;

/** The package a user configuration names, as far as it can be read here.
 * What it says is for display: the CLI resolves the file on its own. */
export type Generates =
  | { kind: 'directory'; dir: string; name: string }
  /** Fetched by the CLI into its cache, so its `config.idp` isn't at hand:
   * named after the repository. */
  | { kind: 'git'; uri: string; name: string }
  /** The directory it names has no `config.idp`. */
  | { kind: 'missing'; dir: string }
  /** The file isn't TOML (yet), or its `package` isn't one of the forms. */
  | { kind: 'unreadable' };

/** A file's text, or undefined when it can't be read. */
export type ReadFile = (file: string) => string | undefined;

const OWN_FILE = 'comline.toml';

// -- Reading ------------------------------------------------------------

/** The `congregation` name a package's `config.idp` gives, or its directory's
 * name. Undefined when there is no `config.idp`. */
function packageName(dir: string, read: ReadFile): string | undefined {
  const manifest = read(path.join(dir, 'config.idp'));
  if (manifest === undefined) {
    return undefined;
  }
  return /\bcongregation\s+([a-zA-Z_][a-zA-Z0-9_]*)/.exec(manifest)?.[1] ?? path.basename(dir);
}

export function readPackage(dir: string, read: ReadFile): Package {
  return { kind: 'package', id: dir, dir, name: packageName(dir, read) ?? path.basename(dir) };
}

/** `https://github.com/acme/api.git` → `api`. */
function repositoryName(uri: string): string {
  const last = uri.replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? '';
  return last.replace(/\.git$/, '') || uri;
}

/** A user configuration has no name of its own: `comline.toml` goes by its
 * directory, `comline.<variant>.toml` by its variant. */
function configName(file: string): string {
  const variant = /^comline\.(.+)\.toml$/.exec(path.basename(file))?.[1];
  return variant ?? path.basename(path.dirname(file));
}

/** The package `text`, a `comline.toml` in `dir`, names: `package = "<dir>"`,
 * `{ path }` or `{ git, commit }`; its own directory when it names none. */
function readGenerates(text: string, dir: string, read: ReadFile): Generates {
  let named: unknown;
  try {
    named = parse(text).package;
  } catch {
    return { kind: 'unreadable' };
  }
  const table = typeof named === 'object' && named !== null ? (named as Record<string, unknown>) : undefined;
  if (typeof table?.git === 'string') {
    return { kind: 'git', uri: table.git, name: repositoryName(table.git) };
  }
  const written = named === undefined ? '.' : table ? table.path : named;
  if (typeof written !== 'string') {
    return { kind: 'unreadable' };
  }
  const packageDir = path.resolve(dir, written);
  const name = packageName(packageDir, read);
  return name === undefined
    ? { kind: 'missing', dir: packageDir }
    : { kind: 'directory', dir: packageDir, name };
}

/** The user configuration in `file`, or undefined for a package's own
 * `comline.toml`, which that package's commands already read. */
export function readUserConfig(file: string, read: ReadFile): UserConfig | undefined {
  const dir = path.dirname(file);
  const text = read(file);
  const generates: Generates = text === undefined ? { kind: 'unreadable' } : readGenerates(text, dir, read);
  if (path.basename(file) === OWN_FILE) {
    // One that can't be read in a package's directory is taken for the
    // package's own: it is while it's being edited, far more often than not.
    const own =
      (generates.kind === 'directory' && generates.dir === dir) ||
      (generates.kind === 'unreadable' && read(path.join(dir, 'config.idp')) !== undefined);
    if (own) {
      return undefined;
    }
  }
  return { kind: 'config', id: file, file, dir, name: configName(file), generates };
}

/** Every package and user configuration in the files found, each package
 * followed by the configurations that generate it, then the configurations
 * whose package isn't among them (outside the workspace, in git, missing). */
export function readSubjects(manifests: string[], tomls: string[], read: ReadFile): Subject[] {
  const sorted = (files: string[]): string[] => [...new Set(files)].sort();
  const packages = sorted(manifests.map((file) => path.dirname(file))).map((dir) => readPackage(dir, read));
  const configs = sorted(tomls)
    .map((file) => readUserConfig(file, read))
    .filter((config): config is UserConfig => config !== undefined);

  const packageOf = (config: UserConfig): Package | undefined =>
    packages.find((p) => config.generates.kind === 'directory' && config.generates.dir === p.dir);
  return [
    ...packages.flatMap((p) => [p, ...configs.filter((config) => packageOf(config) === p)]),
    ...configs.filter((config) => packageOf(config) === undefined),
  ];
}

// -- Showing ------------------------------------------------------------

/** `test (package)`, `client (user config - package test)`. */
export function subjectLabel(subject: Subject): string {
  if (subject.kind === 'package') {
    return `${subject.name} (package)`;
  }
  switch (subject.generates.kind) {
    case 'directory':
    case 'git':
      return `${subject.name} (user config - package ${subject.generates.name})`;
    case 'missing':
      return `${subject.name} (user config - package not found)`;
    case 'unreadable':
      return `${subject.name} (user config - can't be read)`;
  }
}

/** Each subject's label by id; the ones that would read the same are told
 * apart by `where` (a path, as the caller shows paths). */
export function subjectLabels(subjects: Subject[], where: (subject: Subject) => string): Map<string, string> {
  const count = new Map<string, number>();
  for (const subject of subjects) {
    const label = subjectLabel(subject);
    count.set(label, (count.get(label) ?? 0) + 1);
  }
  return new Map(
    subjects.map((subject) => {
      const label = subjectLabel(subject);
      return [subject.id, (count.get(label) ?? 0) > 1 ? `${label} in ${where(subject)}` : label];
    })
  );
}

// -- Finding the one a file belongs to ----------------------------------

/** `path.relative`-based containment check: a raw `startsWith` on the path
 * strings would wrongly match `packages/foo2` against `packages/foo`. */
function isUnder(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** The subject `file` belongs to: the nearest one above it, as the CLI finds
 * the one to run from a directory. It never finds a `comline.<variant>.toml`
 * that way, so one of those has only itself. In a directory that is both, the
 * package has the files. */
export function subjectOfFile(subjects: Subject[], file: string): Subject | undefined {
  const itself = subjects.find((subject) => subject.id === file);
  if (itself) {
    return itself;
  }
  return subjects
    .filter((s) => (s.kind === 'package' || path.basename(s.file) === OWN_FILE) && isUnder(s.dir, file))
    .sort((a, b) => b.dir.length - a.dir.length || (a.kind === 'package' ? -1 : 1))[0];
}

// -- Running ------------------------------------------------------------

export type ActionId = 'build' | 'check' | 'generate' | 'clean';

/** A CLI action: the subcommand it runs. */
export interface CliAction {
  label: string;
  subcommand: string[];
  /** Show what it would remove, and ask, before running it. */
  confirmRemoval?: boolean;
}

// `comline generation` only writes, so files of a renamed or removed schema,
// target or layout stay until Clean. Generate doesn't clean first, and Clean
// asks, because `generation clean` removes a target's output directory whole:
// with `out = "src"` that's a package's schemas, or an application's own code
// (cli#258).
const GENERATE: CliAction = { label: 'generation', subcommand: ['generation'] };
const CLEAN: CliAction = {
  label: 'generation clean',
  subcommand: ['generation', 'clean'],
  confirmRemoval: true,
};

const PACKAGE_ACTIONS: Record<ActionId, CliAction> = {
  build: { label: 'build', subcommand: ['package', 'build'] },
  check: { label: 'check', subcommand: ['package', 'check'] },
  generate: GENERATE,
  clean: CLEAN,
};

const CONFIG_ACTIONS: Partial<Record<ActionId, CliAction>> = {
  check: { label: 'config check', subcommand: ['config', 'check'] },
  generate: GENERATE,
  clean: CLEAN,
};

/** What an action runs for a subject. Undefined for Build on a user
 * configuration: building records a version in the package's history, which
 * is its author's to do, and the CLI refuses it. */
export function actionFor(subject: Subject, id: ActionId): CliAction | undefined {
  return subject.kind === 'package' ? PACKAGE_ACTIONS[id] : CONFIG_ACTIONS[id];
}

/** The CLI arguments that point it at a subject. */
export function subjectArgs(subject: Subject): string[] {
  return subject.kind === 'package' ? ['--path', subject.dir] : ['--config', subject.file];
}

/** What `comline --plain generation clean --dry-run` reports. */
export interface Removal {
  /** Whether it would remove anything. */
  any: boolean;
  /** Its lines as they are, without the ones around them: what would go, or
   * why nothing would, when it says. */
  lines: string[];
}

/** Reads that dry run, for the question asked before Clean. A line this
 * doesn't know is kept, not dropped. */
export function readRemoval(dryRun: string, limit = 15): Removal {
  const all = dryRun
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const lines = all.filter((line) => !/^(Cleaning\b|Dry run complete\b|Nothing to clean$)/.test(line));
  return {
    any: lines.length > 0 && !all.includes('Nothing to clean'),
    lines: lines.length > limit ? [...lines.slice(0, limit), `and ${lines.length - limit} more`] : lines,
  };
}
