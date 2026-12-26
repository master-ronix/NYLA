/**
 * What a message broke, as a pure function.
 *
 * The Python bot walked its word lists in four passes — soft, bad, ban (with obfuscation) and regex — and
 * resolved each hit to the mildest tier that contained it. This is the same walk, with no IO and no clock,
 * so a test can hold every rule to a string.
 */
import { sharesForm } from './inflection.js';
import { containsObfuscated, normalise } from './text-normalise.js';
import type { ViolationTier } from './heat-policy.js';

/** The guild's own lists, as the repository returns them. */
export interface WordLists {
  readonly softword: readonly string[];
  readonly badword: readonly string[];
  readonly banword: readonly string[];
  readonly whitelist: readonly string[];
  readonly regex: readonly string[];
}

export const EMPTY_LISTS: WordLists = {
  softword: [],
  badword: [],
  banword: [],
  whitelist: [],
  regex: [],
};

export interface ViolationHit {
  /** The tier that matched. */
  readonly tier: ViolationTier;
  /** The list word that matched — never the member's text, so a log line cannot reprint it. */
  readonly word: string;
}

/** A word is whitelisted when the token shares a base form with any whitelist entry. */
function isWhitelisted(token: string, whitelist: readonly string[]): boolean {
  return whitelist.some((entry) => entry !== '' && sharesForm(token, entry));
}

/**
 * Scan one piece of text against the guild's lists.
 *
 * `softword` and `badword` match whole tokens, with the suffix forms in `inflection.ts` so an inflected
 * word still matches; `banword` also matches across separators, so `b.a.d` is a hit and `b.a-d` is not.
 * A whitelisted token is never a hit, at any tier.
 */
export function scanText(text: string, lists: WordLists): ViolationHit[] {
  const found: ViolationHit[] = [];
  const seen = new Set<string>();
  const push = (tier: ViolationTier, word: string): void => {
    const key = `${tier}:${word}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ tier, word });
  };

  const normalised = normalise(text);
  const tokens = normalised.match(/[a-z0-9]+/g) ?? [];

  for (const token of tokens) {
    if (isWhitelisted(token, lists.whitelist)) continue;
    for (const word of lists.softword) {
      if (word !== '' && sharesForm(token, word)) push('softword', word.toLowerCase());
    }
    for (const word of lists.badword) {
      if (word !== '' && sharesForm(token, word)) push('badword', word.toLowerCase());
    }
  }

  for (const word of lists.banword) {
    const trimmed = word.trim();
    if (trimmed === '') continue;
    if (isWhitelisted(trimmed, lists.whitelist)) continue;
    if (containsObfuscated(normalised, trimmed)) push('banword', trimmed.toLowerCase());
  }

  for (const pattern of lists.regex) {
    const hit = matchPattern(pattern, normalised);
    if (hit !== null) push('regex', hit);
  }

  return found;
}

/**
 * A guild-supplied regular expression.
 *
 * The pattern comes from a config row, so it is compiled defensively: an invalid pattern is a non-match,
 * never a throw that would take the message handler down. The pattern is capped at 200 characters when it
 * is added, which is the only guard available without a clock in a pure function.
 */
function matchPattern(pattern: string, text: string): string | null {
  if (pattern.trim() === '') return null;
  try {
    const compiled = new RegExp(pattern, 'i');
    const match = compiled.exec(text);
    return match === null ? null : match[0];
  } catch {
    return null;
  }
}

/** The tier a nickname or display name is flagged at, or `null`. Whole tokens only — no obfuscation. */
export function nicknameTier(displayName: string, lists: WordLists): ViolationTier | null {
  const tokens = normalise(displayName).match(/[a-z0-9]+/g) ?? [];
  const tiers = new Set<ViolationTier>();
  for (const token of tokens) {
    if (isWhitelisted(token, lists.whitelist)) continue;
    if (lists.softword.some((w) => w === token)) tiers.add('softword');
    if (lists.badword.some((w) => w === token)) tiers.add('badword');
    if (lists.banword.some((w) => w === token)) tiers.add('banword');
  }
  if (tiers.size === 0) return null;
  const order: ViolationTier[] = ['nickname', 'softword', 'regex', 'badword', 'banword'];
  return [...tiers].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0] ?? null;
}
