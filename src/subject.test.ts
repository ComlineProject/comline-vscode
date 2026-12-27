// Run with `yarn test` (node's built-in runner, on the compiled output).

/* eslint-disable @typescript-eslint/naming-convention -- the keys are file paths */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';
import {
  ActionId,
  ReadFile,
  Subject,
  UserConfig,
  actionFor,
  readRemoval,
  readSubjects,
  readUserConfig,
  subjectArgs,
  subjectLabel,
  subjectLabels,
  subjectOfFile,
} from './subject';

/** An absolute path on the platform the tests run on. */
const at = (file: string): string => path.resolve('/w', file);

/** Reads from `files`, keyed by path under the workspace. */
function reader(files: Record<string, string>): ReadFile {
  const all = new Map(Object.entries(files).map(([file, text]) => [at(file), text]));
  return (file) => all.get(file);
}

/** What the extension finds in a workspace holding `files`. */
function subjectsIn(files: Record<string, string>, outside: Record<string, string> = {}): Subject[] {
  const names = Object.keys(files);
  return readSubjects(
    names.filter((file) => path.basename(file) === 'config.idp').map(at),
    names.filter((file) => /^comline\.(.+\.)?toml$/.test(path.basename(file))).map(at),
    reader({ ...files, ...outside })
  );
}

const labels = (subjects: Subject[]): string[] => subjects.map(subjectLabel);

function config(files: Record<string, string>, file: string): UserConfig {
  const found = readUserConfig(at(file), reader(files));
  assert.ok(found, `${file} is a user configuration`);
  return found;
}

test('a package is named by its congregation, or its directory without one', () => {
  assert.deepEqual(labels(subjectsIn({ 'a/config.idp': 'congregation test\n', 'b/config.idp': '' })), [
    'test (package)',
    'b (package)',
  ]);
});

test('a user config names its package in each form comline.toml takes', () => {
  const api = { 'api/config.idp': 'congregation test\n' };
  for (const written of [
    'package = "../api"',
    "package = '../api/' # the API",
    'package = { path = "../api" }',
    'package.path = "../api"',
    '[package]\npath = "../api"',
    '[generate]\nout = "x"\n\n[package]\npath = "../api"',
  ]) {
    const found = config({ ...api, 'client/comline.toml': written }, 'client/comline.toml');
    assert.equal(subjectLabel(found), 'client (user config - package test)', written);
    assert.deepEqual(found.generates, { kind: 'directory', dir: at('api'), name: 'test' }, written);
  }
});

test('a package key in another table, a string or a comment is not the package', () => {
  const text =
    '# package = "../no"\n[generate]\n[[generate.target]]\nlanguage = "rust"\n' +
    '[generate.target.dependency.shared]\npackage = "../no"\n';
  assert.deepEqual(config({ 'client/comline.toml': text }, 'client/comline.toml').generates, {
    kind: 'missing',
    dir: at('client'),
  });
});

test('a package in a git repository goes by the repository', () => {
  for (const uri of [
    'https://github.com/acme/api',
    'https://github.com/acme/api.git',
    'https://github.com/acme/api/',
    'git@github.com:acme/api.git',
    'git@host:api',
  ]) {
    const text = `package = { git = "${uri}", commit = "4f2c9e1" }`;
    const found = config({ 'client/comline.toml': text }, 'client/comline.toml');
    assert.equal(subjectLabel(found), 'client (user config - package api)', uri);
  }
});

test("a package's own comline.toml is not a user config", () => {
  const manifest = { 'api/config.idp': 'congregation test\n' };
  for (const text of ['', '# [generate]\n', '[generate]\nout = "x"\n', 'package = "."', 'package = "../api"', 'out = ']) {
    assert.deepEqual(
      labels(subjectsIn({ ...manifest, 'api/comline.toml': text })),
      ['test (package)'],
      JSON.stringify(text)
    );
  }
});

test("one in a package's directory by another name, or for another package, is", () => {
  assert.deepEqual(
    labels(
      subjectsIn({
        'api/config.idp': 'congregation test\n',
        'api/comline.async.toml': '[generate]\nasync = true\n',
        'other/config.idp': 'congregation other\n',
        'other/comline.toml': 'package = "../api"\n',
      })
    ),
    [
      'test (package)',
      'async (user config - package test)',
      'other (user config - package test)',
      'other (package)',
    ]
  );
});

test('a user config that names no package here, or is being edited, is still listed', () => {
  const files = {
    'gone/comline.toml': 'package = "../nowhere"\n',
    'typing/comline.toml': 'package = "../a\n',
    'wrong/comline.toml': 'package = 3\n',
    'empty/comline.toml': 'package = {}\n',
  };
  assert.deepEqual(labels(subjectsIn(files)), [
    "empty (user config - can't be read)",
    'gone (user config - package not found)',
    "typing (user config - can't be read)",
    "wrong (user config - can't be read)",
  ]);
});

