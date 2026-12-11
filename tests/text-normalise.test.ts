import { describe, expect, test } from 'vitest';
import { collapseRepeats, containsObfuscated, findMatches, normalise } from '../src/services/text-normalise.js';

describe('normalisation', () => {
  test('regional indicators and enclosed alphanumerics fold to letters', () => {
    expect(normalise('🇧🇦🇩')).toBe('bad');
    expect(normalise('🅱🅰🅳')).toBe('bad');
  });
  test('custom emoji syntax is stripped, not matched', () => {
    expect(normalise('hi <:x:123> there')).not.toContain('<');
  });
  test('repeated letters collapse', () => {
    expect(collapseRepeats('baaaad')).toBe('bad');
  });
});

describe('obfuscation matching', () => {
  test('a consistent separator matches', () => {
    expect(containsObfuscated('you b.a.d person', 'bad')).toBe(true);
    expect(containsObfuscated('b-a-d', 'bad')).toBe(true);
  });
  test('an inconsistent separator does not', () => {
    expect(containsObfuscated('b.a-d', 'bad')).toBe(false);
  });
  test('a hit embedded in a longer word does not', () => {
    expect(containsObfuscated('badge', 'bad')).toBe(false);
  });
  test('repeats and look-alikes are still caught', () => {
    expect(containsObfuscated('baaaad', 'bad')).toBe(true);
    expect(containsObfuscated('🇧🇦🇩', 'bad')).toBe(true);
  });
  test('findMatches reports each word once', () => {
    expect(findMatches('bad and b.a.d', ['bad'])).toEqual(['bad']);
    expect(findMatches('anything', [])).toEqual([]);
  });
});
