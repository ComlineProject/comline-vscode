// Where the cursor is in a `config.idp`, by scanning its text: `//` and `/* */`
// comments and strings are blanked, then braces are counted.
//
// Only for `code_generation.languages`, whose names the extension completes from
// the CLI (`comline targets`). Every other key and value of a `config.idp` is the
// language server's, which gets them from core.

/**
 * Blanks `//` line comments, `/* *\/` block comments, and `"..."` string
 * contents to spaces — preserving length, offsets, and newlines — so brace
 * counting and key search downstream never trip over a `{`, `}`, or `#`
 * that only appears inside non-code text.
 */
export function stripNonCode(text: string): string {
  const out: string[] = new Array(text.length);
  type State = 'normal' | 'lineComment' | 'blockComment' | 'string';
  let state: State = 'normal';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const next = i + 1 < text.length ? text[i + 1] : '';

    if (state === 'normal') {
      if (ch === '/' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        state = 'lineComment';
        i += 2;
      } else if (ch === '/' && next === '*') {
        out[i] = ' ';
        out[i + 1] = ' ';
        state = 'blockComment';
        i += 2;
      } else if (ch === '"') {
        out[i] = ' ';
        state = 'string';
        i += 1;
      } else {
        out[i] = ch;
        i += 1;
      }
      continue;
    }

    if (state === 'lineComment') {
      if (ch === '\n') {
        out[i] = '\n';
        state = 'normal';
      } else {
        out[i] = ' ';
      }
      i += 1;
      continue;
    }

    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        state = 'normal';
        i += 2;
      } else {
        out[i] = ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    // state === 'string'
    if (ch === '\\' && i + 1 < text.length) {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
    } else if (ch === '"') {
      out[i] = ' ';
      state = 'normal';
      i += 1;
    } else {
      out[i] = ch === '\n' ? '\n' : ' ';
      i += 1;
    }
  }

  return out.join('');
}

interface ScannedBlock {
  path: string[];
  start: number; // index right after the opening '{'
  end: number; // index of the matching '}'
}

/** The key immediately before `braceIndex` — i.e. the `key` in `key = {` —
 * by walking backward over whitespace, `=`, whitespace, then the key's own
 * characters. Every `{` in `.idp` is grammatically a `Dictionary` value, and
 * every `Dictionary` value is grammatically preceded by exactly this shape
 * (the root `congregation <name>` itself uses no braces), so this is a sound
 * assumption for this grammar specifically — not a general-purpose parser. */
function keyBeforeBrace(cleanText: string, braceIndex: number): string | undefined {
  let j = braceIndex - 1;
  while (j >= 0 && /\s/.test(cleanText[j])) {
    j--;
  }
  if (cleanText[j] !== '=') {
    return undefined;
  }
  j--;
  while (j >= 0 && /\s/.test(cleanText[j])) {
    j--;
  }
  const end = j + 1;
  while (j >= 0 && /[a-zA-Z0-9_:.#@]/.test(cleanText[j])) {
    j--;
  }
  const start = j + 1;
  return start < end ? cleanText.slice(start, end) : undefined;
}

/** Every `{...}` block in the document, each tagged with its full key-path
 * (e.g. `['code_generation', 'languages']`), via a single brace-tracking
 * pass. */
function scanBlocks(cleanText: string): ScannedBlock[] {
  const blocks: ScannedBlock[] = [];
  const stack: { key: string; start: number }[] = [];

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (ch === '{') {
      stack.push({ key: keyBeforeBrace(cleanText, i) ?? '', start: i + 1 });
    } else if (ch === '}') {
      const top = stack.pop();
      if (top) {
        blocks.push({
          path: [...stack.map((s) => s.key), top.key],
          start: top.start,
          end: i,
        });
      }
    }
  }

  return blocks;
}

/** The key-path of whichever block contains `offset`, deepest first — `[]`
 * at the top level (outside every block). */
export function keyPathAt(cleanText: string, offset: number): string[] {
  let best: ScannedBlock | undefined;
  for (const block of scanBlocks(cleanText)) {
    if (offset >= block.start && offset <= block.end) {
      if (!best || block.path.length > best.path.length) {
        best = block;
      }
    }
  }
  return best ? best.path : [];
}

/** Manual token-range scan (`[A-Za-z0-9_:.#]`) around an offset — `#` isn't
 * a word character per `language-configuration.idp.json`'s default
 * `wordPattern`, so VS Code's own word-range lookup would only replace half
 * of a `name#version` token. */
export function tokenRangeAround(text: string, offset: number): [number, number] {
  const isTokenChar = (ch: string): boolean => /[A-Za-z0-9_:.#]/.test(ch);
  let start = offset;
  while (start > 0 && isTokenChar(text[start - 1])) {
    start--;
  }
  let end = offset;
  while (end < text.length && isTokenChar(text[end])) {
    end++;
  }
  return [start, end];
}

/** Whether `offset` is where a language is named: directly inside
 * `code_generation.languages`. */
export function inLanguages(text: string, offset: number): boolean {
  return keyPathAt(stripNonCode(text), offset).join('.') === 'code_generation.languages';
}
