import { describe, expect, test } from 'vitest';
import { nicknameTier, scanText, type WordLists } from '../src/services/violation-scan.js';

const lists = (over: Partial<WordLists> = {}): WordLists => ({
  softword: [],
  badword: [],
  banword: [],
  whitelist: [],
  regex: [],
  ...over,
});

describe('tier word scan', () => {
  test('a word in the list is a hit, with its tier', () => {
    expect(scanText('you are a bad person', lists({ badword: ['bad'] }))).toEqual([
      { tier: 'badword', word: 'bad' },
    ]);
  });

  test('an inflected form still matches', () => {
    const hits = scanText('what a bunch of bitches', lists({ badword: ['bitch'] }));
    expect(hits.map((h) => h.word)).toEqual(['bitch']);
  });

  test('a whitelisted word is not a hit at any tier', () => {
    const hits = scanText('that is a bad word', lists({ badword: ['bad'], whitelist: ['bad'] }));
    expect(hits).toEqual([]);
  });

  test('a word embedded in a longer word is not a hit', () => {
    expect(scanText('what a badge', lists({ badword: ['bad'] }))).toEqual([]);
  });

  test('clean text is no hit at all', () => {
    expect(scanText('hello there', lists({ softword: ['x'], badword: ['y'], banword: ['z'] }))).toEqual([]);
  });
});

describe('obfuscated ban words', () => {
  test('a consistent separator matches', () => {
    const hits = scanText('you b.a.d person', lists({ banword: ['bad'] }));
    expect(hits.map((h) => h.tier)).toEqual(['banword']);
  });

  test('an inconsistent separator does not', () => {
    expect(scanText('b.a-d', lists({ banword: ['bad'] }))).toEqual([]);
  });

  test('look-alike letters fold before the match', () => {
    const hits = scanText('🅱🅰🅳', lists({ banword: ['bad'] }));
    expect(hits.map((h) => h.tier)).toEqual(['banword']);
  });
});

describe('regex tier', () => {
  test('a pattern that matches is a hit', () => {
    const hits = scanText('visit site.com now', lists({ regex: ['site\\.com'] }));
    expect(hits.map((h) => h.tier)).toEqual(['regex']);
  });

  test('a pattern that does not compile is a non-match, never a throw', () => {
    expect(scanText('anything', lists({ regex: ['('] }))).toEqual([]);
  });
});

describe('nickname tier', () => {
  test('a whole token in a tier flags the name', () => {
    expect(nicknameTier('Bad Person', lists({ badword: ['bad'] }))).toBe('badword');
  });

  test('a whitelisted name is not flagged', () => {
    expect(nicknameTier('bad', lists({ badword: ['bad'], whitelist: ['bad'] }))).toBeNull();
  });

  test('an inflected nickname is not flagged — the bot matched names exactly', () => {
    expect(nicknameTier('bitches', lists({ badword: ['bitch'] }))).toBeNull();
  });

  test('the mildest tier wins', () => {
    expect(nicknameTier('bad gay', lists({ softword: ['gay'], badword: ['bad'] }))).toBe('softword');
  });
});
