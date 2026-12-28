/**
 * The guild's NYLA settings.
 *
 * The manifest's `config` block is the default set the host hands a command; a guild's own values live in
 * `guild_configs` and are read through the config surface captured at load. This file is the one place that
 * turns an unknown record into typed settings, so a missing key, a null, or a string where a number belongs
 * falls back to the default rather than to `NaN` in the middle of a mute decision.
 */

export interface NylaSettings {
  /** Heat added by one violation of each tier. */
  readonly softHeat: number;
  readonly badHeat: number;
  readonly banHeat: number;
  readonly regexHeat: number;
  readonly nicknameHeat: number;
  /** The hysteresis band: mute above the first, release at or below the second. */
  readonly muteThreshold: number;
  readonly unmuteThreshold: number;
  /** Heat lost per hour, applied on read from the row's `updated_at`. */
  readonly decayPerHour: number;
  /** The role a muted member is given. `null` means this guild has not chosen one, so nobody is muted. */
  readonly muteRoleId: string | null;
  /** Where a violation is logged: a channel, a webhook, both, or neither. */
  readonly logChannelId: string | null;
  readonly logWebhookUrl: string | null;
  /**
   * The REVIEW channel: where `/Report` forwards a message a member reported, with the Punish / Warn /
   * Ignore controls on the card. `null` means reporting is off — the command says so rather than posting
   * nowhere.
   */
  readonly reviewChannelId: string | null;
  /** Which tiers delete the offending message. */
  readonly deleteOnBadWord: boolean;
  readonly deleteOnBanWord: boolean;
  readonly deleteOnRegex: boolean;
  /** Whether the member is told. A warning is a courtesy, not a penalty. */
  readonly warnMember: boolean;
  /** Where the AUDIT trail goes (a mod action: punished, warned, ignored, a setting changed). */
  readonly auditChannelId: string | null;
  /**
   * AI REVIEW (2026-12-29). The report card's AI reading: the context summary, the media meaning.
   * Off means the card carries no AI lines and no model is called.
   */
  readonly aiReviewEnabled: boolean;
  /** How many messages per member the context transcript carries (1-25). */
  readonly aiContextMessages: number;
  /** Whether the meaning of media is scanned (an image's text, a voice note), not just extracted. */
  readonly aiMediaScan: boolean;
  /**
   * MASS REPORT PROTECTION: distinct reporters on one message before NYLA deletes it herself.
   * `0` turns the protection off; one reporter can never count twice for the same message.
   */
  readonly massReportThreshold: number;
}

export const DEFAULT_SETTINGS: NylaSettings = {
  softHeat: 5,
  badHeat: 10,
  banHeat: 20,
  regexHeat: 15,
  nicknameHeat: 2,
  muteThreshold: 50,
  unmuteThreshold: 10,
  decayPerHour: 5,
  muteRoleId: null,
  logChannelId: null,
  logWebhookUrl: null,
  reviewChannelId: null,
  deleteOnBadWord: true,
  deleteOnBanWord: true,
  deleteOnRegex: true,
  warnMember: true,
  auditChannelId: null,
  aiReviewEnabled: true,
  aiContextMessages: 10,
  aiMediaScan: true,
  massReportThreshold: 3,
};

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** A whole number inside a range, or the fallback. */
function clampInt(value: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(value)));
}

/**
 * Turn a config record into settings.
 *
 * Every field is read defensively: the record comes from `guild_configs`, which a console write or an
 * earlier version of this module may have left in any shape. A bad value falls back to the default and the
 * rest of the settings still apply — one wrong key must not disarm the module.
 */
export function parseSettings(config: Readonly<Record<string, unknown>> | undefined): NylaSettings {
  const source = config ?? {};
  return {
    softHeat: numberOr(source['softHeat'], DEFAULT_SETTINGS.softHeat),
    badHeat: numberOr(source['badHeat'], DEFAULT_SETTINGS.badHeat),
    banHeat: numberOr(source['banHeat'], DEFAULT_SETTINGS.banHeat),
    regexHeat: numberOr(source['regexHeat'], DEFAULT_SETTINGS.regexHeat),
    nicknameHeat: numberOr(source['nicknameHeat'], DEFAULT_SETTINGS.nicknameHeat),
    muteThreshold: numberOr(source['muteThreshold'], DEFAULT_SETTINGS.muteThreshold),
    unmuteThreshold: numberOr(source['unmuteThreshold'], DEFAULT_SETTINGS.unmuteThreshold),
    decayPerHour: numberOr(source['decayPerHour'], DEFAULT_SETTINGS.decayPerHour),
    muteRoleId: stringOrNull(source['muteRoleId']),
    logChannelId: stringOrNull(source['logChannelId']),
    logWebhookUrl: stringOrNull(source['logWebhookUrl']),
    reviewChannelId: stringOrNull(source['reviewChannelId']),
    deleteOnBadWord: booleanOr(source['deleteOnBadWord'], DEFAULT_SETTINGS.deleteOnBadWord),
    deleteOnBanWord: booleanOr(source['deleteOnBanWord'], DEFAULT_SETTINGS.deleteOnBanWord),
    deleteOnRegex: booleanOr(source['deleteOnRegex'], DEFAULT_SETTINGS.deleteOnRegex),
    warnMember: booleanOr(source['warnMember'], DEFAULT_SETTINGS.warnMember),
    auditChannelId: stringOrNull(source['auditChannelId']),
    aiReviewEnabled: booleanOr(source['aiReviewEnabled'], DEFAULT_SETTINGS.aiReviewEnabled),
    aiContextMessages: clampInt(
      source['aiContextMessages'],
      DEFAULT_SETTINGS.aiContextMessages,
      1,
      25,
    ),
    aiMediaScan: booleanOr(source['aiMediaScan'], DEFAULT_SETTINGS.aiMediaScan),
    massReportThreshold: clampInt(
      source['massReportThreshold'],
      DEFAULT_SETTINGS.massReportThreshold,
      0,
      25,
    ),
  };
}
