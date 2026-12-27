/**
 * What a modal's text box is allowed to say.
 *
 * A modal on this framework holds TEXT INPUTS only — a select inside a modal is not something the renderer's
 * modal schema admits, so a role is typed rather than picked. Each parser is pure and returns `null` for
 * anything it cannot accept, so the handler answers with a sentence instead of storing a wrong value.
 */
import type { TierId } from './blocks.js';

/** `<@&123456789012345678>`, `123456789012345678` or `&123…` — a role id, however it was pasted. */
export function parseRoleId(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const match = raw.trim().match(/^(?:<@&|&)?(\d{15,25})>?$/);
  return match?.[1] ?? null;
}

/**
 * A Discord channel webhook URL.
 *
 * The shape is the one Discord issues: `/api/webhooks/<id>/<token>`, on discord.com or discordapp.com, with
 * or without a version segment and on any of the three hosts. Anything else is refused by name rather than
 * stored, because a wrong URL is a log that silently goes nowhere.
 */
export function parseWebhookUrl(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const url = raw.trim();
  if (
    !/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,25}\/[A-Za-z0-9_-]{20,}$/.test(
      url,
    )
  ) {
    return null;
  }
  return url;
}

/** A whole number inside a range. */
export function parseInteger(raw: string | undefined, min: number, max: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** One word for a list: trimmed, lower-cased, 1–60 characters, and a regex that compiles for that tier. */
export function parseWord(raw: string | undefined, tier: TierId): string | null {
  if (raw === undefined) return null;
  // A PATTERN IS NOT LOWER-CASED. The scanner compiles it with the `i` flag already, and lower-casing it
  // would rewrite `\S` to `\s` and `\W` to `\w` — a pattern that means the opposite of what was typed.
  const word = tier === 'regex' ? raw.trim() : raw.trim().toLowerCase();
  if (word.length === 0 || word.length > 60) return null;
  if (tier === 'banword' && /[\s]/.test(word)) return null;
  if (tier === 'regex') {
    try {
      new RegExp(word, 'i');
    } catch {
      return null;
    }
  }
  return word;
}
