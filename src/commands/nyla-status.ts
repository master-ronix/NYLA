import { defineCommand } from '@quixotic_mnemonics/swastik';
import { DEFAULT_POLICY, decideMute, type HeatPolicy } from '../services/heat-policy.js';

/** The guild's heat policy, read from module config with the defaults as the floor. */
export function policyFromConfig(config: Readonly<Record<string, unknown>>): HeatPolicy {
  const num = (key: string, fallback: number): number => {
    const value = config[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  };
  return {
    softHeat: num('softHeat', DEFAULT_POLICY.softHeat),
    badHeat: num('badHeat', DEFAULT_POLICY.badHeat),
    banHeat: num('banHeat', DEFAULT_POLICY.banHeat),
    muteThreshold: num('muteThreshold', DEFAULT_POLICY.muteThreshold),
    unmuteThreshold: num('unmuteThreshold', DEFAULT_POLICY.unmuteThreshold),
    decayPerHour: num('decayPerHour', DEFAULT_POLICY.decayPerHour),
  };
}

export const nylaStatusCommand = defineCommand({
  name: 'nyla-status',
  description: 'Show a member\u2019s heat, violations and mute state',
  pages: ['nyla-status'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'MOD' },
  execute: (_interaction, context) => {
    const policy = policyFromConfig(context.config);
    return {
      page: 'nyla-status',
      data: {
        policy,
        muteThreshold: policy.muteThreshold,
        unmuteThreshold: policy.unmuteThreshold,
        decisionAtZero: decideMute(0, true, policy),
      },
    };
  },
});
