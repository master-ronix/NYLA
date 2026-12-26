/**
 * The heat model, as pure functions.
 *
 * Moderation here is a control system, not a verdict: every violation adds heat, heat decays with time,
 * and a sustained pattern eventually crosses a threshold. The two thresholds are deliberately apart —
 * that gap is the whole design.
 */

export type ViolationTier = 'softword' | 'badword' | 'banword' | 'regex' | 'nickname';

export interface HeatPolicy {
  readonly softHeat: number;
  readonly badHeat: number;
  readonly banHeat: number;
  readonly regexHeat: number;
  readonly nicknameHeat: number;
  readonly muteThreshold: number;
  readonly unmuteThreshold: number;
  readonly decayPerHour: number;
}

/**
 * The weights the Python bot used, kept exactly: soft 5, bad 10, ban 20, regex 15, nickname 2.
 *
 * The nickname weight is the one that used to be wrong here — it was derived as half the soft weight,
 * which rounded 2.5 up to 3 and made a bad nickname cost more than the bot ever charged for it. It is a
 * number of its own now, and a test holds it to the bot's.
 */
export const DEFAULT_POLICY: HeatPolicy = {
  softHeat: 5,
  badHeat: 10,
  banHeat: 20,
  regexHeat: 15,
  nicknameHeat: 2,
  muteThreshold: 50,
  unmuteThreshold: 10,
  decayPerHour: 5,
};

/** What one violation of a tier is worth. */
export function heatFor(tier: ViolationTier, policy: HeatPolicy): number {
  switch (tier) {
    case 'softword':
      return policy.softHeat;
    case 'badword':
      return policy.badHeat;
    case 'banword':
      return policy.banHeat;
    case 'regex':
      return policy.regexHeat;
    case 'nickname':
      return policy.nicknameHeat;
  }
}

/**
 * Should this member be muted, unmuted, or left alone?
 *
 * The hysteresis band between `unmuteThreshold` and `muteThreshold` is the reason a member hovering at the
 * line does not flap between muted and unmuted — each flap being two API calls and two DMs. A member is
 * muted only on crossing UP, and released only on falling to or below the lower threshold. In between,
 * nothing changes, which is the correct answer and the one the original bot got right.
 */
export type MuteDecision = 'mute' | 'unmute' | 'hold';

export function decideMute(heat: number, currentlyMuted: boolean, policy: HeatPolicy): MuteDecision {
  if (!currentlyMuted && heat > policy.muteThreshold) return 'mute';
  if (currentlyMuted && heat <= policy.unmuteThreshold) return 'unmute';
  return 'hold';
}

/**
 * Heat after `elapsedMs` of decay. Never negative, and never decays below zero — an idle member is at 0,
 * not in credit.
 */
export function decay(heat: number, elapsedMs: number, policy: HeatPolicy): number {
  if (heat <= 0) return 0;
  const hours = Math.max(0, elapsedMs) / 3_600_000;
  return Math.max(0, Math.round(heat - hours * policy.decayPerHour));
}

/** The lowest tier present wins — a message is judged by the mildest rule it breaks, not the harshest. */
export function lowestTier(tiers: readonly ViolationTier[]): ViolationTier | null {
  if (tiers.length === 0) return null;
  const order: ViolationTier[] = ['nickname', 'softword', 'regex', 'badword', 'banword'];
  return [...tiers].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0] ?? null;
}
