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
  readonly muteThreshold: number;
  readonly unmuteThreshold: number;
  readonly decayPerHour: number;
}

export const DEFAULT_POLICY: HeatPolicy = {
  softHeat: 5,
  badHeat: 10,
  banHeat: 20,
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
      return Math.round((policy.softHeat + policy.badHeat) / 2);
    case 'nickname':
      return Math.max(1, Math.round(policy.softHeat / 2));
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
