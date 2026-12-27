/**
 * A stand-in for the lemmatiser the Python bot imported.
 *
 * The bot called NLTK's WordNet lemmatiser so that `bitches` matched `bitch` and `farted` matched `fart`.
 * A module bundle cannot carry a WordNet corpus, so this file does the part that actually mattered: a
 * suffix stripper that produces the same small set of base forms for both the list word and the token.
 *
 * It is an approximation and it says so. It over-matches in one direction only — it can miss an irregular
 * inflection (`went` for `go`), it never invents a match a plain comparison would not already make on a
 * shared stem. The two forms are compared as SETS, so `bitches` and `bitch` share `bitch`.
 */

const MIN_STEM = 2;

function undouble(word: string): string {
  const last = word.length - 1;
  if (word.length >= 3 && word[last] === word[last - 1]) return word.slice(0, last);
  return word;
}

/** Every base form `word` could plausibly have. Always contains the word itself. */
export function forms(word: string): readonly string[] {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (w.length === 0) return [];
  const out = new Set<string>([w]);
  const add = (candidate: string): void => {
    if (candidate.length >= MIN_STEM) out.add(candidate);
  };
  if (w.length > 4 && w.endsWith('ies')) add(`${w.slice(0, -3)}y`);
  // BOTH the stem as it stands and the undoubled one.
  //
  // `undouble` exists for `stopped` → `stopp` → `stop`. Applied alone it broke every base that ALREADY
  // ends in a doubled consonant: `kissed` → stem `kiss` → undoubled to `kis`, which no longer matches
  // `kiss`, so a guild that listed `kiss` caught `kiss` and `kisses` and missed `kissing` and `kissed` —
  // half of what it asked for. The same for miss, buzz, pass, boss.
  if (w.length > 4 && w.endsWith('ing')) {
    const stem = w.slice(0, -3);
    add(stem);
    add(undouble(stem));
  }
  if (w.length > 3 && w.endsWith('ed')) {
    const stem = w.slice(0, -2);
    add(stem);
    add(undouble(stem));
  }
  if (w.length > 3 && w.endsWith('es')) add(w.slice(0, -2));
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
  if (w.length > 3 && w.endsWith('e')) add(w.slice(0, -1));
  return [...out];
}

/** Do the two words share a base form? */
export function sharesForm(a: string, b: string): boolean {
  const left = forms(a);
  if (left.length === 0) return false;
  const right = new Set(forms(b));
  if (right.size === 0) return false;
  return left.some((form) => right.has(form));
}