test('user configs follow their package, then the ones whose package is elsewhere', () => {
  const files = {
    'a-client/comline.toml': 'package = "../z-api"\n',
    'b-client/comline.toml': 'package = "../../outside"\n',
    'c/config.idp': 'congregation c\n',
    'ci/comline.server.toml': 'package = "../z-api"\n',
    'z-api/config.idp': 'congregation api\n',
  };
  const found = subjectsIn(files, { '../outside/config.idp': 'congregation far\n' });
  assert.deepEqual(labels(found), [
    'c (package)',
    'api (package)',
    'a-client (user config - package api)',
    'server (user config - package api)',
    'b-client (user config - package far)',
  ]);
});

test('a file found twice (nested workspace folders) is listed once', () => {
  const read = reader({ 'api/config.idp': '', 'client/comline.toml': 'package = "../api"' });
  const manifest = at('api/config.idp');
  const toml = at('client/comline.toml');
  assert.equal(readSubjects([manifest, manifest], [toml, toml], read).length, 2);
});

test('labels that read the same say where each one is', () => {
  const found = subjectsIn({
    'api/config.idp': 'congregation api\n',
    'x/client/comline.toml': 'package = "../../api"',
    'y/client/comline.toml': 'package = "../../api"',
  });
  const shown = subjectLabels(found, (subject) => path.basename(path.dirname(subject.kind === 'config' ? subject.dir : subject.id)));
  assert.deepEqual(
    [...shown.values()],
    ['api (package)', 'client (user config - package api) in x', 'client (user config - package api) in y']
  );
});

test('a file belongs to the nearest package or comline.toml above it', () => {
  const found = subjectsIn({
    'comline.toml': 'package = "api"',
    'api/config.idp': 'congregation api\n',
    'api/comline.async.toml': '',
    'api/client/comline.toml': 'package = ".."',
    'ci/comline.server.toml': 'package = "../api"',
  });
  const owner = (file: string): string | undefined => {
    const subject = subjectOfFile(found, at(file));
    return subject && path.relative(at('.'), subject.id);
  };
  assert.equal(owner('api/src/main.ids'), 'api');
  assert.equal(owner('api/config.idp'), 'api');
  assert.equal(owner('api/client/src/main.rs'), path.join('api', 'client', 'comline.toml'));
  assert.equal(owner('api2/main.rs'), 'comline.toml');
  // A file by another name is only ever run by naming it.
  assert.equal(owner('api/comline.async.toml'), path.join('api', 'comline.async.toml'));
  assert.equal(owner('ci/comline.server.toml'), path.join('ci', 'comline.server.toml'));
  assert.equal(owner('ci/run.sh'), 'comline.toml');
  assert.equal(owner('../elsewhere.rs'), undefined);
});

test('in a directory that is a package and configures another, files are the package\'s', () => {
  const found = subjectsIn({
    'api/config.idp': 'congregation api\n',
    'both/config.idp': 'congregation both\n',
    'both/comline.toml': 'package = "../api"',
  });
  assert.equal(subjectOfFile(found, at('both/src/a.ids'))?.kind, 'package');
  assert.equal(subjectOfFile(found, at('both/comline.toml'))?.kind, 'config');
});

test('what each action runs', () => {
  const [api, client] = subjectsIn({ 'api/config.idp': '', 'client/comline.toml': 'package = "../api"' });
  const runs = (subject: Subject, id: ActionId): string | undefined => actionFor(subject, id)?.subcommand.join(' ');

  assert.equal(runs(api, 'build'), 'package build');
  assert.equal(runs(api, 'check'), 'package check');
  assert.equal(runs(client, 'build'), undefined);
  assert.equal(runs(client, 'check'), 'config check');

  // `generation clean` can remove more than generated code (cli#258): only
  // Clean runs it, and it asks.
  for (const subject of [api, client]) {
    assert.equal(runs(subject, 'generate'), 'generation');
    assert.equal(runs(subject, 'clean'), 'generation clean');
    assert.equal(actionFor(subject, 'clean')?.confirmRemoval, true);
  }

  // The CLI takes one or the other, never both.
  assert.deepEqual(subjectArgs(api), ['--path', at('api')]);
  assert.deepEqual(subjectArgs(client), ['--config', at('client/comline.toml')]);
});

test('what Clean would remove, from the dry run', () => {
  assert.deepEqual(
    readRemoval('\nCleaning (in client/)\n  would remove src/generated\nDry run complete — nothing was deleted\n'),
    { any: true, lines: ['would remove src/generated'] }
  );
  assert.deepEqual(readRemoval('Cleaning (in client/)\nNothing to clean\n'), { any: false, lines: [] });
  assert.deepEqual(readRemoval(''), { any: false, lines: [] });
  // Nothing, and why.
  assert.deepEqual(
    readRemoval('Cleaning (in c/)\nskipping generated-file cleanup: package does not compile\nNothing to clean\n'),
    { any: false, lines: ['skipping generated-file cleanup: package does not compile'] }
  );
  // Worded in a way this doesn't know: shown, not taken for nothing.
  assert.deepEqual(readRemoval('Cleaning\nremoves src\n'), { any: true, lines: ['removes src'] });

  const many = Array.from({ length: 20 }, (_, i) => `  would remove f${i}.rs`).join('\n');
  const { lines } = readRemoval(`Cleaning\n${many}\nDry run complete`);
  assert.equal(lines.length, 16);
  assert.equal(lines[15], 'and 5 more');
});
