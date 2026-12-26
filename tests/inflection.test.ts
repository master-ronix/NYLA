import { describe, expect, test } from 'vitest';
import { forms, sharesForm } from '../src/services/inflection.js';

describe('inflection forms', () => {
  test('a plural matches its singular', () => {
    expect(sharesForm('bitches', 'bitch')).toBe(true);
    expect(sharesForm('bads', 'bad')).toBe(true);
    expect(sharesForm('fairies', 'fairy')).toBe(true);
  });

  test('a verb form matches its stem', () => {
    expect(sharesForm('farted', 'fart')).toBe(true);
    expect(sharesForm('running', 'run')).toBe(true);
  });

  test('an unrelated word does not match', () => {
    expect(sharesForm('badge', 'bad')).toBe(false);
    expect(sharesForm('hello', 'hell')).toBe(false);
  });

  test('a double-s word is not stripped to one letter', () => {
    expect(forms('ass')).toContain('ass');
    expect(sharesForm('ass', 'as')).toBe(false);
  });

  test('the word itself is always one of its forms', () => {
    expect(forms('nyla')).toContain('nyla');
    expect(forms('')).toEqual([]);
  });
});
