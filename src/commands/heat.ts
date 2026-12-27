import { defineCommand, type CommandPageData } from '@quixotic_mnemonics/swastik';
import { heatStore, serviceFor, settingsFor } from '../lib/runtime.js';
import { notice } from '../lib/discord.js';
import { guildIdOf, memberIdOf, type CommandInteractionLike } from './interaction.js';

/**
 * The answer is the module's OWN Components V2 message, like `/pardon`'s — a standing is moderation data
 * about one member, so it is answered privately and never announced in the channel.
 */
const say = (lines: readonly string[]): CommandPageData => ({
  page: 'heat',
  data: {},
  message: notice(lines, undefined, { ephemeral: true }),
});

/**
 * `/heat` — a member's standing: heat, violations, and whether they are quarantined.
 *
 * The original bot had `/heat`; the module lost it in the 3.0.0 redesign, so a moderator could charge a
 * member heat and never read the number back. `service.standing()` applies the decay that has accrued
 * since the row was written and persists it, so the figure shown is the figure the next violation will be
 * added to — not a stale one.
 */
export const heatCommand = defineCommand({
  name: 'heat',
  description: 'Show a member’s heat, violations and quarantine state',
  pages: ['heat'],
  guildOnly: true,
  ephemeral: true,
  permissions: { rbac: 'ADMIN' },
  options: [
    {
      name: 'member',
      description: 'The member whose standing to show',
      type: 6,
      required: true,
    },
  ],
  execute: async (rawInteraction, context): Promise<CommandPageData> => {
    const interaction = rawInteraction as unknown as CommandInteractionLike;
    const guildId = guildIdOf(interaction) ?? context.identity.guildId ?? null;
    if (guildId === null) return say(['**NYLA works in a guild only.**']);
    if (heatStore() === undefined) {
      return say([
        '**NYLA has no store in this deployment.**',
        '-# Neither `MODULE_SQL_GRANTS` (SQL) nor its own config namespace is available.',
      ]);
    }

    const targetId = memberIdOf(interaction, 'member');
    if (targetId === null) return say(['**No member was given.**']);

    const settings = await settingsFor(guildId, context.config);
    const service = serviceFor(settings);
    if (service === undefined) return say(['**NYLA could not reach its store.**']);

    const standing = await service.standing(guildId, targetId);
    const last =
      standing.lastViolationMs === null
        ? '-# No violation recorded.'
        : `-# Last violation <t:${Math.floor(standing.lastViolationMs / 1000)}:R>.`;

    return say([
      `**Heat** · <@${targetId}>`,
      `-# Heat **${standing.heat}** · violations ${standing.violations} · ${
        standing.muted ? 'quarantined' : 'not quarantined'
      }`,
      `-# Mutes above **${settings.muteThreshold}** · releases at **${settings.unmuteThreshold}** or below · **${settings.decayPerHour}** heat lost an hour`,
      last,
    ]);
  },
});
