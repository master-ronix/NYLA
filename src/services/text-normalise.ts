/**
 * Turning what a member typed into what they meant.
 *
 * Three evasions matter and all three are cheap to defeat: Unicode look-alikes (enclosed letters and
 * regional indicators used as letters), repeated letters, and separators between letters. The original bot
 * did all three; this keeps the useful parts and drops the parts that only worked by accident.
 */

/** Enclosed alphanumerics 🅰–🆉 and regional indicators 🇦–🇿 used as letters. */
const FOLDED: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (let i = 0; i < 26; i += 1) {
    map.set(String.fromCodePoint(0x1f1e6 + i), String.fromCharCode(97 + i)); // regional indicators
    map.set(String.fromCodePoint(0x1f170 + i), String.fromCharCode(97 + i)); // enclosed alphanumerics
  }
  return map;
})();

/**
 * Look-alikes from other scripts and the small-cap block (2026-12-29).
 *
 * "gаmble" with a Cyrillic а, or "ɢᴀᴍʙʟᴇ" in small caps, is a different word to a codepoint compare and
 * the same word to a reader. NFKD already folds the fullwidth and mathematical forms; these blocks have
 * no compatibility decomposition, so they are mapped here.
 */
const CONFUSABLES: ReadonlyMap<string, string> = new Map<string, string>([
  // Cyrillic
  ['а', 'a'], ['в', 'b'], ['е', 'e'], ['к', 'k'], ['м', 'm'], ['н', 'h'], ['о', 'o'], ['р', 'p'],
  ['с', 'c'], ['т', 't'], ['у', 'y'], ['х', 'x'], ['і', 'i'], ['ј', 'j'], ['ѕ', 's'], ['ԁ', 'd'],
  ['ӏ', 'l'], ['ɡ', 'g'],
  // Greek
  ['α', 'a'], ['β', 'b'], ['ε', 'e'], ['η', 'n'], ['ι', 'i'], ['κ', 'k'], ['ν', 'v'], ['ο', 'o'],
  ['ρ', 'p'], ['τ', 't'], ['υ', 'u'], ['χ', 'x'],
  // small caps
  ['ᴀ', 'a'], ['ʙ', 'b'], ['ᴄ', 'c'], ['ᴅ', 'd'], ['ᴇ', 'e'], ['ꜰ', 'f'], ['ɢ', 'g'], ['ʜ', 'h'],
  ['ɪ', 'i'], ['ᴊ', 'j'], ['ᴋ', 'k'], ['ʟ', 'l'], ['ᴍ', 'm'], ['ɴ', 'n'], ['ᴏ', 'o'], ['ᴘ', 'p'],
  ['ʀ', 'r'], ['ᴛ', 't'], ['ᴜ', 'u'], ['ᴠ', 'v'], ['ᴡ', 'w'], ['ʏ', 'y'], ['ᴢ', 'z'],
]);

/** Lowercase, fold look-alikes, strip combining marks, and drop custom-emoji syntax. */
export function normalise(input: string): string {
  let out = input.toLowerCase().normalize('NFKD');
  out = out.replace(/[\u0300-\u036f]/g, ''); // combining marks left by NFKD
  out = [...out].map((ch) => FOLDED.get(ch) ?? CONFUSABLES.get(ch) ?? ch).join('');
  out = out.replace(/<a?:[a-z0-9_]+:\d+>/g, ' '); // <:name:id> custom emoji
  out = out.replace(/:[a-z0-9_+-]+:/g, ' '); // :name: shortcode
  return out;
}

/** Collapse runs of the same character, so "baaaad" and "bad" compare equal. */
export function collapseRepeats(input: string): string {
  return input.replace(/(.)\1+/gu, '$1');
}

/**
 * Does `text` contain `word`, allowing any single consistent separator between its letters?
 *
 * `b.a.d` and `b-a-d` match; `b.a-d` does not, because a real word does not alternate its separators. The
 * match must also not be embedded in a longer alphanumeric run, so `badge` does not match `bad`.
 */
export function containsObfuscated(text: string, word: string): boolean {
  const target = collapseRepeats(normalise(word));
  if (target.length === 0) return false;
  const haystack = collapseRepeats(normalise(text));
  let from = 0;
  for (;;) {
    const start = haystack.indexOf(target[0] ?? '', from);
    if (start === -1) return false;
    let i = start;
    let ok = true;
    const separators = new Set<string>();
    for (let k = 1; k < target.length; k += 1) {
      let j = i + 1;
      let sep = '';
      while (j < haystack.length && !/[a-z0-9]/.test(haystack[j] ?? '')) {
        sep += haystack[j];
        j += 1;
      }
      if (j >= haystack.length || haystack[j] !== target[k]) {
        ok = false;
        break;
      }
      if (sep.length > 0) separators.add(sep);
      i = j;
    }
    if (ok && separators.size <= 1) {
      const before = haystack[start - 1] ?? ' ';
      const after = haystack[i + 1] ?? ' ';
      if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    }
    from = start + 1;
  }
}

/** Every word in `list` that `text` contains, each reported once. */
export function findMatches(text: string, list: readonly string[]): string[] {
  const hits = new Set<string>();
  for (const word of list) {
    const trimmed = word.trim();
    if (trimmed.length === 0) continue;
    if (containsObfuscated(text, trimmed)) hits.add(trimmed.toLowerCase());
  }
  return [...hits].sort();
}

/** Does the text carry a spoiler — `||like this||`? */
export function hasSpoilers(input: string): boolean {
  return /\|\|.*?\|\|/s.test(input);
}

/** The text outside the spoilers. */
export function stripSpoilers(input: string): string {
  return input.replace(/\|\|.*?\|\|/gs, ' ');
}

/**
 * The text inside the spoilers.
 *
 * The bot scanned these separately and so does this: a slur behind a spoiler bar is still a slur, and a
 * message that is only a spoiler must not be judged as empty text.
 */
export function extractSpoilers(input: string): string[] {
  const out: string[] = [];
  const pattern = /\|\|(.*?)\|\|/gs;
  let match = pattern.exec(input);
  while (match !== null) {
    const captured = match[1];
    if (captured !== undefined) out.push(captured);
    match = pattern.exec(input);
  }
  return out;
}
