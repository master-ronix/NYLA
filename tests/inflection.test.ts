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

  test('a base that already ends in a doubled consonant keeps its stem', () => {
    // The stem of `kissed` is `kiss`; undoubling that gave `kis`, which matches nothing. A guild that
    // listed `kiss` caught `kiss` and `kisses` and missed `kissing` and `kissed` — half its list.
    expect(sharesForm('kissing', 'kiss')).toBe(true);
    expect(sharesForm('kissed', 'kiss')).toBe(true);
    expect(sharesForm('kisses', 'kiss')).toBe(true);
    expect(sharesForm('missing', 'miss')).toBe(true);
    expect(sharesForm('missed', 'miss')).toBe(true);
    expect(sharesForm('buzzed', 'buzz')).toBe(true);
    expect(sharesForm('buzzing', 'buzz')).toBe(true);
    expect(sharesForm('passed', 'pass')).toBe(true);
    expect(sharesForm('classes', 'class')).toBe(true);
  });

  test('undoubling still reaches the short base', () => {
    expect(sharesForm('stopped', 'stop')).toBe(true);
    expect(sharesForm('stopping', 'stop')).toBe(true);
    expect(sharesForm('running', 'run')).toBe(true);
  });

  test('the word itself is always one of its forms', () => {
    expect(forms('nyla')).toContain('nyla');
    expect(forms('')).toEqual([]);
  });
});
