// Run with `yarn test` (node's built-in runner, on the compiled output).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inLanguages, keyPathAt, stripNonCode, tokenRangeAround } from './idpText';

/** `source` without its `|`, and where that was. */
const atBar = (source: string): [string, number] => {
  const offset = source.indexOf('|');
  return [source.slice(0, offset) + source.slice(offset + 1), offset];
};

const pathAtBar = (source: string): string[] => {
  const [text, offset] = atBar(source);
  return keyPathAt(stripNonCode(text), offset);
};

test('the cursor’s path is found in text', () => {
  assert.deepEqual(pathAtBar('wire = { handshake = { name = "comline.handshake@2" | } }'), ['wire', 'handshake']);
  assert.deepEqual(pathAtBar('dependencies = { a = { | } }'), ['dependencies', 'a']);
  assert.deepEqual(pathAtBar('/* wire = { */ id = "x"\nwire = { | }'), ['wire']);
  assert.deepEqual(pathAtBar('id = "{" |'), []);
});

test('languages are named only directly inside code_generation.languages', () => {
  assert.ok(inLanguages(...atBar('code_generation = { languages = { ru| } }')));
  assert.ok(inLanguages(...atBar('code_generation = { languages = { rust#1.85.0 = {} | } }')));
  for (const elsewhere of [
    'code_generation = { | }',
    'code_generation = { languages = { rust#1.85.0 = { | } } }',
    'languages = { | }',
    '|',
  ]) {
    assert.ok(!inLanguages(...atBar(elsewhere)), elsewhere);
  }
});

test('a target is one token', () => {
  const [text, offset] = atBar('{ rust#1.8|5.0 = {} }');
  assert.equal(text.slice(...tokenRangeAround(text, offset)), 'rust#1.85.0');
});
